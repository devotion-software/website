/**
 * The live version of a project, from its version URL: any URL that answers JSON
 * with a top-level `version` field, e.g. a Tauri updater's latest.json, a
 * package.json, or a @devotion/monitor endpoint.
 */
import { errorText, get } from './config.ts';

export interface VersionReport {
  checkedAt: string;
  url: string;
  /** The version last read. Kept when a later read fails, so the page still shows it. */
  version: string | null;
  /** The version before the last change, and when it changed. Null until a change has been seen. */
  previous: string | null;
  changedAt: string | null;
  error?: string;
}

/** Reads the `version` field from a JSON body. Numbers are accepted and turned into strings. */
export function readVersion(body: unknown): string | null {
  const v = body && typeof body === 'object' ? (body as Record<string, unknown>).version : undefined;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t && t.length <= 100 ? t : null;
}

/** The token goes only to the same origin as the health URL, never to another site. */
export function tokenFor(versionUrl: string, healthUrl: string | null, token: string | null): string | null {
  if (!token || !healthUrl) return null;
  try {
    return new URL(versionUrl).origin === new URL(healthUrl).origin ? token : null;
  } catch {
    return null;
  }
}

export async function checkVersion(url: string, token: string | null, prev: VersionReport | null): Promise<VersionReport> {
  const checkedAt = new Date().toISOString();
  // A previous report for a different URL says nothing about this one.
  const last = prev?.url === url ? prev : null;
  const keep = { checkedAt, url, version: last?.version ?? null, previous: last?.previous ?? null, changedAt: last?.changedAt ?? null };

  let body: unknown;
  try {
    const res = await get(url, {
      timeoutMs: 10_000,
      headers: { accept: 'application/json', 'cache-control': 'no-cache', ...(token ? { authorization: `Bearer ${token}` } : {}) }
    });
    if (!res.ok) return { ...keep, error: `HTTP ${res.status}` };
    const text = (await res.text()).slice(0, 256 * 1024);
    try {
      body = JSON.parse(text);
    } catch {
      return { ...keep, error: "The answer isn't JSON" };
    }
  } catch (err) {
    return { ...keep, error: errorText(err) };
  }

  const version = readVersion(body);
  if (!version) return { ...keep, error: 'The JSON has no "version" field' };
  if (last?.version && last.version !== version) return { checkedAt, url, version, previous: last.version, changedAt: checkedAt };
  return { ...keep, version };
}
