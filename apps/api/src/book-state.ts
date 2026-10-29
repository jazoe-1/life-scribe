import type { BookHeader, BookManifest } from '@life/core';
import { SOURCE_TRANSFER_PART_SIZE } from '@life/core';
import type { Repository, Tenant } from './repository';
import type { BookObjects } from './book-objects';

export type StoredBookNode = {
  header: BookHeader;
  parts: Record<string, string>;
  complete: boolean;
  savedAt?: string;
  deleted?: boolean;
};
export type StoredBookDate = Omit<BookManifest, 'heads'> & { heads: string[]; sourceIds?: string[] };
export type BookSyncState = {
  version: number;
  dates: Record<string, StoredBookDate>;
  nodes: Record<string, StoredBookNode>;
};
export function bookState(tenant: Tenant): BookSyncState {
  return (tenant.bookSync ??= { version: 0, dates: {}, nodes: {} });
}
export function bookDate(state: BookSyncState, date: string): StoredBookDate {
  return state.dates[date] ?? { date, generation: 0, version: 0, heads: [], resetSources: [] };
}
export function isBookAncestor(state: BookSyncState, ancestor: string, heads: string[]): boolean {
  const seen = new Set<string>();
  const pending = [...heads];
  while (pending.length) {
    const id = pending.pop()!;
    if (id === ancestor) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = state.nodes[id];
    if (node && !node.deleted) pending.push(...node.header.parents);
  }
  return false;
}
export function deleteBooksForSource(tenant: Tenant, id: string): void {
  if (!tenant.bookSync) return;
  const state = tenant.bookSync;
  const dates = new Set([
    ...Object.values(state.dates)
      .filter((item) => item.sourceIds?.includes(id) && !item.resetSources.includes(id))
      .map((item) => item.date),
    ...Object.values(state.nodes)
      .filter((item) => !item.deleted && item.header.evidence.some((source) => source.id === id))
      .map((item) => item.header.date),
  ]);
  for (const date of dates) {
    const old = bookDate(state, date);
    state.dates[date] = {
      date,
      generation: old.generation + 1,
      version: ++state.version,
      heads: [],
      resetSources: [...new Set([...old.resetSources, id])],
      sourceIds: old.sourceIds,
    };
    for (const node of Object.values(state.nodes)) if (node.header.date === date) node.deleted = true;
  }
}
export async function cleanDeletedBooks(
  repository: Repository,
  objects: BookObjects,
  owner: string,
): Promise<void> {
  const deleted = Object.values((await repository.read(owner)).bookSync?.nodes ?? {}).filter(
    (item) => item.deleted,
  );
  for (const node of deleted) {
    for (let index = 0; index < Math.ceil(node.header.encodedLength / SOURCE_TRANSFER_PART_SIZE); index++)
      await objects.remove(owner, node.header.id, index);
    await repository.mutate(owner, (tenant) => {
      if (tenant.bookSync?.nodes[node.header.id]?.deleted) delete tenant.bookSync.nodes[node.header.id];
    });
  }
}
