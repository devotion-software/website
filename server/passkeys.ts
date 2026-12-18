/**
 * Passkey sign-in for the admin. A quicker way in alongside the emailed code,
 * which always still works: passkeys are added only once signed in.
 */
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON
} from '@simplewebauthn/server';
import { desc, eq } from 'drizzle-orm';
import { db } from './db.ts';
import { adminPasskeys } from './schema.ts';

/** Where the browser is: the passkey is tied to this host (`devotion.software`, or `localhost` in dev). */
export interface Site {
  rpID: string;
  origin: string;
}

const RP_NAME = 'Devotion Software admin';
// One admin, so one fixed user handle: a passkey saved again on the same device replaces the old one there.
const USER_ID = new TextEncoder().encode('devotion-admin');
const USER_NAME = process.env.ADMIN_EMAIL || 'admin';
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_ID_LENGTH = 512;

/* Challenges live in memory for a few minutes and are used once. Fine for a single instance. */
type Purpose = 'register' | 'sign-in';
const challenges = new Map<string, { purpose: Purpose; expires: number }>();

function remember(challenge: string, purpose: Purpose) {
  const now = Date.now();
  if (challenges.size > 1000) for (const [k, v] of challenges) if (v.expires < now) challenges.delete(k);
  challenges.set(challenge, { purpose, expires: now + CHALLENGE_TTL_MS });
}

/** Checks a challenge was issued here for this purpose and hasn't been used, then uses it up. */
function consume(purpose: Purpose) {
  return (challenge: string) => {
    const entry = challenges.get(challenge);
    challenges.delete(challenge);
    return !!entry && entry.purpose === purpose && entry.expires > Date.now();
  };
}

const toBase64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const fromBase64url = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));
const transportsOf = (s: string | null) => (s ? (s.split(',') as AuthenticatorTransport[]) : undefined);

export async function hasPasskeys(): Promise<boolean> {
  const [row] = await db.select({ id: adminPasskeys.id }).from(adminPasskeys).limit(1);
  return !!row;
}

export async function listPasskeys() {
  return db
    .select({ id: adminPasskeys.id, name: adminPasskeys.name, createdAt: adminPasskeys.createdAt, lastUsedAt: adminPasskeys.lastUsedAt })
    .from(adminPasskeys)
    .orderBy(desc(adminPasskeys.createdAt), desc(adminPasskeys.id));
}

export async function deletePasskey(id: number): Promise<void> {
  await db.delete(adminPasskeys).where(eq(adminPasskeys.id, id));
}

/* ---------- Adding a passkey (signed in) ---------- */

export async function registrationOptions(site: Site) {
  const existing = await db.select({ id: adminPasskeys.credentialId, transports: adminPasskeys.transports }).from(adminPasskeys);
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: site.rpID,
    userID: USER_ID,
    userName: USER_NAME,
    userDisplayName: 'Devotion Software admin',
    attestationType: 'none',
    // Don't save a second passkey on an authenticator that already has one.
    excludeCredentials: existing.map((c) => ({ id: c.id, transports: transportsOf(c.transports) })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
  });
  remember(options.challenge, 'register');
  return options;
}

/** Verifies a new passkey and saves it. Returns false if it doesn't check out. */
export async function register(site: Site, response: RegistrationResponseJSON, name: string): Promise<boolean> {
  let result;
  try {
    result = await verifyRegistrationResponse({
      response,
      expectedChallenge: consume('register'),
      expectedOrigin: site.origin,
      expectedRPID: site.rpID,
      requireUserVerification: true
    });
  } catch (err) {
    console.warn('Passkey registration refused:', err instanceof Error ? err.message : err);
    return false;
  }
  if (!result.verified) return false;

  const { credential } = result.registrationInfo;
  if (credential.id.length > MAX_ID_LENGTH) return false;
  await db.insert(adminPasskeys).values({
    credentialId: credential.id,
    publicKey: toBase64url(credential.publicKey),
    counter: credential.counter,
    transports: credential.transports?.join(',') || null,
    name: name.slice(0, 100) || 'Passkey'
  });
  return true;
}

/* ---------- Signing in with a passkey ---------- */

export async function authenticationOptions(site: Site) {
  // No allowCredentials: the browser offers whichever passkey it has for this site.
  const options = await generateAuthenticationOptions({ rpID: site.rpID, userVerification: 'required' });
  remember(options.challenge, 'sign-in');
  return options;
}

/** Checks a passkey sign-in. Returns true if it's one of ours and verifies. */
export async function authenticate(site: Site, response: AuthenticationResponseJSON): Promise<boolean> {
  if (typeof response?.id !== 'string' || response.id.length > MAX_ID_LENGTH) return false;
  const [row] = await db.select().from(adminPasskeys).where(eq(adminPasskeys.credentialId, response.id)).limit(1);
  if (!row) {
    // Still use up the challenge, so it can't be tried again with another passkey.
    consume('sign-in')(challengeOf(response));
    return false;
  }

  let result;
  try {
    result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: consume('sign-in'),
      expectedOrigin: site.origin,
      expectedRPID: site.rpID,
      credential: {
        id: row.credentialId,
        publicKey: fromBase64url(row.publicKey),
        counter: row.counter,
        transports: transportsOf(row.transports)
      },
      requireUserVerification: true
    });
  } catch (err) {
    console.warn('Passkey sign-in refused:', err instanceof Error ? err.message : err);
    return false;
  }
  if (!result.verified) return false;

  await db
    .update(adminPasskeys)
    .set({ counter: result.authenticationInfo.newCounter, lastUsedAt: new Date() })
    .where(eq(adminPasskeys.id, row.id));
  return true;
}

function challengeOf(response: AuthenticationResponseJSON): string {
  try {
    const client = JSON.parse(Buffer.from(response.response.clientDataJSON, 'base64url').toString('utf8'));
    return typeof client.challenge === 'string' ? client.challenge : '';
  } catch {
    return '';
  }
}
