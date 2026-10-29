import {
  shouldNotifyLetterReminder,
  shouldNotifyReveal,
  shouldNotifySealedPage,
  shouldNotifyWeeklyReview,
  shouldOfferReminder,
  type Library,
} from '@life/core';

export type LocalNotificationKind = 'reveal' | 'weekly-review' | 'letter-reminder' | 'sealed-page';

export type LocalNotification = {
  kind: LocalNotificationKind;
  key: string;
  title: string;
  body: string;
};

/** Notification-only schedules still need a background wake so a locked app
 * can evaluate the local plan. The worker remains content-gated and never
 * requests permission from a headless task. */
export function notificationWakeRequired(
  schedule: Pick<Library['notificationSchedule'], 'enabled'>,
): boolean {
  return schedule.enabled;
}

function localParts(library: Library, now: Date): { time: string; weekday: number } {
  const timezone = library.settings.automationPolicy.timezone;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    weekday: 'short',
  }).formatToParts(now);
  const value = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    time: `${value('hour')}:${value('minute')}`,
    weekday: Math.max(0, weekdays.indexOf(value('weekday'))),
  };
}

/** Build the notifications eligible at this instant without touching a platform API. */
export function notificationPlan(library: Library, now = new Date()): LocalNotification[] {
  const schedule = library.notificationSchedule;
  const { time, weekday } = localParts(library, now);
  const hasPageContent = library.pages.length > 0 || library.evidence.length > 0;
  const context = { localTime: time, hasContent: hasPageContent };
  const plan: LocalNotification[] = [];
  if (shouldNotifyReveal(schedule, context))
    plan.push({
      kind: 'reveal',
      key: `reveal:${now.toISOString().slice(0, 10)}:${time}`,
      title: '回响',
      body: '有一页过去，正在等你翻开。',
    });
  if (shouldNotifyWeeklyReview(schedule, { ...context, weekday }))
    plan.push({
      kind: 'weekly-review',
      key: `weekly-review:${now.toISOString().slice(0, 10)}`,
      title: '每周回顾',
      body: '这一周留下的页，已经整理好了。',
    });
  const dueSealedPages = library.sealedPages.filter(
    (page) => page.openAt <= now.toISOString() && page.status !== 'opened',
  );
  if (
    shouldNotifySealedPage(schedule, { ...context, hasContent: hasPageContent || dueSealedPages.length > 0 })
  )
    for (const page of dueSealedPages)
      plan.push({
        kind: 'sealed-page',
        key: `sealed-page:${page.id}`,
        title: '封存页已到期',
        body: '你写给未来的那一页，现在可以打开了。',
      });
  const reminderEligible = library.letterThreads.some((thread) =>
    shouldOfferReminder(thread, now.toISOString()),
  );
  if (
    shouldNotifyLetterReminder(schedule, {
      ...context,
      hasContent: hasPageContent || reminderEligible,
      reminderEligible,
    })
  )
    for (const thread of library.letterThreads)
      if (shouldOfferReminder(thread, now.toISOString()))
        plan.push({
          kind: 'letter-reminder',
          key: `letter-reminder:${thread.id}`,
          title: '来信提醒',
          body: '有一封信还没有被读到。',
        });
  return plan;
}

/** Deliver already-authorized browser notifications. We intentionally never
 * request permission from a background wake; the settings/UI must obtain it
 * through an explicit user gesture first. Native and desktop adapters can
 * consume the same LocalNotification payload through their own bridge. */
export function deliverBrowserNotifications(plan: LocalNotification[]): void {
  if (!plan.length || typeof globalThis === 'undefined') return;
  const NotificationCtor = (globalThis as typeof globalThis & { Notification?: typeof Notification })
    .Notification;
  if (!NotificationCtor || NotificationCtor.permission !== 'granted') return;
  for (const item of plan) new NotificationCtor(item.title, { body: item.body, tag: item.key });
}
