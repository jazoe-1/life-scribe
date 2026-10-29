import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { estimateTask, type ModelConfig, type PortraitTask } from '@life/ai';
import type { PortraitDraft } from '@life/core';
import { DraftService, publicJob } from './service';
import { MemoryRepository } from './repository';
import { modelDisclosure } from './disclosure';

const task: PortraitTask = {
  kind: 'portrait',
  id: 'portrait-http-test',
  month: '2026-10',
  evidence: [
    {
      id: 'e1',
      type: 'text',
      text: '今天去了图书馆。我想有一天住在海边。',
      occurredOn: '2026-10-25',
      capturedAt: '2026-10-25T12:00:00.000Z',
      importedAt: '2026-10-25T12:00:00.000Z',
      timezone: 'UTC',
      dateSource: 'user',
      revision: 1,
    },
  ],
  enrichments: [],
  assets: [],
  feedback: [],
  mediaConsent: { photos: false, audio: false },
  allowImagination: false,
  monthlyBudgetMicros: 1000000,
};
const draft: PortraitDraft = {
  title: '图书馆与海边',
  real: [
    {
      text: '你提到去图书馆。',
      kind: 'theme',
      citations: [{ evidenceId: 'e1', field: 'text', quote: '今天去了图书馆。' }],
    },
  ],
  imagined: [
    {
      text: '你说过想有一天住在海边。',
      kind: 'wish',
      citations: [{ evidenceId: 'e1', field: 'text', quote: '我想有一天住在海边。' }],
    },
  ],
};
let config: ModelConfig;
let server: ReturnType<typeof serve>;
let reply: PortraitDraft;
let supported = true;
const requests: { messages: { content: string }[] }[] = [];
beforeAll(async () => {
  const model = new Hono();
  model.post('/v1/chat/completions', async (c) => {
    const payload = await c.req.json();
    requests.push(payload);
    const checking = payload.messages[0].content.includes('核对双面小传');
    return c.json({
      choices: [{ message: { content: JSON.stringify(checking ? { supported } : reply) } }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    });
  });
  server = serve({ fetch: model.fetch, hostname: '127.0.0.1', port: 0 });
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture failed to listen');
  config = {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKey: 'synthetic-only',
    model: 'portrait-protocol-fixture',
    inputPriceMicros: 1,
    outputPriceMicros: 5,
  };
  task.authorizedDisclosure = modelDisclosure(config).revision;
});
afterAll(async () => {
  if ('closeAllConnections' in server) server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

it('runs text-only portrait and independent verification through HTTP, preserving citations and separate ledger steps', async () => {
  requests.length = 0;
  reply = structuredClone(draft);
  supported = true;
  const repository = new MemoryRepository();
  const service = new DraftService(repository, config);
  const authorized = {
    ...task,
    authorizedMaxMicros: estimateTask(task, config),
    feedback: [
      {
        id: 'correction',
        text: '你总爱一个人待着。',
        reason: '不要概括我的性格。',
        sourceIds: ['e1'],
        createdAt: '2026-10-25T12:00:00.000Z',
      },
    ],
  };
  authorized.authorizedMaxMicros = estimateTask(authorized, config);
  await service.create('alice', authorized);
  await service.process('alice', task.id);
  const stored = (await repository.read('alice')).jobs[task.id]!;
  expect(stored.status).toBe('completed');
  expect(stored.result?.kind).toBe('portrait');
  expect(stored.calls?.map((call) => call.taskType)).toEqual(['portrait', 'verify']);
  expect(requests).toHaveLength(2);
  const sent = JSON.parse(requests[0]!.messages[1]!.content);
  expect(sent.corrections[0].userCorrection).toBe('不要概括我的性格。');
  expect(sent.sources[0].text).toBe(task.evidence[0]!.text);
  expect(JSON.stringify(sent)).not.toMatch(/data:image|base64|apiKey/);
  expect(Object.values((await repository.read('alice')).budget)[0]).toEqual({ spent: 400, reserved: 0 });
  await service.cancel('alice', task.id);
  expect((await repository.read('alice')).jobs[task.id]!.result).toBeUndefined();
  expect((await repository.read('alice')).jobs[task.id]!.status).toBe('cancelled');
  expect(Object.values((await repository.read('alice')).budget)[0]!.spent).toBe(400);
});

it('persists portrait batch metadata and exposes it in the public queued job', async () => {
  const repository = new MemoryRepository();
  const service = new DraftService(repository, config);
  const batched = {
    ...task,
    id: 'portrait-batch-http-test',
    batch: { planId: 'portrait-plan-1', index: 1, total: 3 },
    authorizedMaxMicros: estimateTask(task, config),
  } satisfies PortraitTask;
  const stored = await service.create('alice', batched);
  expect(stored.batch).toEqual({ planId: 'portrait-plan-1', index: 1, total: 3 });
  expect(publicJob(stored).batch).toEqual(stored.batch);
});

it('rejects invented quotes before verification while settling the call that already happened', async () => {
  requests.length = 0;
  reply = structuredClone(draft);
  reply.real[0]!.citations[0]!.quote = '你没有说过的内容';
  const repository = new MemoryRepository();
  const service = new DraftService(repository, config);
  await service.create('alice', task);
  await service.process('alice', task.id);
  const stored = (await repository.read('alice')).jobs[task.id]!;
  expect(stored.errorCode).toBe('PORTRAIT_UNSUPPORTED');
  expect(stored.result).toBeUndefined();
  expect(requests).toHaveLength(1);
  expect(Object.values((await repository.read('alice')).budget)[0]).toEqual({ spent: 200, reserved: 0 });
});

it('withholds a grammatically valid portrait when the separate verifier rejects its inferences', async () => {
  requests.length = 0;
  reply = structuredClone(draft);
  supported = false;
  const repository = new MemoryRepository();
  const service = new DraftService(repository, config);
  await service.create('alice', task);
  await service.process('alice', task.id);
  expect((await repository.read('alice')).jobs[task.id]!.errorCode).toBe('PORTRAIT_UNSUPPORTED');
  expect(requests).toHaveLength(2);
});

it('persists cancellation even when deletion arrives before a delayed task submission', async () => {
  const repository = new MemoryRepository();
  const service = new DraftService(repository, config);
  await service.cancel('alice', task.id);
  await expect(service.create('alice', task)).rejects.toThrow('TASK_CANCELLED');
  expect((await repository.read('alice')).budget).toEqual({});
});
