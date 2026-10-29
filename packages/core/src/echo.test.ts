import { describe, expect, it } from 'vitest';
import { capture, editPage, emptyLibrary, type Evidence } from './index';
import { echoWeekKey, findEchoCallback } from './echo';

const source = (id: string, date: string, text: string): Evidence => ({
  id,
  type: 'text',
  text,
  occurredOn: date,
  capturedAt: `${date}T10:00:00.000Z`,
  importedAt: `${date}T10:00:00.000Z`,
  timezone: 'Asia/Shanghai',
  dateSource: 'user',
  revision: 1,
});

describe('local echo callbacks', () => {
  it('defaults the weekly echo allowance to one page', () => {
    expect(emptyLibrary().opening.weeklyLimit).toBe(1);
  });

  it('uses the same local Monday key for every day in one week', () => {
    expect(echoWeekKey(new Date(2026, 9, 26, 12))).toBe('2026-10-26');
    expect(echoWeekKey(new Date(2026, 10, 1, 12))).toBe('2026-10-26');
  });

  it('finds the strongest earlier page using explainable shared terms', () => {
    let library = capture(
      emptyLibrary(),
      source('e1', '2026-10-01', '沿着河边散步，带相机记录晚霞。'),
      '2026-10-01T10:00:00.000Z',
    );
    library = editPage(
      library,
      library.pages[0]!.id,
      '周末散步',
      '沿着河边散步，带相机记录晚霞。',
      'human-1',
      '2026-10-01T10:00:00.000Z',
    );
    const first = library.pages[0]!;
    library = {
      ...library,
      pages: [
        ...library.pages,
        {
          ...first,
          id: 'page-2',
          date: '2026-10-02',
          currentVersionId: 'version-2',
          revision: 1,
          updatedAt: '2026-10-02T10:00:00.000Z',
          versions: [
            {
              ...first.versions[0]!,
              id: 'version-2',
              number: 1,
              title: '河边的晚霞',
              statements: [
                {
                  ...first.versions[0]!.statements[0]!,
                  id: 'statement-2',
                  text: '今天又带相机去河边散步，看见晚霞。',
                },
              ],
              createdAt: '2026-10-02T10:00:00.000Z',
            },
          ],
        },
      ],
    };

    const callback = findEchoCallback(library.pages, 'page-2');
    expect(callback?.pageId).toBe(first.id);
    expect(callback?.sharedTerms).toEqual(expect.arrayContaining(['河边', '散步']));
    expect(callback?.score).toBeGreaterThanOrEqual(2);
  });

  it('does not invent a callback when no earlier terms overlap', () => {
    let library = capture(
      emptyLibrary(),
      source('e1', '2026-10-01', '在海边读书。'),
      '2026-10-01T10:00:00.000Z',
    );
    const first = library.pages[0]!;
    library = editPage(library, first.id, '海边读书', '在海边读书。', 'human-1', '2026-10-01T10:00:00.000Z');
    const current = {
      ...library.pages[0]!,
      id: 'page-2',
      date: '2026-10-02',
      currentVersionId: 'version-2',
      revision: 1,
      updatedAt: '2026-10-02T10:00:00.000Z',
      versions: [
        {
          ...library.pages[0]!.versions[0]!,
          id: 'version-2',
          title: '山顶下雪',
          statements: [
            { ...library.pages[0]!.versions[0]!.statements[0]!, id: 'statement-2', text: '山顶下雪。' },
          ],
        },
      ],
    };
    expect(findEchoCallback([library.pages[0]!, current], current.id)).toBeUndefined();
  });
});
