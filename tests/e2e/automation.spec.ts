import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';

async function setup(page: Page) {
  await page.clock.setFixedTime(new Date(Date.now() - 180000));
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill('PRIVATE-AUTO-今天留下窗边的薄荷。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  await page.clock.setFixedTime(new Date());
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByLabel('连接服务地址', { exact: true }).fill('http://127.0.0.1:4010');
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
  const panel = page.getByTestId('automation-panel');
  await panel.getByRole('button', { name: '记录后', exact: true }).click();
  await expect(panel.getByRole('button', { name: '确认持续授权并启用自动整理', exact: true })).toBeEnabled();
  return panel;
}

test('waits on unknown Wi-Fi, then automatically writes once within explicit authorization and survives reopening', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  const submitted: any[] = [];
  const quotes: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    if (request.url().endsWith('/v1/jobs')) submitted.push(request.postDataJSON());
    if (request.url().endsWith('/v1/estimate')) quotes.push(request.postData()!);
  });
  let panel = await setup(page);
  await panel.getByRole('button', { name: '确认持续授权并启用自动整理', exact: true }).click();
  await expect(panel.getByTestId('automation-status')).toHaveText('等待确认连接到 Wi-Fi。');
  expect(submitted).toHaveLength(0);
  expect(quotes).toHaveLength(0);
  await panel.getByLabel('仅在 Wi-Fi 下自动整理', { exact: true }).uncheck();
  await panel.getByLabel('仅在充电时自动整理', { exact: true }).uncheck();
  await panel.getByRole('button', { name: '确认持续授权并启用自动整理', exact: true }).click();
  await expect(panel.getByTestId('automation-status')).toContainText('目前没有可自动整理的新页');
  expect(submitted).toHaveLength(1);
  expect(submitted[0].mediaConsent).toEqual({ photos: false, audio: false });
  expect(submitted[0].authorizedDisclosure).toMatch(/^[a-f0-9]{64}$/);
  expect(submitted[0].allowImagination).toBe(false);
  expect(quotes).toHaveLength(1);
  expect(quotes[0]).not.toContain('PRIVATE-AUTO');
  await page.reload();
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByRole('heading', { name: '被收好的一天', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  panel = page.getByTestId('automation-panel');
  await expect(panel.getByRole('button', { name: '停用自动整理', exact: true })).toBeVisible();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  const backup = JSON.parse(await readFile((await (await downloading).path())!, 'utf8'));
  expect(backup.library.jobs).toHaveLength(1);
  expect(backup.library.jobs[0].automatic.grantId).toBe(backup.library.settings.automationGrant.id);
  expect(backup.library.jobs[0].status).toBe('completed');
  expect(backup.library.settings.automationGrant.policy.wifiOnly).toBe(false);
  await mkdir('.work', { recursive: true });
  await panel.getByText('自动整理，先由你定好边界', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `.work/automation-${testInfo.project.name}.png` });
  await panel.getByRole('button', { name: '停用自动整理', exact: true }).click();
  await expect(panel.getByTestId('automation-status')).toHaveText('目前由你手动整理。');
  expect(submitted).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('requires new authorization after a service disclosure changes before automatic submission', async ({
  page,
}) => {
  const privateUploads: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      (request.url().endsWith('/v1/jobs') || request.url().includes('/v1/uploads'))
    )
      privateUploads.push(request.url());
  });
  await page.route('**/v1/estimate', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.disclosure.revision = 'b'.repeat(64);
    await route.fulfill({ response, json: data });
  });
  const panel = await setup(page);
  await panel.getByLabel('仅在 Wi-Fi 下自动整理', { exact: true }).uncheck();
  await panel.getByLabel('仅在充电时自动整理', { exact: true }).uncheck();
  await panel.getByRole('button', { name: '确认持续授权并启用自动整理', exact: true }).click();
  await expect(panel.getByTestId('automation-status')).toHaveText(
    '模型服务说明已有变化，等待重新查看并授权。',
  );
  expect(privateUploads).toEqual([]);
});
