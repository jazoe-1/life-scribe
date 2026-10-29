import { describe, expect, it } from 'vitest';
import {
  LETTER_MAX_LENGTH,
  canSendLetter,
  canStartLetter,
  closeLetterThread,
  deliverLetter,
  letterSchema,
  letterThreadSchema,
  markLetterRead,
  quietlyArchiveIfIdle,
  sendReminder,
  setMailboxLocation,
  setLetterExportPermission,
  shouldOfferReminder,
  validateLetterText,
  type Letter,
} from './letters';

const createdAt = '2026-10-01T12:00:00.000Z';
const thread = letterThreadSchema.parse({
  id: 'thread-1',
  pageId: 'page-1',
  authorId: 'author-1',
  readerId: 'reader-1',
  createdAt,
  updatedAt: createdAt,
  lastActivityAt: createdAt,
});
const text = 'a'.repeat(100);

function letter(overrides: Partial<Letter> = {}): Letter {
  return letterSchema.parse({
    id: 'letter-1',
    threadId: thread.id,
    pageId: thread.pageId,
    senderId: thread.authorId,
    recipientId: thread.readerId,
    text,
    createdAt,
    deliveredAt: createdAt,
    ...overrides,
  });
}

describe('letter safety and delivery rules', () => {
  it('requires 100–800 characters and rejects links and contact details', () => {
    expect(validateLetterText('too short').ok).toBe(false);
    expect(validateLetterText(`${text} https://example.com`).ok).toBe(false);
    expect(validateLetterText(`${text} me@example.com`).ok).toBe(false);
    expect(validateLetterText('a'.repeat(LETTER_MAX_LENGTH + 1)).ok).toBe(false);
    expect(validateLetterText(text).ok).toBe(true);
  });

  it('enforces book, duplicate-thread, active-thread and daily limits', () => {
    expect(
      canStartLetter({
        authorHasBook: false,
        pageOpen: true,
        threads: [],
        ownerId: 'author-1',
        now: createdAt,
        outgoingLetters: [],
        dayStart: '2026-10-01T00:00:00.000Z',
      }),
    ).toEqual({ ok: false, error: 'AUTHOR_BOOK_REQUIRED' });
    expect(
      canStartLetter({
        authorHasBook: true,
        pageOpen: true,
        existingThread: thread,
        threads: [],
        ownerId: 'author-1',
        now: createdAt,
        outgoingLetters: [],
        dayStart: '2026-10-01T00:00:00.000Z',
      }),
    ).toEqual({ ok: false, error: 'THREAD_EXISTS' });
    const outbound = [letter(), letter({ id: 'letter-2' }), letter({ id: 'letter-3' })];
    expect(
      canStartLetter({
        authorHasBook: true,
        pageOpen: true,
        threads: [],
        ownerId: 'author-1',
        now: createdAt,
        outgoingLetters: outbound,
        dayStart: '2026-10-01T00:00:00.000Z',
      }),
    ).toEqual({ ok: false, error: 'DAILY_LIMIT' });
  });

  it('allows one reply at a time and marks the recipient as next sender after reading', () => {
    const delivered = deliverLetter(thread, {
      id: 'letter-1',
      threadId: thread.id,
      pageId: thread.pageId,
      senderId: thread.authorId,
      recipientId: thread.readerId,
      text,
      createdAt,
    });
    expect(delivered.thread.waitingFor).toBe(thread.readerId);
    expect(
      canSendLetter({
        thread: delivered.thread,
        letters: [delivered.letter],
        senderId: thread.authorId,
        pageId: thread.pageId,
        recipientId: thread.readerId,
        text,
        now: '2026-10-02T12:00:00.000Z',
        pageInboxTotal: 1,
      }),
    ).toEqual({ ok: false, error: 'WAITING_FOR_RECIPIENT' });
    const read = markLetterRead(
      delivered.thread,
      delivered.letter,
      thread.readerId,
      '2026-10-03T12:00:00.000Z',
    );
    expect(read.thread.waitingFor).toBe(thread.authorId);
    expect(read.letter.status).toBe('read');
  });

  it('offers one reminder during the 15-day/7-day window and then records it', () => {
    expect(shouldOfferReminder({ ...thread, unreadSince: createdAt }, '2026-10-16T12:00:00.000Z')).toBe(true);
    expect(shouldOfferReminder({ ...thread, unreadSince: createdAt }, '2026-10-24T12:00:00.000Z')).toBe(
      false,
    );
    const result = sendReminder({ ...thread, unreadSince: createdAt }, '2026-10-16T12:00:00.000Z');
    expect(result.reminder.threadId).toBe(thread.id);
    expect(result.thread.reminderSentAt).toBe('2026-10-16T12:00:00.000Z');
    expect(shouldOfferReminder(result.thread, '2026-10-17T12:00:00.000Z')).toBe(false);
  });

  it('quietly archives after 30 days and keeps one-sided close idempotent', () => {
    const archived = quietlyArchiveIfIdle(thread, '2026-10-31T12:00:00.000Z');
    expect(archived.status).toBe('quietly_archived');
    const closed = closeLetterThread(archived, '2026-11-01T12:00:00.000Z');
    expect(closed.status).toBe('closed');
    expect(closeLetterThread(closed, '2026-11-02T12:00:00.000Z')).toEqual(closed);
  });

  it('can remove a letter from the mailbox without deleting the source letter', () => {
    const stored = letter({ mailbox: 'inbox', status: 'read' });
    const removed = setMailboxLocation(stored, 'none', '2026-10-04T12:00:00.000Z');
    expect(removed.id).toBe(stored.id);
    expect(removed.mailbox).toBe('none');
    expect(removed.status).toBe('archived');
  });

  it('keeps export permission explicit and reversible', () => {
    const approved = setLetterExportPermission(letter(), true, '2026-10-04T12:00:00.000Z');
    expect(approved.exportApprovedAt).toBe('2026-10-04T12:00:00.000Z');
    expect(
      setLetterExportPermission(approved, false, '2026-10-05T12:00:00.000Z').exportApprovedAt,
    ).toBeUndefined();
  });
});
