import { createHash, randomUUID } from 'node:crypto';
import {
  AiError,
  estimateTask,
  generateTask,
  imageConfigured,
  toEstimateRequest,
  type Task,
  type TaskResult,
  type ExecutionHooks,
  type ModelConfig,
} from '@life/ai';
import type { Repository, StoredJob, Tenant } from './repository';
import type { MediaService } from './media';
import { assertModelDisclosure, modelDisclosure } from './disclosure';
import { deleteSyncedSource, registerSourceParents, sourceDeletionIds } from './source-state';
import {
  BillingService,
  EXECUTION_STALE_MS,
  feeRecord,
  recordModelUsage,
  settleUsage as settle,
  touchBilling,
} from './billing';

export type Executor = (task: Task, config: ModelConfig, hooks?: ExecutionHooks) => Promise<TaskResult>;
export function publicJob(job: StoredJob) {
  return {
    id: job.id,
    status: job.status,
    phase: job.phase,
    errorCode: job.errorCode,
    result: job.result,
    enrichments: job.partialEnrichments ?? [],
    calls: job.calls ?? [],
    batch: job.batch,
    disclosure: job.disclosure,
    billing: feeRecord(job),
  };
}

export function imageWeek(now = new Date()): string {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  return start.toISOString().slice(0, 10);
}
export function usedImages(tenant: Tenant, week = imageWeek()): number {
  return Object.values(tenant.jobs).filter(
    (job) =>
      job.imageWeek === week &&
      (['queued', 'running'].includes(job.status) ||
        job.callInFlight === 'image' ||
        job.calls?.some((call) => call.taskType === 'image')),
  ).length;
}

export class DraftService {
  private active = new Set<string>();
  readonly billing: BillingService;
  constructor(
    readonly repository: Repository,
    readonly config: ModelConfig,
    private readonly execute: Executor = generateTask,
    readonly media?: MediaService,
  ) {
    this.billing = new BillingService(repository);
  }

  async create(owner: string, task: Task): Promise<StoredJob> {
    const inputHash = createHash('sha256').update(JSON.stringify(task)).digest('hex');
    const prior = (await this.repository.read(owner)).jobs[task.id];
    if (prior) {
      if (prior.inputHash !== inputHash) throw new AiError('IDEMPOTENCY_CONFLICT');
      return prior;
    }
    assertModelDisclosure(task, this.config);
    const trusted =
      this.media && (!task.kind || task.kind === 'diary')
        ? await this.media.trustedDurations(owner, task)
        : task;
    return this.repository.mutate(owner, (tenant) => {
      if (tenant.cancelledJobs?.includes(task.id)) throw new AiError('TASK_CANCELLED');
      const existing = tenant.jobs[task.id];
      if (existing) {
        if (existing.inputHash !== inputHash) throw new AiError('IDEMPOTENCY_CONFLICT');
        return existing;
      }
      if (tenant.paused) throw new AiError('AI_PAUSED');
      registerSourceParents(tenant, task.evidence);
      assertModelDisclosure(task, this.config);
      if (task.evidence.some((item) => tenant.deleted.includes(item.id)))
        throw new AiError('DELETED_EVIDENCE');
      if (!this.config.baseUrl || !this.config.model) throw new AiError('MODEL_NOT_CONFIGURED');
      if (task.kind === 'illustration' && (!imageConfigured(this.config) || !this.media))
        throw new AiError('IMAGE_NOT_CONFIGURED');
      if (task.kind === 'illustration' && usedImages(tenant) >= (this.config.imageWeeklyLimit ?? 3))
        throw new AiError('IMAGE_LIMIT_REACHED');
      const photos = task.evidence.some(
        (source) =>
          source.type === 'photo' &&
          task.mediaConsent?.photos &&
          !task.enrichments.some((item) => item.evidenceId === source.id && item.observation),
      );
      const audio = task.evidence.some(
        (source) =>
          source.type === 'voice' &&
          task.mediaConsent?.audio &&
          !task.enrichments.some((item) => item.evidenceId === source.id && item.transcript),
      );
      if (photos && !this.config.visionModel) throw new AiError('VISION_NOT_CONFIGURED');
      if (audio && (!this.config.asrModel || this.config.asrPriceMicrosPerMinute === undefined))
        throw new AiError('ASR_NOT_CONFIGURED');
      if ((photos || audio) && !this.media) throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
      if (
        !photos &&
        !audio &&
        task.kind !== 'share' &&
        task.kind !== 'illustration' &&
        !task.evidence.some((item) => item.text) &&
        !task.enrichments.some((item) => item.transcript || item.observation)
      )
        throw new AiError('NEEDS_WORDS_OR_ENRICHMENT');
      const month = new Date().toISOString().slice(0, 7);
      const estimatedMicros = estimateTask(trusted, this.config);
      if (task.authorizedMaxMicros !== undefined && estimatedMicros > task.authorizedMaxMicros)
        throw new AiError('ESTIMATE_CHANGED');
      const budget = tenant.budget[month] ?? { reserved: 0, spent: 0 };
      if (budget.reserved + budget.spent + estimatedMicros > task.monthlyBudgetMicros)
        throw new AiError('BUDGET_EXCEEDED');
      tenant.budget[month] = { ...budget, reserved: budget.reserved + estimatedMicros };
      const job: StoredJob = {
        id: task.id,
        kind: task.kind,
        ...(task.kind === 'portrait' && task.batch ? { batch: task.batch } : {}),
        ...(task.kind === 'illustration' ? { imageWeek: imageWeek() } : {}),
        status: 'queued',
        task: trusted,
        evidenceIds: task.evidence.map((item) => item.id),
        inputHash,
        estimatedMicros,
        month,
        createdAt: new Date().toISOString(),
        reservationHeld: true,
        billingRevision: 1,
        costUncertain: false,
        heldMicros: estimatedMicros,
        calls: [],
        disclosure: modelDisclosure(this.config, toEstimateRequest(trusted)),
        partialEnrichments: [],
      };
      tenant.jobs[task.id] = job;
      return job;
    });
  }

  async process(owner: string, id: string): Promise<void> {
    const activeKey = `${owner}/${id}`;
    if (this.active.has(activeKey)) return;
    this.active.add(activeKey);
    const executionId = randomUUID();
    let claimed = false;
    try {
      const task = await this.repository.mutate(owner, (tenant) => {
        const job = tenant.jobs[id];
        if (!job || job.status !== 'queued' || !job.task || tenant.paused) return undefined;
        job.status = 'running';
        claimed = true;
        job.executionId = executionId;
        delete job.executionEndedAt;
        touchBilling(job);
        job.startedAt = new Date().toISOString();
        return job.task;
      });
      if (!task) return;
      try {
        const executionConfig = structuredClone(this.config);
        assertModelDisclosure(task, executionConfig);
        const hooks: ExecutionHooks = {
          prepareGeneratedImage: async (input) => {
            if (!this.media || task.kind !== 'illustration') throw new AiError('IMAGE_NOT_CONFIGURED');
            return this.media.prepareGenerated(owner, id, input, executionConfig);
          },
          assetFor: async (source) => {
            if (!this.media || (task.kind && task.kind !== 'diary'))
              throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
            const prepared = await this.media.prepare(owner, {
              ...task,
              evidence: [source],
              enrichments: [],
              assets: [],
            });
            if (!prepared.assets[0]) throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
            return prepared.assets[0];
          },
          beforeCall: async (stepId, phase) => {
            await this.repository.mutate(owner, (tenant) => {
              const job = tenant.jobs[id];
              if (
                !job ||
                job.executionId !== executionId ||
                job.status !== 'running' ||
                task.evidence.some((item) => tenant.deleted.includes(item.id))
              )
                throw new AiError('TASK_CANCELLED');
              if (tenant.paused) throw new AiError('AI_PAUSED');
              assertModelDisclosure(task, this.config);
              job.callInFlight = stepId;
              job.phase = phase;
              job.progressAt = new Date().toISOString();
            });
          },
          onUsage: async (usage) => {
            await this.repository.mutate(owner, (tenant) => {
              const job = tenant.jobs[id];
              if (!job) return;
              recordModelUsage(tenant, job, usage);
              delete job.callInFlight;
              job.progressAt = new Date().toISOString();
            });
          },
          onEnrichment: async (enrichment) => {
            await this.repository.mutate(owner, (tenant) => {
              const job = tenant.jobs[id];
              if (
                !job ||
                job.executionId !== executionId ||
                job.status !== 'running' ||
                tenant.deleted.includes(enrichment.evidenceId)
              )
                return;
              job.partialEnrichments = [
                ...(job.partialEnrichments ?? []).filter((item) => item.evidenceId !== enrichment.evidenceId),
                enrichment,
              ];
              job.progressAt = new Date().toISOString();
            });
          },
        };
        const result = await this.execute(task, executionConfig, hooks);
        await this.repository.mutate(owner, (tenant) => {
          const job = tenant.jobs[id];
          if (!job) return;
          settle(tenant, job, result.costMicros, false);
          if (job.executionId !== executionId) return;
          if (job.status === 'cancelled' || task.evidence.some((item) => tenant.deleted.includes(item.id))) {
            job.status = 'cancelled';
            delete job.task;
            delete job.result;
            delete job.partialEnrichments;
            return;
          }
          job.status = 'completed';
          if (result.kind === 'illustration') {
            const image = tenant.generatedImages?.[result.image.assetId];
            if (!image || image.jobId !== id || image.checksum !== result.image.checksum)
              throw new AiError('IMAGE_UNAVAILABLE');
            image.approved = true;
          }
          job.result = result;
          // Keep source material only for an active job; returned prose carries explicit citations.
          delete job.task;
        });
      } catch (error) {
        const code = error instanceof AiError ? error.code : 'MODEL_REQUEST_FAILED';
        await this.repository.mutate(owner, (tenant) => {
          const job = tenant.jobs[id];
          if (!job) return;
          const knownCost = (job.calls ?? []).reduce((total, call) => total + call.costMicros, 0);
          const uncertain =
            Boolean(job.callInFlight) ||
            [
              'MODEL_TIMEOUT_UNCERTAIN',
              'MODEL_USAGE_UNKNOWN',
              'MODEL_NETWORK_ERROR',
              'MODEL_REQUEST_FAILED',
            ].includes(code);
          settle(tenant, job, knownCost, uncertain);
          if (job.executionId === executionId && job.status !== 'cancelled') {
            job.status = 'failed';
            job.errorCode = code;
          }
          delete job.task;
        });
      }
    } finally {
      try {
        if (claimed)
          await this.repository.mutate(owner, (tenant) => {
            const job = tenant.jobs[id];
            if (job?.executionId === executionId) {
              delete job.executionId;
              job.executionEndedAt = new Date().toISOString();
              touchBilling(job);
            }
          });
      } finally {
        this.active.delete(activeKey);
        await this.media?.cleanGenerated(owner);
      }
    }
  }

  async cancel(owner: string, id: string): Promise<void> {
    await this.repository.mutate(owner, (tenant) => {
      tenant.cancelledJobs ??= [];
      if (!tenant.cancelledJobs.includes(id)) tenant.cancelledJobs.push(id);
      const job = tenant.jobs[id];
      if (!job) return;
      if (job.status === 'queued' && job.reservationHeld) settle(tenant, job, 0, false);
      if (job.status !== 'cancelled') {
        job.status = 'cancelled';
        touchBilling(job);
      }
      delete job.task;
      delete job.result;
      delete job.partialEnrichments;
    });
    await this.media?.cleanGenerated(owner);
  }

  async removeEvidence(owner: string, evidenceId: string): Promise<void> {
    await this.repository.mutate(owner, (tenant) => {
      const ids = new Set(sourceDeletionIds(tenant, evidenceId));
      for (const id of ids) deleteSyncedSource(tenant, id);
      for (const job of Object.values(tenant.jobs)) {
        const affected = job.evidenceIds.some((id) => ids.has(id));
        if (!affected) continue;
        if (job.status === 'queued' && job.reservationHeld) {
          settle(tenant, job, 0, false);
        }
        if (job.status !== 'cancelled') {
          job.status = 'cancelled';
          touchBilling(job);
        }
        delete job.task;
        delete job.result;
        delete job.partialEnrichments;
      }
    });
    await this.media?.removeEvidence(owner, evidenceId);
    await this.media?.cleanGenerated(owner);
  }

  async sweep(schedule: (owner: string, id: string) => Promise<void>): Promise<void> {
    for (const owner of await this.repository.owners()) {
      const tenant = await this.repository.read(owner);
      await this.media?.cleanDeleted(owner);
      for (const job of Object.values(tenant.jobs)) {
        if (job.status === 'queued' && !tenant.paused) await schedule(owner, job.id);
        else if (
          (job.status === 'running' || Boolean(job.executionId)) &&
          Date.now() - new Date(job.progressAt ?? job.startedAt ?? job.createdAt).getTime() >
            EXECUTION_STALE_MS
        ) {
          await this.repository.mutate(owner, (current) => {
            const live = current.jobs[job.id];
            if (
              live &&
              (live.status === 'running' || live.executionId) &&
              Date.now() - new Date(live.progressAt ?? live.startedAt ?? live.createdAt).getTime() >
                EXECUTION_STALE_MS
            ) {
              settle(
                current,
                live,
                (live.calls ?? []).reduce((total, call) => total + call.costMicros, 0),
                true,
              );
              if (live.status !== 'cancelled') {
                live.status = 'failed';
                live.errorCode = 'MODEL_TIMEOUT_UNCERTAIN';
              }
              delete live.executionId;
              live.executionEndedAt = new Date().toISOString();
              delete live.task;
            }
          });
        }
      }
      await this.media?.cleanGenerated(owner);
    }
  }
}
