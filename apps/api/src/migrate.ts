import { Pool } from 'pg';
import { applyMigrations } from './migrations';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL_REQUIRED_FOR_MIGRATIONS');

const pool = new Pool({ connectionString: url, max: 1 });
const attempts = Number(process.env.DB_MIGRATION_ATTEMPTS ?? 30);
const delayMs = Number(process.env.DB_MIGRATION_RETRY_MS ?? 1000);
if (!Number.isInteger(attempts) || attempts < 1 || !Number.isFinite(delayMs) || delayMs < 0)
  throw new Error('INVALID_DB_MIGRATION_RETRY_SETTINGS');
try {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await applyMigrations(pool);
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error;
      if (attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  if (lastError) throw lastError;
  process.stdout.write('Database migrations applied.\n');
} finally {
  await pool.end();
}
