import type { Tenant } from './repository';
import type { Evidence } from '@life/core';
import { AiError } from '@life/ai';
import { deleteBooksForSource } from './book-state';

export function ownValue<T>(record: Record<string, T>, id: string): T | undefined {
  return Object.hasOwn(record, id) ? record[id] : undefined;
}
export function putOwn<T>(record: Record<string, T>, id: string, value: T): void {
  Object.defineProperty(record, id, { value, enumerable: true, configurable: true, writable: true });
}
export function registerSourceParents(
  tenant: Tenant,
  sources: Pick<Evidence, 'id' | 'copiedFromSync'>[],
): void {
  for (const source of sources) {
    const saved = tenant.sourceParents && ownValue(tenant.sourceParents, source.id);
    const parent = source.copiedFromSync?.sourceId ?? saved;
    if (saved && parent !== saved) throw new AiError('SOURCE_CONFLICT');
    const seen = new Set([source.id]);
    if (tenant.deleted.includes(source.id)) throw new AiError('DELETED_EVIDENCE');
    for (
      let current = parent;
      current;
      current = tenant.sourceParents && ownValue(tenant.sourceParents, current)
    ) {
      if (seen.has(current)) throw new AiError('INVALID_SOURCE_LINEAGE');
      if (tenant.deleted.includes(current)) throw new AiError('DELETED_EVIDENCE');
      seen.add(current);
    }
    if (parent) {
      tenant.sourceParents ??= {};
      putOwn(tenant.sourceParents, source.id, parent);
    }
  }
}
export function sourceDeletionIds(tenant: Tenant, id: string): string[] {
  const children = new Map<string, Set<string>>();
  const add = (child: string, parent?: string) => {
    if (!parent) return;
    if (!children.has(parent)) children.set(parent, new Set());
    children.get(parent)!.add(child);
  };
  for (const [child, parent] of Object.entries(tenant.sourceParents ?? {})) add(child, parent);
  for (const value of Object.values(tenant.sourceSync?.entries ?? {}))
    add(value.source.id, value.source.copiedFromSync?.sourceId);
  for (const job of Object.values(tenant.jobs))
    for (const source of job.task?.evidence ?? []) add(source.id, source.copiedFromSync?.sourceId);
  const ids = new Set([id]);
  const pending = [id];
  for (let index = 0; index < pending.length; index++)
    for (const child of children.get(pending[index]!) ?? [])
      if (!ids.has(child)) {
        ids.add(child);
        pending.push(child);
      }
  return pending;
}
export function sourceState(tenant: Tenant): NonNullable<Tenant['sourceSync']> {
  const state = (tenant.sourceSync ??= { version: 0, entries: {}, deleted: {} });
  // Import historical tombstones deterministically. Never offer deleted raw sources
  // to a new device even if they were deleted before this sync protocol existed.
  for (const id of tenant.deleted) {
    delete state.entries[id];
    if (!ownValue(state.deleted, id))
      putOwn(state.deleted, id, {
        version: ++state.version,
      });
  }
  return state;
}
export function deleteSyncedSource(tenant: Tenant, id: string): void {
  deleteBooksForSource(tenant, id);
  const state = sourceState(tenant);
  if (!tenant.deleted.includes(id)) tenant.deleted.push(id);
  delete state.entries[id];
  if (!ownValue(state.deleted, id))
    putOwn(state.deleted, id, { version: ++state.version, deletedAt: new Date().toISOString() });
}
