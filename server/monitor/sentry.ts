/**
 * Sentry: unresolved issues and the last 24 hours of events. Read-only.
 * A monitor project can name several Sentry projects (an app with web, Android and iOS projects, say):
 * each is checked on its own, and the report adds them up and keeps each one's figures too.
 */
import { config, get } from './config.ts';

export interface SentryIssue {
  /** The Sentry project it's in, when the report covers several. */
  project?: string;
  shortId: string;
  title: string;
  culprit: string;
  level: string;
  events24h: number;
  users: number;
  lastSeen: string;
  firstSeen: string;
  url: string;
}

interface SentryCounts {
  error?: string;
  url?: string;
  unresolved: number;
  /** True when there are more unresolved issues than were fetched (100 a project). */
  more: boolean;
  events24h: number;
  new24h: number;
  top: SentryIssue[];
}

export interface SentryProjectReport extends SentryCounts {
  slug: string;
}

/** The totals across every Sentry project. `error` is set only when none of them could be read. */
export interface SentryReport extends SentryCounts {
  checkedAt: string;
  /** Each Sentry project's own figures, when there's more than one. */
  projects?: SentryProjectReport[];
}

const MAX_PROJECTS = 10;

/*
 * Sentry allows 5 requests a second on the issues endpoint, and "Check all now" (or the 10-minute
 * schedule) asks for every project at once. So every request goes through one queue that sends at
 * most one per INTERVAL_MS, and a 429 that still happens is retried after the wait Sentry asks for.
 */
const INTERVAL_MS = 250; // 4 a second, under Sentry's 5
const RETRIES = 3;
let nextSlot = 0;

/** Waits for this request's turn in the queue. */
function turn(): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + INTERVAL_MS;
  return at > now ? Bun.sleep(at - now) : Promise.resolve();
}

async function sentryGet(url: string, token: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    await turn();
    const res = await get(url, { headers: { authorization: `Bearer ${token}` } });
    if (res.status !== 429 || attempt >= RETRIES) return res;
    // Retry-After is in seconds; without it, wait a second, a little longer each time.
    const after = Number(res.headers.get('retry-after'));
    const waitMs = Number.isFinite(after) && after > 0 ? Math.min(after, 30) * 1000 : 1000 * (attempt + 1);
    await res.body?.cancel();
    nextSlot = Math.max(nextSlot, Date.now() + waitMs); // hold back the whole queue, not just this request
    await Bun.sleep(waitMs);
  }
}

/** The slugs in a project's Sentry field: `web, android ,ios` → ['web', 'android', 'ios']. */
export function sentrySlugs(field: string | null | undefined): string[] {
  return [...new Set((field ?? '').split(/[\s,]+/).filter(Boolean))];
}

/** Tidies the Sentry field from the edit form into `a,b,c`, or says what's wrong with it. */
export function normaliseSentryField(field: string): { value: string } | { error: string } {
  const slugs = sentrySlugs(field);
  if (slugs.length > MAX_PROJECTS) return { error: `Up to ${MAX_PROJECTS} Sentry projects, please.` };
  const bad = slugs.find((s) => !/^[\w.-]{1,100}$/.test(s));
  if (bad) return { error: `"${bad.slice(0, 40)}" doesn't look like a Sentry project slug.` };
  return { value: slugs.join(',') };
}

export async function checkSentry(field: string): Promise<SentryReport> {
  const checkedAt = new Date().toISOString();
  const slugs = sentrySlugs(field);
  const reports = await Promise.all(
    slugs.map((slug) =>
      checkProject(slug).catch(
        (err): SentryProjectReport => ({ ...emptyCounts(), slug, error: err instanceof Error ? err.message : String(err) })
      )
    )
  );
  if (reports.length === 1) {
    const { slug: _slug, ...only } = reports[0]!;
    return { checkedAt, ...only };
  }

  const ok = reports.filter((r) => !r.error);
  return {
    checkedAt,
    error: ok.length ? undefined : reports.map((r) => `${r.slug}: ${r.error}`).join(' · ').slice(0, 800),
    unresolved: ok.reduce((n, r) => n + r.unresolved, 0),
    more: ok.some((r) => r.more),
    events24h: ok.reduce((n, r) => n + r.events24h, 0),
    new24h: ok.reduce((n, r) => n + r.new24h, 0),
    top: ok
      .flatMap((r) => r.top)
      .sort((a, b) => b.events24h - a.events24h)
      .slice(0, 5),
    projects: reports
  };
}

const emptyCounts = (): SentryCounts => ({ unresolved: 0, more: false, events24h: 0, new24h: 0, top: [] });

async function checkProject(projectSlug: string): Promise<SentryProjectReport> {
  const { url, org, token } = config.sentry;
  // The web app lives on sentry.io even for EU (de.sentry.io) API hosts.
  const projectUrl = `${url.replace(/:\/\/(de|us)\./, '://')}/organizations/${encodeURIComponent(org!)}/projects/${encodeURIComponent(projectSlug)}/`;
  const empty = { ...emptyCounts(), slug: projectSlug, url: projectUrl };

  const api = `${url}/api/0/projects/${encodeURIComponent(org!)}/${encodeURIComponent(projectSlug)}/issues/?query=${encodeURIComponent('is:unresolved')}&statsPeriod=24h&limit=100`;
  const res = await sentryGet(api, token!);
  if (!res.ok) {
    // Sentry explains itself in `detail`; pass that on, since a 401/403 has several possible causes.
    const detail = await res
      .json()
      .then((b: any) => (typeof b?.detail === 'string' ? b.detail : null))
      .catch(() => null);
    const host = new URL(url).host;
    let error: string;
    if (res.status === 404) error = `Sentry has no project "${projectSlug}" in ${org}`;
    else if (res.status === 401)
      error = `Sentry (${host}) didn't accept the token: check SENTRY_AUTH_TOKEN is the whole token, with no quotes or "Bearer"`;
    else if (res.status === 403)
      error = `Sentry (${host}) refused access to ${org}/${projectSlug}: check SENTRY_ORG is the org the token belongs to, SENTRY_URL is the org's region, and the token has project:read and event:read`;
    else error = `Sentry (${host}) answered ${res.status}`;
    return { ...empty, error: (detail ? `${error}. Sentry said: "${detail}"` : error).slice(0, 400) };
  }

  const issues = (await res.json()) as any[];
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const parsed: SentryIssue[] = issues.map((i) => ({
    project: projectSlug,
    shortId: i.shortId,
    title: String(i.title ?? '').slice(0, 200),
    culprit: String(i.culprit ?? '').slice(0, 200),
    level: i.level,
    events24h: Array.isArray(i.stats?.['24h']) ? i.stats['24h'].reduce((n: number, [, c]: [number, number]) => n + c, 0) : 0,
    users: Number(i.userCount) || 0,
    lastSeen: i.lastSeen,
    firstSeen: i.firstSeen,
    url: i.permalink
  }));

  return {
    slug: projectSlug,
    url: projectUrl,
    unresolved: parsed.length,
    more: /rel="next"; results="true"/.test(res.headers.get('link') || ''),
    events24h: parsed.reduce((n, i) => n + i.events24h, 0),
    new24h: parsed.filter((i) => Date.parse(i.firstSeen) > dayAgo).length,
    top: parsed
      .filter((i) => i.events24h > 0)
      .sort((a, b) => b.events24h - a.events24h)
      .slice(0, 5)
  };
}
