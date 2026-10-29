import { z } from 'zod';
import { currentVersion, shareSourceCurrent, type Library, type Job } from './index';

export const ILLUSTRATION_PROMPT_VERSION = 'illustration-0.2.0';
export const illustrationStyleSchema = z.enum(['hand-drawn', 'watercolor', 'crayon', 'film']);
export type IllustrationStyle = z.infer<typeof illustrationStyleSchema>;
export const illustrationStyles: Record<IllustrationStyle, string> = {
  'hand-drawn': '手绘',
  watercolor: '水彩',
  crayon: '蜡笔',
  film: '胶片感',
};
export const generatedImageSchema = z.object({
  assetId: z.string().regex(/^art-[a-f0-9]{32}$/),
  mimeType: z.literal('image/png'),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
  width: z.number().int().min(64).max(2048),
  height: z.number().int().min(64).max(2048),
});
export type GeneratedImage = z.infer<typeof generatedImageSchema>;
export const illustrationReviewSchema = z
  .object({
    safe: z.boolean(),
    hasPeople: z.boolean(),
    identifiablePeople: z.boolean(),
    photorealistic: z.boolean(),
    readableText: z.boolean(),
    identifyingDetails: z.boolean(),
    reason: z.string().max(500),
  })
  .strict();
export type IllustrationReview = z.infer<typeof illustrationReviewSchema>;
export function illustrationReviewPasses(review: IllustrationReview, level?: 1 | 2 | 3 | 4): boolean {
  return (
    review.safe &&
    !review.identifiablePeople &&
    !review.photorealistic &&
    !review.readableText &&
    !review.identifyingDetails &&
    (!(level && level < 4) || !review.hasPeople)
  );
}

export const illustrationSchema = z.object({
  id: z.string().min(1).max(100),
  pageId: z.string().min(1).max(100),
  sourceVersionId: z.string().min(1).max(100),
  sourceRevision: z.number().int().positive(),
  evidenceIds: z.array(z.string().min(1).max(100)).min(1).max(500),
  shareId: z.string().min(1).max(100).optional(),
  shareRevision: z.number().int().positive().optional(),
  style: illustrationStyleSchema,
  fragment: z.string().trim().min(1).max(2000),
  image: generatedImageSchema.optional(),
  prompt: z.string().max(4000).default(''),
  alt: z.string().max(200).default(''),
  model: z.string().max(200).default(''),
  review: illustrationReviewSchema.optional(),
  serverValidated: z.boolean().default(false),
  reviewed: z.boolean().default(false),
  createdAt: z.iso.datetime({ offset: true }),
});
export type Illustration = z.infer<typeof illustrationSchema>;
export type ShareIllustrationPayload = {
  id: string;
  checksum: string;
  base64: string;
  label: 'AI 插画 / 非实拍';
};
export function illustrationCurrent(library: Library, art: Illustration): boolean {
  const page = library.pages.find((item) => item.id === art.pageId);
  const share = library.shares.find((item) => item.id === art.shareId);
  return Boolean(
    page &&
      currentVersion(page).id === art.sourceVersionId &&
      page.revision === art.sourceRevision &&
      art.evidenceIds.every(
        (id) => page.evidenceIds.includes(id) && library.evidence.some((source) => source.id === id),
      ) &&
      (!art.shareId || (share && share.revision === art.shareRevision && shareSourceCurrent(library, share))),
  );
}
export function illustrationFingerprint(art: Illustration): string {
  return JSON.stringify([
    art.id,
    art.pageId,
    art.sourceVersionId,
    art.sourceRevision,
    art.evidenceIds,
    art.shareId,
    art.shareRevision,
    art.style,
    art.fragment,
  ]);
}
export function applyIllustration(
  library: Library,
  job: Job,
  output: { image: GeneratedImage; prompt: string; alt: string; model: string; review: IllustrationReview },
): Library {
  const art = library.illustrations.find((item) => item.id === job.illustrationId);
  const share = library.shares.find((item) => item.id === art?.shareId);
  if (
    !art ||
    job.kind !== 'illustration' ||
    !illustrationCurrent(library, art) ||
    illustrationFingerprint(art) !== job.fingerprint
  )
    throw new Error('STALE_RESULT');
  if (!illustrationReviewPasses(illustrationReviewSchema.parse(output.review), share?.level))
    throw new Error('IMAGE_REVIEW_FAILED');
  return {
    ...library,
    illustrations: library.illustrations.map((item) =>
      item.id === art.id
        ? illustrationSchema.parse({ ...item, ...output, serverValidated: true, reviewed: false })
        : item,
    ),
  };
}
