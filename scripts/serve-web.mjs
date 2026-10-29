import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.argv.includes('--skip-build')) {
  if (!process.env.npm_execpath) throw new Error('Run with pnpm test:serve so the current workspace is built first.');
  const built = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [process.env.npm_execpath, 'build:web'], { cwd: workspace, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', resolve);
  });
  if (built !== 0) process.exit(Number(built) || 1);
}

const root = path.join(workspace, 'apps/mobile/dist');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url || '/', 'http://localhost').pathname);
    let file = path.resolve(root, `.${pathname}`);
    if (file !== root && !file.startsWith(`${root}${path.sep}`)) { response.writeHead(403).end(); return; }
    try { if (!(await stat(file)).isFile()) file = path.join(root, 'index.html'); }
    catch { if (path.extname(pathname)) { response.writeHead(404).end(); return; } file = path.join(root, 'index.html'); }
    const bytes = await readFile(file);
    response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.end(bytes);
  } catch { response.writeHead(500).end(); }
});
const port = Number(process.env.PREVIEW_PORT || 8082);
let usingExistingServer = false;
server.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    // Playwright may start a second webServer process during a reused local
    // run. Keep this child alive while the already listening server serves the
    // tests instead of crashing the whole run.
    usingExistingServer = true;
    process.stdout.write(`life-scribe preview already running http://127.0.0.1:${port}\n`);
    return;
  }
  throw error;
});
server.listen(port, '127.0.0.1', () => process.stdout.write(`life-scribe preview http://127.0.0.1:${port}\n`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
process.on('exit', () => {
  if (!usingExistingServer) server.close();
});
