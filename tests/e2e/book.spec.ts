import { expect, test } from '@playwright/test';
import { readFile, mkdir } from 'node:fs/promises';

test('records offline, survives reload, keeps human versions and exports the complete source', async ({
  page,
  context,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByText('先看见过去，再想记录。')).toBeVisible();
  await context.setOffline(true);
  await page.getByRole('button', { name: '写下第一句', exact: true }).click();
  await page.getByLabel('想留下的话').fill('今天搬家，留下了那盆薄荷。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话')).toBeHidden();
  await expect(page.getByText('今天搬家，留下了那盆薄荷。', { exact: true })).toBeVisible();
  await context.setOffline(false);
  await page.reload();
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByText('今天搬家，留下了那盆薄荷。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '亲手修改', exact: true }).click();
  await page.getByLabel('这一页的标题').fill('窗边的薄荷');
  await page.getByLabel('正文', { exact: true }).fill('那盆薄荷，后来也搬到了新家。');
  await page.getByRole('button', { name: '保存这一版', exact: true }).click();
  await expect(page.getByLabel('正文', { exact: true })).toBeHidden();
  await expect(page.getByText('那盆薄荷，后来也搬到了新家。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '锁定', exact: true }).click();
  await expect(page.getByRole('button', { name: '亲手修改', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '解锁', exact: true }).click();
  await page.getByRole('button', { name: '版本', exact: true }).click();
  await expect(page.getByText('今天搬家，留下了那盆薄荷。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await mkdir('.work', { recursive: true });
  await page.screenshot({ path: `.work/preview-${testInfo.project.name}.png`, fullPage: true });
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  const download = await downloadPromise;
  const backup = JSON.parse(await readFile((await download.path())!, 'utf8'));
  expect(backup.library.evidence[0].text).toBe('今天搬家，留下了那盆薄荷。');
  expect(backup.library.pages[0].versions).toHaveLength(2);
  expect(JSON.stringify(backup)).not.toContain('installation-token');
  expect(errors).toEqual([]);
});

test('can explicitly discard an active recording without creating a source', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '说几句', exact: true }).click();
  await page.getByRole('button', { name: '开始录音', exact: true }).click();
  await expect(page.getByRole('button', { name: '结束并保存', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '放弃录音并关闭', exact: true }).click();
  await expect(page.getByRole('heading', { name: '说给以后的自己', exact: true })).not.toBeVisible();
  await page.getByRole('button', { name: '素材篓', exact: true }).click();
  await expect(page.getByText('还没有素材。先留下一句话就好。', { exact: true })).toBeVisible();
});

test('keeps an automatically stopped recording available for saving', async ({ page }) => {
  // Speed up only the five-minute recording limit; the actual MediaRecorder still records a file.
  await page.addInitScript(() => {
    const timer = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
      timer(handler, delay === 300000 ? 1200 : delay, ...args)) as typeof window.setTimeout;
  });
  await page.goto('/');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '说几句', exact: true }).click();
  await page.getByRole('button', { name: '开始录音', exact: true }).click();
  const save = page.getByRole('button', { name: '收好这段录音', exact: true });
  await expect(save).toBeVisible();
  await save.click();
  await expect(page.getByRole('heading', { name: '说给以后的自己', exact: true })).not.toBeVisible();
  await expect(page.getByRole('button', { name: '播放原录音', exact: true })).toBeEnabled();
  await page.reload();
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByRole('button', { name: '播放原录音', exact: true })).toBeEnabled();
});

test('imports a real image and removes its dependent private page', async ({ page }) => {
  await page.goto('/');
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '相册补记', exact: true }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'private-photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  await expect(page.getByLabel('你的原始照片，仅自己可见')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('你的原始照片，仅自己可见')).toBeVisible();
  await page.getByRole('button', { name: '素材篓', exact: true }).click();
  await page.getByRole('button', { name: '删除这份素材', exact: true }).click();
  await page.getByRole('button', { name: '确认移除', exact: true }).click();
  await expect(page.getByText('还没有素材。先留下一句话就好。')).toBeVisible();
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByText('把日子，慢慢写成一本书。')).toBeVisible();
});

test('keeps later interpretation separate and restores reading preferences', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话').fill('去山里走了一天。');
  await page.getByRole('button', { name: '补记过去的一天', exact: true }).click();
  await page.getByLabel('发生日期', { exact: true }).fill('2024-06-15');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await page.getByRole('button', { name: '补一句话', exact: true }).click();
  await page.getByLabel('今天想补充的话', { exact: true }).fill('原来那就是我开始喜欢徒步的时候。');
  await page.getByRole('button', { name: '留在页边', exact: true }).click();
  await expect(page.getByText('去山里走了一天。', { exact: true })).toBeVisible();
  await expect(page.getByText('原来那就是我开始喜欢徒步的时候。', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('2024 年 6 月 15 日', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByLabel('书名', { exact: true }).fill('山里的日子');
  await page.getByRole('button', { name: '大一点', exact: true }).click();
  await page.getByRole('button', { name: '保存偏好', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('偏好已保存');
  await page.reload();
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByText('山里的日子', { exact: true })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
});

test('restores an exported private book on a new installation and clears local content explicitly', async ({
  page,
  browser,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '写下第一句', exact: true }).click();
  await page.getByLabel('想留下的话').fill('这是一段准备备份的原话。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  const backup = await downloaded;
  const bytes = await readFile((await backup.path())!);
  const newInstallation = await browser.newContext();
  try {
    const restored = await newInstallation.newPage();
    await restored.goto(page.url());
    await restored.getByRole('button', { name: '偏好设置', exact: true }).click();
    const chooser = restored.waitForEvent('filechooser');
    await restored.getByRole('button', { name: '恢复完整备份', exact: true }).click();
    await (await chooser).setFiles({ name: 'my-book.json', mimeType: 'application/json', buffer: bytes });
    await expect(restored.getByText('私书已恢复。AI 处理先保持暂停，由你决定何时继续。')).toBeVisible();
    await expect(restored.getByLabel('暂停 AI 处理', { exact: true })).toBeChecked();
    await restored.getByRole('button', { name: '书', exact: true }).click();
    await expect(restored.getByText('这是一段准备备份的原话。', { exact: true })).toBeVisible();
  } finally {
    await newInstallation.close();
  }
  await page.getByRole('button', { name: '清空这本私书', exact: true }).click();
  await page.getByRole('button', { name: '确认清空私书', exact: true }).click();
  await page.getByRole('button', { name: '书', exact: true }).click();
  await expect(page.getByText('把日子，慢慢写成一本书。')).toBeVisible();
});

test('does not let a second tab silently overwrite the open private book', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: '写下第一句', exact: true })).toBeVisible();
  const secondTab = await context.newPage();
  await secondTab.goto('/');
  await expect(
    secondTab.getByText('这本私书已在另一个窗口打开。请先关闭那个窗口，再刷新这里。'),
  ).toBeVisible();
});

test('records browser audio, persists the actual media and plays it after reloading', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const state = window as Window & { __recordedAudioElements?: HTMLAudioElement[] };
    state.__recordedAudioElements = [];
    const Original = window.Audio;
    const Tracked = function (source?: string) {
      const media = new Original(source);
      state.__recordedAudioElements!.push(media);
      return media;
    };
    Tracked.prototype = Original.prototype;
    window.Audio = Tracked as unknown as typeof Audio;
  });
  await page.goto('/');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '说几句', exact: true }).click();
  await page.getByRole('button', { name: '开始录音', exact: true }).click();
  await expect(page.getByRole('button', { name: '结束并保存', exact: true })).toBeVisible();
  await page.waitForTimeout(1400);
  await page.getByRole('button', { name: '结束并保存', exact: true }).click();
  await expect(page.getByRole('button', { name: '播放原录音', exact: true })).toBeEnabled();
  await page.reload();
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '播放原录音', exact: true }).click();
  await expect(page.getByRole('button', { name: '暂停原录音', exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = window as Window & { __recordedAudioElements?: HTMLAudioElement[] };
        return state.__recordedAudioElements?.some(
          (media) =>
            media.currentSrc.startsWith('data:audio/') &&
            media.currentTime > 0.05 &&
            media.readyState >= 2 &&
            !media.error,
        );
      }),
    )
    .toBe(true);
  const pause = page.getByRole('button', { name: '暂停原录音', exact: true });
  if (await pause.isVisible()) await pause.click();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  const backup = JSON.parse(await readFile((await (await downloading).path())!, 'utf8'));
  expect(backup.library.evidence[0].type).toBe('voice');
  expect(backup.library.evidence[0].durationMs).toBeGreaterThan(100);
  expect(backup.assets[0].mimeType).toMatch(/^audio\//);
  expect(Buffer.from(backup.assets[0].base64, 'base64').length).toBeGreaterThan(100);
  expect(errors).toEqual([]);
});

test('reports a playback refusal and safely handles a pending play cancelled by a rapid pause', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '说几句', exact: true }).click();
  await page.getByRole('button', { name: '开始录音', exact: true }).click();
  await expect(page.getByRole('button', { name: '结束并保存', exact: true })).toBeVisible();
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: '结束并保存', exact: true }).click();
  const play = page.getByRole('button', { name: '播放原录音', exact: true });
  await expect(play).toBeEnabled();
  await page.evaluate(() => {
    const state = window as Window & { __originalAudioPlay?: typeof HTMLMediaElement.prototype.play };
    state.__originalAudioPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = () =>
      Promise.reject(new DOMException('Synthetic playback refusal', 'NotAllowedError'));
  });
  await play.click();
  await expect(page.getByText('原声暂时无法播放，可重试；原文件仍保留。', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const state = window as Window & { __rejectAudioPlay?: (reason: unknown) => void };
    HTMLMediaElement.prototype.play = () =>
      new Promise<void>((_resolve, reject) => {
        state.__rejectAudioPlay = reject;
      });
  });
  await play.click();
  await page.getByRole('button', { name: '暂停原录音', exact: true }).click();
  await page.evaluate(() => {
    const state = window as Window & {
      __rejectAudioPlay?: (reason: unknown) => void;
      __originalAudioPlay?: typeof HTMLMediaElement.prototype.play;
    };
    state.__rejectAudioPlay!(new DOMException('Synthetic pause during play', 'AbortError'));
    HTMLMediaElement.prototype.play = state.__originalAudioPlay!;
  });
  await expect(play).toBeEnabled();
  await expect(page.getByText('原声暂时无法播放，可重试；原文件仍保留。', { exact: true })).toBeHidden();
  await play.click();
  await page.getByRole('button', { name: '暂停原录音', exact: true }).click();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  expect(errors).toEqual([]);
});
