import type { NotificationSchedule } from './product';

export type NotificationKind = 'reveal' | 'weekly-review' | 'letter-reminder' | 'sealed-page';

type NotificationContext = {
  /** Local wall-clock time in `HH:MM` form. */
  localTime: string;
  /** Local weekday, where Sunday is 0. */
  weekday?: number;
  /** Whether there is content worth notifying about. */
  hasContent: boolean;
  /** Whether a letter reminder is currently eligible. */
  reminderEligible?: boolean;
};

function minutes(value: string): number {
  const parts = value.split(':').map(Number);
  const hours = parts[0] ?? 0;
  const mins = parts[1] ?? 0;
  return hours * 60 + mins;
}

/** True when a local wall-clock time falls inside the configured quiet period. */
export function isQuietTime(schedule: NotificationSchedule, localTime: string): boolean {
  const current = minutes(localTime);
  const start = minutes(schedule.quietStart);
  const end = minutes(schedule.quietEnd);
  if (start === end) return false;
  return start < end ? current >= start && current < end : current >= start || current < end;
}

/** Shared gate for all user-facing notifications. */
export function notificationAllowed(
  schedule: NotificationSchedule,
  kind: NotificationKind,
  context: NotificationContext,
): boolean {
  if (!schedule.enabled || isQuietTime(schedule, context.localTime)) return false;
  if (schedule.onlyWhenContent && !context.hasContent) return false;
  if (kind === 'letter-reminder' && (!schedule.letterReminders || !context.reminderEligible)) return false;
  if (kind === 'weekly-review' && !schedule.weeklyReviewEnabled) return false;
  if (kind === 'weekly-review' && context.weekday !== schedule.weeklyReviewWeekday) return false;
  return true;
}

/** Whether a reveal notification is due in the current local minute. */
export function shouldNotifyReveal(
  schedule: NotificationSchedule,
  context: Omit<NotificationContext, 'weekday' | 'reminderEligible'>,
): boolean {
  return context.localTime === schedule.revealTime && notificationAllowed(schedule, 'reveal', context);
}

/** Whether the weekly review can be delivered at the current local time. */
export function shouldNotifyWeeklyReview(
  schedule: NotificationSchedule,
  context: Pick<NotificationContext, 'localTime' | 'weekday' | 'hasContent'>,
): boolean {
  return notificationAllowed(schedule, 'weekly-review', context);
}

/** Whether a pending letter reminder may be delivered right now. */
export function shouldNotifyLetterReminder(
  schedule: NotificationSchedule,
  context: Pick<NotificationContext, 'localTime' | 'hasContent' | 'reminderEligible'>,
): boolean {
  return notificationAllowed(schedule, 'letter-reminder', context);
}

/** Whether a sealed page unlock notification may be delivered right now. */
export function shouldNotifySealedPage(
  schedule: NotificationSchedule,
  context: Pick<NotificationContext, 'localTime' | 'hasContent'>,
): boolean {
  return notificationAllowed(schedule, 'sealed-page', context);
}
