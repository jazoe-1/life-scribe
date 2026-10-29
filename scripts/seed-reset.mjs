import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

const workspace = process.cwd();
const configured = process.env.DATA_DIRECTORY?.trim();
const directory = path.resolve(workspace, configured || 'data/server');
const relative = path.relative(workspace, directory);
if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
  throw new Error(`REFUSE_RESET_OUTSIDE_WORKSPACE:${directory}`);
}
if (process.env.DATABASE_URL) {
  throw new Error('REFUSE_FILE_SEED_RESET_WITH_DATABASE_URL_USE_PSQL_OR_A_DISPOSABLE_DATABASE');
}

await rm(directory, { recursive: true, force: true });
await mkdir(path.join(directory, 'vaults'), { recursive: true });
process.stdout.write(`Local seed reset complete: ${directory}\n`);
