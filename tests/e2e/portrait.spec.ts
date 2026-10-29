import { expect, test } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';

test('reviews a monthly portrait with source quotes, remembers a correction, exports it and deletes only its derivatives', async ({
  page,
}, testInfo) => {
  const tasks: { kind?: string; evidence: { text: string }[]; feedback: { reason: string }[] }[] = [];
  const estimates: string[] = [];
  const uploads: string[] = [];
  const deletions: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(':4010/v1/jobs'))
      tasks.push(request.postDataJSON());
    if (request.url().endsWith(':4010/v1/estimate')) estimates.push(request.postData()!);
    if (request.url().includes('/v1/uploads')) uploads.push(request.url());
    if (request.method() === 'DELETE' && request.url().includes('/v1/jobs/')) deletions.push(request.url());
  });
  const words = '今天去了图书馆。我想有一天住在海边。';
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill(words);
  await page.getByRole('button', { name: '补记过去的一天', exact: true }).click();
  await page.getByLabel('发生日期', { exact: true }).fill('2026-10-18');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '亲手修改', exact: true }).click();
  await page.getByLabel('正文', { exact: true }).fill('日页当前版本，这段文字不作为新依据。');
  await page.getByRole('button', { name: '保存这一版', exact: true }).click();
  await expect(page.getByLabel('正文', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByLabel('连接服务地址', { exact: true }).fill('http://127.0.0.1:4010');
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '翻开双面小传', exact: true }).click();
  await page.getByRole('button', { name: '准备本月小传', exact: true }).click();
  const confirm = page.getByRole('button', { name: '确认发送文字并整理小传', exact: true });
  await expect(confirm).toBeEnabled();
  expect(estimates).toHaveLength(1);
  expect(estimates[0]).not.toContain(words);
  expect(estimates[0]).not.toContain('2026-10-18');
  expect(JSON.parse(estimates[0]!).purpose).toBe('portrait');
  expect(tasks).toEqual([]);
  await confirm.click();
  await expect(page.getByRole('heading', { name: '图书馆与海边的愿望', exact: true })).toBeVisible({
    timeout: 20000,
  });
  await expect(page.getByText('你说过想有一天住在海边。', { exact: true })).toBeVisible();
  await mkdir('.work', { recursive: true });
  await page.screenshot({ path: `.work/portrait-${testInfo.project.name}.png`, fullPage: true });
  expect(tasks).toHaveLength(1);
  expect(tasks[0]!.kind).toBe('portrait');
  expect(tasks[0]!.evidence[0]!.text).toBe(words);
  expect(JSON.stringify(tasks[0])).not.toContain('日页当前版本');
  await page.getByRole('button', { name: '查看这条的依据', exact: true }).first().click();
  await expect(page.getByText('引用摘录：今天去了图书馆。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '这条不是我', exact: true }).first().click();
  await page.getByLabel('想纠正什么（可留空）', { exact: true }).fill('只是一趟去还书，不要推断阅读习惯。');
  await page.getByRole('button', { name: '划去并记住纠正', exact: true }).click();
  await expect(page.getByLabel('想纠正什么（可留空）', { exact: true })).toBeHidden();
  await expect(page.getByText('这段记录里，你提到了去图书馆。', { exact: true })).not.toBeVisible();
  await page.getByRole('button', { name: '写下我的理解', exact: true }).click();
  await page.getByLabel('我对这段距离的理解', { exact: true }).fill('海边仍是一个愿望，暂时不急着实现。');
  await page.getByRole('button', { name: '保存我的理解', exact: true }).click();
  await expect(page.getByLabel('我对这段距离的理解', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '重新整理本月小传', exact: true }).click();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByRole('button', { name: '阅读第 2 版小传', exact: true })).toBeVisible({
    timeout: 20000,
  });
  expect(tasks).toHaveLength(2);
  expect(tasks[1]!.feedback[0]!.reason).toBe('只是一趟去还书，不要推断阅读习惯。');
  expect(JSON.stringify(tasks[1])).not.toContain('海边仍是一个愿望');
  expect(uploads).toEqual([]);
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '翻开双面小传', exact: true }).click();
  await expect(page.getByText('海边仍是一个愿望，暂时不急着实现。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByRole('button', { name: '制作 PDF / EPUB', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 EPUB', exact: true }).click();
  const files = unzipSync(await readFile((await (await downloading).path())!));
  const contents = Object.values(files)
    .map((bytes) => strFromU8(bytes))
    .join('');
  expect(contents).toContain('你说过想有一天住在海边。');
  expect(contents).toContain('海边仍是一个愿望');
  expect(contents).not.toContain('这段记录里，你提到了去图书馆。');
  expect(contents).not.toContain('只是一趟去还书');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '翻开双面小传', exact: true }).click();
  await page.getByRole('button', { name: '移除本月小传', exact: true }).click();
  const cancelled = page.waitForResponse(
    (response) =>
      response.request().method() === 'DELETE' && response.url().includes('/v1/jobs/') && response.ok(),
  );
  await page.getByRole('button', { name: '确认移除本月小传', exact: true }).click();
  await cancelled;
  await expect.poll(() => deletions.length).toBe(2);
  await expect(page.getByText('日页当前版本，这段文字不作为新依据。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '原始依据', exact: true }).click();
  await expect(page.getByText(words, { exact: true })).toBeVisible();
});
