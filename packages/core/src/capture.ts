import { z } from 'zod';
import { dateSchema } from './dates';

const id = z.string().min(1).max(100);
export const captureDraftSchema = z
  .object({
    id,
    type: z.enum(['photo', 'voice']),
    assetId: id,
    occurredOn: dateSchema,
    capturedAt: z.iso.datetime({ offset: true }),
    timezone: z.string().min(1).max(100),
    mimeType: z.enum([
      'image/jpeg',
      'image/png',
      'image/webp',
      'audio/mp4',
      'audio/m4a',
      'audio/webm',
      'audio/wav',
      'audio/mpeg',
      'audio/x-m4a',
    ]),
    originalName: z.string().max(255),
    status: z.enum(['recording', 'ready', 'interrupted', 'unavailable']),
    recovered: z.boolean().default(false),
    temporaryUri: z.string().max(14000100).optional(),
    durationMs: z.number().int().min(1).max(1800000).optional(),
    chunks: z
      .array(
        z.object({
          assetId: id,
          checksum: z.string().regex(/^[a-f0-9]{64}$/),
          bytes: z.number().int().positive().max(10000000),
        }),
      )
      .max(1000),
    revision: z.number().int().positive(),
  })
  .superRefine((draft, context) => {
    if (draft.chunks.reduce((sum, chunk) => sum + chunk.bytes, 0) > 10000000)
      context.addIssue({ code: 'custom', message: 'Capture exceeds media limit' });
    if (new Set(draft.chunks.map((chunk) => chunk.assetId)).size !== draft.chunks.length)
      context.addIssue({ code: 'custom', message: 'Duplicate capture chunk' });
    if (draft.type === 'photo' ? !draft.mimeType.startsWith('image/') : !draft.mimeType.startsWith('audio/'))
      context.addIssue({ code: 'custom', message: 'Capture media type mismatch' });
  });
export type CaptureDraft = z.infer<typeof captureDraftSchema>;
export function captureFingerprint(draft: CaptureDraft): string {
  return JSON.stringify([draft.id, draft.revision, draft.status, draft.chunks, draft.durationMs]);
}
