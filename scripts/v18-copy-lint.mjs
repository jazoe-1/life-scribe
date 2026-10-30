import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const workspace = process.cwd();
const roots = ['apps/mobile/src', 'packages/ui/src'].map((item) => path.join(workspace, item));
const ignored = new Set(['node_modules', 'dist', '.expo', '.turbo']);
const extensions = new Set(['.ts', '.tsx', '.js', '.jsx']);
const banned = [
  'OPENING',
  'LIFE SCRIBE',
  'THE PRIVATE LIBRARY',
  'text-protocol-fixture',
  '\u672c\u5730\u534f\u8bae\u5939\u5177',
  '\u5148\u770b\u89c1\u8fc7\u53bb\uff0c\u518d\u60f3\u8bb0\u5f55',
  '\u8fd9\u662f\u4f60\u4ee5\u540e\u4f1a\u770b\u5230\u7684\u6837\u5b50',
  '\u4f60\u7684\u751f\u6d3b\uff0c\u6b63\u5728\u6210\u4e66',
  '\u4e66\u662f\u7ed3\u679c\uff0c\u4e0d\u662f\u4efb\u52a1',
  '\u4f60\u8d1f\u8d23\u751f\u6d3b\uff0c\u6545\u4e8b\u6162\u6162\u957f\u5927',
  '\u4e0d\u7528\u6bcf\u5929\u8bb0\u5f55',
  '\u7b2c\u4e00\u7ae0 \u00b7 \u590f\u5929',
  '\u7b2c\u4e8c\u7ae0 \u00b7 \u79cb\u5929',
  '\u53cc\u9762\u753b\u50cf \u00b7 \u5341\u6708',
  '\u5e73\u884c\u5377 \u00b7 \u6ca1\u6709\u53d1\u751f\u7684\u4eba\u751f',
];

async function filesUnder(root) {
  const result = [];
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (ignored.has(entry.name)) continue;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(fullPath);
      else if (extensions.has(path.extname(entry.name))) result.push(fullPath);
    }
  }
  await visit(root);
  return result;
}

const matches = [];
for (const root of roots) {
  for (const file of await filesUnder(root)) {
    const contents = await readFile(file, 'utf8');
    for (const phrase of banned) {
      if (contents.includes(phrase)) matches.push(`${path.relative(workspace, file)}: ${phrase}`);
    }
  }
}

if (matches.length) {
  console.error('v1.8 copy lint failed:');
  console.error(matches.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`v1.8 copy lint passed (${banned.length} rules)`);
}
