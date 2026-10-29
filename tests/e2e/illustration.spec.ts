import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';
import { unzipSync, strFromU8 } from 'fflate';

test('creates a private illustration and exports a separately checked image-only share without source photos', async ({
  page,
}, testInfo) => {
  const tasks: Record<string, unknown>[] = [];
  const estimates: string[] = [];
  const uploads: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(':4010/v1/jobs'))
      tasks.push(request.postDataJSON());
    if (request.url().endsWith(':4010/v1/estimate')) estimates.push(request.postData()!);
    if (request.url().includes('/v1/uploads')) uploads.push(request.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill('我在窗边留下一盆薄荷，今天又想起海边。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByLabel('连接服务地址', { exact: true }).fill('http://127.0.0.1:4010');
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '显影插图', exact: true }).click();
  await page.getByRole('button', { name: '胶片感', exact: true }).click();
  await page.getByRole('button', { name: '查看显影费用', exact: true }).click();
  await expect(page.getByRole('button', { name: '确认发送并显影', exact: true })).toBeEnabled();
  expect(tasks).toHaveLength(0);
  expect(estimates[0]).not.toContain('薄荷');
  await page.getByRole('button', { name: '确认发送并显影', exact: true }).click();
  await expect(page.getByTestId('generated-illustration').last()).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: '我已核对，选用这张图', exact: true }).last().click();
  await expect(page.getByRole('button', { name: '取消选用这张图', exact: true }).last()).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.getByTestId('generated-illustration')).toBeVisible();
  expect(tasks[0]).toMatchObject({
    kind: 'illustration',
    style: 'film',
    assets: [],
    enrichments: [],
    mediaConsent: { photos: false, audio: false },
  });
  expect(
    (tasks[0]!.evidence as { text: string; assetId?: string }[]).every(
      (source) => !source.text && !source.assetId,
    ),
  ).toBe(true);

  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByRole('button', { name: '制作 PDF / EPUB', exact: true }).click();
  await expect(page.getByLabel('包含原始照片', { exact: true })).not.toBeChecked();
  const bookDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 EPUB', exact: true }).click();
  const epub = unzipSync(await readFile((await (await bookDownload).path())!));
  expect(PNG.sync.read(Buffer.from(epub['EPUB/images/illustration-1.png']!)).width).toBe(512);
  expect(strFromU8(epub['EPUB/chapter-1.xhtml']!)).toContain('显影 · AI 插画 / 非实拍 · 胶片感');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '书', exact: true }).click();

  await page.getByRole('button', { name: '寄出这一页', exact: true }).click();
  await expect(page.getByRole('button', { name: 'AI 插画页 · 已选', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '让 AI 准备脱敏副本', exact: true }).click();
  await expect(page.getByRole('button', { name: '确认发送并脱敏', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '确认发送并脱敏', exact: true }).click();
  await expect(page.getByText('当前版本已通过规则与模型检查，请继续亲自核对。', { exact: true })).toBeVisible(
    { timeout: 20000 },
  );
  await page.getByLabel('我已核对自己与他人的隐私', { exact: true }).check();
  await page.getByRole('button', { name: '为当前分享生成插画', exact: true }).click();
  await page.getByRole('button', { name: '查看显影费用', exact: true }).click();
  await expect(page.getByRole('button', { name: '确认发送并显影', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '确认发送并显影', exact: true }).click();
  await expect(page.getByTestId('generated-illustration').last()).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: '我已核对，选用这张图', exact: true }).last().click();
  await expect(page.getByRole('button', { name: '取消选用这张图', exact: true }).last()).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  const illustratedPreview = page.getByRole('button', { name: '预览插画分享卡', exact: true });
  await expect(illustratedPreview).toBeEnabled();
  await illustratedPreview.click();
  const illustratedCard = page.getByTestId('share-card-preview');
  await expect(illustratedCard).toContainText('沿途的一页');
  await expect(illustratedCard.locator('image')).toHaveCount(1);
  const illustratedDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '确认导出分享卡', exact: true }).click();
  const illustratedBytes = await readFile((await (await illustratedDownload).path())!);
  expect(PNG.sync.read(illustratedBytes).width).toBe(1080);
  expect(illustratedBytes.includes(Buffer.from('AI-Illustration\0true'))).toBe(true);
  await mkdir('.work', { recursive: true });
  await writeFile(`.work/illustrated-page-${testInfo.project.name}.png`, illustratedBytes);
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '纯意象图', exact: true }).click();
  const preview = page.getByRole('button', { name: '预览纯意象分享卡', exact: true });
  await expect(preview).toBeEnabled();
  await preview.click();
  const card = page.getByTestId('share-card-preview');
  await expect(card.locator('image')).toHaveCount(1);
  await expect(card).not.toContainText('沿途的一页');
  await expect(card).toContainText('AI 插画 / 非实拍');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '确认导出分享卡', exact: true }).click();
  const downloaded = await downloading;
  const bytes = await readFile((await downloaded.path())!);
  const png = PNG.sync.read(bytes);
  const qr = jsQR(new Uint8ClampedArray(png.data), png.width, png.height, {
    inversionAttempts: 'dontInvert',
  });
  expect(qr?.data).toBe('life-scribe://open');
  expect(bytes.includes(Buffer.from('AI-Illustration\0true'))).toBe(true);
  const plantPixel = (350 * png.width + 540) * 4;
  expect(Array.from(png.data.subarray(plantPixel, plantPixel + 3))).toEqual([132, 171, 122]);
  await mkdir('.work', { recursive: true });
  await writeFile(`.work/illustration-share-${testInfo.project.name}.png`, bytes);
  expect(uploads).toEqual([]);
});
