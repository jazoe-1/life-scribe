import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, strFromU8 } from 'fflate';

const workspace = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const input = process.argv[2];
if (!input) {
  process.stderr.write('Usage: pnpm check:epub <file.epub>\n');
  process.exit(2);
}
const bytes = new Uint8Array(await readFile(path.resolve(process.cwd(), input)));
const files = unzipSync(bytes);
const names = Object.keys(files);
const required = ['mimetype', 'META-INF/container.xml', 'EPUB/package.opf', 'EPUB/nav.xhtml'];
for (const name of required) if (!files[name]) throw new Error(`EPUB_MISSING:${name}`);
if (strFromU8(files.mimetype).trim() !== 'application/epub+zip') throw new Error('EPUB_MIMETYPE_INVALID');
const container = strFromU8(files['META-INF/container.xml']);
if (container.match(/full-path="([^"]+)"/)?.[1] !== 'EPUB/package.opf') throw new Error('EPUB_ROOTFILE_INVALID');
const opf = strFromU8(files['EPUB/package.opf']);
const manifest = [...opf.matchAll(/<item\b[^>]*\bid="([^"]+)"[^>]*\bhref="([^"]+)"[^>]*>/g)].map((m) => ({ id: m[1], href: m[2] }));
const spine = [...opf.matchAll(/<itemref\b[^>]*\bidref="([^"]+)"[^>]*>/g)].map((m) => m[1]);
const ids = new Set(manifest.map((item) => item.id));
if (!manifest.length || !spine.length || spine.some((id) => !ids.has(id))) throw new Error('EPUB_MANIFEST_OR_SPINE_INVALID');
for (const item of manifest) {
  if (item.href.includes('://') || item.href.startsWith('../')) throw new Error('EPUB_EXTERNAL_REFERENCE');
  const target = `EPUB/${item.href.split('#')[0]}`;
  if (!files[target]) throw new Error(`EPUB_MANIFEST_FILE_MISSING:${target}`);
}
const warnings = [];
for (const name of names.filter((item) => item.endsWith('.xhtml'))) {
  const body = strFromU8(files[name]);
  for (const match of body.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const target = match[1];
    if (target.includes('://') || target.startsWith('data:')) continue;
    const relative = target.split('#')[0];
    if (!relative) continue;
    const base = name.slice(0, name.lastIndexOf('/') + 1);
    const resolved = path.posix.normalize(`${base}${relative}`);
    if (!files[resolved]) warnings.push(`EPUB_LINK_MISSING:${name}:${target}`);
  }
}
await mkdir(path.join(workspace, '.work'), { recursive: true });
const report = { passed: true, checkedAt: new Date().toISOString(), file: path.resolve(process.cwd(), input), files: names.sort(), manifestEntries: manifest.length, spineEntries: spine.length, warnings, note: 'Package-level checks only; this does not replace EPUBCheck or external-reader testing.' };
await writeFile(path.join(workspace, '.work', 'epub-check-result.json'), JSON.stringify(report, null, 2));
process.stdout.write(`EPUB package structure check passed. Artifacts: .work/epub-check-result.json\n`);
