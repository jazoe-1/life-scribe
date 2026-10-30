import { openSettings } from './navigation';
import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';
import { unzipSync } from 'fflate';

const privateWords = '与张小明在星河科技见面，电话13800138000。';
async function prepare(page: import('@playwright/test').Page, photo = false) {
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill(privateWords);
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  if (photo) {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '书', exact: true }).click();
    await page.getByRole('button', { name: '相册补记', exact: true }).click();
    await (await chooser).setFiles({
      name: 'private-person-photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    await expect(page.getByLabel('你的原始照片，仅自己可见')).toBeVisible();
  }
  await openSettings(page);
  await page.getByLabel('连接服务地址', { exact: true }).fill('http://127.0.0.1:4010');
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '寄出这一页', exact: true }).click();
  await expect(page.getByRole('heading', { name: '隐去工作台', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '无图纯文字页', exact: true }).click();
}
async function redact(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: '让 AI 准备脱敏副本', exact: true }).click();
  const confirm = page.getByRole('button', { name: '确认发送并脱敏', exact: true });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByText('当前版本已通过规则与模型检查，请继续亲自核对。', { exact: true })).toBeVisible(
    { timeout: 20000 },
  );
}
async function check(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: '检查我修改后的文字', exact: true }).click();
  const confirm = page.getByRole('button', { name: '确认发送并检查', exact: true });
  await expect(confirm).toBeEnabled();
  await confirm.click();
}

test('redacts a separate share, invalidates approval after edits and exports a real photo-free PNG with a working product QR', async ({
  page,
}, testInfo) => {
  const tasks: {
    evidence: { text: string }[];
    assets: unknown[];
    enrichments: unknown[];
    sourceDocument: { text: string };
  }[] = [];
  const estimates: string[] = [];
  const uploads: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(':4010/v1/jobs'))
      tasks.push(request.postDataJSON());
    if (request.url().endsWith(':4010/v1/estimate')) estimates.push(request.postData()!);
    if (request.url().includes('/v1/uploads')) uploads.push(request.url());
  });
  await prepare(page, true);
  await expect(page.getByRole('button', { name: 'L2 · 中度 · 已选', exact: true })).toBeVisible();
  await page.getByLabel('需要隐去的词（姓名、地点等，用逗号分开）', { exact: true }).fill('张小明，星河科技');
  await page.getByRole('button', { name: '让 AI 准备脱敏副本', exact: true }).click();
  const confirm = page.getByRole('button', { name: '确认发送并脱敏', exact: true });
  await expect(confirm).toBeEnabled();
  expect(tasks).toEqual([]);
  expect(estimates).toHaveLength(1);
  expect(estimates[0]).not.toContain('张小明');
  expect(estimates[0]).not.toContain('13800138000');
  expect(JSON.parse(estimates[0]!).purpose).toBe('share-redact');
  await confirm.click();
  await expect(page.getByLabel('分享标题', { exact: true })).toHaveValue('沿途的一页', { timeout: 20000 });
  await expect(
    page.getByText('当前版本已通过规则与模型检查，请继续亲自核对。', { exact: true }),
  ).toBeVisible();
  expect(tasks[0]!.evidence.every((source) => source.text === '')).toBe(true);
  expect(tasks[0]!.assets).toEqual([]);
  expect(tasks[0]!.enrichments).toEqual([]);
  expect(tasks[0]!.sourceDocument.text).toContain(privateWords);
  const preview = page.getByRole('button', { name: '预览纯文字分享卡', exact: true });
  await expect(preview).toBeDisabled();
  const review = page.getByLabel('我已核对自己与他人的隐私', { exact: true });
  await review.check();
  await expect(preview).toBeEnabled();
  await page.getByLabel('分享正文', { exact: true }).fill('请联系13800138000。');
  await expect(preview).toBeDisabled();
  await expect(review).not.toBeChecked();
  await check(page);
  await expect(page.getByText('当前版本还有需要修改的线索。', { exact: true })).toBeVisible({
    timeout: 20000,
  });
  await expect(review).toBeDisabled();
  await page.getByLabel('分享正文', { exact: true }).fill('一个温暖的季节，一位旅人想起了一段平静的时光。');
  await check(page);
  await expect(page.getByText('当前版本已通过规则与模型检查，请继续亲自核对。', { exact: true })).toBeVisible(
    { timeout: 20000 },
  );
  await review.check();
  await expect(preview).toBeEnabled();
  await preview.click();
  const card = page.getByTestId('share-card-preview');
  await expect(card).toBeVisible();
  expect(await card.textContent()).not.toMatch(/张小明|星河科技|13800138000|private-person-photo/);
  expect(await card.locator('image').count()).toBe(0);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '确认导出分享卡', exact: true }).click();
  const downloaded = await downloading;
  expect(downloaded.suggestedFilename()).toBe('life-scribe-share.png');
  const bytes = await readFile((await downloaded.path())!);
  const png = PNG.sync.read(bytes);
  expect(png.width).toBe(1080);
  const qr = jsQR(new Uint8ClampedArray(png.data), png.width, png.height, {
    inversionAttempts: 'dontInvert',
  });
  expect(qr?.data).toBe('life-scribe://open');
  expect(bytes.includes(Buffer.from('AI-Assistance\0privacy-redaction-or-review'))).toBe(true);
  expect(bytes.includes(Buffer.from('Fiction\0false'))).toBe(true);
  await mkdir('.work', { recursive: true });
  await writeFile(`.work/share-card-${testInfo.project.name}.png`, bytes);
  expect(uploads).toEqual([]);
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '移除这份分享副本', exact: true }).click();
  await page.getByRole('button', { name: '确认移除分享副本', exact: true }).click();
  await expect(page.getByRole('heading', { name: '移除分享副本', exact: true })).not.toBeVisible();
  await expect(page.getByText(privateWords, { exact: true })).toBeVisible();
  await expect(page.getByLabel('你的原始照片，仅自己可见')).toBeVisible();
});

test('keeps the fiction label in an L4 card and its PNG metadata', async ({ page }) => {
  await prepare(page);
  await page.getByRole('button', { name: 'L4 · 虚构化', exact: true }).click();
  await expect(page.getByRole('button', { name: 'L4 · 虚构化 · 已选', exact: true })).toBeVisible();
  await redact(page);
  await page.getByLabel('我已核对自己与他人的隐私', { exact: true }).check();
  await page.getByRole('button', { name: '预览纯文字分享卡', exact: true }).click();
  expect(await page.getByTestId('share-card-preview').textContent()).toContain('虚构 / AI 生成');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '确认导出分享卡', exact: true }).click();
  const bytes = await readFile((await (await downloading).path())!);
  expect(bytes.includes(Buffer.from('Fiction\0true'))).toBe(true);
});

test('exports a long checked share as a complete multi-card ZIP', async ({ page }) => {
  await prepare(page);
  await redact(page);
  await page
    .getByLabel('分享正文', { exact: true })
    .fill('一个温暖的季节，一位旅人想起了一段平静的时光。'.repeat(120));
  await check(page);
  await expect(page.getByText('当前版本已通过规则与模型检查，请继续亲自核对。', { exact: true })).toBeVisible(
    {
      timeout: 20000,
    },
  );
  await page.getByLabel('我已核对自己与他人的隐私', { exact: true }).check();
  await page.getByRole('button', { name: '预览纯文字分享卡', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '确认导出分享卡', exact: true }).click();
  const downloaded = await downloading;
  expect(downloaded.suggestedFilename()).toBe('life-scribe-share-cards.zip');
  const files = unzipSync(await readFile((await downloaded.path())!));
  const names = Object.keys(files).filter((name) => name.endsWith('.png'));
  expect(names.length).toBeGreaterThan(1);
  for (const name of names) expect(PNG.sync.read(Buffer.from(files[name]!)).width).toBe(1080);
});
