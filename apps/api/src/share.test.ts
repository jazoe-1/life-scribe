import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type ModelConfig, type ShareTask } from '@life/ai';
import { annotateSharePng } from '@life/media';
import { DraftService } from './service';
import { MemoryRepository } from './repository';
import { modelDisclosure } from './disclosure';

const task: ShareTask = {
  kind: 'share',
  id: 'share-http',
  operation: 'redact',
  level: 2,
  sourceDocument: { title: '与张小明', text: '与张小明在星河科技见面，电话13800138000。', fiction: false },
  candidate: { title: '', text: '' },
  privateTerms: ['张小明', '星河科技'],
  evidence: [
    {
      id: 'e1',
      type: 'photo',
      text: '',
      occurredOn: '2026-10-25',
      capturedAt: '2026-10-25T12:00:00.000Z',
      importedAt: '2026-10-25T12:00:00.000Z',
      dateSource: 'user',
      timezone: 'UTC',
      revision: 1,
    },
  ],
  assets: [],
  enrichments: [],
  mediaConsent: { photos: false, audio: false },
  allowImagination: false,
  monthlyBudgetMicros: 1000000,
};
let server: ReturnType<typeof serve>;
let config: ModelConfig;
let output = { title: '沿途', text: '一个温暖的季节，一位旅人想起一段时光。' };
const requests: { messages: { content: string }[] }[] = [];
beforeAll(async () => {
  const provider = new Hono();
  provider.post('/v1/chat/completions', async (c) => {
    const payload = await c.req.json();
    requests.push(payload);
    return c.json({
      choices: [
        {
          message: {
            content: JSON.stringify(
              payload.messages[0].content.startsWith('对最终待分享')
                ? { score: 0, risks: [], hasOtherPeople: true }
                : output,
            ),
          },
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    });
  });
  server = serve({ fetch: provider.fetch, hostname: '127.0.0.1', port: 0 });
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture failed to listen');
  config = {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKey: 'fixture-only',
    model: 'share-protocol-fixture',
    inputPriceMicros: 1,
    outputPriceMicros: 5,
  };
  task.authorizedDisclosure = modelDisclosure(config).revision;
});
afterAll(async () => {
  if ('closeAllConnections' in server) server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

it('redacts selected text and checks the final candidate over HTTP without sending image inputs', async () => {
  requests.length = 0;
  output = { title: '沿途', text: '一个温暖的季节，一位旅人想起一段时光。' };
  const repository = new MemoryRepository();
  const service = new DraftService(repository, config);
  await service.create('alice', task);
  await service.process('alice', task.id);
  const job = (await repository.read('alice')).jobs[task.id]!;
  expect(job.status).toBe('completed');
  expect(job.result?.kind).toBe('share');
  expect(job.calls?.map((call) => call.taskType)).toEqual(['redact', 'privacy']);
  expect(requests).toHaveLength(2);
  expect(JSON.parse(requests[0]!.messages[1]!.content).source.text).toBe(task.sourceDocument.text);
  expect(JSON.stringify(requests)).not.toMatch(/image_url|assetId|capturedAt|base64/);
  expect(Object.values((await repository.read('alice')).budget)[0]).toEqual({ spent: 400, reserved: 0 });
});

it('checks manual edits without rewriting them and overrides a model pass when local contact checks fail', async () => {
  requests.length = 0;
  const manual: ShareTask = {
    ...task,
    operation: 'check',
    candidate: { title: '普通的一页', text: '请联系13800138000。' },
  };
  const repository = new MemoryRepository();
  const service = new DraftService(repository, config);
  await service.create('alice', manual);
  await service.process('alice', task.id);
  const result = (await repository.read('alice')).jobs[task.id]!.result;
  if (result?.kind !== 'share') throw new Error('Expected share result');
  expect(result.candidate).toEqual(manual.candidate);
  expect(result.report.score).toBeGreaterThan(0);
  expect(requests).toHaveLength(1);
  expect(Object.values((await repository.read('alice')).budget)[0]).toEqual({ spent: 200, reserved: 0 });
});

it('produces a valid PNG with public AI/fiction metadata and strips unrelated metadata', async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#436449' } })
    .withMetadata({ exif: { IFD0: { Artist: 'synthetic-private-name' } } })
    .png()
    .toBuffer();
  const contents = Buffer.from(annotateSharePng(new Uint8Array(png), true));
  expect(contents.includes(Buffer.from('synthetic-private-name'))).toBe(false);
  expect(contents.includes(Buffer.from('AI-Assistance\0privacy-redaction-or-review'))).toBe(true);
  expect(contents.includes(Buffer.from('Fiction\0true'))).toBe(true);
  expect((await sharp(contents).metadata()).width).toBe(8);
});
