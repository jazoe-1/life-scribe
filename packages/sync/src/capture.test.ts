import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createVault } from '@life/platform';
import { BookController } from './index';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function book(name = `capture-${crypto.randomUUID()}`) {
  const vault = await createVault(name);
  const controller = new BookController(vault);
  await controller.initialize();
  return { controller, vault, name };
}
const voice = { type: 'voice' as const, mimeType: 'audio/webm' as const, originalName: 'voice-note' };

it('recovers padded base64 fragments in order and promotes once while preserving capture time', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-25T20:00:00Z'));
  const { controller, name } = await book();
  const id = await controller.beginCapture(voice);
  await controller.appendCaptureChunk(id, 0, 'YQ==', 1000);
  await controller.appendCaptureChunk(id, 1, 'YmM=', 2000);
  const original = controller.snapshot().captureDrafts[0]!;
  vi.setSystemTime(new Date('2026-10-26T20:00:00Z'));
  const reopened = await book(name);
  expect(reopened.controller.snapshot().captureDrafts[0]).toMatchObject({
    status: 'interrupted',
    recovered: true,
  });
  expect((await reopened.controller.readCapture(id)).base64).toBe('YWJj');
  await reopened.controller.promoteCapture(id);
  await reopened.controller.promoteCapture(id);
  const library = reopened.controller.snapshot();
  expect(library.evidence).toHaveLength(1);
  expect(library.evidence[0]).toMatchObject({
    id,
    capturedAt: original.capturedAt,
    occurredOn: original.occurredOn,
    importedAt: '2026-10-26T20:00:00.000Z',
    captureRecovered: true,
  });
  expect(library.captureDrafts).toEqual([]);
  expect(await reopened.vault.readAsset(original.chunks[0]!.assetId)).toBeNull();
  expect(await reopened.vault.readAsset(original.assetId)).toBe('YWJj');
});

it('keeps all durable fragments when promotion transaction fails, without writing an orphan final asset', async () => {
  const { controller, vault } = await book();
  const id = await controller.beginCapture(voice);
  await controller.appendCaptureChunk(id, 0, 'YWJj', 1000);
  await controller.finishCapture(id, 1000);
  const draft = controller.snapshot().captureDrafts[0]!;
  const put = IDBObjectStore.prototype.put;
  const failing = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    if (key === 'library') throw new DOMException('fixture quota', 'QuotaExceededError');
    return put.call(this, value, key);
  });
  await expect(controller.promoteCapture(id)).rejects.toThrow('fixture quota');
  failing.mockRestore();
  expect(controller.snapshot().evidence).toEqual([]);
  expect(await vault.readAsset(draft.assetId)).toBeNull();
  expect(await vault.readAsset(draft.chunks[0]!.assetId)).toBe('YWJj');
  await controller.promoteCapture(id);
  expect(controller.snapshot().evidence).toHaveLength(1);
});

it('does not count a fragment as durable before its encrypted transaction commits, and can retry the same index', async () => {
  const { controller, vault } = await book();
  const id = await controller.beginCapture(voice);
  const commit = vi.spyOn(vault, 'commit').mockRejectedValueOnce(new Error('fixture storage failure'));
  await expect(controller.appendCaptureChunk(id, 0, 'YWJj', 1000)).rejects.toThrow('fixture storage failure');
  expect(controller.snapshot().captureDrafts[0]?.chunks).toEqual([]);
  commit.mockRestore();
  await controller.appendCaptureChunk(id, 0, 'YWJj', 1000);
  await controller.appendCaptureChunk(id, 0, 'YWJj', 1000);
  expect(controller.snapshot().captureDrafts[0]?.chunks).toHaveLength(1);
  await expect(controller.appendCaptureChunk(id, 0, 'ZGVm', 1000)).rejects.toThrow('CAPTURE_CHUNK_CONFLICT');
});

for (const operation of ['discard', 'clear'] as const)
  it(`${operation} removes a fragment whose write was queued before deletion`, async () => {
    const { controller, vault } = await book();
    const id = await controller.beginCapture(voice);
    let release!: () => void;
    let entered = false;
    let stagedAsset: string | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = vault.commit.bind(vault);
    vi.spyOn(vault, 'commit').mockImplementation(async (...args) => {
      entered = true;
      stagedAsset ??= args[1]?.[0]?.id;
      await gate;
      await original(...args);
    });
    const appending = controller.appendCaptureChunk(id, 0, 'YWJj', 1000);
    await vi.waitFor(() => expect(entered).toBe(true));
    const removing = operation === 'discard' ? controller.discardCapture(id) : controller.clearBook();
    release();
    await appending;
    await removing;
    expect(controller.snapshot().captureDrafts).toEqual([]);
    expect((await controller.vault.load())?.captureDrafts).toEqual([]);
    expect(stagedAsset).toBeDefined();
    expect(await vault.readAsset(stagedAsset!)).toBeNull();
    await expect(controller.appendCaptureChunk(id, 1, 'ZGVm', 2000)).rejects.toThrow('CAPTURE_REMOVED');
    expect(controller.snapshot().tombstones.some((item) => item.id === id)).toBe(true);
  });

it('backs up pending bytes and strips imported temporary paths without opening external resources', async () => {
  const { controller } = await book();
  const id = await controller.beginCapture({ ...voice, temporaryUri: 'file:///private-cache/voice.m4a' });
  await controller.appendCaptureChunk(id, 0, 'YWJj', 1000);
  await controller.finishCapture(id, 1000);
  const exported = await controller.exportJson();
  expect(exported).not.toContain('file:///private-cache');
  const forged = JSON.parse(exported);
  forged.library.captureDrafts[0].temporaryUri = 'https://outside.invalid/private-file';
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const imported = await book();
  await imported.controller.importJson(JSON.stringify(forged));
  const reopened = await book(imported.name);
  expect(fetch).not.toHaveBeenCalled();
  expect(reopened.controller.snapshot().evidence).toEqual([]);
  expect(reopened.controller.snapshot().captureDrafts[0]?.temporaryUri).toBeUndefined();
  expect((await reopened.controller.readCapture(id)).base64).toBe('YWJj');
  await reopened.controller.promoteCapture(id);
  expect(reopened.controller.snapshot().evidence).toHaveLength(1);
});

it('rejects damaged pending-media backups and refuses to overwrite an existing unfiled capture', async () => {
  const { controller } = await book();
  const id = await controller.beginCapture(voice);
  await expect(controller.exportJson()).rejects.toThrow('BACKUP_PENDING_CAPTURE');
  await controller.appendCaptureChunk(id, 0, 'YWJj', 1000);
  await controller.finishCapture(id, 1000);
  const backup = JSON.parse(await controller.exportJson());
  backup.assets[0].base64 = 'ZGVm';
  const target = await book();
  await expect(target.controller.importJson(JSON.stringify(backup))).rejects.toThrow('BACKUP_MEDIA_MISSING');
  expect(target.controller.snapshot().captureDrafts).toEqual([]);
  await expect(controller.importJson(await controller.exportJson())).rejects.toThrow(
    'IMPORT_REQUIRES_EMPTY_BOOK',
  );
});
