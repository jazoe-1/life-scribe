import { z } from 'zod';
import { deviceConnectionSchema } from './identity';
import {
  bookOutboxSchema,
  bookInboxSchema,
  bookLinkSchema,
  bookPeerSchema,
  bookSourceIds,
} from './book-sync';
export * from './book-sync';
export * from './identity';
import { modelDisclosureSchema } from './providers';
import { billingLedgerSchema, billingReviewOutboxSchema } from './billing';
import {
  sourceSyncPolicySchema,
  sourceSyncGrantSchema,
  sourceOutboxSchema,
  sourceSyncStatusSchema,
  sourceReceiptSchema,
  sourceAssetSchema,
  sourcePeerSchema,
  sourceReplicaSchema,
  SOURCE_TRANSFER_PART_SIZE,
} from './source-sync';
export * from './source-sync';
import {
  automationPolicySchema,
  automationGrantSchema,
  automaticJobSchema,
  automationStatusSchema,
} from './automation';
export * from './automation';
export * from './providers';
export * from './billing';
import { monthSchema, portraitSchema, portraitMarkdown } from './portrait';
import { shareSchema } from './share';
import { illustrationSchema } from './illustration';
import { captureDraftSchema } from './capture';
import { dateSchema } from './dates';
import {
  letterSchema,
  letterReminderSchema,
  letterThreadSchema,
  mailboxEntrySchema,
  letterReportSchema,
  letterBlockSchema,
} from './letters';
import {
  communityBlockSchema,
  communityPublicationSchema,
  communityReportSchema,
  communityResonanceSchema,
  weeklyIssueSchema,
} from './community';
export { dateSchema } from './dates';
export * from './capture';
export * from './portrait';
export * from './share';
export * from './illustration';
export * from './letters';
export * from './product';
export * from './community';
export * from './scheduling';
export * from './echo';
import {
  packagingProfileSchema,
  preferenceProfileSchema,
  promptRunSchema,
  memoryItemSchema,
  assistantThreadSchema,
  sealedPageSchema,
  notificationScheduleSchema,
  bookStatsPreferenceSchema,
  consentRecordSchema,
  delegationSettingSchema,
  defaultDelegationSetting,
  openingStateSchema,
} from './product';

export const PROMPT_VERSION = 'diary-0.1.1';
const id = z.string().min(1).max(100);
const isoTime = z.iso.datetime({ offset: true });
/** IDs previously confirmed as coming from a service, used to remove remote data after revocation. */
export const letterSyncStateSchema = z
  .object({
    serviceUrl: z.string().max(2000),
    threadIds: z.array(id).max(5000).default([]),
    letterIds: z.array(id).max(5000).default([]),
    reminderKeys: z.array(z.string().max(250)).max(5000).default([]),
    mailboxKeys: z.array(z.string().max(250)).max(5000).default([]),
  })
  .strict();
export type LetterSyncState = z.infer<typeof letterSyncStateSchema>;
export const evidenceSchema = z.object({
  id,
  type: z.enum(['text', 'photo', 'voice']),
  text: z.string().max(20000),
  occurredOn: dateSchema,
  capturedAt: isoTime,
  importedAt: isoTime,
  timezone: z.string().min(1).max(100),
  dateSource: z.enum(['user', 'device', 'exif', 'import']),
  assetId: id.optional(),
  mimeType: z.string().max(100).optional(),
  originalName: z.string().max(255).optional(),
  durationMs: z.number().int().min(1).max(1800000).optional(),
  revision: z.number().int().positive(),
  captureRecovered: z.boolean().optional(),
  copiedFromSync: z.object({ sourceId: id, fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
});
export type Evidence = z.infer<typeof evidenceSchema>;

export const syncedSourceSchema = z
  .object({
    source: evidenceSchema,
    assetChecksum: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    asset: sourceAssetSchema.optional(),
    receipt: sourceReceiptSchema,
  })
  .superRefine((value, context) => {
    if (
      value.receipt.id !== value.source.id ||
      (value.asset &&
        (value.asset.id !== value.source.assetId ||
          value.asset.checksum !== value.assetChecksum ||
          value.asset.mimeType !== value.source.mimeType))
    )
      context.addIssue({
        code: 'custom',
        message: 'Source receipt or asset manifest does not match its source',
      });
  });
export type SyncedSource = z.infer<typeof syncedSourceSchema>;
export const sourceDownloadSchema = z
  .object({
    id,
    serviceUrl: z.string().min(1).max(2000),
    scopeId: z.string().regex(/^[a-f0-9]{64}$/),
    remote: syncedSourceSchema,
    archived: z.boolean().default(false),
    createdAt: isoTime,
    chunks: z.array(
      z.object({
        index: z.number().int().nonnegative(),
        assetId: id,
        checksum: z.string().regex(/^[a-f0-9]{64}$/),
        encodedLength: z.number().int().min(4).max(SOURCE_TRANSFER_PART_SIZE),
      }),
    ),
  })
  .superRefine((value, context) => {
    const manifest = value.remote.asset;
    const indexes = new Set<number>();
    for (const chunk of value.chunks) {
      const expected =
        manifest &&
        Math.min(SOURCE_TRANSFER_PART_SIZE, manifest.encodedLength - chunk.index * SOURCE_TRANSFER_PART_SIZE);
      if (!manifest || indexes.has(chunk.index) || expected !== chunk.encodedLength || expected <= 0)
        context.addIssue({ code: 'custom', message: 'Invalid source download fragment' });
      indexes.add(chunk.index);
    }
  });
export type SourceDownload = z.infer<typeof sourceDownloadSchema>;
export const sourceConflictSchema = z.object({
  id,
  serviceUrl: z.string().min(1).max(2000).optional(),
  scopeId: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  remote: syncedSourceSchema,
  remoteAssetId: id.optional(),
  localSource: evidenceSchema.optional(),
  localFingerprint: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  reason: z.enum(['source', 'asset']),
  archived: z.boolean().default(false),
  resolution: z.enum(['pending', 'local', 'both']).default('pending'),
  importedSourceId: id.optional(),
  createdAt: isoTime,
  resolvedAt: isoTime.optional(),
});
export type SourceConflict = z.infer<typeof sourceConflictSchema>;

export const audioSegmentSchema = z
  .object({
    startMs: z.number().int().min(0).max(1800000),
    endMs: z.number().int().min(1).max(1800000),
    text: z.string().trim().min(1).max(2000),
  })
  .refine((segment) => segment.endMs > segment.startMs, 'Audio segment end must be after start');
export type AudioSegment = z.infer<typeof audioSegmentSchema>;

export const enrichmentSchema = z.object({
  evidenceId: id,
  transcript: z.string().max(20000).optional(),
  observation: z.string().max(8000).optional(),
  audioSegments: z.array(audioSegmentSchema).max(500).optional(),
  model: z.string().max(200),
  createdAt: isoTime,
});
export type Enrichment = z.infer<typeof enrichmentSchema>;

export const statementSchema = z.object({
  id,
  text: z.string().min(1).max(20000),
  kind: z.enum(['reported', 'observed', 'user_authored', 'source']),
  evidenceIds: z.array(id).max(30),
});
export type Statement = z.infer<typeof statementSchema>;

export const draftSchema = z.object({
  title: z.string().min(1).max(80),
  statements: z
    .array(statementSchema.omit({ id: true }).extend({ text: z.string().min(1).max(2000) }))
    .min(1)
    .max(20),
  imaginedText: z.string().max(2000).default(''),
});
export type Draft = z.infer<typeof draftSchema>;

export const versionSchema = z.object({
  id,
  number: z.number().int().positive(),
  title: z.string().max(80),
  statements: z.array(statementSchema),
  imaginedText: z.string().max(2000),
  source: z.enum(['evidence', 'ai', 'user']),
  model: z.string().max(200),
  promptVersion: z.string().max(100),
  createdAt: isoTime,
  feedback: z.enum(['fact', 'style']).optional(),
});
export type PageVersion = z.infer<typeof versionSchema>;

export const pageSchema = z.object({
  syncIntent: z.enum(['human', 'ai', 'source']).optional(),
  id,
  date: dateSchema,
  evidenceIds: z.array(id),
  versions: z.array(versionSchema).min(1),
  currentVersionId: id,
  revision: z.number().int().positive(),
  status: z.enum(['original', 'unreviewed', 'accepted', 'locked']),
  notes: z.array(z.object({ id, text: z.string().min(1).max(5000), createdAt: isoTime })),
  packagingId: z.string().min(1).max(100).optional(),
  promptRunId: z.string().min(1).max(100).optional(),
  visibility: z.enum(['private', 'shareable']).default('private'),
  updatedAt: isoTime,
});
export type Page = z.infer<typeof pageSchema>;

export const settingsSchema = z.object({
  bookTitle: z.string().min(1).max(80).default('我的第一卷'),
  apiUrl: z.string().max(2000).default('http://localhost:4000'),
  mode: z.enum(['platform', 'byok', 'local']).default('platform'),
  endpoint: z.string().max(2000).default(''),
  model: z.string().max(200).default(''),
  visionModel: z.string().max(200).default(''),
  asrModel: z.string().max(200).default(''),
  imageModel: z.string().max(200).default(''),
  modelKeyRef: z.string().max(100).optional(),
  automation: z.boolean().default(false),
  automationPolicy: automationPolicySchema.default(() => automationPolicySchema.parse({})),
  automationGrant: automationGrantSchema.optional(),
  sourceSyncPolicy: sourceSyncPolicySchema.default(() => sourceSyncPolicySchema.parse({})),
  sourceSyncGrant: sourceSyncGrantSchema.optional(),
  sourceSyncPaused: z.boolean().default(false),
  aiPaused: z.boolean().default(false),
  monthlyBudgetMicros: z.number().int().min(0).max(1000000000).default(10000000),
  fontSize: z.number().int().min(16).max(28).default(19),
  readingMotion: z.boolean().default(true),
  theme: z.enum(['paper', 'night', 'system']).default('system'),
  /** Last workspace destination, restored after a restart on the same device. */
  lastTab: z.enum(['echo', 'book', 'assistant', 'community', 'me', 'basket', 'settings']).default('echo'),
  onboardingCompleted: z.boolean().default(false),
  localPersonalization: z.boolean().default(true),
  delegatedDecisions: z.boolean().default(true),
  /** Keep the parallel volume opt-in; generated prose stays in the imagined layer. */
  parallelVolumeEnabled: z.boolean().default(false),
  /** Default for newly prepared community shares; each share can override it. */
  defaultReceiveLetters: z.boolean().default(false),
});
export type Settings = z.infer<typeof settingsSchema>;

export const jobSchema = z.object({
  id,
  automatic: automaticJobSchema.optional(),
  kind: z.enum(['diary', 'portrait', 'share', 'illustration']).optional(),
  illustrationId: id.optional(),
  shareId: id.optional(),
  shareOperation: z.enum(['redact', 'check']).optional(),
  portraitMonth: monthSchema.optional(),
  portraitBatch: z
    .object({
      planId: z.string().min(1).max(100),
      index: z.number().int().nonnegative(),
      total: z.number().int().positive(),
    })
    .refine((batch) => batch.index < batch.total, 'Portrait batch index must be below total')
    .optional(),
  pageId: id.optional(),
  date: dateSchema,
  evidenceIds: z.array(id).min(1),
  inputRevision: z.number().int().positive(),
  fingerprint: z.string(),
  executionLocation: z.enum(['server', 'device', 'local-runner']),
  status: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled', 'stale']),
  serverJobId: z.string().optional(),
  errorCode: z.string().optional(),
  mediaConsent: z.object({ photos: z.boolean(), audio: z.boolean() }).optional(),
  phase: z.enum(['uploading', 'enriching', 'drafting', 'checking']).optional(),
  uploadProgress: z.number().min(0).max(1).optional(),
  authorizedMaxMicros: z.number().int().nonnegative().optional(),
  authorizedDisclosure: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  disclosure: modelDisclosureSchema.optional(),
  serviceUrl: z.string().max(2000).optional(),
  createdAt: isoTime,
});
export type Job = z.infer<typeof jobSchema>;

export const usageSchema = z.object({
  id,
  jobId: id,
  model: z.string(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costMicros: z.number().int().nonnegative(),
  currency: z.literal('CNY'),
  createdAt: isoTime,
});
export type Usage = z.infer<typeof usageSchema>;

export const librarySchema = z
  .object({
    schemaVersion: z.literal(1),
    deviceConnections: z.array(deviceConnectionSchema).default([]),
    bookOutbox: z.array(bookOutboxSchema).default([]),
    bookInbox: z.array(bookInboxSchema).default([]),
    bookLinks: z.array(bookLinkSchema).default([]),
    bookPeers: z.array(bookPeerSchema).default([]),
    identityJoin: z
      .object({
        serviceUrl: z.string().max(2000),
        operationId: z.string().regex(/^[a-f0-9]{32}$/),
        kind: z.enum(['pairing', 'recovery', 'recovery-key']),
        createdAt: z.iso.datetime(),
      })
      .optional(),
    evidence: z.array(evidenceSchema),
    enrichments: z.array(enrichmentSchema),
    pages: z.array(pageSchema),
    portraits: z.array(portraitSchema).default([]),
    shares: z.array(shareSchema).default([]),
    illustrations: z.array(illustrationSchema).default([]),
    packaging: packagingProfileSchema.default(() => packagingProfileSchema.parse({})),
    preferences: preferenceProfileSchema.default(() => preferenceProfileSchema.parse({})),
    promptRuns: z.array(promptRunSchema).default([]),
    memories: z.array(memoryItemSchema).default([]),
    assistantThreads: z.array(assistantThreadSchema).default([]),
    letterThreads: z.array(letterThreadSchema).default([]),
    letters: z.array(letterSchema).default([]),
    letterReminders: z.array(letterReminderSchema).default([]),
    mailbox: z.array(mailboxEntrySchema).default([]),
    letterSyncStates: z.array(letterSyncStateSchema).default([]),
    letterReports: z.array(letterReportSchema).default([]),
    letterBlocks: z.array(letterBlockSchema).default([]),
    communityPublications: z.array(communityPublicationSchema).default([]),
    communityResonances: z.array(communityResonanceSchema).default([]),
    communityReports: z.array(communityReportSchema).default([]),
    communityBlocks: z.array(communityBlockSchema).default([]),
    communityRandomDay: dateSchema.optional(),
    communityRandomPageIds: z.array(id).max(3).default([]),
    weeklyIssues: z.array(weeklyIssueSchema).default([]),
    sealedPages: z.array(sealedPageSchema).default([]),
    notificationSchedule: notificationScheduleSchema.default(() => notificationScheduleSchema.parse({})),
    notificationKeys: z.array(z.string().min(1).max(200)).max(500).default([]),
    bookStats: bookStatsPreferenceSchema.default(() => bookStatsPreferenceSchema.parse({})),
    consents: consentRecordSchema.default(() => consentRecordSchema.parse({})),
    delegation: delegationSettingSchema.default(() => defaultDelegationSetting()),
    opening: openingStateSchema.default(() => openingStateSchema.parse({})),
    captureDrafts: z.array(captureDraftSchema).default([]),
    jobs: z.array(jobSchema),
    jobTombstones: z
      .array(z.object({ id, serviceUrl: z.string().max(2000), createdAt: isoTime }))
      .default([]),
    tombstones: z.array(
      z.object({ id, deletedAt: isoTime, serviceUrls: z.array(z.string().max(2000)).optional() }),
    ),
    usage: z.array(usageSchema),
    billingLedgers: z.array(billingLedgerSchema).default([]),
    billingReviewOutbox: z.array(billingReviewOutboxSchema).default([]),
    automationStatus: automationStatusSchema.optional(),
    sourceOutbox: z.array(sourceOutboxSchema).default([]),
    sourceSyncStatus: sourceSyncStatusSchema.optional(),
    sourcePeers: z.array(sourcePeerSchema).default([]),
    sourceReplicas: z.array(sourceReplicaSchema).default([]),
    sourceDownloads: z.array(sourceDownloadSchema).default([]),
    sourceConflicts: z.array(sourceConflictSchema).default([]),
    sourceRemoteDeletes: z
      .array(
        z.object({
          serviceUrl: z.string().min(1).max(2000),
          scopeId: z.string().regex(/^[a-f0-9]{64}$/),
          id,
          deletedAt: isoTime.optional(),
        }),
      )
      .default([]),
    settings: settingsSchema,
  })
  .superRefine((library, context) => {
    const reviewIds = new Set<string>();
    for (const [index, review] of library.billingReviewOutbox.entries()) {
      if (reviewIds.has(review.id))
        context.addIssue({
          code: 'custom',
          path: ['billingReviewOutbox', index],
          message: 'Duplicate billing review identifier',
        });
      reviewIds.add(review.id);
    }
    const deletedIds = new Set(library.tombstones.map((item) => item.id));
    const sourceIds = new Set<string>();
    for (const [index, source] of library.evidence.entries()) {
      if (sourceIds.has(source.id))
        context.addIssue({
          code: 'custom',
          path: ['evidence', index, 'id'],
          message: 'Duplicate evidence identifier',
        });
      sourceIds.add(source.id);
      if (
        source.copiedFromSync &&
        (source.copiedFromSync.sourceId === source.id || deletedIds.has(source.copiedFromSync.sourceId))
      )
        context.addIssue({
          code: 'custom',
          path: ['evidence', index],
          message: 'A deleted source or self-reference cannot be restored as a copy',
        });
      if (deletedIds.has(source.id))
        context.addIssue({
          code: 'custom',
          path: ['evidence', index],
          message: 'Deleted evidence cannot be restored implicitly',
        });
    }
    const retained = [
      ...library.evidence,
      ...library.sourceDownloads.map((item) => item.remote.source),
      ...library.sourceConflicts.flatMap((item) => [
        item.remote.source,
        ...(item.localSource ? [item.localSource] : []),
      ]),
    ];
    const parents = new Map<string, Set<string>>();
    for (const source of retained)
      if (source.copiedFromSync) {
        if (!parents.has(source.id)) parents.set(source.id, new Set());
        parents.get(source.id)!.add(source.copiedFromSync.sourceId);
      }
    for (const source of retained) {
      const pending = [{ id: source.id, path: new Set<string>() }];
      while (pending.length) {
        const item = pending.pop()!;
        if (deletedIds.has(item.id) || item.path.has(item.id)) {
          context.addIssue({
            code: 'custom',
            message: 'Retained source has a deleted ancestor or cyclic lineage',
          });
          break;
        }
        const path = new Set([...item.path, item.id]);
        for (const parent of parents.get(item.id) ?? []) pending.push({ id: parent, path });
      }
    }
    const stagedAssets = new Set([
      ...library.evidence.flatMap((item) => (item.assetId ? [item.assetId] : [])),
      ...library.illustrations.flatMap((item) => (item.image ? [item.image.assetId] : [])),
      ...library.captureDrafts.flatMap((item) => item.chunks.map((chunk) => chunk.assetId)),
    ]);
    const retainedIds = new Set<string>();
    for (const item of [...library.sourceDownloads, ...library.sourceConflicts]) {
      if (retainedIds.has(item.id))
        context.addIssue({ code: 'custom', message: 'Duplicate source review identifier' });
      retainedIds.add(item.id);
      const assets =
        'chunks' in item
          ? item.chunks.map((chunk) => chunk.assetId)
          : item.remoteAssetId
            ? [item.remoteAssetId]
            : [];
      for (const asset of assets) {
        if (stagedAssets.has(asset))
          context.addIssue({
            code: 'custom',
            message: 'Source review asset must be separate from other assets',
          });
        stagedAssets.add(asset);
      }
      if (
        'resolution' in item &&
        ((item.remote.source.type !== 'text' && !item.remoteAssetId) ||
          (item.resolution === 'both' && !item.importedSourceId))
      )
        context.addIssue({
          code: 'custom',
          message: 'Source conflict is missing its retained media or copy identifier',
        });
    }
    const pageIds = new Set<string>();
    for (const [index, page] of library.pages.entries()) {
      if (pageIds.has(page.id))
        context.addIssue({
          code: 'custom',
          path: ['pages', index, 'id'],
          message: 'Duplicate page identifier',
        });
      pageIds.add(page.id);
      if (!page.versions.some((version) => version.id === page.currentVersionId))
        context.addIssue({
          code: 'custom',
          path: ['pages', index, 'currentVersionId'],
          message: 'Current version is missing',
        });
      const references = new Set(page.evidenceIds);
      if (page.evidenceIds.some((id) => !sourceIds.has(id)))
        context.addIssue({
          code: 'custom',
          path: ['pages', index, 'evidenceIds'],
          message: 'Page source is missing',
        });
      for (const version of page.versions)
        if (
          version.statements.some((statement) =>
            statement.evidenceIds.some((id) => !references.has(id) || !sourceIds.has(id)),
          )
        )
          context.addIssue({
            code: 'custom',
            path: ['pages', index, 'versions'],
            message: 'Version source is missing',
          });
    }
    for (const [index, enrichment] of library.enrichments.entries())
      if (!sourceIds.has(enrichment.evidenceId))
        context.addIssue({
          code: 'custom',
          path: ['enrichments', index],
          message: 'Enrichment source is missing',
        });
    const months = new Set<string>();
    for (const [index, portrait] of library.portraits.entries()) {
      if (
        months.has(portrait.month) ||
        (portrait.currentVersionId &&
          !portrait.versions.some((version) => version.id === portrait.currentVersionId))
      )
        context.addIssue({
          code: 'custom',
          path: ['portraits', index],
          message: 'Invalid portrait version or duplicate month',
        });
      months.add(portrait.month);
      for (const version of portrait.versions) {
        const inputs = new Set(version.sourceIds);
        if (
          version.sourceIds.some(
            (id) =>
              !library.evidence.some(
                (source) => source.id === id && source.occurredOn.startsWith(`${portrait.month}-`),
              ),
          ) ||
          [...version.real, ...version.imagined].some((claim) =>
            claim.citations.some((citation) => !inputs.has(citation.evidenceId)),
          )
        )
          context.addIssue({
            code: 'custom',
            path: ['portraits', index],
            message: 'Portrait citation is outside its input sources',
          });
      }
      const references = [
        ...portrait.versions.flatMap((version) => [
          ...version.sourceIds,
          ...[...version.real, ...version.imagined].flatMap((claim) =>
            claim.citations.map((citation) => citation.evidenceId),
          ),
        ]),
        ...portrait.feedback.flatMap((entry) => entry.sourceIds),
      ];
      if (references.some((id) => !sourceIds.has(id)))
        context.addIssue({
          code: 'custom',
          path: ['portraits', index],
          message: 'Portrait source is missing',
        });
    }
    for (const [index, share] of library.shares.entries()) {
      const page = library.pages.find((item) => item.id === share.pageId);
      if (
        !page ||
        !page.versions.some((version) => version.id === share.sourceVersionId) ||
        share.evidenceIds.some((id) => !sourceIds.has(id) || !page.evidenceIds.includes(id))
      )
        context.addIssue({ code: 'custom', path: ['shares', index], message: 'Share source is missing' });
    }
    if (new Set(library.shares.map((item) => item.id)).size !== library.shares.length)
      context.addIssue({ code: 'custom', path: ['shares'], message: 'Duplicate share identifier' });
    const artIds = new Set<string>();
    const artAssets = new Set<string>();
    for (const [index, art] of library.illustrations.entries()) {
      const page = library.pages.find((item) => item.id === art.pageId);
      if (
        artIds.has(art.id) ||
        !page ||
        !page.versions.some((version) => version.id === art.sourceVersionId) ||
        art.evidenceIds.some((id) => !sourceIds.has(id) || !page.evidenceIds.includes(id)) ||
        (art.shareId &&
          (!art.shareRevision ||
            !library.shares.some((share) => share.id === art.shareId && share.pageId === art.pageId)))
      )
        context.addIssue({
          code: 'custom',
          path: ['illustrations', index],
          message: 'Invalid illustration source',
        });
      artIds.add(art.id);
      if (art.image) {
        if (
          artAssets.has(art.image.assetId) ||
          library.evidence.some((source) => source.assetId === art.image?.assetId)
        )
          context.addIssue({
            code: 'custom',
            path: ['illustrations', index],
            message: 'Illustration asset must be separate from source media',
          });
        artAssets.add(art.image.assetId);
      }
    }
    const captureIds = new Set<string>();
    const captureAssets = new Set([
      ...library.evidence.flatMap((item) => (item.assetId ? [item.assetId] : [])),
      ...artAssets,
    ]);
    for (const [index, draft] of library.captureDrafts.entries()) {
      const assets = [draft.assetId, ...draft.chunks.map((chunk) => chunk.assetId)];
      if (
        sourceIds.has(draft.id) ||
        deletedIds.has(draft.id) ||
        captureIds.has(draft.id) ||
        new Set(assets).size !== assets.length ||
        assets.some((id) => captureAssets.has(id))
      )
        context.addIssue({
          code: 'custom',
          path: ['captureDrafts', index],
          message: 'Conflicting capture identifier',
        });
      captureIds.add(draft.id);
      assets.forEach((id) => captureAssets.add(id));
    }
    for (const [index, job] of library.jobs.entries())
      if (
        job.kind === 'portrait'
          ? !job.portraitMonth
          : job.kind === 'share'
            ? !job.shareId || !job.shareOperation
            : job.kind === 'illustration'
              ? !job.pageId || !job.illustrationId
              : !job.pageId
      )
        context.addIssue({ code: 'custom', path: ['jobs', index], message: 'Job target is missing' });
  });
export type Library = z.infer<typeof librarySchema>;

export function emptyLibrary(): Library {
  return {
    schemaVersion: 1,
    deviceConnections: [],
    bookOutbox: [],
    bookInbox: [],
    bookLinks: [],
    bookPeers: [],
    evidence: [],
    enrichments: [],
    pages: [],
    portraits: [],
    shares: [],
    illustrations: [],
    packaging: packagingProfileSchema.parse({}),
    preferences: preferenceProfileSchema.parse({}),
    promptRuns: [],
    memories: [],
    assistantThreads: [],
    letterThreads: [],
    letters: [],
    letterReminders: [],
    mailbox: [],
    letterSyncStates: [],
    letterReports: [],
    letterBlocks: [],
    communityPublications: [],
    communityResonances: [],
    communityReports: [],
    communityBlocks: [],
    communityRandomPageIds: [],
    weeklyIssues: [],
    sealedPages: [],
    notificationSchedule: notificationScheduleSchema.parse({}),
    notificationKeys: [],
    bookStats: bookStatsPreferenceSchema.parse({}),
    consents: consentRecordSchema.parse({}),
    delegation: defaultDelegationSetting(),
    opening: openingStateSchema.parse({}),
    captureDrafts: [],
    jobs: [],
    jobTombstones: [],
    tombstones: [],
    usage: [],
    billingLedgers: [],
    billingReviewOutbox: [],
    sourceOutbox: [],
    sourcePeers: [],
    sourceReplicas: [],
    sourceDownloads: [],
    sourceConflicts: [],
    sourceRemoteDeletes: [],
    settings: settingsSchema.parse({}),
  };
}

export function currentVersion(page: Page): PageVersion {
  const version = page.versions.find((item) => item.id === page.currentVersionId);
  if (!version) throw new Error('INVALID_PAGE_VERSION');
  return version;
}

export function localDate(
  value = new Date(),
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function evidenceFingerprint(evidence: Evidence[]): string {
  return evidence
    .map((item) => `${item.id}:${item.revision}`)
    .sort()
    .join('|');
}

export function capture(library: Library, raw: Evidence, now: string): Library {
  if (library.identityJoin && library.identityJoin.kind !== 'recovery-key')
    throw new Error('IDENTITY_JOIN_PENDING');
  const evidence = evidenceSchema.parse(raw);
  if (library.tombstones.some((item) => item.id === evidence.id)) throw new Error('DELETED_EVIDENCE');
  if (library.evidence.some((item) => item.id === evidence.id)) return library;
  const all = [...library.evidence, evidence];
  const sameDay = all.filter((item) => item.occurredOn === evidence.occurredOn);
  const existing = library.pages.find((item) => item.date === evidence.occurredOn);
  if (existing) {
    const version =
      existing.status === 'original'
        ? sourceVersion(sameDay, `${existing.id}-source-${existing.revision + 1}`, now)
        : undefined;
    const page = {
      ...existing,
      evidenceIds: [...existing.evidenceIds, evidence.id],
      revision: existing.revision + 1,
      updatedAt: now,
      syncIntent: 'source' as const,
      ...(version
        ? {
            versions: [...existing.versions, { ...version, number: existing.versions.length + 1 }],
            currentVersionId: version.id,
          }
        : {}),
    };
    return {
      ...library,
      evidence: all,
      pages: library.pages.map((item) => (item.id === page.id ? page : item)),
    };
  }
  const pageId = `page-${evidence.occurredOn}-${evidence.id}`;
  const version = sourceVersion(sameDay, `${pageId}-v1`, now);
  const page: Page = {
    id: pageId,
    date: evidence.occurredOn,
    evidenceIds: [evidence.id],
    versions: [version],
    currentVersionId: version.id,
    revision: 1,
    status: 'original',
    syncIntent: 'source',
    notes: [],
    visibility: 'private',
    updatedAt: now,
  };
  return { ...library, evidence: all, pages: [...library.pages, page] };
}

export function sourceVersion(evidence: Evidence[], versionId: string, now: string): PageVersion {
  return {
    id: versionId,
    number: 1,
    title: '留在这一天',
    imaginedText: '',
    source: 'evidence',
    model: '',
    promptVersion: '',
    createdAt: now,
    statements: evidence.map((item, index) => ({
      id: `${versionId}-s${index}`,
      text: item.text || (item.type === 'photo' ? '留下一张照片。' : '留下一段录音。'),
      kind: 'source',
      evidenceIds: [item.id],
    })),
  };
}

export function validateDraftSources(draft: Draft, evidence: Evidence[], enrichments: Enrichment[]): void {
  const byId = new Map(evidence.map((item) => [item.id, item]));
  for (const statement of draft.statements) {
    if (!['reported', 'observed'].includes(statement.kind) || statement.evidenceIds.length === 0)
      throw new Error('UNGROUNDED_STATEMENT');
    for (const sourceId of statement.evidenceIds) {
      const source = byId.get(sourceId);
      if (!source) throw new Error('UNKNOWN_EVIDENCE');
      const enrichment = enrichments.find((item) => item.evidenceId === sourceId);
      if (statement.kind === 'observed' && !enrichment?.observation) throw new Error('NO_VISUAL_OBSERVATION');
      if (statement.kind === 'reported' && !source.text && !enrichment?.transcript)
        throw new Error('NO_REPORTED_SOURCE');
    }
  }
}

export function applyDraft(library: Library, job: Job, draft: Draft, model: string, now: string): Library {
  const page = library.pages.find((item) => item.id === job.pageId);
  if (!page || page.status === 'locked' || page.revision !== job.inputRevision)
    throw new Error('STALE_RESULT');
  const evidence = library.evidence.filter((item) => job.evidenceIds.includes(item.id));
  if (evidence.length !== job.evidenceIds.length || evidenceFingerprint(evidence) !== job.fingerprint)
    throw new Error('STALE_RESULT');
  validateDraftSources(draft, evidence, library.enrichments);
  const versionId = `${job.id}-version`;
  if (page.versions.some((item) => item.id === versionId)) return library;
  const version: PageVersion = {
    id: versionId,
    number: page.versions.length + 1,
    title: draft.title,
    statements: draft.statements.map((item, index) => ({ ...item, id: `${versionId}-s${index}` })),
    imaginedText: draft.imaginedText,
    source: 'ai',
    model,
    promptVersion: PROMPT_VERSION,
    createdAt: now,
  };
  const next: Page = {
    ...page,
    versions: [...page.versions, version],
    currentVersionId: versionId,
    revision: page.revision + 1,
    status: 'unreviewed',
    syncIntent: 'ai',
    updatedAt: now,
  };
  return { ...library, pages: library.pages.map((item) => (item.id === next.id ? next : item)) };
}

export function editPage(
  library: Library,
  pageId: string,
  title: string,
  text: string,
  versionId: string,
  now: string,
): Library {
  const page = library.pages.find((item) => item.id === pageId);
  if (!page || page.status === 'locked') throw new Error('PAGE_LOCKED');
  const old = currentVersion(page);
  const version: PageVersion = {
    ...old,
    id: versionId,
    number: page.versions.length + 1,
    title: title.trim() || old.title,
    statements: text.trim()
      ? [{ id: `${versionId}-s0`, text: text.trim(), kind: 'user_authored', evidenceIds: [] }]
      : [],
    source: 'user',
    model: '',
    promptVersion: '',
    createdAt: now,
  };
  const next: Page = {
    ...page,
    versions: [...page.versions, version],
    currentVersionId: version.id,
    revision: page.revision + 1,
    status: 'accepted',
    syncIntent: 'human',
    updatedAt: now,
  };
  return { ...library, pages: library.pages.map((item) => (item.id === pageId ? next : item)) };
}

export function evidenceDeletionIds(library: Library, evidenceId: string): string[] {
  const ids = new Set([evidenceId]);
  const sources = [
    ...library.evidence,
    ...library.sourceDownloads.map((item) => item.remote.source),
    ...library.sourceConflicts.flatMap((item) => [
      item.remote.source,
      ...(item.localSource ? [item.localSource] : []),
    ]),
  ];
  const children = new Map<string, Set<string>>();
  for (const source of sources)
    if (source.copiedFromSync) {
      const parent = source.copiedFromSync.sourceId;
      if (!children.has(parent)) children.set(parent, new Set());
      children.get(parent)!.add(source.id);
    }
  const pending = [evidenceId];
  for (let index = 0; index < pending.length; index++)
    for (const child of children.get(pending[index]!) ?? [])
      if (!ids.has(child)) {
        ids.add(child);
        pending.push(child);
      }
  return [...ids];
}

export function evidenceDeletionAssets(library: Library, evidenceId: string): string[] {
  const ids = new Set(evidenceDeletionIds(library, evidenceId));
  const pages = new Set(
    library.pages.filter((page) => page.evidenceIds.some((id) => ids.has(id))).map((page) => page.id),
  );
  return [
    ...new Set([
      ...library.evidence
        .filter((item) => ids.has(item.id))
        .flatMap((item) => (item.assetId ? [item.assetId] : [])),
      ...library.illustrations
        .filter((item) => pages.has(item.pageId) || item.evidenceIds.some((id) => ids.has(id)))
        .flatMap((item) => (item.image ? [item.image.assetId] : [])),
      ...library.sourceDownloads
        .filter((item) => ids.has(item.remote.source.id))
        .flatMap((item) => item.chunks.map((chunk) => chunk.assetId)),
      ...library.sourceConflicts
        .filter(
          (item) => ids.has(item.remote.source.id) || (item.localSource && ids.has(item.localSource.id)),
        )
        .flatMap((item) => (item.remoteAssetId ? [item.remoteAssetId] : [])),
      ...library.bookInbox
        .filter((item) => bookSourceIds(library, item.manifest.date).some((id) => ids.has(id)))
        .flatMap((item) =>
          item.downloads.flatMap((download) => download.chunks.map((chunk) => chunk.assetId)),
        ),
    ]),
  ];
}

function deleteOneEvidence(library: Library, evidenceId: string, now: string): Library {
  const bookDates = new Set(
    [
      ...library.pages.map((item) => item.date),
      ...library.bookOutbox.map((item) => item.header.date),
      ...library.bookInbox.map((item) => item.manifest.date),
    ].filter((date) => bookSourceIds(library, date).includes(evidenceId)),
  );
  const oldTombstone = library.tombstones.find((item) => item.id === evidenceId);
  const serviceUrls = [
    ...new Set([
      ...(oldTombstone?.serviceUrls ?? []),
      library.settings.apiUrl,
      ...library.jobs
        .filter((job) => job.evidenceIds.includes(evidenceId))
        .flatMap((job) => (job.serviceUrl ? [job.serviceUrl] : [])),
      ...library.sourceOutbox.filter((item) => item.evidenceId === evidenceId).map((item) => item.serviceUrl),
      ...library.sourceReplicas.filter((item) => item.sourceId === evidenceId).map((item) => item.serviceUrl),
      ...library.sourceConflicts
        .filter((item) => item.remote.source.id === evidenceId)
        .flatMap((item) => (item.serviceUrl ? [item.serviceUrl] : [])),
    ]),
  ];
  const affected = new Set(
    library.pages.filter((item) => item.evidenceIds.includes(evidenceId)).map((item) => item.id),
  );
  const evidence = library.evidence.filter((item) => item.id !== evidenceId);
  const pages = library.pages
    .filter((item) => !affected.has(item.id) || item.evidenceIds.length > 1)
    .map((page) => {
      if (!affected.has(page.id)) return page;
      const evidenceIds = page.evidenceIds.filter((id) => id !== evidenceId);
      // Remove all generated versions: even uncited prose may carry information from the deleted source.
      const version = sourceVersion(
        evidence.filter((item) => evidenceIds.includes(item.id)),
        `${page.id}-after-delete-${page.revision}`,
        now,
      );
      return {
        ...page,
        evidenceIds,
        versions: [version],
        currentVersionId: version.id,
        revision: page.revision + 1,
        notes: [],
        status: 'original' as const,
        syncIntent: 'source' as const,
        updatedAt: now,
      };
    });
  return {
    ...library,
    evidence,
    pages,
    enrichments: library.enrichments.filter((item) => item.evidenceId !== evidenceId),
    shares: library.shares.filter(
      (item) => !item.evidenceIds.includes(evidenceId) && !affected.has(item.pageId),
    ),
    illustrations: library.illustrations.filter(
      (item) => !item.evidenceIds.includes(evidenceId) && !affected.has(item.pageId),
    ),
    portraits: library.portraits.filter(
      (item) =>
        !library.jobs.some(
          (job) =>
            job.kind === 'portrait' &&
            job.portraitMonth === item.month &&
            ['queued', 'running'].includes(job.status) &&
            job.evidenceIds.includes(evidenceId),
        ) &&
        !item.versions.some((version) => version.sourceIds.includes(evidenceId)) &&
        !item.feedback.some((entry) => entry.sourceIds.includes(evidenceId)),
    ),
    jobs: library.jobs.map((job) =>
      (job.evidenceIds.includes(evidenceId) || (job.pageId && affected.has(job.pageId))) &&
      ['queued', 'running'].includes(job.status)
        ? { ...job, status: 'cancelled' }
        : job,
    ),
    tombstones: [
      ...library.tombstones.filter((item) => item.id !== evidenceId),
      { id: evidenceId, deletedAt: now, serviceUrls },
    ],
    sourceOutbox: library.sourceOutbox.filter((item) => item.evidenceId !== evidenceId),
    bookOutbox: library.bookOutbox.filter((item) => !bookDates.has(item.header.date)),
    bookInbox: library.bookInbox.filter((item) => !bookDates.has(item.manifest.date)),
    bookLinks: library.bookLinks.filter((item) => !bookDates.has(item.date)),
    sourceReplicas: library.sourceReplicas.filter((item) => item.sourceId !== evidenceId),
    sourceDownloads: library.sourceDownloads.filter((item) => item.remote.source.id !== evidenceId),
    sourceConflicts: library.sourceConflicts.filter(
      (item) => item.remote.source.id !== evidenceId && item.localSource?.id !== evidenceId,
    ),
  };
}

export function deleteEvidence(library: Library, evidenceId: string, now: string): Library {
  return evidenceDeletionIds(library, evidenceId).reduce(
    (current, id) => deleteOneEvidence(current, id, now),
    library,
  );
}

export function restoreVersion(library: Library, pageId: string, versionId: string, now: string): Library {
  return {
    ...library,
    pages: library.pages.map((page) => {
      if (page.id !== pageId) return page;
      if (page.status === 'locked') throw new Error('PAGE_LOCKED');
      if (!page.versions.some((version) => version.id === versionId)) throw new Error('INVALID_PAGE_VERSION');
      return {
        ...page,
        currentVersionId: versionId,
        revision: page.revision + 1,
        updatedAt: now,
        status: 'accepted',
        syncIntent: 'human',
      };
    }),
  };
}

export function markdownBook(library: Library): string {
  const pages = [...library.pages].sort((a, b) => a.date.localeCompare(b.date));
  const months = new Set<string>();
  return (
    `# ${library.settings.bookTitle}\n\n` +
    pages
      .map((page) => {
        const version = currentVersion(page);
        const month = page.date.slice(0, 7);
        const preface = months.has(month) ? '' : portraitMarkdown(library, month);
        months.add(month);
        return `${preface}## ${page.date} · ${version.title}\n\n${version.statements.map((item) => item.text).join('\n\n')}\n\n${version.source === 'ai' ? `*AI 生成 · ${version.model} · ${page.status === 'unreviewed' ? '未校订' : '已校订'}*\n\n` : ''}${version.imaginedText ? `> 想象 · AI 生成 / 虚构\n> ${version.imaginedText}\n\n` : ''}${page.notes.map((note) => `后来补的一句话（${note.createdAt.slice(0, 10)}）：${note.text}\n\n`).join('')}`;
      })
      .join('---\n\n')
  );
}
