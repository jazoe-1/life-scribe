import { expect, it } from 'vitest';
import {
  applyPortrait,
  annualParallelVolumeMarkdown,
  annualPortraitMarkdown,
  capture,
  currentVersion,
  deleteEvidence,
  editPage,
  emptyLibrary,
  emptyPortrait,
  librarySchema,
  portraitFingerprint,
  mergePortraitDrafts,
  planPortraitChunks,
  validatePortraitDraft,
  type Evidence,
  type Job,
  type PortraitDraft,
} from './index';

const now = '2026-10-25T12:00:00.000Z';
const source: Evidence = {
  id: 'original',
  type: 'text',
  text: 'day one by the lake; one day by the sea',
  occurredOn: '2026-10-25',
  capturedAt: now,
  importedAt: now,
  timezone: 'Asia/Shanghai',
  dateSource: 'user',
  revision: 1,
};
const draft: PortraitDraft = {
  title: 'Library and sea',
  real: [
    {
      text: 'The record mentions the lake.',
      kind: 'theme',
      citations: [{ evidenceId: source.id, field: 'text', quote: 'day one by the lake' }],
    },
  ],
  imagined: [
    {
      text: 'You once wished to live by the sea.',
      kind: 'wish',
      citations: [{ evidenceId: source.id, field: 'text', quote: 'day by the sea' }],
    },
  ],
};
it('plans oversized months into ordered, citation-safe evidence chunks', () => {
  const evidence = Array.from({ length: 5 }, (_, index) => ({
    ...source,
    id: `source-${index}`,
    text: 'x'.repeat(index === 2 ? 6 : 4),
  }));
  const enrichments = [
    {
      evidenceId: 'source-2',
      transcript: 'yy',
      model: 'fixture',
      createdAt: now,
    },
  ];
  expect(planPortraitChunks(evidence, enrichments, { maxEvidence: 2, maxCharacters: 10 })).toEqual([
    { index: 0, total: 3, evidenceIds: ['source-0', 'source-1'], characterCount: 8 },
    { index: 1, total: 3, evidenceIds: ['source-2'], characterCount: 8 },
    { index: 2, total: 3, evidenceIds: ['source-3', 'source-4'], characterCount: 8 },
  ]);
  expect(() => planPortraitChunks([{ ...source, text: 'x'.repeat(11) }], [], { maxCharacters: 10 })).toThrow(
    'PORTRAIT_INPUT_TOO_LARGE',
  );
});

it('merges portrait batches only after validating batch scope and the full month', () => {
  const first = { ...source, id: 'first', text: 'day one by the lake' };
  const second = { ...source, id: 'second', text: 'day two by the sea' };
  const firstPart: PortraitDraft = {
    title: 'Monthly portrait',
    real: [
      {
        text: 'day one theme',
        kind: 'theme',
        citations: [{ evidenceId: first.id, field: 'text', quote: 'day one' }],
      },
    ],
    imagined: [],
  };
  const secondPart: PortraitDraft = {
    title: 'Monthly portrait',
    real: [
      {
        text: 'day two theme',
        kind: 'theme',
        citations: [{ evidenceId: second.id, field: 'text', quote: 'day two' }],
      },
    ],
    imagined: [],
  };
  const duplicatePart: PortraitDraft = {
    title: 'Monthly portrait',
    real: [firstPart.real[0]!],
    imagined: [],
  };
  const merged = mergePortraitDrafts(
    [
      { draft: firstPart, evidenceIds: [first.id] },
      { draft: secondPart, evidenceIds: [second.id] },
      { draft: duplicatePart, evidenceIds: [first.id] },
    ],
    [first, second],
    [],
  );
  expect(merged.real).toHaveLength(2);
  expect(merged.real.map((claim) => claim.text)).toEqual([firstPart.real[0]!.text, secondPart.real[0]!.text]);
  const escaped = structuredClone(secondPart);
  escaped.real[0]!.citations[0]!.evidenceId = first.id;
  escaped.real[0]!.citations[0]!.quote = 'missing quote';
  expect(() =>
    mergePortraitDrafts([{ draft: escaped, evidenceIds: [second.id] }], [first, second], []),
  ).toThrow('PORTRAIT_QUOTE_MISSING');
});

it('rejects a merged portrait that would exceed the claim cap instead of truncating it', () => {
  const captured = { ...source, text: 'captured evidence' };
  const parts = Array.from({ length: 3 }, (_, index) => ({
    draft: {
      title: 'Monthly portrait',
      real: [
        {
          text: `claim-${index}`,
          kind: 'theme' as const,
          citations: [{ evidenceId: captured.id, field: 'text' as const, quote: 'captured' }],
        },
      ],
      imagined: [],
    },
    evidenceIds: [captured.id],
  }));
  expect(() => mergePortraitDrafts(parts, [captured], [], [], { maxClaims: 2 })).toThrow(
    'PORTRAIT_MERGE_TOO_LARGE',
  );
});
function fixture() {
  const library = capture(emptyLibrary(), source, now);
  library.portraits = [emptyPortrait('2026-10')];
  const job: Job = {
    id: 'portrait-job',
    kind: 'portrait',
    portraitMonth: '2026-10',
    date: '2026-10-01',
    evidenceIds: [source.id],
    inputRevision: 1,
    fingerprint: portraitFingerprint(library, '2026-10'),
    executionLocation: 'server',
    status: 'running',
    createdAt: now,
  };
  library.jobs = [job];
  return { library, job };
}

it('requires an exact source quote and never uses a visual observation to infer wishes or emotions', () => {
  const invalid = structuredClone(draft);
  invalid.real[0]!.citations[0]!.quote = '浠庢湭璇磋繃鐨勮瘽';
  expect(() => validatePortraitDraft(invalid, [source], [])).toThrow('PORTRAIT_QUOTE_MISSING');
  invalid.imagined[0]!.citations = [{ evidenceId: source.id, field: 'observation', quote: '娴疯竟' }];
  invalid.real = [];
  expect(() =>
    validatePortraitDraft(
      invalid,
      [source],
      [{ evidenceId: source.id, observation: '娴疯竟', model: 'fixture', createdAt: now }],
    ),
  ).toThrow('PORTRAIT_INVALID_BASIS');
  expect(() => validatePortraitDraft(draft, [source], [], [{ text: draft.real[0]!.text }])).toThrow(
    'PORTRAIT_REJECTED_CLAIM',
  );
});

it('keeps a monthly portrait separate from daily prose and rejects results after new evidence or a human correction', () => {
  const { library, job } = fixture();
  const edited = editPage(
    library,
    library.pages[0]!.id,
    'Daily page',
    'This page is human edited.',
    'human-version',
    now,
  );
  const applied = applyPortrait(edited, job, draft, 'fixture', now);
  expect(applied.pages[0]!.currentVersionId).toBe('human-version');
  expect(applied.portraits[0]!.versions[0]!.imagined[0]!.review).toBe('unreviewed');
  expect(applied.portraits[0]!.distanceNote).toBe('');
  const withNewEvidence = capture(library, { ...source, id: 'later', text: 'Another event was added.' }, now);
  expect(() => applyPortrait(withNewEvidence, job, draft, 'fixture', now)).toThrow('STALE_RESULT');
  library.portraits[0]!.revision++;
  expect(() => applyPortrait(library, job, draft, 'fixture', now)).toThrow('STALE_RESULT');
});

it('retrieves rejected claims from another month before saving a new portrait', () => {
  const { library, job } = fixture();
  library.portraits.push({
    ...emptyPortrait('2026-09'),
    feedback: [
      {
        id: 'feedback-cross-month',
        text: draft.real[0]!.text,
        reason: '跨月份长期纠正',
        sourceIds: [source.id],
        createdAt: now,
      },
    ],
  });
  expect(() => applyPortrait(library, job, draft, 'fixture', now)).toThrow('PORTRAIT_REJECTED_CLAIM');
});

it('builds a deduplicated annual two-sided portrait from retained monthly claims', () => {
  const { library, job } = fixture();
  const applied = applyPortrait(library, job, draft, 'fixture', now);
  const annual = annualPortraitMarkdown(applied, '2026');
  expect(annual).toContain('# 2026 年双面画像');
  expect(annual).toContain('## 真实的你');
  expect(annual).toContain('## 想象中的你');
  expect(annual.match(/The record mentions the lake\./g)).toHaveLength(1);
  expect(annual).toContain('2026-10');
});

it('exports an annual parallel volume only from explicit imagined page prose', () => {
  const { library } = fixture();
  const page = library.pages[0]!;
  currentVersion(page).imaginedText = '如果那天去了远方。';
  const annual = annualParallelVolumeMarkdown(library, '2026');
  expect(annual).toContain('# 2026 年平行卷');
  expect(annual).toContain('全部为虚构');
  expect(annual).toContain('如果那天去了远方。');
  expect(annualParallelVolumeMarkdown(library, '2025')).toBe('');
});

it('propagates source deletion through portrait history and pending jobs, and migrates pre-portrait backups', () => {
  const { library, job } = fixture();
  const applied = applyPortrait(library, job, draft, 'fixture', now);
  const deleted = deleteEvidence(applied, source.id, now);
  expect(deleted.portraits).toEqual([]);
  expect(deleted.jobs[0]!.status).toBe('cancelled');
  expect(librarySchema.safeParse(deleted).success).toBe(true);
  const nextMonthRevision = capture(deleted, { ...source, id: 'new-source' }, now);
  nextMonthRevision.portraits = [emptyPortrait('2026-10')];
  nextMonthRevision.portraits[0]!.distanceNote = 'A note about the new source.';
  expect(deleteEvidence(nextMonthRevision, source.id, now).portraits[0]!.distanceNote).toBe(
    'A note about the new source.',
  );
  const old = JSON.parse(JSON.stringify(emptyLibrary()));
  delete old.portraits;
  delete old.jobTombstones;
  expect(librarySchema.parse(old).portraits).toEqual([]);
  const broken = structuredClone(applied);
  broken.portraits[0]!.versions[0]!.real[0]!.citations[0]!.evidenceId = 'missing';
  expect(librarySchema.safeParse(broken).success).toBe(false);
});
