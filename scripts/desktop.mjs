import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
env[pathKey] = `${path.dirname(process.execPath)}${path.delimiter}${env[pathKey] || ''}`;
const localCargo = path.join(root, '.work/toolchains/cargo');
if (process.platform === 'win32' && existsSync(path.join(localCargo, 'bin/cargo.exe'))) {
  env.CARGO_HOME = localCargo;
  env.RUSTUP_HOME = path.join(root, '.work/toolchains/rustup');
  env[pathKey] = `${path.join(localCargo, 'bin')}${path.delimiter}${env[pathKey] || ''}`;
}
const [action = 'dev', ...args] = process.argv.slice(2);
let command, parameters;
if (action === 'test') {
  command = 'cargo';
  parameters = ['test', '--locked', '--manifest-path', 'apps/desktop/src-tauri/Cargo.toml', '--lib', ...args];
} else if (action === 'fmt') {
  command = 'cargo'; parameters = ['fmt', '--manifest-path', 'apps/desktop/src-tauri/Cargo.toml', ...args];
} else {
  if (!process.env.npm_execpath) throw new Error('Run this command through pnpm.');
  command = process.execPath;
  parameters = [process.env.npm_execpath, '--filter', '@life/desktop', action, ...args];
}
const child = spawn(command, parameters, { cwd: root, env, stdio: 'inherit', windowsHide: true });
child.on('error', (error) => { process.stderr.write(`Desktop command could not start: ${error.code || 'UNKNOWN'}\n`); process.exitCode = 1; });
child.on('close', (code) => { process.exitCode = code ?? 1; });
