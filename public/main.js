// Devotion Software — page behaviour.
// Projects live in projects.json; add an entry there to add a card.

const PROJECTS_URL = 'projects.json?v=5'; // bump when projects.json changes (CDN caches it)
const DEFAULT_ACCENT = '#ec3013';
const ICONS_VERSION = 4; // bump when a project logo in icons/ changes (CDN caches it)

const root = document.documentElement;
const $ = (sel, el = document) => el.querySelector(sel);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- Theme ---------- */

const themeBtn = $('[data-theme-toggle]');

function syncThemeButton() {
  const label = root.dataset.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  themeBtn.setAttribute('aria-label', label);
  themeBtn.title = label;
}

themeBtn.addEventListener('click', () => {
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('ds-theme', root.dataset.theme);
  syncThemeButton();
});
syncThemeButton();

/* ---------- Accent colour ---------- */

// A floating swatch in the corner: click to pick, right click to reset,
// Ctrl/Cmd + click for rainbow mode (cycles the accent through the spectrum).

const accentBtn = $('[data-accent-btn]');
const accentInput = $('[data-accent-input]');

function store(value) {
  try {
    if (value) localStorage.setItem('ds-accent', value);
    else localStorage.removeItem('ds-accent');
  } catch {}
}

function setAccent(hex, save) {
  root.classList.remove('rainbow');
  const custom = hex.toLowerCase() !== DEFAULT_ACCENT;
  if (custom) root.style.setProperty('--color-accent', hex);
  else root.style.removeProperty('--color-accent');
  accentInput.value = hex;
  if (save) store(custom ? hex : null);
}

function setRainbow() {
  root.style.removeProperty('--color-accent');
  root.classList.add('rainbow');
  store('rainbow');
}

accentInput.addEventListener('input', e => setAccent(e.target.value, true));

accentBtn.addEventListener('click', e => {
  if (e.ctrlKey || e.metaKey) return setRainbow();
  if (accentInput.showPicker) {
    try { return accentInput.showPicker(); } catch {}
  }
  accentInput.click();
});

accentBtn.addEventListener('contextmenu', e => {
  e.preventDefault();
  setAccent(DEFAULT_ACCENT, true);
});

{
  let saved = null;
  try { saved = localStorage.getItem('ds-accent'); } catch {}
  if (saved === 'rainbow') root.classList.add('rainbow');
  else setAccent(saved || DEFAULT_ACCENT, false);
}

/* ---------- Pointer & scroll (parallax, glow, preview position) ---------- */

let raf = 0;
addEventListener('pointermove', e => {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    root.style.setProperty('--px', e.clientX);
    root.style.setProperty('--py', e.clientY);
    if (!reducedMotion) {
      root.style.setProperty('--mx', (e.clientX / innerWidth - 0.5).toFixed(3));
      root.style.setProperty('--my', (e.clientY / innerHeight - 0.5).toFixed(3));
    }
  });
}, { passive: true });

if (!reducedMotion) {
  addEventListener('scroll', () => {
    root.style.setProperty('--sy', Math.round(scrollY));
  }, { passive: true });
}

/* ---------- Header logo: large at the top, small once scrolled ---------- */

{
  const header = $('.site-header');
  const sync = () => header.classList.toggle('is-top', scrollY < 8);

  // Reserve the large header's height, measured with animation off.
  function reserve() {
    const top = header.classList.contains('is-top');
    header.classList.add('no-anim', 'is-top');
    header.style.minHeight = '';
    const h = header.offsetHeight;
    header.classList.toggle('is-top', top);
    header.offsetHeight; // apply the real state before animation comes back
    header.classList.remove('no-anim');
    header.style.minHeight = `${h}px`;
  }

  header.classList.add('shrinks');
  sync();
  reserve();
  addEventListener('scroll', sync, { passive: true });
  let resizeTimer;
  addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(reserve, 100);
  });
  document.fonts?.ready.then(reserve);
}

/* ---------- Projects ---------- */

const grid = $('[data-grid]');
const filtersEl = $('[data-filters]');
const countEl = $('[data-count]');
const template = $('#card-template');
const preview = $('[data-preview-card]');

let projects = [];
let activeFilter = 'All';

const pad = n => String(n).padStart(2, '0');

// Points a .theme-pair's two images at a project's light and dark logos.
function setIcon(pair, icon) {
  const [light, dark] = pair.querySelectorAll('img');
  light.src = `icons/${icon}-transparent-light.svg?v=${ICONS_VERSION}`;
  dark.src = `icons/${icon}-transparent-dark.svg?v=${ICONS_VERSION}`;
}

// Renders a project name with its "highlight" prefix in the accent colour.
function fillName(el, p) {
  el.textContent = '';
  const hi = p.highlight || '';
  if (hi && p.name.startsWith(hi)) {
    const span = document.createElement('span');
    span.className = 'hi';
    span.textContent = hi;
    el.append(span, p.name.slice(hi.length));
  } else {
    el.textContent = p.name;
  }
}

function renderFilters() {
  const tags = ['All', ...new Set(projects.flatMap(p => p.tags || []))];
  filtersEl.replaceChildren(...tags.map(tag => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = tag;
    const on = tag === activeFilter;
    btn.className = `btn ${on ? 'btn-primary' : 'btn-ghost'}`;
    btn.setAttribute('aria-pressed', on);
    btn.addEventListener('click', () => {
      activeFilter = tag;
      renderFilters();
      renderGrid();
    });
    return btn;
  }));
}

function renderGrid() {
  const list = activeFilter === 'All'
    ? projects
    : projects.filter(p => (p.tags || []).includes(activeFilter));

  countEl.textContent = projects.length ? pad(list.length) : '';
  hidePreview();

  grid.replaceChildren(...list.map((p, i) => {
    const card = template.content.firstElementChild.cloneNode(true);
    card.href = p.url || '#';
    card.style.animationDelay = `${i * 60}ms`;
    if (p.icon) setIcon($('.card__icon', card), p.icon);
    $('.card__num', card).textContent = pad(projects.indexOf(p) + 1);
    $('.card__tags', card).textContent = (p.tags || []).join(' · ');
    fillName($('h3', card), p);
    $('.card__desc', card).textContent = p.description || '';

    const show = () => showPreview(p);
    card.addEventListener('mouseenter', show);
    card.addEventListener('focus', show);
    card.addEventListener('mouseleave', hidePreview);
    card.addEventListener('blur', hidePreview);
    return card;
  }));
}

function showPreview(p) {
  const media = $('.preview__media', preview);
  const layer = document.createElement('div');
  if (p.image) {
    layer.className = 'preview__img';
    layer.style.backgroundImage = `url("${encodeURI(p.image)}")`;
  } else {
    layer.className = 'preview__placeholder';
    if (p.icon) {
      const pair = document.createElement('span');
      pair.className = 'preview__icon theme-pair';
      pair.innerHTML = '<img class="theme-pair__light" alt=""><img class="theme-pair__dark" alt="">';
      setIcon(pair, p.icon);
      layer.append(pair);
    }
  }
  media.replaceChildren(layer);
  fillName($('strong', preview), p);
  $('.preview__desc', preview).textContent = p.description || '';
  preview.classList.add('is-visible');
}

function hidePreview() {
  preview.classList.remove('is-visible');
}

fetch(PROJECTS_URL)
  .then(r => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  })
  .then(data => {
    projects = Array.isArray(data) ? data : (data.projects || []);
    renderFilters();
    renderGrid();
  })
  .catch(err => {
    console.warn('projects.json failed to load', err);
    grid.innerHTML = '<p class="grid__status">Projects couldn’t be loaded. If you opened this file directly, serve the folder over HTTP instead.</p>';
  });

/* ---------- Contact form ---------- */

const form = $('[data-contact]');
const email = $('[data-email]').textContent.trim();
const formError = $('[data-form-error]', form);
const submitBtn = $('[data-submit]', form);
const submitLabel = $('[data-submit-label]', form);

// A signed token from the server, fetched once the visitor starts on the form.
// Sending without one, or too soon after getting it, is treated as spam.
let formToken = null;
const getFormToken = () => (formToken ??= fetch('/api/contact/token')
  .then(r => r.ok ? r.json() : Promise.reject(new Error('Something went wrong.')))
  .then(data => data.token)
  .catch(err => { formToken = null; throw err; }));

form.addEventListener('focusin', () => getFormToken().catch(() => {}), { once: true });

async function sendContact(d) {
  const res = await fetch('/api/contact', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...d, token: await getFormToken() })
  });
  return { res, data: await res.json().catch(() => ({})) };
}

function showFormError(msg) {
  formError.textContent = msg;
  formError.hidden = !msg;
}

form.addEventListener('submit', async e => {
  e.preventDefault();
  if (submitBtn.disabled) return;
  const d = Object.fromEntries(new FormData(form));
  const name = String(d.name || '').trim();

  showFormError('');
  submitBtn.disabled = true;
  submitLabel.textContent = 'Sending…';
  try {
    let { res, data } = await sendContact(d);
    if (data.code === 'token') {
      // Expired, or the server restarted: get a fresh token and send once more. The
      // server refuses a token used within 3 seconds of being issued, so wait that out.
      formToken = null;
      await getFormToken();
      await new Promise(r => setTimeout(r, 3200));
      ({ res, data } = await sendContact(d));
    }
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    $('[data-sent-name]', form).textContent = name.split(' ')[0] || 'there';
    form.dataset.sent = 'true';
  } catch (err) {
    showFormError(`${err.message} You can also email ${email} directly.`);
  } finally {
    submitBtn.disabled = false;
    submitLabel.textContent = 'Send message';
  }
});

$('[data-reset]', form).addEventListener('click', () => {
  form.reset();
  showFormError('');
  form.dataset.sent = 'false';
  $('#cf-name').focus();
});
