import { base64 } from '@scure/base';
import { vaultFromStore, type CipherStore, type Vault } from './types';

export type DesktopAction = 'book' | 'capture' | 'export' | 'settings';
export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}
async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await (await import('@tauri-apps/api/core')).invoke<T>(command, args);
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error));
  }
}
export async function createDesktopVault(namespace: string): Promise<Vault> {
  const store: CipherStore = {
    get: (id) => invoke('vault_get', { namespace, id }),
    set: (id, value) => invoke('vault_commit', { namespace, entries: [[id, value]], removed: [] }),
    setMany: (entries, removed = [], expectedLibrary) =>
      invoke('vault_commit', {
        namespace,
        entries,
        removed,
        checkLibrary: expectedLibrary !== undefined,
        expectedLibrary: expectedLibrary ?? null,
      }),
    setIfAbsent: (id, proposed) => invoke('vault_secret_if_absent', { namespace, id, proposed }),
    remove: (id) => invoke('vault_commit', { namespace, entries: [], removed: [id] }),
    clear: () => invoke('vault_clear', { namespace }),
  };
  return vaultFromStore(store);
}
export async function exportDesktopFile(name: string, content: string | Uint8Array): Promise<void> {
  const encoded = base64.encode(typeof content === 'string' ? new TextEncoder().encode(content) : content);
  if (!(await invoke<boolean>('export_file', { name, encoded }))) throw new Error('EXPORT_CANCELLED');
}
export async function pickDesktopBackup(): Promise<string | null> {
  return invoke('pick_backup_file');
}
export async function printDesktopBook(html: string): Promise<void> {
  return invoke('print_book', { html });
}
export async function onDesktopAction(callback: (action: DesktopAction) => void): Promise<() => void> {
  if (!isDesktop()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<string>('life-scribe:action', ({ payload }) => {
    if (['book', 'capture', 'export', 'settings'].includes(payload)) callback(payload as DesktopAction);
  });
}
