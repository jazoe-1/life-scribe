import 'fake-indexeddb/auto';
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { PNG } from 'pngjs';
import { createVault } from '@life/platform';
import {
  capture,
  currentVersion,
  emptyLibrary,
  sourceSyncPolicySchema,
  type Evidence,
  type Library,
} from '@life/core';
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
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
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
  const writer = new BookController(await createVault(`pull-writer-${crypto.randomUUID()}`));
  await writer.initialize();
  const repository = new MemoryRepository();
  const blobs = new Blobs();
  const media = new MediaService(repository, blobs, new DataCipher(randomBytes(32)));
  const execute = vi.fn(async () => {
    throw new Error('Source transfer must never invoke a model');
  });
  const schedule = vi.fn(async () => {});
  const drafts = new DraftService(
    repository,
    { baseUrl: '', apiKey: '', model: '', inputPriceMicros: 0, outputPriceMicros: 0 },
    execute,
    media,
  );
  const app = createApp(drafts, schedule);
  const requests: { path: string; method: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ path: new URL(url).pathname, method: init?.method ?? 'GET' });
      return app.request(url, init);
    }),
  );
  const encoded = photo
    ? PNG.sync.write({ width: 320, height: 320, data: randomBytes(320 * 320 * 4) } as PNG).toString('base64')
    : undefined;
  await writer.addEvidence({
    type: photo ? 'photo' : 'text',
    text: 'REMOTE-ORIGINAL',
    date: '2026-10-26',
    asset: encoded ? { base64: encoded, mimeType: 'image/png' } : undefined,
  });
  const source = writer.snapshot().evidence[0]!;
  const token = (await writer.vault.getSecret('installation-token'))!;
  const owner = digest(token);
  const grant = async (
    controller: BookController,
    direction: 'both' | 'upload' = 'both',
    types = { text: true, photos: photo, audio: false },
  ) => {
    const disclosure = await controller.sources.disclosure();
    await controller.sources.configure(
      sourceSyncPolicySchema.parse({ direction, schedule: 'when-ready', types }),
      {
        serviceUrl: controller.snapshot().settings.apiUrl,
        revision: disclosure.revision,
        scopeId: disclosure.scopeId,
      },
    );
  };
  await grant(writer, 'upload');
  await writer.sources.run(context());
  expect(writer.snapshot().sourceOutbox[0]?.status).toBe('uploaded');
  const reader = async (initial?: Library, assets: { id: string; base64: string }[] = []) => {
    const name = `pull-reader-${crypto.randomUUID()}`;
    const vault = await createVault(name);
    // Synthetic test pairing only; the production account/pairing UX is separate.
    await vault.setSecret('installation-token', token);
    if (initial) await vault.commit(initial, assets);
    const controller = new BookController(vault);
    await controller.initialize();
    await grant(controller);
    return { name, controller };
  };
  return {
    writer,
    reader,
    grant,
    source,
    encoded,
    repository,
    blobs,
    media,
    app,
    owner,
    drafts,
    requests,
    execute,
    schedule,
  };
}

it('requires fresh bidirectional consent, takes raw text without AI and preserves a locked manual page', async () => {
  const f = await fixture();
  const local: Evidence = { ...f.source, id: crypto.randomUUID(), text: 'LOCAL-ORIGINAL' };
  const r = await f.reader(capture(emptyLibrary(), local, local.importedAt));
  const pageId = r.controller.snapshot().pages[0]!.id;
  await r.controller.edit(pageId, 'My title', 'MY HAND EDIT');
  await r.controller.setPageStatus(pageId, 'locked');
  await r.controller.saveSettings({ aiPaused: true });
  await f.grant(r.controller, 'upload');
  await r.controller.sources.run(context());
  expect(r.controller.snapshot().evidence).toHaveLength(1);
  await f.grant(r.controller);
  f.requests.length = 0;
  await r.controller.sources.run(context());
  const result = r.controller.snapshot();
  expect(result.evidence.map((item) => item.id)).toContain(f.source.id);
  expect(result.sourceReplicas).toHaveLength(2);
  expect(result.sourceReplicas.find((item) => item.sourceId === f.source.id)?.sourceHash).toHaveLength(64);
  const page = result.pages[0]!;
  expect(page.status).toBe('locked');
  expect(currentVersion(page).statements[0]?.text).toBe('MY HAND EDIT');
  expect(page.evidenceIds).toContain(f.source.id);
  expect(f.requests.filter((item) => item.method === 'PUT')).toEqual([]);
  expect(result.settings.aiPaused).toBe(true);
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.schedule).not.toHaveBeenCalled();
});

it('persists checked encrypted download fragments and fetches only the missing parts after reopening', async () => {
  const f = await fixture(true);
  const r = await f.reader();
  const transport = globalThis.fetch;
  let failed = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname.endsWith('/media/parts/1') && !failed) {
        failed = true;
        throw new TypeError('Offline');
      }
      return transport(url, init);
    }),
  );
  await r.controller.sources.run(context());
  expect(r.controller.snapshot().evidence).toEqual([]);
  const draft = r.controller.snapshot().sourceDownloads[0]!;
  expect(draft.chunks.map((item) => item.index)).toEqual([0]);
  expect(await r.controller.vault.readAsset(draft.chunks[0]!.assetId)).toBe(f.encoded!.slice(0, 262144));
  const backup = await r.controller.exportJson();
  const restored = new BookController(await createVault(`partial-restore-${crypto.randomUUID()}`));
  await restored.initialize();
  await restored.importJson(backup);
  expect(restored.snapshot().sourceDownloads[0]?.archived).toBe(true);
  expect(restored.snapshot().settings.sourceSyncGrant).toBeUndefined();
  expect(await restored.vault.readAsset(draft.chunks[0]!.assetId)).toBe(f.encoded!.slice(0, 262144));
  await restored.sources.incoming.discardArchive(draft.id);
  expect(restored.snapshot().sourceDownloads).toEqual([]);
  expect(await restored.vault.readAsset(draft.chunks[0]!.assetId)).toBeNull();
  const reopen = new BookController(await createVault(r.name));
  await reopen.initialize();
  await reopen.sources.run(context());
  expect(reopen.snapshot().evidence[0]).toEqual(f.source);
  expect(await reopen.vault.readAsset(f.source.assetId!)).toBe(f.encoded);
  expect(reopen.snapshot().sourceDownloads).toEqual([]);
  expect(await reopen.vault.readAsset(draft.chunks[0]!.assetId)).toBeNull();
  expect(f.requests.filter((item) => item.path.endsWith('/media/parts/0'))).toHaveLength(1);
  expect(
    f.requests.filter((item) => item.method === 'PUT' && item.path.startsWith('/v1/evidence/')),
  ).toHaveLength(1); // Writer only.
});

it('retains both immutable versions of a conflict, makes an idempotent deliberate copy and cascades later deletion', async () => {
  const f = await fixture(true);
  const localBytes = PNG.sync.write({ width: 2, height: 2, data: randomBytes(16) } as PNG).toString('base64');
  const local = { ...f.source, text: 'LOCAL COLLISION' };
  const r = await f.reader(capture(emptyLibrary(), local, local.importedAt), [
    { id: f.source.assetId!, base64: localBytes },
  ]);
  const pageId = r.controller.snapshot().pages[0]!.id;
  await r.controller.edit(pageId, 'Manual', 'KEEP THIS HUMAN TEXT');
  await r.controller.setPageStatus(pageId, 'locked');
  await r.controller.sources.run(context());
  const conflict = r.controller.snapshot().sourceConflicts[0]!;
  expect(conflict.remote.source).toEqual(f.source);
  expect(conflict.localSource).toEqual(local);
  expect(conflict.resolution).toBe('pending');
  expect(await r.controller.vault.readAsset(f.source.assetId!)).toBe(localBytes);
  expect(await r.controller.vault.readAsset(conflict.remoteAssetId!)).toBe(f.encoded);
  await r.controller.sources.incoming.resolve(conflict.id, 'local');
  expect(r.controller.snapshot().evidence).toHaveLength(1);
  const copyId = (await r.controller.sources.incoming.resolve(conflict.id, 'both'))!;
  expect(await r.controller.sources.incoming.resolve(conflict.id, 'both')).toBe(copyId);
  const copy = r.controller.snapshot().evidence.find((item) => item.id === copyId)!;
  expect(copy.id).not.toBe(f.source.id);
  expect(copy.copiedFromSync?.sourceId).toBe(f.source.id);
  expect(copy.assetId).not.toBe(f.source.assetId);
  expect(await r.controller.vault.readAsset(copy.assetId!)).toBe(f.encoded);
  expect(currentVersion(r.controller.snapshot().pages[0]!).statements[0]?.text).toBe('KEEP THIS HUMAN TEXT');
  await r.controller.sources.run(context());
  expect((await f.repository.read(f.owner)).sourceParents?.[copyId]).toBe(f.source.id);
  await f.drafts.removeEvidence(f.owner, f.source.id);
  await r.controller.sources.run(context());
  expect(r.controller.snapshot().evidence).toEqual([]);
  expect(r.controller.snapshot().sourceConflicts).toEqual([]);
  for (const id of [f.source.assetId!, conflict.remoteAssetId!, copy.assetId!])
    expect(await r.controller.vault.readAsset(id)).toBeNull();
  expect((await f.repository.read(f.owner)).deleted).toEqual(expect.arrayContaining([f.source.id, copyId]));
});

it('keeps conflict originals in backups, strips remote authority on restore and rejects tampered retained bytes', async () => {
  const f = await fixture(true);
  const r = await f.reader(capture(emptyLibrary(), { ...f.source, text: 'LOCAL' }, f.source.importedAt), [
    { id: f.source.assetId!, base64: f.encoded! },
  ]);
  await r.controller.sources.run(context());
  const backup = await r.controller.exportJson();
  const restored = new BookController(await createVault(`pull-restore-${crypto.randomUUID()}`));
  await restored.initialize();
  await restored.importJson(backup);
  const result = restored.snapshot();
  expect(result.sourceConflicts[0]?.archived).toBe(true);
  expect(result.sourceConflicts[0]?.serviceUrl).toBeUndefined();
  expect(result.sourcePeers).toEqual([]);
  expect(result.sourceReplicas).toEqual([]);
  expect(result.settings.sourceSyncGrant).toBeUndefined();
  expect(result.settings.sourceSyncPaused).toBe(true);
  const copyId = await restored.sources.incoming.resolve(result.sourceConflicts[0]!.id, 'both');
  expect(result.evidence.length + 1).toBe(restored.snapshot().evidence.length);
  expect(copyId).toBeTruthy();
  const damaged = JSON.parse(backup);
  damaged.assets.find((item: { id: string }) => item.id === result.sourceConflicts[0]!.remoteAssetId).base64 =
    'AAAA';
  const empty = new BookController(await createVault(`pull-corrupt-${crypto.randomUUID()}`));
  await empty.initialize();
  await expect(empty.importJson(JSON.stringify(damaged))).rejects.toThrow('BACKUP_MEDIA_MISSING');
  expect(empty.snapshot().evidence).toEqual([]);
  await empty.removeEvidence(f.source.id);
  await expect(empty.importJson(backup)).rejects.toThrow('BACKUP_CONTAINS_DELETED_DATA');
});

it('does not resurrect evidence or orphan a download fragment when deletion wins an in-flight request', async () => {
  const f = await fixture(true);
  const r = await f.reader();
  const transport = globalThis.fetch;
  let deleted = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const response = await transport(url, init);
      if (new URL(url).pathname.endsWith('/media/parts/0') && !deleted) {
        deleted = true;
        await r.controller.removeEvidence(f.source.id);
      }
      return response;
    }),
  );
  await r.controller.sources.run(context());
  expect(r.controller.snapshot().evidence).toEqual([]);
  expect(r.controller.snapshot().sourceDownloads).toEqual([]);
  expect(r.controller.snapshot().sourceConflicts).toEqual([]);
  expect(await r.controller.vault.readAsset(f.source.assetId!)).toBeNull();
  expect(r.controller.snapshot().tombstones.some((item) => item.id === f.source.id)).toBe(true);
});

it('leaves unrelated deselected local types intact while remembering a scoped remote tombstone', async () => {
  const f = await fixture(true);
  await f.drafts.removeEvidence(f.owner, f.source.id);
  const r = await f.reader(capture(emptyLibrary(), f.source, f.source.importedAt), [
    { id: f.source.assetId!, base64: f.encoded! },
  ]);
  await f.grant(r.controller, 'both', { text: true, photos: false, audio: false });
  await r.controller.sources.run(context());
  expect(r.controller.snapshot().evidence).toHaveLength(1);
  expect(r.controller.snapshot().sourceRemoteDeletes[0]?.id).toBe(f.source.id);
  await f.grant(r.controller, 'upload', { text: true, photos: true, audio: false });
  f.requests.length = 0;
  await r.controller.sources.run(context());
  expect(f.requests.filter((item) => item.method === 'PUT' || item.method === 'POST')).toEqual([]);
  expect(r.controller.snapshot().evidence).toHaveLength(1);
});

it('fails closed when a credential change selects a different remote space', async () => {
  const f = await fixture();
  const r = await f.reader();
  const transport = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set('Authorization', `Bearer ${'different-test-space'.padEnd(72, 'x')}`);
      return transport(url, { ...init, headers });
    }),
  );
  await r.controller.sources.run(context());
  expect(r.controller.snapshot().evidence).toEqual([]);
  expect(r.controller.snapshot().sourceSyncStatus?.reason).toBe('error');
  expect(r.controller.snapshot().sourceSyncStatus?.errorCode).toBe('SYNC_SCOPE_CHANGED');
});

it('restarts a changed remote snapshot without refetching its verified immutable fragments', async () => {
  const f = await fixture(true);
  const r = await f.reader();
  const transport = globalThis.fetch;
  let failed = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname.endsWith('/media/parts/1') && !failed) {
        failed = true;
        throw new TypeError('Offline');
      }
      return transport(url, init);
    }),
  );
  await r.controller.sources.run(context());
  expect(r.controller.snapshot().sourceDownloads[0]?.chunks).toHaveLength(1);
  await f.writer.addEvidence({ type: 'text', text: 'NEW REMOTE VERSION', date: '2026-10-26' });
  await f.writer.sources.run(context());
  await r.controller.sources.run(context());
  expect(r.controller.snapshot().sourcePeers[0]?.errorCode).toBe('SYNC_CURSOR_CHANGED');
  expect(r.controller.snapshot().sourcePeers[0]?.after).toBe(0);
  await r.controller.sources.run(context());
  expect(r.controller.snapshot().evidence).toHaveLength(2);
  expect(await r.controller.vault.readAsset(f.source.assetId!)).toBe(f.encoded);
  expect(f.requests.filter((item) => item.path.endsWith('/media/parts/0'))).toHaveLength(1);
});
