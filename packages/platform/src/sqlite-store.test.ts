import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createSqliteCipherStore, type SqliteDatabase, type SqliteTransaction } from './sqlite-store';

async function fixture(action: (database: SqliteDatabase, sql: DatabaseSync, path: string) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), 'life-sqlite-cas-'));
  const path = join(directory, 'private.db');
  const sql = new DatabaseSync(path);
  sql.exec('CREATE TABLE vault (id TEXT PRIMARY KEY NOT NULL, ciphertext TEXT NOT NULL)');
  const transaction: SqliteTransaction = {
    async getFirstAsync<T>(query: string, ...values: string[]) {
      return (sql.prepare(query).get(...values) ?? null) as T | null;
    },
    async runAsync(query, ...values) {
      return sql.prepare(query).run(...values);
    },
  };
  let tail = Promise.resolve();
  const database: SqliteDatabase = {
    ...transaction,
    withExclusiveTransactionAsync(action) {
      const operation = tail.then(async () => {
        sql.exec('BEGIN IMMEDIATE');
        try {
          await action(transaction);
          sql.exec('COMMIT');
        } catch (error) {
          sql.exec('ROLLBACK');
          throw error;
        }
      });
      tail = operation.catch(() => {});
      return operation;
    },
  };
  try {
    await action(database, sql, path);
  } finally {
    sql.close();
    rmSync(directory, { recursive: true });
  }
}

it('checks the original library inside a real SQLite transaction before changing any media', async () => {
  await fixture(async (database, sql, path) => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const make = () =>
      createSqliteCipherStore(database, key, () => crypto.getRandomValues(new Uint8Array(12)));
    const first = make();
    const second = make();
    await first.setMany(
      [
        ['library', 'private-before'],
        ['asset:keep', 'private-media'],
      ],
      [],
      null,
    );
    const stale = await second.get('library');
    await first.setMany([['library', 'private-newer-human-edit']], [], stale);
    await expect(
      second.setMany(
        [
          ['library', 'private-stale'],
          ['asset:orphan', 'unused'],
        ],
        ['asset:keep'],
        stale,
      ),
    ).rejects.toThrow('VAULT_WRITE_CONFLICT');
    expect(await first.get('library')).toBe('private-newer-human-edit');
    expect(await first.get('asset:keep')).toBe('private-media');
    expect(await first.get('asset:orphan')).toBeNull();
    sql.exec(
      "CREATE TRIGGER refuse_library BEFORE UPDATE ON vault WHEN new.id='library' BEGIN SELECT RAISE(ABORT,'fixture'); END",
    );
    await expect(
      first.setMany(
        [
          ['asset:orphan', 'unused'],
          ['library', 'next'],
        ],
        ['asset:keep'],
        'private-newer-human-edit',
      ),
    ).rejects.toThrow();
    expect(await first.get('asset:keep')).toBe('private-media');
    expect(await first.get('asset:orphan')).toBeNull();
    expect(readFileSync(path).includes(Buffer.from('private-newer-human-edit'))).toBe(false);
  });
});

it('keeps the winning native service credential and authenticates ciphertext to its record ID', async () => {
  await fixture(async (database, sql) => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const store = createSqliteCipherStore(database, key, () => crypto.getRandomValues(new Uint8Array(12)));
    const results = await Promise.all([
      store.setIfAbsent('secret:service', 'first-proposal'),
      store.setIfAbsent('secret:service', 'second-proposal'),
    ]);
    expect(results).toEqual(['first-proposal', 'first-proposal']);
    sql.exec("INSERT INTO vault SELECT 'asset:swapped',ciphertext FROM vault WHERE id='secret:service'");
    await expect(store.get('asset:swapped')).rejects.toThrow();
    const wrong = createSqliteCipherStore(database, crypto.getRandomValues(new Uint8Array(32)), () =>
      crypto.getRandomValues(new Uint8Array(12)),
    );
    await expect(wrong.get('secret:service')).rejects.toThrow();
  });
});
