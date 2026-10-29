import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { emptyLibrary } from '@life/core';
import { createVault } from './index';

it('persists encrypted evidence and media across reopening without storing source text in plaintext', async () => {
  const name = `vault-test-${crypto.randomUUID()}`;
  const vault = await createVault(name);
  const library = emptyLibrary();
  library.settings.bookTitle = '独一无二的私人标题';
  await vault.save(library);
  await vault.putAsset('image-1', 'private-photo-content');
  const restored = await createVault(name);
  expect((await restored.load())?.settings.bookTitle).toBe(library.settings.bookTitle);
  expect(await restored.readAsset('image-1')).toBe('private-photo-content');
  const raw = await new Promise<unknown>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => {
      const get = request.result.transaction('vault').objectStore('vault').get('library');
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    };
  });
  expect(JSON.stringify(raw)).not.toContain(library.settings.bookTitle);
  await restored.removeAsset('image-1');
  expect(await restored.readAsset('image-1')).toBeNull();
});

it('rolls back both media writes and media removal when the library transaction cannot commit', async () => {
  const vault = await createVault(`atomic-vault-${crypto.randomUUID()}`);
  const original = emptyLibrary();
  original.settings.bookTitle = '原来的书';
  await vault.save(original);
  await vault.putAsset('keep', 'previous-private-media');
  await vault.setSecret('pending-device', 'keep-private-pending');
  const next = emptyLibrary();
  next.settings.bookTitle = '尚未提交的新书';
  const originalPut = IDBObjectStore.prototype.put;
  const failing = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    if (key === 'library') throw new DOMException('simulated quota exhaustion', 'QuotaExceededError');
    return originalPut.call(this, value, key);
  });
  try {
    await expect(vault.commit(next, [{ id: 'new', base64: 'new-private-media' }])).rejects.toThrow(
      'simulated quota',
    );
    await expect(vault.commit(next, [], ['keep'])).rejects.toThrow('simulated quota');
    await expect(
      vault.commit(next, [], [], original, [
        { name: 'connection-token-test', value: 'new-private-device-token' },
        { name: 'pending-device', value: null },
      ]),
    ).rejects.toThrow('simulated quota');
  } finally {
    failing.mockRestore();
  }
  expect(await vault.readAsset('new')).toBeNull();
  expect(await vault.readAsset('keep')).toBe('previous-private-media');
  expect(await vault.getSecret('connection-token-test')).toBeNull();
  expect(await vault.getSecret('pending-device')).toBe('keep-private-pending');
  expect((await vault.load())?.settings.bookTitle).toBe(original.settings.bookTitle);
});

it('rejects stale snapshots without writing orphan media or deleting newer media', async () => {
  const name = `competing-vault-${crypto.randomUUID()}`;
  const first = await createVault(name);
  await first.save(emptyLibrary());
  await first.putAsset('keep', 'private-original');
  const second = await createVault(name);
  const stale = (await second.load())!;
  const current = (await first.load())!;
  await first.save(
    { ...current, settings: { ...current.settings, bookTitle: 'newer human title' } },
    current,
  );
  await expect(
    second.commit(stale, [{ id: 'orphan', base64: 'private-unused' }], ['keep'], stale),
  ).rejects.toThrow('VAULT_WRITE_CONFLICT');
  expect(await first.readAsset('orphan')).toBeNull();
  expect(await first.readAsset('keep')).toBe('private-original');
  expect((await first.load())?.settings.bookTitle).toBe('newer human title');
});

it('creates one durable encrypted secret across competing first launches', async () => {
  const name = `first-secret-${crypto.randomUUID()}`;
  const [first, second] = await Promise.all([createVault(name), createVault(name)]);
  const values = await Promise.all([
    first.getOrCreateSecret('installation-token', 'first-private-proposal'),
    second.getOrCreateSecret('installation-token', 'second-private-proposal'),
  ]);
  expect(values[0]).toBe(values[1]);
  expect(await (await createVault(name)).getSecret('installation-token')).toBe(values[0]);
});
