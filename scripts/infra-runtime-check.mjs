import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const composeFile = path.join(workspace, 'infra', 'compose.yaml');
const artifact = path.join(workspace, '.work', 'infra-runtime-result.json');
const projectName = `life-scribe-runtime-${process.pid}`;
const required = process.argv.includes('--required') || process.env.INFRA_RUNTIME_REQUIRED === 'true';
const timeoutMs = Number(process.env.INFRA_RUNTIME_TIMEOUT_MS ?? 10 * 60 * 1000);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function run(command, args, options = {}) {
  const timeout = options.timeoutMs ?? timeoutMs;
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: workspace,
      env: options.env ?? process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: `${stderr}${error.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

function composeArgs(args) {
  return ['compose', '-f', composeFile, '--project-name', projectName, '--profile', 'app', ...args];
}

function parseComposePs(output) {
  const text = output.trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return text
      .split(/\r?\n/)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return undefined;
        }
      })
      .filter(Boolean);
  }
}

async function writeReport(report) {
  await mkdir(path.dirname(artifact), { recursive: true });
  await writeFile(artifact, JSON.stringify(report, null, 2));
}

async function apiHealthy() {
  try {
    const response = await fetch('http://127.0.0.1:4000/health', { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.ok === true && body?.service === 'life-scribe';
  } catch {
    return false;
  }
}

async function waitForApi(attempts = 45) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await apiHealthy()) return true;
    await sleep(2000);
  }
  return false;
}

const startedAt = new Date().toISOString();
const base = {
  checkedAt: startedAt,
  projectName,
  required,
  runtimeChecked: false,
  status: 'skipped',
  passed: false,
  checks: {},
};
const docker = await run('docker', ['version', '--format', '{{.Server.Version}}'], { timeoutMs: 15000 });
if (docker.code !== 0 || !docker.stdout.trim()) {
  const report = {
    ...base,
    reason: 'DOCKER_ENGINE_UNAVAILABLE',
    detail: docker.stderr.trim() || 'Docker engine is not reachable.',
    note: required
      ? 'Runtime verification was required and could not start because the Docker engine is unavailable.'
      : 'Runtime verification was skipped because the Docker engine is unavailable. Static infra checks remain separate.',
  };
  await writeReport(report);
  process.stdout.write(
    `${required ? 'Docker runtime check blocked' : 'Docker runtime check skipped'}: ${report.detail}\nArtifact: .work/infra-runtime-result.json\n`,
  );
  if (required) process.exitCode = 2;
  process.exit();
}

const runtimeEnv = {
  ...process.env,
  POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD || 'life_runtime_check',
  SERVER_DATA_KEY: process.env.SERVER_DATA_KEY || randomBytes(32).toString('base64'),
  POSTGRES_HOST_PORT: process.env.POSTGRES_HOST_PORT || '15432',
  REDIS_HOST_PORT: process.env.REDIS_HOST_PORT || '16379',
};
let report = { ...base, status: 'failed', runtimeChecked: true };
let started = false;
try {
  const config = await run('docker', composeArgs(['config', '--quiet']), { timeoutMs: 60000, env: runtimeEnv });
  report.checks.composeConfig = config.code === 0;
  if (config.code !== 0) throw new Error(`COMPOSE_CONFIG_FAILED:${config.stderr.trim()}`);

  const up = await run('docker', composeArgs(['up', '-d', '--build', '--wait', '--wait-timeout', '180']), {
    timeoutMs,
    env: runtimeEnv,
  });
  started = true;
  report.checks.composeUp = up.code === 0;
  if (up.code !== 0) throw new Error(`COMPOSE_UP_FAILED:${up.stderr.trim()}`);

  const ps = await run('docker', composeArgs(['ps', '--format', 'json']), { timeoutMs: 60000, env: runtimeEnv });
  const services = parseComposePs(ps.stdout);
  const requiredServices = ['postgres', 'redis', 'api', 'worker'];
  report.checks.services = Object.fromEntries(
    requiredServices.map((name) => {
      const service = services.find((item) => item.Service === name || item.Name?.endsWith(`-${name}-1`));
      return [
        name,
        Boolean(service && (service.State === 'running' || service.State === 'Running') && service.ExitCode === 0),
      ];
    }),
  );
  if (Object.values(report.checks.services).some((value) => !value))
    throw new Error(`SERVICE_NOT_RUNNING:${JSON.stringify(report.checks.services)}`);

  report.checks.apiHealth = await waitForApi();
  const redis = await run('docker', composeArgs(['exec', '-T', 'redis', 'redis-cli', 'ping']), {
    timeoutMs: 30000,
    env: runtimeEnv,
  });
  report.checks.redisHealth = redis.code === 0 && redis.stdout.trim() === 'PONG';
  const postgres = await run('docker', composeArgs(['exec', '-T', 'postgres', 'pg_isready', '-U', 'life', '-d', 'life_scribe']), {
    timeoutMs: 30000,
    env: runtimeEnv,
  });
  report.checks.postgresHealth = postgres.code === 0;
  const logs = await run('docker', composeArgs(['logs', '--no-color', '--tail', '100', 'worker']), {
    timeoutMs: 30000,
    env: runtimeEnv,
  });
  report.checks.workerReady = logs.code === 0 && logs.stdout.includes('life-scribe workers ready');
  if (!report.checks.apiHealth || !report.checks.redisHealth || !report.checks.postgresHealth || !report.checks.workerReady)
    throw new Error(`HEALTH_CHECK_FAILED:${JSON.stringify(report.checks)}`);

  const restart = await run('docker', composeArgs(['restart', 'api', 'worker']), {
    timeoutMs: 120000,
    env: runtimeEnv,
  });
  report.checks.restartCommand = restart.code === 0;
  report.checks.restartRecovery = restart.code === 0 && (await waitForApi(30));
  const logsAfterRestart = await run('docker', composeArgs(['logs', '--no-color', '--tail', '100', 'worker']), {
    timeoutMs: 30000,
    env: runtimeEnv,
  });
  report.checks.workerReadyAfterRestart =
    logsAfterRestart.code === 0 && logsAfterRestart.stdout.includes('life-scribe workers ready');
  if (!report.checks.restartCommand || !report.checks.restartRecovery || !report.checks.workerReadyAfterRestart)
    throw new Error(`RESTART_RECOVERY_FAILED:${JSON.stringify(report.checks)}`);

  report.status = 'passed';
  report.passed = true;
  report.note = 'Docker Compose services, dependency health, API readiness, worker readiness and API/worker restart recovery were verified.';
} catch (error) {
  report.status = 'failed';
  report.passed = false;
  report.error = error instanceof Error ? error.message : String(error);
} finally {
  if (started) {
    const down = await run('docker', composeArgs(['down', '--remove-orphans']), {
      timeoutMs: 120000,
      env: runtimeEnv,
    });
    report.checks.cleanup = down.code === 0;
    if (down.code !== 0 && report.status === 'passed') {
      report.status = 'failed';
      report.passed = false;
      report.error = `COMPOSE_CLEANUP_FAILED:${down.stderr.trim()}`;
    }
  }
}
report.finishedAt = new Date().toISOString();
await writeReport(report);
if (report.status === 'passed') {
  process.stdout.write('Docker runtime check passed. Artifact: .work/infra-runtime-result.json\n');
} else {
  process.stderr.write(`Docker runtime check failed: ${report.error ?? 'unknown error'}\nArtifact: .work/infra-runtime-result.json\n`);
  process.exitCode = 1;
}
