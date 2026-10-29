import { expect, test, type Page } from '@playwright/test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';

async function connect(page: Page) {
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByLabel('连接服务地址', { exact: true }).fill('http://127.0.0.1:4010');
  await page.getByLabel('暂停 AI 处理', { exact: true }).check();
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
  const panel = page.getByTestId('source-sync-panel');
  await expect(panel.getByRole('button', { name: '确认同步范围并保存授权', exact: true })).toBeEnabled();
  return panel;
}

test('syncs raw text and photo while AI is paused, recovers an accepted part and never calls a model', async ({
  page,
  request,
}, testInfo) => {
  const errors: string[] = [];
  const modelJobs: string[] = [];
  const uploads: string[] = [];
  const puts: { path: string; source: any; token: string }[] = [];
  let bookToken = '';
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (event) => {
    if (event.url().endsWith('/v1/jobs') && event.method() === 'POST') modelJobs.push(event.url());
    if (event.url().includes('/v1/source-uploads')) uploads.push(event.url());
    if (event.url().includes('/v1/book/')) uploads.push(`BOOK:${event.method()}:${event.url()}`);
    if (event.url().includes('/v1/book/')) bookToken = event.headers().authorization!;
    if (event.url().includes('/v1/evidence/') && event.method() === 'PUT')
      puts.push({ path: event.url(), source: event.postDataJSON(), token: event.headers().authorization! });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill('PRIVATE-SYNC-今天把薄荷留在窗边。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '亲手修改', exact: true }).click();
  await page.getByLabel('正文', { exact: true }).fill('PRIVATE-SYNC-书页手改版本，跨设备仍需我确认。');
  await page.getByRole('button', { name: '保存这一版', exact: true }).click();
  await expect(page.getByLabel('正文', { exact: true })).toBeHidden();
  const image = await (await request.get('http://127.0.0.1:4010/fixture/photo')).body();
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '相册补记', exact: true }).click();
  await (await choosing).setFiles({
    name: 'synthetic-private-photo.png',
    mimeType: 'image/png',
    buffer: image,
  });
  await expect(page.getByLabel('你的原始照片，仅自己可见')).toBeVisible();
  let panel = await connect(page);
  await panel.getByRole('button', { name: '符合条件时', exact: true }).click();
  await panel.getByLabel('同步书页修订历史', { exact: true }).check();
  await panel.getByLabel('素材仅在 Wi-Fi 下上传', { exact: true }).uncheck();
  await panel.getByRole('button', { name: '确认同步范围并保存授权', exact: true }).click();
  await expect(panel.getByTestId('source-sync-counts')).toHaveText('已上传 1 · 等待 0 · 需处理 0');
  expect(puts).toHaveLength(1);
  expect(puts[0]!.source.source.type).toBe('text');
  let lost = false;
  await page.route('**/source-uploads/*/parts/0', async (route) => {
    if (lost) return route.continue();
    lost = true;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort('failed');
  });
  await panel.getByLabel('同步原始照片', { exact: true }).check();
  await panel.getByRole('button', { name: '确认同步范围并保存授权', exact: true }).click();
  await expect(panel.getByTestId('source-sync-counts')).toHaveText('已上传 1 · 等待 1 · 需处理 0');
  await page.reload();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  panel = page.getByTestId('source-sync-panel');
  await panel.getByRole('button', { name: '现在按条件同步', exact: true }).click();
  await expect(panel.getByTestId('source-sync-counts')).toHaveText('已上传 2 · 等待 0 · 需处理 0');
  await expect
    .poll(async () => {
      const bookChanges = await request.get('http://127.0.0.1:4010/v1/book/changes?after=0', {
        headers: { Authorization: bookToken },
      });
      return (await bookChanges.json()).changes.length;
    })
    .toBe(1);
  expect(uploads.filter((url) => url.includes('/source-uploads/') && url.endsWith('/parts/0'))).toHaveLength(
    1,
  );
  expect(puts).toHaveLength(2);
  const photo = puts.find((item) => item.source.source.type === 'photo')!;
  const downloaded = await request.get(`${photo.path}/media`, { headers: { Authorization: photo.token } });
  expect(downloaded.ok()).toBe(true);
  const stored = await downloaded.json();
  expect(createHash('sha256').update(Buffer.from(stored.base64, 'base64')).digest('hex')).toBe(
    createHash('sha256').update(image).digest('hex'),
  );
  const exporting = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  const backup = JSON.parse(await readFile((await (await exporting).path())!, 'utf8'));
  expect(backup.library.settings.aiPaused).toBe(true);
  expect(backup.library.settings.sourceSyncGrant.disclosure.revision).toBe(
    backup.library.settings.sourceSyncGrant.storageRevision,
  );
  expect(backup.library.sourceOutbox[0].receipt.storageDisclosure.revision).toBe(
    backup.library.sourceOutbox[0].receipt.storageRevision,
  );
  expect(
    backup.library.sourceOutbox.filter((item: { status: string }) => item.status === 'uploaded'),
  ).toHaveLength(2);
  expect(backup.library.jobs).toEqual([]);
  expect(modelJobs).toEqual([]);
  await mkdir('.work', { recursive: true });
  await panel.getByText('素材先收好，再按条件同步', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `.work/source-sync-${testInfo.project.name}.png` });
  await panel.getByRole('button', { name: '暂停素材同步', exact: true }).click();
  await expect(panel.getByRole('button', { name: '继续素材同步', exact: true })).toBeVisible();
  await expect(page.getByLabel('暂停 AI 处理', { exact: true })).toBeChecked();
  expect(errors).toEqual([]);
});

test('blocks raw content when the storage disclosure changes after standing authorization', async ({
  page,
}) => {
  const sent: string[] = [];
  let changed = false;
  await page.route('**/storage/disclosure', async (route) => {
    const url = route.request().url().replace('http://localhost:4000', 'http://127.0.0.1:4010');
    const response = await route.fetch({ url });
    const body = await response.json();
    if (changed) body.revision = 'b'.repeat(64);
    await route.fulfill({ response, json: body });
  });
  page.on('request', (event) => {
    if (
      event.method() !== 'GET' &&
      (event.url().includes('/v1/source-uploads') || event.url().includes('/v1/evidence/'))
    )
      sent.push(event.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill('PRIVATE-SYNC-存储说明变更时不上传。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  const panel = await connect(page);
  await panel.getByLabel('素材仅在 Wi-Fi 下上传', { exact: true }).uncheck();
  await panel.getByRole('button', { name: '确认同步范围并保存授权', exact: true }).click();
  await expect(panel.getByRole('button', { name: '现在按条件同步', exact: true })).toBeEnabled();
  changed = true;
  await panel.getByRole('button', { name: '现在按条件同步', exact: true }).click();
  await expect(panel.getByTestId('source-sync-status')).toHaveText('存储说明已有变化，等待重新查看并授权。');
  // New authorization rechecks the displayed revision and refuses the stale form.
  await panel.getByRole('button', { name: '确认同步范围并保存授权', exact: true }).click();
  await expect(
    panel.getByText('素材存储说明已有变化，上传已等待。请重新查看并授权同步。', { exact: true }),
  ).toBeVisible();
  expect(sent).toEqual([]);
});

test('queues a new offline record durably and uploads on reconnection while AI stays paused', async ({
  page,
  context,
}) => {
  const sent: any[] = [];
  const jobs: string[] = [];
  page.on('request', (event) => {
    if (event.method() === 'PUT' && event.url().includes('/v1/evidence/')) sent.push(event.postDataJSON());
    if (event.method() === 'POST' && event.url().endsWith('/v1/jobs')) jobs.push(event.url());
  });
  await page.goto('/');
  let panel = await connect(page);
  await panel.getByRole('button', { name: '符合条件时', exact: true }).click();
  await panel.getByLabel('素材仅在 Wi-Fi 下上传', { exact: true }).uncheck();
  await panel.getByRole('button', { name: '确认同步范围并保存授权', exact: true }).click();
  await expect(panel.getByRole('button', { name: '现在按条件同步', exact: true })).toBeEnabled();
  await context.setOffline(true);
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill('PRIVATE-OFFLINE-SYNC-断网时留下的一句话。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  panel = page.getByTestId('source-sync-panel');
  await expect(panel.getByTestId('source-sync-counts')).toHaveText('已上传 0 · 等待 1 · 需处理 0');
  await expect(panel.getByText('以下为授权时保存的说明，联网后可刷新。', { exact: true })).toBeVisible();
  expect(sent).toEqual([]);
  await context.setOffline(false);
  await expect(panel.getByTestId('source-sync-counts')).toHaveText('已上传 1 · 等待 0 · 需处理 0');
  expect(sent).toHaveLength(1);
  expect(sent[0].source.text).toBe('PRIVATE-OFFLINE-SYNC-断网时留下的一句话。');
  await expect(page.getByLabel('暂停 AI 处理', { exact: true })).toBeChecked();
  expect(jobs).toEqual([]);
});

test('reviews conflicting originals without overwriting a locked page and deliberately keeps both', async ({
  page,
  request,
}, testInfo) => {
  const errors: string[] = [];
  const jobs: string[] = [];
  let authorization = '';
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (event) => {
    if (event.url() === 'http://127.0.0.1:4010/v1/storage/disclosure')
      authorization = event.headers().authorization!;
    if (event.method() === 'POST' && event.url().endsWith('/v1/jobs')) jobs.push(event.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill('本机原话：把薄荷搬到窗边。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '亲手修改', exact: true }).click();
  await page.getByLabel('正文', { exact: true }).fill('这句手改正文必须保留。');
  await page.getByRole('button', { name: '保存这一版', exact: true }).click();
  await expect(page.getByLabel('正文', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '锁定', exact: true }).click();
  const panel = await connect(page);
  const exporting = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  const backup = JSON.parse(await readFile((await (await exporting).path())!, 'utf8'));
  expect(authorization).toBeTruthy();
  const headers = { Authorization: authorization };
  const disclosure = await (
    await request.get('http://127.0.0.1:4010/v1/storage/disclosure', { headers })
  ).json();
  const remote = { ...backup.library.evidence[0], text: '服务端原话：今天在阳台种薄荷。' };
  const seeded = await request.put(`http://127.0.0.1:4010/v1/evidence/${remote.id}`, {
    headers,
    data: { source: remote, authorizedStorage: disclosure.revision },
  });
  expect(seeded.ok()).toBe(true);
  await panel.getByRole('button', { name: '上传并取回', exact: true }).click();
  await panel.getByLabel('素材仅在 Wi-Fi 下上传', { exact: true }).uncheck();
  await panel.getByRole('button', { name: '确认同步范围并保存授权', exact: true }).click();
  await panel.getByRole('button', { name: '现在按条件同步', exact: true }).click();
  const conflict = panel.getByTestId('source-conflict');
  await expect(conflict.getByTestId('source-conflict-resolution')).toHaveText('待你决定');
  await conflict.getByRole('button', { name: '查看双方材料', exact: true }).click();
  await expect(conflict.getByText('本机原话：把薄荷搬到窗边。', { exact: true })).toBeVisible();
  await expect(conflict.getByText(remote.text, { exact: true })).toBeVisible();
  await conflict.getByRole('button', { name: '保留本机，暂不合并', exact: true }).click();
  await expect(conflict.getByTestId('source-conflict-resolution')).toContainText('已选择保留本机');
  await page.reload();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await conflict.getByRole('button', { name: '查看双方材料', exact: true }).click();
  await conflict.getByRole('button', { name: '保留两份，另存服务端副本', exact: true }).click();
  await expect(conflict.getByTestId('source-conflict-resolution')).toContainText('已另存服务端副本');
  await mkdir('.work', { recursive: true });
  await conflict.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `.work/source-review-${testInfo.project.name}.png` });
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByText('这句手改正文必须保留。', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '亲手修改', exact: true })).toBeDisabled();
  expect(jobs).toEqual([]);
  expect(errors).toEqual([]);
});

test('resumes a checked original download after reload and records its replica without uploading it back', async ({
  page,
  request,
}) => {
  let authorization = '';
  const jobs: string[] = [];
  const parts: string[] = [];
  const evidencePuts: string[] = [];
  page.on('request', (event) => {
    if (event.url() === 'http://127.0.0.1:4010/v1/storage/disclosure')
      authorization = event.headers().authorization!;
    if (event.url().includes('/media/parts/')) parts.push(new URL(event.url()).pathname);
    if (event.method() === 'POST' && event.url().endsWith('/v1/jobs')) jobs.push(event.url());
    if (event.method() === 'PUT' && event.url().includes('/v1/evidence/')) evidencePuts.push(event.url());
  });
  await page.goto('/');
  let panel = await connect(page);
  const headers = { Authorization: authorization };
  const disclosure = await (
    await request.get('http://127.0.0.1:4010/v1/storage/disclosure', { headers })
  ).json();
  const encoded = PNG.sync
    .write({ width: 320, height: 320, data: randomBytes(320 * 320 * 4) } as PNG)
    .toString('base64');
  const source = {
    id: randomUUID(),
    assetId: randomUUID(),
    type: 'photo',
    text: '另一台设备留下的原始照片',
    mimeType: 'image/png',
    occurredOn: '2026-10-26',
    capturedAt: '2026-10-26T12:00:00Z',
    importedAt: '2026-10-26T12:00:00Z',
    timezone: 'Asia/Shanghai',
    dateSource: 'device',
    revision: 1,
  };
  const checksum = createHash('sha256').update(encoded).digest('hex');
  expect(
    (
      await request.post('http://127.0.0.1:4010/v1/source-uploads', {
        headers,
        data: {
          authorizedStorage: disclosure.revision,
          upload: {
            id: source.assetId,
            evidenceId: source.id,
            mimeType: source.mimeType,
            encodedLength: encoded.length,
            checksum,
          },
        },
      })
    ).ok(),
  ).toBe(true);
  for (let index = 0; index < Math.ceil(encoded.length / 262144); index++)
    expect(
      (
        await request.put(`http://127.0.0.1:4010/v1/source-uploads/${source.assetId}/parts/${index}`, {
          headers,
          data: {
            base64: encoded.slice(index * 262144, (index + 1) * 262144),
            authorizedStorage: disclosure.revision,
          },
        })
      ).ok(),
    ).toBe(true);
  expect(
    (
      await request.post(`http://127.0.0.1:4010/v1/source-uploads/${source.assetId}/complete`, {
        headers,
        data: { authorizedStorage: disclosure.revision },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.put(`http://127.0.0.1:4010/v1/evidence/${source.id}`, {
        headers,
        data: { source, assetChecksum: checksum, authorizedStorage: disclosure.revision },
      })
    ).ok(),
  ).toBe(true);
  let lost = false;
  await page.route('**/media/parts/1?*', async (route) => {
    if (lost) return route.continue();
    lost = true;
    await route.abort('failed');
  });
  await panel.getByRole('button', { name: '上传并取回', exact: true }).click();
  await panel.getByLabel('同步原始照片', { exact: true }).check();
  await panel.getByLabel('素材仅在 Wi-Fi 下上传', { exact: true }).uncheck();
  await panel.getByRole('button', { name: '确认同步范围并保存授权', exact: true }).click();
  await panel.getByRole('button', { name: '现在按条件同步', exact: true }).click();
  await expect(panel.getByTestId('source-pull-counts')).toHaveText('已取回 0 · 下载中 1 · 待核对 0');
  await expect.poll(() => lost).toBe(true);
  await expect(panel.getByRole('button', { name: '现在按条件同步', exact: true })).toBeEnabled();
  await page.reload();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  panel = page.getByTestId('source-sync-panel');
  await panel.getByRole('button', { name: '现在按条件同步', exact: true }).click();
  await expect(panel.getByTestId('source-pull-counts')).toHaveText('已取回 1 · 下载中 0 · 待核对 0');
  const exporting = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  const backup = JSON.parse(await readFile((await (await exporting).path())!, 'utf8'));
  expect(backup.library.evidence[0]).toEqual(source);
  expect(backup.assets[0].base64).toBe(encoded);
  expect(backup.library.sourceDownloads).toEqual([]);
  expect(backup.library.jobs).toEqual([]);
  expect(parts.filter((item) => item.endsWith('/parts/0'))).toHaveLength(1);
  expect(evidencePuts).toEqual([]);
  expect(jobs).toEqual([]);
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByLabel('你的原始照片，仅自己可见')).toBeVisible();
});
