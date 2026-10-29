import { z } from 'zod';
import { scanSharePrivacy, type PrivacyReport, type ShareDocument, type SharePayload } from './share';

const id = z.string().min(1).max(100);
const isoTime = z.iso.datetime({ offset: true });

export const communityPublicationStatusSchema = z.enum([
  'draft',
  'pending_review',
  'published',
  'revoked',
  'removed',
]);
export type CommunityPublicationStatus = z.infer<typeof communityPublicationStatusSchema>;

export const communityModerationStatusSchema = z.enum(['pending', 'approved', 'rejected', 'removed']);
export type CommunityModerationStatus = z.infer<typeof communityModerationStatusSchema>;

export const communityPublicationSchema = z
  .object({
    id,
    shareId: id,
    pageId: id.optional(),
    anonymousId: z.string().regex(/^旅人-\d{4}$/),
    title: z.string().min(1).max(60),
    text: z.string().min(1).max(1200),
    fiction: z.boolean(),
    receiveLetters: z.boolean().optional(),
    aiLabel: z.string().min(1).max(80),
    status: communityPublicationStatusSchema.default('pending_review'),
    moderation: communityModerationStatusSchema.default('pending'),
    moderationReason: z.string().max(500).optional(),
    createdAt: isoTime,
    publishedAt: isoTime.optional(),
    revokedAt: isoTime.optional(),
    removedAt: isoTime.optional(),
  })
  .strict();
export type CommunityPublication = z.infer<typeof communityPublicationSchema>;

export const communityResonanceSchema = z
  .object({
    publicationId: id,
    readerId: id,
    createdAt: isoTime,
  })
  .strict();
export type CommunityResonance = z.infer<typeof communityResonanceSchema>;

export const communityReportSchema = z
  .object({
    id,
    publicationId: id,
    reporterId: id,
    reason: z.string().min(1).max(500),
    createdAt: isoTime,
    status: z.enum(['pending', 'reviewed']).default('pending'),
  })
  .strict();
export type CommunityReport = z.infer<typeof communityReportSchema>;

export const communityBlockSchema = z
  .object({ publicationId: id, blockerId: id, createdAt: isoTime })
  .strict();
export type CommunityBlock = z.infer<typeof communityBlockSchema>;

export const weeklyIssueSchema = z
  .object({
    id,
    issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    title: z.string().min(1).max(80),
    publicationIds: z.array(id).min(1).max(50),
    status: z.enum(['draft', 'published', 'archived']).default('draft'),
    createdAt: isoTime,
    publishedAt: isoTime.optional(),
  })
  .strict();
export type WeeklyIssue = z.infer<typeof weeklyIssueSchema>;

export type CommunityDecision = { ok: true } | { ok: false; error: CommunityError };
export type CommunityError =
  | 'SHARE_NOT_APPROVED'
  | 'PRIVATE_MEDIA_FORBIDDEN'
  | 'PUBLICATION_NOT_FOUND'
  | 'PUBLICATION_NOT_PUBLISHED'
  | 'ALREADY_RESONATED'
  | 'CANNOT_REVOKE'
  | 'MODERATION_REQUIRED'
  | 'ISSUE_EMPTY'
  | 'ISSUE_TOO_LARGE';

const ANONYMOUS_ID = /^旅人-\d{4}$/;

export function anonymousTravelerId(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 9999) throw new Error('INVALID_ANONYMOUS_ID');
  return `旅人-${String(value).padStart(4, '0')}`;
}

export function communityPayload(
  share: SharePayload,
): Pick<CommunityPublication, 'title' | 'text' | 'fiction' | 'aiLabel'> {
  return {
    title: share.title,
    text: share.text,
    fiction: share.fiction,
    aiLabel: share.label,
  };
}

export function moderationReport(publication: Pick<CommunityPublication, 'title' | 'text'>): PrivacyReport {
  const risks = scanSharePrivacy(publication.title, publication.text);
  return {
    score: risks.length ? Math.min(100, risks.length * 25) : 0,
    risks,
    hasOtherPeople: risks.some((risk) => risk.category === 'person' || risk.category === 'third-party'),
  };
}

export function canSubmitPublication(share: ShareDocument, report?: PrivacyReport): CommunityDecision {
  if (!share.reviewedPrivacy || !share.check || share.check.revision !== share.revision)
    return { ok: false, error: 'SHARE_NOT_APPROVED' };
  if (share.check.report.risks.length || share.check.report.score > 0)
    return { ok: false, error: 'PRIVATE_MEDIA_FORBIDDEN' };
  const local = report ?? moderationReport({ title: share.title, text: share.text });
  if (local.risks.length || local.score > 0) return { ok: false, error: 'MODERATION_REQUIRED' };
  return { ok: true };
}

export function createPublication(
  share: ShareDocument,
  anonymousId: string,
  now: string,
): CommunityPublication {
  if (!ANONYMOUS_ID.test(anonymousId)) throw new Error('INVALID_ANONYMOUS_ID');
  const decision = canSubmitPublication(share);
  if (!decision.ok) throw new Error(decision.error);
  return communityPublicationSchema.parse({
    id: `publication-${share.id}`,
    shareId: share.id,
    pageId: share.pageId,
    anonymousId,
    title: share.title,
    text: share.text,
    fiction: share.level === 4 || share.sourceHasFiction,
    receiveLetters: Boolean(share.receiveLetters),
    aiLabel: share.level === 4 || share.sourceHasFiction ? '虚构 / AI 生成' : 'AI 辅助脱敏 · 本人已核对',
    status: 'pending_review',
    moderation: 'pending',
    createdAt: now,
  });
}

export function reviewPublication(
  publication: CommunityPublication,
  approved: boolean,
  now: string,
  reason?: string,
): CommunityPublication {
  if (publication.status === 'revoked' || publication.status === 'removed') return publication;
  if (!approved)
    return communityPublicationSchema.parse({
      ...publication,
      status: 'draft',
      moderation: 'rejected',
      moderationReason: reason ?? '未通过社区审核',
    });
  return communityPublicationSchema.parse({
    ...publication,
    status: 'published',
    moderation: 'approved',
    moderationReason: undefined,
    publishedAt: publication.publishedAt ?? now,
  });
}

/**
 * Change whether a published page accepts one-to-one letters. The setting is
 * deliberately separate from share editing so a live publication can be
 * closed without creating a new public copy. Revoked or pending publications
 * cannot be changed through this operation.
 */
export function setPublicationReceiveLetters(
  publication: CommunityPublication,
  receiveLetters: boolean,
): CommunityPublication {
  if (publication.status === 'revoked' || publication.status === 'removed')
    throw new Error('PUBLICATION_REVOKED');
  if (publication.status !== 'published') throw new Error('PUBLICATION_NOT_PUBLISHED');
  return communityPublicationSchema.parse({ ...publication, receiveLetters });
}

export function revokePublication(publication: CommunityPublication, now: string): CommunityPublication {
  if (publication.status === 'removed') throw new Error('CANNOT_REVOKE');
  if (publication.status === 'revoked') return publication;
  return communityPublicationSchema.parse({ ...publication, status: 'revoked', revokedAt: now });
}

export function removePublication(
  publication: CommunityPublication,
  now: string,
  reason: string,
): CommunityPublication {
  return communityPublicationSchema.parse({
    ...publication,
    status: 'removed',
    moderation: 'removed',
    moderationReason: reason,
    removedAt: now,
  });
}

export function addResonance(
  publication: CommunityPublication,
  existing: CommunityResonance[],
  readerId: string,
  now: string,
): { decision: CommunityDecision; resonance?: CommunityResonance } {
  if (publication.status !== 'published')
    return { decision: { ok: false, error: 'PUBLICATION_NOT_PUBLISHED' } };
  if (existing.some((item) => item.publicationId === publication.id && item.readerId === readerId))
    return { decision: { ok: false, error: 'ALREADY_RESONATED' } };
  const resonance = communityResonanceSchema.parse({
    publicationId: publication.id,
    readerId,
    createdAt: now,
  });
  return { decision: { ok: true }, resonance };
}

export function resonanceCountForAuthor(
  publication: CommunityPublication,
  resonances: CommunityResonance[],
): number {
  if (publication.status !== 'published') return 0;
  return new Set(
    resonances.filter((item) => item.publicationId === publication.id).map((item) => item.readerId),
  ).size;
}

export function reportPublication(
  publication: Pick<CommunityPublication, 'id' | 'status'>,
  existing: CommunityReport[],
  reporterId: string,
  reason: string,
  now: string,
): CommunityReport {
  if (publication.status !== 'published') throw new Error('PUBLICATION_NOT_PUBLISHED');
  if (existing.some((item) => item.publicationId === publication.id && item.reporterId === reporterId))
    throw new Error('ALREADY_REPORTED');
  return communityReportSchema.parse({
    id: `report-${publication.id}-${reporterId}`,
    publicationId: publication.id,
    reporterId,
    reason: reason.trim(),
    createdAt: now,
  });
}

export function blockPublication(
  publication: Pick<CommunityPublication, 'id'>,
  existing: CommunityBlock[],
  blockerId: string,
  now: string,
): CommunityBlock {
  return (
    existing.find((item) => item.publicationId === publication.id && item.blockerId === blockerId) ??
    communityBlockSchema.parse({ publicationId: publication.id, blockerId, createdAt: now })
  );
}

export function createWeeklyIssue(
  issueDate: string,
  publicationIds: string[],
  title: string,
  now: string,
): WeeklyIssue {
  if (!publicationIds.length) throw new Error('ISSUE_EMPTY');
  if (publicationIds.length > 50) throw new Error('ISSUE_TOO_LARGE');
  return weeklyIssueSchema.parse({
    id: `issue-${issueDate}`,
    issueDate,
    title,
    publicationIds: [...new Set(publicationIds)],
    status: 'draft',
    createdAt: now,
  });
}

export function publishWeeklyIssue(issue: WeeklyIssue, now: string): WeeklyIssue {
  if (!issue.publicationIds.length) throw new Error('ISSUE_EMPTY');
  return weeklyIssueSchema.parse({ ...issue, status: 'published', publishedAt: issue.publishedAt ?? now });
}
