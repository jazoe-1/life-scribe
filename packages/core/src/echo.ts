import { currentVersion, type Page } from './index';

/**
 * A small, deterministic local callback for the Echo opening.
 *
 * This deliberately uses only text already stored in the book. It does not
 * infer a new fact or call a model: a callback is returned only when a prior
 * page shares at least two meaningful terms with the selected page.
 */
export type EchoCallback = {
  pageId: string;
  date: string;
  title: string;
  sharedTerms: string[];
  score: number;
};

/** Return the Monday date that identifies the local echo week. */
export function echoWeekKey(value = new Date()): string {
  const date = new Date(value.getFullYear(), value.getMonth(), value.getDate());
  const day = date.getDay();
  date.setDate(date.getDate() - ((day + 6) % 7));
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const dayOfMonth = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${dayOfMonth}`;
}

const commonTerms = new Set([
  '的',
  '了',
  '和',
  '是',
  '在',
  '我',
  '你',
  '他',
  '她',
  '它',
  '我们',
  '他们',
  '今天',
  '昨天',
  '明天',
  '这个',
  '那个',
  '一些',
  '时候',
  '因为',
  '所以',
  '还有',
  '没有',
  '一个',
  '自己',
  'then',
  'that',
  'this',
  'with',
  'from',
  'when',
  'have',
  'been',
]);

function terms(text: string): Set<string> {
  const normalized = text.normalize('NFKC').toLowerCase();
  const result = new Set<string>();

  for (const match of normalized.matchAll(/[a-z0-9][a-z0-9_-]{1,}/g)) {
    const token = match[0];
    if (!commonTerms.has(token)) result.add(token);
  }

  for (const chunk of normalized.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const value = chunk[0];
    if (!commonTerms.has(value)) result.add(value);
    // Character bigrams make small punctuation or wording changes match while
    // retaining a fully local and explainable term list.
    for (let index = 0; index < value.length - 1; index += 1) {
      const token = value.slice(index, index + 2);
      if (!commonTerms.has(token)) result.add(token);
    }
  }
  return result;
}

function pageText(page: Page): string {
  const version = currentVersion(page);
  return [
    version.title,
    ...version.statements.map((statement) => statement.text),
    version.imaginedText,
    ...page.notes.map((note) => note.text),
  ].join('\n');
}

/**
 * Find the strongest earlier page that echoes the selected page.
 *
 * Pages are ordered by shared-term score, then by the number of shared terms,
 * then by date (newer first), and finally by id for stable output. A prior
 * page is required and at least two meaningful terms must overlap.
 */
export function findEchoCallback(pages: Page[], currentPageId?: string): EchoCallback | undefined {
  const current = currentPageId ? pages.find((page) => page.id === currentPageId) : undefined;
  if (!current) return undefined;

  const currentTerms = terms(pageText(current));
  if (!currentTerms.size) return undefined;

  const candidates = pages
    .filter((page) => page.id !== current.id && page.date < current.date)
    .map((page) => {
      const sharedTerms = [...terms(pageText(page))].filter((term) => currentTerms.has(term));
      const version = currentVersion(page);
      return {
        pageId: page.id,
        date: page.date,
        title: version.title,
        sharedTerms: sharedTerms.sort(),
        score: sharedTerms.length,
      } satisfies EchoCallback;
    })
    .filter((candidate) => candidate.sharedTerms.length >= 2)
    .sort(
      (left, right) =>
        right.score - left.score ||
        right.sharedTerms.length - left.sharedTerms.length ||
        right.date.localeCompare(left.date) ||
        left.pageId.localeCompare(right.pageId),
    );

  return candidates[0];
}
