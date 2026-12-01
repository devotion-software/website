import { bigint, char, datetime, index, int, mysqlTable, text, varchar } from 'drizzle-orm/mysql-core';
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
