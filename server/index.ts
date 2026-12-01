import { desc, eq } from 'drizzle-orm';
import { resolve, sep } from 'node:path';
import { db } from './db.ts';
import { submissions } from './schema.ts';
import { sendSubmissionEmail } from './email.ts';
import {
  SESSION_COOKIE,
  clearedCookie,
  endSession,
  isValidSession,
  issueCode,
  rateLimiter,
  sessionCookie,
  verifyCode
} from './auth.ts';

const PUBLIC_DIR = resolve(import.meta.dir, '../public');
const PORT = Number(process.env.PORT || 3000);

const contactLimit = rateLimiter(5, 10 * 60 * 1000); // 5 messages per IP per 10 min
const codeLimit = rateLimiter(3, 10 * 60 * 1000); // 3 code emails per IP per 10 min
const codeGlobalLimit = rateLimiter(10, 60 * 60 * 1000); // and 10 per hour overall
const verifyLimit = rateLimiter(20, 10 * 60 * 1000);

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

  const name = str(body.name);
  const email = str(body.email);
  const message = str(body.message);
  if (!name || name.length > 200) return json({ error: 'Please enter your name.' }, 400);
  if (!EMAIL_RE.test(email) || email.length > 320) return json({ error: 'Please enter a valid email address.' }, 400);
  if (!message || message.length > 5000) return json({ error: 'Please enter a message (up to 5,000 characters).' }, 400);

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

  const del = path.match(/^\/api\/admin\/submissions\/(\d+)$/);
  if (del && req.method === 'DELETE') {
    await db.delete(submissions).where(eq(submissions.id, Number(del[1])));
    return json({ ok: true });
  }

  return json({ error: 'Not found.' }, 404);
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
      if (pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && !sameOrigin(req)) return json({ error: 'Forbidden.' }, 403);
        const ip = clientIp(req, server);
        if (pathname === '/api/contact' && req.method === 'POST') return await handleContact(req, ip);
        if (pathname.startsWith('/api/admin/')) return await handleAdmin(req, pathname, ip);
        return json({ error: 'Not found.' }, 404);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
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
