import type { Task } from '@life/ai';

export const WORKER_QUEUE_NAMES = [
  'chapter',
  'portrait',
  'echo',
  'deidentify',
  'moderation',
  'deliver',
] as const;
export type WorkerQueueName = (typeof WORKER_QUEUE_NAMES)[number];

/**
 * Queue ownership is explicit even for product loops that do not create a
 * DraftTask yet. Echo and delivery are reserved for local scheduling and
 * notification work; they must not be mistaken for model-backed draft jobs.
 */
export const WORKER_QUEUE_PURPOSE: Record<WorkerQueueName, string> = {
  chapter: 'diary draft and generic AI chapter work',
  portrait: 'monthly portrait batches',
  echo: 'scheduled echo/revisit work (reserved until it has its own durable task)',
  deidentify: 'share redaction and privacy checks',
  moderation: 'illustration safety and moderation checks',
  deliver: 'notification and delivery work (reserved until it has its own durable task)',
};

export const TASK_QUEUE_MAP: Partial<Record<NonNullable<Task['kind']> | 'diary', WorkerQueueName>> = {
  diary: 'chapter',
  portrait: 'portrait',
  share: 'deidentify',
  illustration: 'moderation',
};

/**
 * Queue-level recovery is for process/Redis failures. Model failures are
 * recorded on the durable job itself by DraftService and are not silently
 * retried, because a provider may have charged an uncertain request.
 * Failed BullMQ entries remain as a bounded dead-letter history for sweep and
 * operator inspection.
 */
export const WORKER_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 1000 },
  removeOnComplete: true,
  removeOnFail: { count: 1000 },
} as const;

export function queueForTaskKind(kind: Task['kind'] | undefined): WorkerQueueName {
  return TASK_QUEUE_MAP[kind ?? 'diary'] ?? 'chapter';
}
