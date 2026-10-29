import { expect, test } from '@playwright/test';

test('previews a packaging assistant action before explicit confirmation', async ({ page }, testInfo) => {
  await page.goto('/');
  if (testInfo.project.name === 'mobile-web') {
    await page.getByRole('button', { name: '我的', exact: true }).click();
    await page.getByRole('button', { name: '打开偏好设置', exact: true }).click();
  } else await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByLabel('连接服务地址', { exact: true }).fill('http://127.0.0.1:4010');
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  if (testInfo.project.name === 'mobile-web') {
    await page.getByRole('button', { name: '我的', exact: true }).click();
    await page.getByRole('button', { name: '打开助手', exact: true }).click();
  } else await page.getByRole('button', { name: '助手', exact: true }).click();
  const input = page.getByLabel('告诉助手要做什么', { exact: true });
  await input.fill('请把这一页包装成纪录片');
  const send = page.getByRole('button', { name: '发送', exact: true });
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.getByText(/工具 · 待确认/)).toBeVisible();
  await page.getByRole('button', { name: '确认执行', exact: true }).click();
  await expect(page.getByText(/工具 · 已执行/)).toBeVisible();
});
