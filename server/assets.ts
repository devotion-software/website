// Brand assets for the /assets admin page: lists the files in brand-assets/ and
// renders downloads (SVG as is; PNG, ICO, ICNS and ZIP made on request, then cached).
import sharp from 'sharp';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../brand-assets');
const PROJECTS_JSON = resolve(import.meta.dir, '../public/projects.json');

/** PNG sizes offered for download, and the ones put in the ZIPs. */
export const PNG_SIZES = [16, 32, 48, 64, 128, 180, 192, 256, 512, 1024];
const ZIP_PNG_SIZES = [1024, 512, 256, 128, 64, 32];
const DEFAULT_PNG_SIZE = 1024;
const ICO_SIZES = [16, 32, 48];
// ICNS entry types, each holding a PNG of the given size.
const ICNS_TYPES: [string, number][] = [
  ['icp4', 16], ['ic11', 32], ['icp5', 32], ['ic12', 64], ['ic07', 128],
  ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]
];

type Format = 'svg' | 'png' | 'ico' | 'icns';
type Preview = 'light' | 'dark' | 'checker';

/** What each file is, and where to use it. Keyed by the part after "<project>-". */
const VARIANTS: Record<string, { label: string; use: string; preview: Preview; formats: Format[] }> = {
  light: { label: 'Tile · light', use: 'The main icon. App icons, favicons, avatars, anywhere it stands on its own.', preview: 'checker', formats: ['svg', 'png', 'ico'] },
  dark: { label: 'Tile · dark', use: 'The main icon in dark mode.', preview: 'checker', formats: ['svg', 'png', 'ico'] },
  'transparent-light': { label: 'No background · light', use: 'Beside the wordmark, in headers and on light backgrounds.', preview: 'light', formats: ['svg', 'png', 'ico'] },
  'transparent-dark': { label: 'No background · dark', use: 'Beside the wordmark, in headers and on dark backgrounds.', preview: 'dark', formats: ['svg', 'png', 'ico'] },
  'mono-light': { label: 'Single colour · ink', use: 'One-colour use on light backgrounds: print, stamps, embossing.', preview: 'light', formats: ['svg', 'png'] },
  'mono-dark': { label: 'Single colour · white', use: 'One-colour use on dark backgrounds and photos.', preview: 'dark', formats: ['svg', 'png'] },
  'ios-light': { label: 'iOS · light', use: 'iOS app icon and Apple touch icon. Square and opaque: iOS rounds the corners.', preview: 'checker', formats: ['svg', 'png'] },
  'ios-dark': { label: 'iOS · dark', use: 'iOS dark-appearance app icon.', preview: 'checker', formats: ['svg', 'png'] },
  macos: { label: 'macOS', use: 'macOS app icon: the tile inside Apple’s icon grid.', preview: 'checker', formats: ['svg', 'png', 'icns'] },
  'android-legacy': { label: 'Android · legacy', use: 'Android ic_launcher for devices without adaptive icons.', preview: 'checker', formats: ['svg', 'png'] },
  'android-round': { label: 'Android · round', use: 'Android ic_launcher_round.', preview: 'checker', formats: ['svg', 'png'] },
  'android-foreground': { label: 'Android · foreground', use: 'Adaptive icon foreground. Use the tile colour as the background layer.', preview: 'checker', formats: ['svg', 'png'] },
  'android-monochrome': { label: 'Android · themed', use: 'Android 13+ themed icon layer.', preview: 'dark', formats: ['svg', 'png'] },
  'pwa-maskable': { label: 'PWA · maskable', use: 'Web app manifest icon with purpose "maskable".', preview: 'checker', formats: ['svg', 'png'] },
  'menubar-template': { label: 'macOS menu bar', use: 'Menu bar template image (macOS recolours it). Export at 22px and 44px.', preview: 'light', formats: ['svg', 'png'] },
  notification: { label: 'Notification', use: 'Notification badge and Android status-bar icon (only the shape is used).', preview: 'dark', formats: ['svg', 'png'] }
};
const ORDER = Object.keys(VARIANTS);

const GITHUB_LABELS: Record<string, string> = {
  'devotion-organisation-avatar': 'Organisation avatar',
  'devotion-website-social-preview': 'devotion.software repo',
  'devotion-dot-github-social-preview': '.github repo'
};

type Asset = { path: string; name: string; variant: string; label: string; use: string; preview: Preview; formats: Format[] };
type Project = {
  id: string; name: string; highlight: string; description: string;
  colours: { tile: string; primary: string; primaryDark: string; heart: string; heartDark: string };
  assets: Asset[];
};
type GithubImage = { path: string; name: string; label: string; size: string };

let manifestCache: { projects: Project[]; github: GithubImage[] } | null = null;
const assetsByPath = new Map<string, Asset & { project: string }>();

const attr = (svg: string, re: RegExp) => svg.match(re)?.[1]?.toUpperCase() ?? '';

function projectInfo(): Record<string, { name: string; highlight: string; description: string }> {
  const info: Record<string, { name: string; highlight: string; description: string }> = {
    devotion: { name: 'Devotion Software', highlight: 'Dev', description: 'The umbrella brand' }
  };
  const { projects } = JSON.parse(readFileSync(PROJECTS_JSON, 'utf8'));
  for (const p of projects) if (p.icon) info[p.icon] = { name: p.name, highlight: p.highlight || '', description: p.description || '' };
  return info;
}

export function manifest() {
  if (manifestCache) return manifestCache;
  const info = projectInfo();
  const ids = readdirSync(ROOT).filter((d) => d !== 'github' && existsSync(`${ROOT}/${d}/icons`));
  // Devotion first, then the website's project order.
  const order = Object.keys(info);
  ids.sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));

  const projects: Project[] = ids.map((id) => {
    const light = readFileSync(`${ROOT}/${id}/icons/${id}-light.svg`, 'utf8');
    const dark = readFileSync(`${ROOT}/${id}/icons/${id}-dark.svg`, 'utf8');
    const assets: Asset[] = [];
    for (const group of ['icons', 'variations']) {
      const dir = `${ROOT}/${id}/${group}`;
      if (!existsSync(dir)) continue;
      for (const file of readdirSync(dir)) {
        const variant = file.replace(`${id}-`, '').replace(/\.svg$/, '');
        const meta = VARIANTS[variant];
        if (!file.endsWith('.svg') || !meta) continue;
        const asset = { path: `${id}/${group}/${file}`, name: `${id}-${variant}`, variant, ...meta };
        assets.push(asset);
        assetsByPath.set(asset.path, { ...asset, project: id });
      }
    }
    assets.sort((a, b) => ORDER.indexOf(a.variant) - ORDER.indexOf(b.variant));
    return {
      id,
      ...(info[id] ?? { name: id, highlight: '', description: '' }),
      colours: {
        tile: attr(light, /<rect width="120" height="120" rx="28" fill="(#[0-9A-Fa-f]{6})"/),
        primary: attr(light, /<circle cx="60" cy="66" r="28" fill="none" stroke="(#[0-9A-Fa-f]{6})"/),
        primaryDark: attr(dark, /<circle cx="60" cy="66" r="28" fill="none" stroke="(#[0-9A-Fa-f]{6})"/),
        heart: attr(light, /d="M12 21C4[^"]*" fill="(#[0-9A-Fa-f]{6})"\/>/),
        heartDark: attr(dark, /d="M12 21C4[^"]*" fill="(#[0-9A-Fa-f]{6})"\/>/)
      },
      assets
    };
  });

  const github: GithubImage[] = existsSync(`${ROOT}/github`)
    ? readdirSync(`${ROOT}/github`).filter((f) => f.endsWith('.png')).sort().map((f) => {
        const name = f.replace(/\.png$/, '');
        const label = GITHUB_LABELS[name] ?? `${name.replace(/-social-preview$/, '')} repo`;
        return { path: `github/${f}`, name, label, size: name.includes('avatar') ? '1024 × 1024' : '1280 × 640' };
      })
    : [];
  for (const g of github) assetsByPath.set(g.path, { path: g.path, name: g.name, variant: 'github', label: g.label, use: '', preview: 'light', formats: ['png'], project: 'github' });

  manifestCache = { projects, github };
  return manifestCache;
}

export const assetDefaults = { pngSizes: PNG_SIZES, defaultPngSize: DEFAULT_PNG_SIZE, zipPngSizes: ZIP_PNG_SIZES, icoSizes: ICO_SIZES };

/* ---------- Rendering ---------- */

const pngCache = new Map<string, Promise<Buffer>>();

/** PNG of an SVG at `size` px square. Opaque iOS icons get their tile colour behind them. */
function png(path: string, size: number): Promise<Buffer> {
  const key = `${path}@${size}`;
  let hit = pngCache.get(key);
  if (!hit) {
    const svg = readFileSync(`${ROOT}/${path}`);
    // The SVGs are 1024px; render at twice the target size, then scale down.
    let img = sharp(svg, { density: Math.max(72, (72 * size * 2) / 1024) }).resize(size, size);
    if (/-ios-(light|dark)\.svg$/.test(path)) {
      const bg = svg.toString().match(/<rect width="120" height="120" fill="(#[0-9A-Fa-f]{6})"/)?.[1];
      if (bg) img = img.flatten({ background: bg });
    }
    hit = img.png({ compressionLevel: 9 }).toBuffer();
    if (pngCache.size > 3000) pngCache.clear();
    pngCache.set(key, hit);
    hit.catch(() => pngCache.delete(key));
  }
  return hit;
}

/** ICO holding PNG images (supported since Windows Vista and by every browser). */
async function ico(path: string): Promise<Buffer> {
  const images = await Promise.all(ICO_SIZES.map((s) => png(path, s)));
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach((img, i) => {
    const e = 6 + 16 * i, s = ICO_SIZES[i]!;
    head.writeUInt8(s >= 256 ? 0 : s, e);
    head.writeUInt8(s >= 256 ? 0 : s, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(img.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += img.length;
  });
  return Buffer.concat([head, ...images]);
}

/** Apple ICNS holding PNG images, 16px to 1024px. */
async function icns(path: string): Promise<Buffer> {
  const parts = await Promise.all(ICNS_TYPES.map(async ([type, size]) => {
    const data = await png(path, size);
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  }));
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'ascii');
  head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

/* ---------- ZIP (stored, no compression: PNGs are already compressed) ---------- */

function zip(files: { name: string; data: Buffer }[]): Buffer {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const crc = Bun.hash.crc32(f.data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(f.data.length, 20);
    central.writeUInt32LE(f.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, f.data);
    centrals.push(central, name);
    offset += local.length + name.length + f.data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

function colourNotes(p: Project): string {
  const c = p.colours;
  return [
    `# ${p.name}`,
    '',
    `Tile (light): ${c.tile}`,
    `Primary: ${c.primary}`,
    `Primary in dark mode: ${c.primaryDark}`,
    `Heart: ${c.heart} (dark mode: ${c.heartDark})`,
    `Ink / dark tile: #1E1B2E`,
    '',
    'svg/  the icons as SVG (vector, use these where you can)',
    `png/  PNG exports at ${ZIP_PNG_SIZES.join(', ')} px`,
    `${p.id}.ico  favicon (${ICO_SIZES.join(', ')} px)`,
    `${p.id}.icns  macOS app icon`,
    '',
    'Which file to use where:',
    ...p.assets.map((a) => `  ${a.name}: ${a.use}`),
    ''
  ].join('\n');
}

async function projectFiles(p: Project, prefix: string): Promise<{ name: string; data: Buffer }[]> {
  const files: { name: string; data: Buffer }[] = [{ name: `${prefix}README.txt`, data: Buffer.from(colourNotes(p)) }];
  for (const a of p.assets) {
    files.push({ name: `${prefix}svg/${a.name}.svg`, data: readFileSync(`${ROOT}/${a.path}`) });
    for (const s of ZIP_PNG_SIZES) files.push({ name: `${prefix}png/${s}/${a.name}-${s}.png`, data: await png(a.path, s) });
  }
  const tile = p.assets.find((a) => a.variant === 'light');
  const mac = p.assets.find((a) => a.variant === 'macos');
  if (tile) files.push({ name: `${prefix}${p.id}.ico`, data: await ico(tile.path) });
  if (mac) files.push({ name: `${prefix}${p.id}.icns`, data: await icns(mac.path) });
  return files;
}

const zipCache = new Map<string, Promise<Buffer>>();

/** ZIP of one project's assets, or of everything ("all"). Null if there's no such project. */
export function assetZip(which: string): { filename: string; data: Promise<Buffer> } | null {
  const { projects, github } = manifest();
  const list = which === 'all' ? projects : projects.filter((p) => p.id === which);
  if (!list.length) return null;
  const filename = which === 'all' ? 'devotion-brand-assets.zip' : `${which}-brand-assets.zip`;
  let data = zipCache.get(which);
  if (!data) {
    data = (async () => {
      const files: { name: string; data: Buffer }[] = [];
      for (const p of list) files.push(...(await projectFiles(p, which === 'all' ? `devotion-brand-assets/${p.id}/` : `${p.id}/`)));
      if (which === 'all') for (const g of github) files.push({ name: `devotion-brand-assets/github/${g.name}.png`, data: readFileSync(`${ROOT}/${g.path}`) });
      return zip(files);
    })();
    zipCache.set(which, data);
    data.catch(() => zipCache.delete(which));
  }
  return { filename, data };
}

/** One file in one format. Null if the path, format or size isn't offered. */
export async function assetFile(path: string, format: string, size: number): Promise<{ filename: string; type: string; data: Buffer } | null> {
  manifest();
  const a = assetsByPath.get(path);
  if (!a || !a.formats.includes(format as Format)) return null;
  if (format === 'svg') return { filename: `${a.name}.svg`, type: 'image/svg+xml', data: readFileSync(`${ROOT}/${a.path}`) };
  if (format === 'ico') return { filename: `${a.name}.ico`, type: 'image/x-icon', data: await ico(a.path) };
  if (format === 'icns') return { filename: `${a.name}.icns`, type: 'image/icns', data: await icns(a.path) };
  if (a.variant === 'github') return { filename: `${a.name}.png`, type: 'image/png', data: readFileSync(`${ROOT}/${a.path}`) };
  if (!PNG_SIZES.includes(size)) return null;
  return { filename: `${a.name}-${size}.png`, type: 'image/png', data: await png(a.path, size) };
}
