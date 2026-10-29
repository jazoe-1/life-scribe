import {
  capture,
  deleteEvidence,
  evidenceDeletionAssets,
  evidenceSchema,
  automationConditions,
  automationWindow,
  type Evidence,
  type Library,
  type SourcePeer,
  type SourceDownload,
  type SyncedSource,
  type SourceConflict,
} from '@life/core';
import { sourceChangesSchema, sourceDetailSchema, sourcePartSchema, MEDIA_PART_SIZE } from '@life/ai';
import { checksumText, newId } from '@life/platform';
import {
  SourceTransferError as TransferError,
  sourceErrorCode as codeOf,
  type SourceHost,
} from './source-host';
import type { AutomationExecution } from './index';

const canonical = (source: Evidence) => JSON.stringify(evidenceSchema.parse(source));
const fingerprint = (source: Evidence, assetChecksum?: string) =>
  checksumText(
    JSON.stringify({ source: evidenceSchema.parse(source), assetChecksum: assetChecksum ?? null }),
  );
const selected = (library: Library, source: Evidence) =>
  source.type === 'text'
    ? library.settings.sourceSyncPolicy.types.text
    : source.type === 'photo'
      ? library.settings.sourceSyncPolicy.types.photos
      : library.settings.sourceSyncPolicy.types.audio;
function appliesDeletion(library: Library, id: string, serviceUrl: string, scopeId: string): boolean {
  const local = library.evidence.find((item) => item.id === id);
  return (
    !local ||
    selected(library, local) ||
    library.sourceReplicas.some(
      (item) => item.serviceUrl === serviceUrl && item.scopeId === scopeId && item.sourceId === id,
    ) ||
    library.sourceOutbox.some(
      (item) => item.serviceUrl === serviceUrl && item.evidenceId === id && !!item.receipt,
    ) ||
    library.sourceDownloads.some(
      (item) =>
        !item.archived &&
        item.serviceUrl === serviceUrl &&
        item.scopeId === scopeId &&
        item.remote.source.id === id,
    ) ||
    library.sourceConflicts.some(
      (item) =>
        !item.archived &&
        item.serviceUrl === serviceUrl &&
        item.scopeId === scopeId &&
        (item.remote.source.id === id || item.localSource?.id === id),
    )
  );
}
function locallyDeleted(library: Library, source: Evidence): boolean {
  const deleted = new Set(library.tombstones.map((item) => item.id));
  if (deleted.has(source.id)) return true;
  const parents = new Map(
    [
      ...library.evidence,
      ...library.sourceDownloads.map((item) => item.remote.source),
      ...library.sourceConflicts.map((item) => item.remote.source),
    ]
      .filter((item) => item.copiedFromSync)
      .map((item) => [item.id, item.copiedFromSync!.sourceId]),
  );
  const seen = new Set([source.id]);
  for (let parent = source.copiedFromSync?.sourceId; parent; parent = parents.get(parent)) {
    if (deleted.has(parent)) return true;
    if (seen.has(parent)) throw new TransferError('INVALID_SOURCE_LINEAGE');
    seen.add(parent);
  }
  return false;
}

export class SourceImports {
  private active?: Promise<void>;
  constructor(private readonly host: SourceHost) {}
  private authority(library: Library, grantId: string) {
    const settings = library.settings;
    const grant = settings.sourceSyncGrant;
    if (
      !grant ||
      grant.id !== grantId ||
      grant.serviceUrl !== settings.apiUrl ||
      settings.mode !== 'platform' ||
      grant.policy.direction !== 'both' ||
      JSON.stringify(grant.policy) !== JSON.stringify(settings.sourceSyncPolicy)
    )
      throw new TransferError('SYNC_WAIT_AUTHORIZATION');
    if (settings.sourceSyncPaused) throw new TransferError('SYNC_WAIT_PAUSED');
    if (!grant.disclosure?.scopeId) throw new TransferError('SYNC_DOWNLOAD_UNSUPPORTED');
    return grant;
  }
  private async checkpoint(grantId: string, execution: AutomationExecution) {
    if (execution.stopped || Date.now() >= execution.deadline) throw new TransferError('SYNC_DEFERRED');
    await this.host.refreshFromVault();
    const grant = this.authority(this.host.snapshot(), grantId);
    const waiting = automationConditions(grant.policy, await execution.environment());
    if (waiting) throw new TransferError(`SYNC_WAIT_${waiting.toUpperCase()}`);
    return grant;
  }
  private peer(library: Library, serviceUrl: string, scopeId: string) {
    return library.sourcePeers.find((item) => item.serviceUrl === serviceUrl && item.scopeId === scopeId);
  }
  private updatePeer(library: Library, peer: SourcePeer): Library {
    return {
      ...library,
      sourcePeers: [
        ...library.sourcePeers.filter(
          (item) => item.serviceUrl !== peer.serviceUrl || item.scopeId !== peer.scopeId,
        ),
        peer,
      ],
    };
  }
  private advance(
    library: Library,
    serviceUrl: string,
    scopeId: string,
    grantId: string,
    version: number,
    snapshot: number,
  ): Library {
    this.authority(library, grantId);
    const peer = this.peer(library, serviceUrl, scopeId);
    if (!peer || peer.grantId !== grantId || peer.snapshotVersion !== snapshot)
      throw new TransferError('SYNC_LOCAL_CHANGED');
    return this.updatePeer(library, {
      ...peer,
      after: Math.max(peer.after, version),
      errorCode: undefined,
      checkedAt: new Date().toISOString(),
    });
  }
  private async detail(
    remote: SyncedSource,
    serviceUrl: string,
    scopeId: string,
    snapshot: number,
    grantId: string,
    execution: AutomationExecution,
  ) {
    await this.checkpoint(grantId, execution);
    const result = sourceDetailSchema.parse(
      await this.host.request(
        `/v1/evidence/${encodeURIComponent(remote.source.id)}?version=${snapshot}`,
        {},
        serviceUrl,
      ),
    );
    if (result.scopeId !== scopeId) throw new TransferError('SYNC_SCOPE_CHANGED');
    if (result.version !== snapshot || result.value.receipt.fingerprint !== remote.receipt.fingerprint)
      throw new TransferError('SYNC_CURSOR_CHANGED');
    return result.value;
  }
  private async download(
    remote: SyncedSource,
    serviceUrl: string,
    scopeId: string,
    snapshot: number,
    grantId: string,
    execution: AutomationExecution,
  ): Promise<{ encoded?: string; draft?: SourceDownload }> {
    if (remote.source.type === 'text') return {};
    const asset = remote.asset;
    if (!asset || asset.id !== remote.source.assetId || asset.checksum !== remote.assetChecksum)
      throw new TransferError('SYNC_DOWNLOAD_UNSUPPORTED');
    const existing = await this.host.vault.readAsset(asset.id);
    if (
      existing &&
      existing.length === asset.encodedLength &&
      (await checksumText(existing)) === asset.checksum
    )
      return { encoded: existing };
    let draft = this.host
      .snapshot()
      .sourceDownloads.find(
        (item) =>
          item.serviceUrl === serviceUrl &&
          !item.archived &&
          item.scopeId === scopeId &&
          item.remote.receipt.fingerprint === remote.receipt.fingerprint,
      );
    if (!draft) {
      draft = {
        id: newId(),
        serviceUrl,
        scopeId,
        remote,
        archived: false,
        createdAt: new Date().toISOString(),
        chunks: [],
      };
      const candidate = draft;
      await this.host.update((library) => {
        this.authority(library, grantId);
        if (locallyDeleted(library, remote.source)) throw new TransferError('DELETED_EVIDENCE');
        if (
          library.sourceDownloads.some(
            (item) =>
              !item.archived &&
              item.serviceUrl === serviceUrl &&
              item.scopeId === scopeId &&
              item.remote.receipt.fingerprint === remote.receipt.fingerprint,
          )
        )
          throw new TransferError('SYNC_LOCAL_CHANGED');
        return { ...library, sourceDownloads: [...library.sourceDownloads, candidate] };
      });
    }
    const count = Math.ceil(asset.encodedLength / MEDIA_PART_SIZE);
    const pieces: string[] = [];
    for (let index = 0; index < count; index++) {
      await this.checkpoint(grantId, execution);
      const current = this.host.snapshot().sourceDownloads.find((item) => item.id === draft!.id);
      if (!current) throw new TransferError('SYNC_LOCAL_CHANGED');
      const chunk = current.chunks.find((item) => item.index === index);
      const cached = chunk ? await this.host.vault.readAsset(chunk.assetId) : null;
      const expected = Math.min(MEDIA_PART_SIZE, asset.encodedLength - index * MEDIA_PART_SIZE);
      if (
        chunk &&
        cached &&
        cached.length === expected &&
        chunk.encodedLength === expected &&
        (await checksumText(cached)) === chunk.checksum
      ) {
        pieces.push(cached);
        continue;
      }
      const part = sourcePartSchema.parse(
        await this.host.request(
          `/v1/evidence/${encodeURIComponent(remote.source.id)}/media/parts/${index}?version=${snapshot}`,
          {},
          serviceUrl,
        ),
      );
      if (part.scopeId !== scopeId) throw new TransferError('SYNC_SCOPE_CHANGED');
      if (
        part.version !== snapshot ||
        part.id !== asset.id ||
        part.index !== index ||
        part.count !== count ||
        part.encodedLength !== asset.encodedLength ||
        part.checksum !== asset.checksum ||
        part.base64.length !== expected ||
        (await checksumText(part.base64)) !== part.partChecksum
      )
        throw new TransferError('SYNC_RECEIPT_MISMATCH');
      const key = newId();
      await this.host.update(
        (library) => {
          this.authority(library, grantId);
          if (locallyDeleted(library, remote.source)) throw new TransferError('DELETED_EVIDENCE');
          const live = library.sourceDownloads.find((item) => item.id === draft!.id);
          if (!live || live.chunks.find((item) => item.index === index)?.assetId !== chunk?.assetId)
            throw new TransferError('SYNC_LOCAL_CHANGED');
          return {
            ...library,
            sourceDownloads: library.sourceDownloads.map((item) =>
              item.id === live.id
                ? {
                    ...item,
                    archived: false,
                    chunks: [
                      ...item.chunks.filter((item) => item.index !== index),
                      { index, assetId: key, checksum: part.partChecksum, encodedLength: expected },
                    ].sort((a, b) => a.index - b.index),
                  }
                : item,
            ),
          };
        },
        [{ id: key, base64: part.base64 }],
        chunk ? [chunk.assetId] : [],
      );
      pieces.push(part.base64);
    }
    const encoded = pieces.join('');
    if (encoded.length !== asset.encodedLength || (await checksumText(encoded)) !== asset.checksum)
      throw new TransferError('MEDIA_CHECKSUM_MISMATCH');
    return { encoded, draft: this.host.snapshot().sourceDownloads.find((item) => item.id === draft!.id) };
  }
  private async merge(
    remote: SyncedSource,
    serviceUrl: string,
    scopeId: string,
    version: number,
    snapshot: number,
    grantId: string,
    execution: AutomationExecution,
  ): Promise<void> {
    if ((await fingerprint(remote.source, remote.assetChecksum)) !== remote.receipt.fingerprint)
      throw new TransferError('SYNC_RECEIPT_MISMATCH');
    const known = this.host
      .snapshot()
      .sourceConflicts.find(
        (item) =>
          !item.archived &&
          item.serviceUrl === serviceUrl &&
          item.scopeId === scopeId &&
          item.remote.receipt.fingerprint === remote.receipt.fingerprint,
      );
    if (known) {
      await this.host.update((library) =>
        this.advance(library, serviceUrl, scopeId, grantId, version, snapshot),
      );
      return;
    }
    if (locallyDeleted(this.host.snapshot(), remote.source)) {
      await this.host.update(
        (library) => {
          const next = deleteEvidence(library, remote.source.id, new Date().toISOString());
          const tombstones = next.tombstones.map((item) =>
            item.id === remote.source.id
              ? { ...item, serviceUrls: [...new Set([...(item.serviceUrls ?? []), serviceUrl])] }
              : item,
          );
          return this.advance({ ...next, tombstones }, serviceUrl, scopeId, grantId, version, snapshot);
        },
        [],
        (library) => evidenceDeletionAssets(library, remote.source.id),
      );
      void this.host.syncDeletes();
      await this.host.request(
        `/v1/evidence/${encodeURIComponent(remote.source.id)}`,
        { method: 'DELETE' },
        serviceUrl,
      );
      return;
    }
    const downloaded = await this.download(remote, serviceUrl, scopeId, snapshot, grantId, execution);
    await this.detail(remote, serviceUrl, scopeId, snapshot, grantId, execution);
    await this.checkpoint(grantId, execution);
    const before = this.host.snapshot();
    const local = before.evidence.find((item) => item.id === remote.source.id);
    const occupant = remote.source.assetId ? await this.host.vault.readAsset(remote.source.assetId) : null;
    const localAsset = local?.assetId ? await this.host.vault.readAsset(local.assetId) : null;
    const localDigest = local
      ? await fingerprint(
          local,
          local.type === 'text' ? undefined : localAsset ? await checksumText(localAsset) : undefined,
        )
      : undefined;
    const contentConflict =
      !!local &&
      (canonical(local) !== canonical(remote.source) ||
        (!!localAsset && localDigest !== remote.receipt.fingerprint));
    const assetConflict = !!occupant && (await checksumText(occupant)) !== remote.assetChecksum;
    const remoteKey =
      contentConflict || assetConflict ? (downloaded.encoded ? newId() : undefined) : remote.source.assetId;
    const now = new Date().toISOString();
    const sourceHash = await checksumText(canonical(remote.source));
    const assets =
      downloaded.encoded && remoteKey && (contentConflict || assetConflict || !occupant)
        ? [{ id: remoteKey, base64: downloaded.encoded }]
        : [];
    await this.host.update(
      (library) => {
        if (library !== before) throw new TransferError('SYNC_LOCAL_CHANGED');
        this.authority(library, grantId);
        if (locallyDeleted(library, remote.source)) throw new TransferError('DELETED_EVIDENCE');
        let next = library;
        if (contentConflict || assetConflict) {
          const conflict: SourceConflict = {
            id: newId(),
            serviceUrl,
            scopeId,
            remote,
            remoteAssetId: remoteKey,
            localSource: local ?? library.evidence.find((item) => item.assetId === remote.source.assetId),
            localFingerprint: localDigest,
            reason: contentConflict ? 'source' : 'asset',
            archived: false,
            resolution: 'pending',
            createdAt: now,
          };
          next = {
            ...next,
            sourceConflicts: [...next.sourceConflicts, conflict],
            sourceOutbox: next.sourceOutbox.map((item) =>
              item.evidenceId === remote.source.id &&
              item.serviceUrl === serviceUrl &&
              item.status !== 'uploaded'
                ? { ...item, status: 'failed', errorCode: 'SOURCE_CONFLICT' }
                : item,
            ),
          };
        } else {
          if (!local) next = capture(next, remote.source, now);
          next = {
            ...next,
            sourceOutbox: next.sourceOutbox.map((item) =>
              item.serviceUrl === serviceUrl &&
              item.evidenceId === remote.source.id &&
              item.fingerprint === remote.receipt.fingerprint
                ? {
                    ...item,
                    status: 'uploaded' as const,
                    progress: 1,
                    receipt: remote.receipt,
                    errorCode: undefined,
                    nextAttemptAt: undefined,
                  }
                : item,
            ),
            sourceReplicas: [
              ...next.sourceReplicas.filter(
                (item) =>
                  item.serviceUrl !== serviceUrl ||
                  item.scopeId !== scopeId ||
                  item.sourceId !== remote.source.id,
              ),
              {
                serviceUrl,
                scopeId,
                sourceId: remote.source.id,
                sourceHash,
                fingerprint: remote.receipt.fingerprint,
                receipt: remote.receipt,
                receivedAt: now,
              },
            ],
          };
        }
        if (downloaded.draft)
          next = {
            ...next,
            sourceDownloads: next.sourceDownloads.filter((item) => item.id !== downloaded.draft!.id),
          };
        return this.advance(next, serviceUrl, scopeId, grantId, version, snapshot);
      },
      assets,
      downloaded.draft?.chunks.map((item) => item.assetId) ?? [],
    );
  }
  async resolve(id: string, choice: 'local' | 'both'): Promise<string | undefined> {
    await this.host.refreshFromVault();
    const before = this.host.snapshot();
    const conflict = before.sourceConflicts.find((item) => item.id === id);
    if (!conflict) throw new TransferError('SYNC_CONFLICT_MISSING');
    if (locallyDeleted(before, conflict.remote.source)) throw new TransferError('DELETED_EVIDENCE');
    if (conflict.resolution === 'both') return conflict.importedSourceId;
    const now = new Date().toISOString();
    let copy: Evidence | undefined;
    const assets: { id: string; base64: string }[] = [];
    if (choice === 'both') {
      const remote = conflict.remote;
      if ((await fingerprint(remote.source, remote.assetChecksum)) !== remote.receipt.fingerprint)
        throw new TransferError('SYNC_RECEIPT_MISMATCH');
      const assetId = remote.source.type === 'text' ? undefined : newId();
      if (assetId) {
        const bytes = conflict.remoteAssetId && (await this.host.vault.readAsset(conflict.remoteAssetId));
        if (
          !bytes ||
          !remote.asset ||
          bytes.length !== remote.asset.encodedLength ||
          (await checksumText(bytes)) !== remote.assetChecksum
        )
          throw new TransferError('BACKUP_MEDIA_MISSING');
        assets.push({ id: assetId, base64: bytes });
      }
      copy = evidenceSchema.parse({
        ...remote.source,
        id: newId(),
        assetId,
        importedAt: now,
        dateSource: 'import',
        revision: 1,
        copiedFromSync: { sourceId: remote.source.id, fingerprint: remote.receipt.fingerprint },
      });
    }
    await this.host.update((library) => {
      if (library !== before) throw new TransferError('SYNC_LOCAL_CHANGED');
      if (locallyDeleted(library, conflict.remote.source)) throw new TransferError('DELETED_EVIDENCE');
      const next = copy ? capture(library, copy, now) : library;
      return {
        ...next,
        sourceSyncStatus: undefined,
        sourceOutbox: next.sourceOutbox.map((item) =>
          item.evidenceId === conflict.remote.source.id &&
          item.serviceUrl === conflict.serviceUrl &&
          item.errorCode === 'SOURCE_CONFLICT'
            ? { ...item, status: 'cancelled' as const, errorCode: undefined }
            : item,
        ),
        sourceConflicts: next.sourceConflicts.map((item) =>
          item.id === id
            ? { ...item, resolution: choice, importedSourceId: copy?.id, resolvedAt: now }
            : item,
        ),
      };
    }, assets);
    return copy?.id;
  }
  async discardArchive(id: string): Promise<void> {
    await this.host.update(
      (library) => {
        if (!library.sourceDownloads.some((item) => item.id === id && item.archived))
          throw new TransferError('SYNC_LOCAL_CHANGED');
        return { ...library, sourceDownloads: library.sourceDownloads.filter((item) => item.id !== id) };
      },
      [],
      (library) =>
        library.sourceDownloads.find((item) => item.id === id)?.chunks.map((item) => item.assetId) ?? [],
    );
  }
  run(execution: AutomationExecution, manual = false, now = new Date()): Promise<void> {
    if (this.active) return this.active;
    const operation = this.runOnce(execution, manual, now).finally(() => {
      if (this.active === operation) this.active = undefined;
    });
    this.active = operation;
    return operation;
  }
  private async runOnce(execution: AutomationExecution, manual: boolean, now: Date) {
    const initial = this.host.snapshot().settings.sourceSyncGrant;
    if (!initial || initial.policy.direction !== 'both') return;
    const grantId = initial.id;
    const scopeId = initial.disclosure?.scopeId;
    if (!scopeId) throw new TransferError('SYNC_DOWNLOAD_UNSUPPORTED');
    const serviceUrl = initial.serviceUrl;
    try {
      const grant = await this.checkpoint(grantId, execution);
      const disclosure = await this.host.request<unknown>('/v1/storage/disclosure', {}, serviceUrl);
      const { storageDisclosureSchema } = await import('@life/core');
      const declared = storageDisclosureSchema.parse(disclosure);
      if (declared.scopeId !== scopeId) throw new TransferError('SYNC_SCOPE_CHANGED');
      if (declared.revision !== grant.storageRevision) throw new TransferError('STORAGE_DISCLOSURE_CHANGED');
      const windowKey =
        grant.policy.schedule === 'daily'
          ? automationWindow(
              { schedule: 'nightly', timezone: grant.policy.timezone, time: grant.policy.time, weekday: 0 },
              now,
            ).key
          : undefined;
      let peer = this.peer(this.host.snapshot(), serviceUrl, scopeId);
      if (
        !manual &&
        windowKey &&
        peer?.grantId === grantId &&
        peer.windowKey === windowKey &&
        peer.completedAt
      )
        return;
      if (!peer || peer.grantId !== grantId || (windowKey && peer.windowKey !== windowKey)) {
        peer = { serviceUrl, scopeId, grantId, after: 0, windowKey, checkedAt: new Date().toISOString() };
        const fresh = peer;
        await this.host.update((library) => {
          this.authority(library, grantId);
          return this.updatePeer(library, fresh);
        });
      }
      const types = [
        grant.policy.types.text ? 'text' : '',
        grant.policy.types.photos ? 'photo' : '',
        grant.policy.types.audio ? 'voice' : '',
      ].filter(Boolean);
      if (!types.length) return;
      let processed = 0;
      while (processed < 20) {
        await this.checkpoint(grantId, execution);
        peer = this.peer(this.host.snapshot(), serviceUrl, scopeId)!;
        const query = new URLSearchParams({ after: String(peer.after), types: types.join(',') });
        if (peer.snapshotVersion !== undefined) query.set('version', String(peer.snapshotVersion));
        const page = sourceChangesSchema.parse(
          await this.host.request(`/v1/evidence?${query}`, {}, serviceUrl),
        );
        if (page.scopeId !== scopeId) throw new TransferError('SYNC_SCOPE_CHANGED');
        if (page.version < peer.after) throw new TransferError('SYNC_CURSOR_CHANGED');
        const snapshot = page.version;
        await this.host.update((library) => {
          this.authority(library, grantId);
          const current = this.peer(library, serviceUrl, scopeId)!;
          if (current.after !== peer!.after) throw new TransferError('SYNC_LOCAL_CHANGED');
          return this.updatePeer(library, {
            ...current,
            snapshotVersion: snapshot,
            completedAt: undefined,
            checkedAt: new Date().toISOString(),
          });
        });
        let previous = peer.after;
        for (const change of page.changes) {
          if (
            change.version <= previous ||
            change.version > snapshot ||
            (change.kind === 'source' && change.value.receipt.version !== change.version)
          )
            throw new TransferError('SYNC_RECEIPT_MISMATCH');
          previous = change.version;
          if (processed++ >= 20) return;
          await this.checkpoint(grantId, execution);
          if (change.kind === 'source')
            await this.merge(change.value, serviceUrl, scopeId, change.version, snapshot, grantId, execution);
          else {
            await this.host.update(
              (library) => {
                this.authority(library, grantId);
                const next = appliesDeletion(library, change.id, serviceUrl, scopeId)
                  ? deleteEvidence(library, change.id, change.deletedAt ?? new Date().toISOString())
                  : library;
                const marked = {
                  ...next,
                  sourceRemoteDeletes: [
                    ...next.sourceRemoteDeletes.filter(
                      (item) =>
                        item.serviceUrl !== serviceUrl || item.scopeId !== scopeId || item.id !== change.id,
                    ),
                    { serviceUrl, scopeId, id: change.id, deletedAt: change.deletedAt },
                  ],
                };
                return this.advance(marked, serviceUrl, scopeId, grantId, change.version, snapshot);
              },
              [],
              (library) => {
                return appliesDeletion(library, change.id, serviceUrl, scopeId)
                  ? evidenceDeletionAssets(library, change.id)
                  : [];
              },
            );
            void this.host.syncDeletes();
          }
        }
        if (page.nextAfter === undefined) {
          await this.host.update((library) => {
            this.authority(library, grantId);
            const current = this.peer(library, serviceUrl, scopeId)!;
            return this.updatePeer(library, {
              ...current,
              after: snapshot,
              snapshotVersion: undefined,
              completedAt: new Date().toISOString(),
              errorCode: undefined,
            });
          });
          return;
        }
        if (!page.changes.length || page.nextAfter !== page.changes.at(-1)!.version)
          throw new TransferError('SYNC_RECEIPT_MISMATCH');
      }
    } catch (error) {
      const code = codeOf(error);
      if (code === 'VAULT_WRITE_CONFLICT' || code === 'SYNC_LOCAL_CHANGED') return;
      await this.host
        .update((library) => {
          const peer = this.peer(library, serviceUrl, scopeId);
          if (!peer) return library;
          return this.updatePeer(library, {
            ...peer,
            ...(code === 'SYNC_CURSOR_CHANGED'
              ? { after: 0, snapshotVersion: undefined, completedAt: undefined }
              : {}),
            errorCode: code,
            checkedAt: new Date().toISOString(),
          });
        })
        .catch(() => {});
      if (code !== 'SYNC_DEFERRED') throw error;
    }
  }
}
