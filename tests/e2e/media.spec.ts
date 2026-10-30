import { openSettings } from './navigation';
import { expect, test } from '@playwright/test';

test('one camera shutter commits a private photo without a second confirmation', async ({ page }) => {
  const uploads: string[] = [];
  page.on('request', (request) => {
    if (/\/v1\/(uploads|jobs)/.test(request.url())) uploads.push(request.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '拍一张', exact: true }).click();
  const permission = page.getByRole('button', { name: '打开相机', exact: true });
  if (await permission.isVisible()) await permission.click({ timeout: 3000 }).catch(() => undefined);
  const shutter = page.getByRole('button', { name: '拍下并收好', exact: true });
  await expect(shutter).toBeEnabled();
  await shutter.click();
  await expect(page.getByRole('heading', { name: '记下这一刻', exact: true })).not.toBeVisible();
  await expect(page.getByRole('alert')).toContainText('照片已收进私书');
  await expect(page.getByLabel('你的原始照片，仅自己可见')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('你的原始照片，仅自己可见')).toBeVisible();
  expect(uploads).toEqual([]);
});

async function connectFixture(page: import('@playwright/test').Page) {
  await openSettings(page);
  await page.getByLabel('连接服务地址', { exact: true }).fill('http://127.0.0.1:4010');
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
  await page.getByRole('button', { name: '书', exact: true }).click();
}

test('reopening while the server is working recovers the same task without resubmission', async ({
  page,
}) => {
  const submitted: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith(':4010/v1/jobs') && request.method() === 'POST')
      submitted.push(request.postDataJSON().id);
  });
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill('重开恢复验收：今天沿着河边走回家。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  await connectFixture(page);
  await page.getByRole('button', { name: '整理这一页', exact: true }).click();
  const dispatched = page.waitForResponse(
    (response) =>
      response.url().endsWith(':4010/v1/jobs') && response.request().method() === 'POST' && response.ok(),
  );
  await page.getByRole('button', { name: '确认整理文字', exact: true }).click();
  await dispatched;
  await page.reload();
  // The four-tab shell reopens on Echo, where the recovered page is shown as
  // an opening card. Switch to Book before asserting the full page heading.
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByRole('heading', { name: '被收好的一天', exact: true })).toBeVisible({
    timeout: 20000,
  });
  await expect(page.getByText('重开恢复验收：今天沿着河边走回家。', { exact: true })).toBeVisible();
  expect(submitted).toHaveLength(1);
  await page.reload();
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByRole('heading', { name: '被收好的一天', exact: true })).toBeVisible();
  expect(submitted).toHaveLength(1);
});

test('explicit photo consent runs the upload and model protocol and preserves its citations', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const uploaded: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes(':4010/v1/uploads')) uploaded.push(request.url());
  });
  const image = await (await request.get('http://127.0.0.1:4010/fixture/photo')).body();
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '相册补记', exact: true }).click();
  await (await choosing).setFiles({ name: 'synthetic-test-photo.png', mimeType: 'image/png', buffer: image });
  await expect(page.getByLabel('你的原始照片，仅自己可见')).toBeVisible();
  await connectFixture(page);
  await page.getByRole('button', { name: '整理这一页', exact: true }).click();
  await expect(page.getByLabel('允许模型读取照片', { exact: true })).not.toBeChecked();
  expect(uploaded).toEqual([]);
  await page.getByLabel('允许模型读取照片', { exact: true }).check();
  await page.getByRole('button', { name: '确认上传并整理', exact: true }).click();
  await expect(page.getByRole('heading', { name: '被收好的一天', exact: true })).toBeVisible({
    timeout: 20000,
  });
  await expect(page.getByText('你留下一张浅绿色的照片。', { exact: true })).toBeVisible();
  expect(uploaded.some((url) => url.endsWith('/complete'))).toBe(true);
  await page.getByRole('button', { name: '查看这句话的原始依据', exact: true }).click();
  await expect(page.getByText('画面中有一片浅绿色。', { exact: true })).toBeVisible();
  await expect(page.getByText(/机器看图 · vision-protocol-fixture/)).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.reload();
  await expect(page.getByText('你留下一张浅绿色的照片。', { exact: true })).toBeVisible();
});

test('browser-recorded audio can be authorized, uploaded and transcribed through the protocol', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '说几句', exact: true }).click();
  await page.getByRole('button', { name: '开始录音', exact: true }).click();
  await expect(page.getByRole('button', { name: '结束并保存', exact: true })).toBeVisible();
  await page.waitForTimeout(1300);
  await page.getByRole('button', { name: '结束并保存', exact: true }).click();
  await expect(page.getByRole('button', { name: '播放原录音', exact: true })).toBeEnabled();
  await connectFixture(page);
  await page.getByRole('button', { name: '整理这一页', exact: true }).click();
  await page.getByLabel('允许模型转写录音', { exact: true }).check();
  await page.getByRole('button', { name: '确认上传并整理', exact: true }).click();
  await expect(page.getByRole('heading', { name: '被收好的一天', exact: true })).toBeVisible({
    timeout: 20000,
  });
  await expect(page.getByText('这是一段协议测试录音的转写。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '原始依据', exact: true }).click();
  await expect(page.getByText(/机器转写 · asr-protocol-fixture/)).toBeVisible();
  await expect(page.getByRole('button', { name: '播放原录音', exact: true }).last()).toBeEnabled();
});
