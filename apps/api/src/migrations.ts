import type { Pool } from 'pg';

const migrations = [
  {
    id: '0000_initial',
    sql: `
      CREATE TABLE IF NOT EXISTS tenant_vaults (
        owner TEXT PRIMARY KEY,
        ciphertext TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `,
  },
] as const;

export async function applyMigrations(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS life_scribe_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  for (const migration of migrations) {
    const existing = await pool.query('SELECT 1 FROM life_scribe_migrations WHERE id = $1', [migration.id]);
    if (existing.rowCount) continue;
    await pool.query('BEGIN');
    try {
      await pool.query(migration.sql);
      await pool.query('INSERT INTO life_scribe_migrations (id) VALUES ($1)', [migration.id]);
      await pool.query('COMMIT');
    } catch (error) {
      await pool.query('ROLLBACK');
      throw error;
    }
  }
}
