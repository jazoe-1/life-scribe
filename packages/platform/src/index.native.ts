import * as SQLite from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { base64 } from '@scure/base';
import { annotateSharePng } from '@life/media';
import { vaultFromStore, type Vault } from './types';
import { createSqliteCipherStore } from './sqlite-store';
export type { Vault } from './types';

export async function createVault(): Promise<Vault> {
  const database = await SQLite.openDatabaseAsync('life-scribe.db');
  await database.execAsync(
    'PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS vault (id TEXT PRIMARY KEY NOT NULL, ciphertext TEXT NOT NULL)',
  );
  let encodedKey: string | null = null;
  // Serialize first-key creation across a foreground and a background runtime.
  await database.withExclusiveTransactionAsync(async (transaction) => {
    encodedKey = await SecureStore.getItemAsync('life-scribe-vault-key');
    if (encodedKey) return;
    const count = await transaction.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM vault');
    if (count && count.count > 0) throw new Error('VAULT_KEY_MISSING');
    encodedKey = base64.encode(Crypto.getRandomBytes(32));
    await SecureStore.setItemAsync('life-scribe-vault-key', encodedKey, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  });
  if (!encodedKey) throw new Error('VAULT_KEY_MISSING');
  const store = createSqliteCipherStore(database, base64.decode(encodedKey), () => Crypto.getRandomBytes(12));
  return vaultFromStore(store);
}

export function newId(): string {
  return Crypto.randomUUID();
}
export async function checksumText(value: string): Promise<string> {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value);
}
export async function uriToBase64(uri: string): Promise<string> {
  return (await readMedia(uri)).base64;
}

export async function readMedia(uri: string): Promise<{ base64: string; mimeType?: string }> {
  const file = new File(uri);
  if (file.size > 10000000) throw new Error('MEDIA_TOO_LARGE');
  return { base64: await file.base64(), mimeType: file.type || undefined };
}

export async function cleanupTemporaryMedia(uri: string): Promise<void> {
  const file = new File(uri);
  const cacheRoot = `${Paths.cache.uri.replace(/\/$/, '')}/`;
  // Never remove the user's album/document original; only this app's temporary cache copy.
  if (file.uri.startsWith(cacheRoot) && file.exists) file.delete();
}
export async function recoverTemporaryMedia(
  uri: string,
): Promise<{ base64: string; mimeType?: string } | null> {
  const file = new File(uri);
  const cacheRoot = `${Paths.cache.uri.replace(/\/$/, '')}/`;
  if (!file.uri.startsWith(cacheRoot) || !file.exists || !file.size) return null;
  return readMedia(file.uri);
}
export async function downloadFile(name: string, content: string | Uint8Array, type: string): Promise<void> {
  const { shareAsync } = await import('expo-sharing');
  const file = new File(Paths.cache, name);
  file.create({ overwrite: true });
  file.write(content);
  try {
    await shareAsync(file.uri, {
      mimeType: type,
      UTI: name.endsWith('.epub') ? 'org.idpf.epub-container' : undefined,
    });
  } finally {
    file.delete();
  }
}

export async function printBook(html: string): Promise<void> {
  const { printToFileAsync } = await import('expo-print');
  const { shareAsync } = await import('expo-sharing');
  const result = await printToFileAsync({
    html,
    width: 420,
    height: 595,
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
  });
  try {
    await shareAsync(result.uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' });
  } finally {
    await cleanupTemporaryMedia(result.uri).catch(() => {});
  }
}

export async function saveSharePng(encoded: string, fiction: boolean, illustrated = false): Promise<void> {
  await downloadFile(
    'life-scribe-share.png',
    annotateSharePng(base64.decode(encoded), fiction, illustrated),
    'image/png',
  );
}

export async function pickBackupFile(): Promise<string | null> {
  const { getDocumentAsync } = await import('expo-document-picker');
  const picked = await getDocumentAsync({ type: 'application/json', copyToCacheDirectory: true });
  if (picked.canceled) return null;
  const selected = picked.assets[0];
  if (!selected) return null;
  const file = new File(selected.uri);
  try {
    if (file.size > 100000000) throw new Error('BACKUP_TOO_LARGE');
    return await file.text();
  } finally {
    file.delete();
  }
}
export function isDesktop(): boolean {
  return false;
}
export async function onDesktopAction(
  _callback: (action: 'book' | 'capture' | 'export' | 'settings') => void,
): Promise<() => void> {
  return () => {};
}
