import { expect, it, vi } from 'vitest';
import {
  capture,
  currentVersion,
  editPage,
  emptyLibrary,
  type Evidence,
  type Illustration,
} from '@life/core';
import { strFromU8, unzipSync } from 'fflate';
import {
  bookChapters,
  createEpub,
  prepareBook,
  renderPrintHtml,
  validateEpubStructure,
  type BookExportOptions,
} from './index';

const now = '2026-10-25T12:00:00.000Z';
const defaults: BookExportOptions = { includePhotos: false, includeSources: false, includeNotes: false };
function source(id: string, date: string, patch: Partial<Evidence> = {}): Evidence {
  return {
    id,
    type: 'text',
    text: `只留在原始依据里的话 ${id}`,
    occurredOn: date,
    capturedAt: now,
    importedAt: now,
    timezone: 'Asia/Shanghai',
    dateSource: 'user',
    revision: 1,
    ...patch,
  };
}
function fixture() {
  let library = capture(emptyLibrary(), source('october', '2026-10-25'), now);
  library = capture(library, source('september', '2026-09-16'), now);
  library = editPage(
    library,
    library.pages.find((page) => page.date === '2026-10-25')!.id,
    '选定的十月书页',
    '只导出选定版本。',
    'edited',
    now,
  );
  library.settings.apiUrl = 'https://private-server.invalid/never-export';
  return library;
}

it('embeds only accepted current private illustrations with AI labels independently of original-photo exports', async () => {
  const library = fixture();
  const page = library.pages.find((page) => page.date === '2026-10-25')!;
  const art: Illustration = {
    id: 'private-art',
    pageId: page.id,
    sourceVersionId: page.currentVersionId,
    sourceRevision: page.revision,
    evidenceIds: page.evidenceIds,
    style: 'watercolor',
    fragment: '只导出选定版本。',
    image: {
      assetId: `art-${'a'.repeat(32)}`,
      mimeType: 'image/png',
      checksum: 'a'.repeat(64),
      width: 128,
      height: 128,
    },
    prompt: 'private-prompt-not-exported',
    alt: '薄荷 <窗台>',
    model: 'image-fixture',
    reviewed: true,
    serverValidated: true,
    createdAt: now,
  };
  library.illustrations = [
    art,
    { ...art, id: 'unreviewed', reviewed: false },
    { ...art, id: 'stale', sourceRevision: page.revision + 1 },
    { ...art, id: 'share-only', shareId: 'private-share' },
  ];
  const read = vi.fn(async () => 'YWJj');
  const book = await prepareBook(library, defaults, read, 'urn:uuid:art', now);
  expect(read).toHaveBeenCalledTimes(1);
  expect(book.images).toHaveLength(1);
  const html = renderPrintHtml(book);
  expect(html).toContain('2 章 · 2 页');
  expect(html).toContain('显影 · AI 插画 / 非实拍 · 水彩 · image-fixture');
  expect(html).toContain('薄荷 &lt;窗台&gt;');
  expect(html).not.toContain('private-prompt-not-exported');
  expect(html).not.toContain('原始照片');
  const files = unzipSync(createEpub(book));
  expect(files['EPUB/images/illustration-1.png']).toBeDefined();
  const without = await prepareBook(
    library,
    { ...defaults, includeIllustrations: false },
    read,
    'urn:uuid:art',
    now,
  );
  expect(without.images).toEqual([]);
});

it('exports only selected current versions in chronological monthly chapters without raw sources or service settings', async () => {
  const read = vi.fn();
  const document = await prepareBook(
    fixture(),
    { ...defaults, month: '2026-10' },
    read,
    'urn:uuid:synthetic',
    now,
  );
  const epub = createEpub(document);
  const files = unzipSync(epub);
  const contents = Object.values(files)
    .map((bytes) => strFromU8(bytes))
    .join('');
  expect(contents).toContain('只导出选定版本。');
  expect(contents).not.toContain('只留在原始依据里的话');
  expect(contents).not.toContain('2026-09-16');
  expect(contents).not.toContain('private-server.invalid');
  expect(read).not.toHaveBeenCalled();
  expect(strFromU8(files['mimetype']!)).toBe('application/epub+zip');
  const validation = validateEpubStructure(epub);
  expect(validation.manifestEntries).toBeGreaterThan(2);
  expect(validation.spineEntries).toBeGreaterThan(1);
  expect(validation.warnings).toEqual([]);
  // The first local ZIP entry must be an uncompressed mimetype, without an extra field.
  const header = new DataView(epub.buffer, epub.byteOffset, epub.byteLength);
  expect(header.getUint16(8, true)).toBe(0);
  expect(header.getUint16(28, true)).toBe(0);
  expect(strFromU8(epub.slice(30, 38))).toBe('mimetype');
  expect(bookChapters(fixture()).map((chapter) => chapter.month)).toEqual(['2026-09', '2026-10']);
});

it('keeps print and epub exports in the light color scheme', async () => {
  const library = fixture();
  const book = await prepareBook(library, defaults, async () => null, 'urn:uuid:light', now);
  const html = renderPrintHtml(book);
  expect(html).toContain('color-scheme: light');
  expect(html).toContain('print-color-adjust: exact');
  const epub = createEpub(book);
  const report = validateEpubStructure(epub);
  expect(report.warnings).toEqual([]);
});

it('keeps AI and fiction labels, citations and later interpretation while escaping executable markup', async () => {
  const library = fixture();
  const page = library.pages.find((page) => page.date === '2026-10-25')!;
  const version = page.versions.at(-1)!;
  version.source = 'ai';
  version.model = 'synthetic-model';
  version.statements = [
    {
      id: 's',
      text: '<script src="https://outside.invalid/a"></script> & 原话',
      kind: 'reported',
      evidenceIds: ['october'],
    },
  ];
  version.imaginedText = '如果那天去了远方。';
  page.status = 'unreviewed';
  page.notes.push({ id: 'later', text: '今天想起那一刻。', createdAt: now });
  const book = await prepareBook(
    library,
    { ...defaults, includeSources: true, includeNotes: true, includeParallelVolume: true },
    vi.fn(),
    'urn:uuid:synthetic',
    now,
  );
  const html = renderPrintHtml(book);
  expect(html).toContain('AI 生成 · synthetic-model · 未校订');
  expect(html).toContain('平行卷 · 全部为虚构');
  expect(html).toContain('后来补的一句话');
  expect(html).toContain('原始依据摘录');
  expect(html).toContain('&lt;script');
  expect(html).not.toMatch(/<script|src="https:/);
  const files = unzipSync(createEpub(book));
  expect(strFromU8(files['EPUB/chapter-2.xhtml']!)).toContain('href="sources.xhtml#source-1"');
  expect(files['EPUB/parallel.xhtml']).toBeDefined();
  expect(strFromU8(files['EPUB/sources.xhtml']!)).toContain('只留在原始依据里的话 october');
});

it('keeps the parallel volume out of default exports until it is explicitly selected', async () => {
  const library = fixture();
  const page = library.pages.find((item) => item.date === '2026-10-25')!;
  currentVersion(page).imaginedText = 'parallel volume fixture';
  const defaultBook = await prepareBook(
    library,
    defaults,
    async () => null,
    'urn:uuid:parallel-default',
    now,
  );
  expect(renderPrintHtml(defaultBook)).not.toContain('parallel volume fixture');
  const selectedBook = await prepareBook(
    library,
    { ...defaults, includeParallelVolume: true },
    async () => null,
    'urn:uuid:parallel-selected',
    now,
  );
  expect(renderPrintHtml(selectedBook)).toContain('parallel volume fixture');
});

it('keeps private letters out of default exports until the appendix is explicitly selected', async () => {
  const library = fixture();
  const page = library.pages.find((item) => item.date === '2026-10-25')!;
  library.letters = [
    {
      id: 'letter-1',
      threadId: 'thread-1',
      pageId: page.id,
      senderId: 'reader',
      recipientId: 'local-owner',
      text: '这是一封只在私书里保存的人间来信。'.repeat(20),
      status: 'read',
      mailbox: 'inbox',
      createdAt: now,
      deliveredAt: now,
      readAt: now,
      exportApprovedAt: now,
    },
  ];
  const defaultBook = await prepareBook(library, defaults, async () => null, 'urn:uuid:letters-default', now);
  expect(renderPrintHtml(defaultBook)).not.toContain('人间来信附录');
  const selectedBook = await prepareBook(
    library,
    { ...defaults, includeLetters: true },
    async () => null,
    'urn:uuid:letters-selected',
    now,
  );
  expect(renderPrintHtml(selectedBook)).toContain('人间来信附录 · 私密');
  expect(unzipSync(createEpub(selectedBook))['EPUB/letters.xhtml']).toBeDefined();
});

it('exports audio transcript timestamps alongside the machine transcript', async () => {
  const library = fixture();
  const voice = library.evidence[0]!;
  voice.type = 'voice';
  voice.text = '';
  voice.durationMs = 3000;
  voice.mimeType = 'audio/wav';
  library.enrichments.push({
    evidenceId: voice.id,
    transcript: '河边的风很轻。',
    audioSegments: [{ startMs: 250, endMs: 1750, text: '河边的风很轻。' }],
    model: 'asr-fixture',
    createdAt: now,
  });
  const book = await prepareBook(
    library,
    { ...defaults, includeSources: true },
    async () => null,
    'urn:uuid:timestamps',
    now,
  );
  const html = renderPrintHtml(book);
  expect(html).toContain('录音时间段');
  expect(html).toContain('0:00.250–0:01.750');
});

it('embeds explicitly selected photos using generated paths and rejects a missing original instead of exporting an incomplete book', async () => {
  const library = capture(
    emptyLibrary(),
    source('photo', '2026-10-25', {
      type: 'photo',
      text: '',
      assetId: 'private-id',
      mimeType: 'image/png',
      originalName: '../../private-name.png',
    }),
    now,
  );
  const encoded =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const options = { ...defaults, includePhotos: true };
  await expect(prepareBook(library, options, async () => null, 'urn:uuid:synthetic', now)).rejects.toThrow(
    'BOOK_MEDIA_MISSING',
  );
  const book = await prepareBook(library, options, async () => encoded, 'urn:uuid:synthetic', now);
  const files = unzipSync(createEpub(book));
  expect(files['EPUB/images/photo-1.png']).toBeDefined();
  expect(Object.keys(files).join(' ')).not.toContain('private-name');
  expect(renderPrintHtml(book)).toContain(`src="data:image/png;base64,${encoded}"`);
  await expect(
    prepareBook(library, { ...defaults, month: '2026-02' }, vi.fn(), 'urn:uuid:synthetic', now),
  ).rejects.toThrow('BOOK_EMPTY');
  expect(() => bookChapters(library, '2026-13')).toThrow('BOOK_MONTH_INVALID');
});
