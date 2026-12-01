// Applies ./drizzle/*.sql with drizzle-orm's runtime migrator, so the
// production image doesn't need drizzle-kit. Runs before the server starts.
import mysql from 'mysql2/promise';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';

const uri = process.env.DATABASE_URL;
if (!uri) throw new Error('DATABASE_URL is not set');

const connection = await mysql.createConnection({ uri, multipleStatements: true });
try {
  await migrate(drizzle(connection), { migrationsFolder: './drizzle' });
  console.log('✓ migrations applied');
} finally {
  await connection.end();
}
