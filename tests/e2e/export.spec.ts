import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';

test('exports the selected book locally, with explicit source and photo options, and produces a printable Chinese document', async ({
  page,
  browser,
}, testInfo) => {
  await page.addInitScript(() => {
    window.print = () => {};
  });
  const uploaded: string[] = [];
  page.on('request', (request) => {
    if (/\/v1\/(uploads|jobs)/.test(request.url())) uploaded.push(request.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: '记下一刻', exact: true }).click();
  await page.getByLabel('想留下的话', { exact: true }).fill('只放在原始依据中的秘密。');
  await page.getByRole('button', { name: '收进书里', exact: true }).click();
  await expect(page.getByLabel('想留下的话')).toBeHidden();
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '书', exact: true }).click();
  await page.getByRole('button', { name: '相册补记', exact: true }).click();
  await (await choosing).setFiles({
    name: 'private-original.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  await expect(page.getByLabel('你的原始照片，仅自己可见')).toBeVisible();
  await page.getByRole('button', { name: '亲手修改', exact: true }).click();
  await page.getByLabel('这一页的标题').fill('河边的日子 <script>');
  await page.getByLabel('正文', { exact: true }).fill('这一天，我沿着河边散步。');
  await page.getByRole('button', { name: '保存这一版', exact: true }).click();
  await expect(page.getByLabel('正文', { exact: true })).toBeHidden();
  await expect(page.getByText('这一天，我沿着河边散步。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '偏好设置', exact: true }).click();
  await page.getByRole('button', { name: '制作 PDF / EPUB', exact: true }).click();
  await expect(page.getByLabel('包含原始照片', { exact: true })).not.toBeChecked();
  await expect(page.getByLabel('附上原始依据摘录', { exact: true })).not.toBeChecked();

  const firstDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 EPUB', exact: true }).click();
  const basic = unzipSync(await readFile((await (await firstDownload).path())!));
  const basicContents = Object.values(basic)
    .map((bytes) => strFromU8(bytes))
    .join('');
  expect(basicContents).toContain('这一天，我沿着河边散步。');
  expect(basicContents).not.toContain('只放在原始依据中的秘密');
  expect(basic['EPUB/sources.xhtml']).toBeUndefined();
  expect(Object.keys(basic).filter((name) => name.includes('/images/'))).toEqual([]);
  expect(basicContents).not.toContain('<script>');

  await page.getByLabel('包含原始照片', { exact: true }).check();
  await page.getByLabel('附上原始依据摘录', { exact: true }).check();
  const fullDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 EPUB', exact: true }).click();
  const epubBytes = await readFile((await (await fullDownload).path())!);
  const full = unzipSync(epubBytes);
  expect(strFromU8(full['EPUB/sources.xhtml']!)).toContain('只放在原始依据中的秘密');
  expect(full['EPUB/images/photo-1.png']).toBeDefined();
  await mkdir('.work', { recursive: true });
  await writeFile(`.work/export-${testInfo.project.name}.epub`, epubBytes);

  await page.getByRole('button', { name: '打印 / 存为 PDF', exact: true }).click();
  const frame = page.getByTestId('book-print-frame');
  await expect(frame).toBeAttached();
  await expect(
    page
      .frameLocator('[data-testid="book-print-frame"]')
      .getByRole('heading', { name: '原始依据摘录', exact: true }),
  ).toHaveText('原始依据摘录');
  const html = await frame.evaluate(
    (element) => (element as HTMLIFrameElement).contentDocument!.documentElement.outerHTML,
  );
  expect(html).toContain('只放在原始依据中的秘密');
  expect(html).toContain('data:image/png;base64,');
  expect(html).not.toContain('<script>');
  if (testInfo.project.name === 'desktop') {
    const context = await browser.newContext();
    await context.setOffline(true);
    const printPage = await context.newPage();
    await printPage.setContent(html);
    const pdf = await printPage.pdf({ format: 'A5', preferCSSPageSize: true, printBackground: true });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(5000);
    await writeFile('.work/export-desktop.pdf', pdf);
    await printPage.screenshot({ path: '.work/export-layout.png', fullPage: true });
    await context.close();
  }
  expect(uploaded).toEqual([]);
});
