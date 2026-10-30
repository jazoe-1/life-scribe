import { describe, expect, it } from 'vitest';
import {
  applyDraft,
  capture,
  currentVersion,
  dateSchema,
  deleteEvidence,
  editPage,
  emptyLibrary,
  evidenceFingerprint,
  localDate,
  settingsSchema,
  type Draft,
  type Evidence,
  type Job,
} from './index';

const now = '2026-10-25T12:00:00.000Z';
const source: Evidence = {
  id: 'e1',
  type: 'text',
  text: '今天搬家，留下了那盆薄荷。',
  occurredOn: '2026-10-25',
  capturedAt: now,
  importedAt: now,
  timezone: 'Asia/Shanghai',
  dateSource: 'user',
  revision: 1,
};
function fixture() {
  const library = capture(emptyLibrary(), source, now);
  const page = library.pages[0]!;
  const job: Job = {
    id: 'j1',
    pageId: page.id,
    date: page.date,
    evidenceIds: ['e1'],
    inputRevision: page.revision,
    fingerprint: evidenceFingerprint(library.evidence),
    executionLocation: 'server',
    status: 'running',
    createdAt: now,
  };
  const draft: Draft = {
    title: '那盆薄荷',
    statements: [{ text: '你今天搬家，留下了那盆薄荷。', kind: 'reported', evidenceIds: ['e1'] }],
    imaginedText: '',
  };
  return { library, page, job, draft };
}

describe('a private book keeps its sources and human decisions', () => {
  it('deduplicates a retried capture without duplicating a page', () => {
    const { library } = fixture();
    expect(capture(library, source, now)).toBe(library);
    expect(library.pages).toHaveLength(1);
  });
  it('does not let an old model response overwrite a human edit', () => {
    const { library, page, job, draft } = fixture();
    const edited = editPage(library, page.id, '自己写的', '我后来想起了一件事。', 'human-v2', now);
    expect(() => applyDraft(edited, job, draft, 'test', now)).toThrow('STALE_RESULT');
    expect(currentVersion(edited.pages[0]!).source).toBe('user');
    expect(edited.pages[0]!.versions).toHaveLength(2);
  });
  it('rejects model output citing absent evidence', () => {
    const { library, job, draft } = fixture();
    draft.statements[0]!.evidenceIds = ['invented'];
    expect(() => applyDraft(library, job, draft, 'test', now)).toThrow('UNKNOWN_EVIDENCE');
  });
  it('does not treat a raw photo as proof of a visual observation', () => {
    const { library, job, draft } = fixture();
    draft.statements[0]!.kind = 'observed';
    expect(() => applyDraft(library, job, draft, 'test', now)).toThrow('NO_VISUAL_OBSERVATION');
  });
  it('deletion cancels pending jobs and prevents resurrection from an old response', () => {
    const { library, job, draft } = fixture();
    library.jobs.push(job);
    const deleted = deleteEvidence(library, 'e1', now);
    expect(deleted.pages).toHaveLength(0);
    expect(deleted.jobs[0]!.status).toBe('cancelled');
    expect(() => applyDraft(deleted, job, draft, 'test', now)).toThrow('STALE_RESULT');
    expect(() => capture(deleted, source, now)).toThrow('DELETED_EVIDENCE');
  });
  it('does not generate over a locked page', () => {
    const { library, job, draft } = fixture();
    library.pages[0]!.status = 'locked';
    expect(() => applyDraft(library, job, draft, 'test', now)).toThrow('STALE_RESULT');
  });
  it('keeps the original source when accepting generated prose', () => {
    const { library, job, draft } = fixture();
    const generated = applyDraft(library, job, draft, 'test', now);
    expect(generated.evidence[0]!.text).toBe(source.text);
    expect(generated.pages[0]!.status).toBe('unreviewed');
    expect(generated.pages[0]!.versions[0]!.source).toBe('evidence');
  });
  it('rejects impossible dates and groups dates in the capture timezone', () => {
    expect(dateSchema.safeParse('2026-02-31').success).toBe(false);
    expect(localDate(new Date('2026-10-25T01:00:00Z'), 'America/Los_Angeles')).toBe('2026-10-24');
  });
  it('restores the workspace destination from persisted settings', () => {
    expect(settingsSchema.parse({}).lastTab).toBe('echo');
    expect(settingsSchema.parse({ lastTab: 'community' }).lastTab).toBe('community');
  });
  it('keeps the parallel volume opt-in and disabled by default', () => {
    expect(settingsSchema.parse({}).parallelVolumeEnabled).toBe(false);
    expect(settingsSchema.parse({ parallelVolumeEnabled: true }).parallelVolumeEnabled).toBe(true);
  });
  it('keeps new share letter reception disabled by default', () => {
    expect(settingsSchema.parse({}).defaultReceiveLetters).toBe(false);
    expect(settingsSchema.parse({ defaultReceiveLetters: true }).defaultReceiveLetters).toBe(true);
  });
  it('defaults reading appearance to the system and preserves explicit overrides', () => {
    expect(settingsSchema.parse({}).theme).toBe('system');
    expect(settingsSchema.parse({}).readingMotion).toBe(true);
    expect(settingsSchema.parse({ readingMotion: false }).readingMotion).toBe(false);
    expect(settingsSchema.parse({ theme: 'paper' }).theme).toBe('paper');
    expect(settingsSchema.parse({ theme: 'night' }).theme).toBe('night');
  });
});
