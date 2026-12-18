import { and, desc, eq, gt, isNull, lt } from 'drizzle-orm';
import { timingSafeEqual } from 'node:crypto';
import { db } from './db.ts';
import { adminCodes, adminSessions } from './schema.ts';
import { sendAdminCodeEmail } from './email.ts';

const CODE_TTL_MS = 10 * 60 * 1000;
const CODE_MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE = 'ds_admin';

const sha256 = (s: string) => new Bun.CryptoHasher('sha256').update(s).digest('hex');

function randomCode(): string {
  // Rejection sampling keeps the 6 digits uniform.
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0]! >= 4_294_000_000);
  return String(buf[0]! % 1_000_000).padStart(6, '0');
}

/** Emails a fresh code to the admin and invalidates any earlier unused ones. */
export async function issueCode(): Promise<void> {
  const code = randomCode();
  const now = new Date();
  await db.update(adminCodes).set({ usedAt: now }).where(isNull(adminCodes.usedAt));
  await db.insert(adminCodes).values({ codeHash: sha256(code), expiresAt: new Date(now.getTime() + CODE_TTL_MS) });
  await sendAdminCodeEmail(code);
}

/** Checks a code against the latest live one. Returns a session token on success. */
export async function verifyCode(code: string): Promise<string | null> {
  const now = new Date();
  const [row] = await db
    .select()
    .from(adminCodes)
    .where(and(isNull(adminCodes.usedAt), gt(adminCodes.expiresAt, now)))
    .orderBy(desc(adminCodes.id))
    .limit(1);
  if (!row) return null;

  const ok = /^\d{6}$/.test(code) && timingSafeEqual(Buffer.from(sha256(code)), Buffer.from(row.codeHash));
  if (!ok) {
    const attempts = row.attempts + 1;
    await db
      .update(adminCodes)
      .set({ attempts, usedAt: attempts >= CODE_MAX_ATTEMPTS ? now : null })
      .where(eq(adminCodes.id, row.id));
    return null;
  }

  await db.update(adminCodes).set({ usedAt: now }).where(eq(adminCodes.id, row.id));
  return createSession();
}

/** Starts a 30-day session (after a code or a passkey) and returns its token for the cookie. */
export async function createSession(): Promise<string> {
  const now = new Date();
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  await db.insert(adminSessions).values({ tokenHash: sha256(token), expiresAt: new Date(now.getTime() + SESSION_TTL_MS) });
  await db.delete(adminSessions).where(lt(adminSessions.expiresAt, now));
  return token;
}

export async function isValidSession(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const [row] = await db
    .select({ id: adminSessions.id })
    .from(adminSessions)
    .where(and(eq(adminSessions.tokenHash, sha256(token)), gt(adminSessions.expiresAt, new Date())))
    .limit(1);
  return !!row;
}

export async function endSession(token: string | undefined): Promise<void> {
  if (token) await db.delete(adminSessions).where(eq(adminSessions.tokenHash, sha256(token)));
}

export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure ? '; Secure' : ''}`;
}

export function clearedCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

/** Fixed-window in-memory rate limiter. Fine for a single instance. */
export function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (key: string): boolean => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    const entry = hits.get(key);
    if (!entry || entry.reset < now) {
      hits.set(key, { count: 1, reset: now + windowMs });
      return true;
    }
    entry.count++;
    return entry.count <= limit;
  };
}
