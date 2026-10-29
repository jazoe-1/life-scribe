import {
  evidenceSchema,
  automationConditions,
  automationWindow,
  sourceSyncPolicySchema,
  sourceReceiptSchema,
  storageDisclosureSchema,
  type Evidence,
  type Library,
  type SourceOutbox,
  type SourceSyncPolicy,
  type SourceSyncReason,
  type StorageDisclosure,
} from '@life/core';
import { MEDIA_PART_SIZE, uploadStatusSchema, type UploadStatus } from '@life/ai';
import { checksumText, newId } from '@life/platform';
import type { AutomationExecution } from './index';
import { SourceImports } from './source-pull';
import {
  SourceTransferError as TransferError,
  sourceErrorCode as codeOf,
  type SourceHost,
} from './source-host';

function parseUpload(value: unknown, id: string, parts: number): UploadStatus {
  const parsed = uploadStatusSchema.parse(value);
  if (
    parsed.id !== id ||
    new Set(parsed.completedParts).size !== parsed.completedParts.length ||
    parsed.completedParts.some((item) => item >= parts)
  )
    throw new TransferError('SYNC_RECEIPT_MISMATCH');
  return parsed;
}
const selected = (policy: SourceSyncPolicy, source: Evidence) =>
  source.type === 'text'
    ? policy.types.text
    : source.type === 'photo'
      ? policy.types.photos
      : policy.types.audio;
const sourceJson = (source: Evidence) => JSON.stringify(evidenceSchema.parse(source));
function authorization(library: Library, ignorePause = false): SourceSyncReason | undefined {
  const { settings } = library;
  const grant = settings.sourceSyncGrant;
  if (!grant) return 'disabled';
  if (settings.sourceSyncPaused && !ignorePause) return 'paused';
  if (
    grant.serviceUrl !== settings.apiUrl ||
    settings.mode !== 'platform' ||
    JSON.stringify(grant.policy) !== JSON.stringify(settings.sourceSyncPolicy)
  )
    return 'authorization';
}

export class SourceTransfers {
  private active?: Promise<void>;
  readonly incoming: SourceImports;
  constructor(private readonly host: SourceHost) {
    this.incoming = new SourceImports(host);
  }
  async disclosure(serviceUrl = this.host.snapshot().settings.apiUrl): Promise<StorageDisclosure> {
    return storageDisclosureSchema.parse(await this.host.request('/v1/storage/disclosure', {}, serviceUrl));
  }
  async configure(
    policyInput: SourceSyncPolicy,
    viewed: { serviceUrl: string; revision: string; scopeId?: string },
  ): Promise<void> {
    const policy = sourceSyncPolicySchema.parse(policyInput);
    const disclosure = await this.disclosure(viewed.serviceUrl);
    if (disclosure.revision !== viewed.revision) throw new TransferError('STORAGE_DISCLOSURE_CHANGED');
    if (viewed.scopeId && viewed.scopeId !== disclosure.scopeId)
      throw new TransferError('SYNC_SCOPE_CHANGED');
    if (policy.direction === 'both' && (!disclosure.scopeId || viewed.scopeId !== disclosure.scopeId))
      throw new TransferError('SYNC_DOWNLOAD_UNSUPPORTED');
    if (!Object.values(policy.types).some(Boolean)) throw new TransferError('SYNC_TYPES_REQUIRED');
    await this.host.update((library) => {
      if (viewed.serviceUrl !== library.settings.apiUrl || library.settings.mode !== 'platform')
        throw new TransferError('SERVICE_CHANGED');
      return {
        ...library,
        sourceSyncStatus: undefined,
        sourceOutbox: library.sourceOutbox.map((item) =>
          ['queued', 'uploading'].includes(item.status) ? { ...item, status: 'cancelled' as const } : item,
        ),
        settings: {
          ...library.settings,
          sourceSyncPolicy: policy,
          sourceSyncPaused: false,
          sourceSyncGrant: {
            id: newId(),
            serviceUrl: viewed.serviceUrl,
            storageRevision: viewed.revision,
            disclosure,
            policy,
            authorizedAt: new Date().toISOString(),
          },
        },
      };
    });
  }
  async pause(paused: boolean): Promise<void> {
    await this.host.update((library) => ({
      ...library,
      settings: { ...library.settings, sourceSyncPaused: paused },
    }));
  }
  async disable(): Promise<void> {
    await this.host.update((library) => ({
      ...library,
      sourceSyncStatus: undefined,
      sourceOutbox: library.sourceOutbox.map((item) =>
        ['queued', 'uploading'].includes(item.status) ? { ...item, status: 'cancelled' as const } : item,
      ),
      settings: { ...library.settings, sourceSyncGrant: undefined, sourceSyncPaused: true },
    }));
  }
  private async status(reason: SourceSyncReason, errorCode?: string): Promise<void> {
    await this.host.update((library) => ({
      ...library,
      sourceSyncStatus: {
        checkedAt: new Date().toISOString(),
        reason: authorization(library) ?? reason,
        errorCode,
      },
    }));
  }
  private async checkpoint(entry: SourceOutbox, execution: AutomationExecution): Promise<Evidence> {
    if (execution.stopped || Date.now() >= execution.deadline) throw new TransferError('SYNC_DEFERRED');
    await this.host.refreshFromVault();
    const library = this.host.snapshot();
    const reason = authorization(library);
    const grant = library.settings.sourceSyncGrant;
    const live = library.sourceOutbox.find((item) => item.id === entry.id);
    if (reason || !grant || grant.id !== entry.grantId)
      throw new TransferError(`SYNC_WAIT_${(reason ?? 'authorization').toUpperCase()}`);
    if (
      !live ||
      live.status === 'cancelled' ||
      library.tombstones.some((item) => item.id === entry.evidenceId)
    )
      throw new TransferError('DELETED_EVIDENCE');
    const waiting = automationConditions(grant.policy, await execution.environment());
    if (waiting) throw new TransferError(`SYNC_WAIT_${waiting.toUpperCase()}`);
    const source = library.evidence.find((item) => item.id === entry.evidenceId);
    if (!source || !selected(grant.policy, source)) throw new TransferError('DELETED_EVIDENCE');
    if ((await checksumText(sourceJson(source))) !== entry.sourceHash)
      throw new TransferError('SOURCE_CONFLICT');
    return source;
  }
  private async queue(execution: AutomationExecution): Promise<void> {
    const library = this.host.snapshot();
    const grant = library.settings.sourceSyncGrant!;
    const policy = grant.policy;
    for (const source of library.evidence) {
      if (execution.stopped || Date.now() >= execution.deadline) return;
      if (!selected(policy, source)) continue;
      if (
        library.sourceRemoteDeletes.some(
          (item) =>
            item.serviceUrl === grant.serviceUrl &&
            item.scopeId === grant.disclosure?.scopeId &&
            item.id === source.id,
        )
      )
        continue;
      const raw = sourceJson(source);
      const sourceHash = await checksumText(raw);
      if (
        library.sourceReplicas.some(
          (item) =>
            item.serviceUrl === grant.serviceUrl &&
            item.scopeId === grant.disclosure?.scopeId &&
            item.sourceId === source.id &&
            item.sourceHash === sourceHash,
        )
      )
        continue;
      if (
        library.sourceConflicts.some(
          (item) =>
            !item.archived &&
            item.serviceUrl === grant.serviceUrl &&
            item.scopeId === grant.disclosure?.scopeId &&
            item.remote.source.id === source.id &&
            item.localSource &&
            sourceJson(item.localSource) === raw,
        )
      )
        continue;
      if (
        library.sourceOutbox.some(
          (item) =>
            item.evidenceId === source.id &&
            item.serviceUrl === grant.serviceUrl &&
            item.sourceHash === sourceHash &&
            (item.status === 'uploaded' || (item.grantId === grant.id && item.status !== 'cancelled')),
        )
      )
        continue;
      const encoded =
        source.type !== 'text' && source.assetId
          ? await this.host.vault.readAsset(source.assetId)
          : undefined;
      if (source.type !== 'text' && !encoded) throw new TransferError('MEDIA_UPLOAD_INCOMPLETE');
      const assetChecksum = encoded ? await checksumText(encoded) : undefined;
      const fingerprint = await checksumText(
        JSON.stringify({ source: evidenceSchema.parse(source), assetChecksum: assetChecksum ?? null }),
      );
      const entry: SourceOutbox = {
        id: newId(),
        evidenceId: source.id,
        sourceHash,
        fingerprint,
        assetChecksum,
        grantId: grant.id,
        serviceUrl: grant.serviceUrl,
        status: 'queued',
        progress: 0,
        attempts: 0,
        createdAt: new Date().toISOString(),
      };
      await this.host.update((current) => {
        if (authorization(current, true) || current.settings.sourceSyncGrant?.id !== grant.id)
          throw new TransferError('SYNC_WAIT_AUTHORIZATION');
        if (!current.evidence.some((item) => item.id === source.id && sourceJson(item) === raw))
          throw new TransferError('DELETED_EVIDENCE');
        if (
          current.sourceOutbox.some(
            (item) =>
              item.evidenceId === source.id &&
              item.grantId === grant.id &&
              item.sourceHash === sourceHash &&
              item.status !== 'cancelled',
          )
        )
          return current;
        return { ...current, sourceOutbox: [...current.sourceOutbox, entry] };
      });
    }
  }
  private async transfer(entry: SourceOutbox, execution: AutomationExecution): Promise<void> {
    try {
      const source = await this.checkpoint(entry, execution);
      const grant = this.host.snapshot().settings.sourceSyncGrant!;
      const disclosure = await this.disclosure(entry.serviceUrl);
      if (disclosure.revision !== grant.storageRevision)
        throw new TransferError('STORAGE_DISCLOSURE_CHANGED');
      await this.host.update((library) => ({
        ...library,
        sourceOutbox: library.sourceOutbox.map((item) =>
          item.id === entry.id && item.status !== 'cancelled'
            ? {
                ...item,
                status: 'uploading',
                attempts: item.attempts + 1,
                errorCode: undefined,
                nextAttemptAt: undefined,
              }
            : item,
        ),
      }));
      if (source.type !== 'text') {
        const encoded = source.assetId ? await this.host.vault.readAsset(source.assetId) : null;
        if (!encoded || !source.assetId || !source.mimeType)
          throw new TransferError('MEDIA_UPLOAD_INCOMPLETE');
        if ((await checksumText(encoded)) !== entry.assetChecksum)
          throw new TransferError('MEDIA_CHECKSUM_MISMATCH');
        await this.checkpoint(entry, execution);
        const parts = Math.ceil(encoded.length / MEDIA_PART_SIZE);
        let upload = parseUpload(
          await this.host.request(
            '/v1/source-uploads',
            {
              method: 'POST',
              body: JSON.stringify({
                authorizedStorage: grant.storageRevision,
                upload: {
                  id: source.assetId,
                  evidenceId: source.id,
                  mimeType: source.mimeType,
                  encodedLength: encoded.length,
                  checksum: entry.assetChecksum,
                },
              }),
            },
            entry.serviceUrl,
          ),
          source.assetId,
          parts,
        );
        for (let index = 0; index < parts && !upload.complete; index++) {
          await this.checkpoint(entry, execution);
          if (!upload.completedParts.includes(index))
            upload = parseUpload(
              await this.host.request(
                `/v1/source-uploads/${encodeURIComponent(source.assetId)}/parts/${index}`,
                {
                  method: 'PUT',
                  body: JSON.stringify({
                    base64: encoded.slice(index * MEDIA_PART_SIZE, (index + 1) * MEDIA_PART_SIZE),
                    authorizedStorage: grant.storageRevision,
                  }),
                },
                entry.serviceUrl,
              ),
              source.assetId,
              parts,
            );
          await this.host.update((library) => ({
            ...library,
            sourceOutbox: library.sourceOutbox.map((item) =>
              item.id === entry.id && item.status !== 'cancelled'
                ? { ...item, progress: upload.completedParts.length / parts }
                : item,
            ),
          }));
        }
        await this.checkpoint(entry, execution);
        if (!upload.complete)
          await this.host.request(
            `/v1/source-uploads/${encodeURIComponent(source.assetId)}/complete`,
            { method: 'POST', body: JSON.stringify({ authorizedStorage: grant.storageRevision }) },
            entry.serviceUrl,
          );
      }
      await this.checkpoint(entry, execution);
      const receipt = sourceReceiptSchema.parse(
        await this.host.request(
          `/v1/evidence/${encodeURIComponent(source.id)}`,
          {
            method: 'PUT',
            body: JSON.stringify({
              source,
              assetChecksum: entry.assetChecksum,
              authorizedStorage: grant.storageRevision,
            }),
          },
          entry.serviceUrl,
        ),
      );
      if (receipt.id !== source.id || receipt.fingerprint !== entry.fingerprint)
        throw new TransferError('SYNC_RECEIPT_MISMATCH');
      await this.host.update((library) => ({
        ...library,
        sourceOutbox: library.sourceOutbox.map((item) =>
          item.id === entry.id && item.status !== 'cancelled'
            ? {
                ...item,
                status: 'uploaded',
                progress: 1,
                receipt,
                errorCode: undefined,
                nextAttemptAt: undefined,
              }
            : item,
        ),
      }));
    } catch (error) {
      const code = codeOf(error);
      if (code === 'VAULT_WRITE_CONFLICT') return;
      const transient =
        ['OFFLINE', 'MEDIA_PART_MISSING', 'INTERNAL_ERROR', 'SYNC_DEFERRED'].includes(code) ||
        code.startsWith('SYNC_WAIT_');
      await this.host
        .update((library) => ({
          ...library,
          sourceOutbox: library.sourceOutbox.map((item) =>
            item.id === entry.id && item.status !== 'cancelled'
              ? {
                  ...item,
                  status: transient ? 'queued' : 'failed',
                  errorCode: code,
                  nextAttemptAt:
                    transient && !code.startsWith('SYNC_WAIT_') && code !== 'SYNC_DEFERRED'
                      ? new Date(
                          Date.now() + Math.min(300000, 1000 * 2 ** Math.min(item.attempts, 20)),
                        ).toISOString()
                      : undefined,
                }
              : item,
          ),
        }))
        .catch((failure: unknown) => {
          if (codeOf(failure) !== 'VAULT_WRITE_CONFLICT') throw failure;
        });
    }
  }
  run(execution: AutomationExecution, manual = false, now = new Date()): Promise<void> {
    if (this.active) return manual ? this.active.then(() => this.run(execution, true, now)) : this.active;
    const operation = this.runOnce(execution, manual, now).finally(() => {
      if (this.active === operation) this.active = undefined;
    });
    this.active = operation;
    return operation;
  }
  private async runOnce(execution: AutomationExecution, manual: boolean, now: Date): Promise<void> {
    try {
      await this.host.refreshFromVault();
      const library = this.host.snapshot();
      const reason = authorization(library, true);
      if (reason) {
        if (library.sourceSyncStatus?.reason !== reason) await this.status(reason);
        return;
      }
      const grant = library.settings.sourceSyncGrant!;
      await this.queue(execution);
      if (this.host.snapshot().settings.sourceSyncPaused) {
        await this.status('paused');
        return;
      }
      if (!manual && grant.policy.schedule === 'manual') {
        await this.status('idle');
        return;
      }
      const waiting = automationConditions(grant.policy, await execution.environment());
      if (waiting) {
        await this.status(
          waiting === 'offline' || waiting === 'wifi' || waiting === 'charging' ? waiting : 'deferred',
        );
        return;
      }
      let processed = 0;
      await this.incoming.run(execution, manual, now);
      const dueWindow = (time: Date) =>
        automationWindow(
          { schedule: 'nightly', timezone: grant.policy.timezone, time: grant.policy.time, weekday: 0 },
          time,
        ).cutoff!;
      for (const entry of this.host.snapshot().sourceOutbox) {
        if (execution.stopped || Date.now() >= execution.deadline || processed >= 20) break;
        if (
          entry.grantId !== grant.id ||
          !['queued', 'uploading'].includes(entry.status) ||
          (!manual && entry.nextAttemptAt && Date.parse(entry.nextAttemptAt) > Date.now())
        )
          continue;
        const source = this.host.snapshot().evidence.find((item) => item.id === entry.evidenceId);
        // Keep future scheduled work in the durable, visible outbox; only admission
        // to the network is delayed. A manual request explicitly catches up early.
        if (
          !manual &&
          grant.policy.schedule === 'daily' &&
          source &&
          dueWindow(new Date(source.importedAt)) >= dueWindow(now)
        )
          continue;
        processed++;
        await this.transfer(entry, execution);
        if (this.host.snapshot().sourceOutbox.find((item) => item.id === entry.id)?.status !== 'uploaded')
          break;
      }
      const current = this.host.snapshot().sourceOutbox.filter((item) => item.grantId === grant.id);
      const peer = this.host
        .snapshot()
        .sourcePeers.find(
          (item) => item.serviceUrl === grant.serviceUrl && item.scopeId === grant.disclosure?.scopeId,
        );
      if (
        peer?.errorCode ||
        this.host.snapshot().sourceConflicts.some((item) => !item.archived && item.resolution === 'pending')
      )
        await this.status('error');
      else if (current.some((item) => item.errorCode === 'STORAGE_DISCLOSURE_CHANGED'))
        await this.status('disclosure');
      else if (current.some((item) => item.status === 'failed')) await this.status('error');
      else
        await this.status(
          current.some((item) => ['queued', 'uploading'].includes(item.status)) ? 'working' : 'idle',
        );
    } catch (error) {
      const code = codeOf(error);
      if (code === 'VAULT_WRITE_CONFLICT') return;
      await this.status(
        code === 'OFFLINE' ? 'offline' : code === 'SYNC_DEFERRED' ? 'deferred' : 'error',
        code,
      ).catch(() => {});
    }
  }
  async retry(id: string): Promise<void> {
    await this.host.update((library) => ({
      ...library,
      sourceOutbox: library.sourceOutbox.map((item) =>
        item.id === id && item.status === 'failed'
          ? { ...item, status: 'queued', nextAttemptAt: undefined, errorCode: undefined }
          : item,
      ),
    }));
  }
}
