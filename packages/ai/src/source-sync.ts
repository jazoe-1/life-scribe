import { z } from 'zod';
import { evidenceSchema, syncedSourceSchema } from '@life/core';
import { MEDIA_PART_SIZE } from './media-protocol';
export {
  storagePolicySchema,
  storageDisclosureSchema,
  sourceReceiptSchema,
  type StoragePolicy,
  type StorageDisclosure,
  type SourceReceipt,
  syncedSourceSchema,
  type SyncedSource,
} from '@life/core';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const sourcePutSchema = z
  .object({
    source: evidenceSchema.strict(),
    assetChecksum: digest.optional(),
    authorizedStorage: digest,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.source.type === 'text') {
      if (value.source.assetId || value.assetChecksum || value.source.mimeType)
        context.addIssue({ code: 'custom', message: 'Text cannot carry a media manifest' });
    } else if (!value.source.assetId || !value.source.mimeType || !value.assetChecksum) {
      context.addIssue({ code: 'custom', message: 'Media requires a complete asset manifest' });
    }
  });
export type SourcePut = z.infer<typeof sourcePutSchema>;
export const sourceChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('source'), version: z.number().int().positive(), value: syncedSourceSchema }),
  z.object({
    kind: z.literal('deleted'),
    version: z.number().int().positive(),
    id: z.string().min(1).max(100),
    deletedAt: z.iso.datetime().optional(),
  }),
]);
export type SourceChange = z.infer<typeof sourceChangeSchema>;
export const sourceChangesSchema = z.object({
  scopeId: digest,
  version: z.number().int().nonnegative(),
  changes: z.array(sourceChangeSchema).max(50),
  nextAfter: z.number().int().nonnegative().optional(),
});
export const sourceDetailSchema = z.object({
  scopeId: digest,
  version: z.number().int().nonnegative(),
  value: syncedSourceSchema,
});
export const sourcePartSchema = z.object({
  scopeId: digest,
  version: z.number().int().nonnegative(),
  id: z.string().min(1).max(100),
  index: z.number().int().nonnegative(),
  count: z.number().int().positive(),
  encodedLength: z.number().int().min(4).max(13333336),
  checksum: digest,
  partChecksum: digest,
  base64: z.string().min(4).max(MEDIA_PART_SIZE),
});
