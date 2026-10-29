import 'fake-indexeddb/auto';
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { PNG } from 'pngjs';
import { createVault } from '@life/platform';
import { sourceSyncPolicySchema } from '@life/core';
import { BookController, type AutomationExecution } from './index';
import { createApp } from '../../../apps/api/src/app';
import { DraftService } from '../../../apps/api/src/service';
import { MemoryRepository, DataCipher } from '../../../apps/api/src/repository';
import { MediaService, type BlobStore } from '../../../apps/api/src/media';

afterEach(() => vi.unstubAllGlobals());
const context = (): AutomationExecution => ({
  environment: async () => ({ online: true, network: 'wifi', charging: true }),
  deadline: Date.now() + 20000,
});
class Blobs implements BlobStore {
  rows = new Map<string, string>();
  async get(id: string) {
    return this.rows.get(id) ?? null;
  }
  async put(id: string, value: string) {
    this.rows.set(id, value);
  }
  async remove(id: string) {
    this.rows.delete(id);
  }
}
async function fixture(photo = false) {
  const name = `source-transfer-${crypto.randomUUID()}`;
  const controller = new BookController(await createVault(name));
  await controller.initialize();
  const repository = new MemoryRepository();
  const blobs = new Blobs();
  const media = new MediaService(repository, blobs, new DataCipher(randomBytes(32)));
  const execute = vi.fn(async () => {
    throw new Error('Never call a model for source sync');
  });
  const schedule = vi.fn(async () => {});
  const app = createApp(
    new DraftService(
      repository,
      { baseUrl: '', apiKey: '', model: '', inputPriceMicros: 0, outputPriceMicros: 0 },
      execute,
      media,
    ),
    schedule,
  );
  const requests: { path: string; method: string; body?: any }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({
        path: new URL(url).pathname,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return app.request(url, init);
    }),
  );
  const encoded = photo
    ? PNG.sync.write({ width: 320, height: 320, data: randomBytes(320 * 320 * 4) } as PNG).toString('base64')
    : undefined;
  await controller.addEvidence({
    type: photo ? 'photo' : 'text',
    text: 'PRIVATE-RAW-SYNC-ORIGINAL',
    asset: encoded ? { base64: encoded, mimeType: 'image/png' } : undefined,
  });
  const disclosure = await controller.sources.disclosure();
  const policy = sourceSyncPolicySchema.parse({
    schedule: 'when-ready',
    types: { text: true, photos: photo, audio: false },
  });
  await controller.sources.configure(policy, {
    serviceUrl: controller.snapshot().settings.apiUrl,
    revision: disclosure.revision,
  });
  const owner = createHash('sha256')
    .update((await controller.vault.getSecret('installation-token'))!)
    .digest('hex');
  return {
    name,
    controller,
    repository,
    blobs,
    app,
    execute,
    schedule,
    requests,
    encoded,
    owner,
    disclosure,
    policy,
  };
}

it('queues privately while offline and uploads independently of paused AI without scheduling or reserving fees', async () => {
  const f = await fixture();
  await f.controller.saveSettings({ aiPaused: true });
  f.requests.length = 0;
  await f.controller.sources.run({
    ...context(),
    environment: async () => ({ online: false, network: 'offline', charging: null }),
  });
  expect(f.controller.snapshot().sourceOutbox[0]?.status).toBe('queued');
  expect(f.controller.snapshot().sourceSyncStatus?.reason).toBe('offline');
  expect(f.requests).toEqual([]);
  await f.controller.sources.run(context());
  expect(f.controller.snapshot().sourceOutbox[0]?.status).toBe('uploaded');
  expect(f.controller.snapshot().settings.aiPaused).toBe(true);
  const tenant = await f.repository.read(f.owner);
  expect(Object.values(tenant.sourceSync!.entries)[0]?.source.text).toBe('PRIVATE-RAW-SYNC-ORIGINAL');
  expect(tenant.jobs).toEqual({});
  expect(tenant.budget).toEqual({});
  expect(tenant.paused).toBe(true);
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.schedule).not.toHaveBeenCalled();
});

it('recovers a server-accepted source receipt after reopening with the same source ID', async () => {
  const f = await fixture();
  const original = globalThis.fetch;
  let lost = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const response = await original(url, init);
      if (new URL(url).pathname.startsWith('/v1/evidence/') && init?.method === 'PUT' && !lost) {
        lost = true;
        throw new TypeError('Lost accepted response');
      }
      return response;
    }),
  );
  await f.controller.sources.run(context());
  const queued = f.controller.snapshot().sourceOutbox[0]!;
  expect(queued.status).toBe('queued');
  const reopened = new BookController(await createVault(f.name));
  await reopened.initialize({ recoverCaptures: false });
  await reopened.sources.run(context(), true);
  expect(reopened.snapshot().sourceOutbox).toHaveLength(1);
  expect(reopened.snapshot().sourceOutbox[0]?.id).toBe(queued.id);
  expect(reopened.snapshot().sourceOutbox[0]?.status).toBe('uploaded');
  expect((await f.repository.read(f.owner)).sourceSync?.version).toBe(1);
  const puts = f.requests.filter((item) => item.path.startsWith('/v1/evidence/') && item.method === 'PUT');
  expect(puts).toHaveLength(2);
  expect(puts[0]?.body).toEqual(puts[1]?.body);
});

it('resumes only missing media parts when a part was accepted before its response was lost', async () => {
  const f = await fixture(true);
  const original = globalThis.fetch;
  let lost = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const response = await original(url, init);
      if (new URL(url).pathname.endsWith('/parts/0') && !lost) {
        lost = true;
        throw new TypeError('Lost part response');
      }
      return response;
    }),
  );
  await f.controller.sources.run(context());
  expect(f.controller.snapshot().sourceOutbox[0]?.status).toBe('queued');
  const reopened = new BookController(await createVault(f.name));
  await reopened.initialize({ recoverCaptures: false });
  await reopened.sources.run(context(), true);
  expect(reopened.snapshot().sourceOutbox[0]?.status).toBe('uploaded');
  expect(f.requests.filter((item) => item.path.endsWith('/parts/0'))).toHaveLength(1);
  expect(
    f.requests.filter((item) => item.path.includes('/source-uploads/') && item.path.includes('/parts/')),
  ).toHaveLength(3);
  const receipt = reopened.snapshot().sourceOutbox[0]!.receipt!;
  expect(receipt.version).toBe(1);
  expect(f.execute).not.toHaveBeenCalled();
});

it('checks a durable pause between media chunks and never changes AI pause when pausing source sync', async () => {
  const f = await fixture(true);
  const other = new BookController(await createVault(f.name));
  await other.initialize({ recoverCaptures: false });
  const original = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const response = await original(url, init);
      if (new URL(url).pathname === '/v1/source-uploads') {
        await other.refreshFromVault();
        await other.sources.pause(true);
      }
      return response;
    }),
  );
  await f.controller.sources.run(context());
  expect(f.requests.some((item) => item.path.includes('/parts/'))).toBe(false);
  expect(f.controller.snapshot().sourceSyncStatus?.reason).toBe('paused');
  expect(f.controller.snapshot().settings.aiPaused).toBe(false);
  expect((await f.repository.read(f.owner)).paused).toBe(false);
});

it('pins upload destinations, adds delete tombstones for old services, and removes restored authorization', async () => {
  const f = await fixture();
  await f.controller.sources.run(context());
  const originalUrl = f.controller.snapshot().settings.apiUrl;
  const raw = await f.controller.exportJson();
  const target = new BookController(await createVault(`restored-transfer-${crypto.randomUUID()}`));
  await target.initialize();
  await target.importJson(raw);
  expect(target.snapshot().settings.sourceSyncGrant).toBeUndefined();
  expect(target.snapshot().settings.sourceSyncPaused).toBe(true);
  expect(target.snapshot().sourceOutbox).toEqual([]);
  await f.controller.saveSettings({ apiUrl: 'https://new-service.invalid' });
  expect(f.controller.snapshot().settings.sourceSyncGrant).toBeUndefined();
  const before = f.requests.length;
  await f.controller.sources.run(context());
  expect(f.requests).toHaveLength(before);
  const id = f.controller.snapshot().evidence[0]!.id;
  await f.controller.removeEvidence(id);
  expect(f.controller.snapshot().sourceOutbox).toEqual([]);
  expect(f.controller.snapshot().tombstones[0]?.serviceUrls).toContain(originalUrl);
});

it('honors manual scheduling, unknown conditions, and explicit manual catch-up for daily uploads', async () => {
  const f = await fixture();
  await f.controller.sources.configure(
    { ...f.policy, schedule: 'manual' },
    { serviceUrl: f.controller.snapshot().settings.apiUrl, revision: f.disclosure.revision },
  );
  f.requests.length = 0;
  await f.controller.sources.run(context());
  expect(f.requests).toEqual([]);
  expect(f.controller.snapshot().sourceOutbox[0]?.status).toBe('queued');
  await f.controller.sources.run(
    { ...context(), environment: async () => ({ online: true, network: 'unknown', charging: true }) },
    true,
  );
  expect(f.requests).toEqual([]);
  expect(f.controller.snapshot().sourceSyncStatus?.reason).toBe('wifi');
  await f.controller.sources.run(context(), true);
  expect(f.controller.snapshot().sourceOutbox[0]?.status).toBe('uploaded');
});

it('defers imports after a daily cutoff and lets an explicit manual run catch up without changing the schedule', async () => {
  const f = await fixture();
  await f.controller.update((library) => ({
    ...library,
    evidence: library.evidence.map((item) => ({ ...item, importedAt: '2026-10-26T10:00:00Z' })),
  }));
  await f.controller.sources.configure(
    { ...f.policy, schedule: 'daily', time: '02:00', timezone: 'UTC' },
    {
      serviceUrl: f.controller.snapshot().settings.apiUrl,
      revision: f.disclosure.revision,
    },
  );
  f.requests.length = 0;
  await f.controller.sources.run(context(), false, new Date('2026-10-26T18:00:00Z'));
  expect(f.controller.snapshot().sourceOutbox[0]?.status).toBe('queued');
  expect(f.requests).toEqual([]);
  await f.controller.sources.run(context(), true, new Date('2026-10-26T18:00:00Z'));
  expect(f.controller.snapshot().sourceOutbox[0]?.status).toBe('uploaded');
  expect(f.controller.snapshot().settings.sourceSyncPolicy.schedule).toBe('daily');
});

it('retains a visible outbox for newly captured work while source sync is paused', async () => {
  const f = await fixture();
  await f.controller.sources.pause(true);
  f.requests.length = 0;
  await f.controller.sources.run(context());
  expect(f.controller.snapshot().sourceOutbox[0]?.status).toBe('queued');
  expect(f.controller.snapshot().sourceSyncStatus?.reason).toBe('paused');
  expect(f.requests).toEqual([]);
  await f.controller.sources.pause(false);
  await f.controller.sources.run(context());
  expect(f.controller.snapshot().sourceOutbox[0]?.status).toBe('uploaded');
});
