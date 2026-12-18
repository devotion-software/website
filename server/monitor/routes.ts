/** /api/admin/monitor/*: the monitor page's API. The caller has already checked the admin session. */
import { asc, eq, sql } from 'drizzle-orm';
import { resolve } from 'node:path';
import { db } from '../db.ts';
import { monitorProjects, monitorState } from '../schema.ts';
import { sendAlert } from './alerts.ts';
import { config, has } from './config.ts';
import { coolifyApps, coolifyServers, getState, recentChecks, uptimeSummary, type Project } from './jobs.ts';
import { runNow, running } from './scheduler.ts';
import type { DepsReport } from './deps.ts';
import { normaliseSentryField } from './sentry.ts';

type Json = (body: unknown, status?: number) => Response;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** A project as the browser sees it: never the health token itself. */
function publicProject(p: Project) {
  const { healthToken, ...rest } = p;
  return { ...rest, hasToken: !!healthToken };
}

function jobsRunning(id: number): string[] {
  return ['health', 'deps', 'sentry', 'version'].filter((j) => running.has(`${j}:${id}`));
}

function emailMode(): string {
  if (process.env.RESEND_API_KEY) return 'resend';
  if (process.env.SMTP_HOST) return 'smtp';
  return 'console';
}

/* ---------- Validation ---------- */

type Fields = Partial<Omit<Project, 'id' | 'createdAt'>>;

function validate(body: Record<string, unknown>, creating: boolean): Fields | string {
  const out: Fields = {};
  const optional = (key: string, max: number, re?: RegExp, label = key): string | null | undefined => {
    if (!(key in body)) return undefined;
    const v = str(body[key]);
    if (!v) return null;
    if (v.length > max) throw `${label} is too long.`;
    if (re && !re.test(v)) throw `${label} doesn't look right.`;
    return v;
  };
  try {
    if (creating || 'name' in body) {
      const name = str(body.name);
      if (!name || name.length > 100) return 'Please give the project a name.';
      out.name = name;
    }
    const icon = optional('icon', 50, /^[a-z0-9-]+$/, 'Icon');
    if (icon !== undefined) out.icon = icon;
    const healthUrl = optional('healthUrl', 500, /^https?:\/\/[^\s]+$/i, 'Health URL');
    if (healthUrl !== undefined) {
      if (healthUrl) new URL(healthUrl);
      out.healthUrl = healthUrl;
    }
    const versionUrl = optional('versionUrl', 500, /^https?:\/\/[^\s]+$/i, 'Version URL');
    if (versionUrl !== undefined) {
      if (versionUrl) new URL(versionUrl);
      out.versionUrl = versionUrl;
    }
    // The token is write-only: absent keeps it, an empty string clears it.
    const token = optional('healthToken', 200, /^\S+$/, 'Health token');
    if (token !== undefined) out.healthToken = token;
    let repo = optional('githubRepo', 200, undefined, 'GitHub repo');
    if (repo) {
      repo = repo.replace(/^https?:\/\/github\.com\//i, '').replace(/^git@github\.com:/i, '').replace(/\.git$/, '').replace(/\/$/, '');
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return 'GitHub repo should look like owner/name.';
    }
    if (repo !== undefined) out.githubRepo = repo;
    // One Sentry project or several (web, Android, iOS…), separated by commas or spaces.
    const sentry = optional('sentryProject', 1000, undefined, 'Sentry projects');
    if (sentry) {
      const tidy = normaliseSentryField(sentry);
      if ('error' in tidy) return tidy.error;
      if (tidy.value.length > 300) return 'Those Sentry project names are too long together.';
      out.sentryProject = tidy.value || null;
    } else if (sentry !== undefined) out.sentryProject = sentry;
    const coolify = optional('coolifyUuid', 64, /^[\w-]+$/, 'Coolify app');
    if (coolify !== undefined) out.coolifyUuid = coolify;
    if ('enabled' in body) out.enabled = body.enabled !== false;
  } catch (msg) {
    return typeof msg === 'string' ? msg : 'Health and version URLs must be full http(s) addresses.';
  }
  return out;
}

/* ---------- Import ---------- */

/** Health URLs known from each app's code. Anything else starts with its site's home page, or nothing. */
const KNOWN_HEALTH: Record<string, string> = {
  availabliss: 'https://availabliss.com/api/v1/health',
  wrappy: 'https://wrappy.gift/healthz',
  delightbox: 'https://delightbox.app/api/v1/health'
};

async function importSiteProjects(): Promise<number> {
  const file = Bun.file(resolve(import.meta.dir, '../../public/projects.json'));
  const { projects } = (await file.json()) as { projects: { name: string; icon: string; url: string }[] };
  const list = [
    { name: 'Devotion Software website', icon: 'devotion', healthUrl: `${config.siteUrl}/`, githubRepo: 'devotion-software/website' },
    ...projects.map((p) => ({
      name: p.name,
      icon: p.icon,
      healthUrl: KNOWN_HEALTH[p.icon] ?? (/^https?:\/\//.test(p.url) && !p.url.includes('github.com') ? p.url : null),
      githubRepo: `devotion-software/${p.icon}`
    }))
  ];
  const existing = new Set((await db.select({ name: monitorProjects.name }).from(monitorProjects)).map((r) => r.name.toLowerCase()));
  const [{ max }] = (await db.select({ max: sql<number>`COALESCE(MAX(${monitorProjects.sortOrder}), 0)` }).from(monitorProjects)) as [{ max: number }];
  const fresh = list.filter((p) => !existing.has(p.name.toLowerCase()));
  if (fresh.length) await db.insert(monitorProjects).values(fresh.map((p, i) => ({ ...p, sortOrder: Number(max) + i + 1 })));
  return fresh.length;
}

/* ---------- Handler ---------- */

async function findProject(id: number): Promise<Project | null> {
  const [p] = await db.select().from(monitorProjects).where(eq(monitorProjects.id, id));
  return p ?? null;
}

export async function handleMonitor(req: Request, path: string, readJson: () => Promise<Record<string, unknown> | null>, json: Json): Promise<Response> {
  const sub = path.slice('/api/admin/monitor'.length) || '/';
  const method = req.method;

  if (sub === '/' && method === 'GET') {
    const [projects, states, uptime] = await Promise.all([
      db.select().from(monitorProjects).orderBy(asc(monitorProjects.sortOrder), asc(monitorProjects.id)),
      db.select().from(monitorState),
      uptimeSummary()
    ]);
    const byId = new Map(states.map((s) => [s.projectId, s]));
    return json({
      integrations: {
        scheduler: config.enabled,
        github: !!config.github.token,
        sentry: has.sentry(),
        coolify: has.coolify(),
        ntfy: has.ntfy(),
        email: emailMode()
      },
      coolifyServers,
      projects: projects.map((p) => {
        const s = byId.get(p.id);
        const deps = s?.deps as DepsReport | null | undefined;
        return {
          ...publicProject(p),
          health: s?.health ?? null,
          failCount: s?.failCount ?? 0,
          downSince: s?.downSince ?? null,
          ...(uptime.get(p.id) ?? { uptime24h: null, uptime7d: null, strip: Array(48).fill(null) }),
          deps: deps ? { checkedAt: deps.checkedAt, error: deps.error, branch: deps.branch, counts: deps.counts } : null,
          sentry: s?.sentry ?? null,
          coolify: s?.coolify ?? null,
          version: s?.version ?? null,
          running: jobsRunning(p.id)
        };
      })
    });
  }

  if (sub === '/projects' && method === 'POST') {
    const body = await readJson();
    if (!body) return json({ error: 'Invalid request.' }, 400);
    const fields = validate(body, true);
    if (typeof fields === 'string') return json({ error: fields }, 400);
    const [{ max }] = (await db.select({ max: sql<number>`COALESCE(MAX(${monitorProjects.sortOrder}), 0)` }).from(monitorProjects)) as [{ max: number }];
    const [res] = await db.insert(monitorProjects).values({ ...(fields as Required<Pick<Fields, 'name'>> & Fields), sortOrder: Number(max) + 1 });
    const project = await findProject(Number(res.insertId));
    if (project) void kickOff(project);
    return json({ project: project && publicProject(project) });
  }

  if (sub === '/projects/order' && method === 'POST') {
    const body = await readJson();
    const ids = Array.isArray(body?.ids) ? body!.ids.map(Number).filter(Number.isInteger) : null;
    if (!ids) return json({ error: 'Invalid request.' }, 400);
    await Promise.all(ids.map((id: number, i: number) => db.update(monitorProjects).set({ sortOrder: i + 1 }).where(eq(monitorProjects.id, id))));
    return json({ ok: true });
  }

  if (sub === '/import' && method === 'POST') {
    const added = await importSiteProjects();
    // Check health now; dependency scans follow on the next scheduler tick, one at a time.
    const projects = (await db.select().from(monitorProjects)).filter((p) => p.enabled);
    await Promise.all(projects.map((p) => runNow.health(p)));
    return json({ added });
  }

  if (sub === '/coolify/apps' && method === 'GET') {
    if (!has.coolify()) return json({ apps: [], error: 'Set COOLIFY_URL and COOLIFY_TOKEN to pick apps from Coolify.' });
    try {
      return json({ apps: await coolifyApps() });
    } catch (err) {
      return json({ apps: [], error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (sub === '/test-alert' && method === 'POST') {
    const result = await sendAlert({
      title: 'Test alert from the monitor',
      message: 'If you can read this, monitor alerts reach you here.',
      level: 'info',
      tags: ['bell']
    });
    return json(result);
  }

  if (sub === '/run-all' && method === 'POST') {
    const projects = (await db.select().from(monitorProjects)).filter((p) => p.enabled);
    await Promise.all([
      ...projects.map((p) => runNow.health(p)),
      ...projects.map((p) => runNow.version(p)),
      ...projects.map((p) => runNow.sentry(p)),
      runNow.coolify(projects)
    ]);
    return json({ ok: true });
  }

  const m = sub.match(/^\/projects\/(\d+)(\/run)?$/);
  if (m) {
    const project = await findProject(Number(m[1]));
    if (!project) return json({ error: 'Not found.' }, 404);

    if (m[2] && method === 'POST') {
      const job = str((await readJson())?.job);
      if (job === 'health') await runNow.health(project);
      else if (job === 'version') await runNow.version(project);
      else if (job === 'sentry') await runNow.sentry(project);
      else if (job === 'coolify') await runNow.coolify([project]);
      // A dependency scan can take a minute or two: start it and let the page poll.
      else if (job === 'deps') void runNow.deps(project);
      else return json({ error: 'Unknown job.' }, 400);
      return json({ ok: true, running: jobsRunning(project.id) });
    }

    if (!m[2] && method === 'GET') {
      const [state, checks] = await Promise.all([getState(project.id), recentChecks(project.id)]);
      return json({
        project: publicProject(project),
        health: state?.health ?? null,
        deps: state?.deps ?? null,
        sentry: state?.sentry ?? null,
        version: state?.version ?? null,
        coolify: state?.coolify ?? null,
        checks,
        running: jobsRunning(project.id)
      });
    }

    if (!m[2] && method === 'PUT') {
      const body = await readJson();
      if (!body) return json({ error: 'Invalid request.' }, 400);
      const fields = validate(body, false);
      if (typeof fields === 'string') return json({ error: fields }, 400);
      if (Object.keys(fields).length) await db.update(monitorProjects).set(fields).where(eq(monitorProjects.id, project.id));
      const updated = (await findProject(project.id))!;
      void kickOff(updated, project);
      return json({ project: publicProject(updated) });
    }

    if (!m[2] && method === 'DELETE') {
      await db.delete(monitorProjects).where(eq(monitorProjects.id, project.id));
      return json({ ok: true });
    }
  }

  return json({ error: 'Not found.' }, 404);
}

/** After adding or editing a project, check what changed straight away rather than waiting for the schedule. */
async function kickOff(p: Project, before?: Project): Promise<void> {
  if (!p.enabled) return;
  const changed = (k: keyof Project) => !before || before[k] !== p[k];
  const jobs: Promise<unknown>[] = [];
  if (p.healthUrl && (changed('healthUrl') || changed('healthToken') || changed('enabled'))) jobs.push(runNow.health(p));
  if (p.versionUrl && (changed('versionUrl') || changed('healthToken') || changed('enabled'))) jobs.push(runNow.version(p));
  if (p.sentryProject && (changed('sentryProject') || changed('enabled'))) jobs.push(runNow.sentry(p));
  if (p.coolifyUuid && (changed('coolifyUuid') || changed('enabled'))) jobs.push(runNow.coolify([p]));
  if (p.githubRepo && (changed('githubRepo') || changed('enabled'))) jobs.push(runNow.deps(p));
  await Promise.all(jobs);
}
