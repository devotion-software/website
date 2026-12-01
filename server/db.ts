import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import * as schema from './schema.ts';

const uri = process.env.DATABASE_URL;
if (!uri) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and run `bun run db:up`.');

const pool = mysql.createPool({ uri, connectionLimit: 5, charset: 'utf8mb4', timezone: 'Z' });

export const db = drizzle(pool, { schema, mode: 'default' });
