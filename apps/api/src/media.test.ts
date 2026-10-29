import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import sharp from 'sharp';
import { S3Client } from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { estimateTask, MEDIA_PART_SIZE, type DraftTask, type ModelConfig, type UploadSpec } from '@life/ai';
import type { Evidence } from '@life/core';
import { DataCipher, FileRepository, MemoryRepository } from './repository';
import { FileBlobStore, MediaService, S3BlobStore, type BlobStore } from './media';
import { DraftService } from './service';
import { modelDisclosure } from './disclosure';

class TestBlobs implements BlobStore {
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

function wav(seconds = 15): Buffer {
  const length = 16000 * 2 * seconds;
  const data = Buffer.alloc(44 + length);
  data.write('RIFF', 0);
  data.writeUInt32LE(36 + length, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(16000, 24);
  data.writeUInt32LE(32000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(length, 40);
  for (let index = 0; index < length / 2; index++)
    data.writeInt16LE(Math.round(Math.sin(index * 0.17) * 2000), 44 + index * 2);
  return data;
}

const owner = 'a'.repeat(64);
const now = '2026-10-25T12:00:00.000Z';
function source(id: string, type: Evidence['type']): Evidence {
  return {
    id,
    type,
    text: '',
    assetId: `asset-${id}`,
    mimeType: type === 'photo' ? 'image/jpeg' : 'audio/wav',
    occurredOn: '2026-10-25',
    capturedAt: now,
    importedAt: now,
    timezone: 'UTC',
    dateSource: 'device',
    revision: 1,
    ...(type === 'voice' ? { durationMs: 1 } : {}),
  };
}
function spec(source: Evidence, encoded: string): UploadSpec {
  return {
    id: source.assetId!,
    evidenceId: source.id,
    mimeType: source.mimeType as UploadSpec['mimeType'],
    encodedLength: encoded.length,
    checksum: createHash('sha256').update(encoded).digest('hex'),
  };
}
async function upload(media: MediaService, source: Evidence, encoded: string): Promise<void> {
  await media.begin(owner, spec(source, encoded));
  for (let part = 0; part < Math.ceil(encoded.length / MEDIA_PART_SIZE); part++)
    await media.part(
      owner,
      source.assetId!,
      part,
      encoded.slice(part * MEDIA_PART_SIZE, (part + 1) * MEDIA_PART_SIZE),
    );
  await media.complete(owner, source.assetId!);
}

describe('encrypted resumable originals', () => {
  it('resumes after recreating the repository and verifies actual audio duration', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'life-scribe-upload-'));
    const cipher = new DataCipher(randomBytes(32));
    const blobs = new FileBlobStore(path.join(directory, 'objects'));
    const first = new MediaService(
      new FileRepository(path.join(directory, 'metadata'), cipher),
      blobs,
      cipher,
    );
    const voice = source('voice-resume', 'voice');
    const encoded = wav().toString('base64');
    const manifest = spec(voice, encoded);
    await first.begin(owner, manifest);
    await first.part(owner, manifest.id, 0, encoded.slice(0, MEDIA_PART_SIZE));
    const restarted = new MediaService(
      new FileRepository(path.join(directory, 'metadata'), cipher),
      blobs,
      cipher,
    );
    expect((await restarted.begin(owner, manifest)).completedParts).toEqual([0]);
    for (let index = 1; index < Math.ceil(encoded.length / MEDIA_PART_SIZE); index++)
      await restarted.part(
        owner,
        manifest.id,
        index,
        encoded.slice(index * MEDIA_PART_SIZE, (index + 1) * MEDIA_PART_SIZE),
      );
    const completed = await restarted.complete(owner, manifest.id);
    expect(completed.durationMs).toBe(15000);
    const files = await readdir(path.join(directory, 'objects'));
    expect(files).toHaveLength(1);
    expect(await readFile(path.join(directory, 'objects', files[0]!), 'utf8')).not.toContain(
      encoded.slice(100, 300),
    );
  });

  it('does not accept changed chunks and preserves a tombstone against late upload completion', async () => {
    const repository = new MemoryRepository();
    const blobs = new TestBlobs();
    const media = new MediaService(repository, blobs, new DataCipher(randomBytes(32)));
    const voice = source('voice-delete', 'voice');
    const encoded = wav().toString('base64');
    await media.begin(owner, spec(voice, encoded));
    await media.part(owner, voice.assetId!, 0, encoded.slice(0, MEDIA_PART_SIZE));
    await expect(media.part(owner, voice.assetId!, 0, 'A'.repeat(MEDIA_PART_SIZE))).rejects.toThrow(
      'UPLOAD_CONFLICT',
    );
    await media.removeEvidence(owner, voice.id);
    expect(blobs.rows.size).toBe(0);
    await expect(media.begin(owner, spec(voice, encoded))).rejects.toThrow('DELETED_EVIDENCE');
    await expect(media.complete(owner, voice.assetId!)).rejects.toThrow('UPLOAD_NOT_FOUND');
  });

  it('clears missing-part metadata so a retry can repair an interrupted write', async () => {
    const blobs = new TestBlobs();
    const media = new MediaService(new MemoryRepository(), blobs, new DataCipher(randomBytes(32)));
    const voice = source('voice-repair', 'voice');
    const encoded = wav().toString('base64');
    await media.begin(owner, spec(voice, encoded));
    for (let index = 0; index < Math.ceil(encoded.length / MEDIA_PART_SIZE); index++)
      await media.part(
        owner,
        voice.assetId!,
        index,
        encoded.slice(index * MEDIA_PART_SIZE, (index + 1) * MEDIA_PART_SIZE),
      );
    blobs.rows.delete([...blobs.rows.keys()][0]!);
    await expect(media.complete(owner, voice.assetId!)).rejects.toThrow('MEDIA_PART_MISSING');
    expect((await media.begin(owner, spec(voice, encoded))).completedParts).not.toContain(0);
    await media.part(owner, voice.assetId!, 0, encoded.slice(0, MEDIA_PART_SIZE));
    expect((await media.complete(owner, voice.assetId!)).complete).toBe(true);
  });
});

it('shares encrypted originals across independent S3 clients using the actual S3 HTTP adapter', async () => {
  const objects = new Map<string, string>();
  const app = new Hono();
  app.on(['PUT', 'GET', 'DELETE'], '/bucket/private/:key', async (c) => {
    const key = c.req.param('key')!;
    if (c.req.method === 'PUT') {
      objects.set(key, await c.req.text());
      return new Response(null, { status: 200, headers: { ETag: '"fixture-etag"' } });
    }
    if (c.req.method === 'DELETE') {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    const stored = objects.get(key);
    return stored === undefined
      ? new Response('<Error><Code>NoSuchKey</Code></Error>', {
          status: 404,
          headers: { 'Content-Type': 'application/xml' },
        })
      : new Response(stored, { headers: { 'Content-Type': 'application/octet-stream' } });
  });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const options = {
    endpoint,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'test-access-key', secretAccessKey: 'test-secret-key' },
  };
  const first = new S3Client(options);
  const second = new S3Client(options);
  try {
    const repository = new MemoryRepository();
    const cipher = new DataCipher(randomBytes(32));
    const uploader = new MediaService(repository, new S3BlobStore(first, 'bucket'), cipher);
    const worker = new MediaService(repository, new S3BlobStore(second, 'bucket'), cipher);
    const photo = source('remote-photo', 'photo');
    const image = await sharp({ create: { width: 24, height: 24, channels: 3, background: '#cbd8ba' } })
      .jpeg()
      .toBuffer();
    const encoded = image.toString('base64');
    await upload(uploader, photo, encoded);
    expect(objects.size).toBe(1);
    expect([...objects.values()][0]).not.toContain(encoded);
    const task: DraftTask = {
      id: 's3-task',
      evidence: [photo],
      enrichments: [],
      assets: [],
      allowImagination: false,
      mediaConsent: { photos: true, audio: false },
      monthlyBudgetMicros: 1000000,
    };
    const prepared = await worker.prepare(owner, task);
    expect((await sharp(Buffer.from(prepared.assets[0]!.base64, 'base64')).metadata()).width).toBe(24);
    await worker.removeEvidence(owner, photo.id);
    expect(objects.size).toBe(0);
    await expect(uploader.prepare(owner, task)).rejects.toThrow('MEDIA_UPLOAD_INCOMPLETE');
  } finally {
    first.destroy();
    second.destroy();
    if ('closeAllConnections' in server) server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('media model protocol integration (local fixture, no real provider)', () => {
  let modelServer: ReturnType<typeof serve>;
  let baseUrl = '';
  let visionSawMetadata = false;
  let receivedAudioLength = 0;
  let modelCalls = 0;
  let audioCalls = 0;
  let failNextVerification = false;
  let visionGate: Promise<void> | undefined;
  let visionStarted = false;
  beforeAll(async () => {
    const fixture = new Hono();
    fixture.post('/v1/chat/completions', async (c) => {
      modelCalls++;
      const body = await c.req.json();
      let result: unknown;
      if (body.model === 'vision-fixture') {
        visionStarted = true;
        if (visionGate) await visionGate;
        const image = body.messages[1].content.find((part: { type: string }) => part.type === 'image_url')
          .image_url.url as string;
        const metadata = await sharp(Buffer.from(image.split(',')[1]!, 'base64')).metadata();
        visionSawMetadata = Boolean(metadata.exif);
        result = { observation: '一张浅绿色图片。' };
      } else if (body.messages[0].content.includes('核对自传')) {
        if (failNextVerification) {
          failNextVerification = false;
          return c.json({ error: 'fixture_failure' }, 503);
        }
        result = { supported: true };
      } else {
        const sources = JSON.parse(body.messages[1].content).sources as {
          id: string;
          userWords: string;
          machineEnrichment?: { transcript?: string; observation?: string };
        }[];
        result = {
          title: '山里的记录',
          statements: sources.map((item) => ({
            text: item.machineEnrichment?.transcript || item.machineEnrichment?.observation || item.userWords,
            kind: item.machineEnrichment?.observation ? 'observed' : 'reported',
            evidenceIds: [item.id],
          })),
          imaginedText: '',
        };
      }
      c.header('x-request-id', `fixture-${body.model}`);
      return c.json({
        choices: [{ message: { content: JSON.stringify(result) } }],
        usage: { prompt_tokens: 100, completion_tokens: 30 },
      });
    });
    fixture.post('/v1/audio/transcriptions', async (c) => {
      modelCalls++;
      audioCalls++;
      const form = await c.req.formData();
      const file = form.get('file') as File;
      expect(form.get('model')).toBe('asr-fixture');
      expect(file.name).toBe('recording.wav');
      receivedAudioLength = (await file.arrayBuffer()).byteLength;
      c.header('x-request-id', 'fixture-asr');
      return c.json({
        text: '今天去了山里。',
        segments: [{ start: 0, end: 1.25, text: '今天去了山里。' }],
      });
    });
    modelServer = serve({ fetch: fixture.fetch, hostname: '127.0.0.1', port: 0 });
    await once(modelServer, 'listening');
    baseUrl = `http://127.0.0.1:${(modelServer.address() as { port: number }).port}/v1`;
  });
  afterAll(async () => {
    if ('closeAllConnections' in modelServer) modelServer.closeAllConnections();
    await new Promise<void>((resolve) => modelServer.close(() => resolve()));
  });

  it('uploads originals, strips image metadata, transcribes audio and records every billed stage', async () => {
    const repository = new MemoryRepository();
    const blobs = new TestBlobs();
    const media = new MediaService(repository, blobs, new DataCipher(randomBytes(32)));
    const photo = source('photo-1', 'photo');
    const voice = source('voice-1', 'voice');
    const image = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#cbd8ba' } })
      .jpeg()
      .withMetadata({ exif: { IFD0: { Artist: 'PRIVATE CAMERA OWNER' } } })
      .toBuffer();
    const audio = wav(2);
    await upload(media, photo, image.toString('base64'));
    await upload(media, voice, audio.toString('base64'));
    const config: ModelConfig = {
      baseUrl,
      apiKey: 'local-fixture-only',
      model: 'text-fixture',
      visionModel: 'vision-fixture',
      asrModel: 'asr-fixture',
      inputPriceMicros: 1,
      outputPriceMicros: 5,
      asrPriceMicrosPerMinute: 60000,
    };
    const service = new DraftService(repository, config, undefined, media);
    const task: DraftTask = {
      id: 'media-task',
      authorizedDisclosure: modelDisclosure(config).revision,
      evidence: [photo, voice],
      enrichments: [],
      assets: [],
      allowImagination: false,
      mediaConsent: { photos: true, audio: true },
      monthlyBudgetMicros: 10000000,
    };
    await service.create(owner, task);
    await service.process(owner, task.id);
    const stored = await repository.read(owner);
    const job = stored.jobs[task.id]!;
    expect(job.status).toBe('completed');
    expect(job.result?.kind).not.toBe('portrait');
    if (job.result?.kind && job.result.kind !== 'diary') throw new Error('Expected a diary result');
    expect(job.result?.draft.statements).toHaveLength(2);
    expect(job.result?.enrichments.find((item) => item.evidenceId === voice.id)?.transcript).toBe(
      '今天去了山里。',
    );
    expect(job.result?.enrichments.find((item) => item.evidenceId === voice.id)?.audioSegments).toEqual([
      { startMs: 0, endMs: 1250, text: '今天去了山里。' },
    ]);
    expect(job.calls?.map((call) => call.taskType)).toEqual(['vision', 'asr', 'draft', 'verify']);
    expect(job.calls?.every((call) => call.providerRequestId)).toBe(true);
    expect(job.calls?.find((call) => call.taskType === 'asr')?.costMicros).toBe(2000);
    expect(Object.values(stored.budget)[0]).toEqual({ spent: 2750, reserved: 0 });
    expect(visionSawMetadata).toBe(false);
    expect(receivedAudioLength).toBe(audio.length);
    expect(blobs.rows.size).toBe(2);
  });

  it('uses verified duration and rejects a quote increase before contacting a model', async () => {
    const repository = new MemoryRepository();
    const media = new MediaService(repository, new TestBlobs(), new DataCipher(randomBytes(32)));
    const voice = source('voice-quote', 'voice');
    await upload(media, voice, wav(15).toString('base64'));
    const config: ModelConfig = {
      baseUrl,
      apiKey: '',
      model: 'text-fixture',
      asrModel: 'asr-fixture',
      inputPriceMicros: 1,
      outputPriceMicros: 5,
      asrPriceMicrosPerMinute: 60000,
    };
    const task: DraftTask = {
      id: 'quote-task',
      authorizedDisclosure: modelDisclosure(config).revision,
      evidence: [voice],
      enrichments: [],
      assets: [],
      allowImagination: false,
      mediaConsent: { photos: false, audio: true },
      monthlyBudgetMicros: 1000000,
    };
    task.authorizedMaxMicros = estimateTask(task, config);
    const before = modelCalls;
    const service = new DraftService(repository, config, undefined, media);
    await expect(service.create(owner, task)).rejects.toThrow('ESTIMATE_CHANGED');
    expect(modelCalls).toBe(before);
    expect(Object.keys((await repository.read(owner)).jobs)).toHaveLength(0);
  });

  it('keeps a completed transcript and its cost when a later model stage fails', async () => {
    const repository = new MemoryRepository();
    const media = new MediaService(repository, new TestBlobs(), new DataCipher(randomBytes(32)));
    const voice = source('voice-partial', 'voice');
    await upload(media, voice, wav(2).toString('base64'));
    const config: ModelConfig = {
      baseUrl,
      apiKey: '',
      model: 'text-fixture',
      asrModel: 'asr-fixture',
      inputPriceMicros: 1,
      outputPriceMicros: 5,
      asrPriceMicrosPerMinute: 60000,
    };
    const service = new DraftService(repository, config, undefined, media);
    const task: DraftTask = {
      id: 'partial-task',
      authorizedDisclosure: modelDisclosure(config).revision,
      evidence: [voice],
      enrichments: [],
      assets: [],
      allowImagination: false,
      mediaConsent: { photos: false, audio: true },
      monthlyBudgetMicros: 1000000,
    };
    failNextVerification = true;
    await service.create(owner, task);
    await service.process(owner, task.id);
    const first = await repository.read(owner);
    expect(first.jobs[task.id]!.status).toBe('failed');
    expect(first.jobs[task.id]!.partialEnrichments?.[0]?.transcript).toBe('今天去了山里。');
    expect(Object.values(first.budget)[0]!.spent).toBe(2250);
    expect(Object.values(first.budget)[0]!.reserved).toBeGreaterThan(0);
    const before = audioCalls;
    const next = { ...task, id: 'new-explicit-task', enrichments: first.jobs[task.id]!.partialEnrichments! };
    await service.create(owner, next);
    await service.process(owner, next.id);
    expect(audioCalls).toBe(before);
    expect((await repository.read(owner)).jobs[next.id]!.status).toBe('completed');
  });

  it('removes media and suppresses late prose when deletion happens during visual processing', async () => {
    const repository = new MemoryRepository();
    const blobs = new TestBlobs();
    const media = new MediaService(repository, blobs, new DataCipher(randomBytes(32)));
    const photo = source('photo-in-flight', 'photo');
    const image = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#cbd8ba' } })
      .jpeg()
      .toBuffer();
    await upload(media, photo, image.toString('base64'));
    const config: ModelConfig = {
      baseUrl,
      apiKey: '',
      model: 'text-fixture',
      visionModel: 'vision-fixture',
      inputPriceMicros: 1,
      outputPriceMicros: 5,
    };
    const service = new DraftService(repository, config, undefined, media);
    const task: DraftTask = {
      id: 'deleted-visual-task',
      authorizedDisclosure: modelDisclosure(config).revision,
      evidence: [photo],
      enrichments: [],
      assets: [],
      allowImagination: false,
      mediaConsent: { photos: true, audio: false },
      monthlyBudgetMicros: 1000000,
    };
    let release!: () => void;
    visionStarted = false;
    visionGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await service.create(owner, task);
    const processing = service.process(owner, task.id);
    try {
      await vi.waitFor(() => expect(visionStarted).toBe(true));
      await service.removeEvidence(owner, photo.id);
    } finally {
      release();
      visionGate = undefined;
    }
    await processing;
    const stored = await repository.read(owner);
    expect(stored.jobs[task.id]!.status).toBe('cancelled');
    expect(stored.jobs[task.id]!.result).toBeUndefined();
    expect(stored.jobs[task.id]!.partialEnrichments).toBeUndefined();
    expect(Object.values(stored.budget)[0]).toEqual({ spent: 250, reserved: 0 });
    expect(blobs.rows.size).toBe(0);
  });
});
