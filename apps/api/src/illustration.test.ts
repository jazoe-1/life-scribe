import { randomBytes, createHash } from 'node:crypto';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  imageConfigured,
  taskSchema,
  toEstimateRequest,
  type IllustrationTask,
  type ModelConfig,
} from '@life/ai';
import { DataCipher, MemoryRepository } from './repository';
import { MediaService, type BlobStore } from './media';
import { DraftService, usedImages, imageWeek } from './service';
import { createApp } from './app';
import { downloadGeneratedImage, publicImageAddress } from './image-download';
import { modelDisclosure } from './disclosure';

class Blobs implements BlobStore {
  rows = new Map<string, string>();
  async get(key: string) {
    return this.rows.get(key) ?? null;
  }
  async put(key: string, value: string) {
    this.rows.set(key, value);
  }
  async remove(key: string) {
    this.rows.delete(key);
  }
}
let server: ReturnType<typeof serve>;
let config: ModelConfig;
let png: Buffer;
let unsafe = false;
let unsafePrompt = false;
let useUrl = false;
let release: (() => void) | undefined;
let hold: Promise<void> | undefined;
const requests: { path: string; body: Record<string, unknown>; auth?: string }[] = [];
let downloads: (string | undefined)[] = [];
const review = {
  safe: true,
  hasPeople: false,
  identifiablePeople: false,
  photorealistic: false,
  readableText: false,
  identifyingDetails: false,
  reason: '抽象意象',
};
const task: IllustrationTask = {
  kind: 'illustration',
  id: 'art-task',
  style: 'watercolor',
  fragment: '我在窗台旁留下一盆薄荷。联系真实姓名张三。',
  privateTerms: ['张三'],
  evidence: [
    {
      id: 'e1',
      type: 'text',
      text: '',
      occurredOn: '2026-10-25',
      capturedAt: '2026-10-25T12:00:00Z',
      importedAt: '2026-10-25T12:00:00Z',
      dateSource: 'user',
      timezone: 'UTC',
      revision: 1,
    },
  ],
  assets: [],
  enrichments: [],
  allowImagination: false,
  mediaConsent: { photos: false, audio: false },
  monthlyBudgetMicros: 10000000,
};
function setup() {
  const repo = new MemoryRepository();
  const blobs = new Blobs();
  const media = new MediaService(repo, blobs, new DataCipher(randomBytes(32)));
  return { repo, blobs, media, service: new DraftService(repo, config, undefined, media) };
}
beforeAll(async () => {
  png = await sharp({ create: { width: 128, height: 128, channels: 3, background: '#8b9c82' } })
    .withMetadata({ exif: { IFD0: { Artist: 'private-original-metadata' } } })
    .png()
    .toBuffer();
  const app = new Hono();
  app.post('/v1/chat/completions', async (c) => {
    const body = await c.req.json();
    requests.push({ path: 'chat', body, auth: c.req.header('Authorization') });
    const checking = Array.isArray(body.messages[1].content);
    if (checking) await hold;
    return c.json({
      usage: { prompt_tokens: 10, completion_tokens: 5 },
      choices: [
        {
          message: {
            content: JSON.stringify(
              checking
                ? { ...review, readableText: unsafe }
                : {
                    scene: unsafePrompt
                      ? '张三 beside a mint plant'
                      : 'A small mint plant beside an empty softly lit window',
                    alt: '窗边的一盆薄荷',
                  },
            ),
          },
        },
      ],
    });
  });
  app.post('/v1/images/generations', async (c) => {
    const body = await c.req.json();
    requests.push({ path: 'image', body, auth: c.req.header('Authorization') });
    return c.json({
      data: [useUrl ? { url: `${config.imageBaseUrl}/result.png` } : { b64_json: png.toString('base64') }],
    });
  });
  app.get('/v1/result.png', (c) => {
    downloads.push(c.req.header('Authorization'));
    return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } });
  });
  app.get('/v1/redirect.png', (c) => c.redirect('http://localhost:1/private'));
  server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('NO_PORT');
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  config = {
    baseUrl,
    apiKey: 'text-fixture-key',
    model: 'text-fixture',
    visionModel: 'vision-fixture',
    inputPriceMicros: 1,
    outputPriceMicros: 5,
    imageBaseUrl: baseUrl,
    imageApiKey: 'image-fixture-key',
    imageModel: 'image-fixture',
    imagePriceMicros: 2000,
    imageWeeklyLimit: 3,
  };
});
beforeEach(() => {
  task.authorizedDisclosure = modelDisclosure(config).revision;
  unsafe = false;
  unsafePrompt = false;
  useUrl = false;
  release = undefined;
  hold = undefined;
  requests.length = 0;
  downloads = [];
});
afterAll(async () => {
  if ('closeAllConnections' in server) server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

it('generates, checks and privately stores a labeled illustration using three actual HTTP calls', async () => {
  const { service, repo, media, blobs } = setup();
  expect(imageConfigured(config)).toBe(true);
  expect(toEstimateRequest(task)).not.toHaveProperty('fragment');
  expect(
    taskSchema.safeParse({ ...task, evidence: [{ ...task.evidence[0], assetId: 'raw-photo' }] }).success,
  ).toBe(false);
  await service.create('alice', task);
  await service.process('alice', task.id);
  const tenant = await repo.read('alice');
  const job = tenant.jobs[task.id]!;
  expect(job.status).toBe('completed');
  if (job.result?.kind !== 'illustration') throw new Error(job.errorCode ?? 'NO_RESULT');
  const image = await media.readGenerated('alice', job.result.image.assetId);
  const bytes = Buffer.from(image.base64, 'base64');
  expect(bytes.includes(Buffer.from('private-original-metadata'))).toBe(false);
  expect(bytes.includes(Buffer.from('AI-Illustration\0true'))).toBe(true);
  expect(blobs.rows.size).toBe(1);
  expect([...blobs.rows.values()].join('')).not.toContain(image.base64);
  expect(JSON.stringify(job)).not.toContain(image.base64);
  expect(job.task).toBeUndefined();
  expect(job.calls?.map((call) => call.taskType)).toEqual(['image-prompt', 'image', 'image-check']);
  expect(job.result.costMicros).toBe(2070);
  expect(usedImages(tenant)).toBe(1);
  const imageRequest = requests.find((item) => item.path === 'image')!;
  expect(imageRequest.auth).toBe('Bearer image-fixture-key');
  expect(imageRequest.body).not.toHaveProperty('response_format');
  expect(JSON.stringify(imageRequest.body)).not.toContain('张三');
  expect(
    requests.filter((item) => item.path === 'chat').every((item) => item.auth === 'Bearer text-fixture-key'),
  ).toBe(true);
  await expect(media.readGenerated('bob', image.id)).rejects.toThrow('IMAGE_UNAVAILABLE');
  await service.removeEvidence('alice', 'e1');
  expect(blobs.rows.size).toBe(0);
  await expect(media.readGenerated('alice', image.id)).rejects.toThrow('IMAGE_UNAVAILABLE');
  expect(usedImages(await repo.read('alice'))).toBe(1);
});

it('records prompt cost but never calls the image model if private terms remain', async () => {
  unsafePrompt = true;
  const { service, repo } = setup();
  await service.create('alice', task);
  await service.process('alice', task.id);
  const tenant = await repo.read('alice');
  expect(tenant.jobs[task.id]?.errorCode).toBe('IMAGE_PROMPT_UNSAFE');
  expect(requests.map((item) => item.path)).toEqual(['chat']);
  expect(Object.values(tenant.budget)[0]).toEqual({ reserved: 0, spent: 35 });
  expect(usedImages(tenant)).toBe(0);
});

it('removes an unsafe generated image without losing the three incurred usage entries', async () => {
  unsafe = true;
  const { service, repo, blobs } = setup();
  await service.create('alice', task);
  await service.process('alice', task.id);
  const tenant = await repo.read('alice');
  expect(tenant.jobs[task.id]?.errorCode).toBe('IMAGE_REVIEW_FAILED');
  expect(tenant.jobs[task.id]?.result).toBeUndefined();
  expect(tenant.jobs[task.id]?.calls).toHaveLength(3);
  expect(Object.values(tenant.budget)[0]).toEqual({ reserved: 0, spent: 2070 });
  expect(blobs.rows.size).toBe(0);
});

it('quarantines until check completion and cannot resurrect an image after cancellation', async () => {
  hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { service, repo, media, blobs } = setup();
  await service.create('alice', task);
  const running = service.process('alice', task.id);
  await vi.waitFor(async () =>
    expect(Object.keys((await repo.read('alice')).generatedImages ?? {})).toHaveLength(1),
  );
  const id = Object.keys((await repo.read('alice')).generatedImages!)[0]!;
  await expect(media.readGenerated('alice', id)).rejects.toThrow('IMAGE_UNAVAILABLE');
  await expect(
    media.prepareGenerated('alice', task.id, { base64: png.toString('base64') }, config),
  ).rejects.toThrow('IDEMPOTENCY_CONFLICT');
  expect(blobs.rows.size).toBe(1);
  await service.cancel('alice', task.id);
  expect(blobs.rows.size).toBe(0);
  release!();
  await running;
  const tenant = await repo.read('alice');
  expect(tenant.jobs[task.id]?.status).toBe('cancelled');
  expect(tenant.jobs[task.id]?.result).toBeUndefined();
  expect(Object.values(tenant.budget)[0]?.spent).toBe(2070);
  expect(blobs.rows.size).toBe(0);
});

it('reserves the weekly allowance transactionally and keeps uncertain image calls counted', async () => {
  const { service, repo } = setup();
  const outcomes = await Promise.allSettled(
    Array.from({ length: 4 }, (_, index) => service.create('alice', { ...task, id: `q${index}` })),
  );
  expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(3);
  expect(outcomes.find((item) => item.status === 'rejected')).toMatchObject({
    reason: { code: 'IMAGE_LIMIT_REACHED' },
  });
  await service.cancel('alice', 'q0');
  await service.create('alice', { ...task, id: 'q4' });
  await repo.mutate('alice', (tenant) => {
    tenant.jobs.q1!.status = 'failed';
    tenant.jobs.q1!.callInFlight = 'image';
  });
  expect(usedImages(await repo.read('alice'))).toBe(3);
  expect(imageWeek(new Date('2026-10-25T23:59:00Z'))).toBe('2026-10-19');
  expect(imageWeek(new Date('2026-10-26T00:00:00Z'))).toBe('2026-10-26');
});

it('supports URL output only with an allowed pinned destination, without forwarding credentials', async () => {
  useUrl = true;
  const { service, repo } = setup();
  service.config.imageAllowLocalDownloads = true;
  try {
    await service.create('alice', task);
    await service.process('alice', task.id);
    expect((await repo.read('alice')).jobs[task.id]?.status).toBe('completed');
    expect(downloads).toEqual([undefined]);
    await expect(downloadGeneratedImage(`${config.baseUrl}/redirect.png`, config)).rejects.toThrow(
      'IMAGE_DOWNLOAD_REJECTED',
    );
  } finally {
    config.imageAllowLocalDownloads = false;
  }
  for (const url of [
    'http://127.0.0.1/private',
    'https://127.0.0.1/private',
    'https://169.254.169.254/latest',
    'https://example.com/private',
  ])
    await expect(downloadGeneratedImage(url, config)).rejects.toThrow('IMAGE_DOWNLOAD_REJECTED');
  for (const address of [
    '127.0.0.1',
    '10.0.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '169.254.169.254',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    '2002:7f00:1::',
  ])
    expect(publicImageAddress(address)).toBe(false);
  expect(publicImageAddress('8.8.8.8')).toBe(true);
  expect(publicImageAddress('2606:4700:4700::1111')).toBe(true);
});

it('keeps the generated image endpoint authenticated and non-cacheable', async () => {
  const { service, repo } = setup();
  const app = createApp(service, async () => {});
  expect((await app.request(`/v1/images/art-${'a'.repeat(32)}`)).status).toBe(401);
  const response = await app.request('/v1/estimate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${'a'.repeat(72)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(toEstimateRequest(task)),
  });
  const estimate = await response.json();
  expect(estimate.capabilities.image).toBe(true);
  expect(estimate.breakdown.imageMicros).toBe(2000);
  expect(estimate.capabilities.imageQuota.limit).toBe(3);
  const token = 'a'.repeat(72);
  const owner = createHash('sha256').update(token).digest('hex');
  await service.create(owner, task);
  await service.process(owner, task.id);
  const result = (await repo.read(owner)).jobs[task.id]!.result;
  if (result?.kind !== 'illustration') throw new Error('NO_IMAGE');
  const imageResponse = await app.request(`/v1/images/${result.image.assetId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(imageResponse.status).toBe(200);
  expect(imageResponse.headers.get('Cache-Control')).toBe('private, no-store');
  const wrongOwner = await app.request(`/v1/images/${result.image.assetId}`, {
    headers: { Authorization: `Bearer ${'b'.repeat(72)}` },
  });
  expect(wrongOwner.status).toBe(409);
});

it('cleans orphan encrypted image bytes after a crash between object write and manifest commit', async () => {
  const { service, repo, blobs } = setup();
  await service.create('alice', task);
  await service.process('alice', task.id);
  expect(blobs.rows.size).toBe(1);
  await repo.mutate('alice', (tenant) => {
    tenant.generatedImages = {};
    const job = tenant.jobs[task.id]!;
    job.status = 'running';
    job.startedAt = '2026-01-01T00:00:00Z';
    delete job.progressAt;
    delete job.result;
  });
  await service.sweep(async () => {});
  expect((await repo.read('alice')).jobs[task.id]?.status).toBe('failed');
  expect(blobs.rows.size).toBe(0);
});
