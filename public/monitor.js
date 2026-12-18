// Monitor page (/admin/monitor, admin only): health, dependencies, Sentry and
// Coolify for every project, from /api/admin/monitor. Refreshes every 30 seconds.

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const API = '/api/admin/monitor';

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(c => c != null && c !== false));
  return node;
}

async function api(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    credentials: 'same-origin'
  });
  if (res.status === 401) {
    location.href = '/admin?next=/admin/monitor';
    throw new Error('Not signed in.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

const post = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });

/* ---------- Formatting ---------- */

const pct = v => (v == null ? '–' : v >= 0.9995 ? '100%' : `${(Math.floor(v * 1000) / 10).toFixed(1)}%`);
/** `1.2.3` → `v1.2.3`; a version that already starts with v is left alone. */
const vText = v => (/^v/i.test(v) ? v : `v${v}`);
const ms = v => (v == null ? '–' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v} ms`);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

function ago(iso) {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 90) return '1 min ago';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const when = iso => (iso ? dateFmt.format(new Date(iso)) : '–');

function host(url) {
  try { return new URL(url).host; } catch { return url; }
}

/* ---------- Toast & errors ---------- */

const toast = $('[data-toast]');
let toastTimer;
function showToast(text) {
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3200);
}

const errorEl = $('[data-error]');
function showError(msg) {
  errorEl.textContent = msg || '';
  errorEl.hidden = !msg;
}

/** Disables a button while its action runs. */
async function busy(btn, fn) {
  btn.disabled = true;
  try { return await fn(); }
  catch (err) { showError(err.message); }
  finally { btn.disabled = false; }
}

/* ---------- State ---------- */

let data = null;
let icons = [];

/** The overall state of a project, for its pill and the summary. */
function stateOf(p) {
  if (!p.enabled) return { key: 'off', label: 'Paused' };
  if (!p.healthUrl) return { key: 'none', label: 'No health URL' };
  if (!p.health) return { key: 'pending', label: 'Not checked yet' };
  if (p.health.state === 'down') return { key: 'down', label: p.failCount > 1 ? 'Down' : 'Failing' };
  if (p.health.state === 'deploying') return { key: 'deploying', label: 'Deploying' };
  if (p.health.state === 'degraded') return { key: 'degraded', label: 'Degraded' };
  return { key: 'ok', label: 'Up' };
}

/* ---------- Integrations ---------- */

function renderIntegrations(i, servers) {
  const item = (on, label, detail) =>
    el('li', { className: `mon-int ${on ? 'is-on' : 'is-off'}`, title: detail || '' },
      el('span', { className: 'mon-dot', ariaHidden: 'true' }), label);
  const list = [
    item(i.scheduler, i.scheduler ? 'Checks running' : 'Checks paused', i.scheduler ? 'Health every minute' : 'MONITOR_ENABLED=false'),
    item(true, i.github ? 'GitHub (token)' : 'GitHub (public)', i.github ? 'GITHUB_TOKEN set' : 'Public repos only, 60 API calls an hour. Set GITHUB_TOKEN for more.'),
    item(i.sentry, 'Sentry', i.sentry ? '' : 'Set SENTRY_AUTH_TOKEN and SENTRY_ORG'),
    item(i.coolify, 'Coolify', i.coolify ? '' : 'Set COOLIFY_URL and COOLIFY_TOKEN'),
    item(i.email !== 'console', `Email (${i.email})`, i.email === 'console' ? 'No email set up: alerts only go to the server log' : 'Alerts go to ADMIN_EMAIL'),
    item(i.ntfy, 'Push (ntfy)', i.ntfy ? '' : 'Set NTFY_URL to get phone notifications')
  ];
  for (const s of servers?.servers ?? []) {
    list.push(item(s.reachable && s.usable, `Server ${s.name}`, s.reachable ? (s.usable ? 'Reachable' : 'Not usable') : 'Unreachable'));
  }
  if (servers?.error) list.push(item(false, 'Coolify error', servers.error));
  $('[data-integrations]').replaceChildren(...list);
}

/* ---------- Cards ---------- */

const template = $('#card-template');

function iconSrc(icon, theme) {
  return `/icons/${icon}-transparent-${theme}.svg?v=4`;
}

function stripSegments(p) {
  return p.strip.map((b, i) => {
    const minsAgo = (47 - i) * 30;
    let cls = 'none';
    let label = 'No checks';
    if (b) {
      cls = b.down ? (b.down === b.n ? 'down' : 'partial') : b.deploying ? 'deploying' : b.degraded ? 'degraded' : 'ok';
      label = b.down
        ? `${plural(b.down, 'failed check')} of ${b.n}`
        : b.deploying
          ? `Deploying (${plural(b.deploying, 'check')} not counted)`
          : b.degraded ? 'Degraded' : `Up, ${ms(b.ms)} average`;
    }
    const at = minsAgo ? `${minsAgo >= 60 ? `${minsAgo / 60} h` : `${minsAgo} min`} ago` : 'last 30 min';
    return el('span', { className: `mon-strip__seg is-${cls}`, title: `${at}: ${label}` });
  });
}

/** One summary line in a card: a coloured dot and text. */
function line(level, text, title) {
  return el('li', { className: `mon-line is-${level}`, title: title || '' }, el('span', { className: 'mon-dot', ariaHidden: 'true' }), text);
}

function cardLines(p) {
  const out = [];
  const running = new Set(p.running);

  // Health error
  if (p.health?.error && p.health.state === 'down') out.push(line('bad', p.health.error));
  if (p.health?.state === 'deploying') out.push(line('muted', `${p.health.error}. Not counted as downtime.`));

  // Version
  const v = p.versionUrl ? p.version : null;
  if (v?.error) out.push(line('warn', `Version: ${v.error}`, v.url));
  else if (v?.changedAt && Date.now() - new Date(v.changedAt).getTime() < 24 * 60 * 60 * 1000)
    out.push(line('good', `Updated to ${vText(v.version)} ${ago(v.changedAt)}${v.previous ? ` (was ${vText(v.previous)})` : ''}`));

  // Dependencies
  if (p.githubRepo) {
    const d = p.deps;
    if (running.has('deps') && !d) out.push(line('muted', 'Scanning dependencies…'));
    else if (!d) out.push(line('muted', 'Dependencies not scanned yet'));
    else if (d.error) out.push(line('warn', `Dependencies: ${d.error}`));
    else {
      const c = d.counts;
      const sev = c.critical ? `${c.critical} critical` : c.high ? `${c.high} high` : null;
      out.push(c.vulns
        ? line(c.critical || c.high ? 'bad' : 'warn', `${plural(c.vulns, 'known vulnerability', 'known vulnerabilities')}${sev ? ` (${sev})` : ''}`)
        : line(c.notices ? 'muted' : 'good', `No known vulnerabilities${c.notices ? ` (${plural(c.notices, 'notice')})` : ''}`));
      out.push(c.outdated
        ? line(c.major ? 'warn' : 'muted', `${plural(c.outdated, 'update')} available${c.major ? `, ${c.major} major` : ''}`, `Scanned ${ago(d.checkedAt)}`)
        : line('good', 'Dependencies up to date', `Scanned ${ago(d.checkedAt)}`));
    }
  }

  // Sentry: one line for all the app's Sentry projects, split by project when there are several.
  if (p.sentryProject && data.integrations.sentry) {
    const s = p.sentry;
    const subs = s?.projects || [];
    const names = shortNames(subs.map(x => x.slug));
    const ok = subs.filter(x => !x.error);
    const split = ok.length > 1 ? ` (${ok.map(x => `${names[x.slug]} ${x.more ? '100+' : x.unresolved}`).join(' · ')})` : '';
    if (!s) out.push(line('muted', 'Sentry not checked yet'));
    else if (s.error) out.push(line('warn', `Sentry: ${s.error}`));
    else if (!s.unresolved) out.push(line('good', `No unresolved Sentry issues${subs.length > 1 ? ` in ${subs.length} projects` : ''}`));
    else out.push(line(s.new24h ? 'bad' : s.events24h ? 'warn' : 'muted',
      `${s.more ? '100+' : s.unresolved} unresolved Sentry ${s.unresolved === 1 && !s.more ? 'issue' : 'issues'}, ${plural(s.events24h, 'event')} today${s.new24h ? `, ${s.new24h} new` : ''}${split}`));
    // A project that couldn't be read, while the others could.
    if (s && !s.error) for (const x of subs) if (x.error) out.push(line('warn', `Sentry ${names[x.slug]}: ${x.error}`));
  }

  // Coolify
  if (p.coolifyUuid && data.integrations.coolify) {
    const c = p.coolify;
    if (!c) out.push(line('muted', 'Coolify not checked yet'));
    else if (c.error) out.push(line('warn', `Coolify: ${c.error}`));
    else {
      const dep = c.deployments[0];
      const level = c.state !== 'running' || c.health === 'unhealthy' || dep?.status === 'failed' ? 'bad' : 'good';
      const status = [c.state, c.health && c.health !== 'unknown' ? c.health : null].filter(Boolean).join(', ');
      const deployed = dep ? `, ${dep.status === 'finished' ? 'deployed' : `deploy ${dep.status.replace(/_/g, ' ')}`} ${ago(dep.updatedAt || dep.createdAt)}` : '';
      out.push(line(level, `Coolify: ${status || 'unknown'}${deployed}`));
    }
  }
  return out;
}

function renderCard(p, i, list) {
  const card = template.content.firstElementChild.cloneNode(true);
  const st = stateOf(p);
  card.dataset.state = st.key;
  card.dataset.id = p.id;

  const iconWrap = $('.mon-card__icon', card);
  if (p.icon) {
    const [light, dark] = $$('img', iconWrap);
    light.src = iconSrc(p.icon, 'light');
    dark.src = iconSrc(p.icon, 'dark');
  } else iconWrap.remove();

  $('.mon-card__name', card).textContent = p.name;
  const d = p.health?.details;
  // The version URL's answer wins; otherwise what a @devotion/monitor health endpoint reports.
  const version = p.version?.version ?? d?.version;
  // Separate items that wrap onto a second line rather than being cut off.
  const commit = d?.commit
    ? (p.githubRepo
      ? el('a', { href: `https://github.com/${p.githubRepo}/commit/${d.commit}`, target: '_blank', rel: 'noopener', title: d.commit, className: 'mon-commit' }, d.commit.slice(0, 7))
      : el('span', { title: d.commit, className: 'mon-commit' }, d.commit.slice(0, 7)))
    : null;
  const meta = [
    p.healthUrl ? host(p.healthUrl) : null,
    version ? vText(version) : null,
    commit,
    p.health ? `checked ${ago(p.health.checkedAt)}` : null
  ].filter(Boolean);
  $('.mon-card__meta', card).replaceChildren(
    ...(meta.length ? meta : ['Not checked']).map(m => el('span', { className: 'mon-card__meta-item' }, m))
  );

  const pill = $('.mon-pill', card);
  pill.textContent = st.label;
  pill.dataset.state = st.key;

  const strip = $('.mon-strip', card);
  if (p.healthUrl) {
    strip.replaceChildren(...stripSegments(p));
    strip.setAttribute('aria-label', `Last 24 hours: ${pct(p.uptime24h)} up`);
  } else strip.remove();

  $('[data-up24]', card).textContent = pct(p.uptime24h);
  $('[data-up7]', card).textContent = pct(p.uptime7d);
  $('[data-ms]', card).textContent = ms(p.health?.ms);
  if (!p.healthUrl) $('.mon-stats', card).remove();

  $('.mon-lines', card).replaceChildren(...cardLines(p));

  $('[data-details]', card).addEventListener('click', () => openDetails(p.id));
  $('[data-edit]', card).addEventListener('click', () => openEdit(p));
  const up = $('[data-up]', card);
  const down = $('[data-down]', card);
  up.disabled = i === 0;
  down.disabled = i === list.length - 1;
  up.addEventListener('click', () => move(p.id, -1));
  down.addEventListener('click', () => move(p.id, 1));
  return card;
}

function renderSummary(projects) {
  const states = projects.map(stateOf);
  const count = k => states.filter(s => s.key === k).length;
  const parts = [];
  if (count('down')) parts.push(`${count('down')} down`);
  if (count('deploying')) parts.push(`${count('deploying')} deploying`);
  if (count('degraded')) parts.push(`${count('degraded')} degraded`);
  if (count('ok')) parts.push(`${count('ok')} up`);
  const vulns = projects.reduce((n, p) => n + (p.deps?.counts?.critical ?? 0) + (p.deps?.counts?.high ?? 0), 0);
  if (vulns) parts.push(`${plural(vulns, 'critical or high vulnerability', 'critical or high vulnerabilities')}`);
  $('[data-summary]').textContent = projects.length
    ? `${plural(projects.length, 'project')}${parts.length ? `: ${parts.join(', ')}` : ''}.`
    : 'Nothing watched yet.';
  const down = count('down');
  document.title = `${down ? `(${down} down) ` : ''}Monitor · Devotion Software`;
}

function render() {
  const { projects } = data;
  renderIntegrations(data.integrations, data.coolifyServers);
  renderSummary(projects);
  $('[data-empty]').hidden = projects.length > 0;
  $('[data-grid]').replaceChildren(...projects.map(renderCard));
}

/* ---------- Loading ---------- */

let refreshTimer;
async function load() {
  clearTimeout(refreshTimer);
  try {
    data = await api('/');
    render();
    showError('');
  } catch (err) {
    showError(err.message);
  }
  // Poll faster while something is running, so results appear as soon as they're in.
  const busyNow = data?.projects.some(p => p.running.length);
  refreshTimer = setTimeout(load, busyNow ? 4000 : 30000);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') load();
});

async function move(id, dir) {
  const ids = data.projects.map(p => p.id);
  const i = ids.indexOf(id);
  const j = i + dir;
  if (j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  data.projects = ids.map(x => data.projects.find(p => p.id === x));
  render();
  try { await post('/projects/order', { ids }); } catch (err) { showError(err.message); load(); }
}

/* ---------- Dialogs ---------- */

for (const dialog of $$('dialog')) {
  $$('[data-close]', dialog).forEach(b => b.addEventListener('click', () => dialog.close()));
  // Click on the backdrop closes.
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
}

/* ---------- Details ---------- */

const detailsDialog = $('[data-details-dialog]');
let detailsId = null;
let detailsTimer;

detailsDialog.addEventListener('close', () => {
  detailsId = null;
  clearTimeout(detailsTimer);
});

function section(title, action, ...content) {
  return el('section', { className: 'mon-sec' },
    el('header', { className: 'mon-sec__head' }, el('h3', { textContent: title }), action),
    ...content);
}

function runButton(id, job, label = 'Check now', isRunning = false) {
  const btn = el('button', { type: 'button', className: 'btn btn-ghost', textContent: isRunning ? 'Checking…' : label, disabled: isRunning });
  btn.addEventListener('click', () => busy(btn, async () => {
    btn.textContent = 'Checking…';
    await post(`/projects/${id}/run`, { job });
    await Promise.all([refreshDetails(), load()]);
  }));
  return btn;
}

function table(headers, rows, className = '') {
  return el('div', { className: 'mon-table-wrap' },
    el('table', { className: `mon-table ${className}` },
      el('thead', {}, el('tr', {}, ...headers.map(h => el('th', { textContent: h, scope: 'col' })))),
      el('tbody', {}, ...rows)));
}

const td = (text, className = '') => el('td', { textContent: text ?? '–', className });
const tdLink = (text, href) => el('td', {}, href ? el('a', { href, textContent: text, target: '_blank', rel: 'noopener' }) : text);
const note = text => el('p', { className: 'mon-note', textContent: text });

function healthSection(d) {
  const { project: p, health: h, checks } = d;
  const running = d.running.includes('health');
  if (!p.healthUrl) return section('Health', null, note('No health URL. Add one to check this project every minute.'));
  const content = [];
  const facts = [
    ['URL', el('a', { href: p.healthUrl, textContent: p.healthUrl, target: '_blank', rel: 'noopener' })],
    ['State', h ? h.state : 'Not checked yet'],
    ['HTTP', h?.httpStatus ?? '–'],
    ['Response', ms(h?.ms)],
    ['Checked', h ? `${when(h.checkedAt)} (${ago(h.checkedAt)})` : '–']
  ];
  if (h?.error) facts.push(['Error', h.error]);
  const det = h?.details;
  if (det) {
    facts.push(['Version', det.version ?? '–'], ['Commit', det.commit ?? '–'], ['Runtime', det.runtime ?? '–']);
    if (det.startedAt) facts.push(['Running since', `${when(det.startedAt)} (${ago(det.startedAt).replace(' ago', '')})`]);
  }
  content.push(el('dl', { className: 'mon-facts' }, ...facts.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', {}, v)])));

  if (det?.checks && Object.keys(det.checks).length) {
    content.push(table(['Check', 'Result', 'Time', 'Note'], Object.entries(det.checks).map(([name, c]) =>
      el('tr', { className: c.ok ? '' : 'is-bad' },
        td(name + (c.critical === false ? ' (not critical)' : '')),
        td(c.ok ? 'OK' : 'Failed'),
        td(ms(c.ms)),
        td(c.error || c.note || '')))));
  } else if (h && !det) {
    content.push(note(p.hasToken
      ? 'The endpoint didn\'t return @devotion/monitor details. Check the token matches its MONITOR_TOKEN.'
      : 'Plain health check. Add @devotion/monitor to the app and its token here to see version, commit and each check.'));
  }

  if (checks.length) {
    content.push(el('h4', { textContent: 'Latest checks' }));
    content.push(table(['Time', 'State', 'HTTP', 'Response', 'Error'], checks.map(c =>
      el('tr', { className: c.state === 'down' ? 'is-bad' : '' },
        td(when(c.checkedAt)), td(c.state), td(c.httpStatus), td(ms(c.ms)), td(c.error || '')))));
  }
  return section('Health', runButton(p.id, 'health', 'Check now', running), ...content);
}

function versionSection(d) {
  const { project: p, version: v } = d;
  if (!p.versionUrl) return section('Version', null, note('No version URL. Add one that answers JSON with a "version" field to show the live version.'));
  const btn = runButton(p.id, 'version', 'Check now', d.running.includes('version'));
  if (!v || v.url !== p.versionUrl) return section('Version', btn, note('Not checked yet.'));
  const facts = [
    ['URL', el('a', { href: v.url, textContent: v.url, target: '_blank', rel: 'noopener' })],
    ['Version', v.version ? vText(v.version) : '–'],
    ['Checked', `${when(v.checkedAt)} (${ago(v.checkedAt)})`]
  ];
  if (v.changedAt) facts.push(['Last change', `${v.previous ? `${vText(v.previous)} → ${vText(v.version)}, ` : ''}${when(v.changedAt)} (${ago(v.changedAt)})`]);
  return section('Version', btn,
    el('dl', { className: 'mon-facts' }, ...facts.flatMap(([k, val]) => [el('dt', { textContent: k }), el('dd', {}, val)])),
    v.error ? el('p', { className: 'contact-form__error', textContent: `${v.error}${v.version ? '. Showing the last version read.' : ''}` }) : null);
}

const SEVERITY_LABEL = { critical: 'Critical', high: 'High', moderate: 'Moderate', low: 'Low', unknown: 'Unknown', notice: 'Notice' };

function depsSections(d) {
  const { project: p, deps } = d;
  const running = d.running.includes('deps');
  const btn = p.githubRepo ? runButton(p.id, 'deps', 'Scan now', running) : null;
  if (!p.githubRepo) return [section('Dependencies', null, note('No GitHub repo. Add one to scan dependencies daily.'))];
  if (!deps) return [section('Dependencies', btn, note(running ? 'Scanning… this can take a minute or two.' : 'Not scanned yet.'))];

  const repoLink = el('a', { href: `https://github.com/${deps.repo}`, textContent: deps.repo, target: '_blank', rel: 'noopener' });
  const scanned = el('p', { className: 'mon-note' }, repoLink, ` (${deps.branch ?? '?'}), scanned ${ago(deps.checkedAt)}${running ? ', scanning again now…' : ''}. `,
    deps.files.length ? `Read ${deps.files.join(', ')}.` : '');
  if (deps.error) return [section('Dependencies', btn, scanned, el('p', { className: 'contact-form__error', textContent: deps.error }))];

  const c = deps.counts;
  const vulnContent = deps.vulns.length
    ? table(['Severity', 'Package', 'Installed', 'Fixed in', 'Advisory'], deps.vulns.map(v =>
        el('tr', { className: `sev-${v.severity}` },
          el('td', {}, el('span', { className: `mon-sev mon-sev--${v.severity}`, textContent: SEVERITY_LABEL[v.severity] })),
          td(`${v.name}${v.direct ? '' : ' (indirect)'}`),
          td(v.version),
          td(v.fixed ?? 'No fix yet'),
          tdLink(v.summary || v.id, v.url))))
    : note(`No known vulnerabilities in ${plural(c.locked, 'installed package')}.`);
  const vulnNote = c.notices
    ? note(`${plural(c.vulns, 'vulnerability', 'vulnerabilities')} and ${plural(c.notices, 'notice')} (unmaintained or unsound crates) in ${plural(c.locked, 'installed package')}.`)
    : null;

  // Updates: outdated first, with a toggle to show everything.
  const outdated = deps.packages.filter(x => x.update);
  const tableFor = list => table(['Package', 'Where', 'Installed', 'Latest', 'Update'], list.map(x =>
    el('tr', { className: x.update ? `upd-${x.update}` : '' },
      td(`${x.name}${x.dev ? ' (dev)' : ''}`),
      td(x.where || 'root'),
      td(`${x.current ?? '?'}${x.approx ? ' (from range)' : ''}`),
      td(x.latest ?? '?'),
      el('td', {}, x.update ? el('span', { className: `mon-upd mon-upd--${x.update}`, textContent: x.update }) : '–'))));
  const holder = el('div', {}, outdated.length ? tableFor(outdated) : note(`All ${plural(c.packages, 'dependency', 'dependencies')} are on their latest version.`));
  const toggle = el('label', { className: 'mon-check' }, el('input', { type: 'checkbox' }), ` Show all ${c.packages}`);
  $('input', toggle).addEventListener('change', e => holder.replaceChildren(tableFor(e.target.checked ? deps.packages : outdated)));

  return [
    section('Security', btn, scanned, vulnNote, vulnContent),
    section(`Updates (${c.outdated}: ${c.major} major, ${c.minor} minor, ${c.patch} patch)`, deps.packages.length ? toggle : null, holder)
  ];
}

/** Short names for an app's Sentry projects: availabliss-web, availabliss-ios → web, ios. */
function shortNames(slugs) {
  const names = Object.fromEntries(slugs.map(x => [x, x]));
  if (slugs.length < 2) return names;
  let prefix = slugs[0];
  for (const x of slugs) while (!x.startsWith(prefix)) prefix = prefix.slice(0, -1);
  prefix = prefix.slice(0, prefix.search(/[-_.][^-_.]*$/) + 1); // up to the last separator
  if (prefix && slugs.every(x => x.length > prefix.length)) for (const x of slugs) names[x] = x.slice(prefix.length);
  return names;
}

const countsText = s => `${s.more ? '100+' : s.unresolved} unresolved, ${plural(s.events24h, 'event')} and ${s.new24h} new in the last 24 hours`;
const sentryLink = s => s.url ? el('a', { href: s.url, textContent: 'Open in Sentry', target: '_blank', rel: 'noopener' }) : '';

function issuesTable(issues, names) {
  if (!issues.length) return null;
  return table(['Issue', 'Events today', 'Users', 'Last seen'], issues.map(i =>
    el('tr', { className: i.level === 'fatal' || i.level === 'error' ? '' : 'is-muted' },
      el('td', {},
        el('a', { href: i.url, target: '_blank', rel: 'noopener', textContent: i.title }),
        el('small', { textContent: ` ${names && i.project ? `${names[i.project]} · ` : ''}${i.shortId}${i.culprit ? ` · ${i.culprit}` : ''}` })),
      td(i.events24h), td(i.users), td(ago(i.lastSeen)))));
}

function sentrySection(d) {
  const { project: p, sentry: s } = d;
  if (!data.integrations.sentry) return section('Sentry', null, note('Sentry isn\'t set up. Set SENTRY_AUTH_TOKEN and SENTRY_ORG.'));
  if (!p.sentryProject) return section('Sentry', null, note('No Sentry project set for this project.'));
  const btn = runButton(p.id, 'sentry', 'Check now', d.running.includes('sentry'));
  if (!s) return section('Sentry', btn, note('Not checked yet.'));
  if (s.error) return section('Sentry', btn, el('p', { className: 'contact-form__error', textContent: s.error }));

  // One Sentry project: its figures and busiest issues.
  if (!s.projects) {
    const summary = el('p', { className: 'mon-note' }, `${countsText(s)}. Checked ${ago(s.checkedAt)}. `, sentryLink(s));
    return section('Sentry', btn, summary, issuesTable(s.top));
  }

  // Several: the totals and the busiest issues across them all, then each project's own figures.
  const names = shortNames(s.projects.map(x => x.slug));
  const summary = el('p', { className: 'mon-note' }, `All ${s.projects.length} projects: ${countsText(s)}. Checked ${ago(s.checkedAt)}.`);
  const perProject = el('ul', { className: 'mon-sentry-projects' }, ...s.projects.map(x =>
    el('li', {},
      el('strong', { textContent: names[x.slug] }), ' ',
      x.error
        ? el('span', { className: 'contact-form__error', textContent: x.error })
        : el('span', {}, `${countsText(x)}. `, sentryLink(x)))));
  return section('Sentry', btn, summary, perProject, issuesTable(s.top, names));
}

function coolifySection(d) {
  const { project: p, coolify: c } = d;
  if (!data.integrations.coolify) return section('Coolify', null, note('Coolify isn\'t set up. Set COOLIFY_URL and COOLIFY_TOKEN.'));
  if (!p.coolifyUuid) return section('Coolify', null, note('No Coolify app linked. Pick one under Edit.'));
  const btn = runButton(p.id, 'coolify');
  if (!c) return section('Coolify', btn, note('Not checked yet.'));
  if (c.error) return section('Coolify', btn, el('p', { className: 'contact-form__error', textContent: c.error }));
  const facts = [
    ['App', c.appUrl ? el('a', { href: c.appUrl, textContent: c.app.name, target: '_blank', rel: 'noopener' }) : c.app.name],
    ['Status', [c.state, c.health].filter(Boolean).join(', ') || '–'],
    ['Domains', c.app.fqdn || '–'],
    ['Source', c.app.gitRepository ? `${c.app.gitRepository}${c.app.gitBranch ? ` (${c.app.gitBranch})` : ''}` : '–'],
    ['Checked', ago(c.checkedAt)]
  ];
  return section('Coolify', btn,
    el('dl', { className: 'mon-facts' }, ...facts.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', {}, v)])),
    c.deployments.length
      ? table(['Deployed', 'Status', 'Commit', 'Message'], c.deployments.map(x =>
          el('tr', { className: x.status === 'failed' ? 'is-bad' : '' },
            tdLink(when(x.createdAt), x.url), td(x.status.replace(/_/g, ' ')), td(x.commit ? x.commit.slice(0, 7) : '–'), td(x.message || ''))))
      : note('No deployments yet.'));
}

async function refreshDetails() {
  if (detailsId == null) return;
  clearTimeout(detailsTimer);
  const id = detailsId;
  const d = await api(`/projects/${id}`);
  if (detailsId !== id) return;
  $('[data-details-title]').textContent = d.project.name;
  const body = $('[data-details-body]');
  const scroll = body.scrollTop;
  body.replaceChildren(healthSection(d), versionSection(d), ...depsSections(d), sentrySection(d), coolifySection(d));
  body.scrollTop = scroll;
  if (d.running.length) detailsTimer = setTimeout(() => refreshDetails().catch(() => {}), 4000);
}

async function openDetails(id) {
  detailsId = id;
  $('[data-details-title]').textContent = data.projects.find(p => p.id === id)?.name ?? '';
  $('[data-details-body]').replaceChildren(note('Loading…'));
  detailsDialog.showModal();
  try { await refreshDetails(); } catch (err) { $('[data-details-body]').replaceChildren(note(err.message)); }
}

/* ---------- Add / edit ---------- */

const editDialog = $('[data-edit-dialog]');
const form = $('[data-edit-form]');
const editError = $('[data-edit-error]');
let editing = null;
let coolifyApps = null;

async function loadCoolifyApps() {
  const select = form.elements.coolifyUuid;
  const hint = $('[data-coolify-hint]');
  if (!data.integrations.coolify) {
    select.disabled = true;
    hint.textContent = 'Set COOLIFY_URL and COOLIFY_TOKEN to link a Coolify app.';
    return;
  }
  if (!coolifyApps) {
    const res = await api('/coolify/apps').catch(err => ({ apps: [], error: err.message }));
    if (res.error) hint.textContent = res.error;
    coolifyApps = res.apps;
  }
  const current = select.value;
  select.replaceChildren(el('option', { value: '', textContent: 'None' }),
    ...coolifyApps.map(a => el('option', { value: a.uuid, textContent: `${a.name}${a.fqdn ? ` (${host(a.fqdn.split(',')[0])})` : ''}` })));
  // A saved app Coolify no longer lists still shows, so saving doesn't silently unlink it.
  if (current && !coolifyApps.some(a => a.uuid === current)) select.append(el('option', { value: current, textContent: `${current} (not found)` }));
  select.value = current;
}

form.elements.coolifyUuid.addEventListener('change', e => {
  const app = coolifyApps?.find(a => a.uuid === e.target.value);
  if (!app) return;
  const f = form.elements;
  const domain = app.fqdn?.split(',')[0]?.trim();
  if (!f.healthUrl.value && domain) f.healthUrl.value = `${domain.replace(/\/$/, '')}${app.healthCheckPath && app.healthCheckPath !== '/' ? app.healthCheckPath : '/'}`;
  if (!f.githubRepo.value && app.gitRepository) f.githubRepo.value = app.gitRepository.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
  if (!f.name.value) f.name.value = app.name;
});

function fillIcons() {
  const select = form.elements.icon;
  if (select.options.length > 1) return;
  select.append(...icons.map(i => el('option', { value: i, textContent: i })));
}

async function openEdit(p) {
  editing = p;
  fillIcons();
  form.reset();
  editError.hidden = true;
  const f = form.elements;
  $('[data-edit-title]').textContent = p ? `Edit ${p.name}` : 'Add project';
  $('[data-delete]').hidden = !p;
  f.name.value = p?.name ?? '';
  f.icon.value = p?.icon ?? '';
  f.healthUrl.value = p?.healthUrl ?? '';
  f.githubRepo.value = p?.githubRepo ?? '';
  f.sentryProject.value = p?.sentryProject ?? '';
  f.enabled.checked = p ? p.enabled : true;
  f.healthToken.value = '';
  f.versionUrl.value = p?.versionUrl ?? '';
  f.healthToken.placeholder = p?.hasToken ? 'Saved. Type a new one to replace it.' : 'Optional';
  $('[data-clear-token]').hidden = !p?.hasToken;
  // Set the Coolify value first, so loading the list keeps it.
  f.coolifyUuid.replaceChildren(el('option', { value: '', textContent: 'None' }));
  if (p?.coolifyUuid) f.coolifyUuid.append(el('option', { value: p.coolifyUuid, textContent: p.coolifyUuid }));
  f.coolifyUuid.value = p?.coolifyUuid ?? '';
  editDialog.showModal();
  f.name.focus();
  loadCoolifyApps();
}

form.addEventListener('submit', async e => {
  e.preventDefault();
  const f = form.elements;
  const body = {
    name: f.name.value,
    icon: f.icon.value,
    healthUrl: f.healthUrl.value,
    versionUrl: f.versionUrl.value,
    githubRepo: f.githubRepo.value,
    sentryProject: f.sentryProject.value,
    coolifyUuid: f.coolifyUuid.value,
    enabled: f.enabled.checked
  };
  // The token is write-only: only send it to set or remove it.
  if (f.healthToken.value.trim()) body.healthToken = f.healthToken.value;
  else if (f.clearToken.checked) body.healthToken = '';
  const btn = $('button[type="submit"]', form);
  btn.disabled = true;
  editError.hidden = true;
  try {
    if (editing) await api(`/projects/${editing.id}`, { method: 'PUT', body: JSON.stringify(body) });
    else await post('/projects', body);
    editDialog.close();
    showToast(editing ? 'Saved. Checking it now.' : 'Added. Checking it now.');
    await load();
    // The first checks run in the background: look again shortly.
    setTimeout(load, 3000);
  } catch (err) {
    editError.textContent = err.message;
    editError.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

$('[data-delete]').addEventListener('click', async () => {
  if (!editing || !confirm(`Delete ${editing.name} from the monitor? Its check history goes too. This can't be undone.`)) return;
  try {
    await api(`/projects/${editing.id}`, { method: 'DELETE' });
    editDialog.close();
    showToast(`${editing.name} deleted.`);
    load();
  } catch (err) {
    editError.textContent = err.message;
    editError.hidden = false;
  }
});

/* ---------- Page actions ---------- */

$$('[data-add]').forEach(b => b.addEventListener('click', () => openEdit(null)));

$('[data-import]').addEventListener('click', e => busy(e.currentTarget, async () => {
  const { added } = await post('/import');
  showToast(added ? `Added ${plural(added, 'project')}. Health checked; dependency scans follow within a minute.` : 'Every project is already here.');
  await load();
  setTimeout(load, 4000);
}));

$('[data-run-all]').addEventListener('click', e => busy(e.currentTarget, async () => {
  await post('/run-all');
  await load();
  showToast('Checked health, versions, Sentry and Coolify.');
}));

$('[data-test-alert]').addEventListener('click', e => busy(e.currentTarget, async () => {
  const r = await post('/test-alert');
  const parts = [r.email ? `Email failed: ${r.email}` : 'Email sent', r.push ? `push: ${r.push}` : 'push sent'];
  showToast(`${parts.join('; ')}.`);
}));

$('[data-logout]').addEventListener('click', async () => {
  await fetch('/api/admin/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
  location.href = '/admin';
});

/* ---------- Start ---------- */

fetch('/projects.json')
  .then(r => r.json())
  .then(j => { icons = ['devotion', ...j.projects.map(p => p.icon)]; })
  .catch(() => {});

load();
