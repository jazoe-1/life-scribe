import { describe, expect, it, vi } from 'vitest';
import { AiError, type DraftResult, type DraftTask, type ModelConfig } from '@life/ai';
import { MemoryRepository } from './repository';
import { DraftService } from './service';
import { createApp } from './app';
import { modelDisclosure } from './disclosure';

const config: ModelConfig = {
  baseUrl: 'https://model.invalid/v1',
  apiKey: 'not-a-real-key',
  model: 'test-fixture',
  inputPriceMicros: 1,
  outputPriceMicros: 5,
};
const task: DraftTask = {
  id: 'task-1',
  authorizedDisclosure: modelDisclosure(config).revision,
  evidence: [
    {
      id: 'e1',
      type: 'text',
      text: '今天搬家，留下了薄荷。',
      occurredOn: '2026-10-25',
      capturedAt: '2026-10-25T12:00:00.000Z',
      importedAt: '2026-10-25T12:00:00.000Z',
      timezone: 'Asia/Shanghai',
      dateSource: 'user',
      revision: 1,
    },
  ],
  enrichments: [],
  assets: [],
  allowImagination: false,
  monthlyBudgetMicros: 1000000,
};
const result: DraftResult = {
  draft: {
    title: '薄荷',
    statements: [{ text: '你搬了家。', kind: 'reported', evidenceIds: ['e1'] }],
    imaginedText: '',
  },
  enrichments: [],
  model: 'test-fixture',
  inputTokens: 100,
  outputTokens: 20,
  costMicros: 200,
};

describe('durable tasks and billable calls', () => {
  it('submitting and processing the same job concurrently only calls the model once', async () => {
    const repository = new MemoryRepository();
    const execute = vi.fn(async () => result);
    const service = new DraftService(repository, config, execute);
    await Promise.all([service.create('alice', task), service.create('alice', task)]);
    await Promise.all([service.process('alice', task.id), service.process('alice', task.id)]);
    await service.create('alice', task);
    expect(execute).toHaveBeenCalledTimes(1);
    const stored = await repository.read('alice');
    expect(stored.jobs[task.id]?.status).toBe('completed');
    expect(Object.values(stored.budget)[0]).toEqual({ reserved: 0, spent: 200 });
  });
  it('serializes budget reservations before concurrent jobs start', async () => {
    const service = new DraftService(new MemoryRepository(), config);
    const lowBudget = { ...task, monthlyBudgetMicros: 20000 };
    const outcomes = await Promise.allSettled([
      service.create('alice', lowBudget),
      service.create('alice', { ...lowBudget, id: 'task-2' }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
  });
  it('deletion while a model is running removes prose but still accounts for incurred usage', async () => {
    let finish!: (value: DraftResult) => void;
    const pending = new Promise<DraftResult>((resolve) => {
      finish = resolve;
    });
    const repository = new MemoryRepository();
    const service = new DraftService(repository, config, () => pending);
    await service.create('alice', task);
    const processing = service.process('alice', task.id);
    await vi.waitFor(async () =>
      expect((await repository.read('alice')).jobs[task.id]?.status).toBe('running'),
    );
    await service.removeEvidence('alice', 'e1');
    finish(result);
    await processing;
    const stored = await repository.read('alice');
    expect(stored.jobs[task.id]?.result).toBeUndefined();
    expect(stored.jobs[task.id]?.task).toBeUndefined();
    expect(stored.jobs[task.id]?.status).toBe('cancelled');
    expect(Object.values(stored.budget)[0]?.spent).toBe(200);
  });
  it('does not automatically rebill an uncertain call on retry', async () => {
    const repository = new MemoryRepository();
    const execute = vi.fn(async () => {
      throw new AiError('MODEL_TIMEOUT_UNCERTAIN');
    });
    const service = new DraftService(repository, config, execute);
    await service.create('alice', task);
    await service.process('alice', task.id);
    await service.create('alice', task);
    await service.process('alice', task.id);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(Object.values((await repository.read('alice')).budget)[0]!.reserved).toBeGreaterThan(0);
  });
  it('only returns a task to the bearer identity that created it', async () => {
    const service = new DraftService(new MemoryRepository(), config, async () => result);
    const app = createApp(service, async () => {});
    const alice = 'a'.repeat(72);
    const bob = 'b'.repeat(72);
    const created = await app.request('/v1/jobs', {
      method: 'POST',
      headers: { Authorization: `Bearer ${alice}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(task),
    });
    expect(created.status).toBe(202);
    expect(
      (await app.request('/v1/jobs/task-1', { headers: { Authorization: `Bearer ${bob}` } })).status,
    ).toBe(404);
    expect((await app.request('/v1/jobs/task-1')).status).toBe(401);
  });
  it('rejects a reused job id with a different source payload', async () => {
    const service = new DraftService(new MemoryRepository(), config);
    await service.create('alice', task);
    await expect(service.create('alice', { ...task, allowImagination: true })).rejects.toThrow(
      'IDEMPOTENCY_CONFLICT',
    );
  });
  it('remembers copy ancestry after task payload removal and rejects resurrection before reserving fees', async () => {
    const repository = new MemoryRepository();
    const execute = vi.fn(async () => result);
    const service = new DraftService(repository, config, execute);
    const copy = {
      ...task,
      evidence: [{ ...task.evidence[0]!, copiedFromSync: { sourceId: 'root', fingerprint: 'a'.repeat(64) } }],
    };
    await service.create('alice', copy);
    await service.process('alice', task.id);
    expect((await repository.read('alice')).sourceParents?.e1).toBe('root');
    await service.removeEvidence('alice', 'root');
    const deleted = await repository.read('alice');
    expect(deleted.deleted).toEqual(expect.arrayContaining(['root', 'e1']));
    expect(deleted.jobs[task.id]?.result).toBeUndefined();
    expect(deleted.jobs[task.id]?.task).toBeUndefined();
    await expect(
      service.create('alice', {
        ...copy,
        id: 'resurrect',
        evidence: [{ ...copy.evidence[0]!, id: 'new-id' }],
      }),
    ).rejects.toThrow('DELETED_EVIDENCE');
    expect((await repository.read('alice')).budget).toEqual(deleted.budget);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
