import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compose = await readFile(path.join(workspace, 'infra', 'compose.yaml'), 'utf8');
const checks = {
  services: ['postgres:', 'redis:', 'api:', 'worker:', 'minio:'].every((name) => compose.includes(`  ${name}`)),
  postgresHealthcheck: compose.includes('pg_isready -U life -d life_scribe'),
  redisHealthcheck: compose.includes('redis-cli", "ping'),
  appProfile: compose.includes('profiles: ["app"]'),
  databaseDependency: compose.includes('postgres: { condition: service_healthy }'),
  redisDependency: compose.includes('redis: { condition: service_healthy }'),
  sharedDatabaseUrl: compose.includes('DATABASE_URL: postgresql://life:'),
  sharedRedisUrl: compose.includes('REDIS_URL: redis://redis:6379'),
  sharedServerKey: compose.includes('SERVER_DATA_KEY: ${SERVER_DATA_KEY:-}'),
  sharedMediaVolume: (compose.match(/media_data:\/data/g) ?? []).length >= 2,
  workerCommand: compose.includes('pnpm", "--filter", "@life/worker", "start'),
  restartPolicy: (compose.match(/restart: unless-stopped/g) ?? []).length >= 2,
};

if (Object.values(checks).some((value) => !value))
  throw new Error(`INFRA_COMPOSE_CHECK_FAILED:${JSON.stringify(checks)}`);

await mkdir(path.join(workspace, '.work'), { recursive: true });
const report = {
  passed: true,
  checkedAt: new Date().toISOString(),
  runtimeChecked: false,
  checks,
  note: 'Static compose and worker wiring only; Docker engine, PostgreSQL, Redis and restart recovery still require runtime execution.',
};
await writeFile(path.join(workspace, '.work', 'infra-check-result.json'), JSON.stringify(report, null, 2));
process.stdout.write('Static infrastructure wiring check passed. Artifacts: .work/infra-check-result.json\n');
