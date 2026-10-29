import { describe, expect, it } from 'vitest';
import {
  TASK_QUEUE_MAP,
  WORKER_JOB_OPTIONS,
  WORKER_QUEUE_NAMES,
  WORKER_QUEUE_PURPOSE,
  queueForTaskKind,
} from './queues';

describe('worker queue topology', () => {
  it('declares durable queues for every product execution class', () => {
    expect(WORKER_QUEUE_NAMES).toEqual([
      'chapter',
      'portrait',
      'echo',
      'deidentify',
      'moderation',
      'deliver',
    ]);
  });

  it('routes task kinds to isolated queues', () => {
    expect(queueForTaskKind(undefined)).toBe('chapter');
    expect(queueForTaskKind('diary')).toBe('chapter');
    expect(queueForTaskKind('portrait')).toBe('portrait');
    expect(queueForTaskKind('share')).toBe('deidentify');
    expect(queueForTaskKind('illustration')).toBe('moderation');
  });

  it('documents reserved queues instead of silently routing them as draft work', () => {
    expect(Object.keys(WORKER_QUEUE_PURPOSE)).toEqual([...WORKER_QUEUE_NAMES]);
    expect(TASK_QUEUE_MAP).toEqual({
      diary: 'chapter',
      portrait: 'portrait',
      share: 'deidentify',
      illustration: 'moderation',
    });
    expect(WORKER_QUEUE_PURPOSE.echo).toMatch(/reserved/);
    expect(WORKER_QUEUE_PURPOSE.deliver).toMatch(/reserved/);
  });

  it('keeps infrastructure failures retryable and failed jobs inspectable', () => {
    expect(WORKER_JOB_OPTIONS.attempts).toBe(3);
    expect(WORKER_JOB_OPTIONS.backoff).toEqual({ type: 'exponential', delay: 1000 });
    expect(WORKER_JOB_OPTIONS.removeOnComplete).toBe(true);
    expect(WORKER_JOB_OPTIONS.removeOnFail).toEqual({ count: 1000 });
  });
});
