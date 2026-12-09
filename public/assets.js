// Brand assets page (/assets, admin only): fills in the projects, colours and downloads
// from /api/admin/assets.

const $ = (sel, el = document) => el.querySelector(sel);
const API = '/api/admin/assets';

const fileUrl = (path, format, size, inline) => {
  const q = new URLSearchParams({ path, format });
  if (size) q.set('size', size);
  if (inline) q.set('inline', '1');
  return `${API}/file?${q}`;
};
const preview = path => fileUrl(path, 'svg', 0, true);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(c => c != null));
  return node;
}

/* ---------- Copy a colour ---------- */

const toast = $('[data-toast]');
let toastTimer;
function showToast(text) {
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 1600);
}
document.addEventListener('click', async e => {
  const sw = e.target.closest('[data-hex]');
  if (!sw) return;
  const hex = sw.dataset.hex;
  showToast(await copyText(hex) ? `Copied ${hex}` : `Couldn't copy ${hex}`);
});

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers, or the async clipboard is blocked: copy from a hidden field.
    const field = el('textarea', { value: text, readOnly: true });
    field.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.append(field);
    field.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    field.remove();
    return ok;
  }
}

const swatch = hex => {
  const b = el('button', { type: 'button', className: 'swatch swatch--inline', title: `Copy ${hex}` },
    el('span', { className: 'swatch__chip' + (hex === '#FFFFFF' ? ' swatch__chip--white' : ''), style: `background:${hex}` }),
    el('span', { className: 'swatch__hex', textContent: hex })
  );
  b.dataset.hex = hex;
  return b;
};

/* ---------- Wordmark ---------- */

function wordmark(p, dark) {
  const name = el('span', { className: 'wordmark__name' },
    el('span', { textContent: p.name.slice(0, p.highlight.length), style: `color:${p.id === 'devotion' ? p.colours.heart : dark ? p.colours.primaryDark : p.colours.primary}` }),
    p.name.slice(p.highlight.length)
  );
  const icon = p.assets.find(a => a.variant === (dark ? 'transparent-dark' : 'transparent-light'));
  return el('div', { className: `wordmark wordmark--${dark ? 'dark' : 'light'}` },
    el('span', { className: 'wordmark__icon' }, el('img', { src: preview(icon.path), alt: '' })),
    name
  );
}

/* ---------- Asset cards ---------- */

const template = $('#asset-template');

function formatOptions(asset, defaults) {
  const opts = [];
  for (const f of asset.formats) {
    if (f === 'svg') opts.push(['svg|', 'SVG (vector)']);
    if (f === 'png') for (const s of [...defaults.pngSizes].reverse()) opts.push([`png|${s}`, `PNG · ${s} px`]);
    if (f === 'ico') opts.push(['ico|', `ICO · ${defaults.icoSizes.join(', ')} px`]);
    if (f === 'icns') opts.push(['icns|', 'ICNS · 16–1024 px']);
  }
  return opts;
}

function assetCard(asset, defaults) {
  const card = template.content.firstElementChild.cloneNode(true);
  const box = $('.asset__preview', card);
  box.dataset.bg = asset.preview;
  // The no-background and single-colour files are cropped to the ring and heart: show them
  // at the scale of the tile previews (they cover 76 of the tile's 120 units).
  if (/^(transparent|mono)-/.test(asset.variant)) box.dataset.tight = '';
  $('img', box).src = preview(asset.path);
  $('.asset__label', card).textContent = asset.label;
  $('.asset__use', card).textContent = asset.use;
  const select = $('.asset__format', card);
  const btn = $('.asset__btn', card);
  for (const [value, label] of formatOptions(asset, defaults)) select.append(el('option', { value, textContent: label }));
  const update = () => {
    const [format, size] = select.value.split('|');
    btn.href = fileUrl(asset.path, format, size);
  };
  select.addEventListener('change', update);
  update();
  return card;
}

/* ---------- Page ---------- */

function renderProject(p, defaults) {
  const icons = p.assets.filter(a => !a.path.includes('/variations/'));
  const variations = p.assets.filter(a => a.path.includes('/variations/'));
  const c = p.colours;
  return el('section', { className: 'assets-section project', id: `project-${p.id}` },
    el('header', { className: 'project__head' },
      wordmark(p, false),
      el('a', { className: 'btn btn-ghost', href: `${API}/zip?project=${p.id}`, download: '', textContent: `Download ${p.name} (ZIP)` })
    ),
    el('p', { className: 'project__desc', textContent: p.description }),
    el('div', { className: 'project__colours' },
      el('span', { className: 'project__colour' }, el('span', { textContent: 'Tile' }), swatch(c.tile)),
      el('span', { className: 'project__colour' }, el('span', { textContent: 'Primary' }), swatch(c.primary)),
      el('span', { className: 'project__colour' }, el('span', { textContent: 'Primary, dark' }), swatch(c.primaryDark))
    ),
    el('h3', { className: 'assets-sub', textContent: 'Icons' }),
    el('div', { className: 'asset-grid' }, ...icons.map(a => assetCard(a, defaults))),
    el('h3', { className: 'assets-sub', textContent: 'Platform versions' }),
    el('div', { className: 'asset-grid' }, ...variations.map(a => assetCard(a, defaults)))
  );
}

function render({ projects, github, defaults }) {
  // Table of contents
  $('[data-toc-projects]').replaceWith(...projects.map(p => el('a', { href: `#project-${p.id}`, textContent: p.name })));

  // The family of icons, and wordmarks in light and dark
  $('[data-family]').append(...projects.map(p => {
    const tile = p.assets.find(a => a.variant === 'light');
    return el('img', { src: preview(tile.path), alt: p.name, title: p.name });
  }));
  const devotion = projects.find(p => p.id === 'devotion') || projects[0];
  const example = projects.find(p => p.id !== 'devotion') || devotion;
  $('[data-wordmarks]').append(wordmark(devotion, false), wordmark(example, false), wordmark(devotion, true), wordmark(example, true));

  // Colour table
  $('[data-colour-rows]').append(...projects.map(p => el('tr', {},
    el('th', { scope: 'row', textContent: p.name }),
    el('td', {}, swatch(p.colours.tile)),
    el('td', {}, swatch(p.colours.primary)),
    el('td', {}, swatch(p.colours.primaryDark))
  )));

  // Projects
  $('[data-projects]').replaceChildren(...projects.map(p => renderProject(p, defaults)));

  // GitHub images
  $('[data-github]').append(...github.map(g => el('article', { className: 'gh glass' },
    el('div', { className: 'gh__preview' + (g.name.includes('avatar') ? ' gh__preview--square' : '') },
      el('img', { src: fileUrl(g.path, 'png', 0, true), alt: '', loading: 'lazy' })),
    el('div', { className: 'gh__body' },
      el('div', {}, el('h4', { textContent: g.label }), el('p', { textContent: `PNG · ${g.size} px` })),
      el('a', { className: 'btn btn-primary', href: fileUrl(g.path, 'png'), download: '', textContent: 'Download' })
    )
  )));

  // What the downloads contain
  const items = [
    ['SVG', 'The master format. Vector, so it stays sharp at any size.'],
    ['PNG', `${defaults.pngSizes.join(', ')} px, square, transparent (iOS versions are opaque).`],
    ['ICO', `Favicon for older browsers and Windows, holding ${defaults.icoSizes.join(', ')} px.`],
    ['ICNS', 'macOS app icon, 16 to 1024 px, from the macOS version.'],
    ['ZIP', `Every file as SVG and as PNG at ${defaults.zipPngSizes.join(', ')} px, plus the ICO, ICNS and a README with the colours.`]
  ];
  $('[data-defaults]').append(...items.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));

  // Jump to a project if the URL names one, now that it exists.
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

async function load() {
  const res = await fetch(API, { credentials: 'same-origin' });
  if (res.status === 401) return location.replace('/admin?next=/assets');
  if (!res.ok) {
    $('[data-projects]').innerHTML = '<p class="contact-form__error">Couldn’t load the assets. Refresh to try again.</p>';
    return;
  }
  render(await res.json());
}

$('[data-logout]').addEventListener('click', async () => {
  await fetch('/api/admin/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
  location.replace('/admin');
});

load();
