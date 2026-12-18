/** Monitor settings, all from the environment. Every integration is optional. */

const env = (name: string) => process.env[name]?.trim() || undefined;
const trimSlash = (s: string) => s.replace(/\/+$/, '');

export const config = {
  /** Set MONITOR_ENABLED=false to stop the background checks (the page still works). */
  enabled: env('MONITOR_ENABLED') !== 'false',
  /** Public address of this site, for links in alerts. */
  siteUrl: trimSlash(env('SITE_URL') || 'https://devotion.software'),
  github: { token: env('GITHUB_TOKEN') },
  sentry: {
    token: env('SENTRY_AUTH_TOKEN'),
    org: env('SENTRY_ORG'),
    // EU-hosted organisations use https://de.sentry.io.
    url: trimSlash(env('SENTRY_URL') || 'https://sentry.io')
  },
  coolify: {
    url: env('COOLIFY_URL') ? trimSlash(env('COOLIFY_URL')!) : undefined,
    token: env('COOLIFY_TOKEN')
  },
  ntfy: {
    /** The full topic URL, e.g. https://ntfy.sh/devotion-alerts-<random>. */
    url: env('NTFY_URL'),
    token: env('NTFY_TOKEN')
  }
};

export const has = {
  sentry: () => !!(config.sentry.token && config.sentry.org),
  coolify: () => !!(config.coolify.url && config.coolify.token),
  ntfy: () => !!config.ntfy.url
};

export const USER_AGENT = 'DevotionMonitor/1 (+https://devotion.software)';

/** fetch with a timeout and our user agent. */
export function get(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 15_000, headers, ...rest } = init;
  return fetch(url, {
    ...rest,
    headers: { 'user-agent': USER_AGENT, ...(headers as Record<string, string>) },
    signal: AbortSignal.timeout(timeoutMs)
  });
}

/** Bun's network error codes, in words. */
const NETWORK_ERRORS: Record<string, string> = {
  ConnectionRefused: 'Connection refused',
  ConnectionClosed: 'Connection closed before an answer',
  ECONNRESET: 'Connection reset',
  ENOTFOUND: "The domain doesn't resolve",
  FailedToOpenSocket: "Couldn't open a connection",
  CERT_HAS_EXPIRED: 'The TLS certificate has expired',
  ERR_TLS_CERT_ALTNAME_INVALID: "The TLS certificate doesn't match the domain",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "The TLS certificate can't be verified"
};

export function errorText(err: unknown): string {
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) return 'Timed out';
  const code = (err as { code?: string })?.code;
  if (code && NETWORK_ERRORS[code]) return NETWORK_ERRORS[code];
  return (err instanceof Error ? err.message : String(err)).slice(0, 300);
}
