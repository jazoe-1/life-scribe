import { base64 } from '@scure/base';
import { annotateSharePng } from '@life/media';
import { vaultFromStore, type CipherStore, type Vault } from './types';
import {
  createDesktopVault,
  exportDesktopFile,
  isDesktop,
  pickDesktopBackup,
  printDesktopBook,
} from './desktop';
export { isDesktop, onDesktopAction } from './desktop';
export type { Vault } from './types';

function transactionResult<T>(request: IDBRequest<T>, transaction: IDBTransaction): Promise<T> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = () => reject(transaction.error ?? new Error('LOCAL_STORAGE_FAILED'));
    transaction.onabort = () => reject(transaction.error ?? new Error('LOCAL_STORAGE_FAILED'));
  });
}

export async function createVault(name = 'life-scribe-private-v1'): Promise<Vault> {
  if (isDesktop()) return createDesktopVault(name);
  if (!globalThis.crypto?.subtle) throw new Error('SECURE_CONTEXT_REQUIRED');
  if (typeof navigator !== 'undefined' && navigator.locks) {
    const documentState = globalThis as typeof globalThis & { __lifeVaultLocks?: Map<string, Promise<void>> };
    documentState.__lifeVaultLocks ??= new Map();
    if (!documentState.__lifeVaultLocks.has(name)) {
      const acquired = new Promise<void>((resolve, reject) => {
        void navigator.locks
          .request(`writer:${name}`, { ifAvailable: true }, async (lock) => {
            if (!lock) {
              reject(new Error('VAULT_OPEN_ELSEWHERE'));
              return;
            }
            resolve();
            await new Promise<void>(() => {}); // The browser releases the lease when this document closes.
          })
          .catch(reject);
      });
      documentState.__lifeVaultLocks.set(name, acquired);
    }
    await documentState.__lifeVaultLocks.get(name);
  }
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('vault');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const read = async (key: string): Promise<unknown> => {
    const tx = db.transaction('vault', 'readonly');
    return transactionResult(tx.objectStore('vault').get(key), tx);
  };
  const write = async (key: string, value: unknown) => {
    const tx = db.transaction('vault', 'readwrite');
    await transactionResult(tx.objectStore('vault').put(value, key), tx);
  };
  let key = (await read('__key')) as CryptoKey | undefined;
  if (!key) {
    const proposed = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    // One readwrite transaction handles concurrent tabs creating a key for the first time.
    const tx = db.transaction('vault', 'readwrite');
    const store = tx.objectStore('vault');
    const request = store.get('__key');
    request.onsuccess = () => {
      if (!request.result) store.put(proposed, '__key');
    };
    await transactionResult(request, tx);
    key = (await read('__key')) as CryptoKey;
  }
  const vaultKey = key;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  type Envelope = { iv: string; data: string };
  async function encrypt(id: string, value: string): Promise<Envelope> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(id) },
      vaultKey,
      encoder.encode(value),
    );
    return { iv: base64.encode(iv), data: base64.encode(new Uint8Array(bytes)) };
  }
  async function decrypt(id: string, envelope: Envelope): Promise<string> {
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: base64.decode(envelope.iv) as Uint8Array<ArrayBuffer>,
        additionalData: encoder.encode(id),
      },
      vaultKey,
      base64.decode(envelope.data) as Uint8Array<ArrayBuffer>,
    );
    return decoder.decode(plain);
  }
  const store: CipherStore = {
    async get(id) {
      const envelope = (await read(id)) as { iv: string; data: string } | undefined;
      if (!envelope) return null;
      return decrypt(id, envelope);
    },
    async set(id, value) {
      await write(id, await encrypt(id, value));
    },
    async setMany(entries, removedKeys = [], expectedLibrary) {
      const prepared = await Promise.all(
        entries.map(async ([id, value]) => {
          return { id, envelope: await encrypt(id, value) };
        }),
      );
      let expectedEnvelope: string | undefined;
      if (expectedLibrary !== undefined) {
        const envelope = (await read('library')) as Envelope | undefined;
        const actual = envelope ? await decrypt('library', envelope) : null;
        if (actual !== expectedLibrary) throw new Error('VAULT_WRITE_CONFLICT');
        expectedEnvelope = JSON.stringify(envelope ?? null);
      }
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('vault', 'readwrite');
        let failure: unknown;
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(failure ?? tx.error ?? new Error('LOCAL_STORAGE_FAILED'));
        tx.onabort = () => reject(failure ?? tx.error ?? new Error('LOCAL_STORAGE_FAILED'));
        try {
          const objectStore = tx.objectStore('vault');
          const apply = () => {
            try {
              for (const key of removedKeys) objectStore.delete(key);
              for (const item of prepared) objectStore.put(item.envelope, item.id);
            } catch (error) {
              failure = error;
              tx.abort();
            }
          };
          if (expectedEnvelope !== undefined) {
            const check = objectStore.get('library');
            check.onsuccess = () => {
              if (JSON.stringify(check.result ?? null) !== expectedEnvelope) {
                failure = new Error('VAULT_WRITE_CONFLICT');
                tx.abort();
                return;
              }
              apply();
            };
          } else apply();
        } catch (error) {
          tx.abort();
          reject(error);
        }
      });
    },
    async setIfAbsent(id, proposed) {
      const prepared = await encrypt(id, proposed);
      const chosen = await new Promise<Envelope>((resolve, reject) => {
        const tx = db.transaction('vault', 'readwrite');
        const objectStore = tx.objectStore('vault');
        let selected: Envelope;
        let failure: unknown;
        tx.oncomplete = () => resolve(selected);
        tx.onerror = tx.onabort = () => reject(failure ?? tx.error ?? new Error('LOCAL_STORAGE_FAILED'));
        const request = objectStore.get(id);
        request.onsuccess = () => {
          selected = request.result ?? prepared;
          if (!request.result)
            try {
              objectStore.put(prepared, id);
            } catch (error) {
              failure = error;
              tx.abort();
            }
        };
      });
      return decrypt(id, chosen);
    },
    async remove(id) {
      const tx = db.transaction('vault', 'readwrite');
      await transactionResult(tx.objectStore('vault').delete(id), tx);
    },
    async clear() {
      const tx = db.transaction('vault', 'readwrite');
      const objectStore = tx.objectStore('vault');
      objectStore.clear();
      await transactionResult(objectStore.put(vaultKey, '__key'), tx);
    },
  };
  return vaultFromStore(store);
}

export function newId(): string {
  return crypto.randomUUID();
}
export async function checksumText(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function uriToBase64(uri: string): Promise<string> {
  return (await readMedia(uri)).base64;
}

export async function readMedia(uri: string): Promise<{ base64: string; mimeType?: string }> {
  const response = await fetch(uri);
  if (!response.ok) throw new Error('MEDIA_READ_FAILED');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > 10000000) throw new Error('MEDIA_TOO_LARGE');
  return {
    base64: base64.encode(bytes),
    mimeType: response.headers.get('Content-Type')?.split(';')[0]?.trim(),
  };
}

export async function cleanupTemporaryMedia(uri: string): Promise<void> {
  if (uri.startsWith('blob:')) URL.revokeObjectURL(uri);
}
export async function recoverTemporaryMedia(
  uri: string,
): Promise<{ base64: string; mimeType?: string } | null> {
  // Persisted blob URLs belong to the previous document and cannot be reopened.
  if (!/^data:(image\/(jpeg|png|webp)|audio\/(webm|mp4|wav));base64,/.test(uri)) return null;
  return readMedia(uri);
}

export async function downloadFile(name: string, content: string | Uint8Array, type: string): Promise<void> {
  if (isDesktop()) return exportDesktopFile(name, content);
  const blob = new Blob([typeof content === 'string' ? content : new Uint8Array(content)], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function saveSharePng(encoded: string, fiction: boolean, illustrated = false): Promise<void> {
  await downloadFile(
    'life-scribe-share.png',
    annotateSharePng(base64.decode(encoded), fiction, illustrated),
    'image/png',
  );
}

export async function printBook(html: string): Promise<void> {
  if (isDesktop()) return printDesktopBook(html);
  const frame = document.createElement('iframe');
  frame.title = '私书打印稿';
  frame.dataset.testid = 'book-print-frame';
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  Object.assign(frame.style, {
    position: 'fixed',
    left: '-10000px',
    top: '0',
    width: '800px',
    height: '1000px',
    border: '0',
  });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      frame.remove();
      reject(new Error('PRINT_UNAVAILABLE'));
    }, 30000);
    frame.onload = () => {
      void (async () => {
        const target = frame.contentWindow;
        const document = frame.contentDocument;
        if (!target || !document) throw new Error('PRINT_UNAVAILABLE');
        await document.fonts.ready;
        await Promise.all(Array.from(document.images, (image) => image.decode()));
        clearTimeout(timeout);
        const cleanup = () => {
          clearTimeout(expiry);
          frame.remove();
        };
        const expiry = setTimeout(cleanup, 300000);
        target.addEventListener('afterprint', cleanup, { once: true });
        target.focus();
        target.print();
        resolve();
      })().catch((error: unknown) => {
        clearTimeout(timeout);
        frame.remove();
        reject(error);
      });
    };
    frame.srcdoc = html;
    document.body.append(frame);
  });
}

export async function pickBackupFile(): Promise<string | null> {
  if (isDesktop()) return pickDesktopBackup();
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      if (file.size > 100000000) {
        reject(new Error('BACKUP_TOO_LARGE'));
        return;
      }
      void file.text().then(resolve, reject);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}
