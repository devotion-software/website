import { bigint, boolean, char, customType, datetime, index, int, mysqlTable, text, varchar } from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';

const now = sql`CURRENT_TIMESTAMP`;

/** Messages sent through the contact form. */
export const submissions = mysqlTable(
  'submissions',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    name: varchar('name', { length: 200 }).notNull(),
    email: varchar('email', { length: 320 }).notNull(),
    message: text('message').notNull(),
    ip: varchar('ip', { length: 64 }),
    userAgent: varchar('user_agent', { length: 500 }),
    createdAt: datetime('created_at').notNull().default(now)
  },
  (t) => [index('submissions_created_at_idx').on(t.createdAt)]
);

/** One-time sign-in codes emailed to the admin. Only a hash is stored. */
export const adminCodes = mysqlTable('admin_codes', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
  codeHash: char('code_hash', { length: 64 }).notNull(),
  attempts: int('attempts').notNull().default(0),
  expiresAt: datetime('expires_at').notNull(),
  usedAt: datetime('used_at'),
  createdAt: datetime('created_at').notNull().default(now)
});

/** Admin sessions. The cookie holds the token; only its hash is stored. */
export const adminSessions = mysqlTable('admin_sessions', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
  tokenHash: char('token_hash', { length: 64 }).notNull().unique(),
  expiresAt: datetime('expires_at').notNull(),
  createdAt: datetime('created_at').notNull().default(now)
});

/** Passkeys that can sign in to the admin, as well as the emailed code. */
export const adminPasskeys = mysqlTable('admin_passkeys', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
  /** The credential ID, base64url. */
  credentialId: varchar('credential_id', { length: 512 }).notNull().unique(),
  /** The COSE public key, base64url. */
  publicKey: text('public_key').notNull(),
  counter: bigint('counter', { mode: 'number', unsigned: true }).notNull().default(0),
  /** e.g. `internal,hybrid`. */
  transports: varchar('transports', { length: 200 }),
  /** Shown in the list, e.g. "Mac · Safari". */
  name: varchar('name', { length: 100 }).notNull(),
  lastUsedAt: datetime('last_used_at'),
  createdAt: datetime('created_at').notNull().default(now)
});

/* ---------- Monitor (/admin/monitor) ---------- */

/** A JSON value stored as LONGTEXT. MariaDB's JSON type is LONGTEXT anyway, and this way it's parsed the same on MySQL. */
const jsonText = <T>(name: string) =>
  customType<{ data: T; driverData: string }>({
    dataType: () => 'longtext',
    toDriver: (v) => JSON.stringify(v),
    fromDriver: (v) => JSON.parse(v) as T
  })(name);

/** The projects the monitor watches, edited on the admin page. */
export const monitorProjects = mysqlTable('monitor_projects', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
  name: varchar('name', { length: 100 }).notNull(),
  /** Icon name in public/icons, e.g. `wrappy`. */
  icon: varchar('icon', { length: 50 }),
  /** URL checked every minute. Any 2xx is up; a @devotion/monitor endpoint also gives details. */
  healthUrl: varchar('health_url', { length: 500 }),
  /** Sent as `Authorization: Bearer` to unlock @devotion/monitor details. Never sent to the browser. */
  healthToken: varchar('health_token', { length: 200 }),
  /** URL answering JSON with a `version` field: the version that's live, shown on the page. */
  versionUrl: varchar('version_url', { length: 500 }),
  /** `owner/name` on GitHub, scanned daily for dependency updates and vulnerabilities. */
  githubRepo: varchar('github_repo', { length: 200 }),
  /** One Sentry project slug, or several separated by commas (e.g. an app's web, Android and iOS projects). */
  sentryProject: varchar('sentry_project', { length: 300 }),
  coolifyUuid: varchar('coolify_uuid', { length: 64 }),
  enabled: boolean('enabled').notNull().default(true),
  sortOrder: int('sort_order').notNull().default(0),
  createdAt: datetime('created_at').notNull().default(now)
});

/** One row per health check. Kept for 30 days. */
export const monitorChecks = mysqlTable(
  'monitor_checks',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    projectId: bigint('project_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => monitorProjects.id, { onDelete: 'cascade' }),
    checkedAt: datetime('checked_at').notNull().default(now),
    /** ok, degraded or down. */
    state: varchar('state', { length: 10 }).notNull(),
    httpStatus: int('http_status'),
    ms: int('ms'),
    error: varchar('error', { length: 300 })
  },
  (t) => [index('monitor_checks_project_time_idx').on(t.projectId, t.checkedAt), index('monitor_checks_time_idx').on(t.checkedAt)]
);

/** The latest results for a project, and what has already been alerted. */
export const monitorState = mysqlTable('monitor_state', {
  projectId: bigint('project_id', { mode: 'number', unsigned: true })
    .primaryKey()
    .references(() => monitorProjects.id, { onDelete: 'cascade' }),
  health: jsonText<unknown>('health'),
  failCount: int('fail_count').notNull().default(0),
  downSince: datetime('down_since'),
  alertedDown: boolean('alerted_down').notNull().default(false),
  deps: jsonText<unknown>('deps'),
  depsCheckedAt: datetime('deps_checked_at'),
  /** Critical and high vulnerabilities already alerted, as `id:package`. */
  alertedVulns: jsonText<string[]>('alerted_vulns'),
  sentry: jsonText<unknown>('sentry'),
  sentryCheckedAt: datetime('sentry_checked_at'),
  coolify: jsonText<unknown>('coolify'),
  coolifyCheckedAt: datetime('coolify_checked_at'),
  /** The last answer from the project's version URL. */
  version: jsonText<unknown>('version'),
  versionCheckedAt: datetime('version_checked_at'),
  /** The failed Coolify deployment last alerted, so each one is alerted once. */
  alertedDeployment: varchar('alerted_deployment', { length: 64 })
});
