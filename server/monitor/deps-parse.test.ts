import { describe, expect, test } from 'bun:test';
import {
  IGNORED_DIR,
  compareVersions,
  cvss3Score,
  minVersion,
  parseBunLock,
  parseCargo,
  parsePackageJson,
  parsePackageLock,
  updateKind
} from './deps-parse.ts';

describe('versions', () => {
  test('compareVersions', () => {
    expect(compareVersions('1.2.3', '1.2.4')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });

  test('updateKind', () => {
    expect(updateKind('1.2.3', '1.2.3')).toBeNull();
    expect(updateKind('1.2.3', '1.2.4')).toBe('patch');
    expect(updateKind('1.2.3', '1.5.0')).toBe('minor');
    expect(updateKind('1.2.3', '2.0.0')).toBe('major');
    // Under 0.x a minor bump is breaking.
    expect(updateKind('0.31.1', '0.32.0')).toBe('major');
    expect(updateKind('0.31.1', '0.31.4')).toBe('patch');
    // Ahead of latest (e.g. a prerelease) is not an update.
    expect(updateKind('3.0.0-next.1', '2.9.0')).toBeNull();
    expect(updateKind(null, '1.0.0')).toBeNull();
  });

  test('minVersion', () => {
    expect(minVersion('^1.2')).toBe('1.2.0');
    expect(minVersion('~3.4.5')).toBe('3.4.5');
    expect(minVersion('>=2.0.0 <3')).toBe('2.0.0');
    expect(minVersion('1.x')).toBeNull();
    expect(minVersion('*')).toBeNull();
    expect(minVersion('latest')).toBeNull();
    expect(minVersion('1')).toBe('1.0.0');
  });
});

describe('bun.lock', () => {
  const lock = `{
    "lockfileVersion": 1,
    "workspaces": {
      "": {
        "name": "root",
        "dependencies": { "zod": "^3.24.1", "shared": "workspace:*", },
        "devDependencies": { "typescript": "^5.7.3", },
      },
      "packages/api": {
        "name": "@x/api",
        "dependencies": { "sharp": "^0.33.5", "local": "file:../local", },
      },
    },
    "packages": {
      "zod": ["zod@3.25.0", "", {}, "sha512-a"],
      "typescript": ["typescript@5.9.3", "", {}, "sha512-b"],
      "sharp": ["sharp@0.35.0", "", {}, "sha512-c"],
      "@x/api/sharp": ["sharp@0.33.5", "", {}, "sha512-d"],
      "shared": ["shared@workspace:packages/shared"],
      "@x/api/zod/inner": ["inner@1.0.0", "", {}, "sha512-e"],
    },
  }`;

  test('direct deps, per workspace, with their locked versions', () => {
    const { direct } = parseBunLock(lock, 'bun.lock');
    expect(direct.map((d) => [d.where, d.name, d.current, d.dev])).toEqual([
      ['', 'zod', '3.25.0', false],
      ['', 'typescript', '5.9.3', true],
      ['packages/api', 'sharp', '0.33.5', false]
    ]);
  });

  test('locked: every registry package, deduplicated, without workspaces', () => {
    const { locked } = parseBunLock(lock, 'bun.lock');
    expect(locked.map((l) => `${l.name}@${l.version}`).sort()).toEqual([
      'inner@1.0.0',
      'sharp@0.33.5',
      'sharp@0.35.0',
      'typescript@5.9.3',
      'zod@3.25.0'
    ]);
  });

  test('a lockfile in a subfolder reports that folder', () => {
    const { direct } = parseBunLock(lock, 'web/bun.lock');
    expect(direct[0]!.where).toBe('web');
    expect(direct[2]!.where).toBe('web/packages/api');
  });
});

describe('package-lock.json', () => {
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { name: 'root', dependencies: { a: '^1.0.0' }, devDependencies: { b: '~2.0.0' } },
      'node_modules/a': { version: '1.4.0' },
      'node_modules/b': { version: '2.0.3' },
      'node_modules/a/node_modules/c': { version: '0.1.0' },
      'node_modules/linked': { link: true, resolved: 'packages/linked' }
    }
  });

  test('direct and locked', () => {
    const { direct, locked } = parsePackageLock(lock, 'package-lock.json');
    expect(direct.map((d) => [d.name, d.current, d.dev])).toEqual([
      ['a', '1.4.0', false],
      ['b', '2.0.3', true]
    ]);
    expect(locked.map((l) => `${l.name}@${l.version}`)).toEqual(['a@1.4.0', 'b@2.0.3', 'c@0.1.0']);
  });
});

test('package.json without a lockfile guesses from ranges', () => {
  const { direct, locked } = parsePackageJson(
    JSON.stringify({ dependencies: { a: '^1.2.0', b: 'github:x/b' }, devDependencies: { c: '*' } }),
    'tools/package.json'
  );
  expect(direct.map((d) => [d.name, d.current, d.approx, d.where])).toEqual([
    ['a', '1.2.0', true, 'tools'],
    ['c', null, true, 'tools']
  ]);
  expect(locked).toEqual([]);
});

describe('Cargo', () => {
  const toml = `
[package]
name = "app"
version = "0.1.0"

[dependencies]
serde = { version = "1.0", features = ["derive"] }
tauri = "2"
local = { path = "../local" }
gitdep = { git = "https://github.com/x/y" }
renamed = { package = "real-name", version = "0.4" }
shared = { workspace = true }

[target.'cfg(windows)'.dependencies]
winapi = "0.3"

[dev-dependencies]
tempfile = "3"

[workspace.dependencies]
shared = "1.5"
`;
  const lock = `
version = 4

[[package]]
name = "app"
version = "0.1.0"

[[package]]
name = "serde"
version = "1.0.219"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "tauri"
version = "2.5.1"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "real-name"
version = "0.4.2"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "real-name"
version = "0.3.9"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "gitdep"
version = "0.1.0"
source = "git+https://github.com/x/y#abc"
`;

  test('direct deps resolve to locked versions, skipping path and git crates', () => {
    const { direct, locked } = parseCargo([{ path: 'src-tauri/Cargo.toml', text: toml }], lock, Bun.TOML.parse);
    expect(direct.map((d) => [d.name, d.range, d.current, d.dev, d.where])).toEqual([
      ['serde', '1.0', '1.0.219', false, 'src-tauri'],
      ['tauri', '2', '2.5.1', false, 'src-tauri'],
      ['real-name', '0.4', '0.4.2', false, 'src-tauri'],
      ['shared', '1.5', '1.5.0', false, 'src-tauri'],
      ['tempfile', '3', '3.0.0', true, 'src-tauri'],
      ['winapi', '0.3', '0.3.0', false, 'src-tauri']
    ]);
    expect(locked.map((l) => l.name)).toEqual(['serde', 'tauri', 'real-name', 'real-name']);
  });
});

test('IGNORED_DIR', () => {
  expect(IGNORED_DIR.test('example/sveltekit/package.json')).toBe(true);
  expect(IGNORED_DIR.test('a/node_modules/b/package.json')).toBe(true);
  expect(IGNORED_DIR.test('.github/package.json')).toBe(true);
  expect(IGNORED_DIR.test('packages/api/package.json')).toBe(false);
  expect(IGNORED_DIR.test('package.json')).toBe(false);
});

describe('real lockfiles from sibling projects (skipped when not checked out)', () => {
  const root = `${import.meta.dir}/../../..`;
  for (const [path, parse] of [
    ['wrappy/bun.lock', parseBunLock],
    ['cameraderie/bun.lock', parseBunLock],
    ['contentment/package-lock.json', parsePackageLock]
  ] as const) {
    test(path, async () => {
      const file = Bun.file(`${root}/${path}`);
      if (!(await file.exists())) return;
      const { direct, locked } = parse(await file.text(), path.split('/').slice(1).join('/'));
      expect(direct.length).toBeGreaterThan(3);
      expect(locked.length).toBeGreaterThan(direct.length / 2);
      expect(direct.filter((d) => !d.current).length).toBeLessThan(direct.length / 4);
    });
  }

  test('commitment Cargo', async () => {
    const t = Bun.file(`${root}/commitment/src-tauri/Cargo.toml`);
    const l = Bun.file(`${root}/commitment/src-tauri/Cargo.lock`);
    if (!(await t.exists()) || !(await l.exists())) return;
    const { direct, locked } = parseCargo([{ path: 'src-tauri/Cargo.toml', text: await t.text() }], await l.text(), Bun.TOML.parse);
    expect(direct.length).toBeGreaterThan(3);
    expect(direct.every((d) => d.current)).toBe(true);
    expect(locked.length).toBeGreaterThan(50);
  });
});

test('cvss3Score', () => {
  expect(cvss3Score('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H')).toBe(9.8);
  expect(cvss3Score('CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N')).toBe(6.1);
  expect(cvss3Score('CVSS:3.0/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:N/A:H')).toBe(5.9);
  expect(cvss3Score('CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:N/I:N/A:N')).toBe(0);
  expect(cvss3Score('CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N')).toBeNull();
  expect(cvss3Score(null)).toBeNull();
});
