import { Pool } from 'pg';
import { applyMigrations } from './migrations';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL_REQUIRED_FOR_MIGRATIONS');

const pool = new Pool({ connectionString: url, max: 1 });
try {
  await applyMigrations(pool);
  process.stdout.write('Database migrations applied.\n');
} finally {
  await pool.end();
}
