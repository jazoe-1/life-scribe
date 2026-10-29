import { describe, expect, it } from 'vitest';
import {
  isQuietTime,
  notificationScheduleSchema,
  shouldNotifyLetterReminder,
  shouldNotifyReveal,
  shouldNotifySealedPage,
  shouldNotifyWeeklyReview,
} from './index';

const schedule = notificationScheduleSchema.parse({
  enabled: true,
  revealTime: '22:30',
  quietStart: '23:30',
  quietEnd: '08:00',
  weeklyReviewWeekday: 0,
});

describe('notification scheduling rules', () => {
  it('handles an overnight quiet period at both sides of midnight', () => {
    expect(isQuietTime(schedule, '23:45')).toBe(true);
    expect(isQuietTime(schedule, '07:59')).toBe(true);
    expect(isQuietTime(schedule, '08:00')).toBe(false);
    expect(isQuietTime(schedule, '12:00')).toBe(false);
  });

  it('only emits a reveal at the configured minute and when content exists', () => {
    expect(shouldNotifyReveal(schedule, { localTime: '22:30', hasContent: true })).toBe(true);
    expect(shouldNotifyReveal(schedule, { localTime: '22:29', hasContent: true })).toBe(false);
    expect(shouldNotifyReveal(schedule, { localTime: '22:30', hasContent: false })).toBe(false);
  });

  it('blocks weekly reviews outside the configured weekday or quiet period', () => {
    expect(shouldNotifyWeeklyReview(schedule, { localTime: '10:00', weekday: 0, hasContent: true })).toBe(
      true,
    );
    expect(shouldNotifyWeeklyReview(schedule, { localTime: '10:00', weekday: 1, hasContent: true })).toBe(
      false,
    );
    expect(shouldNotifyWeeklyReview(schedule, { localTime: '23:45', weekday: 0, hasContent: true })).toBe(
      false,
    );
    expect(
      shouldNotifyWeeklyReview(
        { ...schedule, weeklyReviewEnabled: false },
        { localTime: '10:00', weekday: 0, hasContent: true },
      ),
    ).toBe(false);
  });

  it('requires both the reminder setting and a pending reminder', () => {
    expect(
      shouldNotifyLetterReminder(schedule, { localTime: '10:00', hasContent: true, reminderEligible: true }),
    ).toBe(true);
    expect(
      shouldNotifyLetterReminder(schedule, { localTime: '10:00', hasContent: true, reminderEligible: false }),
    ).toBe(false);
    expect(
      shouldNotifyLetterReminder(
        { ...schedule, letterReminders: false },
        { localTime: '10:00', hasContent: true, reminderEligible: true },
      ),
    ).toBe(false);
  });

  it('uses the common gate for sealed page notifications', () => {
    expect(shouldNotifySealedPage(schedule, { localTime: '10:00', hasContent: true })).toBe(true);
    expect(shouldNotifySealedPage(schedule, { localTime: '10:00', hasContent: false })).toBe(false);
  });
});
