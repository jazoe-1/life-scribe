import { openSettings } from './navigation';
import { expect, test } from '@playwright/test';

test('runs a text diary through the configured local endpoint without a platform estimate', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill('本地直连验收：窗边的薄荷在傍晚长出新叶。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();

  await openSettings(page);
  await page.getByRole('button', { name: '本地端点', exact: true }).click();
  await page.getByLabel('直连端点（本机保存）', { exact: true }).fill('http://127.0.0.1:4010/model/v1');
  await page.getByLabel('模型名', { exact: true }).fill('text-protocol-fixture');
  await page.getByRole('button', { name: '保存本机连接配置', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('连接配置已安全保存在本机');

  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '整理这一页', exact: true }).click();
  await expect(page.getByText('本次预留估算 ¥0.0000', { exact: true })).toBeVisible();
  await expect(page.getByText(/直连模式：文字日页始终支持/)).toBeVisible();
  await page.getByRole('button', { name: '确认整理文字', exact: true }).click();
  await expect(page.getByRole('heading', { name: '被收好的一天', exact: true })).toBeVisible({
    timeout: 20000,
  });
});
