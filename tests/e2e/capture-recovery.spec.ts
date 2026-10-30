import { openSettings } from './navigation';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function library(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('life-scribe-private-v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction('vault', 'readonly');
    const get = <T>(id: string) =>
      new Promise<T>((resolve, reject) => {
        const request = tx.objectStore('vault').get(id);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const [key, envelope] = await Promise.all([
      get<CryptoKey>('__key'),
      get<{ iv: string; data: string }>('library'),
    ]);
    const decode = (value: string) => Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
    const text = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: decode(envelope.iv), additionalData: new TextEncoder().encode('library') },
      key,
      decode(envelope.data),
    );
    db.close();
    return JSON.parse(new TextDecoder().decode(text));
  });
}
async function backup(page: Page) {
  await openSettings(page);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  return JSON.parse(await readFile((await (await downloading).path())!, 'utf8'));
}

test('recovers actual durable recording fragments after reload, includes them in backup and keeps the original capture timestamp', async ({
  page,
}) => {
  const remote: string[] = [];
  page.on('request', (request) => {
    if (/\/v1\/(uploads|jobs)/.test(request.url())) remote.push(request.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '说几句', exact: true }).click();
  await page.getByRole('button', { name: '开始录音', exact: true }).click();
  await expect(page.getByRole('button', { name: '结束并保存', exact: true })).toBeVisible();
  await expect
    .poll(async () => (await library(page)).captureDrafts[0]?.chunks.length ?? 0)
    .toBeGreaterThan(0);
  const pending = (await library(page)).captureDrafts[0];
  expect((await library(page)).evidence).toEqual([]);
  await page.reload();
  await expect(page.getByRole('heading', { name: '还有 1 份素材待收好', exact: true })).toBeVisible();
  const before = await backup(page);
  expect(before.library.evidence).toEqual([]);
  expect(before.library.captureDrafts[0].id).toBe(pending.id);
  expect(before.library.captureDrafts[0].temporaryUri).toBeUndefined();
  expect(before.assets.length).toBeGreaterThan(0);
  const bytes = Buffer.from(before.assets[0].base64, 'base64');
  expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  await page.getByRole('button', { name: '试听待保存录音', exact: true }).click();
  await expect(page.getByRole('button', { name: '暂停待保存录音', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '暂停待保存录音', exact: true }).click();
  await page.getByRole('button', { name: '收进私书', exact: true }).click();
  await expect(page.getByTestId('pending-capture')).toBeHidden();
  const after = await backup(page);
  expect(after.library.captureDrafts).toEqual([]);
  expect(after.library.evidence).toHaveLength(1);
  expect(after.library.evidence[0]).toMatchObject({
    id: pending.id,
    capturedAt: pending.capturedAt,
    occurredOn: pending.occurredOn,
    captureRecovered: true,
  });
  expect(after.assets).toHaveLength(1);
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByRole('button', { name: '播放原录音', exact: true })).toBeEnabled();
  await page.reload();
  expect((await library(page)).evidence).toHaveLength(1);
  expect(remote).toEqual([]);
});

test('can discard a completed unfiled recording after reopening without leaving its fragment bytes', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const original = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
      original(handler, delay === 300000 ? 1200 : delay, ...args)) as typeof window.setTimeout;
  });
  await page.goto('/');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '说几句', exact: true }).click();
  await page.getByRole('button', { name: '开始录音', exact: true }).click();
  await expect(page.getByRole('button', { name: '收好这段录音', exact: true })).toBeVisible();
  const pending = (await library(page)).captureDrafts[0];
  await page.reload();
  await expect(page.getByTestId('pending-capture')).toBeVisible();
  await page.getByRole('button', { name: '放弃这份待收好素材', exact: true }).click();
  await expect(page.getByTestId('pending-capture')).toBeHidden();
  const restored = await library(page);
  expect(restored.evidence).toEqual([]);
  expect(restored.captureDrafts).toEqual([]);
  expect(restored.tombstones.some((item: { id: string }) => item.id === pending.id)).toBe(true);
  const leftovers = await page.evaluate(async (chunks: { assetId: string }[]) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('life-scribe-private-v1');
      request.onsuccess = () => resolve(request.result);
    });
    const keys = await new Promise<IDBValidKey[]>((resolve) => {
      const request = db.transaction('vault').objectStore('vault').getAllKeys();
      request.onsuccess = () => resolve(request.result);
    });
    db.close();
    return chunks.some((chunk) => keys.includes(`asset:${chunk.assetId}`));
  }, pending.chunks);
  expect(leftovers).toBe(false);
});

test('keeps a photographed image durable when filing fails and recovers it after reload', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (
        !sessionStorage.getItem('capture-fixture-failed') &&
        typeof key === 'string' &&
        key.startsWith('asset:') &&
        !key.endsWith('-0')
      ) {
        sessionStorage.setItem('capture-fixture-failed', 'true');
        throw new DOMException('fixture final-commit failure', 'QuotaExceededError');
      }
      return put.call(this, value, key);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '拍一张', exact: true }).click();
  const permission = page.getByRole('button', { name: '打开相机', exact: true });
  if (await permission.isVisible()) await permission.click({ timeout: 3000 }).catch(() => undefined);
  await expect(page.getByRole('button', { name: '拍下并收好', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '拍下并收好', exact: true }).click();
  await expect(page.getByRole('button', { name: '重试保存照片', exact: true })).toBeVisible();
  const pending = (await library(page)).captureDrafts[0];
  expect(pending.chunks).toHaveLength(1);
  await page.reload();
  await expect(page.getByLabel('待收好的本机照片', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '收进私书', exact: true }).click();
  await expect(page.getByLabel('你的原始照片，仅自己可见', { exact: true })).toBeVisible();
  expect((await library(page)).evidence[0].id).toBe(pending.id);
});
