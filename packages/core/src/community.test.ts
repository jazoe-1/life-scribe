import { describe, expect, it } from 'vitest';
import {
  addResonance,
  anonymousTravelerId,
  createPublication,
  createWeeklyIssue,
  publishWeeklyIssue,
  resonanceCountForAuthor,
  reportPublication,
  blockPublication,
  reviewPublication,
  setPublicationReceiveLetters,
  revokePublication,
  type CommunityResonance,
} from './community';
import type { ShareDocument } from './share';

const now = '2026-10-28T00:00:00.000Z';
const share: ShareDocument = {
  id: 'share-1',
  pageId: 'page-1',
  sourceVersionId: 'page-1-v1',
  sourceRevision: 1,
  evidenceIds: ['evidence-1'],
  originalTitle: '河边',
  originalText: '河边的风很轻。',
  sourceHasFiction: false,
  level: 2,
  title: '河边',
  text: '河边的风很轻。',
  privateTerms: [],
  revision: 1,
  model: 'test',
  reviewedPrivacy: true,
  createdAt: now,
  check: {
    report: { score: 0, risks: [], hasOtherPeople: false },
    revision: 1,
    model: 'test',
    createdAt: now,
  },
};

describe('community publication rules', () => {
  it('requires an approved share and keeps the anonymous identity separate', () => {
    expect(anonymousTravelerId(12)).toBe('旅人-0012');
    const publication = createPublication(share, '旅人-0012', now);
    expect(publication.status).toBe('pending_review');
    expect(publication.anonymousId).toBe('旅人-0012');
    expect(publication.pageId).toBe('page-1');
    expect(publication.receiveLetters).toBe(false);
    expect(reviewPublication(publication, true, now).status).toBe('published');
  });

  it('carries an explicit receive-letters choice into the public copy', () => {
    const publication = createPublication({ ...share, receiveLetters: true }, '旅人-0012', now);
    expect(publication.receiveLetters).toBe(true);
    expect(publication.pageId).toBe('page-1');
  });

  it('lets an author close a live publication and rejects pending or revoked copies', () => {
    const pending = createPublication({ ...share, receiveLetters: true }, '旅人-0012', now);
    expect(() => setPublicationReceiveLetters(pending, false)).toThrow('PUBLICATION_NOT_PUBLISHED');
    const published = reviewPublication(pending, true, now);
    expect(setPublicationReceiveLetters(published, false).receiveLetters).toBe(false);
    const revoked = revokePublication(published, now);
    expect(() => setPublicationReceiveLetters(revoked, true)).toThrow('PUBLICATION_REVOKED');
  });

  it('makes resonance one-per-reader and visible only as an author count', () => {
    const published = reviewPublication(createPublication(share, '旅人-0012', now), true, now);
    const first = addResonance(published, [], 'reader-1', now);
    expect(first.decision).toEqual({ ok: true });
    const resonances = [first.resonance!] as CommunityResonance[];
    expect(addResonance(published, resonances, 'reader-1', now).decision).toEqual({
      ok: false,
      error: 'ALREADY_RESONATED',
    });
    expect(resonanceCountForAuthor(published, resonances)).toBe(1);
  });

  it('supports author revocation and weekly issue lifecycle', () => {
    const published = reviewPublication(createPublication(share, '旅人-0012', now), true, now);
    expect(revokePublication(published, now).status).toBe('revoked');
    const issue = createWeeklyIssue('2026-10-28', [published.id], '人间周刊 · 第一期', now);
    expect(publishWeeklyIssue(issue, now).status).toBe('published');
  });

  it('accepts one private report and one local block per reader', () => {
    const published = reviewPublication(createPublication(share, anonymousTravelerId(12), now), true, now);
    const report = reportPublication(published, [], 'reader-1', '需要人工复核', now);
    expect(report.reporterId).toBe('reader-1');
    expect(() => reportPublication(published, [report], 'reader-1', '重复举报', now)).toThrow(
      'ALREADY_REPORTED',
    );
    expect(blockPublication(published, [], 'reader-1', now).blockerId).toBe('reader-1');
  });
});
