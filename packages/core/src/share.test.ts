import { expect, it } from 'vitest';
import {
  applyShare,
  approvedShare,
  capture,
  deleteEvidence,
  editPage,
  emptyLibrary,
  librarySchema,
  newShare,
  scanSharePrivacy,
  splitShareCards,
  shareFingerprint,
  type Job,
  type PrivacyReport,
} from './index';

const now = '2026-10-26T12:00:00.000Z';
const clear: PrivacyReport = { score: 0, risks: [], hasOtherPeople: false };
function fixture() {
  const library = capture(
    emptyLibrary(),
    {
      id: 'e1',
      type: 'text',
      text: '与张小明在星河科技见面，电话13800138000。',
      occurredOn: '2026-10-25',
      capturedAt: now,
      importedAt: now,
      dateSource: 'user',
      timezone: 'UTC',
      revision: 1,
    },
    now,
  );
  const share = newShare(library.pages[0]!, 'share-1', now);
  library.shares = [share];
  const job: Job = {
    id: 'redact-1',
    kind: 'share',
    shareId: share.id,
    shareOperation: 'redact',
    pageId: share.pageId,
    date: '2026-10-25',
    evidenceIds: share.evidenceIds,
    inputRevision: share.revision,
    fingerprint: shareFingerprint(share),
    executionLocation: 'server',
    status: 'running',
    createdAt: now,
  };
  library.jobs = [job];
  return { library, share, job };
}

it('supplements entity analysis with contact, date, address, media-link and user-marked-term checks including disguised digits', () => {
  const risks = scanSharePrivacy(
    '某一天',
    '联系１３８００１３８０００，邮箱 person@example.test；2026年10月25日，在春风路12号，data:image/png;base64,abcd',
    ['张小明'],
  );
  expect(risks.map((item) => item.category)).toContain('contact');
  expect(risks.map((item) => item.category)).toContain('date');
  expect(risks.map((item) => item.category)).toContain('location');
  expect(scanSharePrivacy('与张小明', '普通的正文', ['张小明'])).toHaveLength(1);
  expect(scanSharePrivacy('沿途', '一个温暖的季节，一位旅人想起一段时光。')).toEqual([]);
});

it('requires the exact checked revision and explicit privacy review without changing the private book', () => {
  const { library, job } = fixture();
  const result = applyShare(
    library,
    job,
    { title: '沿途', text: '一个温暖的季节，一位旅人想起一段时光。' },
    clear,
    'fixture',
    now,
  );
  expect(result.pages).toEqual(library.pages);
  expect(result.evidence).toEqual(library.evidence);
  expect(() => approvedShare(result, 'share-1')).toThrow('SHARE_REVIEW_REQUIRED');
  result.shares[0]!.reviewedPrivacy = true;
  expect(Object.keys(approvedShare(result, 'share-1')).sort()).toEqual([
    'fiction',
    'label',
    'revision',
    'text',
    'title',
  ]);
  result.shares[0]!.revision++;
  expect(() => approvedShare(result, 'share-1')).toThrow('SHARE_REVIEW_REQUIRED');
});

it('cannot turn a model pass into permission to export a phone number and retains fiction labeling', () => {
  const { library, job } = fixture();
  const blocked = applyShare(
    library,
    job,
    { title: '约定', text: '联系13800138000。' },
    clear,
    'fixture',
    now,
  );
  blocked.shares[0]!.reviewedPrivacy = true;
  expect(blocked.shares[0]!.check!.report.score).toBeGreaterThan(0);
  expect(() => approvedShare(blocked, 'share-1')).toThrow('SHARE_REVIEW_REQUIRED');
  library.shares[0]!.level = 4;
  const fiction = applyShare(
    library,
    job,
    { title: '虚构的河', text: '一位虚构的旅人，把心事交给了想象中的河流。' },
    clear,
    'fixture',
    now,
  );
  fiction.shares[0]!.reviewedPrivacy = true;
  expect(approvedShare(fiction, 'share-1').fiction).toBe(true);
});

it('invalidates a share when the private source changes, and deletion cannot be undone by a delayed result', () => {
  const { library, job } = fixture();
  const edited = editPage(
    library,
    library.pages[0]!.id,
    '新标题',
    '私书里有新的修改。',
    'new-private-version',
    now,
  );
  expect(() =>
    applyShare(edited, job, { title: '沿途', text: '一个温暖的季节。' }, clear, 'fixture', now),
  ).toThrow('STALE_RESULT');
  expect(() => approvedShare(edited, 'share-1')).toThrow('SHARE_STALE');
  const deleted = deleteEvidence(library, 'e1', now);
  expect(deleted.shares).toEqual([]);
  expect(deleted.jobs[0]!.status).toBe('cancelled');
  expect(() => applyShare(deleted, job, { title: '沿途', text: '旧结果。' }, clear, 'fixture', now)).toThrow(
    'STALE_RESULT',
  );
  const old = JSON.parse(JSON.stringify(emptyLibrary()));
  delete old.shares;
  expect(librarySchema.parse(old).shares).toEqual([]);
});

it('splits long checked text into bounded cards while preserving paragraph order', () => {
  const cards = splitShareCards({
    title: 'A long share',
    text: `${'First paragraph. '.repeat(50)}\n\n${'Second paragraph. '.repeat(50)}`,
    fiction: false,
    revision: 3,
    label: 'checked',
  });
  expect(cards.length).toBeGreaterThan(1);
  expect(cards.every((card) => card.text.length <= 1200)).toBe(true);
  expect(cards.map((card) => card.index)).toEqual(cards.map((_, index) => index + 1));
  expect(cards.every((card) => card.total === cards.length)).toBe(true);
  expect(cards.map((card) => card.text).join('\n\n')).toContain('First paragraph.');
  expect(cards.map((card) => card.text).join('\n\n')).toContain('Second paragraph.');
});

it('keeps a short share as one card and refuses privacy risks or excessive card counts', () => {
  const payload = { title: 'Short', text: 'A safe sentence.', fiction: false, revision: 1, label: 'checked' };
  expect(splitShareCards(payload)).toEqual([{ ...payload, index: 1, total: 1 }]);
  expect(() => splitShareCards({ ...payload, text: 'Call 13800138000.' })).toThrow('SHARE_REVIEW_REQUIRED');
  expect(() => splitShareCards({ ...payload, text: 'x'.repeat(2400) }, { maxCards: 1 })).toThrow(
    'SHARE_CARD_LIMIT_REACHED',
  );
});
