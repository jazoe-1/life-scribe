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
  switch (kind) {
    case 'portrait':
      return 'portrait';
    case 'share':
      return 'deidentify';
    case 'illustration':
      return 'moderation';
    default:
      return 'chapter';
  }
}
