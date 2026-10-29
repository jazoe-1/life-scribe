import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';

async function setup(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill('PRIVATE-DISCLOSURE-今天留下窗边的薄荷。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByLabel('连接服务地址', { exact: true }).fill('http://127.0.0.1:4010');
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
}

test('shows declared model policies before consent and preserves a disclosure receipt with the task', async ({
  page,
}, testInfo) => {
  const sources: string[] = [];
  const estimates: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    if (request.url().endsWith('/v1/jobs') || request.url().includes('/v1/uploads'))
      sources.push(request.postData() ?? '');
    if (request.url().endsWith('/v1/estimate')) estimates.push(request.postData() ?? '');
  });
  await setup(page);
  await expect(page.getByText('模型服务与数据处理', { exact: true })).toBeVisible();
  await expect(
    page.getByText('保留与训练：仅测试进程内存；测试结束后移除，不用于训练。', { exact: true }).first(),
  ).toBeVisible();
  expect(sources).toEqual([]);
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '整理这一页', exact: true }).click();
  const confirm = page.getByRole('button', { name: '确认整理文字', exact: true });
  await expect(confirm).toBeEnabled();
  await expect(page.getByText('文字 · text-protocol-fixture', { exact: true })).toBeVisible();
  await expect(page.getByText('录音转写 · asr-protocol-fixture', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '查看用途与保留说明', exact: true }).click();
  await expect(page.getByText('处理地区：本机协议测试', { exact: true })).toBeVisible();
  await mkdir('.work', { recursive: true });
  await page.screenshot({ path: `.work/provider-disclosure-${testInfo.project.name}.png` });
  expect(sources).toEqual([]);
  expect(estimates).toHaveLength(1);
  expect(estimates[0]).not.toContain('PRIVATE-DISCLOSURE');
  await confirm.click();
  await expect(page.getByRole('heading', { name: '被收好的一天', exact: true })).toBeVisible();
  expect(sources).toHaveLength(1);
  const submitted = JSON.parse(sources[0]!);
  expect(submitted.authorizedDisclosure).toMatch(/^[a-f0-9]{64}$/);
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  const backup = JSON.parse(await readFile((await (await downloading).path())!, 'utf8'));
  const job = backup.library.jobs[0];
  expect(job.disclosure.revision).toBe(submitted.authorizedDisclosure);
  expect(job.disclosure.routes.map((route: { role: string }) => route.role)).toEqual(['text']);
  expect(job.disclosure.routes[0].policy.name).toBe('本地协议夹具（非真实供应商）');
  expect(JSON.stringify(job.disclosure)).not.toContain('local-fixture-only');
});

test('stops before source submission if the service disclosure changes after the estimate', async ({
  page,
}) => {
  let changed = false;
  const sent: string[] = [];
  await page.route('**/v1/disclosure', async (route) => {
    if (!changed) return route.continue();
    const response = await route.fetch();
    const data = await response.json();
    data.revision = data.revision === 'b'.repeat(64) ? 'c'.repeat(64) : 'b'.repeat(64);
    await route.fulfill({ response, json: data });
  });
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/v1\/(jobs|uploads)/.test(request.url())) sent.push(request.url());
  });
  await setup(page);
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '整理这一页', exact: true }).click();
  const confirm = page.getByRole('button', { name: '确认整理文字', exact: true });
  await expect(confirm).toBeEnabled();
  changed = true;
  await confirm.click();
  await page.getByRole('button', { name: '素材篓', exact: true }).click();
  await expect(
    page.getByText('模型服务或数据处理说明已变更，尚未继续调用。请重新查看说明与估算后授权。', {
      exact: true,
    }),
  ).toBeVisible();
  expect(sent).toEqual([]);
  await page.reload();
  await expect(page.getByText('PRIVATE-DISCLOSURE-今天留下窗边的薄荷。', { exact: true })).toBeVisible();
});
