import { expect, it } from 'vitest';
import {
  capture,
  editPage,
  emptyLibrary,
  pageContent,
  mergeBookContents,
  bookMergeReason,
  bookNodeSchema,
  librarySchema,
  type BookNode,
  type Evidence,
} from './index';

const source: Evidence = {
  id: 'source',
  type: 'text',
  text: 'Original',
  occurredOn: '2026-10-26',
  capturedAt: '2026-10-26T12:00:00Z',
  importedAt: '2026-10-26T12:00:00Z',
  timezone: 'UTC',
  dateSource: 'device',
  revision: 1,
};
const original = () => capture(emptyLibrary(), source, source.importedAt);
const node = (text: string): BookNode => {
  const book = original();
  const edited = editPage(book, book.pages[0]!.id, text, text, `version-${text}`, source.importedAt);
  return bookNodeSchema.parse({
    id: 'a'.repeat(64),
    date: source.occurredOn,
    generation: 0,
    parents: [],
    evidence: [{ id: source.id, fingerprint: 'b'.repeat(64) }],
    content: pageContent(edited.pages[0]!),
    createdAt: source.importedAt,
  });
};
it('keeps both human histories and colliding immutable version identifiers while selecting one current manuscript', () => {
  const book = original();
  const local = editPage(
    book,
    book.pages[0]!.id,
    'Local',
    'Local human',
    'same-version-id',
    source.importedAt,
  );
  const remote = node('Remote');
  remote.content.versions.find((item) => item.source === 'user')!.id = 'same-version-id';
  remote.content.currentVersionId = 'same-version-id';
  const merged = mergeBookContents(local, source.occurredOn, [remote], remote.content, source.importedAt);
  expect(librarySchema.safeParse(merged).success).toBe(true);
  const page = merged.pages[0]!;
  expect(page.id).toBe(book.pages[0]!.id);
  expect(
    page.versions
      .filter((item) => item.source === 'user')
      .map((item) => item.statements[0]?.text)
      .sort(),
  ).toEqual(['Local human', 'Remote']);
  expect(page.versions.find((item) => item.id === page.currentVersionId)?.statements[0]?.text).toBe('Remote');
  expect(new Set(page.versions.map((item) => item.id)).size).toBe(page.versions.length);
});
it('waits on concurrent edits and protects locked or human manuscripts from automatic AI replacement', () => {
  const book = original();
  const local = editPage(book, book.pages[0]!.id, 'Local', 'Human', 'human', source.importedAt).pages[0]!;
  const remote = node('Remote');
  expect(bookMergeReason(local, 'dirty', 'baseline', [remote], true, true)).toBe('conflict');
  expect(bookMergeReason({ ...local, status: 'locked' }, 'same', 'same', [remote], true, false)).toBe(
    'locked',
  );
  remote.content.versions.find((item) => item.source === 'user')!.source = 'ai';
  remote.content.intent = 'ai';
  expect(bookMergeReason(local, 'same', 'same', [remote], true, false)).toBe('ai');
  expect(bookMergeReason(book.pages[0], 'raw', undefined, [node('Remote')], false, false)).toBe('ready');
  expect(bookMergeReason(local, 'same', 'same', [node('Remote')], true, false)).toBe('ready');
});
it('refuses to merge a manuscript whose original evidence is not in the private book', () => {
  const remote = node('Remote');
  expect(() =>
    mergeBookContents(emptyLibrary(), source.occurredOn, [remote], remote.content, source.importedAt),
  ).toThrow('BOOK_WAIT_SOURCES');
});
