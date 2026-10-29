import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { letterSchema, letterThreadSchema } from '@life/core';
import { createVault } from '@life/platform';
import { BookController } from './index';

afterEach(() => vi.unstubAllGlobals());

it('maps a participant-specific remote mailbox onto cross-account letters', async () => {
  const controller = new BookController(await createVault(`letters-sync-${crypto.randomUUID()}`));
  await controller.initialize();
  const now = '2026-10-28T00:00:00.000Z';
  const thread = {
    id: 'thread-cross',
    pageId: 'page-cross',
    authorId: 'a'.repeat(64),
    readerId: 'b'.repeat(64),
    status: 'active',
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    waitingFor: 'a'.repeat(64),
  };
  const letter = {
    id: 'letter-cross',
    threadId: thread.id,
    pageId: thread.pageId,
    senderId: 'b'.repeat(64),
    recipientId: 'a'.repeat(64),
    text: 'x'.repeat(100),
    status: 'delivered',
    mailbox: 'none',
    createdAt: now,
    deliveredAt: now,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        threads: [thread],
        letters: [letter],
        reminders: [],
        mailbox: [
          { letterId: letter.id, ownerId: 'b'.repeat(64), location: 'sent', stored: true, updatedAt: now },
        ],
      }),
    ),
  );
  await controller.syncLetters();
  expect(controller.snapshot().letters[0]?.mailbox).toBe('sent');
  expect(controller.snapshot().mailbox[0]?.ownerId).toBe('b'.repeat(64));
});

it('removes previously synced letter copies after remote deletion while keeping local pending records', async () => {
  const controller = new BookController(await createVault(`letters-revocation-${crypto.randomUUID()}`));
  await controller.initialize();
  const now = '2026-10-28T00:00:00.000Z';
  const remoteThread = letterThreadSchema.parse({
    id: 'thread-remote-delete',
    pageId: 'page-remote-delete',
    authorId: 'a'.repeat(64),
    readerId: 'b'.repeat(64),
    status: 'active',
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
  });
  const remoteLetter = letterSchema.parse({
    id: 'letter-remote-delete',
    threadId: remoteThread.id,
    pageId: remoteThread.pageId,
    senderId: remoteThread.authorId,
    recipientId: remoteThread.readerId,
    text: 'x'.repeat(100),
    status: 'delivered',
    mailbox: 'none',
    createdAt: now,
    deliveredAt: now,
  });
  let deleted = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        threads: deleted ? [] : [remoteThread],
        letters: deleted ? [] : [remoteLetter],
        reminders: [],
        mailbox: [],
      }),
    ),
  );
  await controller.syncLetters();
  await controller.update((library) => ({
    ...library,
    letterThreads: [
      ...library.letterThreads,
      letterThreadSchema.parse({
        ...remoteThread,
        id: 'thread-local-pending',
        pageId: 'page-local-pending',
      }),
    ],
    letters: [
      ...library.letters,
      letterSchema.parse({
        ...remoteLetter,
        id: 'letter-local-pending',
        threadId: 'thread-local-pending',
        pageId: 'page-local-pending',
      }),
    ],
  }));
  deleted = true;
  await controller.syncLetters();
  expect(controller.snapshot().letterThreads.map((item) => item.id)).toEqual(['thread-local-pending']);
  expect(controller.snapshot().letters.map((item) => item.id)).toEqual(['letter-local-pending']);
});

it('keeps an offline block local and gates new sends until it is removed', async () => {
  const controller = new BookController(await createVault(`letters-block-offline-${crypto.randomUUID()}`));
  await controller.initialize();
  const now = '2026-10-28T00:00:00.000Z';
  const thread = letterThreadSchema.parse({
    id: 'thread-offline-block',
    pageId: 'page-offline-block',
    authorId: 'local-owner',
    readerId: 'reader-offline',
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
  });
  await controller.update((library) => ({ ...library, letterThreads: [thread] }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('offline');
    }),
  );

  await controller.blockLetterRemote(thread.id);
  expect(controller.snapshot().letterBlocks).toEqual([
    { threadId: thread.id, blockerId: 'local-owner', createdAt: expect.any(String) },
  ]);
  await expect(controller.sendLetter(thread.id, 'x'.repeat(100))).rejects.toThrow('BLOCKED');
  await controller.blockLetterRemote(thread.id, false);
  expect(controller.snapshot().letterBlocks).toEqual([]);
});
