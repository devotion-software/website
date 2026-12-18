/**
 * Daily dependency scan of a project's GitHub repo:
 *   - available updates for the dependencies it lists (npm and crates.io)
 *   - known vulnerabilities in everything its lockfiles install, from OSV.dev
 * Reads the repo, so it covers apps without a server (Commitment, Rowmance) too.
 */
import { config, errorText, get } from './config.ts';
import {
  IGNORED_DIR,
  compareVersions,
  cvss3Score,
  parseBunLock,
  parseCargo,
  parsePackageJson,
  parsePackageLock,
  updateKind,
  type Direct,
  type Ecosystem,
  type Locked,
  type Parsed
} from './deps-parse.ts';

/** `notice`: not a vulnerability, e.g. a RustSec "unmaintained" or "unsound" advisory. */
export type Severity = 'critical' | 'high' | 'moderate' | 'low' | 'unknown' | 'notice';

export interface PackageInfo extends Direct {
  latest: string | null;
  update: 'major' | 'minor' | 'patch' | null;
}

export interface VulnInfo {
  id: string;
  aliases: string[];
  summary: string;
  severity: Severity;
  ecosystem: Ecosystem;
  name: string;
  version: string;
  fixed: string | null;
  direct: boolean;
  url: string;
}

export interface DepsReport {
  checkedAt: string;
  error?: string;
  repo: string;
  branch?: string;
  /** The lockfiles and manifests read. */
  files: string[];
  packages: PackageInfo[];
  vulns: VulnInfo[];
  counts: {
    packages: number;
    locked: number;
    outdated: number;
    major: number;
    minor: number;
    patch: number;
    /** Vulnerabilities, not counting notices. */
    vulns: number;
    notices: number;
    critical: number;
    high: number;
  };
}

const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'moderate', 'low', 'unknown', 'notice'];

/* ---------- GitHub ---------- */

function github(path: string) {
  return get(`https://api.github.com${path}`, {
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(config.github.token ? { authorization: `Bearer ${config.github.token}` } : {})
    }
  });
}

async function githubError(res: Response, repo: string): Promise<string> {
  if (res.status === 404) return `GitHub has no repo ${repo}${config.github.token ? '' : ' (or it is private: set GITHUB_TOKEN)'}`;
  if (res.status === 403 || res.status === 429)
    return `GitHub rate limit reached${config.github.token ? '' : ': set GITHUB_TOKEN for a higher limit'}`;
  return `GitHub answered ${res.status}`;
}

/** raw.githubusercontent.com doesn't count against the API rate limit for public repos. */
async function rawFile(repo: string, ref: string, path: string): Promise<string> {
  const url = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/${path.split('/').map(encodeURIComponent).join('/')}`;
  let res = await get(url, { timeoutMs: 30_000 });
  // Private repos: fall back to the contents API with the token.
  if (res.status === 404 && config.github.token) {
    res = await get(`https://api.github.com/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`, {
      timeoutMs: 30_000,
      headers: { accept: 'application/vnd.github.raw', authorization: `Bearer ${config.github.token}` }
    });
  }
  if (!res.ok) throw new Error(`Couldn't read ${path} (${res.status})`);
  return res.text();
}

/* ---------- Registries (latest versions), cached for 6 hours across projects ---------- */

const LATEST_TTL = 6 * 60 * 60 * 1000;
const latestCache = new Map<string, { at: number; version: string | null }>();

async function npmLatest(name: string): Promise<string | null> {
  const res = await get(`https://registry.npmjs.org/-/package/${name.replace('/', '%2F')}/dist-tags`);
  if (!res.ok) return null;
  const tags = (await res.json()) as Record<string, string>;
  return tags.latest ?? null;
}

let lastCratesCall = 0;
async function crateLatest(name: string): Promise<string | null> {
  // crates.io asks crawlers for at most one request a second.
  const wait = lastCratesCall + 1000 - Date.now();
  if (wait > 0) await Bun.sleep(wait);
  lastCratesCall = Date.now();
  const res = await get(`https://crates.io/api/v1/crates/${encodeURIComponent(name)}`);
  if (!res.ok) return null;
  const data = (await res.json()) as { crate?: { max_stable_version?: string; max_version?: string } };
  return data.crate?.max_stable_version || data.crate?.max_version || null;
}

async function latestVersion(ecosystem: Ecosystem, name: string): Promise<string | null> {
  const key = `${ecosystem}:${name}`;
  const hit = latestCache.get(key);
  if (hit && Date.now() - hit.at < LATEST_TTL) return hit.version;
  let version: string | null = null;
  try {
    version = ecosystem === 'npm' ? await npmLatest(name) : await crateLatest(name);
  } catch {}
  latestCache.set(key, { at: Date.now(), version });
  return version;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    })
  );
  return out;
}

/* ---------- OSV.dev (vulnerabilities) ---------- */

const vulnCache = new Map<string, { at: number; data: any }>();

async function osvVuln(id: string): Promise<any | null> {
  const hit = vulnCache.get(id);
  if (hit && Date.now() - hit.at < 24 * 60 * 60 * 1000) return hit.data;
  const res = await get(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`);
  if (!res.ok) return null;
  const data = await res.json();
  vulnCache.set(id, { at: Date.now(), data });
  return data;
}

function severityOf(v: any): Severity {
  // GitHub advisories give a severity word.
  const s = String(v?.database_specific?.severity ?? '').toLowerCase();
  if (s === 'critical' || s === 'high' || s === 'moderate' || s === 'low') return s;
  if (s === 'medium') return 'moderate';
  // RustSec keeps its details on each affected package: notices that aren't vulnerabilities (unmaintained, unsound)…
  const specific = (v?.affected ?? []).map((a: any) => a?.database_specific ?? {});
  if (specific.some((d: any) => d.informational)) return 'notice';
  // …and a CVSS vector, as does the advisory's own severity list.
  const vectors = [
    ...specific.map((d: any) => d.cvss),
    ...(v?.severity ?? []).filter((x: any) => /^CVSS_V3/.test(x?.type)).map((x: any) => x.score)
  ];
  const score = Math.max(-1, ...vectors.map((x: unknown) => cvss3Score(typeof x === 'string' ? x : null) ?? -1));
  if (score >= 9) return 'critical';
  if (score >= 7) return 'high';
  if (score >= 4) return 'moderate';
  if (score > 0) return 'low';
  return 'unknown';
}

/** The lowest fixed version above the installed one, from the advisory's affected ranges. */
function fixedVersion(v: any, ecosystem: Ecosystem, name: string, version: string): string | null {
  const fixes: string[] = [];
  for (const a of v?.affected ?? []) {
    if (a?.package?.name !== name || a?.package?.ecosystem !== ecosystem) continue;
    for (const r of a.ranges ?? []) for (const e of r.events ?? []) if (e.fixed) fixes.push(e.fixed);
  }
  return fixes.filter((f) => compareVersions(f, version) > 0).sort(compareVersions)[0] ?? null;
}

async function findVulns(locked: Locked[], directNames: Set<string>): Promise<VulnInfo[]> {
  const hits: { pkg: Locked; ids: string[] }[] = [];
  for (let i = 0; i < locked.length; i += 1000) {
    const batch = locked.slice(i, i + 1000);
    const res = await get('https://api.osv.dev/v1/querybatch', {
      method: 'POST',
      timeoutMs: 60_000,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ queries: batch.map((p) => ({ package: { name: p.name, ecosystem: p.ecosystem }, version: p.version })) })
    });
    if (!res.ok) throw new Error(`OSV.dev answered ${res.status}`);
    const { results } = (await res.json()) as { results: { vulns?: { id: string }[] }[] };
    results.forEach((r, j) => r.vulns?.length && hits.push({ pkg: batch[j]!, ids: r.vulns.map((v) => v.id) }));
  }

  const out: VulnInfo[] = [];
  for (const { pkg, ids } of hits) {
    const details = (await mapLimit(ids, 6, osvVuln)).filter(Boolean);
    // One advisory often appears under several IDs (GHSA, CVE, RUSTSEC): keep one, with the worst severity.
    const kept: VulnInfo[] = [];
    for (const v of details) {
      const aliases: string[] = v.aliases ?? [];
      const info: VulnInfo = {
        id: v.id,
        aliases,
        summary: String(v.summary || v.details || '').split('\n')[0]!.slice(0, 200),
        severity: severityOf(v),
        ecosystem: pkg.ecosystem,
        name: pkg.name,
        version: pkg.version,
        fixed: fixedVersion(v, pkg.ecosystem, pkg.name, pkg.version),
        direct: directNames.has(`${pkg.ecosystem}:${pkg.name}`),
        url: `https://osv.dev/vulnerability/${encodeURIComponent(v.id)}`
      };
      const same = kept.find((k) => k.aliases.includes(info.id) || info.aliases.includes(k.id));
      if (!same) kept.push(info);
      else {
        if (SEVERITY_ORDER.indexOf(info.severity) < SEVERITY_ORDER.indexOf(same.severity)) same.severity = info.severity;
        same.fixed ??= info.fixed;
        same.aliases = [...new Set([...same.aliases, ...info.aliases, info.id])];
      }
    }
    // The same advisory against several installed versions of a package is one row, listing each version.
    for (const k of kept) {
      const prev = out.find((o) => o.id === k.id && o.name === k.name && o.ecosystem === k.ecosystem);
      if (!prev) {
        out.push(k);
        continue;
      }
      prev.version = [...new Set([...prev.version.split(', '), k.version])].sort(compareVersions).join(', ');
      if (k.fixed) prev.fixed = [...new Set([...(prev.fixed?.split(', ') ?? []), k.fixed])].sort(compareVersions).join(', ');
    }
  }
  return out.sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.name.localeCompare(b.name)
  );
}

/* ---------- The scan ---------- */

const LOCKS = new Set(['bun.lock', 'package-lock.json', 'Cargo.lock']);
const MAX_FILES = 25;

export async function scanDeps(repo: string): Promise<DepsReport> {
  const checkedAt = new Date().toISOString();
  const report: DepsReport = {
    checkedAt,
    repo,
    files: [],
    packages: [],
    vulns: [],
    counts: { packages: 0, locked: 0, outdated: 0, major: 0, minor: 0, patch: 0, vulns: 0, notices: 0, critical: 0, high: 0 }
  };

  try {
    const repoRes = await github(`/repos/${repo}`);
    if (!repoRes.ok) return { ...report, error: await githubError(repoRes, repo) };
    const branch = ((await repoRes.json()) as { default_branch: string }).default_branch;
    report.branch = branch;

    const treeRes = await github(`/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
    if (!treeRes.ok) return { ...report, error: await githubError(treeRes, repo) };
    const tree = (await treeRes.json()) as { tree: { path: string; type: string }[] };
    const paths = tree.tree.filter((t) => t.type === 'blob' && !IGNORED_DIR.test(t.path)).map((t) => t.path);
    const name = (p: string) => p.slice(p.lastIndexOf('/') + 1);
    const dir = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

    const locks = paths.filter((p) => LOCKS.has(name(p))).slice(0, MAX_FILES);
    // A package.json is covered when a JS lockfile sits in its folder or a parent (workspaces).
    const covered = (p: string) =>
      locks.some((l) => name(l) !== 'Cargo.lock' && (dir(l) === '' || dir(p) === dir(l) || dir(p).startsWith(dir(l) + '/')));
    const loosePackageJsons = paths.filter((p) => name(p) === 'package.json' && !covered(p)).slice(0, 5);

    const parsed: Parsed[] = [];
    for (const lock of locks) {
      const text = await rawFile(repo, branch, lock);
      report.files.push(lock);
      if (name(lock) === 'bun.lock') parsed.push(parseBunLock(text, lock));
      else if (name(lock) === 'package-lock.json') parsed.push(parsePackageLock(text, lock));
      else {
        // Cargo: the Cargo.toml beside the lock, plus its workspace members.
        const base = dir(lock);
        const rootPath = base ? `${base}/Cargo.toml` : 'Cargo.toml';
        if (!paths.includes(rootPath)) continue;
        const manifests = [{ path: rootPath, text: await rawFile(repo, branch, rootPath) }];
        const members: string[] = (Bun.TOML.parse(manifests[0]!.text) as any)?.workspace?.members ?? [];
        for (const m of members.filter((m) => !m.includes('*')).slice(0, 10)) {
          const p = base ? `${base}/${m}/Cargo.toml` : `${m}/Cargo.toml`;
          if (paths.includes(p)) manifests.push({ path: p, text: await rawFile(repo, branch, p) });
        }
        report.files.push(...manifests.map((m) => m.path));
        parsed.push(parseCargo(manifests, text, Bun.TOML.parse));
      }
    }
    for (const p of loosePackageJsons) {
      report.files.push(p);
      parsed.push(parsePackageJson(await rawFile(repo, branch, p), p));
    }
    if (!report.files.length) return { ...report, error: 'No package.json, bun.lock, package-lock.json or Cargo.lock found' };

    const direct = parsed.flatMap((p) => p.direct);
    const locked = parsed.flatMap((p) => p.locked);

    // Latest versions: one lookup per package, then shared by every place it's used.
    const unique = [...new Map(direct.map((d) => [`${d.ecosystem}:${d.name}`, d])).values()];
    const npm = unique.filter((d) => d.ecosystem === 'npm');
    const crates = unique.filter((d) => d.ecosystem === 'crates.io');
    const latest = new Map<string, string | null>();
    await mapLimit(npm, 8, async (d) => latest.set(`npm:${d.name}`, await latestVersion('npm', d.name)));
    for (const d of crates) latest.set(`crates.io:${d.name}`, await latestVersion('crates.io', d.name));

    report.packages = direct
      .map((d) => {
        const l = latest.get(`${d.ecosystem}:${d.name}`) ?? null;
        return { ...d, latest: l, update: updateKind(d.current, l) };
      })
      .sort((a, b) => a.where.localeCompare(b.where) || Number(a.dev) - Number(b.dev) || a.name.localeCompare(b.name));

    report.vulns = await findVulns(
      [...new Map(locked.map((l) => [`${l.ecosystem}:${l.name}@${l.version}`, l])).values()],
      new Set(direct.map((d) => `${d.ecosystem}:${d.name}`))
    );

    const outdated = report.packages.filter((p) => p.update);
    report.counts = {
      packages: new Set(report.packages.map((p) => `${p.ecosystem}:${p.name}`)).size,
      locked: locked.length,
      outdated: new Set(outdated.map((p) => `${p.ecosystem}:${p.name}`)).size,
      major: outdated.filter((p) => p.update === 'major').length,
      minor: outdated.filter((p) => p.update === 'minor').length,
      patch: outdated.filter((p) => p.update === 'patch').length,
      vulns: report.vulns.filter((v) => v.severity !== 'notice').length,
      notices: report.vulns.filter((v) => v.severity === 'notice').length,
      critical: report.vulns.filter((v) => v.severity === 'critical').length,
      high: report.vulns.filter((v) => v.severity === 'high').length
    };
    return report;
  } catch (err) {
    return { ...report, error: errorText(err) };
  }
}
