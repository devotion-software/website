import { desc, eq, sql } from 'drizzle-orm';
import { resolve, sep } from 'node:path';
import { createMonitor } from '@devotion/monitor';
import pkg from '../package.json' with { type: 'json' };
import { db } from './db.ts';
import { submissions } from './schema.ts';
import { sendSubmissionEmail } from './email.ts';
import { MAX_LINKS, checkFormToken, hasTooManyLinks, issueFormToken } from './spam.ts';
import { assetDefaults, assetFile, assetZip, manifest } from './assets.ts';
import { handleMonitor } from './monitor/routes.ts';
import { startMonitor } from './monitor/scheduler.ts';
import {
  SESSION_COOKIE,
  clearedCookie,
  createSession,
  endSession,
  isValidSession,
  issueCode,
  rateLimiter,
  sessionCookie,
  verifyCode
} from './auth.ts';
import * as passkeys from './passkeys.ts';

const PUBLIC_DIR = resolve(import.meta.dir, '../public');
// Pages that need an admin session (not in public/, so never served as static files).
const PRIVATE_DIR = resolve(import.meta.dir, '../private');
const PORT = Number(process.env.PORT || 3000);

const contactLimit = rateLimiter(5, 10 * 60 * 1000); // 5 messages per IP per 10 min
const codeLimit = rateLimiter(3, 10 * 60 * 1000); // 3 code emails per IP per 10 min
const codeGlobalLimit = rateLimiter(10, 60 * 60 * 1000); // and 10 per hour overall
const verifyLimit = rateLimiter(20, 10 * 60 * 1000);
const passkeyLimit = rateLimiter(30, 10 * 60 * 1000); // passkey sign-in starts per IP

// GET /health, read by the admin monitor. Details need MONITOR_TOKEN; anyone else gets { ok, status }.
const health = createMonitor({
  app: 'website',
  version: pkg.version,
  checks: { db: () => db.execute(sql`select 1`) }
});

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin'
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...SECURITY_HEADERS, 'cache-control': 'no-store', ...headers } });

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clientIp(req: Request, server: Bun.Server<undefined>): string {
  return (
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    server.requestIP(req)?.address ||
    'unknown'
  );
}

function isHttps(req: Request): boolean {
  return req.headers.get('x-forwarded-proto') === 'https' || new URL(req.url).protocol === 'https:';
}

function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
}

/** The host the browser sees, for passkeys: `devotion.software`, or `localhost` in dev. */
function siteOf(req: Request): passkeys.Site {
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || new URL(req.url).host;
  return { rpID: host.replace(/:\d+$/, ''), origin: `${isHttps(req) ? 'https' : 'http'}://${host}` };
}

/** Rejects cross-site writes: the Origin must match the host we're served on. */
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  if (!req.headers.get('content-type')?.includes('application/json')) return null;
  try {
    const body = await req.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/* ---------- Handlers ---------- */

async function handleContact(req: Request, ip: string): Promise<Response> {
  const body = await readJson(req);
  if (!body) return json({ error: 'Invalid request.' }, 400);

  // Honeypot: real visitors never see or fill this field.
  if (str(body.company)) return json({ ok: true });

  // The page gets a signed token before sending; see spam.ts. 'token' tells it to get a new one and retry.
  const token = checkFormToken(str(body.token));
  if (token === 'invalid') return json({ error: 'The form expired. Please try again.', code: 'token' }, 400);
  if (token === 'too-fast') return json({ error: 'That was quick! Please wait a moment and send it again.' }, 400);

  const name = str(body.name);
  const email = str(body.email);
  const message = str(body.message);
  if (!name || name.length > 200) return json({ error: 'Please enter your name.' }, 400);
  if (!EMAIL_RE.test(email) || email.length > 320) return json({ error: 'Please enter a valid email address.' }, 400);
  if (!message || message.length > 5000) return json({ error: 'Please enter a message (up to 5,000 characters).' }, 400);
  if (hasTooManyLinks(message)) return json({ error: `Please include no more than ${MAX_LINKS} links.` }, 400);

  if (!contactLimit(ip)) return json({ error: 'Too many messages. Please try again later.' }, 429);

  await db.insert(submissions).values({
    name,
    email,
    message,
    ip,
    userAgent: req.headers.get('user-agent')?.slice(0, 500) ?? null
  });

  // The message is saved either way, so a mail failure shouldn't fail the visitor.
  sendSubmissionEmail({ name, email, message }).catch((err) => console.error('Submission email failed:', err));
  return json({ ok: true });
}

async function handleAdmin(req: Request, path: string, ip: string): Promise<Response> {
  const token = getCookie(req, SESSION_COOKIE);
  const secure = isHttps(req);

  if (path === '/api/admin/code' && req.method === 'POST') {
    if (!codeLimit(ip) || !codeGlobalLimit('all')) return json({ error: 'Too many codes requested. Try again in a few minutes.' }, 429);
    await issueCode();
    return json({ ok: true });
  }

  if (path === '/api/admin/verify' && req.method === 'POST') {
    if (!verifyLimit(ip)) return json({ error: 'Too many attempts. Try again later.' }, 429);
    const body = await readJson(req);
    const newToken = body && (await verifyCode(str(body.code)));
    if (!newToken) return json({ error: 'That code is wrong or has expired.' }, 401);
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(newToken, secure) });
  }

  // Passkey sign-in. Whether any exist only decides if the page offers the button.
  if (path === '/api/admin/passkey' && req.method === 'GET') return json({ available: await passkeys.hasPasskeys() });

  if (path === '/api/admin/passkey/options' && req.method === 'POST') {
    if (!passkeyLimit(ip)) return json({ error: 'Too many attempts. Try again later.' }, 429);
    return json({ options: await passkeys.authenticationOptions(siteOf(req)) });
  }

  if (path === '/api/admin/passkey/verify' && req.method === 'POST') {
    if (!verifyLimit(ip)) return json({ error: 'Too many attempts. Try again later.' }, 429);
    const body = await readJson(req);
    const ok = !!body?.response && (await passkeys.authenticate(siteOf(req), body.response as never));
    if (!ok) return json({ error: "That passkey didn't work. Try again, or email yourself a code." }, 401);
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(await createSession(), secure) });
  }

  if (path === '/api/admin/logout' && req.method === 'POST') {
    await endSession(token);
    return json({ ok: true }, 200, { 'set-cookie': clearedCookie(secure) });
  }

  if (!(await isValidSession(token))) return json({ error: 'Not signed in.' }, 401);

  if (path === '/api/admin/session' && req.method === 'GET') return json({ ok: true });

  if (path === '/api/admin/submissions' && req.method === 'GET') {
    const rows = await db
      .select({
        id: submissions.id,
        name: submissions.name,
        email: submissions.email,
        message: submissions.message,
        createdAt: submissions.createdAt
      })
      .from(submissions)
      .orderBy(desc(submissions.createdAt), desc(submissions.id));
    return json({ submissions: rows });
  }

  // Managing passkeys, once signed in.
  if (path === '/api/admin/passkeys' && req.method === 'GET') return json({ passkeys: await passkeys.listPasskeys() });

  if (path === '/api/admin/passkeys/options' && req.method === 'POST') {
    return json({ options: await passkeys.registrationOptions(siteOf(req)) });
  }

  if (path === '/api/admin/passkeys' && req.method === 'POST') {
    const body = await readJson(req);
    const ok = !!body?.response && (await passkeys.register(siteOf(req), body.response as never, str(body.name)));
    if (!ok) return json({ error: "The passkey couldn't be saved. Please try again." }, 400);
    return json({ passkeys: await passkeys.listPasskeys() });
  }

  const passkeyId = path.match(/^\/api\/admin\/passkeys\/(\d+)$/);
  if (passkeyId && req.method === 'DELETE') {
    await passkeys.deletePasskey(Number(passkeyId[1]));
    return json({ passkeys: await passkeys.listPasskeys() });
  }

  if (path === '/api/admin/monitor' || path.startsWith('/api/admin/monitor/')) return handleMonitor(req, path, () => readJson(req), json);

  if (path === '/api/admin/assets' && req.method === 'GET') return json({ ...manifest(), defaults: assetDefaults });

  if (path === '/api/admin/assets/file' && req.method === 'GET') {
    const q = new URL(req.url).searchParams;
    const file = await assetFile(q.get('path') || '', q.get('format') || 'svg', Number(q.get('size')) || assetDefaults.defaultPngSize);
    if (!file) return json({ error: 'Not found.' }, 404);
    return download(file.data, file.type, file.filename, q.get('inline') === '1');
  }

  if (path === '/api/admin/assets/zip' && req.method === 'GET') {
    const z = assetZip(new URL(req.url).searchParams.get('project') || 'all');
    if (!z) return json({ error: 'Not found.' }, 404);
    return download(await z.data, 'application/zip', z.filename, false);
  }

  const del = path.match(/^\/api\/admin\/submissions\/(\d+)$/);
  if (del && req.method === 'DELETE') {
    await db.delete(submissions).where(eq(submissions.id, Number(del[1])));
    return json({ ok: true });
  }

  return json({ error: 'Not found.' }, 404);
}

/** A file response, as a download or (for previews) inline. Admin-only, so never cached publicly. */
function download(data: Buffer, type: string, filename: string, inline: boolean): Response {
  const headers: Record<string, string> = {
    ...SECURITY_HEADERS,
    'content-type': type,
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
    'cache-control': 'private, max-age=3600'
  };
  // An SVG opened directly is a document: allow its own styles and nothing else.
  if (type === 'image/svg+xml') headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'";
  return new Response(data, { headers });
}

/** Admin-only pages (/assets, /admin/monitor). Without a session, go via the admin sign-in and come back. */
const PRIVATE_PAGES: Record<string, string> = {
  '/assets': 'assets.html',
  '/admin/monitor': 'monitor.html'
};

async function servePrivatePage(req: Request, path: string): Promise<Response> {
  if (!(await isValidSession(getCookie(req, SESSION_COOKIE)))) {
    return new Response(null, { status: 302, headers: { ...SECURITY_HEADERS, location: `/admin?next=${path}`, 'cache-control': 'no-store' } });
  }
  return new Response(Bun.file(resolve(PRIVATE_DIR, PRIVATE_PAGES[path]!)), {
    headers: {
      ...SECURITY_HEADERS,
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      'x-frame-options': 'DENY'
    }
  });
}

async function serveStatic(path: string): Promise<Response> {
  if (path === '/') path = '/index.html';
  else if (path === '/admin' || path === '/admin/') path = '/admin.html';

  const file = resolve(PUBLIC_DIR, '.' + decodeURIComponent(path));
  if (!file.startsWith(PUBLIC_DIR + sep)) return new Response('Not found', { status: 404 });

  const f = Bun.file(file);
  if (!(await f.exists())) return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });

  const isHtml = file.endsWith('.html');
  const headers: Record<string, string> = {
    ...SECURITY_HEADERS,
    'cache-control': isHtml ? 'no-cache' : 'public, max-age=14400'
  };
  if (file.endsWith('admin.html')) {
    headers['x-robots-tag'] = 'noindex, nofollow';
    headers['x-frame-options'] = 'DENY';
    headers['cache-control'] = 'no-store';
  }
  return new Response(f, { headers });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req, server) {
    const { pathname } = new URL(req.url);
    try {
      if (pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) return await health.handler(req);
      if (pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && !sameOrigin(req)) return json({ error: 'Forbidden.' }, 403);
        const ip = clientIp(req, server);
        if (pathname === '/api/contact' && req.method === 'POST') return await handleContact(req, ip);
        if (pathname === '/api/contact/token' && req.method === 'GET') return json({ token: issueFormToken() });
        if (pathname.startsWith('/api/admin/')) return await handleAdmin(req, pathname, ip);
        return json({ error: 'Not found.' }, 404);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
      const page = pathname.replace(/(.)\/$/, '$1');
      if (page in PRIVATE_PAGES) return await servePrivatePage(req, page);
      return await serveStatic(pathname);
    } catch (err) {
      console.error(`${req.method} ${pathname} failed:`, err);
      return pathname.startsWith('/api/')
        ? json({ error: 'Something went wrong. Please try again.' }, 500)
        : new Response('Server error', { status: 500 });
    }
  }
});

console.log(`Devotion Software running on http://localhost:${server.port}`);
startMonitor();
