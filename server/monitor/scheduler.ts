/**
 * Runs the monitor's jobs in the background. One tick a minute:
 *   health     every minute
 *   Coolify    every 5 minutes
 *   version    every 5 minutes
 *   Sentry     every 10 minutes
 *   deps       once a day per project, judged by when it last ran, so restarts don't rescan
 *   pruning    once a day
 * Assumes a single instance of the site, like the rate limiters do.
 */
import { config } from './config.ts';
import { enabledProjects, getState, pruneChecks, runCoolify, runDeps, runHealth, runSentry, runVersion, type Project } from './jobs.ts';

const MINUTE = 60_000;
const DEPS_EVERY = 24 * 60 * MINUTE;

const last = { coolify: 0, sentry: 0, version: 0, prune: 0 };
/** Jobs in progress, so a slow one isn't started again on top of itself. Keyed like `health` or `deps:3`. */
export const running = new Set<string>();

async function once<T>(key: string, fn: () => Promise<T>): Promise<T | undefined> {
  if (running.has(key)) return;
  running.add(key);
  try {
    return await fn();
  } catch (err) {
    console.error(`Monitor job ${key} failed:`, err);
  } finally {
    running.delete(key);
  }
}

export const runNow = {
  health: (p: Project) => once(`health:${p.id}`, () => runHealth(p)),
  deps: (p: Project) => once(`deps:${p.id}`, () => runDeps(p)),
  sentry: (p: Project) => once(`sentry:${p.id}`, () => runSentry(p)),
  version: (p: Project) => once(`version:${p.id}`, () => runVersion(p)),
  coolify: (projects: Project[]) => once('coolify', () => runCoolify(projects))
};

async function tick(): Promise<void> {
  const projects = await enabledProjects();
  const now = Date.now();

  await Promise.all(projects.map((p) => runNow.health(p)));

  if (now - last.coolify >= 5 * MINUTE) {
    last.coolify = now;
    void runNow.coolify(projects);
  }
  if (now - last.version >= 5 * MINUTE) {
    last.version = now;
    void Promise.all(projects.map((p) => runNow.version(p)));
  }
  if (now - last.sentry >= 10 * MINUTE) {
    last.sentry = now;
    void Promise.all(projects.map((p) => runNow.sentry(p)));
  }
  if (now - last.prune >= 24 * 60 * MINUTE) {
    last.prune = now;
    void once('prune', pruneChecks);
  }

  // Dependency scans are slow (crates.io allows one request a second), so one at a time.
  void once('deps-round', async () => {
    for (const p of projects) {
      if (!p.githubRepo) continue;
      const state = await getState(p.id);
      if (state?.depsCheckedAt && now - state.depsCheckedAt.getTime() < DEPS_EVERY) continue;
      await runNow.deps(p);
    }
  });
}

export function startMonitor(): void {
  if (!config.enabled) {
    console.log('Monitor: background checks are off (MONITOR_ENABLED=false)');
    return;
  }
  const run = () => once('tick', tick);
  // Give the server a moment to start before the first round.
  setTimeout(run, 5_000);
  setInterval(run, MINUTE);
}
