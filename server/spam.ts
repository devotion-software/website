import { createHmac, timingSafeEqual } from 'node:crypto';

// Contact form spam checks, on top of the honeypot and the per-IP rate limit.
//
// The page fetches a signed form token with JavaScript before the visitor sends a
// message. Bots that post straight to /api/contact have no token, and bots that send
// one too soon after getting it (faster than a person could write a message) are
// turned away. The token is stateless: a timestamp signed with CONTACT_FORM_SECRET.

// Without a fixed secret, a random one per process: tokens then stop working on
// restart, and the page simply fetches a new one and tries again.
const SECRET = process.env.CONTACT_FORM_SECRET || Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');

const MIN_FILL_MS = 3_000; // quicker than this from token to send is a bot
const MAX_AGE_MS = 24 * 60 * 60 * 1000; // a page left open for a day gets a new token
const MAX_LINKS = 3;

const sign = (issuedAt: string) => createHmac('sha256', SECRET).update(`contact:${issuedAt}`).digest('base64url');

export function issueFormToken(): string {
  const issuedAt = String(Date.now());
  return `${issuedAt}.${sign(issuedAt)}`;
}

export type TokenCheck = 'ok' | 'invalid' | 'too-fast';

export function checkFormToken(token: string): TokenCheck {
  const [issuedAt, sig] = token.split('.');
  if (!issuedAt || !sig || !/^\d{13}$/.test(issuedAt)) return 'invalid';
  const expected = Buffer.from(sign(issuedAt));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return 'invalid';
  const age = Date.now() - Number(issuedAt);
  if (age < 0 || age > MAX_AGE_MS) return 'invalid';
  if (age < MIN_FILL_MS) return 'too-fast';
  return 'ok';
}

/** Spam usually carries a pile of links, or forum link markup. */
export function hasTooManyLinks(text: string): boolean {
  if (/\[url[=\]]|<a\s+href/i.test(text)) return true;
  return (text.match(/https?:\/\/|www\./gi) || []).length > MAX_LINKS;
}

export { MAX_LINKS };
