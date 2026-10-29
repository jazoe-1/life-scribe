import {
  currentVersion,
  illustrationCurrent,
  illustrationStyles,
  type Library,
  type Page,
  type Portrait,
  type AudioSegment,
} from '@life/core';
import { base64 } from '@scure/base';
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';

export type BookExportOptions = {
  month?: string;
  includePhotos: boolean;
  includeSources: boolean;
  includeNotes: boolean;
  includePortraits?: boolean;
  includeIllustrations?: boolean;
  /** Export imagined prose as a separate, explicitly fictional volume. */
  includeParallelVolume?: boolean;
  /** Export non-archived letters attached to the selected pages. */
  includeLetters?: boolean;
};
export type BookImage = {
  sourceId: string;
  path: string;
  mimeType: string;
  bytes: Uint8Array;
  pageId?: string;
  alt?: string;
  label?: string;
};
export type BookDocument = {
  title: string;
  identifier: string;
  modified: string;
  options: BookExportOptions;
  chapters: { month: string; pages: Page[] }[];
  sources: {
    id: string;
    number: number;
    date: string;
    label: string;
    text: string;
    machineText: string;
    model: string;
    audioSegments?: AudioSegment[];
  }[];
  images: BookImage[];
  portraits: Portrait[];
  letters: { date: string; title: string; text: string; createdAt: string }[];
};

export type EpubValidationReport = {
  files: string[];
  manifestEntries: number;
  spineEntries: number;
  warnings: string[];
};

const imageExtensions: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const MAX_IMAGE_BYTES = 40000000;

export function bookChapters(library: Library, month?: string): BookDocument['chapters'] {
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('BOOK_MONTH_INVALID');
  const chapters: BookDocument['chapters'] = [];
  for (const page of [...library.pages].sort((a, b) => a.date.localeCompare(b.date))) {
    const key = page.date.slice(0, 7);
    if (month && key !== month) continue;
    let chapter = chapters.at(-1);
    if (chapter?.month !== key) {
      chapter = { month: key, pages: [] };
      chapters.push(chapter);
    }
    chapter.pages.push(page);
  }
  return chapters;
}

export async function prepareBook(
  library: Library,
  options: Partial<BookExportOptions>,
  readAsset: (id: string) => Promise<string | null>,
  identifier: string,
  now: string,
): Promise<BookDocument> {
  const exportOptions: BookExportOptions = {
    includePhotos: false,
    includeSources: false,
    includeNotes: false,
    includePortraits: true,
    includeIllustrations: true,
    includeParallelVolume: false,
    includeLetters: false,
    ...options,
  };
  const chapters = bookChapters(library, exportOptions.month);
  if (!chapters.length) throw new Error('BOOK_EMPTY');
  const sourceIds = new Set(chapters.flatMap((chapter) => chapter.pages.flatMap((page) => page.evidenceIds)));
  const selectedSources = library.evidence.filter((source) => sourceIds.has(source.id));
  const sources = exportOptions.includeSources
    ? selectedSources.map((source, index) => {
        const enrichment = library.enrichments.find((item) => item.evidenceId === source.id);
        return {
          id: source.id,
          number: index + 1,
          date: source.occurredOn,
          label:
            source.type === 'text' ? '当时留下的原话' : source.type === 'photo' ? '原始照片' : '原始录音',
          text: source.text,
          machineText: enrichment?.transcript || enrichment?.observation || '',
          model: enrichment?.model || '',
          audioSegments: enrichment?.audioSegments,
        };
      })
    : [];
  const images: BookImage[] = [];
  let imageBytes = 0;
  if (exportOptions.includePhotos)
    for (const source of selectedSources) {
      if (source.type !== 'photo') continue;
      const extension = imageExtensions[source.mimeType ?? ''];
      if (!source.assetId || !extension) throw new Error('BOOK_MEDIA_MISSING');
      const encoded = await readAsset(source.assetId);
      if (!encoded) throw new Error('BOOK_MEDIA_MISSING');
      imageBytes += Math.floor((encoded.length * 3) / 4);
      if (imageBytes > MAX_IMAGE_BYTES) throw new Error('BOOK_TOO_LARGE');
      images.push({
        sourceId: source.id,
        path: `images/photo-${images.length + 1}.${extension}`,
        mimeType: source.mimeType!,
        bytes: base64.decode(encoded),
      });
    }
  if (exportOptions.includeIllustrations !== false)
    for (const art of library.illustrations) {
      if (
        !art.image ||
        !art.reviewed ||
        art.shareId ||
        !illustrationCurrent(library, art) ||
        !chapters.some((chapter) => chapter.pages.some((page) => page.id === art.pageId))
      )
        continue;
      const encoded = await readAsset(art.image.assetId);
      if (!encoded) throw new Error('BOOK_MEDIA_MISSING');
      imageBytes += Math.floor((encoded.length * 3) / 4);
      if (imageBytes > MAX_IMAGE_BYTES) throw new Error('BOOK_TOO_LARGE');
      images.push({
        sourceId: art.id,
        pageId: art.pageId,
        path: `images/illustration-${images.length + 1}.png`,
        mimeType: 'image/png',
        bytes: base64.decode(encoded),
        alt: art.alt,
        label: `显影 · AI 插画 / 非实拍 · ${illustrationStyles[art.style]} · ${art.model}`,
      });
    }
  return {
    title: library.settings.bookTitle,
    identifier,
    modified: now.replace(/\.\d{3}Z$/, 'Z'),
    options: exportOptions,
    chapters,
    sources,
    images,
    portraits:
      exportOptions.includePortraits === false
        ? []
        : library.portraits.filter((item) => chapters.some((chapter) => chapter.month === item.month)),
    letters: exportOptions.includeLetters
      ? library.letters
          .filter(
            (letter) =>
              letter.status !== 'archived' &&
              Boolean(letter.exportApprovedAt) &&
              chapters.some((chapter) => chapter.pages.some((page) => page.id === letter.pageId)),
          )
          .sort(
            (left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
          )
          .map((letter) => {
            const page = chapters
              .flatMap((chapter) => chapter.pages)
              .find((item) => item.id === letter.pageId)!;
            return {
              date: letter.createdAt.slice(0, 10),
              title: currentVersion(page).title,
              text: letter.text,
              createdAt: letter.createdAt,
            };
          })
      : [],
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
function prose(text: string): string {
  return escapeXml(text).replace(/\r?\n/g, '<br />');
}
function chapterTitle(month: string): string {
  return `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`;
}
function pageAnchor(page: Page): string {
  // Encode IDs into an XML-safe anchor so same-day sections remain distinct.
  return `day-${Array.from(page.id)
    .map((character) => character.codePointAt(0)!.toString(16))
    .join('-')}`;
}

function parallelPages(book: BookDocument): Page[] {
  return book.chapters
    .flatMap((chapter) => chapter.pages)
    .filter((page) => Boolean(currentVersion(page).imaginedText.trim()));
}

function renderParallelVolume(book: BookDocument): string {
  if (!book.options.includeParallelVolume) return '';
  const pages = parallelPages(book);
  if (!pages.length) return '';
  return `<section class="parallel-volume" id="parallel-volume"><h2>平行卷 · 全部为虚构</h2><p class="meta">以下文字来自想象层，与纪实书页分开编排，不作为事实依据。</p>${pages
    .map((page) => {
      const version = currentVersion(page);
      return `<article class="day"><p class="meta">${page.date} · ${escapeXml(version.title)}</p><p>${prose(version.imaginedText)}</p></article>`;
    })
    .join('')}</section>`;
}

function renderLetters(book: BookDocument): string {
  if (!book.options.includeLetters || !book.letters.length) return '';
  return `<section class="letters" id="letters"><h2>人间来信附录 · 私密</h2><p class="meta">仅收录所选书页关联的来信，不包含参与者身份信息。</p>${book.letters
    .map(
      (letter) =>
        `<article class="day"><p class="meta">${letter.date} · ${escapeXml(letter.title)}</p><p>${prose(letter.text)}</p></article>`,
    )
    .join('')}</section>`;
}
const css = `
  @page { size: A5; margin: 18mm 15mm; }
  * { box-sizing: border-box; }
  :root { color-scheme: light; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  body { font-family: "Noto Serif SC", "Songti SC", "SimSun", serif; color: #293a32; line-height: 1.9; overflow-wrap: anywhere; margin: 0 auto; max-width: 46em; padding: 2em; }
  h1,h2,h3 { font-weight: normal; line-height: 1.5; break-after: avoid; }
  h1 { font-size: 2em; } h2 { font-size: 1.6em; } h3 { font-size: 1.3em; }
  p { orphans: 3; widows: 3; } a { color: #436449; text-decoration: none; }
  .cover { text-align: center; padding: 20vh 0; break-after: page; }
  .cover .brand { letter-spacing: .4em; font-size: .75em; }
  .meta { color: #6b746c; font-size: .78em; }
  .chapter { break-before: page; padding-top: 2em; }
  .day { padding: 1em 0 2em; } .day + .day { border-top: 1px solid #ddd; }
  .imagined { border-left: 2px solid #9a754a; padding-left: 1em; margin: 1.5em 0; }
  .later { font-size: .88em; border-top: 1px solid #ddd; margin-top: 1.5em; padding-top: .6em; }
  .photo { max-width: 100%; max-height: 75vh; object-fit: contain; }
  figure { margin: 1.5em 0; break-inside: avoid; } figcaption { font-size: .75em; color: #6b746c; }
  .sources { break-before: page; } .source { margin: 1em 0 2em; }
  nav ol { padding-left: 1.5em; } sup { font-size: .65em; margin-left: .3em; }
  @media print { body { max-width: none; padding: 0; } .cover { padding: 35mm 0; } }
`;

function cover(book: BookDocument): string {
  const first = book.chapters[0]!.pages[0]!.date;
  const last = book.chapters.at(-1)!.pages.at(-1)!.date;
  const pages = book.chapters.reduce((total, chapter) => total + chapter.pages.length, 0);
  const portraitLabel = book.portraits.length ? ` · ${book.portraits.length} 份双面画像` : '';
  return `<section class="cover"><p class="brand">生平 · LIFE SCRIBE</p><h1>${escapeXml(book.title)}</h1><p>${first} — ${last}</p><p class="meta">${book.chapters.length} 章 · ${pages} 页${portraitLabel}</p><p class="meta">只属于你的私书 · 当前选定版本</p></section>`;
}

function renderPage(book: BookDocument, page: Page, epub: boolean): string {
  const version = currentVersion(page);
  const paragraphs = version.statements
    .map((statement) => {
      const citations = statement.evidenceIds.flatMap((id) => {
        const source = book.sources.find((item) => item.id === id);
        return source
          ? [
              `<a href="${epub ? 'sources.xhtml' : ''}#source-${source.number}" aria-label="依据 ${source.number}">${source.number}</a>`,
            ]
          : [];
      });
      return `<p>${prose(statement.text)}${citations.length ? `<sup>[${citations.join(', ')}]</sup>` : ''}</p>`;
    })
    .join('');
  const images = book.images
    .filter((image) => (image.pageId ? image.pageId === page.id : page.evidenceIds.includes(image.sourceId)))
    .map(
      (image) =>
        `<figure><img class="photo" src="${epub ? image.path : `data:${image.mimeType};base64,${base64.encode(image.bytes)}`}" alt="${escapeXml(image.alt ?? `${page.date} 留下的原始照片`)}" /><figcaption>${escapeXml(image.label ?? `${page.date} · 原始照片`)}</figcaption></figure>`,
    )
    .join('');
  const notes = book.options.includeNotes
    ? page.notes
        .map(
          (note) =>
            `<aside class="later"><p class="meta">后来补的一句话 · ${escapeXml(note.createdAt.slice(0, 10))}</p><p>${prose(note.text)}</p></aside>`,
        )
        .join('')
    : '';
  return `<article class="day" id="${pageAnchor(page)}"><p class="meta">${page.date}</p><h3>${escapeXml(version.title)}</h3>${version.source === 'ai' ? `<p class="meta">AI 生成 · ${escapeXml(version.model)} · ${page.status === 'unreviewed' ? '未校订' : '已校订'}</p>` : ''}${paragraphs}${images}${notes}</article>`;
}

function renderPortrait(book: BookDocument, month: string, epub: boolean): string {
  const portrait = book.portraits.find((item) => item.month === month);
  const version = portrait?.versions.find((item) => item.id === portrait.currentVersionId);
  if (!portrait || !version) return '';
  const section = (title: string, claims: typeof version.real | typeof version.imagined) =>
    `<section><h3>${title}</h3>${
      claims
        .filter((claim) => claim.review !== 'rejected')
        .map((claim) => {
          const citations = claim.citations.flatMap((citation) => {
            const source = book.sources.find((item) => item.id === citation.evidenceId);
            return source
              ? [`<a href="${epub ? 'sources.xhtml' : ''}#source-${source.number}">${source.number}</a>`]
              : [];
          });
          return `<p>${prose(claim.text)}${citations.length ? `<sup>[${citations.join(', ')}]</sup>` : ''}</p><p class="meta">${claim.review === 'accepted' ? '你已确认' : '未校订 · AI 生成'}</p>`;
        })
        .join('') || '<p class="meta">这一边先留白。</p>'
    }</section>`;
  return `<section class="portrait"><h3>双面小传 · ${escapeXml(version.title)}</h3><p class="meta">AI 生成 · ${escapeXml(version.model)} · 仅概括当月记录</p>${section('真实的你 · 这段记录里', version.real)}${section('想象中的你 · 说过的愿望与想象', version.imagined)}${book.options.includeNotes && portrait.distanceNote ? `<aside class="later"><p class="meta">距离 · 由你写下的理解</p><p>${prose(portrait.distanceNote)}</p></aside>` : ''}</section>`;
}

function audioSegmentLabel(segment: AudioSegment): string {
  const clock = (value: number) => {
    const seconds = Math.floor(value / 1000);
    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    return `${minutes}:${String(remainder).padStart(2, '0')}.${String(value % 1000).padStart(3, '0')}`;
  };
  return `${clock(segment.startMs)}–${clock(segment.endMs)} · ${segment.text}`;
}

function renderSources(book: BookDocument): string {
  if (!book.sources.length) return '';
  return `<section class="sources" id="sources"><h2>原始依据摘录</h2><p class="meta">这里保留当时的记录。机器转写与看图可能有误，不代表你已经确认。</p>${book.sources.map((source) => `<section class="source" id="source-${source.number}"><h3>依据 ${source.number} · ${source.date}</h3><p class="meta">${source.label}</p>${source.text ? `<p>${prose(source.text)}</p>` : ''}${source.machineText ? `<p class="meta">机器处理 · ${escapeXml(source.model)} · 待核对</p><p>${prose(source.machineText)}</p>` : ''}${source.audioSegments?.length ? `<p class="meta">录音时间段</p><ul>${source.audioSegments.map((segment) => `<li>${escapeXml(audioSegmentLabel(segment))}</li>`).join('')}</ul>` : ''}${source.label === '原始录音' ? '<p class="meta">原声保留在私书与完整备份中；本书未附录音文件。</p>' : ''}</section>`).join('')}</section>`;
}

function navigation(book: BookDocument, epub: boolean): string {
  const parallel = book.options.includeParallelVolume && parallelPages(book).length > 0;
  const letters = book.options.includeLetters && book.letters.length > 0;
  return `<nav ${epub ? 'epub:type="toc" id="toc"' : 'aria-label="目录"'}><h2>目录</h2><ol>${book.chapters.map((chapter, index) => `<li><a href="${epub ? `chapter-${index + 1}.xhtml` : ''}#month-${chapter.month}">${chapterTitle(chapter.month)}</a><ol>${chapter.pages.map((page) => `<li><a href="${epub ? `chapter-${index + 1}.xhtml` : ''}#${pageAnchor(page)}">${page.date} · ${escapeXml(currentVersion(page).title)}</a></li>`).join('')}</ol></li>`).join('')}${parallel ? `<li><a href="${epub ? 'parallel.xhtml' : ''}#parallel-volume">平行卷 · 全部为虚构</a></li>` : ''}${letters ? `<li><a href="${epub ? 'letters.xhtml' : ''}#letters">人间来信附录 · 私密</a></li>` : ''}${book.sources.length ? `<li><a href="${epub ? 'sources.xhtml' : ''}#sources">原始依据摘录</a></li>` : ''}</ol></nav>`;
}

export function renderPrintHtml(book: BookDocument): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'" /><title>${escapeXml(book.title)}</title><style>${css}</style></head><body>${cover(book)}${navigation(book, false)}${book.chapters.map((chapter) => `<section class="chapter" id="month-${chapter.month}"><h2>${chapterTitle(chapter.month)}</h2>${renderPortrait(book, chapter.month, false)}${chapter.pages.map((page) => renderPage(book, page, false)).join('')}</section>`).join('')}${renderParallelVolume(book)}${renderLetters(book)}${renderSources(book)}</body></html>`;
}

function xhtml(title: string, body: string): Uint8Array {
  return strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh-CN" xml:lang="zh-CN"><head><meta charset="utf-8" /><title>${escapeXml(title)}</title><link rel="stylesheet" type="text/css" href="book.css" /></head><body>${body}</body></html>`,
  );
}

export function createEpub(book: BookDocument): Uint8Array {
  const files: Zippable = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml" /></rootfiles></container>',
    ),
    'EPUB/book.css': strToU8(css),
    'EPUB/cover.xhtml': xhtml(book.title, cover(book)),
    'EPUB/nav.xhtml': xhtml('目录', navigation(book, true)),
  };
  const manifest = [
    '<item id="css" href="book.css" media-type="text/css" />',
    '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml" />',
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />',
  ];
  const spine = ['<itemref idref="cover" />', '<itemref idref="nav" />'];
  for (const [index, chapter] of book.chapters.entries()) {
    const name = `chapter-${index + 1}`;
    files[`EPUB/${name}.xhtml`] = xhtml(
      chapterTitle(chapter.month),
      `<section class="chapter" id="month-${chapter.month}"><h2>${chapterTitle(chapter.month)}</h2>${renderPortrait(book, chapter.month, true)}${chapter.pages.map((page) => renderPage(book, page, true)).join('')}</section>`,
    );
    manifest.push(`<item id="${name}" href="${name}.xhtml" media-type="application/xhtml+xml" />`);
    spine.push(`<itemref idref="${name}" />`);
  }
  if (book.sources.length) {
    files['EPUB/sources.xhtml'] = xhtml('原始依据摘录', renderSources(book));
    manifest.push('<item id="sources" href="sources.xhtml" media-type="application/xhtml+xml" />');
    spine.push('<itemref idref="sources" />');
  }
  if (book.options.includeParallelVolume && parallelPages(book).length) {
    files['EPUB/parallel.xhtml'] = xhtml('平行卷 · 全部为虚构', renderParallelVolume(book));
    manifest.push('<item id="parallel" href="parallel.xhtml" media-type="application/xhtml+xml" />');
    spine.push('<itemref idref="parallel" />');
  }
  if (book.options.includeLetters && book.letters.length) {
    files['EPUB/letters.xhtml'] = xhtml('人间来信附录 · 私密', renderLetters(book));
    manifest.push('<item id="letters" href="letters.xhtml" media-type="application/xhtml+xml" />');
    spine.push('<itemref idref="letters" />');
  }
  book.images.forEach((image, index) => {
    files[`EPUB/${image.path}`] = [image.bytes, { level: 0 }];
    manifest.push(`<item id="photo-${index + 1}" href="${image.path}" media-type="${image.mimeType}" />`);
  });
  files['EPUB/package.opf'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="zh-CN"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">${escapeXml(book.identifier)}</dc:identifier><dc:title>${escapeXml(book.title)}</dc:title><dc:language>zh-CN</dc:language><dc:creator>生平 · 私书</dc:creator><meta property="dcterms:modified">${escapeXml(book.modified)}</meta></metadata><manifest>${manifest.join('')}</manifest><spine>${spine.join('')}</spine></package>`,
  );
  return zipSync(files, { level: 6 });
}

/** Validate the package-level invariants we can check without an external
 * EPUB reader. This deliberately does not claim EPUBCheck or reader
 * compatibility; it catches broken containers, manifests, spine references
 * and internal links before an export is handed to a user. */
export function validateEpubStructure(bytes: Uint8Array): EpubValidationReport {
  const files = unzipSync(bytes);
  const names = Object.keys(files);
  const required = ['mimetype', 'META-INF/container.xml', 'EPUB/package.opf', 'EPUB/nav.xhtml'];
  for (const name of required) if (!files[name]) throw new Error(`EPUB_MISSING:${name}`);
  if (strFromU8(files.mimetype!).trim() !== 'application/epub+zip') throw new Error('EPUB_MIMETYPE_INVALID');
  const container = strFromU8(files['META-INF/container.xml']!);
  const rootPath = container.match(/full-path="([^"]+)"/)?.[1];
  if (rootPath !== 'EPUB/package.opf') throw new Error('EPUB_ROOTFILE_INVALID');
  const opf = strFromU8(files['EPUB/package.opf']!);
  const manifest = [...opf.matchAll(/<item\b[^>]*\bid="([^"]+)"[^>]*\bhref="([^"]+)"[^>]*>/g)].map(
    (match) => ({ id: match[1]!, href: match[2]! }),
  );
  const spine = [...opf.matchAll(/<itemref\b[^>]*\bidref="([^"]+)"[^>]*>/g)].map((match) => match[1]!);
  if (!manifest.length || !spine.length) throw new Error('EPUB_MANIFEST_OR_SPINE_EMPTY');
  const manifestIds = new Set(manifest.map((item) => item.id));
  if (spine.some((id) => !manifestIds.has(id))) throw new Error('EPUB_SPINE_REFERENCE_INVALID');
  for (const item of manifest) {
    if (item.href.includes('://') || item.href.startsWith('../')) throw new Error('EPUB_EXTERNAL_REFERENCE');
    const path = `EPUB/${item.href.split('#')[0]}`;
    if (!files[path]) throw new Error(`EPUB_MANIFEST_FILE_MISSING:${path}`);
  }
  const warnings: string[] = [];
  const normalize = (value: string) => {
    const parts: string[] = [];
    for (const part of value.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop();
      else parts.push(part);
    }
    return parts.join('/');
  };
  for (const name of names.filter((item) => item.endsWith('.xhtml'))) {
    const body = strFromU8(files[name]!);
    for (const match of body.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const target = match[1]!;
      if (target.includes('://') || target.startsWith('data:')) continue;
      const relative = target.split('#')[0];
      if (!relative) continue;
      const base = name.slice(0, name.lastIndexOf('/') + 1);
      const resolved = normalize(`${base}${relative}`);
      if (!files[resolved]) warnings.push(`EPUB_LINK_MISSING:${name}:${target}`);
    }
  }
  return { files: names.sort(), manifestEntries: manifest.length, spineEntries: spine.length, warnings };
}
