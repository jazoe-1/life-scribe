import { z } from 'zod';
import {
  currentVersion,
  evidenceFingerprint,
  type Enrichment,
  type Evidence,
  type Job,
  type Library,
} from './index';

export const PORTRAIT_PROMPT_VERSION = 'portrait-0.2.0';
export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const citationSchema = z
  .object({
    evidenceId: z.string().min(1).max(100),
    field: z.enum(['text', 'transcript', 'observation']),
    quote: z.string().min(1).max(500),
  })
  .strict();
const claim = z
  .object({
    text: z.string().min(1).max(500),
    kind: z.enum(['theme', 'emotion', 'relationship', 'wish', 'fantasy']),
    citations: z.array(citationSchema).min(1).max(8),
  })
  .strict();
export const portraitDraftSchema = z
  .object({
    title: z.string().min(1).max(80),
    real: z.array(claim.extend({ kind: z.enum(['theme', 'emotion', 'relationship']) })).max(8),
    imagined: z.array(claim.extend({ kind: z.enum(['wish', 'fantasy']) })).max(8),
  })
  .strict();
export type PortraitDraft = z.infer<typeof portraitDraftSchema>;
const savedClaim = claim.extend({
  id: z.string().min(1).max(100),
  review: z.enum(['unreviewed', 'accepted', 'rejected']),
  citations: z
    .array(citationSchema.extend({ enrichmentCreatedAt: z.iso.datetime({ offset: true }).optional() }))
    .min(1)
    .max(8),
});
export type PortraitClaim = z.infer<typeof savedClaim>;
const versionSchema = z.object({
  id: z.string().min(1).max(100),
  title: z.string().min(1).max(80),
  real: z.array(savedClaim.extend({ kind: z.enum(['theme', 'emotion', 'relationship']) })).max(8),
  imagined: z.array(savedClaim.extend({ kind: z.enum(['wish', 'fantasy']) })).max(8),
  model: z.string().max(200),
  promptVersion: z.string().max(100),
  createdAt: z.iso.datetime({ offset: true }),
  sourceIds: z.array(z.string().min(1).max(100)),
  fingerprint: z.string(),
});
export const portraitFeedbackSchema = z.object({
  id: z.string().min(1).max(100),
  text: z.string().min(1).max(500),
  reason: z.string().max(500),
  sourceIds: z.array(z.string().min(1).max(100)),
  createdAt: z.iso.datetime({ offset: true }),
});
export const portraitBatchSchema = z.object({
  id: z.string().min(1).max(100),
  planId: z.string().min(1).max(100).optional(),
  index: z.number().int().nonnegative(),
  total: z.number().int().positive(),
  evidenceIds: z.array(z.string().min(1).max(100)).min(1),
  characterCount: z.number().int().nonnegative(),
  status: z.enum(['planned', 'needs-review', 'reviewed']),
  draft: portraitDraftSchema.optional(),
  jobId: z.string().min(1).max(100).optional(),
  errorCode: z.string().max(100).optional(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type PortraitBatch = z.infer<typeof portraitBatchSchema>;
export const portraitSchema = z.object({
  month: monthSchema,
  revision: z.number().int().positive(),
  versions: z.array(versionSchema),
  currentVersionId: z.string().min(1).max(100).optional(),
  distanceNote: z.string().max(3000),
  feedback: z.array(portraitFeedbackSchema),
  batches: z.array(portraitBatchSchema).default([]),
});
export type Portrait = z.infer<typeof portraitSchema>;
export type PortraitFeedback = z.infer<typeof portraitFeedbackSchema>;

export type PortraitChunk = {
  index: number;
  total: number;
  evidenceIds: string[];
  characterCount: number;
};

export type PortraitDraftPart = {
  draft: PortraitDraft;
  /** Evidence assigned to this batch. When provided, citations cannot escape the batch. */
  evidenceIds?: string[];
};

/**
 * Plan a large month's evidence into model-sized portrait batches while
 * preserving capture order. The planner does not merge model responses; the
 * caller must still review/merge the resulting claims and revalidate every
 * citation against the full month before saving a portrait version.
 */
export function planPortraitChunks(
  evidence: Evidence[],
  enrichments: Enrichment[],
  options: { maxEvidence?: number; maxCharacters?: number } = {},
): PortraitChunk[] {
  const maxEvidence = options.maxEvidence ?? 500;
  const maxCharacters = options.maxCharacters ?? 250000;
  if (!Number.isInteger(maxEvidence) || maxEvidence < 1) throw new Error('PORTRAIT_CHUNK_LIMIT_INVALID');
  if (!Number.isInteger(maxCharacters) || maxCharacters < 1) throw new Error('PORTRAIT_CHUNK_LIMIT_INVALID');
  const enrichmentFor = (id: string) =>
    enrichments
      .filter((item) => item.evidenceId === id)
      .reduce((total, item) => total + (item.transcript?.length ?? 0) + (item.observation?.length ?? 0), 0);
  const sizes = evidence.map((source) => ({
    id: source.id,
    size: source.text.length + enrichmentFor(source.id),
  }));
  if (sizes.some((item) => item.size > maxCharacters)) throw new Error('PORTRAIT_INPUT_TOO_LARGE');
  const chunks: PortraitChunk[] = [];
  let current: PortraitChunk | undefined;
  for (const item of sizes) {
    if (
      !current ||
      current.evidenceIds.length >= maxEvidence ||
      current.characterCount + item.size > maxCharacters
    ) {
      current = { index: chunks.length, total: 0, evidenceIds: [], characterCount: 0 };
      chunks.push(current);
    }
    current.evidenceIds.push(item.id);
    current.characterCount += item.size;
  }
  for (const chunk of chunks) chunk.total = chunks.length;
  return chunks;
}

/**
 * Safely combine independently generated portrait batches. Every batch is
 * checked against its own evidence first, then all claims are checked again
 * against the complete month before duplicate claims are removed. The
 * function rejects an overfull result instead of silently truncating claims.
 */
export function mergePortraitDrafts(
  parts: PortraitDraftPart[],
  evidence: Evidence[],
  enrichments: Enrichment[],
  feedback: Pick<PortraitFeedback, 'text'>[] = [],
  options: { title?: string; maxClaims?: number } = {},
): PortraitDraft {
  if (!parts.length) throw new Error('PORTRAIT_MERGE_EMPTY');
  const maxClaims = options.maxClaims ?? 8;
  if (!Number.isInteger(maxClaims) || maxClaims < 1) throw new Error('PORTRAIT_MERGE_LIMIT_INVALID');
  const parsed = parts.map((part) => {
    const draft = portraitDraftSchema.parse(part.draft);
    const scopedEvidence = part.evidenceIds
      ? evidence.filter((source) => part.evidenceIds!.includes(source.id))
      : evidence;
    if (part.evidenceIds && scopedEvidence.length !== new Set(part.evidenceIds).size)
      throw new Error('PORTRAIT_CHUNK_EVIDENCE_MISSING');
    validatePortraitDraft(draft, scopedEvidence, enrichments, feedback);
    return draft;
  });
  const real: PortraitDraft['real'] = [];
  const imagined: PortraitDraft['imagined'] = [];
  const seen = new Set<string>();
  const add = <T extends PortraitDraft['real'][number] | PortraitDraft['imagined'][number]>(
    target: T[],
    claim: T,
  ) => {
    const key = `${claim.kind}:${normalized(claim.text)}`;
    if (seen.has(key)) return;
    seen.add(key);
    target.push(claim);
  };
  for (const draft of parsed) {
    for (const claim of draft.real) add(real, claim);
    for (const claim of draft.imagined) add(imagined, claim);
  }
  if (real.length > maxClaims || imagined.length > maxClaims) throw new Error('PORTRAIT_MERGE_TOO_LARGE');
  const merged = {
    title: options.title?.trim() || parsed[0]!.title,
    real,
    imagined,
  } satisfies PortraitDraft;
  validatePortraitDraft(merged, evidence, enrichments, feedback);
  return merged;
}

export function emptyPortrait(month: string): Portrait {
  return {
    month: monthSchema.parse(month),
    revision: 1,
    versions: [],
    distanceNote: '',
    feedback: [],
    batches: [],
  };
}
export function portraitMarkdown(library: Library, month: string): string {
  const portrait = library.portraits.find((item) => item.month === month);
  const version = portrait?.versions.find((item) => item.id === portrait.currentVersionId);
  if (!portrait || !version) return '';
  const section = (name: string, claims: PortraitClaim[]) =>
    `### ${name}\n\n${
      claims
        .filter((item) => item.review !== 'rejected')
        .map(
          (item) => `${item.text}\n\n*${item.review === 'accepted' ? '你已确认' : '未校订 · AI 生成'}*\n\n`,
        )
        .join('') || '这一边先留白。\n\n'
    }`;
  return `## ${month} · 双面小传 · ${version.title}\n\n*AI 生成 · ${version.model} · 仅概括当月记录*\n\n${section('真实的你 · 这段记录里', version.real)}${section('想象中的你 · 说过的愿望与想象', version.imagined)}${portrait.distanceNote ? `### 距离 · 由你写下的理解\n\n${portrait.distanceNote}\n\n` : ''}`;
}
/** Build a deterministic annual two-sided portrait from retained monthly versions. */
export function annualPortraitMarkdown(library: Library, year: string): string {
  if (!/^\d{4}$/.test(year)) throw new Error('PORTRAIT_YEAR_INVALID');
  const portraits = library.portraits
    .filter((portrait) => portrait.month.startsWith(`${year}-`) && portrait.currentVersionId)
    .sort((a, b) => a.month.localeCompare(b.month));
  if (!portraits.length) return '';
  const real: string[] = [];
  const imagined: string[] = [];
  const seen = new Set<string>();
  for (const portrait of portraits) {
    const version = portrait.versions.find((item) => item.id === portrait.currentVersionId);
    if (!version) continue;
    for (const [section, target] of [
      ['real', real],
      ['imagined', imagined],
    ] as const) {
      for (const claim of version[section]) {
        if (claim.review === 'rejected') continue;
        const key = `${section}:${normalized(claim.text)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        target.push(`- ${portrait.month} · ${claim.text}`);
      }
    }
  }
  return [
    `# ${year} 年双面画像`,
    '',
    `*基于 ${portraits.length} 个月已保存的小传；只汇总已保留的 claim，不新增事实。*`,
    '',
    '## 真实的你',
    '',
    real.join('\n') || '这一年暂时没有保留的真实 claim。',
    '',
    '## 想象中的你',
    '',
    imagined.join('\n') || '这一年暂时没有保留的想象 claim。',
    '',
  ].join('\n');
}

/** Build a separate annual fiction volume from explicitly generated page prose. */
export function annualParallelVolumeMarkdown(library: Library, year: string): string {
  if (!/^\d{4}$/.test(year)) throw new Error('PARALLEL_VOLUME_YEAR_INVALID');
  const pages = [...library.pages]
    .filter((page) => page.date.startsWith(`${year}-`) && currentVersion(page).imaginedText.trim())
    .sort((left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id));
  const seen = new Set<string>();
  const entries = pages.flatMap((page) => {
    const version = currentVersion(page);
    const key = normalized(version.imaginedText);
    if (seen.has(key)) return [];
    seen.add(key);
    return [`## ${page.date} · ${version.title}\n\n${version.imaginedText}`];
  });
  if (!entries.length) return '';
  return [
    `# ${year} 年平行卷`,
    '',
    '*以下内容全部为虚构，来自想象层，与纪实书页分开。它不作为事实依据。*',
    '',
    entries.join('\n\n---\n\n'),
    '',
  ].join('\n');
}

export function portraitFingerprint(library: Library, month: string): string {
  const sources = library.evidence.filter((source) => source.occurredOn.startsWith(`${month}-`));
  return `${evidenceFingerprint(sources)}#${library.enrichments
    .filter((item) => sources.some((source) => source.id === item.evidenceId))
    .map((item) => `${item.evidenceId}:${item.createdAt}`)
    .sort()
    .join('|')}`;
}
export function citationText(
  citation: PortraitClaim['citations'][number],
  evidence: Evidence[],
  enrichments: Enrichment[],
): string | undefined {
  const source = evidence.find((item) => item.id === citation.evidenceId);
  if (!source) return undefined;
  if (citation.field === 'text') return source.text;
  const enrichment = enrichments.find((item) => item.evidenceId === source.id);
  if (!enrichment || (citation.enrichmentCreatedAt && citation.enrichmentCreatedAt !== enrichment.createdAt))
    return undefined;
  return enrichment[citation.field];
}
function normalized(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\s\p{P}]/gu, '')
    .toLowerCase();
}

export function validatePortraitDraft(
  draft: PortraitDraft,
  evidence: Evidence[],
  enrichments: Enrichment[],
  feedback: Pick<PortraitFeedback, 'text'>[] = [],
): void {
  for (const [section, claims] of [
    ['real', draft.real],
    ['imagined', draft.imagined],
  ] as const) {
    for (const item of claims) {
      if (feedback.some((entry) => normalized(entry.text) === normalized(item.text)))
        throw new Error('PORTRAIT_REJECTED_CLAIM');
      if (
        /人格障碍|抑郁症|焦虑症|精神分裂|躁郁|双相障碍|MBTI|\b(?:INFJ|INFP|INTJ|INTP|ENFJ|ENFP|ENTJ|ENTP|ISFJ|ISFP|ISTJ|ISTP|ESFJ|ESFP|ESTJ|ESTP)\b/i.test(
          item.text,
        )
      )
        throw new Error('PORTRAIT_DIAGNOSIS');
      for (const citation of item.citations) {
        const text = citationText(citation, evidence, enrichments);
        if (!text?.includes(citation.quote)) throw new Error('PORTRAIT_QUOTE_MISSING');
        if (citation.field === 'observation' && (section === 'imagined' || item.kind !== 'theme'))
          throw new Error('PORTRAIT_INVALID_BASIS');
      }
    }
  }
}

export function applyPortrait(
  library: Library,
  job: Job,
  raw: PortraitDraft,
  model: string,
  now: string,
): Library {
  const month = job.portraitMonth;
  if (job.kind !== 'portrait' || !month) throw new Error('STALE_RESULT');
  const portrait = library.portraits.find((item) => item.month === month);
  if (
    !portrait ||
    portrait.revision !== job.inputRevision ||
    portraitFingerprint(library, month) !== job.fingerprint
  )
    throw new Error('STALE_RESULT');
  const draft = portraitDraftSchema.parse(raw);
  const sources = library.evidence.filter((item) => job.evidenceIds.includes(item.id));
  if (sources.length !== job.evidenceIds.length) throw new Error('STALE_RESULT');
  const historicalFeedback = library.portraits.flatMap((item) => item.feedback).slice(-100);
  validatePortraitDraft(draft, sources, library.enrichments, historicalFeedback);
  const versionId = `${job.id}-portrait`;
  if (portrait.versions.some((item) => item.id === versionId)) return library;
  let index = 0;
  const save = <T extends PortraitDraft['real'][number] | PortraitDraft['imagined'][number]>(items: T[]) =>
    items.map((item) => ({
      ...item,
      id: `${versionId}-c${index++}`,
      review: 'unreviewed' as const,
      citations: item.citations.map((citation) => ({
        ...citation,
        enrichmentCreatedAt:
          citation.field === 'text'
            ? undefined
            : library.enrichments.find((entry) => entry.evidenceId === citation.evidenceId)?.createdAt,
      })),
    }));
  const version = {
    id: versionId,
    title: draft.title,
    real: save(draft.real),
    imagined: save(draft.imagined),
    model,
    promptVersion: PORTRAIT_PROMPT_VERSION,
    createdAt: now,
    sourceIds: job.evidenceIds,
    fingerprint: job.fingerprint,
  };
  return {
    ...library,
    portraits: library.portraits.map((item) =>
      item.month === month
        ? {
            ...item,
            revision: item.revision + 1,
            versions: [...item.versions, version],
            currentVersionId: versionId,
          }
        : item,
    ),
  };
}
