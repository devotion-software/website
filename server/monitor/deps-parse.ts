/**
 * Reads dependency manifests and lockfiles: bun.lock, package-lock.json,
 * package.json (when there's no lockfile), Cargo.toml and Cargo.lock.
 * Pure functions, no network.
 */

export type Ecosystem = 'npm' | 'crates.io';

/** A dependency the project lists itself. */
export interface Direct {
  ecosystem: Ecosystem;
  name: string;
  range: string;
  /** The locked version, or the range's lowest version when there's no lockfile. */
  current: string | null;
  /** True when `current` was guessed from the range. */
  approx?: boolean;
  dev: boolean;
  /** Where it's declared, e.g. `packages/api` or `src-tauri`. Empty for the repo root. */
  where: string;
}

/** Every package in a lockfile, direct or not: what gets checked for vulnerabilities. */
export interface Locked {
  ecosystem: Ecosystem;
  name: string;
  version: string;
}

export interface Parsed {
  direct: Direct[];
  locked: Locked[];
}

/* ---------- Versions ---------- */

type SemVer = [number, number, number, string];

export function parseVersion(v: string | null | undefined): SemVer | null {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec((v ?? '').trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0), m[4] ?? ''];
}

/** Negative when a < b. A prerelease sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number);
  if (x[3] === y[3]) return 0;
  if (!x[3]) return 1;
  if (!y[3]) return -1;
  return x[3] < y[3] ? -1 : 1;
}

/** How big the jump to `latest` is. Under 0.x a minor bump is breaking, so it counts as major. */
export function updateKind(current: string | null, latest: string | null): 'major' | 'minor' | 'patch' | null {
  const c = parseVersion(current);
  const l = parseVersion(latest);
  if (!c || !l || compareVersions(latest!, current!) <= 0) return null;
  if (l[0] !== c[0]) return 'major';
  if (c[0] === 0 && l[1] !== c[1]) return 'major';
  if (l[1] !== c[1]) return 'minor';
  return 'patch';
}

/** The lowest version a range allows: `^1.2` → `1.2.0`. Null for `*`, tags and anything not a registry version. */
export function minVersion(range: string): string | null {
  const first = range.split('||')[0]!.trim().split(/\s+/)[0] ?? '';
  const cleaned = first.replace(/^[\^~>=<v]+/, '');
  if (!/^\d/.test(cleaned)) return null;
  const parts = cleaned.split('-')[0]!.split('.');
  if (parts.some((p) => /^[x*]$/i.test(p))) return null;
  const v = [parts[0] ?? '0', parts[1] ?? '0', parts[2] ?? '0'].join('.');
  return parseVersion(v) ? v : null;
}

/** Ranges that don't come from the registry. */
const NOT_REGISTRY = /^(workspace:|link:|file:|portal:|patch:|npm:|github:|git\+|git:|https?:|catalog:)|\//;

/* ---------- npm ---------- */

function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

const join = (a: string, b: string) => (a && b ? `${a}/${b}` : a || b);

/** bun.lock is JSON with trailing commas. */
export function parseJsonc(text: string): any {
  return JSON.parse(text.replace(/,(\s*[}\]])/g, '$1'));
}

function splitSpec(spec: string): [string, string] {
  const at = spec.lastIndexOf('@');
  return at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [spec, ''];
}

const DEP_FIELDS = [
  ['dependencies', false],
  ['optionalDependencies', false],
  ['devDependencies', true]
] as const;

export function parseBunLock(text: string, path: string): Parsed {
  const lock = parseJsonc(text);
  const base = dirOf(path);
  const packages: Record<string, unknown[]> = lock.packages ?? {};
  const direct: Direct[] = [];

  for (const [wsPath, ws] of Object.entries<any>(lock.workspaces ?? {})) {
    for (const [field, dev] of DEP_FIELDS) {
      for (const [name, range] of Object.entries<string>(ws[field] ?? {})) {
        if (NOT_REGISTRY.test(range)) continue;
        // A workspace that needs a different version from the hoisted one gets its own key.
        const entry = (ws.name && packages[`${ws.name}/${name}`]) || packages[name];
        const version = typeof entry?.[0] === 'string' ? splitSpec(entry[0])[1] : '';
        const locked = parseVersion(version) ? version : null;
        direct.push({
          ecosystem: 'npm',
          name,
          range,
          current: locked ?? minVersion(range),
          approx: !locked || undefined,
          dev,
          where: join(base, wsPath)
        });
      }
    }
  }

  const locked: Locked[] = [];
  for (const entry of Object.values(packages)) {
    if (typeof entry?.[0] !== 'string') continue;
    const [name, version] = splitSpec(entry[0]);
    if (parseVersion(version)) locked.push({ ecosystem: 'npm', name, version });
  }
  return { direct, locked: dedupe(locked) };
}

export function parsePackageLock(text: string, path: string): Parsed {
  const lock = JSON.parse(text);
  const base = dirOf(path);
  const packages: Record<string, any> = lock.packages ?? {};
  const direct: Direct[] = [];

  for (const [pkgPath, pkg] of Object.entries(packages)) {
    if (pkgPath.includes('node_modules/')) continue; // only the root and workspaces declare direct deps
    for (const [field, dev] of DEP_FIELDS) {
      for (const [name, range] of Object.entries<string>(pkg[field] ?? {})) {
        if (NOT_REGISTRY.test(range)) continue;
        const entry = packages[join(pkgPath, `node_modules/${name}`)] ?? packages[`node_modules/${name}`];
        const locked = parseVersion(entry?.version) ? (entry.version as string) : null;
        direct.push({
          ecosystem: 'npm',
          name,
          range,
          current: locked ?? minVersion(range),
          approx: !locked || undefined,
          dev,
          where: join(base, pkgPath)
        });
      }
    }
  }

  const locked: Locked[] = [];
  for (const [pkgPath, pkg] of Object.entries(packages)) {
    const i = pkgPath.lastIndexOf('node_modules/');
    if (i === -1 || pkg.link || !parseVersion(pkg.version)) continue;
    locked.push({ ecosystem: 'npm', name: pkg.name ?? pkgPath.slice(i + 'node_modules/'.length), version: pkg.version });
  }
  return { direct, locked: dedupe(locked) };
}

/** A package.json with no lockfile: versions are guessed from the ranges, and nothing is checked for vulnerabilities. */
export function parsePackageJson(text: string, path: string): Parsed {
  const pkg = JSON.parse(text);
  const direct: Direct[] = [];
  for (const [field, dev] of DEP_FIELDS) {
    for (const [name, range] of Object.entries<string>(pkg[field] ?? {})) {
      if (NOT_REGISTRY.test(range)) continue;
      direct.push({ ecosystem: 'npm', name, range, current: minVersion(range), approx: true, dev, where: dirOf(path) });
    }
  }
  return { direct, locked: [] };
}

/* ---------- Rust ---------- */

const CARGO_FIELDS = [
  ['dependencies', false],
  ['build-dependencies', false],
  ['dev-dependencies', true]
] as const;

/** The dependency tables in a Cargo.toml, including `[target.'cfg(...)'.dependencies]`. */
function cargoTables(toml: any): [Record<string, any>, boolean][] {
  const tables: [Record<string, any>, boolean][] = [];
  for (const [field, dev] of CARGO_FIELDS) if (toml[field]) tables.push([toml[field], dev]);
  for (const target of Object.values<any>(toml.target ?? {}))
    for (const [field, dev] of CARGO_FIELDS) if (target?.[field]) tables.push([target[field], dev]);
  return tables;
}

/**
 * `manifests` are Cargo.toml files by path; `lock` is the Cargo.lock beside the first one.
 * `parseToml` is passed in (Bun.TOML.parse) so this file stays runtime-free.
 */
export function parseCargo(
  manifests: { path: string; text: string }[],
  lock: string | null,
  parseToml: (s: string) => any
): Parsed {
  const lockPkgs: Locked[] = [];
  if (lock) {
    const parsed = parseToml(lock);
    for (const p of parsed.package ?? []) {
      // Only crates from crates.io: path and git crates have no `source` or a git one.
      if (typeof p.source === 'string' && p.source.startsWith('registry+') && parseVersion(p.version))
        lockPkgs.push({ ecosystem: 'crates.io', name: p.name, version: p.version });
    }
  }

  const tomls = manifests.map((m) => ({ ...m, toml: parseToml(m.text) }));
  const workspaceDeps: Record<string, any> = Object.assign({}, ...tomls.map((t) => t.toml.workspace?.dependencies ?? {}));

  const direct: Direct[] = [];
  for (const { path, toml } of tomls) {
    for (const [table, dev] of cargoTables(toml)) {
      for (const [key, raw] of Object.entries(table)) {
        let spec = raw;
        if (spec && typeof spec === 'object' && spec.workspace === true) spec = workspaceDeps[key];
        const version = typeof spec === 'string' ? spec : spec?.version;
        if (typeof version !== 'string' || spec?.git || (spec?.path && !spec?.version)) continue;
        const name = (typeof spec === 'object' && spec.package) || key;
        const current = pickLocked(lockPkgs, name, version);
        direct.push({
          ecosystem: 'crates.io',
          name,
          range: version,
          current: current ?? minVersion(version),
          approx: !current || undefined,
          dev,
          where: dirOf(path)
        });
      }
    }
  }
  return { direct: dedupeDirect(direct), locked: dedupe(lockPkgs) };
}

/** When a crate is locked at several versions, the highest one compatible with the requirement. */
function pickLocked(locked: Locked[], name: string, requirement: string): string | null {
  const versions = locked.filter((l) => l.name === name).map((l) => l.version);
  if (!versions.length) return null;
  const min = parseVersion(minVersion(requirement));
  const compatible = min
    ? versions.filter((v) => {
        const p = parseVersion(v)!;
        return min[0] > 0 ? p[0] === min[0] : p[0] === 0 && p[1] === min[1];
      })
    : [];
  const pool = compatible.length ? compatible : versions;
  return pool.sort(compareVersions).at(-1)!;
}

/* ---------- CVSS ---------- */

/** The base score of a CVSS 3.0/3.1 vector, e.g. `CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H` → 9.8. Null for anything else. */
export function cvss3Score(vector: string | null | undefined): number | null {
  if (!vector || !/^CVSS:3\.[01]\//.test(vector)) return null;
  const m: Record<string, string> = {};
  for (const part of vector.split('/').slice(1)) {
    const [k, v] = part.split(':');
    if (k && v) m[k] = v;
  }
  const changed = m.S === 'C';
  const AV = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }[m.AV!];
  const AC = { L: 0.77, H: 0.44 }[m.AC!];
  const PR = { N: 0.85, L: changed ? 0.68 : 0.62, H: changed ? 0.5 : 0.27 }[m.PR!];
  const UI = { N: 0.85, R: 0.62 }[m.UI!];
  const cia = (x: string | undefined) => ({ H: 0.56, L: 0.22, N: 0 })[x!];
  const [C, I, A] = [cia(m.C), cia(m.I), cia(m.A)];
  if ([AV, AC, PR, UI, C, I, A].some((x) => x === undefined) || !m.S) return null;
  const iss = 1 - (1 - C!) * (1 - I!) * (1 - A!);
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15) : 6.42 * iss;
  if (impact <= 0) return 0;
  const exploitability = 8.22 * AV! * AC! * PR! * UI!;
  const roundUp = (x: number) => Math.ceil(Math.round(x * 100000) / 10000) / 10;
  return roundUp(Math.min((changed ? 1.08 : 1) * (impact + exploitability), 10));
}

/* ---------- Helpers ---------- */

function dedupe(list: Locked[]): Locked[] {
  const seen = new Set<string>();
  return list.filter((l) => {
    const key = `${l.ecosystem}:${l.name}@${l.version}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeDirect(list: Direct[]): Direct[] {
  const seen = new Set<string>();
  return list.filter((d) => {
    const key = `${d.where}:${d.name}:${d.dev}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Folders that hold examples and fixtures rather than the project's own code. */
export const IGNORED_DIR = /(^|\/)(node_modules|examples?|fixtures?|test-results|vendor|\.[^/]+)(\/|$)/;
