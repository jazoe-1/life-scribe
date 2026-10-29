import { z } from 'zod';

const id = z.string().min(1).max(100);
const isoTime = z.iso.datetime({ offset: true });

export const LETTER_MIN_LENGTH = 100;
export const LETTER_MAX_LENGTH = 800;
export const LETTER_DAILY_LIMIT = 3;
export const LETTER_ACTIVE_THREAD_LIMIT = 5;
export const LETTER_PAGE_INBOX_LIMIT = 10;
export const LETTER_REMINDER_AFTER_DAYS = 15;
export const LETTER_REMINDER_WINDOW_DAYS = 7;
export const LETTER_QUIET_ARCHIVE_AFTER_DAYS = 30;

export const letterThreadStatusSchema = z.enum(['active', 'quietly_archived', 'closed']);
export type LetterThreadStatus = z.infer<typeof letterThreadStatusSchema>;

export const letterStatusSchema = z.enum(['draft', 'delivered', 'read', 'archived']);
export type LetterStatus = z.infer<typeof letterStatusSchema>;

export const mailboxLocationSchema = z.enum(['inbox', 'sent', 'none']);
export type MailboxLocation = z.infer<typeof mailboxLocationSchema>;

export const letterThreadSchema = z
  .object({
    id,
    pageId: id,
    authorId: id,
    readerId: id,
    status: letterThreadStatusSchema.default('active'),
    createdAt: isoTime,
    updatedAt: isoTime,
    lastActivityAt: isoTime,
    /** The participant who must act next. Undefined for a new thread. */
    waitingFor: id.optional(),
    /** When set, the recipient has an unread delivered letter. */
    unreadSince: isoTime.optional(),
    reminderSentAt: isoTime.optional(),
    closedAt: isoTime.optional(),
  })
  .strict();
export type LetterThread = z.infer<typeof letterThreadSchema>;

export const letterSchema = z
  .object({
    id,
    threadId: id,
    pageId: id,
    senderId: id,
    recipientId: id,
    text: z.string().min(LETTER_MIN_LENGTH).max(LETTER_MAX_LENGTH),
    status: letterStatusSchema.default('delivered'),
    mailbox: mailboxLocationSchema.default('none'),
    createdAt: isoTime,
    deliveredAt: isoTime.optional(),
    readAt: isoTime.optional(),
    /** Set only by the sender; permits the recipient to include this letter in an export. */
    exportApprovedAt: isoTime.optional(),
  })
  .strict();
export type Letter = z.infer<typeof letterSchema>;

export function setLetterExportPermission(letter: Letter, approved: boolean, now: string): Letter {
  return letterSchema.parse({
    ...letter,
    exportApprovedAt: approved ? now : undefined,
  });
}

export const letterReminderSchema = z
  .object({
    threadId: id,
    sentAt: isoTime,
    expiresAt: isoTime,
  })
  .strict();
export type LetterReminder = z.infer<typeof letterReminderSchema>;

export const mailboxEntrySchema = z
  .object({
    letterId: id,
    ownerId: id,
    location: z.enum(['inbox', 'sent']),
    stored: z.boolean().default(true),
    updatedAt: isoTime,
  })
  .strict();
export type MailboxEntry = z.infer<typeof mailboxEntrySchema>;

export const letterReportSchema = z
  .object({
    id,
    threadId: id,
    reporterId: id,
    reason: z.string().min(1).max(500),
    createdAt: isoTime,
    status: z.enum(['pending', 'reviewed']).default('pending'),
  })
  .strict();
export type LetterReport = z.infer<typeof letterReportSchema>;

export const letterBlockSchema = z.object({ threadId: id, blockerId: id, createdAt: isoTime }).strict();
export type LetterBlock = z.infer<typeof letterBlockSchema>;

export type LetterError =
  | 'AUTHOR_BOOK_REQUIRED'
  | 'PAGE_CLOSED'
  | 'THREAD_EXISTS'
  | 'ACTIVE_THREAD_LIMIT'
  | 'DAILY_LIMIT'
  | 'THREAD_CLOSED'
  | 'THREAD_ARCHIVED'
  | 'WAITING_FOR_RECIPIENT'
  | 'PAGE_INBOX_LIMIT'
  | 'INVALID_TEXT'
  | 'BLOCKED';

export type LetterDecision = { ok: true } | { ok: false; error: LetterError };

function atDayOffset(value: string, days: number): number {
  return Date.parse(value) + days * 24 * 60 * 60 * 1000;
}

/** Reject links, contact details, media references and control characters before delivery. */
export function validateLetterText(text: string): LetterDecision {
  const value = text.normalize('NFKC').trim();
  if (value.length < LETTER_MIN_LENGTH || value.length > LETTER_MAX_LENGTH)
    return { ok: false, error: 'INVALID_TEXT' };
  if (/https?:\/\/|www\.|\bdata:(?:image|audio|video)\/|\b(?:blob|file|content):/i.test(value))
    return { ok: false, error: 'INVALID_TEXT' };
  if (/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/.test(value)) return { ok: false, error: 'INVALID_TEXT' };
  if (/(?:微信|微信号|手机号|电话|QQ|telegram|whatsapp|wechat)\s*[:：]?\s*[A-Za-z0-9_+()-]{4,}/i.test(value))
    return { ok: false, error: 'INVALID_TEXT' };
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value))
    return { ok: false, error: 'INVALID_TEXT' };
  return { ok: true };
}

export function activeThreadCount(threads: LetterThread[], ownerId: string): number {
  return threads.filter(
    (thread) => thread.status === 'active' && (thread.authorId === ownerId || thread.readerId === ownerId),
  ).length;
}

export function outgoingCountSince(letters: Letter[], senderId: string, since: string): number {
  const cutoff = Date.parse(since);
  return letters.filter((letter) => letter.senderId === senderId && Date.parse(letter.createdAt) >= cutoff)
    .length;
}

export function pageInboxCount(letters: Letter[], pageId: string, recipientId: string): number {
  return letters.filter(
    (letter) =>
      letter.pageId === pageId && letter.recipientId === recipientId && letter.status !== 'archived',
  ).length;
}

export function canStartLetter(input: {
  authorHasBook: boolean;
  pageOpen: boolean;
  existingThread?: LetterThread;
  threads: LetterThread[];
  ownerId: string;
  now: string;
  outgoingLetters: Letter[];
  dayStart: string;
  blocked?: boolean;
}): LetterDecision {
  if (!input.authorHasBook) return { ok: false, error: 'AUTHOR_BOOK_REQUIRED' };
  if (!input.pageOpen) return { ok: false, error: 'PAGE_CLOSED' };
  if (input.blocked) return { ok: false, error: 'BLOCKED' };
  if (input.existingThread) return { ok: false, error: 'THREAD_EXISTS' };
  if (activeThreadCount(input.threads, input.ownerId) >= LETTER_ACTIVE_THREAD_LIMIT)
    return { ok: false, error: 'ACTIVE_THREAD_LIMIT' };
  if (outgoingCountSince(input.outgoingLetters, input.ownerId, input.dayStart) >= LETTER_DAILY_LIMIT)
    return { ok: false, error: 'DAILY_LIMIT' };
  return { ok: true };
}

export function canSendLetter(input: {
  thread: LetterThread;
  letters: Letter[];
  senderId: string;
  pageId: string;
  recipientId: string;
  text: string;
  now: string;
  pageInboxTotal: number;
  blocked?: boolean;
}): LetterDecision {
  const textCheck = validateLetterText(input.text);
  if (!textCheck.ok) return textCheck;
  if (input.blocked) return { ok: false, error: 'BLOCKED' };
  if (input.thread.status === 'closed') return { ok: false, error: 'THREAD_CLOSED' };
  if (input.thread.status === 'quietly_archived') return { ok: false, error: 'THREAD_ARCHIVED' };
  const validPair =
    (input.senderId === input.thread.authorId && input.recipientId === input.thread.readerId) ||
    (input.senderId === input.thread.readerId && input.recipientId === input.thread.authorId);
  if (input.thread.pageId !== input.pageId || !validPair) return { ok: false, error: 'PAGE_CLOSED' };
  if (input.thread.waitingFor && input.thread.waitingFor !== input.senderId)
    return { ok: false, error: 'WAITING_FOR_RECIPIENT' };
  if (input.pageInboxTotal >= LETTER_PAGE_INBOX_LIMIT) return { ok: false, error: 'PAGE_INBOX_LIMIT' };
  return { ok: true };
}

/** Mark one delivered letter as read and make the thread ready for a reply. */
export function markLetterRead(
  thread: LetterThread,
  letter: Letter,
  readerId: string,
  now: string,
): { thread: LetterThread; letter: Letter } {
  if (letter.recipientId !== readerId) throw new Error('LETTER_NOT_RECIPIENT');
  const nextLetter = letterSchema.parse({ ...letter, status: 'read', readAt: now });
  const nextThread = letterThreadSchema.parse({
    ...thread,
    waitingFor: letter.senderId,
    unreadSince: undefined,
    updatedAt: now,
    lastActivityAt: now,
  });
  return { thread: nextThread, letter: nextLetter };
}

export function deliverLetter(
  thread: LetterThread,
  input: Omit<Letter, 'status' | 'mailbox' | 'deliveredAt'>,
): { thread: LetterThread; letter: Letter } {
  const check = validateLetterText(input.text);
  if (!check.ok) throw new Error(check.error);
  const letter = letterSchema.parse({
    ...input,
    status: 'delivered',
    mailbox: 'none',
    deliveredAt: input.createdAt,
  });
  const nextThread = letterThreadSchema.parse({
    ...thread,
    waitingFor: input.recipientId,
    unreadSince: input.createdAt,
    updatedAt: input.createdAt,
    lastActivityAt: input.createdAt,
  });
  return { thread: nextThread, letter };
}

export function shouldOfferReminder(thread: LetterThread, now: string): boolean {
  if (thread.status !== 'active' || !thread.unreadSince || thread.reminderSentAt) return false;
  const start = atDayOffset(thread.unreadSince, LETTER_REMINDER_AFTER_DAYS);
  const end = atDayOffset(thread.unreadSince, LETTER_REMINDER_AFTER_DAYS + LETTER_REMINDER_WINDOW_DAYS);
  const current = Date.parse(now);
  return current >= start && current <= end;
}

export function sendReminder(
  thread: LetterThread,
  now: string,
): { thread: LetterThread; reminder: LetterReminder } {
  if (!shouldOfferReminder(thread, now)) throw new Error('REMINDER_UNAVAILABLE');
  const reminder = letterReminderSchema.parse({
    threadId: thread.id,
    sentAt: now,
    expiresAt: new Date(
      atDayOffset(thread.unreadSince!, LETTER_REMINDER_AFTER_DAYS + LETTER_REMINDER_WINDOW_DAYS),
    ).toISOString(),
  });
  return {
    thread: letterThreadSchema.parse({ ...thread, reminderSentAt: now, updatedAt: now }),
    reminder,
  };
}

export function quietlyArchiveIfIdle(thread: LetterThread, now: string): LetterThread {
  if (
    thread.status === 'active' &&
    Date.parse(now) >= atDayOffset(thread.lastActivityAt, LETTER_QUIET_ARCHIVE_AFTER_DAYS)
  )
    return letterThreadSchema.parse({ ...thread, status: 'quietly_archived', updatedAt: now });
  return thread;
}

export function closeLetterThread(thread: LetterThread, now: string): LetterThread {
  if (thread.status === 'closed') return thread;
  return letterThreadSchema.parse({ ...thread, status: 'closed', closedAt: now, updatedAt: now });
}

export function setMailboxLocation(letter: Letter, location: MailboxLocation, now: string): Letter {
  void now;
  return letterSchema.parse({
    ...letter,
    mailbox: location,
    status: location === 'none' ? 'archived' : letter.status,
  });
}
