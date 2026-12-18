/**
 * The monitor's jobs: each runs a check, saves the result to monitor_state,
 * and sends alerts. scheduler.ts decides when they run; the admin page can
 * also run them now.
 */
import { and, eq, lt, sql } from 'drizzle-orm';
import { db } from '../db.ts';
import { monitorChecks, monitorProjects, monitorState } from '../schema.ts';
import { sendAlert } from './alerts.ts';
import { has } from './config.ts';
import {
  DEPLOY_MAX_MS,
  checkCoolify,
  deployExplainsFailure,
  latestDeployment,
  listApps,
  listServers,
  type CoolifyServer
} from './coolify.ts';
import { scanDeps, type DepsReport } from './deps.ts';
import { checkHealth, type HealthResult } from './health.ts';
import { checkSentry } from './sentry.ts';
import { checkVersion, tokenFor, type VersionReport } from './version.ts';

export type Project = typeof monitorProjects.$inferSelect;
export type State = typeof monitorState.$inferSelect;

/** Alert after this many failed checks in a row, so one blip doesn't wake anyone. */
const FAILS_BEFORE_ALERT = 2;

export async function enabledProjects(): Promise<Project[]> {
  return db.select().from(monitorProjects).where(eq(monitorProjects.enabled, true));
}

export async function getState(projectId: number): Promise<State | null> {
  const [row] = await db.select().from(monitorState).where(eq(monitorState.projectId, projectId));
  return row ?? null;
}

async function saveState(projectId: number, values: Partial<Omit<State, 'projectId'>>): Promise<void> {
  await db
    .insert(monitorState)
    .values({ projectId, ...values })
    .onDuplicateKeyUpdate({ set: values });
}

function duration(ms: number): string {
  const min = Math.round(ms / 60000);
  if (min < 1) return 'less than a minute';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

/* ---------- Health ---------- */

/**
 * Whether a failing check is down to a Coolify deploy of the app: one is queued or running, or ended in the
 * last few minutes. Only for projects linked to a Coolify app, and only for the first 10 minutes of failing.
 */
async function failingFromDeploy(project: Project, state: State | null, now: Date): Promise<boolean> {
  if (!project.coolifyUuid || !has.coolify()) return false;
  const failingSince = state?.downSince ?? now;
  if (now.getTime() - failingSince.getTime() > DEPLOY_MAX_MS) return false;
  try {
    return deployExplainsFailure(await latestDeployment(project.coolifyUuid), now.getTime());
  } catch (err) {
    console.error(`Monitor: couldn't ask Coolify about ${project.name}'s deploys:`, err);
    return false;
  }
}

export async function runHealth(project: Project): Promise<HealthResult | null> {
  if (!project.healthUrl) return null;
  let result = await checkHealth(project.healthUrl, project.healthToken);
  const state = await getState(project.id);
  const now = new Date();

  if (result.state === 'down' && (await failingFromDeploy(project, state, now))) {
    result = { ...result, state: 'deploying', error: `Deploying${result.error ? `: ${result.error}` : ''}`.slice(0, 300) };
  }

  await db.insert(monitorChecks).values({
    projectId: project.id,
    checkedAt: now,
    state: result.state,
    httpStatus: result.httpStatus,
    ms: result.ms,
    error: result.error
  });

  if (result.state === 'deploying') {
    // Not counted towards an alert. Keep when the failing started, so a deploy that runs too long becomes downtime;
    // and keep any earlier alert, so a deploy that fixes an outage still sends "back up".
    await saveState(project.id, { health: result, downSince: state?.downSince ?? now });
  } else if (result.state === 'down') {
    const failCount = (state?.failCount ?? 0) + 1;
    const downSince = state?.downSince ?? now;
    const alert = failCount >= FAILS_BEFORE_ALERT && !state?.alertedDown;
    await saveState(project.id, { health: result, failCount, downSince, alertedDown: alert || !!state?.alertedDown });
    if (alert) {
      await sendAlert({
        title: `${project.name} is down`,
        message: `${project.healthUrl}\n${result.error ?? 'No answer'}\n\nFailing since ${downSince.toUTCString()}.`,
        level: 'urgent',
        tags: ['rotating_light']
      });
    }
  } else {
    await saveState(project.id, { health: result, failCount: 0, downSince: null, alertedDown: false });
    if (state?.alertedDown) {
      const since = state.downSince ? ` after ${duration(now.getTime() - state.downSince.getTime())}` : '';
      await sendAlert({
        title: `${project.name} is back up`,
        message: `${project.healthUrl} is answering again${since}.`,
        level: 'info',
        tags: ['white_check_mark']
      });
    }
  }
  return result;
}

/* ---------- Version ---------- */

export async function runVersion(project: Project): Promise<VersionReport | null> {
  if (!project.versionUrl) return null;
  const state = await getState(project.id);
  const report = await checkVersion(
    project.versionUrl,
    tokenFor(project.versionUrl, project.healthUrl, project.healthToken),
    (state?.version as VersionReport | null) ?? null
  );
  await saveState(project.id, { version: report, versionCheckedAt: new Date(report.checkedAt) });
  return report;
}

/* ---------- Dependencies ---------- */

export async function runDeps(project: Project): Promise<DepsReport | null> {
  if (!project.githubRepo) return null;
  const report = await scanDeps(project.githubRepo);
  const state = await getState(project.id);

  // Alert once per critical or high vulnerability; when the scan fails, keep what was alerted before.
  const serious = report.vulns.filter((v) => v.severity === 'critical' || v.severity === 'high');
  const keys = serious.map((v) => `${v.id}:${v.name}`);
  const already = new Set(state?.alertedVulns ?? []);
  const fresh = serious.filter((v) => !already.has(`${v.id}:${v.name}`));

  await saveState(project.id, {
    deps: report,
    depsCheckedAt: new Date(report.checkedAt),
    alertedVulns: report.error ? (state?.alertedVulns ?? []) : keys
  });

  if (!report.error && fresh.length) {
    const lines = fresh.map(
      (v) => `• ${v.severity.toUpperCase()}: ${v.name} ${v.version}${v.fixed ? ` (fixed in ${v.fixed})` : ''}\n  ${v.summary}\n  ${v.url}`
    );
    await sendAlert({
      title: `${project.name}: ${fresh.length} new security ${fresh.length === 1 ? 'vulnerability' : 'vulnerabilities'}`,
      message: lines.join('\n\n'),
      level: fresh.some((v) => v.severity === 'critical') ? 'urgent' : 'warning',
      tags: ['lock']
    });
  }
  return report;
}

/* ---------- Sentry ---------- */

export async function runSentry(project: Project) {
  if (!project.sentryProject || !has.sentry()) return null;
  const report = await checkSentry(project.sentryProject).catch((err) => ({
    checkedAt: new Date().toISOString(),
    error: err instanceof Error ? err.message : String(err),
    unresolved: 0,
    more: false,
    events24h: 0,
    new24h: 0,
    top: []
  }));
  await saveState(project.id, { sentry: report, sentryCheckedAt: new Date(report.checkedAt) });
  return report;
}

/* ---------- Coolify ---------- */

/** The servers, as last seen. Shown at the top of the page. */
export let coolifyServers: { checkedAt: string; servers: CoolifyServer[]; error?: string } | null = null;

export async function runCoolify(projects: Project[]): Promise<void> {
  if (!has.coolify()) return;
  const checkedAt = new Date().toISOString();
  try {
    coolifyServers = { checkedAt, servers: await listServers() };
  } catch (err) {
    coolifyServers = { checkedAt, servers: [], error: err instanceof Error ? err.message : String(err) };
  }

  const linked = projects.filter((p) => p.coolifyUuid);
  if (!linked.length) return;
  let apps;
  try {
    apps = await listApps();
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    for (const p of linked)
      await saveState(p.id, {
        coolify: { checkedAt, error, app: null, state: null, health: null, deployments: [], appUrl: null },
        coolifyCheckedAt: new Date(checkedAt)
      });
    return;
  }

  for (const p of linked) {
    const report = await checkCoolify(p.coolifyUuid!, apps).catch((err) => ({
      checkedAt,
      error: err instanceof Error ? err.message : String(err),
      app: null,
      state: null,
      health: null,
      deployments: [],
      appUrl: null
    }));
    const state = await getState(p.id);
    const latest = report.deployments[0];
    const failed = latest?.status === 'failed' && latest.uuid !== state?.alertedDeployment;
    await saveState(p.id, {
      coolify: report,
      coolifyCheckedAt: new Date(checkedAt),
      ...(failed ? { alertedDeployment: latest!.uuid } : {})
    });
    if (failed) {
      await sendAlert({
        title: `${p.name}: deploy failed`,
        message: `The latest Coolify deployment failed${latest!.message ? `: "${latest!.message}"` : ''}.${latest!.url ? `\n\n${latest!.url}` : ''}`,
        level: 'warning',
        tags: ['x']
      });
    }
  }
}

/** Everything Coolify can tell us for the project editor's app picker. */
export { listApps as coolifyApps };

/* ---------- Housekeeping ---------- */

export async function pruneChecks(): Promise<void> {
  await db.delete(monitorChecks).where(lt(monitorChecks.checkedAt, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)));
}

/** Uptime and a 24-hour strip of half-hour buckets, for every project at once. Checks during a deploy aren't counted in uptime. */
export async function uptimeSummary() {
  const day = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const week = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  const [totals] = (await db.execute(sql`
    SELECT project_id AS projectId,
      SUM(checked_at > ${day} AND state IN ('ok', 'degraded')) AS up24, SUM(checked_at > ${day} AND state <> 'deploying') AS n24,
      SUM(state IN ('ok', 'degraded')) AS up7, SUM(state <> 'deploying') AS n7
    FROM ${monitorChecks} WHERE checked_at > ${week} GROUP BY project_id`)) as unknown as [any[]];

  const [buckets] = (await db.execute(sql`
    SELECT project_id AS projectId, FLOOR(UNIX_TIMESTAMP(checked_at) / 1800) AS b,
      ROUND(AVG(ms)) AS ms, SUM(state = 'down') AS down, SUM(state = 'degraded') AS degraded,
      SUM(state = 'deploying') AS deploying, COUNT(*) AS n
    FROM ${monitorChecks} WHERE checked_at > ${day} GROUP BY project_id, b`)) as unknown as [any[]];

  const out = new Map<number, { uptime24h: number | null; uptime7d: number | null; strip: (null | { ms: number | null; down: number; degraded: number; deploying: number; n: number })[] }>();
  const nowBucket = Math.floor(Date.now() / 1000 / 1800);
  const ensure = (id: number) => {
    if (!out.has(id)) out.set(id, { uptime24h: null, uptime7d: null, strip: Array(48).fill(null) });
    return out.get(id)!;
  };
  for (const t of totals) {
    const e = ensure(Number(t.projectId));
    e.uptime24h = Number(t.n24) ? Number(t.up24) / Number(t.n24) : null;
    e.uptime7d = Number(t.n7) ? Number(t.up7) / Number(t.n7) : null;
  }
  for (const b of buckets) {
    const i = 47 - (nowBucket - Number(b.b));
    if (i < 0 || i > 47) continue;
    ensure(Number(b.projectId)).strip[i] = {
      ms: b.ms == null ? null : Number(b.ms),
      down: Number(b.down),
      degraded: Number(b.degraded),
      deploying: Number(b.deploying),
      n: Number(b.n)
    };
  }
  return out;
}

/** The last checks for one project, newest first, for the details view. */
export async function recentChecks(projectId: number, limit = 30) {
  return db
    .select({ checkedAt: monitorChecks.checkedAt, state: monitorChecks.state, httpStatus: monitorChecks.httpStatus, ms: monitorChecks.ms, error: monitorChecks.error })
    .from(monitorChecks)
    .where(and(eq(monitorChecks.projectId, projectId)))
    .orderBy(sql`${monitorChecks.checkedAt} DESC`, sql`${monitorChecks.id} DESC`)
    .limit(limit);
}
