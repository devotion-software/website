/** Sentry: unresolved issues and the last 24 hours of events, per project. Read-only. */
import { config, get } from './config.ts';

export interface SentryIssue {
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

export interface SentryReport {
  checkedAt: string;
  error?: string;
  url?: string;
  unresolved: number;
  /** True when there are more unresolved issues than were fetched (100). */
  more: boolean;
  events24h: number;
  new24h: number;
  top: SentryIssue[];
}

export async function checkSentry(projectSlug: string): Promise<SentryReport> {
  const { url, org, token } = config.sentry;
  const checkedAt = new Date().toISOString();
  // The web app lives on sentry.io even for EU (de.sentry.io) API hosts.
  const projectUrl = `${url.replace(/:\/\/(de|us)\./, '://')}/organizations/${encodeURIComponent(org!)}/projects/${encodeURIComponent(projectSlug)}/`;
  const empty = { checkedAt, url: projectUrl, unresolved: 0, more: false, events24h: 0, new24h: 0, top: [] };

  const api = `${url}/api/0/projects/${encodeURIComponent(org!)}/${encodeURIComponent(projectSlug)}/issues/?query=${encodeURIComponent('is:unresolved')}&statsPeriod=24h&limit=100`;
  const res = await get(api, { headers: { authorization: `Bearer ${token}` } });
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
    checkedAt,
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
