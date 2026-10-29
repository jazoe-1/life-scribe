import { AiError, type CallUsage } from '@life/ai';
import {
  feeRecordSchema,
  feeReviewRequestSchema,
  feeResolutionRequestSchema,
  callUsageSchema,
  type FeeRecord,
  type FeeReviewRequest,
  type FeeResolutionRequest,
  type BillingFilter,
} from '@life/core';
import type { Repository, StoredJob, Tenant } from './repository';

export const EXECUTION_STALE_MS = 300000;
export function touchBilling(job: StoredJob): number {
  job.billingRevision = (job.billingRevision ?? 1) + 1;
  return job.billingRevision;
}
function held(job: StoredJob): number {
  return job.heldMicros ?? (job.reservationHeld ? job.estimatedMicros : 0);
}
function known(job: StoredJob): number {
  return Math.max(
    job.observedCostMicros ?? 0,
    (job.calls ?? []).reduce((sum, call) => sum + call.costMicros, 0),
  );
}
function reopen(tenant: Tenant, job: StoredJob): void {
  job.lateUsageAfterResolution = true;
  job.costUncertain = true;
  const next = Math.max(
    0,
    job.estimatedMicros - (job.accountedMicros ?? 0),
    known(job) - (job.accountedMicros ?? 0),
  );
  tenant.budget[job.month]!.reserved += next - held(job);
  job.heldMicros = next;
  job.reservationHeld = next > 0;
}
export function recordModelUsage(tenant: Tenant, job: StoredJob, usage: CallUsage): void {
  const parsed = callUsageSchema.safeParse(usage);
  if (!parsed.success) throw new AiError('INVALID_USAGE');
  usage = parsed.data;
  const previous = job.calls?.find((call) => call.stepId === usage.stepId);
  if (previous && JSON.stringify(previous) === JSON.stringify(usage)) return;
  job.calls = [...(job.calls ?? []).filter((call) => call.stepId !== usage.stepId), usage];
  if (job.feeResolutions?.length) reopen(tenant, job);
  touchBilling(job);
}
export function settleUsage(tenant: Tenant, job: StoredJob, knownCost: number, uncertain: boolean): void {
  if (!Number.isSafeInteger(knownCost) || knownCost < 0) throw new AiError('INVALID_USAGE');
  if (job.feeResolutions?.length) {
    if (knownCost > known(job)) {
      job.observedCostMicros = knownCost;
      reopen(tenant, job);
      touchBilling(job);
    }
    return;
  }
  const account = tenant.budget[job.month]!;
  const nextHold = uncertain ? Math.max(0, job.estimatedMicros - knownCost) : 0;
  account.spent += Math.max(0, knownCost - (job.accountedMicros ?? 0));
  account.reserved = Math.max(0, account.reserved - held(job) + nextHold);
  job.heldMicros = nextHold;
  job.reservationHeld = nextHold > 0;
  job.accountedMicros = Math.max(knownCost, job.accountedMicros ?? 0);
  job.observedCostMicros = Math.max(knownCost, job.observedCostMicros ?? 0);
  job.costUncertain = uncertain;
  touchBilling(job);
}
export function feeRecord(job: StoredJob): FeeRecord {
  const latestReview = job.feeReviews?.at(-1);
  const latestResolution = job.feeResolutions?.at(-1);
  const uncertain = job.costUncertain ?? (held(job) > 0 || Boolean(job.callInFlight));
  const terminal = !['queued', 'running'].includes(job.status);
  const legacyEnded =
    !job.startedAt || Date.now() - new Date(job.progressAt ?? job.startedAt).getTime() > EXECUTION_STALE_MS;
  const status: FeeRecord['status'] = !terminal
    ? 'reserved'
    : latestReview && latestReview.revision > (latestResolution?.revision ?? 0)
      ? 'review-requested'
      : job.lateUsageAfterResolution
        ? 'review-required'
        : latestResolution
          ? 'confirmed'
          : uncertain
            ? 'uncertain'
            : 'estimated';
  return feeRecordSchema.parse({
    jobId: job.id,
    kind: job.kind,
    createdAt: job.createdAt,
    month: job.month,
    taskStatus: job.status,
    errorCode: job.errorCode,
    lastActivityAt: job.progressAt ?? job.startedAt ?? job.createdAt,
    unconfirmedStep: job.callInFlight,
    status,
    revision: job.billingRevision ?? 1,
    estimatedMicros: job.estimatedMicros,
    knownUsageMicros: known(job),
    recordedMicros: job.accountedMicros ?? 0,
    heldMicros: held(job),
    canResolve: terminal && !job.executionId && Boolean(job.executionEndedAt || legacyEnded),
    calls: job.calls ?? [],
    reviews: job.feeReviews ?? [],
    resolutions: job.feeResolutions ?? [],
    disclosure: job.disclosure,
  });
}
export function billingJobs(tenant: Tenant, filter: BillingFilter = {}) {
  return Object.values(tenant.jobs)
    .filter(
      (job) =>
        (!filter.month || job.month === filter.month) &&
        (!filter.day || job.createdAt.startsWith(filter.day)) &&
        (!filter.kind || (job.kind ?? 'diary') === filter.kind),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}
export function billingPage(
  tenant: Tenant,
  after?: string,
  month?: string,
  kind?: BillingFilter['kind'],
  day?: string,
) {
  const jobs = billingJobs(tenant, { month, kind, day });
  const index = after ? jobs.findIndex((job) => job.id === after) : -1;
  if (after && index < 0) throw new AiError('BILLING_CURSOR_CHANGED');
  const selected = jobs.slice(index + 1, index + 51);
  return {
    version: Object.values(tenant.jobs).reduce((sum, job) => sum + (job.billingRevision ?? 1), 0),
    items: selected.map(feeRecord),
    months: tenant.budget,
    ...(jobs.length > index + 51 && selected.at(-1) ? { nextCursor: selected.at(-1)!.id } : {}),
  };
}

export class BillingService {
  constructor(readonly repository: Repository) {}
  async requestReview(owner: string, jobId: string, raw: FeeReviewRequest): Promise<FeeRecord> {
    const request = feeReviewRequestSchema.parse(raw);
    return this.repository.mutate(owner, (tenant) => {
      const job = tenant.jobs[jobId];
      if (!job) throw new AiError('JOB_NOT_FOUND');
      const prior = job.feeReviews?.find((review) => review.id === request.id);
      if (prior) {
        if (prior.expectedRevision !== request.expectedRevision || prior.reason !== request.reason)
          throw new AiError('IDEMPOTENCY_CONFLICT');
        return feeRecord(job);
      }
      if (['queued', 'running'].includes(job.status)) throw new AiError('BILLING_BUSY');
      if ((job.billingRevision ?? 1) !== request.expectedRevision) throw new AiError('BILLING_CHANGED');
      if ((job.feeReviews?.length ?? 0) >= 100) throw new AiError('BILLING_HISTORY_LIMIT');
      job.feeReviews = [
        ...(job.feeReviews ?? []),
        { ...request, revision: touchBilling(job), createdAt: new Date().toISOString() },
      ];
      return feeRecord(job);
    });
  }
  async resolve(owner: string, jobId: string, raw: FeeResolutionRequest): Promise<FeeRecord> {
    const request = feeResolutionRequestSchema.parse(raw);
    return this.repository.mutate(owner, (tenant) => {
      const job = tenant.jobs[jobId];
      if (!job) throw new AiError('JOB_NOT_FOUND');
      const prior = job.feeResolutions?.find((item) => item.id === request.id);
      if (prior) {
        if (
          prior.expectedRevision !== request.expectedRevision ||
          prior.costMicros !== request.costMicros ||
          prior.reference !== request.reference ||
          prior.note !== request.note
        )
          throw new AiError('IDEMPOTENCY_CONFLICT');
        return feeRecord(job);
      }
      if (!feeRecord(job).canResolve) throw new AiError('BILLING_BUSY');
      if ((job.billingRevision ?? 1) !== request.expectedRevision) throw new AiError('BILLING_CHANGED');
      if ((job.feeResolutions?.length ?? 0) >= 100) throw new AiError('BILLING_HISTORY_LIMIT');
      const budget = tenant.budget[job.month];
      if (!budget) throw new AiError('INVALID_USAGE');
      const spent = budget.spent + request.costMicros - (job.accountedMicros ?? 0);
      if (!Number.isSafeInteger(spent) || spent < 0) throw new AiError('INVALID_USAGE');
      budget.spent = spent;
      budget.reserved = Math.max(0, budget.reserved - held(job));
      job.accountedMicros = request.costMicros;
      job.heldMicros = 0;
      job.reservationHeld = false;
      job.costUncertain = false;
      job.lateUsageAfterResolution = false;
      job.feeResolutions = [
        ...(job.feeResolutions ?? []),
        {
          ...request,
          revision: touchBilling(job),
          resolvedAt: new Date().toISOString(),
          actor: 'platform-operator',
        },
      ];
      return feeRecord(job);
    });
  }
}
