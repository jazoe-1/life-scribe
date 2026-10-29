import { z } from 'zod';
import { assetSchema } from '@life/ai';
import { SOURCE_TRANSFER_PART_SIZE } from '@life/core';
export const BOOK_PART_MIME = 'application/vnd.life-scribe.book-part+base64' as const;
export const backupAssetSchema = z.union([
  assetSchema,
  z
    .object({
      id: z.string().min(1).max(100),
      mimeType: z.literal(BOOK_PART_MIME),
      base64: z.string().min(4).max(SOURCE_TRANSFER_PART_SIZE),
    })
    .strict(),
]);
export type BackupAsset = z.infer<typeof backupAssetSchema>;
