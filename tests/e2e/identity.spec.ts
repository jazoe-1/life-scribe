import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';

const previewBaseURL = `http://127.0.0.1:${process.env.PREVIEW_PORT ?? 8082}`;

async function connect(page: Page, label: string) {
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByLabel('连接服务地址', { exact: true }).fill('http://127.0.0.1:4010');
  await page.getByLabel('暂停 AI 处理', { exact: true }).check();
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
  const panel = page.getByTestId('device-panel');
  await expect(panel.getByRole('button', { name: '为这份私书启用设备管理', exact: true })).toBeVisible();
  await panel.getByLabel('这台设备的名字', { exact: true }).fill(label);
  return panel;
}
async function root(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page
    .getByLabel('想留下的话', { exact: true })
    .fill('PRIVATE-ACCOUNT-窗边的薄荷在自己的设备间接着写。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  const panel = await connect(page, '我的电脑');
  await panel.getByRole('button', { name: '为这份私书启用设备管理', exact: true }).click();
  await expect(panel.getByTestId('account-connection-status')).toHaveText('已启用独立设备凭据');
  const source = page.getByTestId('source-sync-panel');
  await expect(source.getByRole('button', { name: '确认同步范围并保存授权', exact: true })).toBeEnabled();
  await source.getByLabel('素材仅在 Wi-Fi 下上传', { exact: true }).uncheck();
  await source.getByRole('button', { name: '确认同步范围并保存授权', exact: true }).click();
  await source.getByRole('button', { name: '现在按条件同步', exact: true }).click();
  await expect(source.getByTestId('source-sync-counts')).toHaveText('已上传 1 · 等待 0 · 需处理 0');
  return panel;
}
async function takeSources(page: Page) {
  const source = page.getByTestId('source-sync-panel');
  await expect(source.getByRole('button', { name: '确认同步范围并保存授权', exact: true })).toBeEnabled();
  await source.getByRole('button', { name: '上传并取回', exact: true }).click();
  await source.getByLabel('素材仅在 Wi-Fi 下上传', { exact: true }).uncheck();
  await source.getByRole('button', { name: '确认同步范围并保存授权', exact: true }).click();
  await source.getByRole('button', { name: '现在按条件同步', exact: true }).click();
  await expect(source.getByTestId('source-pull-counts')).toHaveText('已取回 1 · 下载中 0 · 待核对 0');
}
async function backup(page: Page) {
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  return JSON.parse(await readFile((await (await downloading).path())!, 'utf8'));
}

test('pairs two independent vaults with a matching code, then revokes access without erasing offline originals', async ({
  page,
  browser,
}, testInfo) => {
  const errors: string[] = [];
  const jobs: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/v1/jobs')) jobs.push(request.url());
  });
  const panel = await root(page);
  await panel.getByRole('button', { name: '生成一次性配对码', exact: true }).click();
  const code = await panel.getByLabel('一次性配对码', { exact: true }).inputValue();
  const other = await browser.newContext({
    baseURL: previewBaseURL,
    viewport:
      testInfo.project.name === 'mobile-web' ? { width: 412, height: 915 } : { width: 1440, height: 1000 },
  });
  try {
    const phone = await other.newPage();
    phone.on('pageerror', (error) => errors.push(error.message));
    phone.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/v1/jobs')) jobs.push(request.url());
    });
    await phone.goto('/');
    const receiving = await connect(phone, '我的新设备');
    await receiving.getByRole('button', { name: '连接已有私书', exact: true }).click();
    await receiving.getByLabel('从旧设备取得的配对码', { exact: true }).fill(code);
    await receiving.getByRole('button', { name: '请求连接这份私书', exact: true }).click();
    const verification = await receiving.getByTestId('new-device-verification-code').innerText();
    await panel.getByRole('button', { name: '刷新设备与配对请求', exact: true }).click();
    const request = panel.getByTestId('device-pair-request');
    await expect(request.getByTestId('device-verification-code')).toHaveText(verification);
    await expect(request.getByRole('button', { name: '允许这台设备', exact: true })).toBeDisabled();
    await request.getByLabel('我已核对新设备上的六位校验码', { exact: true }).check();
    await request.getByRole('button', { name: '允许这台设备', exact: true }).click();
    await receiving.getByRole('button', { name: '检查配对结果', exact: true }).click();
    await expect(receiving.getByTestId('account-connection-status')).toHaveText('已启用独立设备凭据');
    await expect(receiving.getByTestId('account-device')).toHaveCount(2);
    await takeSources(phone);
    const exported = await backup(phone);
    expect(exported.library.evidence[0].text).toContain('PRIVATE-ACCOUNT-');
    expect(JSON.stringify(exported)).not.toMatch(/lsd1\.|lsi1\.|lsr1\./);
    await phone.reload();
    await phone.getByRole('button', { name: '偏好设置', exact: true }).click();
    await expect(receiving.getByTestId('account-device')).toHaveCount(2);
    const child = panel.getByTestId('account-device').filter({ hasText: '我的新设备' });
    await child.getByRole('button', { name: '撤销这台设备', exact: true }).click();
    await child.getByRole('button', { name: '确认撤销该设备', exact: true }).click();
    await expect(child).toContainText('已撤销');
    await receiving.getByRole('button', { name: '刷新设备与配对请求', exact: true }).click();
    await expect(
      receiving.getByText(
        '这台设备的授权已失效或被撤销。本机内容仍可阅读，请用其他设备或恢复密钥重新授权。',
        { exact: true },
      ),
    ).toBeVisible();
    await phone.getByRole('button', { name: '书', exact: true }).click();
    await expect(phone.getByText(exported.library.evidence[0].text, { exact: true })).toBeVisible();
    await mkdir('.work', { recursive: true });
    await child.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `.work/devices-${testInfo.project.name}.png` });
    expect(jobs).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await other.close();
  }
});

test('saves a separate recovery key and confirms the same recovery after an accepted response is lost', async ({
  page,
  browser,
}, testInfo) => {
  const panel = await root(page);
  await panel.getByRole('button', { name: '准备新的恢复密钥', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await panel.getByRole('button', { name: '保存恢复密钥文件', exact: true }).click();
  const file = await readFile((await (await downloading).path())!, 'utf8');
  const key = file.match(/lsr1\.[a-f0-9]{64}\.[a-f0-9]{64}/)![0];
  expect(JSON.stringify(await backup(page))).not.toContain(key);
  await panel.getByLabel('我已单独保存新恢复密钥', { exact: true }).check();
  await panel.getByRole('button', { name: '启用恢复密钥', exact: true }).click();
  await expect(panel.getByTestId('device-recovery-preparation')).toBeHidden();
  const other = await browser.newContext({
    baseURL: previewBaseURL,
    viewport:
      testInfo.project.name === 'mobile-web' ? { width: 412, height: 915 } : { width: 1440, height: 1000 },
  });
  try {
    const phone = await other.newPage();
    await phone.goto('/');
    const receiving = await connect(phone, '恢复后的设备');
    await receiving.getByRole('button', { name: '连接已有私书', exact: true }).click();
    await receiving.getByLabel('单独保存的恢复密钥', { exact: true }).fill(key);
    await receiving.getByRole('button', { name: '用恢复密钥准备连接', exact: true }).click();
    const nextKey = await receiving.getByLabel('待启用的恢复密钥', { exact: true }).inputValue();
    expect(nextKey).not.toBe(key);
    await receiving.getByLabel('我已单独保存新恢复密钥', { exact: true }).check();
    let lost = false;
    await phone.route('**/auth/recovery', async (route) => {
      if (lost) return route.continue();
      lost = true;
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort('failed');
    });
    await receiving.getByRole('button', { name: '恢复连接并撤销旧设备', exact: true }).click();
    await expect(
      receiving.getByText('请求已发出；结果未确认时请保留新密钥并重试，不要另建恢复请求。', { exact: true }),
    ).toBeVisible();
    await phone.reload();
    await phone.getByRole('button', { name: '偏好设置', exact: true }).click();
    await expect(receiving.getByLabel('待启用的恢复密钥', { exact: true })).toHaveValue(nextKey);
    await receiving.getByLabel('我已单独保存新恢复密钥', { exact: true }).check();
    await receiving.getByRole('button', { name: '恢复连接并撤销旧设备', exact: true }).click();
    await expect(receiving.getByTestId('account-connection-status')).toHaveText('已启用独立设备凭据');
    await takeSources(phone);
    const restored = await backup(phone);
    expect(restored.library.evidence[0].text).toContain('PRIVATE-ACCOUNT-');
    expect(JSON.stringify(restored)).not.toContain(key);
    expect(JSON.stringify(restored)).not.toContain(nextKey);
    await panel.getByRole('button', { name: '刷新设备与配对请求', exact: true }).click();
    await expect(
      panel.getByText('这台设备的授权已失效或被撤销。本机内容仍可阅读，请用其他设备或恢复密钥重新授权。', {
        exact: true,
      }),
    ).toBeVisible();
    await page.getByRole('button', { name: '书', exact: true }).click();
    await expect(page.getByText(restored.library.evidence[0].text, { exact: true })).toBeVisible();
  } finally {
    await other.close();
  }
});
