// Admin: sign in with an emailed code, then read and delete contact form messages.

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const body = document.body;

const loginView = $('[data-view="login"]');
const inboxView = $('[data-view="inbox"]');
const sendStep = $('[data-step="send"]');
const verifyForm = $('[data-verify]');
const codeInput = $('#admin-code');
const loginError = $('[data-login-error]');
const inboxError = $('[data-inbox-error]');
const list = $('[data-list]');
const countEl = $('[data-count]');
const template = $('#message-template');

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    credentials: 'same-origin'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'Something went wrong.');
    err.status = res.status;
    throw err;
  }
  return data;
}

function showError(el, msg) {
  el.textContent = msg || '';
  el.hidden = !msg;
}

function setView(view) {
  body.dataset.state = view;
  loginView.hidden = view !== 'login';
  inboxView.hidden = view !== 'inbox';
}

/* ---------- Sign in ---------- */

// Where to go after signing in, e.g. /admin?next=/assets. Only paths on this site.
const next = new URLSearchParams(location.search).get('next');
const safeNext = next && /^\/(?!\/)[\w\-/]*$/.test(next) ? next : null;
function goNext() {
  if (!safeNext) return false;
  location.replace(safeNext);
  return true;
}

async function sendCode(btn) {
  btn.disabled = true;
  showError(loginError, '');
  try {
    await api('/api/admin/code', { method: 'POST', body: '{}' });
    sendStep.hidden = true;
    verifyForm.hidden = false;
    codeInput.value = '';
    codeInput.focus();
  } catch (err) {
    showError(loginError, err.message);
  } finally {
    btn.disabled = false;
  }
}

$$('[data-send-code]').forEach(btn => btn.addEventListener('click', () => sendCode(btn)));

verifyForm.addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('button[type="submit"]', verifyForm);
  btn.disabled = true;
  showError(loginError, '');
  try {
    await api('/api/admin/verify', { method: 'POST', body: JSON.stringify({ code: codeInput.value.trim() }) });
    if (goNext()) return;
    await loadInbox();
  } catch (err) {
    showError(loginError, err.message);
    codeInput.select();
  } finally {
    btn.disabled = false;
  }
});

$('[data-logout]').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST', body: '{}' }).catch(() => {});
  sendStep.hidden = false;
  verifyForm.hidden = true;
  setView('login');
});

/* ---------- Inbox ---------- */

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function render(items) {
  countEl.textContent = String(items.length).padStart(2, '0');
  if (!items.length) {
    list.innerHTML = '<p class="grid__status">No messages yet.</p>';
    return;
  }
  list.replaceChildren(...items.map(m => {
    const el = template.content.firstElementChild.cloneNode(true);
    $('.admin-msg__name', el).textContent = m.name;
    const email = $('.admin-msg__email', el);
    email.textContent = m.email;
    email.href = `mailto:${m.email}`;
    const date = new Date(m.createdAt);
    const time = $('.admin-msg__date', el);
    time.dateTime = date.toISOString();
    time.textContent = dateFmt.format(date);
    $('.admin-msg__body', el).textContent = m.message;
    $('[data-reply]', el).href = `mailto:${m.email}?subject=${encodeURIComponent('Re: your message to Devotion Software')}`;
    $('[data-delete]', el).addEventListener('click', () => remove(m, el));
    return el;
  }));
}

async function loadInbox() {
  showError(inboxError, '');
  try {
    const { submissions } = await api('/api/admin/submissions');
    setView('inbox');
    render(submissions);
  } catch (err) {
    if (err.status === 401) return setView('login');
    setView('inbox');
    showError(inboxError, err.message);
  }
}

async function remove(m, el) {
  if (!confirm(`Delete the message from ${m.name}? This can't be undone.`)) return;
  try {
    await api(`/api/admin/submissions/${m.id}`, { method: 'DELETE' });
    el.remove();
    const left = $$('.admin-msg', list).length;
    countEl.textContent = String(left).padStart(2, '0');
    if (!left) render([]);
  } catch (err) {
    if (err.status === 401) return setView('login');
    showError(inboxError, err.message);
  }
}

$('[data-refresh]').addEventListener('click', loadInbox);

// Already signed in and sent here with ?next=: go straight on.
(async () => {
  if (safeNext && (await api('/api/admin/session').then(() => true, () => false)) && goNext()) return;
  loadInbox();
})();
