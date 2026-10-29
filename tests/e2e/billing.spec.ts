import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('keeps an offline billing review, reconciles it through operator permission, and exports the actual ledger', async ({
  page,
  context,
}, testInfo) => {
  const jobs: { id: string; token: string }[] = [];
  const reviews: { id: string; reason: string }[] = [];
  const adminRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/internal/billing')) adminRequests.push(request.url());
    if (request.method() !== 'POST') return;
    if (request.url().endsWith(':4010/v1/jobs'))
      jobs.push({
        id: request.postDataJSON().id,
        token: request.headers().authorization!.replace(/^Bearer /, ''),
      });
    if (/\/v1\/billing\/[^/]+\/reviews$/.test(request.url())) reviews.push(request.postDataJSON());
  });
  const words = `费用待确认验收：今天留下窗边的薄荷。${randomUUID()}`;
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill(words);
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByLabel('连接服务地址', { exact: true }).fill('http://127.0.0.1:4010');
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '整理这一页', exact: true }).click();
  await page.getByRole('button', { name: '确认整理文字', exact: true }).click();
  await page.getByRole('button', { name: '素材篓', exact: true }).click();
  await expect(
    page.getByText('模型没有返回完整用量，费用待核对，暂未自动重试。', { exact: true }),
  ).toBeVisible();
  expect(jobs).toHaveLength(1);
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  const row = page.getByTestId('billing-record').filter({ hasText: '费用待确认' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '查看费用明细', exact: true }).click();
  await page.getByLabel('费用核对说明', { exact: true }).fill('请核对这次响应缺少用量的费用。');
  await expect(page.getByRole('button', { name: '向连接服务申请核对', exact: true })).toBeEnabled();
  await context.setOffline(true);
  await page.getByRole('button', { name: '向连接服务申请核对', exact: true }).click();
  await expect(
    page.getByText('暂时无法连接费用服务；已保存的费用记录和核对申请仍在本机。', { exact: true }).first(),
  ).toBeVisible();
  expect(reviews).toHaveLength(1);
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.getByText('发送尚未确认的核对申请', { exact: true })).toBeVisible();
  await context.setOffline(false);
  await page.reload();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await expect(page.getByText('请核对这次响应缺少用量的费用。', { exact: true })).toBeVisible();
  expect(reviews).toHaveLength(1); // Opening/recovering never submits a new review on its own.
  let loseReply = true;
  await page.route('**/v1/billing/*/reviews', async (route) => {
    if (!loseReply) return route.continue();
    loseReply = false;
    const response = await route.fetch();
    expect(response.ok()).toBe(true); // The server accepted it; only the acknowledgement is lost.
    await route.abort('failed');
  });
  await page.getByRole('button', { name: '重发核对申请', exact: true }).click();
  await expect(
    page.getByText('暂时无法连接费用服务；已保存的费用记录和核对申请仍在本机。', { exact: true }).first(),
  ).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByRole('button', { name: '重发核对申请', exact: true }).click();
  // The mobile layout can finish the request before its billing card rerenders;
  // a refresh makes the server acknowledgement explicit in both layouts.
  await page.getByRole('button', { name: '刷新用量', exact: true }).click();
  await expect(page.getByTestId('billing-record').filter({ hasText: '已申请核对' })).toBeVisible();
  // A browser may fail before dispatching the first offline request, so the
  // persisted outbox can produce either two or three observed POSTs. In both
  // cases the server must receive the same idempotent review request.
  expect(reviews.length).toBeGreaterThanOrEqual(2);
  expect(reviews.every((review) => review.id === reviews[0]!.id)).toBe(true);
  const owner = createHash('sha256').update(jobs[0]!.token).digest('hex');
  const admin = 'billing-fixture-operator-only'.padEnd(64, 'x');
  const headers = { Authorization: `Bearer ${admin}` };
  const endpoint = `http://127.0.0.1:4010/internal/billing/${owner}/${jobs[0]!.id}`;
  const before = await (await page.request.get(endpoint, { headers })).json();
  expect(before.reviews).toHaveLength(1);
  expect(before.heldMicros).toBeGreaterThan(0);
  const resolved = await page.request.post(`${endpoint}/resolve`, {
    headers,
    data: {
      id: `fixture-invoice-${randomUUID()}`,
      expectedRevision: before.revision,
      costMicros: 1234,
      reference: 'fixture-invoice-line-1',
      note: '合成账单核对：本次总额为 1234 微元。',
    },
  });
  expect(resolved.ok()).toBe(true);
  await page.getByRole('button', { name: '刷新用量', exact: true }).click();
  const confirmed = page.getByTestId('billing-record').filter({ hasText: '人工核定' });
  await expect(confirmed).toContainText('已记录 ¥0.001234 · 保留 ¥0.00');
  await mkdir('.work', { recursive: true });
  await confirmed.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `.work/billing-${testInfo.project.name}.png` });
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出费用账本', exact: true }).click();
  const raw = await readFile((await (await downloading).path())!, 'utf8');
  await writeFile(`.work/billing-${testInfo.project.name}.json`, raw);
  const report = JSON.parse(raw);
  expect(report.format).toBe('life-scribe-fees-v1');
  expect(report.records[0].recordedMicros).toBe(1234);
  expect(report.records[0].heldMicros).toBe(0);
  expect(report.records[0].resolutions[0].reference).toBe('fixture-invoice-line-1');
  expect(report.months[before.month]).toEqual({ spent: 1234, reserved: 0 });
  for (const privateValue of [words, 'local-fixture-only', admin]) expect(raw).not.toContain(privateValue);
  const backupDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  const backup = JSON.parse(await readFile((await (await backupDownload).path())!, 'utf8'));
  expect(backup.library.billingReviewOutbox).toEqual([]);
  const saved = backup.library.billingLedgers.find(
    (ledger: { serviceUrl?: string }) => ledger.serviceUrl === 'http://127.0.0.1:4010',
  );
  expect(
    saved.records.find((record: { jobId: string }) => record.jobId === jobs[0]!.id).resolutions,
  ).toHaveLength(1);
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByText(words, { exact: true })).toBeVisible();
  expect(jobs).toHaveLength(1);
  expect(adminRequests).toEqual([]); // Operator credentials are used by the test process, never the product page.
});
