import { z } from 'zod';
import type { Library, Page } from './index';

export const automationPolicySchema = z.object({
  schedule: z.enum(['manual', 'immediate', 'nightly', 'weekly']).default('manual'),
  timezone: z
    .string()
    .min(1)
    .max(100)
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: zone }).format();
        return true;
      } catch {
        return false;
      }
    })
    .default('UTC'),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('02:00'),
  weekday: z.number().int().min(0).max(6).default(0),
  wifiOnly: z.boolean().default(true),
  chargingOnly: z.boolean().default(true),
  maxPagesPerWindow: z.number().int().min(1).max(20).default(3),
  perTaskMaxMicros: z.number().int().min(1).max(1000000000).default(100000),
  mediaConsent: z
    .object({ photos: z.boolean(), audio: z.boolean() })
    .default({ photos: false, audio: false }),
});
export type AutomationPolicy = z.infer<typeof automationPolicySchema>;
export const automationGrantSchema = z.object({
  id: z.string().min(1).max(100),
  serviceUrl: z.string().min(1).max(2000),
  disclosureRevision: z.string().regex(/^[a-f0-9]{64}$/),
  monthlyBudgetMicros: z.number().int().min(1).max(1000000000),
  policy: automationPolicySchema,
  authorizedAt: z.iso.datetime(),
});
export type AutomationGrant = z.infer<typeof automationGrantSchema>;
export const automaticJobSchema = z.object({
  grantId: z.string().min(1).max(100),
  windowKey: z.string().min(1).max(200),
});
export const automationReasonSchema = z.enum([
  'disabled',
  'paused',
  'authorization',
  'offline',
  'wifi',
  'charging',
  'idle',
  'working',
  'budget',
  'estimate',
  'disclosure',
  'service',
  'deferred',
  'error',
]);
export type AutomationReason = z.infer<typeof automationReasonSchema>;
export const automationStatusSchema = z.object({
  checkedAt: z.iso.datetime(),
  reason: automationReasonSchema,
  budgetWarning: z.boolean().default(false),
  queued: z.number().int().nonnegative().default(0),
});
export type AutomationEnvironment = {
  online: boolean | null;
  network: 'wifi' | 'ethernet' | 'cellular' | 'unknown' | 'offline';
  charging: boolean | null;
};

export function automationConditions(
  policy: Pick<AutomationPolicy, 'wifiOnly' | 'chargingOnly'>,
  environment: AutomationEnvironment,
): AutomationReason | undefined {
  if (environment.online !== true) return 'offline';
  if (policy.wifiOnly && environment.network !== 'wifi') return 'wifi';
  if (policy.chargingOnly && environment.charging !== true) return 'charging';
}

function wallTime(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)!.value;
  return `${value('year')}-${value('month')}-${value('day')}T${value('hour')}:${value('minute')}`;
}

// Compare civil dates in the selected zone. A repeated DST hour has one window;
// a skipped hour is caught up after the clock moves past it, never run twice.
export function automationWindow(
  policy: Pick<AutomationPolicy, 'schedule' | 'timezone' | 'time' | 'weekday'>,
  now: Date,
): { key: string; cutoff?: string } {
  const wall = wallTime(now, policy.timezone);
  if (policy.schedule === 'immediate') return { key: `${policy.timezone}/${wall.slice(0, 10)}` };
  const date = new Date(`${wall.slice(0, 10)}T00:00:00Z`);
  if (wall.slice(11) < policy.time) date.setUTCDate(date.getUTCDate() - 1);
  if (policy.schedule === 'weekly')
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() - policy.weekday + 7) % 7));
  const cutoff = `${date.toISOString().slice(0, 10)}T${policy.time}`;
  return { key: `${policy.timezone}/${cutoff}`, cutoff };
}

export function automationAuthorization(library: Library): AutomationReason | undefined {
  const { settings } = library;
  const grant = settings.automationGrant;
  if (!settings.automation || settings.automationPolicy.schedule === 'manual') return 'disabled';
  if (settings.aiPaused) return 'paused';
  if (
    !grant ||
    settings.mode !== 'platform' ||
    grant.serviceUrl !== settings.apiUrl ||
    grant.monthlyBudgetMicros !== settings.monthlyBudgetMicros ||
    JSON.stringify(grant.policy) !== JSON.stringify(settings.automationPolicy)
  )
    return 'authorization';
}

export function automaticPageEligible(library: Library, page: Page, now: Date): boolean {
  const policy = library.settings.automationPolicy;
  if (
    page.status === 'locked' ||
    page.status === 'accepted' ||
    page.versions.some((version) => version.source === 'user')
  )
    return false;
  const current = page.versions.find((version) => version.id === page.currentVersionId);
  if (!current || current.source !== 'evidence') return false;
  // Failed or uncertain work needs a deliberate human decision, never another task ID.
  if (
    library.jobs.some(
      (job) =>
        (!job.kind || job.kind === 'diary') &&
        job.pageId === page.id &&
        (['queued', 'running', 'failed', 'cancelled'].includes(job.status) ||
          job.inputRevision === page.revision),
    )
  )
    return false;
  const sources = library.evidence.filter((source) => page.evidenceIds.includes(source.id));
  if (sources.some((source) => source.copiedFromSync)) return false;
  if (
    !sources.length ||
    !sources.some(
      (source) =>
        source.text.trim() ||
        (source.type === 'photo' && policy.mediaConsent.photos) ||
        (source.type === 'voice' && policy.mediaConsent.audio) ||
        library.enrichments.some(
          (item) => item.evidenceId === source.id && (item.transcript || item.observation),
        ),
    )
  )
    return false;
  const { cutoff } = automationWindow(policy, now);
  if (sources.some((source) => Date.parse(source.importedAt) > now.getTime() - 120000)) return false;
  return (
    !cutoff || sources.every((source) => wallTime(new Date(source.importedAt), policy.timezone) <= cutoff)
  );
}
