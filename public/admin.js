// Admin: sign in with a passkey or an emailed code, then read and delete contact form messages.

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

/* ---------- Passkeys ---------- */

// The browser's WebAuthn API takes and gives ArrayBuffers; the server speaks base64url JSON.
const passkeysSupported = !!(window.PublicKeyCredential && navigator.credentials?.create);
const b64ToBuf = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)).buffer;
const bufToB64 = b => b && btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function credentialToJSON(cred) {
  const r = cred.response;
  const response = { clientDataJSON: bufToB64(r.clientDataJSON) };
  if (r.attestationObject) {
    response.attestationObject = bufToB64(r.attestationObject);
    response.transports = r.getTransports?.() || [];
  } else {
    response.authenticatorData = bufToB64(r.authenticatorData);
    response.signature = bufToB64(r.signature);
    if (r.userHandle) response.userHandle = bufToB64(r.userHandle);
  }
  return {
    id: cred.id,
    rawId: bufToB64(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    clientExtensionResults: cred.getClientExtensionResults?.() || {},
    response
  };
}

// "Not now" or a cancelled browser prompt isn't an error worth showing.
const cancelled = err => err?.name === 'NotAllowedError' || err?.name === 'AbortError';

const passkeySignin = $('[data-passkey-signin]');
const emailButton = $('[data-email-button]');

async function offerPasskeySignin() {
  if (!passkeysSupported) return;
  const { available } = await api('/api/admin/passkey').catch(() => ({ available: false }));
  passkeySignin.hidden = !available;
  // With a passkey on offer, the email code becomes the second choice.
  emailButton.classList.toggle('btn-primary', !available);
  emailButton.classList.toggle('btn-ghost', available);
}

$('[data-passkey-button]').addEventListener('click', async e => {
  const btn = e.currentTarget;
  btn.disabled = true;
  showError(loginError, '');
  try {
    const { options } = await api('/api/admin/passkey/options', { method: 'POST', body: '{}' });
    const cred = await navigator.credentials.get({
      publicKey: {
        ...options,
        challenge: b64ToBuf(options.challenge),
        allowCredentials: (options.allowCredentials || []).map(c => ({ ...c, id: b64ToBuf(c.id) }))
      }
    });
    await api('/api/admin/passkey/verify', { method: 'POST', body: JSON.stringify({ response: credentialToJSON(cred) }) });
    if (goNext()) return;
    await loadInbox();
  } catch (err) {
    if (!cancelled(err)) showError(loginError, err.status ? err.message : "That passkey didn't work. Try again, or email yourself a code.");
  } finally {
    btn.disabled = false;
  }
});

const passkeysDialog = $('[data-passkeys-dialog]');
const passkeysList = $('[data-passkeys-list]');
const passkeysError = $('[data-passkeys-error]');
const nudge = $('[data-passkey-nudge]');
const NUDGE_KEY = 'ds-passkey-nudge-dismissed';

function renderPasskeys(items) {
  if (!items.length) {
    passkeysList.innerHTML = '<li class="admin-passkeys__empty">No passkeys yet.</li>';
    return;
  }
  passkeysList.replaceChildren(...items.map(p => {
    const li = document.createElement('li');
    const info = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'admin-passkeys__name';
    name.textContent = p.name;
    const meta = document.createElement('div');
    meta.className = 'admin-passkeys__meta';
    meta.textContent = `Added ${dateFmt.format(new Date(p.createdAt))}` +
      (p.lastUsedAt ? ` · last used ${dateFmt.format(new Date(p.lastUsedAt))}` : ' · not used yet');
    info.append(name, meta);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-ghost';
    del.textContent = 'Remove';
    del.addEventListener('click', () => removePasskey(p));
    li.append(info, del);
    return li;
  }));
}

async function loadPasskeys() {
  const { passkeys } = await api('/api/admin/passkeys');
  renderPasskeys(passkeys);
  return passkeys;
}

async function removePasskey(p) {
  if (!confirm(`Remove the passkey "${p.name}"? You can still sign in with an emailed code.`)) return;
  showError(passkeysError, '');
  try {
    const { passkeys } = await api(`/api/admin/passkeys/${p.id}`, { method: 'DELETE' });
    renderPasskeys(passkeys);
  } catch (err) {
    showError(passkeysError, err.message);
  }
}

/** A name for the list, e.g. "Mac · Safari", so you can tell passkeys apart. */
function deviceName() {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${os} · ${browser}` : os;
}

async function addPasskey(btn) {
  btn.disabled = true;
  showError(passkeysError, '');
  showError(inboxError, '');
  try {
    const { options } = await api('/api/admin/passkeys/options', { method: 'POST', body: '{}' });
    const cred = await navigator.credentials.create({
      publicKey: {
        ...options,
        challenge: b64ToBuf(options.challenge),
        user: { ...options.user, id: b64ToBuf(options.user.id) },
        excludeCredentials: (options.excludeCredentials || []).map(c => ({ ...c, id: b64ToBuf(c.id) }))
      }
    });
    const { passkeys } = await api('/api/admin/passkeys', {
      method: 'POST',
      body: JSON.stringify({ response: credentialToJSON(cred), name: deviceName() })
    });
    renderPasskeys(passkeys);
    nudge.hidden = true;
  } catch (err) {
    if (err?.name === 'InvalidStateError') err = new Error('This device already has a passkey for the admin.');
    else if (cancelled(err)) return;
    showError(passkeysDialog.open ? passkeysError : inboxError, err.message);
  } finally {
    btn.disabled = false;
  }
}

$$('[data-passkey-add]').forEach(btn => btn.addEventListener('click', () => addPasskey(btn)));

const passkeysOpen = $('[data-passkeys-open]');
passkeysOpen.hidden = !passkeysSupported;
passkeysOpen.addEventListener('click', async () => {
  showError(passkeysError, '');
  passkeysDialog.showModal();
  try {
    await loadPasskeys();
  } catch (err) {
    showError(passkeysError, err.message);
  }
});
$('[data-passkeys-close]').addEventListener('click', () => passkeysDialog.close());

$('[data-nudge-dismiss]').addEventListener('click', () => {
  nudge.hidden = true;
  try { localStorage.setItem(NUDGE_KEY, '1'); } catch {}
});

/** After signing in, suggest a passkey if there are none and it hasn't been turned down here. */
async function maybeNudge() {
  let dismissed = false;
  try { dismissed = localStorage.getItem(NUDGE_KEY) === '1'; } catch {}
  if (!passkeysSupported || dismissed) return;
  const passkeys = await loadPasskeys().catch(() => null);
  nudge.hidden = !passkeys || passkeys.length > 0;
}

$('[data-logout]').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST', body: '{}' }).catch(() => {});
  sendStep.hidden = false;
  verifyForm.hidden = true;
  setView('login');
  offerPasskeySignin();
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
    maybeNudge();
  } catch (err) {
    if (err.status === 401) {
      await offerPasskeySignin(); // before showing the form, so the button doesn't pop in
      return setView('login');
    }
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
