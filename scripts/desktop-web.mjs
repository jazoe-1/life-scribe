import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const project = path.join(workspace, 'apps/mobile');
const occupied = await new Promise((resolve, reject) => {
  const socket = connect({ host: '127.0.0.1', port: 8081 });
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', (error) => { socket.destroy(); if (error.code === 'ECONNREFUSED') resolve(false); else reject(error); });
  socket.setTimeout(3000, () => { socket.destroy(); reject(new Error('Could not verify the development server on port 8081.')); });
});
if (occupied) {
  const response = await fetch('http://127.0.0.1:8081/', { headers: { 'expo-platform': 'ios', Accept: 'application/expo+json' }, signal: AbortSignal.timeout(15000) });
  const manifest = await response.json();
  const normalize = (value) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  const runningProject = manifest.extra?.expoGo?.developer?.projectRoot;
  if (!response.ok || typeof runningProject !== 'string' || normalize(runningProject) !== normalize(project)) throw new Error('Port 8081 is occupied by another or unverified project.');
  process.stdout.write('Reusing the running Life Scribe Expo server on port 8081.\n');
} else {
  if (!process.env.npm_execpath) throw new Error('Run the desktop development command through pnpm.');
  const child = spawn(process.execPath, [process.env.npm_execpath, '--filter', '@life/mobile', 'web'], { cwd: workspace, env: process.env, stdio: 'inherit', windowsHide: true });
  child.on('error', () => { process.exitCode = 1; });
  child.on('close', (code) => { process.exitCode = code ?? 1; });
}
