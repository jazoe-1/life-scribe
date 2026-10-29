import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  emptyLibrary,
  librarySchema,
  letterThreadSchema,
  notificationScheduleSchema,
  sealedPageSchema,
} from '@life/core';
import { createVault } from '@life/platform';
import { BookController } from './index';
import { notificationPlan, notificationWakeRequired } from './notifications';

describe('local notification adapter', () => {
  it('keeps notification delivery keys in the encrypted library schema', () => {
    const library = librarySchema.parse({ ...emptyLibrary(), notificationKeys: ['reveal:2026-10-28:22:30'] });
    expect(library.notificationKeys).toEqual(['reveal:2026-10-28:22:30']);
  });

  it('requests a background wake when notifications are enabled, even without automation', () => {
    expect(notificationWakeRequired({ enabled: false })).toBe(false);
    expect(notificationWakeRequired({ enabled: true })).toBe(true);
  });

  it('does not plan notifications without content or during quiet hours', () => {
    const library = emptyLibrary();
    library.notificationSchedule = notificationScheduleSchema.parse({
      enabled: true,
      revealTime: '22:30',
      quietStart: '23:30',
      quietEnd: '08:00',
    });
    expect(notificationPlan(library, new Date('2026-10-28T14:30:00.000Z'))).toEqual([]);
    library.evidence.push({
      id: 'evidence-1',
      type: 'text',
      text: '今天留下一句话。',
      occurredOn: '2026-10-28',
      capturedAt: '2026-10-28T12:00:00.000Z',
      importedAt: '2026-10-28T12:00:00.000Z',
      timezone: 'UTC',
      dateSource: 'user',
      revision: 1,
    });
    expect(notificationPlan(library, new Date('2026-10-28T15:30:00.000Z'))).toEqual([]);
  });

  it('plans reveal at the configured minute and deduplicates by stable keys', () => {
    const library = emptyLibrary();
    library.notificationSchedule = notificationScheduleSchema.parse({ enabled: true, revealTime: '22:30' });
    library.evidence.push({
      id: 'evidence-1',
      type: 'text',
      text: '今天留下一句话。',
      occurredOn: '2026-10-28',
      capturedAt: '2026-10-28T12:00:00.000Z',
      importedAt: '2026-10-28T12:00:00.000Z',
      timezone: 'UTC',
      dateSource: 'user',
      revision: 1,
    });
    const plan = notificationPlan(library, new Date('2026-10-28T22:30:00.000Z'));
    expect(plan.map((item) => item.kind)).toContain('reveal');
    expect(new Set(plan.map((item) => item.key)).size).toBe(plan.length);
  });

  it('treats due sealed pages and eligible letters as notification content', () => {
    const library = emptyLibrary();
    library.notificationSchedule = notificationScheduleSchema.parse({
      enabled: true,
      onlyWhenContent: true,
      revealTime: '23:59',
      quietStart: '00:00',
      quietEnd: '00:01',
    });
    const now = new Date('2026-10-28T10:00:00.000Z');
    library.sealedPages.push(
      sealedPageSchema.parse({
        id: 'sealed-1',
        text: '给未来的自己',
        openAt: now.toISOString(),
        createdAt: '2026-10-01T10:00:00.000Z',
      }),
    );
    library.letterThreads.push(
      letterThreadSchema.parse({
        id: 'thread-reminder',
        pageId: 'page-reminder',
        authorId: 'author-1',
        readerId: 'reader-1',
        createdAt: '2026-10-01T10:00:00.000Z',
        updatedAt: '2026-10-01T10:00:00.000Z',
        lastActivityAt: '2026-10-01T10:00:00.000Z',
        unreadSince: '2026-10-10T10:00:00.000Z',
      }),
    );
    expect(notificationPlan(library, now).map((item) => item.kind)).toEqual([
      'sealed-page',
      'letter-reminder',
    ]);
  });

  it('persists delivered notification keys across a controller restart', async () => {
    const name = 'notification-persistence-' + crypto.randomUUID();
    const controller = new BookController(await createVault(name));
    await controller.initialize();
    await controller.addEvidence({ type: 'text', text: '今天留下一句话。', date: '2026-10-28' });
    await controller.update((library) => ({
      ...library,
      settings: {
        ...library.settings,
        automationPolicy: { ...library.settings.automationPolicy, timezone: 'UTC' },
      },
      notificationSchedule: notificationScheduleSchema.parse({ enabled: true, revealTime: '22:30' }),
    }));
    const now = new Date('2026-10-28T22:30:00.000Z');
    expect(controller.runNotificationCycle(now)).toHaveLength(1);
    await controller.update((library) => library);

    const reopened = new BookController(await createVault(name));
    await reopened.initialize();
    expect(reopened.runNotificationCycle(now)).toEqual([]);
  });
});
