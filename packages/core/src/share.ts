import { z } from 'zod';
import { currentVersion, type Job, type Library, type Page } from './index';

export const SHARE_PROMPT_VERSION = 'redaction-0.2.0';
export const shareLevelSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export const shareCandidateSchema = z
  .object({ title: z.string().min(1).max(60), text: z.string().min(1).max(12000) })
  .strict();
export const privacyRiskSchema = z
  .object({
    category: z.enum(['contact', 'person', 'location', 'date', 'third-party', 'unique-detail', 'other']),
    excerpt: z.string().max(200),
    reason: z.string().min(1).max(500),
  })
  .strict();
export const privacyReportSchema = z
  .object({
    score: z.number().int().min(0).max(100),
    risks: z.array(privacyRiskSchema).max(40),
    hasOtherPeople: z.boolean(),
  })
  .strict();
export type PrivacyReport = z.infer<typeof privacyReportSchema>;
export type PrivacyRisk = z.infer<typeof privacyRiskSchema>;
export const shareSchema = z.object({
  id: z.string().min(1).max(100),
  pageId: z.string().min(1).max(100),
  sourceVersionId: z.string().min(1).max(100),
  sourceRevision: z.number().int().positive(),
  evidenceIds: z.array(z.string().min(1).max(100)).min(1),
  originalTitle: z.string().max(80),
  originalText: z.string().max(1000000),
  sourceHasFiction: z.boolean(),
  /** Whether a published copy may receive one-to-one letters. */
  receiveLetters: z.boolean().optional(),
  level: shareLevelSchema,
  title: z.string().max(60),
  text: z.string().max(12000),
  privateTerms: z.array(z.string().min(1).max(100)).max(50),
  revision: z.number().int().positive(),
  model: z.string().max(200),
  reviewedPrivacy: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
  check: z
    .object({
      report: privacyReportSchema,
      revision: z.number().int().positive(),
      model: z.string().max(200),
      createdAt: z.iso.datetime({ offset: true }),
    })
    .optional(),
});
export type ShareDocument = z.infer<typeof shareSchema>;
export type SharePayload = { title: string; text: string; fiction: boolean; revision: number; label: string };

export const SHARE_CARD_TEXT_LIMIT = 1200;
export const SHARE_CARD_COUNT_LIMIT = 12;
export type ShareCard = SharePayload & { index: number; total: number };

function splitParagraph(text: string, limit: number): string[] {
  const parts: string[] = [];
  let remaining = text.trim();
  while (remaining.length > limit) {
    const candidate = remaining.slice(0, limit + 1);
    const boundary = Math.max(
      candidate.lastIndexOf('。'),
      candidate.lastIndexOf('！'),
      candidate.lastIndexOf('？'),
      candidate.lastIndexOf('. '),
      candidate.lastIndexOf(' '),
    );
    const cut = boundary > Math.floor(limit * 0.55) ? boundary + 1 : limit;
    parts.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) parts.push(remaining);
  return parts;
}

/**
 * Split a checked share into local export cards without changing its content.
 * Paragraph boundaries are preferred; every card is independently bounded and
 * privacy-scanned so callers cannot turn a long unsafe share into a safe-looking
 * multi-card export. A normal short share returns one card unchanged.
 */
export function splitShareCards(
  payload: SharePayload,
  options: { privateTerms?: string[]; maxCharacters?: number; maxCards?: number } = {},
): ShareCard[] {
  const limit = options.maxCharacters ?? SHARE_CARD_TEXT_LIMIT;
  const maxCards = options.maxCards ?? SHARE_CARD_COUNT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > SHARE_CARD_TEXT_LIMIT)
    throw new Error('SHARE_CARD_LIMIT_INVALID');
  if (!Number.isInteger(maxCards) || maxCards < 1 || maxCards > SHARE_CARD_COUNT_LIMIT)
    throw new Error('SHARE_CARD_LIMIT_INVALID');
  if (!payload.title.trim() || !payload.text.trim() || payload.text.length > 12000)
    throw new Error('SHARE_INPUT_TOO_LARGE');
  if (scanSharePrivacy(payload.title, payload.text, options.privateTerms).length)
    throw new Error('SHARE_REVIEW_REQUIRED');
  const paragraphs = payload.text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .flatMap((part) => splitParagraph(part, limit));
  const chunks: string[] = [];
  for (const paragraph of paragraphs) {
    const previous = chunks.at(-1);
    if (previous && previous.length + 2 + paragraph.length <= limit)
      chunks[chunks.length - 1] = `${previous}\n\n${paragraph}`;
    else chunks.push(paragraph);
  }
  if (chunks.length > maxCards) throw new Error('SHARE_CARD_LIMIT_REACHED');
  return chunks.map((text, index) => {
    const suffix = chunks.length > 1 ? ` (${index + 1}/${chunks.length})` : '';
    const title = `${payload.title}${suffix}`.slice(0, 60).trim();
    return { ...payload, title, text, index: index + 1, total: chunks.length };
  });
}

export function pageShareText(page: Page): string {
  const version = currentVersion(page);
  return (
    version.statements.map((item) => item.text).join('\n\n') +
    (version.imaginedText ? `\n\n【想象 / 虚构】\n${version.imaginedText}` : '')
  );
}
export function newShare(page: Page, id: string, now: string, receiveLetters = false): ShareDocument {
  const version = currentVersion(page);
  return {
    id,
    pageId: page.id,
    sourceVersionId: version.id,
    sourceRevision: page.revision,
    evidenceIds: page.evidenceIds,
    originalTitle: version.title,
    originalText: pageShareText(page),
    sourceHasFiction: Boolean(version.imaginedText),
    receiveLetters,
    level: 2,
    title: '',
    text: '',
    privateTerms: [],
    revision: 1,
    model: '',
    reviewedPrivacy: false,
    createdAt: now,
  };
}
export function shareSourceCurrent(library: Library, share: ShareDocument): boolean {
  const page = library.pages.find((item) => item.id === share.pageId);
  return Boolean(
    page &&
      page.revision === share.sourceRevision &&
      page.currentVersionId === share.sourceVersionId &&
      share.evidenceIds.every((id) => library.evidence.some((source) => source.id === id)),
  );
}
export function shareFingerprint(share: ShareDocument): string {
  return `${share.id}:${share.sourceVersionId}:${share.sourceRevision}:${share.revision}`;
}

export function scanSharePrivacy(title: string, text: string, privateTerms: string[] = []): PrivacyRisk[] {
  // Local pattern checks supplement named-entity analysis; they do not claim to identify every person.
  const value = `${title}\n${text}`.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '');
  const patterns: { category: PrivacyRisk['category']; pattern: RegExp; reason: string }[] = [
    {
      category: 'contact',
      pattern: /(?:data:(?:image|audio|video)\/|blob:|file:|content:\/\/)[^\s<>]*/gi,
      reason: '仍有原始媒体或本机文件地址。',
    },
    { category: 'contact', pattern: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, reason: '仍有电子邮箱。' },
    {
      category: 'contact',
      pattern: /(?:https?:\/\/|www\.)[^\s<>]+/gi,
      reason: '仍有网址，可能指向身份或联系方式。',
    },
    {
      category: 'contact',
      pattern: /(?:\+?\d[\d ()-]{6,}\d)/g,
      reason: '仍有长数字串，可能是电话、账号或证件号码。',
    },
    {
      category: 'contact',
      pattern: /(?:微信|微信号|手机号|电话|QQ|WeChat|wechat)\s*[:：]?\s*[A-Za-z0-9_-]{4,}/g,
      reason: '仍有联系方式或社交账号线索。',
    },
    {
      category: 'date',
      pattern: /(?:\d{4}[-/.年]\s*\d{1,2}[-/.月]\s*\d{1,2}日?|\d{1,2}月\d{1,2}[日号])/g,
      reason: '精确日期可能与其他信息组合定位个人，可改为季节。',
    },
    {
      category: 'location',
      pattern: /[\p{Script=Han}A-Za-z0-9]{2,}(?:路|街|巷|弄|小区|大厦)\s*\d+(?:号|栋|室)?/gu,
      reason: '仍有精确地址线索。',
    },
    {
      category: 'location',
      pattern: /[-+]?\d{1,3}\.\d{4,}\s*[,，]\s*[-+]?\d{1,3}\.\d{4,}/g,
      reason: '仍有坐标线索。',
    },
  ];
  const risks: PrivacyRisk[] = [];
  for (const item of patterns)
    for (const match of value.matchAll(item.pattern)) {
      if (risks.length >= 40) break;
      risks.push({ category: item.category, excerpt: match[0].slice(0, 200), reason: item.reason });
    }
  for (const term of privateTerms) {
    const normalized = term.normalize('NFKC').trim();
    if (normalized && value.toLocaleLowerCase().includes(normalized.toLocaleLowerCase()))
      risks.push({ category: 'person', excerpt: term.slice(0, 200), reason: '仍含有你标记为需要隐去的词。' });
  }
  return risks.slice(0, 40);
}

export function combinePrivacyReport(
  report: PrivacyReport,
  title: string,
  text: string,
  privateTerms: string[],
): PrivacyReport {
  const local = scanSharePrivacy(title, text, privateTerms);
  const risks = [
    ...new Map(
      [...local, ...report.risks].map((risk) => [`${risk.category}:${risk.excerpt}:${risk.reason}`, risk]),
    ).values(),
  ];
  return {
    score: local.length ? Math.max(80, report.score) : report.score,
    hasOtherPeople: report.hasOtherPeople,
    risks: risks.slice(0, 40),
  };
}

export function applyShare(
  library: Library,
  job: Job,
  candidate: z.infer<typeof shareCandidateSchema>,
  report: PrivacyReport,
  model: string,
  now: string,
): Library {
  const share = library.shares.find((item) => item.id === job.shareId);
  if (
    !share ||
    job.kind !== 'share' ||
    share.revision !== job.inputRevision ||
    shareFingerprint(share) !== job.fingerprint ||
    !shareSourceCurrent(library, share)
  )
    throw new Error('STALE_RESULT');
  const parsed = shareCandidateSchema.parse(candidate);
  if (job.shareOperation === 'check' && (parsed.title !== share.title || parsed.text !== share.text))
    throw new Error('SHARE_CHECK_CHANGED');
  const checked = combinePrivacyReport(
    privacyReportSchema.parse(report),
    parsed.title,
    parsed.text,
    share.privateTerms,
  );
  const revision = share.revision + 1;
  return {
    ...library,
    shares: library.shares.map((item) =>
      item.id === share.id
        ? {
            ...item,
            ...parsed,
            revision,
            model,
            reviewedPrivacy: false,
            check: { report: checked, revision, model, createdAt: now },
          }
        : item,
    ),
  };
}

export function approvedShare(library: Library, shareId: string): SharePayload {
  const share = library.shares.find((item) => item.id === shareId);
  if (!share || !shareSourceCurrent(library, share)) throw new Error('SHARE_STALE');
  if (
    !share.title.trim() ||
    !share.text.trim() ||
    !share.reviewedPrivacy ||
    !share.check ||
    share.check.revision !== share.revision ||
    share.check.report.score > 0 ||
    share.check.report.risks.length > 0 ||
    scanSharePrivacy(share.title, share.text, share.privateTerms).length
  )
    throw new Error('SHARE_REVIEW_REQUIRED');
  const fiction = share.level === 4 || share.sourceHasFiction;
  return {
    title: share.title,
    text: share.text,
    fiction,
    revision: share.revision,
    label: fiction ? '虚构 / AI 生成' : 'AI 辅助脱敏 · 本人已核对',
  };
}
