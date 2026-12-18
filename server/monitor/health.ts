/**
 * Health checks. Any URL works: a 2xx answer is up. A @devotion/monitor
 * endpoint called with its token also reports version, commit and each check.
 */
import { USER_AGENT, errorText } from './config.ts';

/** `deploying`: failing while Coolify deploys the app. Set by jobs.ts, never by checkHealth. */
export type HealthState = 'ok' | 'degraded' | 'down' | 'deploying';

export interface HealthResult {
  state: HealthState;
  httpStatus: number | null;
  ms: number | null;
  error: string | null;
  checkedAt: string;
  /** From a @devotion/monitor endpoint with the right token. */
  details: MonitorDetails | null;
  /** Any other JSON body, trimmed, for the details view. */
  body: unknown;
}

type CheckInfo = { ok: boolean; critical?: boolean; ms?: number; note?: string; error?: string };

interface MonitorDetails {
  app?: string;
  version?: string | null;
  commit?: string | null;
  startedAt?: string;
  uptimeSeconds?: number;
  runtime?: string;
  checks?: Record<string, CheckInfo>;
}

const TIMEOUT_MS = 10_000;
const MAX_BODY = 64 * 1024;

export async function checkHealth(url: string, token: string | null): Promise<HealthResult> {
  const checkedAt = new Date().toISOString();
  const start = performance.now();
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        'user-agent': USER_AGENT,
        accept: 'application/json, */*',
        'cache-control': 'no-cache',
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (err) {
    const msg = errorText(err);
    return {
      state: 'down',
      httpStatus: null,
      ms: null,
      error: msg === 'Timed out' ? `No answer within ${TIMEOUT_MS / 1000} s` : msg,
      checkedAt,
      details: null,
      body: null
    };
  }
  const ms = Math.round(performance.now() - start);

  const text = (await res.text().catch(() => '')).slice(0, MAX_BODY);
  let json: any = null;
  if ((res.headers.get('content-type') || '').includes('json')) {
    try {
      json = JSON.parse(text);
    } catch {}
  }

  let state: HealthState = res.ok ? 'ok' : 'down';
  if (res.ok && json && typeof json === 'object') {
    if (json.ok === false || json.status === 'down') state = 'down';
    else if (json.status === 'degraded') state = 'degraded';
  }

  const isMonitor = typeof json?.format === 'string' && json.format.startsWith('devotion-monitor/');
  const details: MonitorDetails | null = isMonitor
    ? {
        app: json.app,
        version: json.version,
        commit: json.commit,
        startedAt: json.startedAt,
        uptimeSeconds: json.uptimeSeconds,
        runtime: json.runtime,
        checks: json.checks
      }
    : null;

  let error: string | null = null;
  if (state === 'down') {
    if (!res.ok) error = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
    else error = 'The health endpoint reported it is down';
    const failed = details?.checks && Object.entries(details.checks).filter(([, c]) => !c.ok);
    if (failed?.length) error += `: ${failed.map(([name, c]) => `${name} (${c.error || 'failed'})`).join(', ')}`;
  }

  const body = !isMonitor && json && JSON.stringify(json).length <= 4000 ? json : null;
  return { state, httpStatus: res.status, ms, error: error?.slice(0, 300) ?? null, checkedAt, details, body };
}
