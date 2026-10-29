import type { Library } from '@life/core';
import type { Vault } from '@life/platform';

export type SourceHost = {
  vault: Vault;
  snapshot(): Library;
  update(
    change: (library: Library) => Library,
    assets?: { id: string; base64: string }[],
    removed?: string[] | ((library: Library) => string[]),
  ): Promise<void>;
  refreshFromVault(): Promise<void>;
  syncDeletes(): Promise<void>;
  request<T>(path: string, options?: RequestInit, serviceUrl?: string): Promise<T>;
};
export class SourceTransferError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export function sourceErrorCode(error: unknown): string {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : error instanceof Error
        ? error.message
        : 'SYNC_FAILED';
  return /^[A-Z][A-Z0-9_]{0,79}$/.test(code) ? code : 'SYNC_FAILED';
}
