import { gcm } from '@noble/ciphers/aes.js';
import { base64 } from '@scure/base';
import type { CipherStore } from './types';

export type SqliteTransaction = {
  getFirstAsync<T>(sql: string, ...values: string[]): Promise<T | null>;
  runAsync(sql: string, ...values: string[]): Promise<unknown>;
};
export type SqliteDatabase = SqliteTransaction & {
  withExclusiveTransactionAsync(action: (transaction: SqliteTransaction) => Promise<void>): Promise<void>;
};
export function createSqliteCipherStore(
  database: SqliteDatabase,
  key: Uint8Array,
  randomNonce: () => Uint8Array,
): CipherStore {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const encrypt = (id: string, value: string) => {
    const iv = randomNonce();
    const data = gcm(key, iv, encoder.encode(id)).encrypt(encoder.encode(value));
    return JSON.stringify({ iv: base64.encode(iv), data: base64.encode(data) });
  };
  const decrypt = (id: string, ciphertext: string) => {
    const payload = JSON.parse(ciphertext) as { iv: string; data: string };
    return decoder.decode(
      gcm(key, base64.decode(payload.iv), encoder.encode(id)).decrypt(base64.decode(payload.data)),
    );
  };
  const read = async (transaction: SqliteTransaction, id: string) => {
    const row = await transaction.getFirstAsync<{ ciphertext: string }>(
      'SELECT ciphertext FROM vault WHERE id = ?',
      id,
    );
    return row ? decrypt(id, row.ciphertext) : null;
  };
  const write = (transaction: SqliteTransaction, id: string, ciphertext: string) =>
    transaction.runAsync(
      'INSERT INTO vault (id, ciphertext) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET ciphertext = excluded.ciphertext',
      id,
      ciphertext,
    );
  return {
    get: (id) => read(database, id),
    set: async (id, value) => {
      await write(database, id, encrypt(id, value));
    },
    async setMany(entries, removedKeys = [], expectedLibrary) {
      const prepared = entries.map(([id, value]) => ({ id, ciphertext: encrypt(id, value) }));
      await database.withExclusiveTransactionAsync(async (transaction) => {
        if (expectedLibrary !== undefined && (await read(transaction, 'library')) !== expectedLibrary)
          throw new Error('VAULT_WRITE_CONFLICT');
        for (const id of removedKeys) await transaction.runAsync('DELETE FROM vault WHERE id = ?', id);
        for (const item of prepared) await write(transaction, item.id, item.ciphertext);
      });
    },
    async setIfAbsent(id, proposed) {
      let selected = proposed;
      const encrypted = encrypt(id, proposed);
      await database.withExclusiveTransactionAsync(async (transaction) => {
        const current = await read(transaction, id);
        if (current !== null) selected = current;
        else await write(transaction, id, encrypted);
      });
      return selected;
    },
    remove: async (id) => {
      await database.runAsync('DELETE FROM vault WHERE id = ?', id);
    },
    clear: async () => {
      await database.runAsync('DELETE FROM vault');
    },
  };
}
