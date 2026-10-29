import {
  applyDraft,
  applyPortrait,
  validatePortraitDraft,
  applyShare,
  applyIllustration,
  illustrationCurrent,
  illustrationFingerprint,
  illustrationReviewPasses,
  generatedImageSchema,
  currentVersion,
  pageShareText,
  type Illustration,
  type IllustrationStyle,
  type ShareIllustrationPayload,
  approvedShare,
  newShare,
  shareFingerprint,
  shareSourceCurrent,
  type ShareDocument,
  emptyPortrait,
  planPortraitChunks,
  mergePortraitDrafts,
  annualPortraitMarkdown,
  annualParallelVolumeMarkdown,
  echoWeekKey,
  portraitFingerprint,
  type PortraitChunk,
  type PortraitClaim,
  type PortraitDraftPart,
  type PortraitBatch,
  capture,
  deleteEvidence,
  evidenceDeletionAssets,
  editPage,
  emptyLibrary,
  enrichmentSchema,
  evidenceFingerprint,
  librarySchema,
  localDate,
  markdownBook,
  restoreVersion,
  captureDraftSchema,
  captureFingerprint,
  modelDisclosureSchema,
  billingPageSchema,
  billingFilterSchema,
  billingExportSchema,
  budgetMonthsSchema,
  feeRecordSchema,
  feeReviewRequestSchema,
  automationPolicySchema,
  automationAuthorization,
  automationConditions,
  automationWindow,
  automaticPageEligible,
  bookNodeIdentity,
  type AutomationPolicy,
  type AutomationEnvironment,
  type AutomationReason,
  type BillingPage,
  type BillingFilter,
  type FeeRecord,
  type ModelDisclosure,
  type CaptureDraft,
  type Enrichment,
  type Evidence,
  type Job,
  type Library,
  type Page,
  type Settings,
  type PackagingKind,
  type MemoryItem,
  type AssistantMessage,
  type ConsentRecord,
  type DelegationSetting,
  recommendPackaging,
  type NotificationSchedule,
  notificationScheduleSchema,
  type SealedPage,
  type LetterThread,
  type Letter,
  type LetterReminder,
  type MailboxEntry,
  letterThreadSchema,
  letterSchema,
  letterReminderSchema,
  mailboxEntrySchema,
  letterSyncStateSchema,
  letterReportSchema,
  letterBlockSchema,
  canStartLetter,
  canSendLetter,
  deliverLetter,
  markLetterRead,
  closeLetterThread,
  setMailboxLocation,
  setLetterExportPermission,
  createPublication,
  reviewPublication,
  setPublicationReceiveLetters,
  revokePublication,
  reportPublication,
  blockPublication,
  addResonance,
  createWeeklyIssue,
  publishWeeklyIssue,
  communityPublicationSchema,
  communityReportSchema,
  communityBlockSchema,
  weeklyIssueSchema,
  type CommunityPublication,
  type CommunityReport,
  type LetterReport,
  type LetterBlock,
  type WeeklyIssue,
  sealedPageSchema,
  compilePrompt,
  type PromptCompileResult,
} from '@life/core';
import {
  assetSchema,
  friendlyError,
  MEDIA_PART_SIZE,
  toEstimateRequest,
  type Asset,
  type CallUsage,
  type TaskResult,
  type Task,
  type PortraitTask,
  type ShareTask,
  type IllustrationTask,
  type DraftTask,
  type Estimate,
  type MediaConsent,
  type UploadStatus,
  generateTask,
  type ModelConfig,
} from '@life/ai';
import {
  checksumText,
  newId,
  recoverTemporaryMedia,
  cleanupTemporaryMedia,
  type Vault,
} from '@life/platform';
import { base64 } from '@scure/base';
import { createEpub, prepareBook, renderPrintHtml, type BookExportOptions } from '@life/book';
import { SourceTransfers } from './sources';
export * from './notifications';
import { notificationPlan, type LocalNotification } from './notifications';
import { DeviceConnections, connectionTokenKey } from './identity';
import { BookTransfers } from './book-sync';
import { backupAssetSchema, BOOK_PART_MIME, type BackupAsset } from './backup';
export type { PendingDeviceOperation } from './identity';

export class RequestError extends Error {
  constructor(public code: string) {
    super(friendlyError(code));
  }
}
type ServerJob = {
  id: string;
  status: Job['status'];
  phase?: Job['phase'];
  errorCode?: string;
  result?: TaskResult;
  enrichments?: Enrichment[];
  calls?: CallUsage[];
  disclosure?: ModelDisclosure;
  billing?: FeeRecord;
};

type DraftAuthorization = {
  mediaConsent?: MediaConsent;
  authorizedMaxMicros?: number;
  authorizedDisclosure?: string;
  authorizedServiceUrl?: string;
};
export type AutomationExecution = {
  environment: () => Promise<AutomationEnvironment>;
  deadline: number;
  stopped?: boolean;
};

const LOCAL_OWNER_ID = 'local-owner';

async function directDisclosure(settings: Settings, configured: boolean): Promise<ModelDisclosure> {
  let endpointOrigin = settings.endpoint.trim();
  try {
    endpointOrigin = new URL(endpointOrigin).origin;
  } catch {
    /* Keep the user-entered value visible when it is not a valid URL yet. */
  }
  const policy = {
    name: settings.mode === 'local' ? '本地端点' : '用户自带模型服务',
    region: '由你选择的端点决定。',
    retention: '由端点服务方决定；生平不会经由平台转发。',
    downstream: '由端点服务方决定；使用前请核对其说明。',
  };
  const routes = [
    {
      role: 'text' as const,
      configured,
      endpointOrigin,
      model: settings.model.trim(),
      purpose: '本机直连文字日页整理与事实复核。',
      policy,
    },
    {
      role: 'vision' as const,
      configured: configured && Boolean(settings.visionModel.trim()),
      endpointOrigin,
      model: settings.visionModel.trim(),
      purpose: '本机直连照片中的可见内容描述。',
      policy,
    },
    {
      role: 'asr' as const,
      configured: configured && Boolean(settings.asrModel.trim()),
      endpointOrigin,
      model: settings.asrModel.trim(),
      purpose: '本机直连录音转写。',
      policy,
    },
    {
      role: 'image' as const,
      configured: configured && Boolean(settings.imageModel.trim() && settings.visionModel.trim()),
      endpointOrigin,
      model: settings.imageModel.trim(),
      purpose: '本机直连显影插画生成；生成结果只写回本机加密库。',
      policy,
    },
  ];
  const revision = await checksumText(JSON.stringify({ mode: settings.mode, routes }));
  return modelDisclosureSchema.parse({ revision, routes });
}
function executionLocationForMode(mode: Settings['mode']): Job['executionLocation'] {
  return mode === 'platform' ? 'server' : mode === 'byok' ? 'device' : 'local-runner';
}

function localPngDimensions(encoded: string): { width: number; height: number } {
  const bytes = base64.decode(encoded);
  if (bytes.length < 24 || ![137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value))
    throw new RequestError('INVALID_GENERATED_IMAGE');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(12, false) !== 0x49484452) throw new RequestError('INVALID_GENERATED_IMAGE');
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width < 64 || height < 64 || width > 2048 || height > 2048)
    throw new RequestError('INVALID_GENERATED_IMAGE');
  return { width, height };
}

function cacheFeeRecord(library: Library, serviceUrl: string, record: FeeRecord): Library {
  const ledger = library.billingLedgers.find((item) => !item.archived && item.serviceUrl === serviceUrl);
  const existing = ledger?.records.find((item) => item.jobId === record.jobId);
  if (existing && existing.revision > record.revision) return library;
  const next = {
    ...(ledger ?? { version: 0, serviceUrl, archived: false, months: {}, savedAt: new Date().toISOString() }),
    records: [...(ledger?.records ?? []).filter((item) => item.jobId !== record.jobId), record],
  };
  return { ...library, billingLedgers: [...library.billingLedgers.filter((item) => item !== ledger), next] };
}

export class BookController {
  private state: Library = emptyLibrary();
  private persisted: Library | null = null;
  private listeners = new Set<() => void>();
  private writing: Promise<unknown> = Promise.resolve();
  private running = new Set<string>();
  private sendingBillingReviews = new Set<string>();
  private token = '';
  private legacyService = '';
  private serviceTokens = new Map<string, Promise<string>>();
  private directImageAssets = new Map<string, Asset>();
  private automating = false;
  private notificationKeys = new Set<string>();
  readonly sources: SourceTransfers;
  readonly devices: DeviceConnections;
  readonly books: BookTransfers;
  constructor(readonly vault: Vault) {
    const host = {
      vault,
      snapshot: () => this.snapshot(),
      update: (
        change: (library: Library) => Library,
        assets?: { id: string; base64: string }[],
        removed?: string[] | ((library: Library) => string[]),
      ) => this.update(change, assets, removed),
      refreshFromVault: () => this.refreshFromVault(),
      syncDeletes: () => this.syncDeletes(),
      request: <T>(path: string, options?: RequestInit, serviceUrl?: string) =>
        this.request<T>(path, options, serviceUrl),
    };
    this.books = new BookTransfers(host);
    this.devices = new DeviceConnections({
      vault,
      snapshot: () => this.snapshot(),
      refreshFromVault: () => this.refreshFromVault(),
      update: (change, secrets) => this.update(change, [], [], secrets),
      request: <T>(path: string, options?: RequestInit, serviceUrl?: string) =>
        this.request<T>(path, options, serviceUrl),
    });
    this.sources = new SourceTransfers({
      vault,
      snapshot: () => this.snapshot(),
      update: (change, assets, removed) => this.update(change, assets, removed),
      refreshFromVault: () => this.refreshFromVault(),
      syncDeletes: () => this.syncDeletes(),
      request: <T>(path: string, options?: RequestInit, serviceUrl?: string) =>
        this.request<T>(path, options, serviceUrl),
    });
  }
  snapshot = (): Library => this.state;
  /** Return newly eligible local notifications; platform adapters can deliver them. */
  runNotificationCycle(now = new Date()): LocalNotification[] {
    const fresh = notificationPlan(this.state, now).filter((item) => !this.notificationKeys.has(item.key));
    fresh.forEach((item) => this.notificationKeys.add(item.key));
    if (this.notificationKeys.size > 500)
      this.notificationKeys = new Set([...this.notificationKeys].slice(-250));
    if (fresh.length)
      void this.update((library) => ({
        ...library,
        notificationKeys: [...this.notificationKeys].slice(-500),
      }));
    return fresh;
  }
  subscribe = (callback: () => void): (() => void) => {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  };

  async initialize(options: { recoverCaptures?: boolean } = {}): Promise<void> {
    this.persisted = await this.vault.load();
    this.state = this.persisted ?? emptyLibrary();
    this.notificationKeys = new Set(this.state.notificationKeys);
    this.token = await this.vault.getOrCreateSecret('installation-token', `${newId()}${newId()}`);
    this.legacyService = await this.vault.getOrCreateSecret(
      'installation-token-service',
      this.state.settings.apiUrl.replace(/\/$/, ''),
    );
    if (options.recoverCaptures !== false) await this.recoverCaptureDrafts();
    this.listeners.forEach((listener) => listener());
  }

  async refreshFromVault(): Promise<void> {
    const operation = this.writing.then(async () => {
      this.persisted = await this.vault.load();
      const next = this.persisted ?? emptyLibrary();
      if (JSON.stringify(next) !== JSON.stringify(this.state)) {
        this.state = next;
        this.listeners.forEach((listener) => listener());
      }
    });
    this.writing = operation.catch(() => {});
    return operation;
  }

  async recoverCapturesAtStartup(): Promise<void> {
    await this.recoverCaptureDrafts();
  }

  update(
    change: (library: Library) => Library,
    assets: { id: string; base64: string }[] = [],
    removedAssetIds: string[] | ((previous: Library) => string[]) = [],
    secrets: { name: string; value: string | null }[] = [],
  ): Promise<void> {
    const operation = this.writing.then(async () => {
      const previous = this.state;
      const next = librarySchema.parse(change(previous));
      const removed = typeof removedAssetIds === 'function' ? removedAssetIds(previous) : removedAssetIds;
      try {
        if (assets.length || removed.length || secrets.length)
          await this.vault.commit(next, assets, removed, this.persisted, secrets);
        else await this.vault.save(next, this.persisted);
      } catch (error) {
        if (error instanceof Error && error.message === 'VAULT_WRITE_CONFLICT') {
          this.persisted = await this.vault.load();
          this.state = this.persisted ?? emptyLibrary();
          this.listeners.forEach((listener) => listener());
        }
        throw error;
      }
      this.persisted = next;
      this.state = next;
      this.listeners.forEach((listener) => listener());
    });
    this.writing = operation.catch(() => {});
    return operation;
  }

  async addEvidence(input: {
    type: Evidence['type'];
    text?: string;
    date?: string;
    asset?: { base64: string; mimeType: string; name?: string };
    dateSource?: Evidence['dateSource'];
    durationMs?: number;
  }): Promise<string> {
    if (!input.text?.trim() && !input.asset) throw new Error('EMPTY_CAPTURE');
    const now = new Date().toISOString();
    const evidenceId = newId();
    const assetId = input.asset ? newId() : undefined;
    const evidence: Evidence = {
      id: evidenceId,
      type: input.type,
      text: input.text?.trim() ?? '',
      occurredOn: input.date ?? localDate(),
      capturedAt: now,
      importedAt: now,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      dateSource: input.dateSource ?? (input.date ? 'user' : 'device'),
      assetId,
      mimeType: input.asset?.mimeType,
      originalName: input.asset?.name,
      durationMs: input.durationMs,
      revision: 1,
    };
    await this.update(
      (library) => capture(library, evidence, now),
      input.asset && assetId ? [{ id: assetId, base64: input.asset.base64 }] : [],
    );
    return evidenceId;
  }

  async beginCapture(
    input: Pick<CaptureDraft, 'type' | 'mimeType' | 'originalName'> & { temporaryUri?: string },
  ): Promise<string> {
    const now = new Date();
    const draft = captureDraftSchema.parse({
      ...input,
      id: newId(),
      assetId: newId(),
      occurredOn: localDate(now),
      capturedAt: now.toISOString(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      status: 'recording',
      recovered: false,
      chunks: [],
      revision: 1,
    });
    await this.update((library) => {
      if (library.identityJoin && library.identityJoin.kind !== 'recovery-key')
        throw new Error('IDENTITY_JOIN_PENDING');
      return { ...library, captureDrafts: [...library.captureDrafts, draft] };
    });
    return draft.id;
  }
  async setCaptureUri(id: string, temporaryUri: string): Promise<void> {
    await this.update((library) => {
      if (!library.captureDrafts.some((draft) => draft.id === id)) throw new Error('CAPTURE_REMOVED');
      return {
        ...library,
        captureDrafts: library.captureDrafts.map((draft) =>
          draft.id === id ? { ...draft, temporaryUri, revision: draft.revision + 1 } : draft,
        ),
      };
    });
  }
  async checkpointCapture(id: string, durationMs: number): Promise<void> {
    await this.update((library) => ({
      ...library,
      captureDrafts: library.captureDrafts.map((draft) =>
        draft.id === id && draft.status === 'recording'
          ? { ...draft, durationMs: Math.max(1, Math.round(durationMs)), revision: draft.revision + 1 }
          : draft,
      ),
    }));
  }
  async appendCaptureChunk(id: string, index: number, encoded: string, durationMs?: number): Promise<void> {
    const draft = this.state.captureDrafts.find((item) => item.id === id);
    if (!draft || !Number.isSafeInteger(index) || index < 0 || index > 999)
      throw new Error('CAPTURE_REMOVED');
    const bytes = base64.decode(encoded);
    if (!bytes.length || bytes.length > 10000000 || base64.encode(bytes) !== encoded)
      throw new Error('INVALID_MEDIA');
    const assetId = `${draft.assetId}-${index}`;
    const checksum = await checksumText(encoded);
    await this.update(
      (library) => {
        const current = library.captureDrafts.find((item) => item.id === id);
        if (!current) throw new Error('CAPTURE_REMOVED');
        const previous = current.chunks[index];
        if (previous && (previous.assetId !== assetId || previous.checksum !== checksum))
          throw new Error('CAPTURE_CHUNK_CONFLICT');
        if (index > current.chunks.length) throw new Error('CAPTURE_CHUNK_MISSING');
        if (previous) return library;
        return {
          ...library,
          captureDrafts: library.captureDrafts.map((item) =>
            item.id === id
              ? {
                  ...item,
                  chunks: [...item.chunks, { assetId, checksum, bytes: bytes.length }],
                  ...(durationMs ? { durationMs: Math.max(1, Math.round(durationMs)) } : {}),
                  revision: item.revision + 1,
                }
              : item,
          ),
        };
      },
      [{ id: assetId, base64: encoded }],
    );
  }
  async finishCapture(id: string, durationMs?: number, interrupted = false): Promise<void> {
    await this.update((library) => {
      if (!library.captureDrafts.some((draft) => draft.id === id)) throw new Error('CAPTURE_REMOVED');
      return {
        ...library,
        captureDrafts: library.captureDrafts.map((draft) =>
          draft.id === id
            ? {
                ...draft,
                status: interrupted ? 'interrupted' : 'ready',
                recovered: draft.recovered || interrupted,
                ...(durationMs ? { durationMs: Math.max(1, Math.round(durationMs)) } : {}),
                revision: draft.revision + 1,
              }
            : draft,
        ),
      };
    });
  }
  async readCapture(id: string): Promise<{ base64: string; mimeType: CaptureDraft['mimeType'] }> {
    const draft = this.state.captureDrafts.find((item) => item.id === id);
    if (!draft || !draft.chunks.length) throw new Error('CAPTURE_MEDIA_MISSING');
    const parts: Uint8Array[] = [];
    for (const chunk of draft.chunks) {
      const encoded = await this.vault.readAsset(chunk.assetId);
      if (!encoded || (await checksumText(encoded)) !== chunk.checksum)
        throw new Error('MEDIA_CHECKSUM_MISMATCH');
      const bytes = base64.decode(encoded);
      if (bytes.length !== chunk.bytes) throw new Error('MEDIA_CHECKSUM_MISMATCH');
      parts.push(bytes);
    }
    const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      output.set(part, offset);
      offset += part.length;
    }
    return { base64: base64.encode(output), mimeType: draft.mimeType };
  }
  async promoteCapture(id: string): Promise<string> {
    const draft = this.state.captureDrafts.find((item) => item.id === id);
    if (!draft) {
      if (this.state.evidence.some((item) => item.id === id)) return id;
      throw new Error('CAPTURE_REMOVED');
    }
    if (draft.status === 'recording') throw new Error('CAPTURE_STILL_RECORDING');
    const fingerprint = captureFingerprint(draft);
    const media = await this.readCapture(id);
    const now = new Date().toISOString();
    const evidence: Evidence = {
      id: draft.id,
      type: draft.type,
      text: '',
      assetId: draft.assetId,
      mimeType: media.mimeType,
      originalName: draft.originalName,
      occurredOn: draft.occurredOn,
      capturedAt: draft.capturedAt,
      importedAt: now,
      timezone: draft.timezone,
      dateSource: 'device',
      revision: 1,
      durationMs: draft.type === 'voice' ? draft.durationMs : undefined,
      captureRecovered: draft.recovered,
    };
    await this.update(
      (library) => {
        const current = library.captureDrafts.find((item) => item.id === id);
        if (!current || captureFingerprint(current) !== fingerprint) throw new Error('CAPTURE_REMOVED');
        return capture(
          { ...library, captureDrafts: library.captureDrafts.filter((item) => item.id !== id) },
          evidence,
          now,
        );
      },
      [{ id: draft.assetId, base64: media.base64 }],
      draft.chunks.map((chunk) => chunk.assetId),
    );
    if (draft.temporaryUri) await cleanupTemporaryMedia(draft.temporaryUri).catch(() => {});
    return id;
  }
  async discardCapture(id: string): Promise<void> {
    let draft: CaptureDraft | undefined;
    await this.update(
      (library) => {
        draft = library.captureDrafts.find((item) => item.id === id);
        return {
          ...library,
          captureDrafts: library.captureDrafts.filter((item) => item.id !== id),
          tombstones: library.tombstones.some((item) => item.id === id)
            ? library.tombstones
            : [...library.tombstones, { id, deletedAt: new Date().toISOString(), serviceUrls: [] }],
        };
      },
      [],
      (library) =>
        library.captureDrafts.find((item) => item.id === id)?.chunks.map((chunk) => chunk.assetId) ?? [],
    );
    if (draft?.temporaryUri) await cleanupTemporaryMedia(draft.temporaryUri).catch(() => {});
  }
  private async recoverCaptureDrafts(): Promise<void> {
    if (!this.state.captureDrafts.length) return;
    await this.update((library) => ({
      ...library,
      captureDrafts: library.captureDrafts.map((draft) =>
        draft.status === 'recording'
          ? { ...draft, status: 'interrupted', recovered: true, revision: draft.revision + 1 }
          : draft,
      ),
    }));
    for (const draft of this.state.captureDrafts) {
      if (draft.chunks.length) continue;
      try {
        const media = draft.temporaryUri ? await recoverTemporaryMedia(draft.temporaryUri) : undefined;
        if (media) {
          await this.appendCaptureChunk(draft.id, 0, media.base64, draft.durationMs);
          continue;
        }
      } catch {
        /* A missing or incomplete cached file must not become a fabricated recording. */
      }
      await this.update((library) => ({
        ...library,
        captureDrafts: library.captureDrafts.map((item) =>
          item.id === draft.id ? { ...item, status: 'unavailable', revision: item.revision + 1 } : item,
        ),
      }));
    }
  }

  async saveSettings(patch: Partial<Settings>): Promise<{ serverSynchronized: boolean }> {
    await this.update((library) => {
      const settings = { ...library.settings, ...patch };
      if (
        library.identityJoin &&
        ((patch.apiUrl !== undefined && patch.apiUrl !== library.settings.apiUrl) ||
          (patch.mode !== undefined && patch.mode !== library.settings.mode))
      )
        throw new Error('IDENTITY_JOIN_PENDING');
      if (
        (patch.apiUrl !== undefined && patch.apiUrl !== library.settings.apiUrl) ||
        (patch.monthlyBudgetMicros !== undefined &&
          patch.monthlyBudgetMicros !== library.settings.monthlyBudgetMicros) ||
        (patch.mode !== undefined && patch.mode !== library.settings.mode)
      ) {
        settings.automation = false;
        settings.automationGrant = undefined;
      }
      if (
        (patch.apiUrl !== undefined && patch.apiUrl !== library.settings.apiUrl) ||
        (patch.mode !== undefined && patch.mode !== library.settings.mode)
      ) {
        settings.sourceSyncGrant = undefined;
        settings.sourceSyncPaused = true;
      }
      return { ...library, settings };
    });
    if (patch.aiPaused !== undefined) {
      try {
        await this.request('/v1/settings', {
          method: 'PATCH',
          body: JSON.stringify({ paused: patch.aiPaused }),
        });
      } catch {
        return { serverSynchronized: false };
      }
    }
    return { serverSynchronized: true };
  }

  async saveModelConnection(
    patch: Pick<Settings, 'mode' | 'endpoint' | 'model'> &
      Partial<Pick<Settings, 'visionModel' | 'asrModel' | 'imageModel'>>,
    apiKey?: string,
  ): Promise<void> {
    const secrets = apiKey === undefined ? [] : [{ name: 'model-api-key', value: apiKey.trim() || null }];
    await this.update(
      (library) => ({
        ...library,
        settings: {
          ...library.settings,
          ...patch,
          modelKeyRef:
            apiKey === undefined ? library.settings.modelKeyRef : apiKey.trim() ? 'model-api-key' : undefined,
          automation: false,
          automationGrant: undefined,
          sourceSyncGrant: undefined,
          sourceSyncPaused: true,
        },
      }),
      [],
      [],
      secrets,
    );
  }

  async selectPackaging(
    kind: PackagingKind,
    options: { locked?: boolean; reason?: string } = {},
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.update((library) => {
      const option = library.packaging.options.find((item) => item.kind === kind);
      if (!option) throw new Error('PACKAGING_NOT_FOUND');
      if (library.packaging.locked && library.packaging.selectedId !== option.id) return library;
      return {
        ...library,
        packaging: {
          ...library.packaging,
          selectedId: option.id,
          locked: options.locked ?? library.packaging.locked,
          lastReason: options.reason,
          updatedAt: now,
        },
        preferences: {
          ...library.preferences,
          signals: [
            ...library.preferences.signals.slice(-999),
            { id: newId(), kind: 'switch-packaging' as const, value: option.kind, createdAt: now },
          ],
          updatedAt: now,
        },
      };
    });
  }

  async recommendPackaging(): Promise<PackagingKind> {
    const recommendation = recommendPackaging(this.state.packaging, this.state.preferences.signals);
    await this.selectPackaging(recommendation.kind, { reason: recommendation.reason });
    return recommendation.kind;
  }

  async setPackagingLock(locked: boolean): Promise<void> {
    await this.update((library) => ({
      ...library,
      packaging: { ...library.packaging, locked, updatedAt: new Date().toISOString() },
    }));
  }

  async setPersonalization(enabled: boolean): Promise<void> {
    await this.update((library) => ({
      ...library,
      settings: { ...library.settings, localPersonalization: enabled },
      preferences: { ...library.preferences, enabled, updatedAt: new Date().toISOString() },
      consents: { ...library.consents, localPersonalization: enabled, updatedAt: new Date().toISOString() },
    }));
  }

  async saveConsents(consents: Partial<ConsentRecord>): Promise<void> {
    const now = new Date().toISOString();
    await this.update((library) => ({
      ...library,
      consents: { ...library.consents, ...consents, updatedAt: now },
      settings: {
        ...library.settings,
        localPersonalization: consents.localPersonalization ?? library.settings.localPersonalization,
        delegatedDecisions: consents.delegatedDecisions ?? library.settings.delegatedDecisions,
        onboardingCompleted: true,
      },
    }));
  }

  async setDelegation(patch: Partial<DelegationSetting>): Promise<void> {
    await this.update((library) => ({
      ...library,
      delegation: {
        ...library.delegation,
        ...patch,
        updatedAt: new Date().toISOString(),
      },
    }));
  }

  async setBookStatsVisible(show: boolean): Promise<void> {
    await this.update((library) => ({ ...library, bookStats: { show } }));
  }

  async setNotificationSchedule(patch: Partial<NotificationSchedule>): Promise<void> {
    const next = notificationScheduleSchema.parse({ ...this.state.notificationSchedule, ...patch });
    await this.update((library) => ({
      ...library,
      notificationSchedule: next,
    }));
  }

  async sealPage(text: string, openAt: string): Promise<string> {
    const now = new Date().toISOString();
    const page = sealedPageSchema.parse({
      id: newId(),
      text: text.trim(),
      openAt,
      createdAt: now,
      status: 'sealed',
    });
    await this.update((library) => ({ ...library, sealedPages: [...library.sealedPages, page] }));
    return page.id;
  }

  async unlockSealedPage(id: string, now = new Date().toISOString()): Promise<SealedPage> {
    let result: SealedPage | undefined;
    await this.update((library) => {
      const page = library.sealedPages.find((item) => item.id === id);
      if (!page) throw new Error('SEALED_PAGE_NOT_FOUND');
      if (page.status === 'sealed' && page.openAt > now) throw new Error('SEALED_UNTIL');
      result = { ...page, status: 'opened', openedAt: page.openedAt ?? now };
      return {
        ...library,
        sealedPages: library.sealedPages.map((item) => (item.id === id ? result! : item)),
      };
    });
    return result!;
  }

  async setOpening(
    pageId?: string,
    quote?: string,
    quoteSource: 'user' | 'public-domain' | 'licensed' | 'ai' = 'user',
  ): Promise<void> {
    await this.update((library) => ({
      ...library,
      opening: {
        ...library.opening,
        pageId,
        quote,
        quoteSource,
        refreshedAt: new Date().toISOString(),
      },
    }));
  }

  async saveEcho(pageId: string): Promise<void> {
    await this.update((library) => ({
      ...library,
      opening: {
        ...library.opening,
        savedPageIds: [...new Set([...library.opening.savedPageIds, pageId])],
        ignoredPageIds: library.opening.ignoredPageIds.filter((id) => id !== pageId),
      },
    }));
  }

  async ignoreEcho(pageId: string): Promise<void> {
    await this.update((library) => ({
      ...library,
      opening: {
        ...library.opening,
        ignoredPageIds: [...new Set([...library.opening.ignoredPageIds, pageId])],
        savedPageIds: library.opening.savedPageIds.filter((id) => id !== pageId),
      },
    }));
  }

  async restoreEcho(pageId?: string): Promise<void> {
    await this.update((library) => ({
      ...library,
      opening: {
        ...library.opening,
        ignoredPageIds: pageId ? library.opening.ignoredPageIds.filter((id) => id !== pageId) : [],
      },
    }));
  }

  async openSavedEcho(): Promise<void> {
    const page = [...this.state.pages]
      .sort((left, right) => right.date.localeCompare(left.date))
      .find((item) => this.state.opening.savedPageIds.includes(item.id));
    if (!page) return;
    const version = currentVersion(page);
    const quote = version.statements.find((statement) => statement.text.trim())?.text ?? version.title;
    await this.setOpening(page.id, quote, version.source === 'ai' ? 'ai' : 'user');
  }

  async refreshOpening(): Promise<void> {
    const pages = [...this.state.pages].sort((a, b) => a.date.localeCompare(b.date));
    if (!pages.length) {
      await this.setOpening(undefined, '你以后会回来看这一页。', 'public-domain');
      return;
    }
    const week = echoWeekKey();
    const weekly = this.state.opening.weeklyShown.find((entry) => entry.week === week);
    const limit = this.state.opening.weeklyLimit;
    if ((weekly?.pageIds.length ?? 0) >= limit) {
      await this.setOpening(undefined, '本周的回响已暂时翻完，下周再见。', 'public-domain');
      return;
    }
    const ignored = new Set(this.state.opening.ignoredPageIds);
    const visible = pages.filter((item) => !ignored.has(item.id));
    if (!visible.length) {
      await this.setOpening(undefined, '你暂时忽略了所有旧页，可以随时在设置里恢复。', 'public-domain');
      return;
    }
    const unshown = visible.filter((item) => !weekly?.pageIds.includes(item.id));
    const pool = unshown.length ? unshown : visible;
    const page = pool[Math.floor(Math.random() * pool.length)]!;
    const version = currentVersion(page);
    const quote = version.statements.find((statement) => statement.text.trim())?.text ?? version.title;
    await this.update((library) => {
      const current = library.opening.weeklyShown.find((entry) => entry.week === week);
      const nextEntry = { week, pageIds: [...(current?.pageIds ?? []), page.id] };
      return {
        ...library,
        opening: {
          ...library.opening,
          pageId: page.id,
          quote,
          quoteSource: version.source === 'ai' ? 'ai' : 'user',
          refreshedAt: new Date().toISOString(),
          weeklyShown: [
            ...library.opening.weeklyShown.filter((entry) => entry.week !== week),
            nextEntry,
          ].slice(-52),
        },
      };
    });
  }

  async compilePrompt(
    intent: string,
    slots: Record<string, string> = {},
    personalizationEnabled = this.state.preferences.enabled,
  ): Promise<PromptCompileResult> {
    const packaging = this.state.packaging.options.find(
      (item) => item.id === this.state.packaging.selectedId,
    );
    const result = compilePrompt(
      { intent, slots, packagingId: packaging?.id, personalizationEnabled },
      packaging,
      personalizationEnabled ? this.state.memories.filter((item) => item.userConfirmed) : [],
    );
    const now = new Date().toISOString();
    await this.update((library) => ({
      ...library,
      promptRuns: [
        ...library.promptRuns,
        {
          id: newId(),
          templateId: result.templateId,
          templateVersion: result.templateVersion,
          intent: intent.trim(),
          packagingId: packaging?.id,
          slots,
          safetyRules: result.safetyRules,
          dependencies: result.dependencies,
          compiledPrompt: result.prompt,
          createdAt: now,
        },
      ].slice(-200),
    }));
    return result;
  }

  async addMemory(input: Pick<MemoryItem, 'category' | 'key' | 'value'>): Promise<string> {
    const now = new Date().toISOString();
    const item: MemoryItem = {
      id: newId(),
      category: input.category,
      key: input.key.trim(),
      value: input.value.trim(),
      sourceIds: [],
      confidence: 1,
      userConfirmed: true,
      createdAt: now,
      updatedAt: now,
    };
    await this.update((library) => ({ ...library, memories: [...library.memories, item] }));
    return item.id;
  }

  async updateMemory(
    id: string,
    patch: Partial<Pick<MemoryItem, 'key' | 'value' | 'category'>>,
  ): Promise<void> {
    await this.update((library) => ({
      ...library,
      memories: library.memories.map((item) =>
        item.id === id ? { ...item, ...patch, updatedAt: new Date().toISOString() } : item,
      ),
    }));
  }

  async deleteMemory(id: string): Promise<void> {
    await this.update((library) => ({
      ...library,
      memories: library.memories.filter((item) => item.id !== id),
    }));
  }

  async clearMemories(): Promise<void> {
    await this.update((library) => ({ ...library, memories: [] }));
  }

  async appendAssistantMessage(
    threadId: string | undefined,
    message: Pick<AssistantMessage, 'role' | 'text' | 'tool' | 'reversible'>,
  ): Promise<string> {
    const now = new Date().toISOString();
    const thread =
      this.state.assistantThreads.find((item) => item.id === threadId) ??
      ({ id: newId(), messages: [], updatedAt: now } as const);
    const item: AssistantMessage = { id: newId(), ...message, createdAt: now };
    const next = { ...thread, messages: [...thread.messages, item].slice(-500), updatedAt: now };
    await this.update((library) => ({
      ...library,
      assistantThreads: [...library.assistantThreads.filter((item) => item.id !== thread.id), next],
    }));
    return thread.id;
  }

  async sendAssistantMessage(
    text: string,
    action: 'chat' | 'generate' | 'rewrite' | 'package' | 'find' | 'remember' | 'share' | 'settings' = 'chat',
    threadId?: string,
    options: {
      confirm?: boolean;
      packagingId?: string;
      memory?: { category: MemoryItem['category']; key: string; value: string };
    } = {},
  ): Promise<{ threadId: string; messages: AssistantMessage[]; remote: boolean }> {
    try {
      const result = await this.request<{ threadId: string; messages: AssistantMessage[] }>(
        '/v1/assistant/messages',
        {
          method: 'POST',
          body: JSON.stringify({ text, action, threadId, ...options }),
        },
      );
      await this.update((library) => {
        const now = new Date().toISOString();
        const existing = library.assistantThreads.find((item) => item.id === result.threadId);
        const merged = existing
          ? { ...existing, messages: [...existing.messages, ...result.messages].slice(-500), updatedAt: now }
          : { id: result.threadId, messages: result.messages, updatedAt: now };
        return {
          ...library,
          assistantThreads: [
            ...library.assistantThreads.filter((item) => item.id !== result.threadId),
            merged,
          ],
        };
      });
      return { ...result, remote: true };
    } catch {
      const id = await this.appendAssistantMessage(threadId, { role: 'user', text, reversible: false });
      const response = /照旧|老地方/.test(text)
        ? '已恢复当前讲法；原始记录保持不变。'
        : /太煽|冷一点|短一点/.test(text)
          ? '收到。下一版会更克制，并保留原始依据。'
          : '我会按你的要求处理，并保留原始记录与可撤销的修改。';
      const assistant: AssistantMessage = {
        id: newId(),
        role: 'assistant',
        text: response,
        reversible: true,
        createdAt: new Date().toISOString(),
      };
      await this.appendAssistantMessage(id, assistant);
      return {
        threadId: id,
        messages: [
          { id: newId(), role: 'user', text, reversible: false, createdAt: new Date().toISOString() },
          assistant,
        ],
        remote: false,
      };
    }
  }

  async startLetter(pageId: string, readerId: string): Promise<string> {
    const now = new Date().toISOString();
    let created: LetterThread | undefined;
    await this.update((library) => {
      const publication = library.communityPublications.find((item) => {
        const share = library.shares.find((candidate) => candidate.id === item.shareId);
        return share?.pageId === pageId;
      });
      if (publication?.status === 'revoked' || publication?.status === 'removed')
        throw new Error('PAGE_NOT_PUBLIC');
      if (publication?.status === 'published' && !publication.receiveLetters)
        throw new Error('LETTERS_DISABLED');
      const blocked = library.letterBlocks.some((block) =>
        library.letterThreads.some(
          (thread) =>
            thread.id === block.threadId &&
            ((thread.authorId === LOCAL_OWNER_ID && thread.readerId === readerId) ||
              (thread.readerId === LOCAL_OWNER_ID && thread.authorId === readerId)),
        ),
      );
      if (blocked) throw new Error('BLOCKED');
      const decision = canStartLetter({
        authorHasBook: library.pages.length > 0,
        pageOpen: true,
        existingThread: library.letterThreads.find(
          (thread) =>
            thread.pageId === pageId && thread.readerId === readerId && thread.authorId === LOCAL_OWNER_ID,
        ),
        threads: library.letterThreads,
        ownerId: LOCAL_OWNER_ID,
        now,
        outgoingLetters: library.letters,
        dayStart: `${now.slice(0, 10)}T00:00:00.000Z`,
      });
      if (!decision.ok) throw new Error(decision.error);
      created = letterThreadSchema.parse({
        id: newId(),
        pageId,
        authorId: LOCAL_OWNER_ID,
        readerId,
        createdAt: now,
        updatedAt: now,
        lastActivityAt: now,
      });
      return { ...library, letterThreads: [...library.letterThreads, created] };
    });
    return created!.id;
  }

  async sendLetter(threadId: string, text: string): Promise<string> {
    const now = new Date().toISOString();
    let created: Letter | undefined;
    await this.update((library) => {
      const thread = library.letterThreads.find((item) => item.id === threadId);
      if (!thread) throw new Error('THREAD_NOT_FOUND');
      if (library.letterBlocks.some((block) => block.threadId === threadId)) throw new Error('BLOCKED');
      const recipientId = thread.authorId === LOCAL_OWNER_ID ? thread.readerId : thread.authorId;
      const decision = canSendLetter({
        thread,
        letters: library.letters,
        senderId: LOCAL_OWNER_ID,
        pageId: thread.pageId,
        recipientId,
        text,
        now,
        pageInboxTotal: library.letters.filter(
          (letter) => letter.pageId === thread.pageId && letter.recipientId === recipientId,
        ).length,
      });
      if (!decision.ok) throw new Error(decision.error);
      const delivered = deliverLetter(thread, {
        id: newId(),
        threadId,
        pageId: thread.pageId,
        senderId: LOCAL_OWNER_ID,
        recipientId,
        text,
        createdAt: now,
      });
      created = setLetterExportPermission(delivered.letter, true, now);
      return {
        ...library,
        letterThreads: library.letterThreads.map((item) => (item.id === threadId ? delivered.thread : item)),
        letters: [...library.letters, delivered.letter],
      };
    });
    return created!.id;
  }

  async readLetter(letterId: string): Promise<void> {
    const now = new Date().toISOString();
    await this.update((library) => {
      const index = library.letters.findIndex((item) => item.id === letterId);
      if (index < 0) throw new Error('LETTER_NOT_FOUND');
      const letter = library.letters[index]!;
      const threadIndex = library.letterThreads.findIndex((item) => item.id === letter.threadId);
      if (threadIndex < 0) throw new Error('THREAD_NOT_FOUND');
      const result = markLetterRead(library.letterThreads[threadIndex]!, letter, LOCAL_OWNER_ID, now);
      return {
        ...library,
        letters: library.letters.map((item, itemIndex) => (itemIndex === index ? result.letter : item)),
        letterThreads: library.letterThreads.map((item, itemIndex) =>
          itemIndex === threadIndex ? result.thread : item,
        ),
      };
    });
  }

  async closeLetter(threadId: string): Promise<void> {
    await this.update((library) => {
      const thread = library.letterThreads.find((item) => item.id === threadId);
      if (!thread) throw new Error('THREAD_NOT_FOUND');
      return {
        ...library,
        letterThreads: library.letterThreads.map((item) =>
          item.id === threadId ? closeLetterThread(item, new Date().toISOString()) : item,
        ),
      };
    });
  }

  async setLetterMailbox(letterId: string, stored: boolean): Promise<void> {
    await this.update((library) => {
      const letter = library.letters.find((item) => item.id === letterId);
      if (!letter) throw new Error('LETTER_NOT_FOUND');
      const location = letter.recipientId === LOCAL_OWNER_ID ? 'inbox' : 'sent';
      const next = setMailboxLocation(letter, stored ? location : 'none', new Date().toISOString());
      return { ...library, letters: library.letters.map((item) => (item.id === letterId ? next : item)) };
    });
  }

  async setLetterExportPermission(letterId: string, approved: boolean): Promise<void> {
    await this.update((library) => {
      const letter = library.letters.find((item) => item.id === letterId);
      if (!letter) throw new Error('LETTER_NOT_FOUND');
      if (letter.senderId !== LOCAL_OWNER_ID) throw new Error('LETTER_EXPORT_AUTH_REQUIRED');
      const next = setLetterExportPermission(letter, approved, new Date().toISOString());
      return { ...library, letters: library.letters.map((item) => (item.id === letterId ? next : item)) };
    });
  }

  /** Pull the server-side letter state into the encrypted local library. Local
   * records that have not reached the service are retained for retry. */
  async syncLetters(serviceUrl = this.state.settings.apiUrl): Promise<void> {
    const response = await this.request<{
      threads: unknown[];
      letters: unknown[];
      reminders?: unknown[];
      mailbox: unknown[];
      reports?: unknown[];
      blocks?: unknown[];
    }>('/v1/letters/threads', {}, serviceUrl);
    const remoteThreads = response.threads.map((item) => letterThreadSchema.parse(item));
    const remoteLetters = response.letters.map((item) => letterSchema.parse(item));
    const remoteReminders = (response.reminders ?? []).map((item) => letterReminderSchema.parse(item));
    const remoteMailbox = response.mailbox.map((item) => mailboxEntrySchema.parse(item));
    const remoteReports = (response.reports ?? []).map((item) => letterReportSchema.parse(item));
    const remoteBlocks = (response.blocks ?? []).map((item) => letterBlockSchema.parse(item));
    const normalizedServiceUrl = serviceUrl.replace(/\/$/, '');
    const remoteThreadIds = new Set(remoteThreads.map((item) => item.id));
    const remoteLetterIds = new Set(remoteLetters.map((item) => item.id));
    const remoteReminderKeys = new Set(remoteReminders.map((item) => `${item.threadId}:${item.sentAt}`));
    const remoteMailboxKeys = new Set(remoteMailbox.map((item) => `${item.ownerId}:${item.letterId}`));
    const mailboxByLetter = new Map(remoteMailbox.map((item) => [item.letterId, item]));
    const applyMailbox = (letter: Letter): Letter => {
      const entry = mailboxByLetter.get(letter.id);
      if (!entry) return letter;
      return entry.stored
        ? { ...letter, mailbox: entry.location }
        : { ...letter, mailbox: 'none', status: 'archived' };
    };
    await this.update((library) => {
      const previous = library.letterSyncStates.find((item) => item.serviceUrl === normalizedServiceUrl);
      const knownThreadIds = new Set(previous?.threadIds ?? []);
      const knownLetterIds = new Set(previous?.letterIds ?? []);
      const knownReminderKeys = new Set(previous?.reminderKeys ?? []);
      const knownMailboxKeys = new Set(previous?.mailboxKeys ?? []);
      const nextSync = letterSyncStateSchema.parse({
        serviceUrl: normalizedServiceUrl,
        threadIds: [...remoteThreadIds],
        letterIds: [...remoteLetterIds],
        reminderKeys: [...remoteReminderKeys],
        mailboxKeys: [...remoteMailboxKeys],
      });
      return {
        ...library,
        letterThreads: [
          ...library.letterThreads.filter(
            (item) => !remoteThreadIds.has(item.id) && !knownThreadIds.has(item.id),
          ),
          ...remoteThreads,
        ],
        letters: [
          ...library.letters.filter((item) => !remoteLetterIds.has(item.id) && !knownLetterIds.has(item.id)),
          ...remoteLetters.map(applyMailbox),
        ],
        letterReminders: [
          ...library.letterReminders.filter((item) => {
            const key = `${item.threadId}:${item.sentAt}`;
            return !remoteReminderKeys.has(key) && !knownReminderKeys.has(key);
          }),
          ...remoteReminders,
        ],
        mailbox: [
          ...library.mailbox.filter((item) => {
            const key = `${item.ownerId}:${item.letterId}`;
            return !remoteMailboxKeys.has(key) && !knownMailboxKeys.has(key);
          }),
          ...remoteMailbox,
        ],
        letterReports: remoteReports,
        letterBlocks: remoteBlocks,
        letterSyncStates: [
          ...library.letterSyncStates.filter((item) => item.serviceUrl !== normalizedServiceUrl),
          nextSync,
        ],
      };
    });
  }

  /** Pull approved community pages into the encrypted local library. Pending
   * local publications remain available until the service accepts them. */
  async syncCommunity(serviceUrl = this.state.settings.apiUrl): Promise<void> {
    const response = await this.request<{
      publications: unknown[];
      issues: unknown[];
      reports?: unknown[];
      blocks?: unknown[];
    }>('/v1/community', {}, serviceUrl);
    const remotePublications = response.publications.map((item) => communityPublicationSchema.parse(item));
    const remoteIssues = response.issues.map((item) => weeklyIssueSchema.parse(item));
    const remoteReports = (response.reports ?? []).map((item) => communityReportSchema.parse(item));
    const remoteBlocks = (response.blocks ?? []).map((item) => communityBlockSchema.parse(item));
    const remotePublicationIds = new Set(remotePublications.map((item) => item.id));
    const remoteReportIds = new Set(remoteReports.map((item) => item.id));
    const remoteBlockKeys = new Set(remoteBlocks.map((item) => `${item.publicationId}:${item.blockerId}`));
    await this.update((library) => {
      const ownedPublicationIds = new Set(
        library.communityPublications
          .filter((item) => library.shares.some((share) => share.id === item.shareId))
          .map((item) => item.id),
      );
      return {
        ...library,
        communityPublications: [
          ...library.communityPublications.filter(
            (item) =>
              !remotePublicationIds.has(item.id) && library.shares.some((share) => share.id === item.shareId),
          ),
          ...remotePublications,
        ],
        weeklyIssues: [
          ...library.weeklyIssues.filter(
            (item) =>
              !remoteIssues.some((remote) => remote.id === item.id) &&
              item.publicationIds.some((id) => ownedPublicationIds.has(id)),
          ),
          ...remoteIssues,
        ],
        communityReports: [
          ...library.communityReports.filter(
            (item) => ownedPublicationIds.has(item.publicationId) && !remoteReportIds.has(item.id),
          ),
          ...remoteReports,
        ],
        communityBlocks: [
          ...library.communityBlocks.filter(
            (item) =>
              ownedPublicationIds.has(item.publicationId) &&
              !remoteBlockKeys.has(`${item.publicationId}:${item.blockerId}`),
          ),
          ...remoteBlocks,
        ],
      };
    });
  }

  /** Pick one visible community page, persisting up to three distinct pages per local day. */
  async randomCommunityPublication(now = new Date()): Promise<string> {
    let selected: CommunityPublication | undefined;
    await this.update((library) => {
      const day = localDate(now, library.settings.automationPolicy.timezone);
      const viewed = library.communityRandomDay === day ? library.communityRandomPageIds : [];
      const blocked = new Set(
        library.communityBlocks
          .filter((item) => item.blockerId === LOCAL_OWNER_ID)
          .map((item) => item.publicationId),
      );
      const visible = library.communityPublications.filter(
        (item) => item.status === 'published' && !blocked.has(item.id),
      );
      if (viewed.length >= 3) throw new Error('COMMUNITY_DAILY_LIMIT');
      const candidates = visible.filter((item) => !viewed.includes(item.id));
      if (!candidates.length) throw new Error('COMMUNITY_DAILY_LIMIT');
      selected = candidates[Math.floor(Math.random() * candidates.length)];
      return {
        ...library,
        communityRandomDay: day,
        communityRandomPageIds: [...viewed, selected!.id].slice(-3),
      };
    });
    return selected!.id;
  }

  async fetchCommunityModeration(
    operatorToken: string,
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<{
    publications: { owner: string; publication: CommunityPublication }[];
    reports: { owner: string; report: CommunityReport }[];
    letterReports: { owner: string; report: LetterReport }[];
  }> {
    if (!operatorToken.trim()) throw new RequestError('COMMUNITY_ADMIN_REQUIRED');
    const response = await this.request<{
      publications: { owner: string; publication: unknown }[];
      reports: { owner: string; report: unknown }[];
      letterReports?: { owner: string; report: unknown }[];
    }>(
      '/v1/community/moderation/publications',
      { headers: { 'X-Community-Admin-Token': operatorToken.trim() } },
      serviceUrl,
    );
    return {
      publications: response.publications.map((item) => ({
        owner: item.owner,
        publication: communityPublicationSchema.parse(item.publication),
      })),
      reports: response.reports.map((item) => ({
        owner: item.owner,
        report: communityReportSchema.parse(item.report),
      })),
      letterReports: (response.letterReports ?? []).map((item) => ({
        owner: item.owner,
        report: letterReportSchema.parse(item.report),
      })),
    };
  }

  async reviewLetterModeration(
    operatorToken: string,
    reportId: string,
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<LetterReport> {
    if (!operatorToken.trim()) throw new RequestError('COMMUNITY_ADMIN_REQUIRED');
    const value = await this.request<unknown>(
      `/v1/community/moderation/letters/${encodeURIComponent(reportId)}/review`,
      {
        method: 'POST',
        headers: { 'X-Community-Admin-Token': operatorToken.trim() },
      },
      serviceUrl,
    );
    return letterReportSchema.parse(value);
  }

  async reviewCommunityModeration(
    operatorToken: string,
    publicationId: string,
    approved: boolean,
    reason = '',
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<CommunityPublication> {
    const value = await this.request<unknown>(
      `/v1/community/moderation/publications/${encodeURIComponent(publicationId)}/review`,
      {
        method: 'POST',
        headers: { 'X-Community-Admin-Token': operatorToken.trim() },
        body: JSON.stringify({ approved, reason }),
      },
      serviceUrl,
    );
    return communityPublicationSchema.parse(value);
  }

  async removeCommunityModeration(
    operatorToken: string,
    publicationId: string,
    reason: string,
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<CommunityPublication> {
    const value = await this.request<unknown>(
      `/v1/community/moderation/publications/${encodeURIComponent(publicationId)}/remove`,
      {
        method: 'POST',
        headers: { 'X-Community-Admin-Token': operatorToken.trim() },
        body: JSON.stringify({ reason }),
      },
      serviceUrl,
    );
    return communityPublicationSchema.parse(value);
  }

  async startLetterRemote(
    pageId: string,
    readerId: string,
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<string> {
    const result = await this.request<{ id: string }>(
      '/v1/letters/threads',
      {
        method: 'POST',
        body: JSON.stringify({ pageId, readerId }),
      },
      serviceUrl,
    );
    await this.syncLetters(serviceUrl);
    return result.id;
  }

  async reportLetterRemote(
    threadId: string,
    reason: string,
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<void> {
    await this.update((library) => {
      if (!library.letterThreads.some((thread) => thread.id === threadId))
        throw new Error('THREAD_NOT_FOUND');
      if (
        library.letterReports.some(
          (report) => report.threadId === threadId && report.reporterId === LOCAL_OWNER_ID,
        )
      )
        return library;
      const report = letterReportSchema.parse({
        id: `letter-report-${newId()}`,
        threadId,
        reporterId: LOCAL_OWNER_ID,
        reason: reason.trim(),
        createdAt: new Date().toISOString(),
      });
      return { ...library, letterReports: [...library.letterReports, report] };
    });
    try {
      await this.request(
        `/v1/letters/threads/${encodeURIComponent(threadId)}/report`,
        { method: 'POST', body: JSON.stringify({ reason }) },
        serviceUrl,
      );
      await this.syncLetters(serviceUrl);
    } catch {
      // Keep the local report when offline; it remains visible and can be retried.
    }
  }

  async blockLetterRemote(
    threadId: string,
    blocked = true,
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<void> {
    await this.update((library) => {
      if (!library.letterThreads.some((thread) => thread.id === threadId))
        throw new Error('THREAD_NOT_FOUND');
      const existing = library.letterBlocks.some(
        (block) => block.threadId === threadId && block.blockerId === LOCAL_OWNER_ID,
      );
      if (blocked === existing) return library;
      const next = blocked
        ? [
            ...library.letterBlocks,
            letterBlockSchema.parse({
              threadId,
              blockerId: LOCAL_OWNER_ID,
              createdAt: new Date().toISOString(),
            }),
          ]
        : library.letterBlocks.filter(
            (block) => !(block.threadId === threadId && block.blockerId === LOCAL_OWNER_ID),
          );
      return { ...library, letterBlocks: next };
    });
    try {
      await this.request(
        `/v1/letters/threads/${encodeURIComponent(threadId)}/block`,
        { method: blocked ? 'POST' : 'DELETE' },
        serviceUrl,
      );
      await this.syncLetters(serviceUrl);
    } catch {
      // Keep the local block when offline; it immediately gates local sends.
    }
  }

  async sendLetterRemote(
    threadId: string,
    text: string,
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<string> {
    const result = await this.request<{ thread: unknown; letter: { id: string } }>(
      `/v1/letters/threads/${encodeURIComponent(threadId)}/messages`,
      { method: 'POST', body: JSON.stringify({ text }) },
      serviceUrl,
    );
    await this.syncLetters(serviceUrl);
    return result.letter.id;
  }

  async readLetterRemote(letterId: string, serviceUrl = this.state.settings.apiUrl): Promise<void> {
    await this.request(`/v1/letters/${encodeURIComponent(letterId)}/read`, { method: 'POST' }, serviceUrl);
    await this.syncLetters(serviceUrl);
  }

  async sendLetterReminderRemote(threadId: string, serviceUrl = this.state.settings.apiUrl): Promise<void> {
    await this.request(
      `/v1/letters/threads/${encodeURIComponent(threadId)}/reminder`,
      { method: 'POST' },
      serviceUrl,
    );
    await this.syncLetters(serviceUrl);
  }

  async closeLetterRemote(threadId: string, serviceUrl = this.state.settings.apiUrl): Promise<void> {
    await this.request(
      `/v1/letters/threads/${encodeURIComponent(threadId)}/close`,
      { method: 'POST' },
      serviceUrl,
    );
    await this.syncLetters(serviceUrl);
  }

  async setLetterMailboxRemote(
    letterId: string,
    stored: boolean,
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<void> {
    await this.request(
      `/v1/letters/${encodeURIComponent(letterId)}/mailbox`,
      {
        method: 'PATCH',
        body: JSON.stringify({ stored }),
      },
      serviceUrl,
    );
    await this.syncLetters(serviceUrl);
  }

  async setLetterExportPermissionRemote(
    letterId: string,
    approved: boolean,
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<void> {
    await this.request(
      `/v1/letters/${encodeURIComponent(letterId)}/export`,
      {
        method: 'PATCH',
        body: JSON.stringify({ approved }),
      },
      serviceUrl,
    );
    await this.syncLetters(serviceUrl);
  }

  async publishCommunityShare(shareId: string, anonymousId: string): Promise<string> {
    let created: CommunityPublication | undefined;
    let source: ShareDocument | undefined;
    await this.update((library) => {
      const share = library.shares.find((item) => item.id === shareId);
      if (!share) throw new Error('SHARE_NOT_FOUND');
      source = share as ShareDocument;
      created = createPublication(share as ShareDocument, anonymousId, new Date().toISOString());
      return {
        ...library,
        communityPublications: [
          ...library.communityPublications.filter((item) => item.id !== created!.id),
          created!,
        ],
      };
    });
    // Return the local result immediately. Network publication is deliberately
    // fire-and-forget so an offline UI never waits on a connection timeout.
    void (async () => {
      try {
        const publicShare = source
          ? {
              ...source,
              sourceVersionId: 'public-source',
              sourceRevision: 1,
              evidenceIds: ['public-source'],
              originalTitle: '',
              originalText: '',
              privateTerms: [],
              model: 'local-privacy-check',
              reviewedPrivacy: true,
              check: source.check
                ? {
                    ...source.check,
                    report: { score: 0, risks: [], hasOtherPeople: false },
                  }
                : undefined,
            }
          : undefined;
        await this.request('/v1/community/publications', {
          method: 'POST',
          body: JSON.stringify({ share: publicShare, anonymousId }),
        });
        await this.syncCommunity();
      } catch {
        // Keep the encrypted pending publication when the service is offline;
        // the user can retry publishing later without losing the local copy.
      }
    })();
    return created!.id;
  }

  async reviewCommunityPublication(id: string, approved: boolean, reason?: string): Promise<void> {
    await this.update((library) => {
      const publication = library.communityPublications.find((item) => item.id === id);
      if (!publication) throw new Error('PUBLICATION_NOT_FOUND');
      const next = reviewPublication(publication, approved, new Date().toISOString(), reason);
      return {
        ...library,
        communityPublications: library.communityPublications.map((item) => (item.id === id ? next : item)),
      };
    });
  }

  async resonateCommunityPublication(id: string): Promise<void> {
    const publication = this.state.communityPublications.find((item) => item.id === id);
    if (!publication) throw new Error('PUBLICATION_NOT_FOUND');
    const owned = this.state.shares.some((share) => share.id === publication.shareId);
    if (!owned) {
      await this.request(`/v1/community/publications/${encodeURIComponent(id)}/resonance`, {
        method: 'POST',
      });
      await this.syncCommunity();
      return;
    }
    await this.update((library) => {
      const localPublication = library.communityPublications.find((item) => item.id === id);
      if (!localPublication) throw new Error('PUBLICATION_NOT_FOUND');
      const result = addResonance(
        localPublication,
        library.communityResonances,
        LOCAL_OWNER_ID,
        new Date().toISOString(),
      );
      if (!result.decision.ok) throw new Error(result.decision.error);
      return { ...library, communityResonances: [...library.communityResonances, result.resonance!] };
    });
  }

  async revokeCommunityPublication(id: string): Promise<void> {
    let shouldSyncRemote = false;
    await this.update((library) => {
      const publication = library.communityPublications.find((item) => item.id === id);
      if (!publication) throw new Error('PUBLICATION_NOT_FOUND');
      if (!library.shares.some((share) => share.id === publication.shareId))
        throw new Error('PUBLICATION_OWNER_REQUIRED');
      const next = revokePublication(publication, new Date().toISOString());
      shouldSyncRemote = true;
      return {
        ...library,
        communityPublications: library.communityPublications.map((item) => (item.id === id ? next : item)),
      };
    });
    if (shouldSyncRemote) {
      try {
        await this.request(`/v1/community/publications/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
        await this.syncCommunity();
      } catch {
        // Keep the local revocation when the service is offline; a later sync
        // can retry the remote cache invalidation.
      }
    }
  }

  /** Update the local author's live publication without changing its share
   * revision. This is the page-level receive-letters switch from FR-11. A
   * connected service is updated best-effort after the local write; offline
   * callers keep the local decision and can retry the remote endpoint later. */
  async setCommunityPublicationReceiveLetters(id: string, receiveLetters: boolean): Promise<void> {
    let shouldSyncRemote = false;
    await this.update((library) => {
      const publication = library.communityPublications.find((item) => item.id === id);
      if (!publication) throw new Error('PUBLICATION_NOT_FOUND');
      if (!library.shares.some((share) => share.id === publication.shareId))
        throw new Error('PUBLICATION_OWNER_REQUIRED');
      const next = setPublicationReceiveLetters(publication, receiveLetters);
      shouldSyncRemote = true;
      return {
        ...library,
        communityPublications: library.communityPublications.map((item) => (item.id === id ? next : item)),
      };
    });
    if (shouldSyncRemote) {
      try {
        await this.setCommunityPublicationReceiveLettersRemote(id, receiveLetters);
      } catch {
        // The encrypted local state is authoritative while offline. The next
        // explicit sync can retry the server-side publication update.
      }
    }
  }

  /** Persist the same page-level switch on a connected service. */
  async setCommunityPublicationReceiveLettersRemote(
    id: string,
    receiveLetters: boolean,
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<void> {
    await this.request(
      `/v1/community/publications/${encodeURIComponent(id)}/letters`,
      { method: 'PATCH', body: JSON.stringify({ receiveLetters }) },
      serviceUrl,
    );
    await this.syncCommunity(serviceUrl);
  }

  async reportCommunityPublication(id: string, reason: string): Promise<void> {
    const publication = this.state.communityPublications.find((item) => item.id === id);
    if (!publication) throw new Error('PUBLICATION_NOT_FOUND');
    const owned = this.state.shares.some((share) => share.id === publication.shareId);
    if (!owned) {
      await this.request(`/v1/community/publications/${encodeURIComponent(id)}/report`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      await this.syncCommunity();
      return;
    }
    await this.update((library) => {
      const publication = library.communityPublications.find((item) => item.id === id);
      if (!publication) throw new Error('PUBLICATION_NOT_FOUND');
      const report = reportPublication(
        publication,
        library.communityReports,
        LOCAL_OWNER_ID,
        reason,
        new Date().toISOString(),
      );
      return { ...library, communityReports: [...library.communityReports, report] };
    });
  }

  async blockCommunityPublication(id: string): Promise<void> {
    const publication = this.state.communityPublications.find((item) => item.id === id);
    if (!publication) throw new Error('PUBLICATION_NOT_FOUND');
    const owned = this.state.shares.some((share) => share.id === publication.shareId);
    if (!owned) {
      await this.request(`/v1/community/publications/${encodeURIComponent(id)}/block`, { method: 'POST' });
      await this.syncCommunity();
      return;
    }
    await this.update((library) => {
      const publication = library.communityPublications.find((item) => item.id === id);
      if (!publication) throw new Error('PUBLICATION_NOT_FOUND');
      const block = blockPublication(
        publication,
        library.communityBlocks,
        LOCAL_OWNER_ID,
        new Date().toISOString(),
      );
      return {
        ...library,
        communityBlocks: [
          ...library.communityBlocks.filter(
            (item) => !(item.publicationId === id && item.blockerId === LOCAL_OWNER_ID),
          ),
          block,
        ],
      };
    });
  }

  async unblockCommunityPublication(id: string): Promise<void> {
    const publication = this.state.communityPublications.find((item) => item.id === id);
    if (!publication) throw new Error('PUBLICATION_NOT_FOUND');
    const owned = this.state.shares.some((share) => share.id === publication.shareId);
    if (!owned) {
      await this.request(`/v1/community/publications/${encodeURIComponent(id)}/block`, { method: 'DELETE' });
      await this.syncCommunity();
      return;
    }
    await this.update((library) => ({
      ...library,
      communityBlocks: library.communityBlocks.filter(
        (item) => !(item.publicationId === id && item.blockerId === LOCAL_OWNER_ID),
      ),
    }));
  }

  async createCommunityIssue(
    issueDate: string,
    title: string,
    publicationIds: string[],
    publish = false,
  ): Promise<string> {
    let issue: WeeklyIssue | undefined;
    await this.update((library) => {
      issue = createWeeklyIssue(issueDate, publicationIds, title, new Date().toISOString());
      if (publish) issue = publishWeeklyIssue(issue, new Date().toISOString());
      return {
        ...library,
        weeklyIssues: [...library.weeklyIssues.filter((item) => item.id !== issue!.id), issue!],
      };
    });
    return issue!.id;
  }

  async edit(pageId: string, title: string, text: string): Promise<void> {
    await this.update((library) => editPage(library, pageId, title, text, newId(), new Date().toISOString()));
  }

  async setPageStatus(pageId: string, status: Page['status']): Promise<void> {
    await this.update((library) => ({
      ...library,
      pages: library.pages.map((page) =>
        page.id === pageId ? { ...page, status, syncIntent: 'human', revision: page.revision + 1 } : page,
      ),
    }));
  }

  async restore(pageId: string, versionId: string): Promise<void> {
    await this.update((library) => restoreVersion(library, pageId, versionId, new Date().toISOString()));
  }

  async addNote(pageId: string, text: string): Promise<void> {
    if (!text.trim()) return;
    const now = new Date().toISOString();
    await this.update((library) => ({
      ...library,
      pages: library.pages.map((page) =>
        page.id === pageId
          ? {
              ...page,
              syncIntent: 'human' as const,
              notes: [...page.notes, { id: newId(), text: text.trim(), createdAt: now }],
              revision: page.revision + 1,
              updatedAt: now,
            }
          : page,
      ),
    }));
  }

  private async request<T>(
    path: string,
    options: RequestInit = {},
    serviceUrl = this.state.settings.apiUrl,
  ): Promise<T> {
    const base = serviceUrl.replace(/\/$/, '');
    let url: URL;
    try {
      url = new URL(base);
    } catch {
      throw new RequestError('OFFLINE');
    }
    if (!['http:', 'https:'].includes(url.protocol)) throw new RequestError('OFFLINE');
    if (url.username || url.password || url.search || url.hash) throw new RequestError('OFFLINE');
    let token = this.token;
    if (base !== this.legacyService) {
      if (!this.serviceTokens.has(base))
        this.serviceTokens.set(
          base,
          (async () => {
            const key = `service-token-${await checksumText(base)}`;
            return this.vault.getOrCreateSecret(key, `${newId()}${newId()}`);
          })(),
        );
      const pending = this.serviceTokens.get(base)!;
      try {
        token = await pending;
      } catch (error) {
        if (this.serviceTokens.get(base) === pending) this.serviceTokens.delete(base);
        throw error;
      }
    }
    const abort = new AbortController();
    token = (await this.vault.getSecret(await connectionTokenKey(base))) ?? token;
    const timer = setTimeout(() => abort.abort(), 20000);
    try {
      const response = await fetch(`${base}${path}`, {
        ...options,
        signal: abort.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...options.headers },
      });
      const data = (await response.json()) as T & { error?: string };
      if (!response.ok) throw new RequestError(data.error ?? 'MODEL_REQUEST_FAILED');
      return data;
    } catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError('OFFLINE');
    } finally {
      clearTimeout(timer);
    }
  }

  private task(
    page: Page,
    id: string,
    options?: { mediaConsent?: MediaConsent; authorizedMaxMicros?: number; authorizedDisclosure?: string },
  ): DraftTask {
    const evidence = this.state.evidence.filter((item) => page.evidenceIds.includes(item.id));
    const packaging = this.state.packaging.options.find(
      (item) => item.id === this.state.packaging.selectedId,
    );
    return {
      id,
      evidence,
      enrichments: this.state.enrichments.filter((item) => page.evidenceIds.includes(item.evidenceId)),
      assets: [],
      allowImagination: this.state.settings.parallelVolumeEnabled,
      packaging,
      monthlyBudgetMicros: this.state.settings.monthlyBudgetMicros,
      ...options,
    };
  }

  async estimate(pageId: string, mediaConsent?: MediaConsent): Promise<Estimate> {
    const page = this.state.pages.find((item) => item.id === pageId);
    if (!page) throw new Error('PAGE_MISSING');
    if (this.state.settings.mode !== 'platform')
      return this.directEstimate(this.task(page, 'estimate', { mediaConsent }));
    return this.requestEstimate(this.task(page, 'estimate', { mediaConsent }));
  }

  private async directEstimate(task: Task): Promise<Estimate> {
    const endpoint = this.state.settings.endpoint.trim();
    const model = this.state.settings.model.trim();
    const apiKey = (await this.vault.getSecret('model-api-key')) ?? '';
    const configured = Boolean(endpoint && model && (this.state.settings.mode === 'local' || apiKey));
    const imageModel = this.state.settings.imageModel.trim();
    if (
      (task.mediaConsent?.photos && !this.state.settings.visionModel.trim()) ||
      (task.mediaConsent?.audio && !this.state.settings.asrModel.trim())
    )
      throw new RequestError('LOCAL_EXECUTION_UNAVAILABLE');
    return {
      estimatedMicros: 0,
      disclosure: await directDisclosure(this.state.settings, configured),
      serviceUrl: this.state.settings.apiUrl,
      model,
      configured,
      breakdown: { draftMicros: 0, visionMicros: 0, asrMicros: 0, totalMicros: 0 },
      capabilities: {
        vision: Boolean(this.state.settings.visionModel.trim()),
        asr: Boolean(this.state.settings.asrModel.trim()),
        visionModel: this.state.settings.visionModel.trim(),
        asrModel: this.state.settings.asrModel.trim(),
        image: Boolean(imageModel && this.state.settings.visionModel.trim() && configured),
        imageModel,
      },
    };
  }

  private async requestEstimate(task: Task): Promise<Estimate> {
    if (this.state.settings.mode !== 'platform') return this.directEstimate(task);
    const serviceUrl = this.state.settings.apiUrl;
    const estimate = await this.request<Estimate>(
      '/v1/estimate',
      {
        method: 'POST',
        body: JSON.stringify(toEstimateRequest(task)),
      },
      serviceUrl,
    );
    // The destination comes from this client, never from the service's JSON response.
    return { ...estimate, serviceUrl };
  }

  async configureAutomation(
    policyInput: AutomationPolicy,
    authorization?: {
      serviceUrl: string;
      disclosureRevision: string;
      monthlyBudgetMicros: number;
    },
  ): Promise<void> {
    const policy = automationPolicySchema.parse(policyInput);
    if (policy.schedule !== 'manual') {
      if (!authorization) throw new RequestError('DISCLOSURE_REQUIRED');
      const disclosure = await this.serverDisclosure(authorization.serviceUrl);
      if (disclosure.revision !== authorization.disclosureRevision)
        throw new RequestError('DISCLOSURE_CHANGED');
    }
    const now = new Date().toISOString();
    await this.update((library) => {
      if (
        policy.schedule !== 'manual' &&
        (!authorization ||
          authorization.serviceUrl !== library.settings.apiUrl ||
          authorization.monthlyBudgetMicros !== library.settings.monthlyBudgetMicros ||
          library.settings.monthlyBudgetMicros === 0 ||
          library.settings.mode !== 'platform')
      )
        throw new RequestError('SERVICE_CHANGED');
      const cancelled = library.jobs.filter(
        (job) => job.automatic && ['queued', 'running'].includes(job.status),
      );
      return {
        ...library,
        jobs: library.jobs.map((job) =>
          cancelled.includes(job) ? { ...job, status: 'cancelled' as const } : job,
        ),
        jobTombstones: [
          ...library.jobTombstones,
          ...cancelled
            .filter((job) => !library.jobTombstones.some((item) => item.id === job.id))
            .map((job) => ({
              id: job.id,
              serviceUrl: job.serviceUrl ?? library.settings.apiUrl,
              createdAt: now,
            })),
        ],
        automationStatus: undefined,
        settings: {
          ...library.settings,
          automationPolicy: policy,
          automation: policy.schedule !== 'manual',
          automationGrant:
            policy.schedule === 'manual'
              ? undefined
              : {
                  id: newId(),
                  serviceUrl: authorization!.serviceUrl,
                  disclosureRevision: authorization!.disclosureRevision,
                  monthlyBudgetMicros: authorization!.monthlyBudgetMicros,
                  policy,
                  authorizedAt: now,
                },
        },
      };
    });
    void this.syncDeletes();
  }

  async runAutomation(execution: AutomationExecution, now = new Date()): Promise<void> {
    if (this.automating) return;
    this.automating = true;
    let queued = 0;
    let budgetWarning = false;
    const status = async (reason: AutomationReason) => {
      await this.update((library) => ({
        ...library,
        automationStatus: {
          checkedAt: new Date().toISOString(),
          reason: automationAuthorization(library) ?? reason,
          queued,
          budgetWarning,
        },
      }));
    };
    try {
      await this.refreshFromVault();
      const reason = automationAuthorization(this.state);
      if (reason) {
        if (this.state.automationStatus?.reason !== reason) await status(reason);
        return;
      }
      const grant = this.state.settings.automationGrant!;
      const policy = this.state.settings.automationPolicy;
      const conditions = automationConditions(policy, await execution.environment());
      if (conditions) {
        await status(conditions);
        return;
      }
      const windowKey = automationWindow(policy, now).key;
      const initialUsage = await this.serverUsage();
      const initialMonth = initialUsage.months[new Date().toISOString().slice(0, 7)] ?? {
        reserved: 0,
        spent: 0,
      };
      const atBudget = initialMonth.reserved + initialMonth.spent >= grant.monthlyBudgetMicros;
      budgetWarning = initialMonth.reserved + initialMonth.spent >= grant.monthlyBudgetMicros * 0.8;
      const pending = this.state.jobs.filter(
        (job) => job.automatic?.grantId === grant.id && ['queued', 'running'].includes(job.status),
      );
      for (const job of pending) {
        if (execution.stopped || Date.now() >= execution.deadline) break;
        await this.runJob(job.id, atBudget, execution);
        const live = this.state.jobs.find((item) => item.id === job.id);
        if (live?.errorCode === 'DISCLOSURE_CHANGED') {
          await status('disclosure');
          return;
        }
        if (live?.status === 'failed') {
          await status('error');
          return;
        }
      }
      if (atBudget) {
        await status('budget');
        return;
      }
      for (let count = 0; count < policy.maxPagesPerWindow; count++) {
        if (execution.stopped || Date.now() >= execution.deadline) {
          await status('deferred');
          return;
        }
        await this.refreshFromVault();
        if (automationAuthorization(this.state) || this.state.settings.automationGrant?.id !== grant.id) {
          await status('authorization');
          return;
        }
        const waiting = automationConditions(policy, await execution.environment());
        if (waiting) {
          await status(waiting);
          return;
        }
        const used = this.state.jobs.filter(
          (job) => job.automatic?.grantId === grant.id && job.automatic.windowKey === windowKey,
        ).length;
        if (used >= policy.maxPagesPerWindow) break;
        const page = [...this.state.pages]
          .sort((a, b) => a.date.localeCompare(b.date))
          .find((item) => automaticPageEligible(this.state, item, now));
        if (!page) break;
        const usage = await this.serverUsage();
        const month = usage.months[new Date().toISOString().slice(0, 7)] ?? { reserved: 0, spent: 0 };
        const committed = month.reserved + month.spent;
        budgetWarning = committed >= grant.monthlyBudgetMicros * 0.8;
        if (committed >= grant.monthlyBudgetMicros) {
          await status('budget');
          return;
        }
        const estimate = await this.estimate(page.id, policy.mediaConsent);
        if (!estimate.configured) {
          await status('service');
          return;
        }
        if (estimate.disclosure?.revision !== grant.disclosureRevision) {
          await status('disclosure');
          return;
        }
        if (
          !Number.isSafeInteger(estimate.estimatedMicros) ||
          estimate.estimatedMicros < 0 ||
          estimate.estimatedMicros > policy.perTaskMaxMicros
        ) {
          await status('estimate');
          return;
        }
        if (committed + estimate.estimatedMicros > grant.monthlyBudgetMicros) {
          await status('budget');
          return;
        }
        const jobId = await this.enqueueDraft(
          page.id,
          {
            mediaConsent: policy.mediaConsent,
            authorizedMaxMicros: estimate.estimatedMicros,
            authorizedDisclosure: grant.disclosureRevision,
            authorizedServiceUrl: grant.serviceUrl,
          },
          { grantId: grant.id, windowKey, expectedRevision: page.revision, now },
        );
        queued++;
        budgetWarning ||= committed + estimate.estimatedMicros >= grant.monthlyBudgetMicros * 0.8;
        await this.runJob(jobId, false, execution);
        const job = this.state.jobs.find((item) => item.id === jobId);
        if (job?.errorCode === 'BUDGET_EXCEEDED') {
          await status('budget');
          return;
        }
        if (job?.errorCode === 'DISCLOSURE_CHANGED') {
          await status('disclosure');
          return;
        }
        if (job?.status === 'failed') {
          await status('error');
          return;
        }
      }
      await status(
        this.state.jobs.some(
          (job) => job.automatic?.grantId === grant.id && ['queued', 'running'].includes(job.status),
        )
          ? 'working'
          : 'idle',
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'VAULT_WRITE_CONFLICT') return;
      await status(error instanceof RequestError && error.code === 'OFFLINE' ? 'offline' : 'error').catch(
        () => {},
      ); // The next OS/foreground wake retries the same durable job, never a new ID.
    } finally {
      this.automating = false;
    }
  }

  async queueDraft(pageId: string, options?: DraftAuthorization): Promise<void> {
    const id = await this.enqueueDraft(pageId, options);
    void this.runJob(id);
  }

  private async enqueueDraft(
    pageId: string,
    options?: DraftAuthorization,
    automatic?: Job['automatic'] & { expectedRevision: number; now: Date },
  ): Promise<string> {
    if (!options?.authorizedDisclosure || !options.authorizedServiceUrl)
      throw new RequestError('DISCLOSURE_REQUIRED');
    let queued: Job | undefined;
    await this.update((library) => {
      if (options.authorizedServiceUrl !== library.settings.apiUrl) throw new RequestError('SERVICE_CHANGED');
      if (library.settings.aiPaused) throw new RequestError('AI_PAUSED');
      const page = library.pages.find((item) => item.id === pageId);
      if (!page || page.status === 'locked') throw new Error('PAGE_LOCKED');
      if (automatic) {
        if (
          automationAuthorization(library) ||
          library.settings.automationGrant?.id !== automatic.grantId ||
          page.revision !== automatic.expectedRevision ||
          !automaticPageEligible(library, page, automatic.now)
        )
          throw new RequestError('AUTOMATION_DEFERRED');
        const count = library.jobs.filter(
          (job) =>
            job.automatic?.grantId === automatic.grantId && job.automatic.windowKey === automatic.windowKey,
        ).length;
        if (count >= library.settings.automationPolicy.maxPagesPerWindow)
          throw new RequestError('AUTOMATION_DEFERRED');
      }
      const pending = library.jobs.find(
        (item) =>
          (!item.kind || item.kind === 'diary') &&
          item.pageId === pageId &&
          ['queued', 'running'].includes(item.status),
      );
      if (pending) {
        if (!automatic && pending.automatic) throw new RequestError('AUTOMATION_PENDING');
        queued = pending;
        return library;
      }
      const evidence = library.evidence.filter((item) => page.evidenceIds.includes(item.id));
      queued = {
        id: newId(),
        pageId,
        date: page.date,
        evidenceIds: page.evidenceIds,
        inputRevision: page.revision,
        fingerprint: evidenceFingerprint(evidence),
        executionLocation: executionLocationForMode(library.settings.mode),
        status: 'queued',
        createdAt: new Date().toISOString(),
        serviceUrl: library.settings.apiUrl,
        ...options,
        ...(automatic ? { automatic: { grantId: automatic.grantId, windowKey: automatic.windowKey } } : {}),
      };
      return { ...library, jobs: [...library.jobs, queued] };
    });
    return queued!.id;
  }

  async runPending(jobId?: string): Promise<void> {
    if (this.state.settings.aiPaused) return;
    try {
      await this.request('/v1/settings', { method: 'PATCH', body: JSON.stringify({ paused: false }) });
    } catch {
      return;
    }
    await Promise.all(
      this.state.jobs
        .filter(
          (job) =>
            !job.automatic && (!jobId || job.id === jobId) && ['queued', 'running'].includes(job.status),
        )
        .map((job) => this.runJob(job.id)),
    );
  }

  private portraitTask(
    month: string,
    id: string,
    authorizedMaxMicros?: number,
    batch?: { planId: string; index: number; total: number; evidenceIds: string[] },
  ): PortraitTask {
    const monthEvidence = this.state.evidence.filter((source) => source.occurredOn.startsWith(`${month}-`));
    const evidence = batch
      ? monthEvidence.filter((source) => batch.evidenceIds.includes(source.id))
      : monthEvidence;
    if (batch && evidence.length !== new Set(batch.evidenceIds).size) throw new RequestError('STALE_RESULT');
    const enrichments = this.state.enrichments.filter((item) =>
      evidence.some((source) => source.id === item.evidenceId),
    );
    const size =
      evidence.reduce((total, source) => total + source.text.length, 0) +
      enrichments.reduce(
        (total, item) => total + (item.transcript?.length ?? 0) + (item.observation?.length ?? 0),
        0,
      );
    if (!evidence.length) throw new RequestError('NEEDS_WORDS_OR_ENRICHMENT');
    if (evidence.length > 500 || size > 250000) throw new RequestError('PORTRAIT_INPUT_TOO_LARGE');
    return {
      kind: 'portrait',
      id,
      month,
      ...(batch ? { batch: { planId: batch.planId, index: batch.index, total: batch.total } } : {}),
      evidence: evidence.map(({ assetId, mimeType, originalName, durationMs, ...source }) => source),
      enrichments,
      feedback: this.state.portraits.flatMap((item) => item.feedback).slice(-100),
      assets: [],
      mediaConsent: { photos: false, audio: false },
      allowImagination: false,
      monthlyBudgetMicros: this.state.settings.monthlyBudgetMicros,
      authorizedMaxMicros,
    };
  }

  /** Plan an oversized month for a future multi-pass portrait run. The current
   * single-job executor still rejects multi-chunk months until claim merging
   * and full-month citation revalidation are implemented. */
  portraitChunks(
    month: string,
    options: { maxEvidence?: number; maxCharacters?: number } = {},
  ): PortraitChunk[] {
    const evidence = this.state.evidence.filter((source) => source.occurredOn.startsWith(`${month}-`));
    if (!evidence.length) throw new RequestError('NEEDS_WORDS_OR_ENRICHMENT');
    return planPortraitChunks(
      evidence,
      this.state.enrichments.filter((item) => evidence.some((source) => source.id === item.evidenceId)),
      options,
    );
  }

  /** Persist a reviewable batch plan before any model calls are made. */
  async planPortraitBatches(
    month: string,
    options: { maxEvidence?: number; maxCharacters?: number } = {},
  ): Promise<PortraitChunk[]> {
    const chunks = this.portraitChunks(month, options);
    const now = new Date().toISOString();
    const planId = newId();
    await this.update((library) => {
      const portrait = library.portraits.find((item) => item.month === month) ?? emptyPortrait(month);
      const batches: PortraitBatch[] = chunks.map((chunk) => ({
        ...chunk,
        id: `portrait-batch-${newId()}`,
        planId,
        status: 'planned',
        createdAt: now,
      }));
      const next = { ...portrait, revision: portrait.revision + 1, batches };
      return {
        ...library,
        portraits: [...library.portraits.filter((item) => item.month !== month), next],
      };
    });
    return chunks;
  }

  /**
   * Merge independently reviewed batch drafts into one full-month portrait.
   * Each part is citation-scoped before the merge, then the merged draft is
   * revalidated against every source in the month before it becomes a normal
   * unreviewed portrait version. This is intentionally local: callers can
   * run/inspect batches one at a time and only commit the combined result once
   * all parts are available.
   */
  async mergePortraitBatches(
    month: string,
    parts: PortraitDraftPart[],
    options: { title?: string; maxClaims?: number } = {},
  ): Promise<string> {
    let versionId = '';
    await this.update((library) => {
      const portrait = library.portraits.find((item) => item.month === month) ?? emptyPortrait(month);
      const evidence = library.evidence.filter((source) => source.occurredOn.startsWith(`${month}-`));
      if (!evidence.length) throw new RequestError('NEEDS_WORDS_OR_ENRICHMENT');
      const enrichments = library.enrichments.filter((item) =>
        evidence.some((source) => source.id === item.evidenceId),
      );
      const merged = mergePortraitDrafts(
        parts,
        evidence,
        enrichments,
        library.portraits.flatMap((item) => item.feedback).slice(-100),
        options,
      );
      const jobId = `portrait-batches-${newId()}`;
      versionId = `${jobId}-portrait`;
      const job: Job = {
        id: jobId,
        kind: 'portrait',
        portraitMonth: month,
        date: `${month}-01`,
        evidenceIds: evidence.map((source) => source.id),
        inputRevision: portrait.revision,
        fingerprint: portraitFingerprint(library, month),
        executionLocation: 'local-runner',
        status: 'completed',
        serviceUrl: library.settings.apiUrl,
        createdAt: new Date().toISOString(),
      };
      const base = library.portraits.some((item) => item.month === month)
        ? library
        : { ...library, portraits: [...library.portraits, portrait] };
      const applied = applyPortrait(base, job, merged, 'portrait-batches', new Date().toISOString());
      return {
        ...applied,
        portraits: applied.portraits.map((item) =>
          item.month === month
            ? {
                ...item,
                batches: item.batches.map((batch) => ({ ...batch, status: 'needs-review' as const })),
              }
            : item,
        ),
      };
    });
    return versionId;
  }

  /** Merge all completed drafts from one queued server batch plan. */
  async mergePortraitBatchPlan(month: string, planId: string): Promise<string> {
    const portrait = this.state.portraits.find((item) => item.month === month);
    const batches = portrait?.batches.filter((item) => (item.planId ?? item.id) === planId) ?? [];
    if (!batches.length || batches.some((item) => !item.draft))
      throw new RequestError('PORTRAIT_BATCH_PENDING');
    return this.mergePortraitBatches(
      month,
      batches.map((item) => ({ draft: item.draft!, evidenceIds: item.evidenceIds })),
    );
  }

  async estimatePortrait(month: string): Promise<Estimate> {
    return this.requestEstimate(this.portraitTask(month, 'estimate'));
  }

  async queuePortrait(
    month: string,
    authorizedMaxMicros: number,
    authorizedDisclosure?: string,
    authorizedServiceUrl?: string,
  ): Promise<void> {
    if (!authorizedDisclosure || !authorizedServiceUrl) throw new RequestError('DISCLOSURE_REQUIRED');
    this.portraitTask(month, 'validate', authorizedMaxMicros);
    let queued: Job | undefined;
    await this.update((library) => {
      if (authorizedServiceUrl !== library.settings.apiUrl) throw new RequestError('SERVICE_CHANGED');
      if (library.settings.aiPaused) throw new RequestError('AI_PAUSED');
      const pending = library.jobs.find(
        (item) =>
          item.kind === 'portrait' &&
          item.portraitMonth === month &&
          ['queued', 'running'].includes(item.status),
      );
      if (pending) {
        queued = pending;
        return library;
      }
      const portrait = library.portraits.find((item) => item.month === month) ?? emptyPortrait(month);
      const evidence = library.evidence.filter((source) => source.occurredOn.startsWith(`${month}-`));
      queued = {
        id: newId(),
        kind: 'portrait',
        portraitMonth: month,
        date: `${month}-01`,
        evidenceIds: evidence.map((source) => source.id),
        inputRevision: portrait.revision,
        fingerprint: portraitFingerprint(library, month),
        executionLocation: executionLocationForMode(library.settings.mode),
        status: 'queued',
        createdAt: new Date().toISOString(),
        serviceUrl: library.settings.apiUrl,
        authorizedMaxMicros,
        authorizedDisclosure,
      };
      return {
        ...library,
        portraits: [...library.portraits.filter((item) => item.month !== month), portrait],
        jobs: [...library.jobs, queued],
      };
    });
    if (queued) void this.runJob(queued.id);
  }

  /** Queue one independent server job per persisted portrait batch. Results stay
   * on their batch until the caller explicitly merges them, so parallel jobs
   * never race on the portrait revision or silently publish a partial version.
   */
  async queuePortraitBatches(
    month: string,
    authorizedMaxMicros: number,
    authorizedDisclosure?: string,
    authorizedServiceUrl?: string,
  ): Promise<void> {
    if (!authorizedDisclosure || !authorizedServiceUrl) throw new RequestError('DISCLOSURE_REQUIRED');
    if (authorizedServiceUrl !== this.state.settings.apiUrl) throw new RequestError('SERVICE_CHANGED');
    if (this.state.settings.aiPaused) throw new RequestError('AI_PAUSED');
    let portrait = this.state.portraits.find((item) => item.month === month);
    if (!portrait?.batches.length) {
      await this.planPortraitBatches(month);
      portrait = this.state.portraits.find((item) => item.month === month);
    }
    if (!portrait?.batches.length) throw new RequestError('NEEDS_WORDS_OR_ENRICHMENT');
    const planId = portrait.batches[0]!.planId ?? portrait.batches[0]!.id;
    const batches = portrait.batches.filter((batch) => (batch.planId ?? planId) === planId);
    const pending = this.state.jobs.some(
      (job) =>
        job.kind === 'portrait' &&
        job.portraitMonth === month &&
        job.portraitBatch?.planId === planId &&
        ['queued', 'running'].includes(job.status),
    );
    if (pending) return;
    const now = new Date().toISOString();
    const jobs: Job[] = batches.map((batch) => ({
      id: newId(),
      kind: 'portrait',
      portraitMonth: month,
      portraitBatch: { planId, index: batch.index, total: batch.total },
      date: `${month}-01`,
      evidenceIds: batch.evidenceIds,
      inputRevision: portrait!.revision,
      fingerprint: portraitFingerprint(this.state, month),
      executionLocation: executionLocationForMode(this.state.settings.mode),
      status: 'queued',
      createdAt: now,
      serviceUrl: authorizedServiceUrl,
      authorizedMaxMicros,
      authorizedDisclosure,
    }));
    await this.update((library) => ({
      ...library,
      jobs: [...library.jobs, ...jobs],
      portraits: library.portraits.map((item) =>
        item.month !== month
          ? item
          : {
              ...item,
              batches: item.batches.map((batch) =>
                (batch.planId ?? planId) === planId
                  ? {
                      ...batch,
                      planId,
                      jobId: jobs.find((job) => job.portraitBatch?.index === batch.index)?.id,
                    }
                  : batch,
              ),
            },
      ),
    }));
    for (const job of jobs) void this.runJob(job.id);
  }

  async reviewPortrait(
    month: string,
    versionId: string,
    claimId: string,
    review: 'accepted' | 'rejected',
    reason = '',
  ): Promise<void> {
    await this.update((library) => ({
      ...library,
      portraits: library.portraits.map((portrait) => {
        if (portrait.month !== month || portrait.currentVersionId !== versionId) return portrait;
        const version = portrait.versions.find((item) => item.id === versionId);
        const claim = [...(version?.real ?? []), ...(version?.imagined ?? [])].find(
          (item) => item.id === claimId,
        );
        if (!claim || claim.review === review) return portrait;
        const change = <T extends PortraitClaim>(items: T[]) =>
          items.map((item) => (item.id === claimId ? { ...item, review } : item));
        const versions = portrait.versions.map((item) =>
          item.id === versionId
            ? { ...item, real: change(item.real), imagined: change(item.imagined) }
            : item,
        );
        const current = versions.find((item) => item.id === versionId);
        const allReviewed = current
          ? [...current.real, ...current.imagined].every((item) => item.review !== 'unreviewed')
          : false;
        return {
          ...portrait,
          revision: portrait.revision + 1,
          feedback:
            review === 'rejected'
              ? [
                  ...portrait.feedback,
                  {
                    id: newId(),
                    text: claim.text,
                    reason: reason.trim(),
                    sourceIds: [...new Set(claim.citations.map((citation) => citation.evidenceId))],
                    createdAt: new Date().toISOString(),
                  },
                ]
              : portrait.feedback,
          versions,
          batches: portrait.batches.map((batch) => ({
            ...batch,
            status: allReviewed ? ('reviewed' as const) : ('needs-review' as const),
          })),
        };
      }),
    }));
  }

  async savePortraitNote(month: string, text: string): Promise<void> {
    await this.update((library) => ({
      ...library,
      portraits: library.portraits.map((portrait) =>
        portrait.month === month ? { ...portrait, distanceNote: text.trim() } : portrait,
      ),
    }));
  }

  async removePortrait(month: string): Promise<void> {
    await this.update((library) => ({
      ...library,
      portraits: library.portraits.filter((item) => item.month !== month),
      jobs: library.jobs.map((job) =>
        job.kind === 'portrait' && job.portraitMonth === month ? { ...job, status: 'cancelled' } : job,
      ),
      jobTombstones: [
        ...library.jobTombstones,
        ...library.jobs
          .filter(
            (job) =>
              job.kind === 'portrait' &&
              job.portraitMonth === month &&
              !library.jobTombstones.some((deleted) => deleted.id === job.id),
          )
          .map((job) => ({
            id: job.id,
            serviceUrl: job.serviceUrl ?? library.settings.apiUrl,
            createdAt: new Date().toISOString(),
          })),
      ],
    }));
    void this.syncDeletes();
  }

  async prepareShare(pageId: string): Promise<string> {
    let id = '';
    await this.update((library) => {
      const page = library.pages.find((item) => item.id === pageId);
      if (!page) throw new Error('PAGE_MISSING');
      const existing = [...library.shares]
        .reverse()
        .find((item) => item.pageId === pageId && shareSourceCurrent(library, item));
      if (existing) {
        id = existing.id;
        return library;
      }
      id = newId();
      return {
        ...library,
        shares: [
          ...library.shares,
          newShare(page, id, new Date().toISOString(), library.settings.defaultReceiveLetters),
        ],
      };
    });
    return id;
  }

  async editShare(
    id: string,
    patch: Partial<
      Pick<ShareDocument, 'title' | 'text' | 'level' | 'privateTerms' | 'originalText' | 'receiveLetters'>
    >,
  ): Promise<void> {
    await this.update((library) => ({
      ...library,
      shares: library.shares.map((share) =>
        share.id === id
          ? {
              ...share,
              ...patch,
              ...((patch.level !== undefined && patch.level !== share.level) ||
              (patch.originalText !== undefined && patch.originalText !== share.originalText)
                ? { title: '', text: '', model: '' }
                : {}),
              revision: share.revision + 1,
              check: undefined,
              reviewedPrivacy: false,
            }
          : share,
      ),
    }));
  }

  async reviewShare(id: string, reviewedPrivacy: boolean): Promise<void> {
    await this.update((library) => ({
      ...library,
      shares: library.shares.map((share) => (share.id === id ? { ...share, reviewedPrivacy } : share)),
    }));
  }

  approvedShare(id: string) {
    return approvedShare(this.state, id);
  }

  private shareTask(
    id: string,
    jobId: string,
    operation: 'redact' | 'check',
    authorizedMaxMicros?: number,
  ): ShareTask {
    const share = this.state.shares.find((item) => item.id === id);
    if (!share || !shareSourceCurrent(this.state, share)) throw new RequestError('SHARE_STALE');
    if (!share.originalText.trim() || share.originalText.length > 12000)
      throw new RequestError('SHARE_INPUT_TOO_LARGE');
    if (operation === 'check' && (!share.title.trim() || !share.text.trim()))
      throw new RequestError('SHARE_REVIEW_REQUIRED');
    const evidence = this.state.evidence
      .filter((source) => share.evidenceIds.includes(source.id))
      .map(({ assetId, mimeType, originalName, durationMs, ...source }) => ({
        ...source,
        text: '' as const,
      }));
    return {
      kind: 'share',
      id: jobId,
      operation,
      level: share.level,
      sourceDocument: {
        title: share.originalTitle,
        text: share.originalText,
        fiction: share.sourceHasFiction,
      },
      candidate: { title: share.title, text: share.text },
      privateTerms: share.privateTerms,
      evidence,
      assets: [],
      enrichments: [],
      mediaConsent: { photos: false, audio: false },
      allowImagination: false,
      monthlyBudgetMicros: this.state.settings.monthlyBudgetMicros,
      authorizedMaxMicros,
    };
  }

  async estimateShare(id: string, operation: 'redact' | 'check'): Promise<Estimate> {
    return this.requestEstimate(this.shareTask(id, 'estimate', operation));
  }

  async queueShare(
    id: string,
    operation: 'redact' | 'check',
    authorizedMaxMicros: number,
    authorizedDisclosure?: string,
    authorizedServiceUrl?: string,
  ): Promise<void> {
    if (!authorizedDisclosure || !authorizedServiceUrl) throw new RequestError('DISCLOSURE_REQUIRED');
    this.shareTask(id, 'validate', operation, authorizedMaxMicros);
    let queued: Job | undefined;
    await this.update((library) => {
      if (authorizedServiceUrl !== library.settings.apiUrl) throw new RequestError('SERVICE_CHANGED');
      if (library.settings.aiPaused) throw new RequestError('AI_PAUSED');
      const share = library.shares.find((item) => item.id === id);
      if (!share || !shareSourceCurrent(library, share)) throw new RequestError('SHARE_STALE');
      const pending = library.jobs.find(
        (item) => item.shareId === id && ['queued', 'running'].includes(item.status),
      );
      if (pending) {
        queued = pending;
        return library;
      }
      const page = library.pages.find((item) => item.id === share.pageId)!;
      queued = {
        id: newId(),
        kind: 'share',
        shareId: id,
        shareOperation: operation,
        pageId: share.pageId,
        date: page.date,
        evidenceIds: share.evidenceIds,
        inputRevision: share.revision,
        fingerprint: shareFingerprint(share),
        executionLocation: executionLocationForMode(library.settings.mode),
        status: 'queued',
        serviceUrl: library.settings.apiUrl,
        authorizedMaxMicros,
        authorizedDisclosure,
        createdAt: new Date().toISOString(),
      };
      return { ...library, jobs: [...library.jobs, queued] };
    });
    if (queued) void this.runJob(queued.id);
  }

  async removeShare(id: string): Promise<void> {
    const removedAssets = this.state.illustrations
      .filter((art) => art.shareId === id && art.image)
      .map((art) => art.image!.assetId);
    await this.update(
      (library) => ({
        ...library,
        shares: library.shares.filter((item) => item.id !== id),
        illustrations: library.illustrations.filter((item) => item.shareId !== id),
        jobs: library.jobs.map((job) => (job.shareId === id ? { ...job, status: 'cancelled' } : job)),
        jobTombstones: [
          ...library.jobTombstones,
          ...library.jobs
            .filter((job) => job.shareId === id && !library.jobTombstones.some((item) => item.id === job.id))
            .map((job) => ({
              id: job.id,
              serviceUrl: job.serviceUrl ?? library.settings.apiUrl,
              createdAt: new Date().toISOString(),
            })),
        ],
      }),
      [],
      removedAssets,
    );
    void this.syncDeletes();
  }

  private makeIllustration(options: {
    pageId: string;
    fragment: string;
    style: IllustrationStyle;
    shareId?: string;
    sourceRevision: number;
    shareRevision?: number;
  }): Illustration {
    const page = this.state.pages.find((item) => item.id === options.pageId);
    const share = this.state.shares.find((item) => item.id === options.shareId);
    if (
      !page ||
      page.revision !== options.sourceRevision ||
      (options.shareId &&
        (!share || share.revision !== options.shareRevision || !shareSourceCurrent(this.state, share)))
    )
      throw new RequestError('STALE_RESULT');
    if (share) approvedShare(this.state, share.id);
    const fragment = options.fragment.trim();
    if (
      !fragment ||
      fragment.length > 2000 ||
      !(share ? `${share.title}\n${share.text}` : pageShareText(page)).includes(fragment)
    )
      throw new RequestError('INVALID_INPUT');
    return {
      id: newId(),
      pageId: page.id,
      sourceVersionId: currentVersion(page).id,
      sourceRevision: page.revision,
      evidenceIds: page.evidenceIds,
      shareId: share?.id,
      shareRevision: share?.revision,
      style: options.style,
      fragment,
      prompt: '',
      alt: '',
      model: '',
      serverValidated: false,
      reviewed: false,
      createdAt: new Date().toISOString(),
    };
  }

  private illustrationTask(art: Illustration, authorizedMaxMicros?: number): IllustrationTask {
    if (!illustrationCurrent(this.state, art)) throw new RequestError('STALE_RESULT');
    const share = this.state.shares.find((item) => item.id === art.shareId);
    return {
      kind: 'illustration',
      id: art.id,
      style: art.style,
      fragment: art.fragment,
      shareLevel: share?.level,
      privateTerms: share?.privateTerms ?? [],
      evidence: this.state.evidence
        .filter((item) => art.evidenceIds.includes(item.id))
        .map(({ assetId, mimeType, originalName, durationMs, ...source }) => ({
          ...source,
          text: '' as const,
        })),
      enrichments: [],
      assets: [],
      mediaConsent: { photos: false, audio: false },
      allowImagination: false,
      monthlyBudgetMicros: this.state.settings.monthlyBudgetMicros,
      authorizedMaxMicros,
    };
  }

  async estimateIllustration(options: Parameters<BookController['makeIllustration']>[0]): Promise<Estimate> {
    const art = this.makeIllustration(options);
    return this.requestEstimate(this.illustrationTask(art));
  }

  async queueIllustration(
    options: Parameters<BookController['makeIllustration']>[0],
    authorizedMaxMicros: number,
    authorizedDisclosure?: string,
    authorizedServiceUrl?: string,
  ): Promise<void> {
    if (!authorizedDisclosure || !authorizedServiceUrl) throw new RequestError('DISCLOSURE_REQUIRED');
    let id = '';
    await this.update((library) => {
      if (authorizedServiceUrl !== library.settings.apiUrl) throw new RequestError('SERVICE_CHANGED');
      if (library.settings.aiPaused) throw new RequestError('AI_PAUSED');
      const art = this.makeIllustration(options);
      const page = library.pages.find((item) => item.id === art.pageId)!;
      if (
        library.jobs.some(
          (job) =>
            job.kind === 'illustration' &&
            job.pageId === page.id &&
            ['queued', 'running'].includes(job.status),
        )
      )
        throw new RequestError('IMAGE_PENDING');
      id = art.id;
      const job: Job = {
        id,
        kind: 'illustration',
        illustrationId: art.id,
        pageId: page.id,
        shareId: art.shareId,
        date: page.date,
        evidenceIds: art.evidenceIds,
        inputRevision: art.sourceRevision,
        fingerprint: illustrationFingerprint(art),
        executionLocation: executionLocationForMode(library.settings.mode),
        status: 'queued',
        serviceUrl: library.settings.apiUrl,
        authorizedMaxMicros,
        authorizedDisclosure,
        createdAt: art.createdAt,
      };
      return { ...library, illustrations: [...library.illustrations, art], jobs: [...library.jobs, job] };
    });
    void this.runJob(id);
  }

  async reviewIllustration(id: string, reviewed: boolean): Promise<void> {
    await this.update((library) => ({
      ...library,
      illustrations: library.illustrations.map((art) => (art.id === id ? { ...art, reviewed } : art)),
    }));
  }

  private checkedShareIllustration(shareId: string, artId: string): Illustration {
    approvedShare(this.state, shareId);
    const art = this.state.illustrations.find((item) => item.id === artId);
    const share = this.state.shares.find((item) => item.id === shareId)!;
    if (
      !art ||
      art.shareId !== shareId ||
      !art.image ||
      !art.serverValidated ||
      !art.reviewed ||
      !art.review ||
      !illustrationReviewPasses(art.review, share.level) ||
      !illustrationCurrent(this.state, art)
    )
      throw new RequestError('IMAGE_REVIEW_REQUIRED');
    return art;
  }

  async shareIllustration(shareId: string, artId: string): Promise<ShareIllustrationPayload> {
    const art = this.checkedShareIllustration(shareId, artId);
    const bytes = await this.vault.readAsset(art.image!.assetId);
    if (!bytes || (await checksumText(bytes)) !== art.image!.checksum)
      throw new RequestError('MEDIA_CHECKSUM_MISMATCH');
    const current = this.checkedShareIllustration(shareId, artId);
    if (current.image!.checksum !== art.image!.checksum || current.image!.assetId !== art.image!.assetId)
      throw new RequestError('STALE_RESULT');
    return { id: art.id, checksum: art.image!.checksum, base64: bytes, label: 'AI 插画 / 非实拍' };
  }

  async removeIllustration(id: string): Promise<void> {
    const art = this.state.illustrations.find((item) => item.id === id);
    await this.update(
      (library) => ({
        ...library,
        illustrations: library.illustrations.filter((item) => item.id !== id),
        jobs: library.jobs.map((job) => (job.illustrationId === id ? { ...job, status: 'cancelled' } : job)),
        jobTombstones: [
          ...library.jobTombstones,
          ...library.jobs
            .filter(
              (job) => job.illustrationId === id && !library.jobTombstones.some((item) => item.id === job.id),
            )
            .map((job) => ({
              id: job.id,
              serviceUrl: job.serviceUrl ?? library.settings.apiUrl,
              createdAt: new Date().toISOString(),
            })),
        ],
      }),
      [],
      art?.image ? [art.image.assetId] : [],
    );
    void this.syncDeletes();
  }

  async recoverPending(options: { includeAutomatic?: boolean } = {}): Promise<void> {
    // Reading an already authorized task never uploads sources, unpauses AI or creates a new task.
    await Promise.all(
      this.state.jobs
        .filter(
          (job) =>
            (options.includeAutomatic !== false || !job.automatic) &&
            ['queued', 'running'].includes(job.status),
        )
        .map((job) => this.runJob(job.id, true)),
    );
  }

  async retry(jobId: string): Promise<void> {
    // Reuse the same identifier so a lost HTTP response never creates a second billable task.
    await this.update((library) => ({
      ...library,
      jobs: library.jobs.map((job) =>
        job.id === jobId && !['completed', 'cancelled', 'stale'].includes(job.status)
          ? { ...job, status: 'queued', errorCode: undefined }
          : job,
      ),
    }));
    void this.runJob(jobId);
  }

  private checkLive(job: Job): void {
    const live = this.state.jobs.find((item) => item.id === job.id);
    if (!live || live.status === 'cancelled') throw new RequestError('TASK_CANCELLED');
    if (['completed', 'stale'].includes(live.status)) throw new RequestError('TASK_FINISHED');
    if (this.state.settings.aiPaused) throw new RequestError('AI_PAUSED');
    if (
      job.automatic &&
      (automationAuthorization(this.state) ||
        this.state.settings.automationGrant?.id !== job.automatic.grantId)
    )
      throw new RequestError('AUTOMATION_DEFERRED');
    if (job.serviceUrl && job.serviceUrl.replace(/\/$/, '') !== this.state.settings.apiUrl.replace(/\/$/, ''))
      throw new RequestError('SERVICE_CHANGED');
    if (job.kind === 'illustration') {
      const art = this.state.illustrations.find((item) => item.id === job.illustrationId);
      if (!art || !illustrationCurrent(this.state, art) || illustrationFingerprint(art) !== job.fingerprint)
        throw new RequestError('STALE_RESULT');
    } else if (job.kind === 'share') {
      const share = this.state.shares.find((item) => item.id === job.shareId);
      if (
        !share ||
        share.revision !== job.inputRevision ||
        shareFingerprint(share) !== job.fingerprint ||
        !shareSourceCurrent(this.state, share)
      )
        throw new RequestError('STALE_RESULT');
    } else if (job.kind === 'portrait') {
      const portrait = this.state.portraits.find((item) => item.month === job.portraitMonth);
      if (
        !portrait ||
        portrait.revision !== job.inputRevision ||
        portraitFingerprint(this.state, portrait.month) !== job.fingerprint
      )
        throw new RequestError('STALE_RESULT');
    } else {
      const page = this.state.pages.find((item) => item.id === job.pageId);
      if (!page || page.revision !== job.inputRevision) throw new RequestError('STALE_RESULT');
    }
  }

  private async checkpoint(job: Job, execution?: AutomationExecution): Promise<void> {
    if (execution && (execution.stopped || Date.now() >= execution.deadline))
      throw new RequestError('AUTOMATION_DEFERRED');
    await this.refreshFromVault();
    this.checkLive(job);
    if (job.automatic) {
      if (
        !execution ||
        automationConditions(this.state.settings.automationPolicy, await execution.environment())
      )
        throw new RequestError('AUTOMATION_DEFERRED');
    }
  }

  private async uploadForJob(job: Job, task: DraftTask, execution?: AutomationExecution): Promise<void> {
    const selected = task.evidence.filter((source) => {
      const allowed =
        source.type === 'photo'
          ? task.mediaConsent?.photos
          : source.type === 'voice'
            ? task.mediaConsent?.audio
            : false;
      return (
        allowed &&
        !task.enrichments.some(
          (item) =>
            item.evidenceId === source.id && (source.type === 'photo' ? item.observation : item.transcript),
        )
      );
    });
    for (let assetIndex = 0; assetIndex < selected.length; assetIndex++) {
      await this.checkpoint(job, execution);
      const source = selected[assetIndex]!;
      const encoded = source.assetId ? await this.vault.readAsset(source.assetId) : null;
      if (!encoded || !source.assetId || !source.mimeType) throw new RequestError('MEDIA_UPLOAD_INCOMPLETE');
      let upload = await this.request<UploadStatus>(
        '/v1/uploads',
        {
          method: 'POST',
          body: JSON.stringify({
            id: source.assetId,
            evidenceId: source.id,
            mimeType: source.mimeType,
            encodedLength: encoded.length,
            checksum: await checksumText(encoded),
          }),
        },
        job.serviceUrl,
      );
      const parts = Math.ceil(encoded.length / MEDIA_PART_SIZE);
      for (let index = 0; index < parts && !upload.complete; index++) {
        await this.checkpoint(job, execution);
        if (!upload.completedParts.includes(index))
          upload = await this.request<UploadStatus>(
            `/v1/uploads/${encodeURIComponent(source.assetId)}/parts/${index}`,
            {
              method: 'PUT',
              body: JSON.stringify({
                base64: encoded.slice(index * MEDIA_PART_SIZE, (index + 1) * MEDIA_PART_SIZE),
              }),
            },
            job.serviceUrl,
          );
        await this.update((library) => ({
          ...library,
          jobs: library.jobs.map((item) =>
            item.id === job.id && item.status !== 'cancelled'
              ? {
                  ...item,
                  phase: 'uploading',
                  uploadProgress: (assetIndex + (index + 1) / parts) / selected.length,
                }
              : item,
          ),
        }));
      }
      await this.checkpoint(job, execution);
      if (!upload.complete)
        await this.request<UploadStatus>(
          `/v1/uploads/${encodeURIComponent(source.assetId)}/complete`,
          { method: 'POST', body: '{}' },
          job.serviceUrl,
        );
    }
  }

  private async recordProgress(jobId: string, result: ServerJob): Promise<void> {
    const fresh = (result.enrichments ?? [])
      .map((item) => enrichmentSchema.parse(item))
      .filter((item) => this.state.evidence.some((source) => source.id === item.evidenceId));
    const changed = fresh.some(
      (item) =>
        !this.state.enrichments.some(
          (old) => old.evidenceId === item.evidenceId && old.createdAt === item.createdAt,
        ),
    );
    const job = this.state.jobs.find((item) => item.id === jobId);
    const disclosure = result.disclosure ? modelDisclosureSchema.parse(result.disclosure) : undefined;
    const disclosureChanged = disclosure && JSON.stringify(disclosure) !== JSON.stringify(job?.disclosure);
    const billing = result.billing ? feeRecordSchema.parse(result.billing) : undefined;
    if (billing && billing.jobId !== jobId) throw new RequestError('INVALID_USAGE');
    const cached = this.state.billingLedgers
      .find((item) => !item.archived && item.serviceUrl === job?.serviceUrl)
      ?.records.find((item) => item.jobId === jobId);
    const billingChanged = billing && JSON.stringify(billing) !== JSON.stringify(cached);
    if (!changed && !disclosureChanged && !billingChanged && (!result.phase || job?.phase === result.phase))
      return;
    await this.update((library) => {
      const next = {
        ...library,
        enrichments: [
          ...library.enrichments.filter((old) => !fresh.some((item) => item.evidenceId === old.evidenceId)),
          ...fresh.filter((item) => library.evidence.some((source) => source.id === item.evidenceId)),
        ],
        jobs: library.jobs.map((item) =>
          item.id === jobId && item.status !== 'cancelled'
            ? { ...item, phase: result.phase ?? item.phase, disclosure: disclosure ?? item.disclosure }
            : item,
        ),
      };
      return billing && job?.serviceUrl ? cacheFeeRecord(next, job.serviceUrl, billing) : next;
    });
  }

  private async runDirectTask(job: Job, task: Task): Promise<ServerJob> {
    const endpoint = this.state.settings.endpoint.trim();
    const model = this.state.settings.model.trim();
    const visionModel = this.state.settings.visionModel.trim();
    const asrModel = this.state.settings.asrModel.trim();
    const imageModel = this.state.settings.imageModel.trim();
    const apiKey = (await this.vault.getSecret('model-api-key')) ?? '';
    if (!endpoint || !model || (this.state.settings.mode === 'byok' && !apiKey))
      throw new RequestError('MODEL_NOT_CONFIGURED');
    if (job.kind === 'illustration' && (!imageModel || !visionModel))
      throw new RequestError('LOCAL_EXECUTION_UNAVAILABLE');
    if ((task.mediaConsent?.photos && !visionModel) || (task.mediaConsent?.audio && !asrModel))
      throw new RequestError('LOCAL_EXECUTION_UNAVAILABLE');
    const config: ModelConfig = {
      baseUrl: endpoint.replace(/\/$/, ''),
      apiKey,
      model,
      visionModel: visionModel || undefined,
      asrModel: asrModel || undefined,
      asrBaseUrl: endpoint.replace(/\/$/, ''),
      asrApiKey: apiKey,
      imageBaseUrl: endpoint.replace(/\/$/, ''),
      imageApiKey: apiKey,
      imageModel: imageModel || undefined,
      imagePriceMicros: 0,
      imageResponseFormat: 'b64_json',
      inputPriceMicros: 0,
      outputPriceMicros: 0,
      visionInputPriceMicros: 0,
      visionOutputPriceMicros: 0,
      asrPriceMicrosPerMinute: 0,
    };
    try {
      const result = await generateTask(task, config, {
        assetFor: async (source) => {
          if (!source.assetId || !source.mimeType) throw new RequestError('MEDIA_UPLOAD_INCOMPLETE');
          const encoded = await this.vault.readAsset(source.assetId);
          if (!encoded) throw new RequestError('MEDIA_UPLOAD_INCOMPLETE');
          return assetSchema.parse({ id: source.assetId, mimeType: source.mimeType, base64: encoded });
        },
        prepareGeneratedImage: async ({ base64: encoded, url }) => {
          if (!encoded || url) throw new RequestError('LOCAL_EXECUTION_UNAVAILABLE');
          const dimensions = localPngDimensions(encoded);
          const checksum = await checksumText(encoded);
          const assetId = `art-${checksum.slice(0, 32)}`;
          const asset = assetSchema.parse({ id: assetId, mimeType: 'image/png', base64: encoded });
          const image = generatedImageSchema.parse({
            assetId,
            mimeType: 'image/png',
            checksum,
            ...dimensions,
          });
          this.directImageAssets.set(job.id, asset);
          return { image, asset };
        },
      });
      return {
        id: job.id,
        status: 'completed',
        result,
      };
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : 'MODEL_REQUEST_FAILED');
    }
  }

  private async runJob(jobId: string, recoveryOnly = false, execution?: AutomationExecution): Promise<void> {
    if (this.running.has(jobId) || (!recoveryOnly && this.state.settings.aiPaused)) return;
    const job = this.state.jobs.find((item) => item.id === jobId);
    const page = this.state.pages.find((item) => item.id === job?.pageId);
    if (
      !job ||
      (job.kind !== 'portrait' && !page) ||
      ['cancelled', 'completed', 'stale'].includes(job.status)
    )
      return;
    this.running.add(jobId);
    try {
      let task: Task | undefined;
      if (!recoveryOnly) {
        await this.checkpoint(job, execution);
        task =
          job.kind === 'illustration'
            ? this.illustrationTask(
                this.state.illustrations.find((item) => item.id === job.illustrationId)!,
                job.authorizedMaxMicros,
              )
            : job.kind === 'share'
              ? this.shareTask(job.shareId!, job.id, job.shareOperation!, job.authorizedMaxMicros)
              : job.kind === 'portrait'
                ? this.portraitTask(
                    job.portraitMonth!,
                    job.id,
                    job.authorizedMaxMicros,
                    job.portraitBatch ? { ...job.portraitBatch, evidenceIds: job.evidenceIds } : undefined,
                  )
                : this.task(page!, job.id, {
                    mediaConsent: job.mediaConsent,
                    authorizedMaxMicros: job.authorizedMaxMicros,
                  });
        task.authorizedDisclosure = job.authorizedDisclosure;
        if (
          job.kind !== 'portrait' &&
          job.kind !== 'share' &&
          job.kind !== 'illustration' &&
          (job.inputRevision !== page!.revision || job.fingerprint !== evidenceFingerprint(task.evidence))
        )
          throw new RequestError('STALE_RESULT');
      }
      let result: ServerJob;
      if (!recoveryOnly && this.state.settings.mode !== 'platform') {
        result = await this.runDirectTask(job, task!);
      } else
        try {
          result = await this.request<ServerJob>(
            `/v1/jobs/${encodeURIComponent(job.id)}`,
            {},
            job.serviceUrl,
          );
        } catch (error) {
          if (!(error instanceof RequestError) || error.code !== 'JOB_NOT_FOUND') throw error;
          if (recoveryOnly || !task) return;
          if (job.automatic) {
            const usage = await this.serverUsage();
            const month = usage.months[new Date().toISOString().slice(0, 7)] ?? { reserved: 0, spent: 0 };
            if (
              month.spent + month.reserved + (job.authorizedMaxMicros ?? Infinity) >
              this.state.settings.monthlyBudgetMicros
            )
              throw new RequestError('BUDGET_EXCEEDED');
          }
          if (!task.authorizedDisclosure) throw new RequestError('DISCLOSURE_REQUIRED');
          const disclosure = await this.serverDisclosure(job.serviceUrl);
          if (disclosure.revision !== task.authorizedDisclosure) throw new RequestError('DISCLOSURE_CHANGED');
          if (!task.kind || task.kind === 'diary') await this.uploadForJob(job, task, execution);
          await this.checkpoint(job, execution);
          result = await this.request<ServerJob>(
            '/v1/jobs',
            { method: 'POST', body: JSON.stringify(task) },
            job.serviceUrl,
          );
        }
      await this.update((library) => ({
        ...library,
        jobs: library.jobs.map((item) =>
          item.id === jobId && item.status !== 'cancelled'
            ? { ...item, status: 'running', errorCode: undefined }
            : item,
        ),
      }));
      await this.recordProgress(jobId, result);
      for (let count = 0; count < 600 && ['queued', 'running'].includes(result.status); count++) {
        if (execution && (execution.stopped || Date.now() + 1500 >= execution.deadline)) return;
        await new Promise((resolve) => setTimeout(resolve, Math.min(1000 + count * 50, 5000)));
        if (!recoveryOnly) await this.checkpoint(job, execution);
        const live = this.state.jobs.find((item) => item.id === jobId);
        if (!live || live.status === 'cancelled' || (!recoveryOnly && this.state.settings.aiPaused)) return;
        result = await this.request<ServerJob>(`/v1/jobs/${encodeURIComponent(jobId)}`, {}, job.serviceUrl);
        await this.recordProgress(jobId, result);
      }
      if (result.status === 'cancelled') {
        await this.update((library) => ({
          ...library,
          jobs: library.jobs.map((item) => (item.id === jobId ? { ...item, status: 'cancelled' } : item)),
        }));
        return;
      }
      if (result.status === 'failed') throw new RequestError(result.errorCode ?? 'MODEL_REQUEST_FAILED');
      if (result.status !== 'completed' || !result.result) throw new RequestError('OFFLINE');
      const output = result.result;
      if ((job.kind ?? 'diary') !== (output.kind ?? 'diary')) throw new RequestError('INVALID_MODEL_OUTPUT');
      await this.update((library) => ({
        ...library,
        usage: [
          ...library.usage.filter((item) => item.jobId !== jobId),
          {
            id: `usage-${jobId}`,
            jobId,
            model: output.model,
            inputTokens: output.inputTokens,
            outputTokens: output.outputTokens,
            costMicros: output.costMicros,
            currency: 'CNY',
            createdAt: new Date().toISOString(),
          },
        ],
      }));
      if (output.kind === 'illustration') {
        const image = generatedImageSchema.parse(output.image);
        const localAsset = this.directImageAssets.get(jobId);
        const downloaded = localAsset
          ? assetSchema.parse(localAsset)
          : assetSchema.parse(
              await this.request<Asset>(
                `/v1/images/${encodeURIComponent(image.assetId)}`,
                {},
                job.serviceUrl,
              ),
            );
        if (
          downloaded.id !== image.assetId ||
          downloaded.mimeType !== 'image/png' ||
          (await checksumText(downloaded.base64)) !== image.checksum
        )
          throw new RequestError('MEDIA_CHECKSUM_MISMATCH');
        await this.update(
          (library) => {
            const live = library.jobs.find((item) => item.id === jobId);
            if (!live || live.status === 'cancelled') throw new RequestError('TASK_CANCELLED');
            const next = applyIllustration(library, job, { ...output, image });
            return {
              ...next,
              jobs: next.jobs.map((item) => (item.id === jobId ? { ...item, status: 'completed' } : item)),
            };
          },
          [{ id: image.assetId, base64: downloaded.base64 }],
        );
        this.directImageAssets.delete(jobId);
        return;
      }
      await this.update((library) => {
        const live = library.jobs.find((item) => item.id === jobId);
        if (live?.status === 'cancelled') return library;
        const enriched = {
          ...library,
          enrichments: [
            ...library.enrichments.filter(
              (item) => !output.enrichments.some((fresh) => fresh.evidenceId === item.evidenceId),
            ),
            ...output.enrichments,
          ],
        };
        if ((job.kind ?? 'diary') !== (output.kind ?? 'diary'))
          throw new RequestError('INVALID_MODEL_OUTPUT');
        let next: Library;
        if (output.kind === 'share') {
          next = applyShare(
            enriched,
            job,
            output.candidate,
            output.report,
            output.model,
            new Date().toISOString(),
          );
        } else if (output.kind === 'portrait' && job.portraitBatch) {
          const portrait = enriched.portraits.find((item) => item.month === job.portraitMonth);
          const batch = portrait?.batches.find(
            (item) =>
              (item.planId ?? job.portraitBatch!.planId) === job.portraitBatch!.planId &&
              item.index === job.portraitBatch!.index,
          );
          if (!portrait || !batch) throw new RequestError('STALE_RESULT');
          const evidence = enriched.evidence.filter((item) => job.evidenceIds.includes(item.id));
          if (evidence.length !== job.evidenceIds.length) throw new RequestError('STALE_RESULT');
          const enrichments = enriched.enrichments.filter((item) =>
            evidence.some((source) => source.id === item.evidenceId),
          );
          const draft = mergePortraitDrafts(
            [{ draft: output.portrait, evidenceIds: job.evidenceIds }],
            evidence,
            enrichments,
            enriched.portraits.flatMap((item) => item.feedback).slice(-100),
          );
          next = {
            ...enriched,
            portraits: enriched.portraits.map((item) =>
              item.month !== job.portraitMonth
                ? item
                : {
                    ...item,
                    batches: item.batches.map((candidate) =>
                      candidate.id === batch.id
                        ? {
                            ...candidate,
                            planId: job.portraitBatch!.planId,
                            jobId,
                            draft,
                            status: 'needs-review' as const,
                          }
                        : candidate,
                    ),
                  },
            ),
          };
        } else if (output.kind === 'portrait') {
          next = applyPortrait(enriched, job, output.portrait, output.model, new Date().toISOString());
        } else {
          next = applyDraft(enriched, job, output.draft, output.model, new Date().toISOString());
        }
        return {
          ...next,
          jobs: next.jobs.map((item) => (item.id === jobId ? { ...item, status: 'completed' } : item)),
        };
      });
    } catch (error) {
      this.directImageAssets.delete(jobId);
      // Reloaded by update(). Keep the original task ID for read-only recovery;
      // a competing runtime may already have sent it or edited/deleted its sources.
      if (error instanceof Error && error.message === 'VAULT_WRITE_CONFLICT') return;
      if (error instanceof RequestError && error.code === 'TASK_FINISHED') return;
      const code =
        error instanceof RequestError
          ? error.code
          : error instanceof Error && error.message === 'STALE_RESULT'
            ? 'STALE_RESULT'
            : error instanceof Error && error.message.startsWith('PORTRAIT_')
              ? 'PORTRAIT_UNSUPPORTED'
              : 'MODEL_REQUEST_FAILED';
      await this.update((library) => ({
        ...library,
        jobs: library.jobs.map((item) =>
          item.id === jobId && item.status !== 'cancelled'
            ? {
                ...item,
                status:
                  code === 'STALE_RESULT'
                    ? 'stale'
                    : ['OFFLINE', 'AI_PAUSED', 'MEDIA_PART_MISSING', 'AUTOMATION_DEFERRED'].includes(code) ||
                        (job.automatic && code === 'BUDGET_EXCEEDED')
                      ? 'queued'
                      : code === 'TASK_CANCELLED'
                        ? 'cancelled'
                        : 'failed',
                errorCode: code,
              }
            : item,
        ),
      })).catch((writeError: unknown) => {
        if (!(writeError instanceof Error) || writeError.message !== 'VAULT_WRITE_CONFLICT') throw writeError;
      });
    } finally {
      this.running.delete(jobId);
    }
  }

  async removeEvidence(evidenceId: string): Promise<void> {
    await this.update(
      (library) => deleteEvidence(library, evidenceId, new Date().toISOString()),
      [],
      (previous) => evidenceDeletionAssets(previous, evidenceId),
    );
    // Local deletion is immediate. A durable tombstone remains until server acknowledgement.
    void this.syncDeletes();
  }

  async clearBook(): Promise<void> {
    let drafts: CaptureDraft[] = [];
    const now = new Date().toISOString();
    await this.update(
      (library) => {
        let next = library;
        for (const id of new Set([
          ...library.evidence.map((item) => item.id),
          ...library.sourceDownloads.map((item) => item.remote.source.id),
          ...library.sourceConflicts.map((item) => item.remote.source.id),
        ]))
          next = deleteEvidence(next, id, now);
        drafts = library.captureDrafts;
        return {
          ...next,
          jobs: [],
          portraits: [],
          shares: [],
          illustrations: [],
          captureDrafts: [],
          tombstones: [
            ...next.tombstones,
            ...library.captureDrafts.map((draft) => ({ id: draft.id, deletedAt: now, serviceUrls: [] })),
          ],
          usage: [],
          automationStatus: undefined,
          sourceSyncStatus: undefined,
          sourceOutbox: [],
          sourcePeers: [],
          sourceReplicas: [],
          sourceDownloads: [],
          sourceConflicts: [],
          bookOutbox: [],
          bookInbox: [],
          bookLinks: [],
          bookPeers: [],
          sourceRemoteDeletes: [],
          settings: {
            ...next.settings,
            aiPaused: true,
            automation: false,
            automationGrant: undefined,
            sourceSyncGrant: undefined,
            sourceSyncPaused: true,
          },
        };
      },
      [],
      (library) => [
        ...library.evidence.flatMap((item) => (item.assetId ? [item.assetId] : [])),
        ...library.illustrations.flatMap((art) => (art.image ? [art.image.assetId] : [])),
        ...library.captureDrafts.flatMap((draft) => draft.chunks.map((chunk) => chunk.assetId)),
        ...library.sourceDownloads.flatMap((draft) => draft.chunks.map((chunk) => chunk.assetId)),
        ...library.sourceConflicts.flatMap((item) => (item.remoteAssetId ? [item.remoteAssetId] : [])),
        ...library.bookInbox.flatMap((item) =>
          item.downloads.flatMap((download) => download.chunks.map((chunk) => chunk.assetId)),
        ),
      ],
    );
    for (const draft of drafts)
      if (draft.temporaryUri) await cleanupTemporaryMedia(draft.temporaryUri).catch(() => {});
    void this.syncDeletes();
  }

  async serverUsage(): Promise<{ months: Record<string, { reserved: number; spent: number }> }> {
    const value = await this.request<{ months: unknown }>('/v1/usage');
    return { months: budgetMonthsSchema.parse(value.months) };
  }

  async refreshBilling(
    options: BillingFilter & { serviceUrl?: string; after?: string } = {},
  ): Promise<BillingPage> {
    const serviceUrl = options.serviceUrl ?? this.state.settings.apiUrl;
    const query = new URLSearchParams();
    if (options.after) query.set('after', options.after);
    const filter = billingFilterSchema.parse({ month: options.month, kind: options.kind, day: options.day });
    for (const [key, value] of Object.entries(filter)) if (value) query.set(key, value);
    const page = billingPageSchema.parse(
      await this.request(`/v1/billing${query.toString() ? `?${query}` : ''}`, {}, serviceUrl),
    );
    await this.update((library) => {
      let next = library;
      for (const record of page.items) next = cacheFeeRecord(next, serviceUrl, record);
      const ledger = next.billingLedgers.find((item) => !item.archived && item.serviceUrl === serviceUrl);
      const version = Math.max(
        ledger?.version ?? 0,
        (ledger?.records ?? []).reduce((sum, record) => sum + record.revision, 0),
      );
      if (page.version < version) return next;
      const updated = {
        ...(ledger ?? { serviceUrl, archived: false, records: [] }),
        version: page.version,
        savedAt: new Date().toISOString(),
        months: page.months,
      };
      return { ...next, billingLedgers: [...next.billingLedgers.filter((item) => item !== ledger), updated] };
    });
    return page;
  }

  async exportBilling(filter: BillingFilter = {}): Promise<string> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(billingFilterSchema.parse(filter)))
      if (value) query.set(key, value);
    const value = billingExportSchema.parse(
      await this.request(`/v1/billing/export${query.toString() ? `?${query}` : ''}`),
    );
    return JSON.stringify(value, null, 2);
  }

  async requestBillingReview(serviceUrl: string, jobId: string, reason: string): Promise<void> {
    let id = '';
    await this.update((library) => {
      const record = library.billingLedgers
        .find((item) => !item.archived && item.serviceUrl === serviceUrl)
        ?.records.find((item) => item.jobId === jobId);
      if (!record || ['queued', 'running'].includes(record.taskStatus))
        throw new RequestError('BILLING_BUSY');
      if (
        library.billingReviewOutbox.some(
          (item) => !item.archived && item.jobId === jobId && item.serviceUrl === serviceUrl,
        )
      )
        throw new RequestError('BILLING_REVIEW_PENDING');
      const request = feeReviewRequestSchema.parse({
        id: newId(),
        expectedRevision: record.revision,
        reason,
      });
      id = request.id;
      return {
        ...library,
        billingReviewOutbox: [
          ...library.billingReviewOutbox,
          { ...request, jobId, serviceUrl, archived: false, createdAt: new Date().toISOString() },
        ],
      };
    });
    await this.sendBillingReview(id);
  }

  async sendBillingReview(id: string): Promise<void> {
    if (this.sendingBillingReviews.has(id)) return;
    const pending = this.state.billingReviewOutbox.find((item) => item.id === id);
    if (!pending?.serviceUrl || pending.archived) throw new RequestError('BILLING_ARCHIVED');
    this.sendingBillingReviews.add(id);
    try {
      const record = feeRecordSchema.parse(
        await this.request(
          `/v1/billing/${encodeURIComponent(pending.jobId)}/reviews`,
          {
            method: 'POST',
            body: JSON.stringify({
              id: pending.id,
              expectedRevision: pending.expectedRevision,
              reason: pending.reason,
            }),
          },
          pending.serviceUrl,
        ),
      );
      if (record.jobId !== pending.jobId) throw new RequestError('INVALID_USAGE');
      await this.update((library) => {
        if (!library.billingReviewOutbox.some((item) => item.id === id)) return library;
        return cacheFeeRecord(
          { ...library, billingReviewOutbox: library.billingReviewOutbox.filter((item) => item.id !== id) },
          pending.serviceUrl!,
          record,
        );
      });
    } catch (error) {
      await this.update((library) => ({
        ...library,
        billingReviewOutbox: library.billingReviewOutbox.map((item) =>
          item.id === id
            ? { ...item, errorCode: error instanceof RequestError ? error.code : 'OFFLINE' }
            : item,
        ),
      }));
      throw error;
    } finally {
      this.sendingBillingReviews.delete(id);
    }
  }

  async discardBillingReview(id: string): Promise<void> {
    if (this.sendingBillingReviews.has(id)) throw new RequestError('BILLING_BUSY');
    await this.update((library) => ({
      ...library,
      billingReviewOutbox: library.billingReviewOutbox.filter((item) => item.id !== id),
    }));
  }

  async serverDisclosure(serviceUrl?: string): Promise<ModelDisclosure> {
    const value = modelDisclosureSchema.safeParse(await this.request('/v1/disclosure', {}, serviceUrl));
    if (!value.success) throw new RequestError('DISCLOSURE_REQUIRED');
    return value.data;
  }

  async syncDeletes(): Promise<void> {
    for (const tombstone of this.state.jobTombstones) {
      try {
        await this.request(
          `/v1/jobs/${encodeURIComponent(tombstone.id)}`,
          { method: 'DELETE' },
          tombstone.serviceUrl,
        );
      } catch {
        /* Keep deletion durable until the original service can acknowledge it. */
      }
    }
    for (const tombstone of this.state.tombstones) {
      for (const serviceUrl of tombstone.serviceUrls ?? [this.state.settings.apiUrl]) {
        try {
          await this.request(
            `/v1/evidence/${encodeURIComponent(tombstone.id)}`,
            { method: 'DELETE' },
            serviceUrl,
          );
        } catch {
          /* Keep each destination until it can acknowledge the persistent tombstone. */
        }
      }
    }
  }

  async exportJson(): Promise<string> {
    const snapshot = this.state;
    if (
      snapshot.captureDrafts.some(
        (draft) => draft.status === 'recording' || (!draft.chunks.length && draft.temporaryUri),
      )
    )
      throw new Error('BACKUP_PENDING_CAPTURE');
    const assets: BackupAsset[] = [];
    for (const source of snapshot.evidence) {
      if (!source.assetId || !source.mimeType) continue;
      const bytes = await this.vault.readAsset(source.assetId);
      if (!bytes) throw new Error('BACKUP_MEDIA_MISSING');
      assets.push({ id: source.assetId, mimeType: source.mimeType as Asset['mimeType'], base64: bytes });
    }
    for (const art of snapshot.illustrations) {
      if (!art.image) continue;
      const bytes = await this.vault.readAsset(art.image.assetId);
      if (!bytes) throw new Error('BACKUP_MEDIA_MISSING');
      assets.push({ id: art.image.assetId, mimeType: 'image/png', base64: bytes });
    }
    for (const draft of snapshot.captureDrafts)
      for (const chunk of draft.chunks) {
        const encoded = await this.vault.readAsset(chunk.assetId);
        if (!encoded || (await checksumText(encoded)) !== chunk.checksum)
          throw new Error('BACKUP_MEDIA_MISSING');
        assets.push({ id: chunk.assetId, mimeType: draft.mimeType, base64: encoded });
      }
    for (const draft of snapshot.sourceDownloads)
      for (const chunk of draft.chunks) {
        const encoded = await this.vault.readAsset(chunk.assetId);
        if (
          !encoded ||
          !draft.remote.asset ||
          encoded.length !== chunk.encodedLength ||
          (await checksumText(encoded)) !== chunk.checksum
        )
          throw new Error('BACKUP_MEDIA_MISSING');
        assets.push({ id: chunk.assetId, mimeType: draft.remote.asset.mimeType, base64: encoded });
      }
    for (const conflict of snapshot.sourceConflicts) {
      if (!conflict.remoteAssetId) continue;
      const encoded = await this.vault.readAsset(conflict.remoteAssetId);
      if (
        !encoded ||
        !conflict.remote.asset ||
        encoded.length !== conflict.remote.asset.encodedLength ||
        (await checksumText(encoded)) !== conflict.remote.assetChecksum
      )
        throw new Error('BACKUP_MEDIA_MISSING');
      assets.push({ id: conflict.remoteAssetId, mimeType: conflict.remote.asset.mimeType, base64: encoded });
    }
    for (const item of snapshot.bookInbox)
      for (const download of item.downloads)
        for (const chunk of download.chunks) {
          const encoded = await this.vault.readAsset(chunk.assetId);
          if (
            !encoded ||
            encoded.length !== chunk.encodedLength ||
            (await checksumText(encoded)) !== chunk.checksum
          )
            throw new Error('BACKUP_MEDIA_MISSING');
          assets.push({ id: chunk.assetId, mimeType: BOOK_PART_MIME, base64: encoded });
        }
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        library: {
          ...snapshot,
          identityJoin: undefined,
          captureDrafts: snapshot.captureDrafts.map((draft) => ({ ...draft, temporaryUri: undefined })),
        },
        assets,
      },
      null,
      2,
    );
  }

  async exportAccountData(): Promise<string> {
    type MediaManifest = {
      originals?: { complete: boolean; deleted?: boolean; downloadPath?: string }[];
      generatedImages?: { downloadPath?: string }[];
    };
    type AccountExport = { mediaManifest?: MediaManifest; [key: string]: unknown };
    const account = await this.request<AccountExport>('/v1/data/export', { method: 'POST' });
    const manifest = account.mediaManifest;
    if (!manifest) return JSON.stringify(account, null, 2);
    const readAssets = async (items: { downloadPath?: string }[]) =>
      Promise.all(
        items
          .filter((item) => item.downloadPath)
          .map(async (item) => (await this.request<{ asset: unknown }>(item.downloadPath!)).asset),
      );
    const originals = await readAssets(
      (manifest.originals ?? []).filter((item) => item.complete && !item.deleted),
    );
    const generatedImages = await readAssets(manifest.generatedImages ?? []);
    return JSON.stringify({ ...account, mediaAssets: { originals, generatedImages } }, null, 2);
  }

  async deleteAccountData(): Promise<{
    remoteRevocationRequired: boolean;
    deletedAt: string;
    revocation?: {
      requestedAt: string;
      externalCopies: {
        modelService: boolean;
        sourceSync: boolean;
        bookSync: boolean;
        community: boolean;
        letters: boolean;
      };
      notice: string;
    };
  }> {
    const result = await this.request<{
      remoteRevocationRequired: boolean;
      deletedAt: string;
      revocation?: {
        requestedAt: string;
        externalCopies: {
          modelService: boolean;
          sourceSync: boolean;
          bookSync: boolean;
          community: boolean;
          letters: boolean;
        };
        notice: string;
      };
    }>('/v1/data', { method: 'DELETE' });
    await this.clearBook();
    await this.update((library) => {
      const settings = { ...library.settings, aiPaused: true, automation: false };
      return { ...emptyLibrary(), settings };
    });
    return result;
  }

  async revocationReceipts(): Promise<unknown[]> {
    const result = await this.request<{ receipts: unknown[] }>('/v1/data/revocations');
    return result.receipts;
  }

  markdown(): string {
    return markdownBook(this.state);
  }

  annualPortrait(year: string): string {
    return annualPortraitMarkdown(this.state, year);
  }

  annualParallelVolume(year: string): string {
    return annualParallelVolumeMarkdown(this.state, year);
  }

  async exportEpub(options: BookExportOptions): Promise<Uint8Array> {
    return createEpub(
      await prepareBook(
        this.state,
        options,
        (id) => this.vault.readAsset(id),
        `urn:uuid:${newId()}`,
        new Date().toISOString(),
      ),
    );
  }

  async printHtml(options: BookExportOptions): Promise<string> {
    return renderPrintHtml(
      await prepareBook(
        this.state,
        options,
        (id) => this.vault.readAsset(id),
        `urn:uuid:${newId()}`,
        new Date().toISOString(),
      ),
    );
  }
  async importJson(raw: string): Promise<void> {
    const parsed = JSON.parse(raw) as { library: unknown; assets?: BackupAsset[] };
    const imported = librarySchema.parse(parsed.library);
    const assertRestorable = (current: Library) => {
      if (current.identityJoin) throw new Error('IDENTITY_JOIN_PENDING');
      if (
        current.bookInbox.length ||
        current.bookOutbox.length ||
        current.evidence.length ||
        current.captureDrafts.length ||
        current.sourceDownloads.length ||
        current.sourceConflicts.length
      )
        throw new Error('IMPORT_REQUIRES_EMPTY_BOOK');
      const deleted = new Set(current.tombstones.map((item) => item.id));
      if (
        imported.bookInbox.some((item) =>
          item.manifest.heads.some((head) => head.evidence.some((source) => deleted.has(source.id))),
        )
      )
        throw new Error('BACKUP_CONTAINS_DELETED_DATA');
      const sources = [
        ...imported.evidence,
        ...imported.sourceDownloads.map((item) => item.remote.source),
        ...imported.sourceConflicts.flatMap((item) => [
          item.remote.source,
          ...(item.localSource ? [item.localSource] : []),
        ]),
      ];
      const parents = new Map(
        sources.filter((item) => item.copiedFromSync).map((item) => [item.id, item.copiedFromSync!.sourceId]),
      );
      for (const source of [...sources, ...imported.captureDrafts]) {
        const seen = new Set<string>();
        for (let id: string | undefined = source.id; id; id = parents.get(id)) {
          if (deleted.has(id) || seen.has(id)) throw new Error('BACKUP_CONTAINS_DELETED_DATA');
          seen.add(id);
        }
      }
    };
    assertRestorable(this.state);
    const assets = (parsed.assets ?? []).map((asset) => backupAssetSchema.parse(asset));
    for (const evidence of imported.evidence)
      if (
        evidence.assetId &&
        !assets.some((asset) => asset.id === evidence.assetId && asset.mimeType === evidence.mimeType)
      )
        throw new Error('BACKUP_MEDIA_MISSING');
    if (new Set(assets.map((asset) => asset.id)).size !== assets.length)
      throw new Error('BACKUP_DUPLICATE_ASSET');
    for (const art of imported.illustrations) {
      if (!art.image) continue;
      const asset = assets.find((item) => item.id === art.image!.assetId);
      if (
        !asset ||
        asset.mimeType !== 'image/png' ||
        (await checksumText(asset.base64)) !== art.image.checksum
      )
        throw new Error('BACKUP_MEDIA_MISSING');
    }
    for (const draft of imported.captureDrafts)
      for (const chunk of draft.chunks) {
        const asset = assets.find((item) => item.id === chunk.assetId);
        if (
          !asset ||
          asset.mimeType !== draft.mimeType ||
          (await checksumText(asset.base64)) !== chunk.checksum ||
          base64.decode(asset.base64).length !== chunk.bytes
        )
          throw new Error('BACKUP_MEDIA_MISSING');
      }
    for (const draft of imported.sourceDownloads)
      for (const chunk of draft.chunks) {
        const asset = assets.find((item) => item.id === chunk.assetId);
        if (
          !asset ||
          !draft.remote.asset ||
          asset.mimeType !== draft.remote.asset.mimeType ||
          asset.base64.length !== chunk.encodedLength ||
          (await checksumText(asset.base64)) !== chunk.checksum
        )
          throw new Error('BACKUP_MEDIA_MISSING');
      }
    for (const conflict of imported.sourceConflicts) {
      if (!conflict.remoteAssetId) continue;
      const asset = assets.find((item) => item.id === conflict.remoteAssetId);
      if (
        !asset ||
        !conflict.remote.asset ||
        asset.mimeType !== conflict.remote.asset.mimeType ||
        asset.base64.length !== conflict.remote.asset.encodedLength ||
        (await checksumText(asset.base64)) !== conflict.remote.assetChecksum
      )
        throw new Error('BACKUP_MEDIA_MISSING');
    }
    for (const inbox of imported.bookInbox) {
      for (const node of inbox.nodes)
        if ((await checksumText(bookNodeIdentity(node))) !== node.id) throw new Error('BACKUP_MEDIA_MISSING');
      for (const download of inbox.downloads)
        for (const chunk of download.chunks) {
          const asset = assets.find((item) => item.id === chunk.assetId);
          if (
            !asset ||
            asset.mimeType !== BOOK_PART_MIME ||
            asset.base64.length !== chunk.encodedLength ||
            (await checksumText(asset.base64)) !== chunk.checksum
          )
            throw new Error('BACKUP_MEDIA_MISSING');
        }
    }
    await this.update((current) => {
      assertRestorable(current);
      return {
        ...imported,
        deviceConnections: current.deviceConnections,
        bookOutbox: [],
        bookLinks: [],
        bookPeers: [],
        bookInbox: imported.bookInbox.map((item) => ({
          ...item,
          serviceUrl: undefined,
          scopeId: undefined,
          archived: true,
        })),
        identityJoin: undefined,
        billingLedgers: [
          ...current.billingLedgers,
          ...imported.billingLedgers
            .filter(
              (ledger) =>
                !current.billingLedgers.some(
                  (existing) =>
                    existing.archived &&
                    existing.savedAt === ledger.savedAt &&
                    JSON.stringify(existing.records) === JSON.stringify(ledger.records),
                ),
            )
            .map((ledger) => ({ ...ledger, serviceUrl: undefined, archived: true })),
        ],
        billingReviewOutbox: [
          ...current.billingReviewOutbox,
          ...imported.billingReviewOutbox
            .filter((item) => !current.billingReviewOutbox.some((existing) => existing.id === item.id))
            .map((item) => ({ ...item, serviceUrl: undefined, archived: true })),
        ],
        captureDrafts: imported.captureDrafts.map((draft) => ({
          ...draft,
          temporaryUri: undefined,
          status: !draft.chunks.length
            ? 'unavailable'
            : draft.status === 'recording'
              ? 'interrupted'
              : draft.status,
          recovered: draft.recovered || draft.status === 'recording',
        })),
        shares: imported.shares.map((share) => ({ ...share, check: undefined, reviewedPrivacy: false })),
        illustrations: imported.illustrations.map((art) => ({
          ...art,
          serverValidated: false,
          reviewed: false,
        })),
        jobs: imported.jobs.map((job) => ({
          ...job,
          serviceUrl: undefined,
          authorizedDisclosure: undefined,
          ...(['queued', 'running'].includes(job.status) ? { status: 'cancelled' as const } : {}),
        })),
        jobTombstones: current.jobTombstones,
        tombstones: [
          ...current.tombstones,
          ...imported.tombstones
            .filter((item) => !current.tombstones.some((old) => old.id === item.id))
            .map(({ id, deletedAt }) => ({ id, deletedAt, serviceUrls: [] })),
        ],
        settings: {
          ...current.settings,
          bookTitle: imported.settings.bookTitle,
          fontSize: imported.settings.fontSize,
          theme: imported.settings.theme,
          automation: false,
          automationGrant: undefined,
          sourceSyncGrant: undefined,
          sourceSyncPaused: true,
          aiPaused: true,
        },
        automationStatus: undefined,
        sourceSyncStatus: undefined,
        sourceOutbox: [],
        sourcePeers: [],
        sourceReplicas: [],
        sourceRemoteDeletes: [],
        sourceDownloads: imported.sourceDownloads.map((item) => ({ ...item, archived: true })),
        sourceConflicts: imported.sourceConflicts.map((item) => ({
          ...item,
          serviceUrl: undefined,
          scopeId: undefined,
          archived: true,
        })),
      };
    }, assets);
  }
}
