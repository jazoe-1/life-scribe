import { z } from 'zod';
import { automationPolicySchema } from './automation';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().min(1).max(100);
export const SOURCE_TRANSFER_PART_SIZE = 262144;
export const storagePolicySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    region: z.string().trim().min(1).max(200).optional(),
    retention: z.string().trim().min(1).max(1500).optional(),
    backups: z.string().trim().min(1).max(1500).optional(),
    privacyUrl: z.string().url().max(2000).optional(),
  })
  .strict();
export type StoragePolicy = z.infer<typeof storagePolicySchema>;
export const storageDisclosureSchema = z.object({
  revision: digest,
  policy: storagePolicySchema,
  scopeId: digest.optional(),
  bookProtocol: z.literal(1).optional(),
});
export type StorageDisclosure = z.infer<typeof storageDisclosureSchema>;
export const sourceReceiptSchema = z
  .object({
    id,
    fingerprint: digest,
    version: z.number().int().positive(),
    savedAt: z.iso.datetime(),
    storageRevision: digest,
    storageDisclosure: storageDisclosureSchema.optional(),
  })
  .refine(
    (value) => !value.storageDisclosure || value.storageDisclosure.revision === value.storageRevision,
    'Receipt storage disclosure mismatch',
  );
export type SourceReceipt = z.infer<typeof sourceReceiptSchema>;
export const sourceAssetSchema = z.object({
  id,
  mimeType: z.enum([
    'image/jpeg',
    'image/png',
    'image/webp',
    'audio/mp4',
    'audio/m4a',
    'audio/webm',
    'audio/wav',
    'audio/mpeg',
  ]),
  encodedLength: z
    .number()
    .int()
    .min(4)
    .max(13333336)
    .refine((value) => value % 4 === 0),
  checksum: digest,
  durationMs: z.number().int().min(1).max(1800000).optional(),
});
export type SourceAsset = z.infer<typeof sourceAssetSchema>;
export const sourceSyncPolicySchema = z.object({
  direction: z.enum(['upload', 'both']).default('upload'),
  book: z.boolean().default(false),
  schedule: z.enum(['manual', 'when-ready', 'daily']).default('manual'),
  timezone: automationPolicySchema.shape.timezone,
  time: automationPolicySchema.shape.time,
  wifiOnly: z.boolean().default(true),
  chargingOnly: z.boolean().default(false),
  types: z
    .object({ text: z.boolean(), photos: z.boolean(), audio: z.boolean() })
    .default({ text: true, photos: false, audio: false }),
});
export type SourceSyncPolicy = z.infer<typeof sourceSyncPolicySchema>;
export const sourceSyncGrantSchema = z
  .object({
    id,
    serviceUrl: z.string().min(1).max(2000),
    storageRevision: digest,
    disclosure: storageDisclosureSchema.optional(),
    policy: sourceSyncPolicySchema,
    authorizedAt: z.iso.datetime(),
  })
  .refine(
    (value) => !value.disclosure || value.disclosure.revision === value.storageRevision,
    'Grant storage disclosure mismatch',
  );
export const sourceOutboxSchema = z.object({
  id,
  evidenceId: id,
  grantId: id,
  serviceUrl: z.string().min(1).max(2000),
  fingerprint: digest,
  sourceHash: digest,
  assetChecksum: digest.optional(),
  status: z.enum(['queued', 'uploading', 'uploaded', 'failed', 'cancelled']),
  progress: z.number().min(0).max(1).default(0),
  attempts: z.number().int().nonnegative().default(0),
  nextAttemptAt: z.iso.datetime().optional(),
  errorCode: z.string().max(100).optional(),
  receipt: sourceReceiptSchema.optional(),
  createdAt: z.iso.datetime(),
});
export type SourceOutbox = z.infer<typeof sourceOutboxSchema>;
export const sourcePeerSchema = z.object({
  serviceUrl: z.string().min(1).max(2000),
  scopeId: digest,
  grantId: id,
  after: z.number().int().nonnegative().default(0),
  snapshotVersion: z.number().int().nonnegative().optional(),
  windowKey: z.string().max(200).optional(),
  completedAt: z.iso.datetime().optional(),
  checkedAt: z.iso.datetime(),
  errorCode: z.string().max(100).optional(),
});
export type SourcePeer = z.infer<typeof sourcePeerSchema>;
export const sourceReplicaSchema = z.object({
  serviceUrl: z.string().min(1).max(2000),
  scopeId: digest,
  sourceId: id,
  sourceHash: digest,
  fingerprint: digest,
  receipt: sourceReceiptSchema,
  receivedAt: z.iso.datetime(),
});
export type SourceReplica = z.infer<typeof sourceReplicaSchema>;
export const sourceSyncStatusSchema = z.object({
  checkedAt: z.iso.datetime(),
  errorCode: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{0,79}$/)
    .optional(),
  reason: z.enum([
    'disabled',
    'paused',
    'offline',
    'wifi',
    'charging',
    'authorization',
    'disclosure',
    'idle',
    'working',
    'error',
    'deferred',
  ]),
});
export type SourceSyncReason = z.infer<typeof sourceSyncStatusSchema>['reason'];
