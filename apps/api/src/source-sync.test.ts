import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import {
  MEDIA_PART_SIZE,
  sourceChangesSchema,
  sourceReceiptSchema,
  sourceDetailSchema,
  sourcePartSchema,
  type StoragePolicy,
} from '@life/ai';
import type { Evidence } from '@life/core';
import { createApp } from './app';
import { DraftService } from './service';
import { DataCipher, FileRepository, MemoryRepository } from './repository';
import { MediaService, type BlobStore } from './media';
import { SourceSyncService } from './source-sync';

const token = 'source-sync-test-only'.padEnd(72, 'a');
const owner = createHash('sha256').update(token).digest('hex');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const source = (id: string): Evidence => ({
  id,
  type: 'text',
  text: 'PRIVATE-SOURCE-ORIGINAL',
  revision: 1,
  occurredOn: '2026-10-26',
  capturedAt: '2026-10-26T12:00:00Z',
  importedAt: '2026-10-26T12:00:00Z',
  timezone: 'Asia/Shanghai',
  dateSource: 'device',
});
class Blobs implements BlobStore {
  rows = new Map<string, string>();
  async put(id: string, value: string) {
    this.rows.set(id, value);
  }
  async get(id: string) {
    return this.rows.get(id) ?? null;
  }
  async remove(id: string) {
    this.rows.delete(id);
  }
}
function fixture() {
  const repository = new MemoryRepository();
  const blobs = new Blobs();
  const cipher = new DataCipher(randomBytes(32));
  const media = new MediaService(repository, blobs, cipher);
  const execute = vi.fn(async () => {
    throw new Error('Raw sync must never invoke a model');
  });
  const schedule = vi.fn(async () => {});
  const draft = new DraftService(
    repository,
    { baseUrl: '', apiKey: '', model: '', inputPriceMicros: 0, outputPriceMicros: 0 },
    execute,
    media,
  );
  const app = (policy: StoragePolicy = {}) => createApp(draft, schedule, undefined, '', policy);
  return { repository, blobs, media, cipher, execute, schedule, app };
}

it('persists immutable sources while AI is paused, idempotently replays receipts and separates storage policy authorization', async () => {
  const f = fixture();
  const app = f.app();
  await f.repository.mutate(owner, (tenant) => {
    tenant.paused = true;
  });
  expect((await app.request('/v1/storage/disclosure')).status).toBe(401);
  const response = await app.request('/v1/storage/disclosure', { headers });
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  const disclosure = await response.json();
  expect(disclosure.policy).toEqual({});
  const body = { source: source('first'), authorizedStorage: disclosure.revision };
  const put = () => app.request('/v1/evidence/first', { method: 'PUT', headers, body: JSON.stringify(body) });
  const first = await put();
  expect(first.status).toBe(200);
  const receipt = sourceReceiptSchema.parse(await first.json());
  expect(receipt.version).toBe(1);
  expect(await (await put()).json()).toEqual(receipt);
  const changed = f.app({ retention: 'A new declared retention policy' });
  expect(
    await (
      await changed.request('/v1/evidence/first', { method: 'PUT', headers, body: JSON.stringify(body) })
    ).json(),
  ).toEqual(receipt);
  expect(
    (
      await changed.request('/v1/evidence/second', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ ...body, source: source('second') }),
      })
    ).status,
  ).toBe(409);
  const conflict = await app.request('/v1/evidence/first', {
    method: 'PUT',
    headers,
    body: JSON.stringify({ ...body, source: { ...body.source, text: 'Silently replaced' } }),
  });
  expect(await conflict.json()).toEqual({ error: 'SOURCE_CONFLICT' });
  const changes = sourceChangesSchema.parse(await (await app.request('/v1/evidence', { headers })).json());
  expect(changes.changes[0]).toMatchObject({ kind: 'source', value: { source: body.source } });
  const tenant = await f.repository.read(owner);
  expect(tenant.jobs).toEqual({});
  expect(tenant.budget).toEqual({});
  expect(tenant.paused).toBe(true);
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.schedule).not.toHaveBeenCalled();
});

it('resumes encrypted original media, fences changed storage policies, returns exact bytes and deletes them without resurrection', async () => {
  const f = fixture();
  let app = f.app();
  let disclosure = await (await app.request('/v1/storage/disclosure', { headers })).json();
  const png = await sharp(randomBytes(512 * 512 * 3), { raw: { width: 512, height: 512, channels: 3 } })
    .png()
    .toBuffer();
  const encoded = png.toString('base64');
  const upload = {
    id: 'photo-asset',
    evidenceId: 'photo',
    mimeType: 'image/png',
    encodedLength: encoded.length,
    checksum: hash(encoded),
  };
  const begin = () =>
    app.request('/v1/source-uploads', {
      method: 'POST',
      headers,
      body: JSON.stringify({ upload, authorizedStorage: disclosure.revision }),
    });
  expect((await begin()).status).toBe(200);
  const part = (index: number, revision = disclosure.revision) =>
    app.request(`/v1/source-uploads/photo-asset/parts/${index}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        base64: encoded.slice(index * MEDIA_PART_SIZE, (index + 1) * MEDIA_PART_SIZE),
        authorizedStorage: revision,
      }),
    });
  expect((await part(0)).status).toBe(200);
  expect((await (await begin()).json()).completedParts).toEqual([0]);
  expect((await part(0)).status).toBe(200);
  const oldRevision = disclosure.revision;
  app = f.app({ backups: 'Declared backup policy changed' });
  expect(await (await part(1, oldRevision)).json()).toEqual({ error: 'STORAGE_DISCLOSURE_CHANGED' });
  expect((await f.repository.read(owner)).uploads?.['photo-asset']?.parts).toHaveProperty('0');
  disclosure = await (await app.request('/v1/storage/disclosure', { headers })).json();
  for (let index = 1; index < Math.ceil(encoded.length / MEDIA_PART_SIZE); index++)
    expect((await part(index)).status).toBe(200);
  expect(
    (
      await app.request('/v1/source-uploads/photo-asset/complete', {
        method: 'POST',
        headers,
        body: JSON.stringify({ authorizedStorage: disclosure.revision }),
      })
    ).status,
  ).toBe(200);
  const body = {
    source: { ...source('photo'), type: 'photo', assetId: 'photo-asset', mimeType: 'image/png' },
    assetChecksum: upload.checksum,
    authorizedStorage: disclosure.revision,
  };
  expect(
    (await app.request('/v1/evidence/photo', { method: 'PUT', headers, body: JSON.stringify(body) })).status,
  ).toBe(200);
  const original = await app.request('/v1/evidence/photo/media', { headers });
  expect(original.headers.get('Cache-Control')).toBe('private, no-store');
  expect((await original.json()).base64).toBe(encoded);
  expect([...f.blobs.rows.values()].some((value) => value.includes(encoded))).toBe(false);
  const otherHeaders = { ...headers, Authorization: `Bearer ${'b'.repeat(72)}` };
  expect(
    (await (await app.request('/v1/evidence/photo/media', { headers: otherHeaders })).json()).error,
  ).toBe('SOURCE_NOT_FOUND');
  expect((await app.request('/v1/evidence/photo', { method: 'DELETE', headers })).status).toBe(200);
  expect(f.blobs.rows.size).toBe(0);
  expect(
    (
      await (
        await app.request('/v1/evidence/photo', { method: 'PUT', headers, body: JSON.stringify(body) })
      ).json()
    ).error,
  ).toBe('DELETED_EVIDENCE');
  expect((await (await begin()).json()).error).toBe('DELETED_EVIDENCE');
  const deleted = sourceChangesSchema.parse(await (await app.request('/v1/evidence', { headers })).json());
  expect(deleted.changes).toHaveLength(1);
  expect(deleted.changes[0]).toMatchObject({ kind: 'deleted', id: 'photo', version: 2 });
  expect(JSON.stringify(await f.repository.read(owner))).not.toContain('PRIVATE-SOURCE-ORIGINAL');
  expect(f.execute).not.toHaveBeenCalled();
});

it('paginates a pinned source snapshot and refuses stale cursors after a concurrent deletion', async () => {
  const f = fixture();
  const service = new SourceSyncService(f.repository, f.media);
  for (let index = 0; index < 52; index++)
    await service.put(owner, `source-${index}`, {
      source: source(`source-${index}`),
      authorizedStorage: service.disclosure.revision,
    });
  const first = await service.changes(owner);
  expect(first.changes).toHaveLength(50);
  expect(first.nextAfter).toBe(50);
  expect((await service.changes(owner, first.nextAfter, first.version)).changes).toHaveLength(2);
  await f.media.removeEvidence(owner, 'source-0');
  await expect(service.changes(owner, first.nextAfter, first.version)).rejects.toMatchObject({
    code: 'SYNC_CURSOR_CHANGED',
  });
  const current = await service.changes(owner);
  expect(current.changes.some((item) => item.kind === 'source' && item.value.source.id === 'source-0')).toBe(
    false,
  );
  const tail = await service.changes(owner, current.nextAfter, current.version);
  expect(tail.changes.at(-1)).toMatchObject({ kind: 'deleted', id: 'source-0', version: 53 });
});

it('handles historical tombstones and arbitrary valid IDs without prototype mutation', async () => {
  const f = fixture();
  await f.repository.mutate(owner, (tenant) => {
    tenant.deleted.push('legacy-deleted');
  });
  const service = new SourceSyncService(f.repository);
  await service.put(owner, '__proto__', {
    source: source('__proto__'),
    authorizedStorage: service.disclosure.revision,
  });
  const changes = await service.changes(owner);
  expect(changes.changes[0]).toEqual({ kind: 'deleted', id: 'legacy-deleted', version: 1 });
  expect(changes.changes[1]).toMatchObject({ kind: 'source', value: { source: { id: '__proto__' } } });
  expect(Object.hasOwn((await f.repository.read(owner)).sourceSync!.entries, '__proto__')).toBe(true);
  expect(({} as Record<string, unknown>).receipt).toBeUndefined();
  await expect(
    service.put(owner, 'legacy-deleted', {
      source: source('legacy-deleted'),
      authorizedStorage: service.disclosure.revision,
    }),
  ).rejects.toMatchObject({ code: 'DELETED_EVIDENCE' });
});

it('reopens encrypted source records and deletion tombstones without plaintext in the file repository', async () => {
  const root = path.resolve('.work');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'source-sync-test-'));
  const cipher = new DataCipher(randomBytes(32));
  try {
    const repository = new FileRepository(directory, cipher);
    const service = new SourceSyncService(repository);
    await service.put(owner, 'private', {
      source: source('private'),
      authorizedStorage: service.disclosure.revision,
    });
    const disk = await readFile(path.join(directory, (await readdir(directory))[0]!), 'utf8');
    expect(disk).not.toContain('PRIVATE-SOURCE-ORIGINAL');
    const reopened = new SourceSyncService(new FileRepository(directory, cipher));
    expect((await reopened.changes(owner)).changes[0]).toMatchObject({
      kind: 'source',
      value: { source: source('private') },
    });
    const execute = vi.fn(async () => {
      throw new Error('No model calls for source deletion');
    });
    const draft = new DraftService(
      repository,
      {
        baseUrl: '',
        apiKey: '',
        model: '',
        inputPriceMicros: 0,
        outputPriceMicros: 0,
      },
      execute,
    );
    await draft.removeEvidence(owner, 'private');
    expect((await reopened.changes(owner)).changes).toMatchObject([{ kind: 'deleted', id: 'private' }]);
    expect(execute).not.toHaveBeenCalled();
    await repository.close();
  } finally {
    if (path.dirname(path.resolve(directory)) !== root) throw new Error('UNEXPECTED_TEST_DIRECTORY');
    await rm(directory, { recursive: true, force: true });
  }
});

it('does not return a downloaded original if deletion commits while its encrypted object is being read', async () => {
  const f = fixture();
  const service = new SourceSyncService(f.repository, f.media);
  const encoded = (
    await sharp({ create: { width: 64, height: 64, channels: 3, background: '#80a080' } })
      .png()
      .toBuffer()
  ).toString('base64');
  const upload = {
    id: 'read-race-asset',
    evidenceId: 'read-race',
    mimeType: 'image/png' as const,
    encodedLength: encoded.length,
    checksum: hash(encoded),
  };
  await f.media.begin(owner, upload);
  await f.media.part(owner, upload.id, 0, encoded);
  await f.media.complete(owner, upload.id);
  await service.put(owner, 'read-race', {
    source: { ...source('read-race'), type: 'photo', assetId: upload.id, mimeType: upload.mimeType },
    assetChecksum: upload.checksum,
    authorizedStorage: service.disclosure.revision,
  });
  let entered!: () => void;
  let release!: () => void;
  const reading = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const get = f.blobs.get.bind(f.blobs);
  vi.spyOn(f.blobs, 'get').mockImplementation(async (id) => {
    const value = await get(id);
    entered();
    await blocked;
    return value;
  });
  const original = service.original(owner, 'read-race');
  const rejected = expect(original).rejects.toMatchObject({ code: 'DELETED_EVIDENCE' });
  await reading;
  await f.media.removeEvidence(owner, 'read-race');
  release();
  await rejected;
  expect(f.blobs.rows.size).toBe(0);
});

async function chunkedFixture() {
  const f = fixture();
  const service = new SourceSyncService(f.repository, f.media);
  const encoded = (
    await sharp(randomBytes(320 * 320 * 3), { raw: { width: 320, height: 320, channels: 3 } })
      .png()
      .toBuffer()
  ).toString('base64');
  const upload = {
    id: 'range-asset',
    evidenceId: 'range-source',
    mimeType: 'image/png' as const,
    encodedLength: encoded.length,
    checksum: hash(encoded),
  };
  await f.media.begin(owner, upload);
  for (let index = 0; index < Math.ceil(encoded.length / MEDIA_PART_SIZE); index++)
    await f.media.part(
      owner,
      upload.id,
      index,
      encoded.slice(index * MEDIA_PART_SIZE, (index + 1) * MEDIA_PART_SIZE),
    );
  await f.media.complete(owner, upload.id);
  const original = {
    ...source(upload.evidenceId),
    type: 'photo' as const,
    assetId: upload.id,
    mimeType: upload.mimeType,
  };
  await service.put(owner, upload.evidenceId, {
    source: original,
    assetChecksum: upload.checksum,
    authorizedStorage: service.disclosure.revision,
  });
  return { ...f, service, encoded, upload, original };
}

it('returns a stable manifest and authenticated download parts without refetching the complete object after a restart', async () => {
  const f = await chunkedFixture();
  const app = f.app();
  const detail = sourceDetailSchema.parse(
    await (await app.request('/v1/evidence/range-source', { headers })).json(),
  );
  expect(detail.value.asset).toMatchObject({
    id: f.upload.id,
    encodedLength: f.encoded.length,
    checksum: f.upload.checksum,
  });
  const completeKey = [...f.blobs.rows.keys()][0]!;
  expect(f.blobs.rows.size).toBe(1);
  const get = vi.spyOn(f.blobs, 'get');
  const received: string[] = [];
  for (let index = 0; index < Math.ceil(f.encoded.length / MEDIA_PART_SIZE); index++) {
    const response = await app.request(
      `/v1/evidence/range-source/media/parts/${index}?version=${detail.version}`,
      { headers },
    );
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const part = sourcePartSchema.parse(await response.json());
    expect(part.index).toBe(index);
    expect(part.partChecksum).toBe(hash(part.base64));
    received.push(part.base64);
  }
  expect(received.join('')).toBe(f.encoded);
  expect(get.mock.calls.filter(([id]) => id === completeKey)).toHaveLength(1);
  expect((await f.repository.read(owner)).uploads?.[f.upload.id]?.partsRetained).toBe(true);
  // A repeat completion must not prune the resumable cache.
  await f.media.complete(owner, f.upload.id);
  expect(f.blobs.rows.size).toBe(1 + received.length);
  const reopened = new MediaService(f.repository, f.blobs, f.cipher);
  expect((await reopened.readOriginalPart(owner, f.original, f.upload.checksum, 0)).base64).toBe(received[0]);
  expect(get.mock.calls.filter(([id]) => id === completeKey)).toHaveLength(1);
  expect([...f.blobs.rows.values()].some((raw) => raw.includes(received[0]!))).toBe(false);
  await f.media.removeEvidence(owner, f.upload.evidenceId);
  expect(f.blobs.rows.size).toBe(0);
  expect(f.execute).not.toHaveBeenCalled();
});

it('filters selected source types, preserves deletion events, identifies namespaces and fences snapshot detail/parts', async () => {
  const f = await chunkedFixture();
  await f.service.put(owner, 'words', {
    source: source('words'),
    authorizedStorage: f.service.disclosure.revision,
  });
  await f.service.put(owner, 'removed', {
    source: source('removed'),
    authorizedStorage: f.service.disclosure.revision,
  });
  await f.media.removeEvidence(owner, 'removed');
  const app = f.app();
  const selected = sourceChangesSchema.parse(
    await (await app.request('/v1/evidence?types=text', { headers })).json(),
  );
  expect(selected.changes.map((item) => item.kind)).toEqual(['source', 'deleted']);
  expect(selected.changes.some((item) => item.kind === 'source' && item.value.source.type === 'photo')).toBe(
    false,
  );
  expect(selected.scopeId).toMatch(/^[a-f0-9]{64}$/);
  const other = sourceChangesSchema.parse(
    await (
      await app.request('/v1/evidence', { headers: { Authorization: `Bearer ${'c'.repeat(72)}` } })
    ).json(),
  );
  expect(other.scopeId).not.toBe(selected.scopeId);
  expect(other.changes).toEqual([]);
  expect((await app.request('/v1/evidence?types=unknown', { headers })).status).toBe(400);
  const get = vi.spyOn(f.blobs, 'get');
  expect((await (await app.request('/v1/evidence/range-source?version=1', { headers })).json()).error).toBe(
    'SYNC_CURSOR_CHANGED',
  );
  expect(
    (await (await app.request('/v1/evidence/range-source/media/parts/0?version=1', { headers })).json())
      .error,
  ).toBe('SYNC_CURSOR_CHANGED');
  expect(get).not.toHaveBeenCalled();
});

it('does not recreate a part cache if deletion wins while the legacy complete object is being read', async () => {
  const f = await chunkedFixture();
  const completeKey = [...f.blobs.rows.keys()][0]!;
  const get = f.blobs.get.bind(f.blobs);
  let entered!: () => void;
  let release!: () => void;
  const reading = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(f.blobs, 'get').mockImplementation(async (id) => {
    const raw = await get(id);
    if (id === completeKey) {
      entered();
      await blocked;
    }
    return raw;
  });
  const part = f.service.part(owner, f.upload.evidenceId, 0);
  const rejected = expect(part).rejects.toMatchObject({ code: 'DELETED_EVIDENCE' });
  await reading;
  await f.media.removeEvidence(owner, f.upload.evidenceId);
  release();
  await rejected;
  expect(f.blobs.rows.size).toBe(0);
});
