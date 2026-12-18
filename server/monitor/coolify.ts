/** Coolify: each app's container status and recent deployments. Needs only a read-only API token. */
import { config, get } from './config.ts';

export interface CoolifyApp {
  uuid: string;
  name: string;
  fqdn: string | null;
  status: string | null;
  gitRepository: string | null;
  gitBranch: string | null;
  healthCheckPath: string | null;
}

export interface CoolifyDeployment {
  uuid: string;
  status: string;
  commit: string | null;
  message: string | null;
  createdAt: string;
  updatedAt: string;
  url: string | null;
}

export interface CoolifyReport {
  checkedAt: string;
  error?: string;
  app: CoolifyApp | null;
  /** e.g. running, exited, restarting. */
  state: string | null;
  /** e.g. healthy, unhealthy, unknown. */
  health: string | null;
  deployments: CoolifyDeployment[];
  appUrl: string | null;
}

export interface CoolifyServer {
  name: string;
  reachable: boolean;
  usable: boolean;
}

async function api<T>(path: string): Promise<T> {
  const res = await get(`${config.coolify.url}/api/v1${path}`, {
    headers: { authorization: `Bearer ${config.coolify.token}`, accept: 'application/json' }
  });
  if (res.status === 401 || res.status === 403) throw new Error('Coolify refused the API token');
  if (!res.ok) throw new Error(`Coolify answered ${res.status} for ${path}`);
  return (await res.json()) as T;
}

export async function listApps(): Promise<CoolifyApp[]> {
  const apps = await api<any[]>('/applications');
  return apps
    .map((a) => ({
      uuid: String(a.uuid),
      name: String(a.name ?? a.uuid),
      fqdn: a.fqdn || null,
      status: a.status || null,
      gitRepository: a.git_repository || null,
      gitBranch: a.git_branch || null,
      healthCheckPath: a.health_check_enabled ? a.health_check_path || null : null
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function listServers(): Promise<CoolifyServer[]> {
  const servers = await api<any[]>('/servers');
  return servers.map((s) => ({
    name: String(s.name),
    reachable: !!(s.settings?.is_reachable ?? s.is_reachable),
    usable: !!(s.settings?.is_usable ?? s.is_usable)
  }));
}

function toDeployment(d: any): CoolifyDeployment {
  return {
    uuid: String(d.deployment_uuid),
    status: String(d.status),
    commit: d.commit ? String(d.commit).slice(0, 40) : null,
    message: d.commit_message ? String(d.commit_message).split('\n')[0]!.slice(0, 200) : null,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
    url: d.deployment_url ? `${config.coolify.url}${String(d.deployment_url).startsWith('/') ? '' : '/'}${d.deployment_url}` : null
  };
}

/** The app's most recent deployment, or null. */
export async function latestDeployment(uuid: string): Promise<CoolifyDeployment | null> {
  const res = await api<{ deployments?: any[] }>(`/deployments/applications/${encodeURIComponent(uuid)}?take=1`);
  const d = res.deployments?.[0];
  return d ? toDeployment(d) : null;
}

/* ---------- Deploys and downtime ---------- */

/** After a deploy ends, failures this soon afterwards still count as the deploy (the new container starting). */
export const DEPLOY_GRACE_MS = 5 * 60_000;
/** A deploy that keeps an app failing longer than this is downtime after all. */
export const DEPLOY_MAX_MS = 10 * 60_000;

/** Coolify's timestamps are UTC; one without a zone would otherwise be read as local time. */
export function parseCoolifyTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** Whether this deployment explains a failing health check at `now`: it's queued or running, or ended within the grace period. */
export function deployExplainsFailure(dep: Pick<CoolifyDeployment, 'status' | 'createdAt' | 'updatedAt'> | null, now: number): boolean {
  if (!dep) return false;
  if (dep.status === 'queued' || dep.status === 'in_progress') return true;
  const ended = parseCoolifyTime(dep.updatedAt) ?? parseCoolifyTime(dep.createdAt);
  return ended !== null && now - ended >= -60_000 && now - ended <= DEPLOY_GRACE_MS;
}

/** `apps` is the full list, fetched once per round and shared by every project. */
export async function checkCoolify(uuid: string, apps: CoolifyApp[]): Promise<CoolifyReport> {
  const checkedAt = new Date().toISOString();
  const app = apps.find((a) => a.uuid === uuid) ?? null;
  if (!app) return { checkedAt, error: 'Coolify has no application with this ID', app: null, state: null, health: null, deployments: [], appUrl: null };

  const [state, health] = (app.status || '').split(':');
  const res = await api<{ deployments?: any[] }>(`/deployments/applications/${encodeURIComponent(uuid)}?take=5`);
  const deployments = (res.deployments ?? []).map(toDeployment);
  return {
    checkedAt,
    app,
    state: state || null,
    health: health || null,
    deployments,
    // The deployment URL ends in /deployment/<uuid>; the app's page is the part before it.
    appUrl: deployments[0]?.url?.replace(/\/deployment\/[^/]+$/, '') ?? null
  };
}
