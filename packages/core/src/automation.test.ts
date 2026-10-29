import { expect, it } from 'vitest';
import {
  automationConditions,
  automationPolicySchema,
  automationWindow,
  emptyLibrary,
  automaticPageEligible,
  capture,
  editPage,
  type Evidence,
} from './index';

const source = (id: string, importedAt = '2026-10-25T10:00:00Z'): Evidence => ({
  id,
  type: 'text',
  text: 'private words',
  revision: 1,
  occurredOn: '2026-10-25',
  capturedAt: importedAt,
  importedAt,
  timezone: 'UTC',
  dateSource: 'device',
});
it('waits on unknown connectivity and power instead of assuming safe conditions', () => {
  const policy = automationPolicySchema.parse({ schedule: 'immediate' });
  expect(automationConditions(policy, { online: null, network: 'wifi', charging: true })).toBe('offline');
  expect(automationConditions(policy, { online: true, network: 'unknown', charging: true })).toBe('wifi');
  expect(automationConditions(policy, { online: true, network: 'wifi', charging: null })).toBe('charging');
  expect(automationConditions(policy, { online: true, network: 'wifi', charging: true })).toBeUndefined();
  expect(
    automationConditions(
      { ...policy, wifiOnly: false, chargingOnly: false },
      { online: true, network: 'unknown', charging: null },
    ),
  ).toBeUndefined();
});
it('uses one civil-time window through DST folds and catches up a skipped nightly time', () => {
  const policy = automationPolicySchema.parse({
    schedule: 'nightly',
    timezone: 'America/Los_Angeles',
    time: '01:30',
  });
  expect(automationWindow(policy, new Date('2026-11-01T08:45:00Z')).key).toBe(
    automationWindow(policy, new Date('2026-11-01T09:45:00Z')).key,
  );
  expect(automationWindow({ ...policy, time: '02:30' }, new Date('2026-03-08T10:05:00Z')).cutoff).toBe(
    '2026-03-08T02:30',
  );
  expect(
    automationWindow({ ...policy, schedule: 'weekly', weekday: 1 }, new Date('2026-10-28T18:00:00Z')).cutoff,
  ).toBe('2026-10-26T01:30');
  expect(automationPolicySchema.safeParse({ timezone: 'not-a-timezone' }).success).toBe(false);
});
it('protects human versions and only selects material before the scheduled cutoff and quiet period', () => {
  let library = capture(emptyLibrary(), source('first'), '2026-10-25T10:00:00Z');
  library.settings.automationPolicy = automationPolicySchema.parse({
    schedule: 'nightly',
    timezone: 'UTC',
    time: '02:00',
  });
  const page = library.pages[0]!;
  expect(automaticPageEligible(library, page, new Date('2026-10-26T01:00:00Z'))).toBe(false);
  expect(automaticPageEligible(library, page, new Date('2026-10-26T03:00:00Z'))).toBe(true);
  library = editPage(library, page.id, 'human title', 'human words', 'human-version', '2026-10-26T03:00:00Z');
  library = capture(library, source('second', '2026-10-26T04:00:00Z'), '2026-10-26T04:00:00Z');
  expect(automaticPageEligible(library, library.pages[0]!, new Date('2026-10-27T03:00:00Z'))).toBe(false);
  const fresh = capture(emptyLibrary(), source('recent', '2026-10-26T04:00:00Z'), '2026-10-26T04:00:00Z');
  fresh.settings.automationPolicy = automationPolicySchema.parse({ schedule: 'immediate' });
  expect(automaticPageEligible(fresh, fresh.pages[0]!, new Date('2026-10-26T04:01:59Z'))).toBe(false);
  expect(automaticPageEligible(fresh, fresh.pages[0]!, new Date('2026-10-26T04:02:00Z'))).toBe(true);
  const conflictCopy = capture(
    emptyLibrary(),
    { ...source('copy'), copiedFromSync: { sourceId: 'original', fingerprint: 'a'.repeat(64) } },
    '2026-10-25T10:00:00Z',
  );
  conflictCopy.settings.automationPolicy = automationPolicySchema.parse({ schedule: 'immediate' });
  expect(automaticPageEligible(conflictCopy, conflictCopy.pages[0]!, new Date('2026-10-26T04:02:00Z'))).toBe(
    false,
  );
});
