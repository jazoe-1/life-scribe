import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AiError, type DraftTask, type DraftResult, type ModelConfig } from '@life/ai';
import { DataCipher, FileRepository, MemoryRepository, type Repository } from './repository';
import { DraftService, type Executor } from './service';
import { modelDisclosure } from './disclosure';
import { feeRecord, billingPage } from './billing';
import { createApp } from './app';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const token = 'a'.repeat(72);
const owner = createHash('sha256').update(token).digest('hex');
const admin = 'f'.repeat(64);
const config: ModelConfig = {
  baseUrl: 'https://fixture.invalid/secret-path',
  apiKey: 'PRIVATE-API-KEY',
  model: 'billing-fixture',
  inputPriceMicros: 1,
  outputPriceMicros: 5,
};
const task = (id = 'billing-job'): DraftTask => ({
  id,
  evidence: [
    {
      id: 'e1',
      type: 'text',
      text: 'PRIVATE-BILLING-ORIGINAL',
      occurredOn: '2026-10-25',
      capturedAt: '2026-10-25T12:00:00Z',
      importedAt: '2026-10-25T12:00:00Z',
      timezone: 'UTC',
      dateSource: 'user',
      revision: 1,
    },
  ],
  enrichments: [],
  assets: [],
  allowImagination: false,
  monthlyBudgetMicros: 1000000,
  authorizedDisclosure: modelDisclosure(config).revision,
});
const result: DraftResult = {
  draft: {
    title: '测试页',
    statements: [{ text: 'PRIVATE-BILLING-ORIGINAL', kind: 'reported', evidenceIds: ['e1'] }],
    imaginedText: '',
  },
  enrichments: [],
  model: config.model,
  inputTokens: 100,
  outputTokens: 20,
  costMicros: 200,
};
async function failed(repo: Repository = new MemoryRepository(), partial = 0) {
  const execute = vi.fn<Executor>(async (_task, _config, hooks) => {
    await hooks!.beforeCall!('draft', 'drafting');
    if (partial) {
      await hooks!.onUsage!({
        stepId: 'draft',
        taskType: 'draft',
        model: config.model,
        inputTokens: 100,
        outputTokens: 20,
        costMicros: partial,
      });
      await hooks!.beforeCall!('verify', 'checking');
    }
    throw new AiError('MODEL_TIMEOUT_UNCERTAIN');
  });
  const service = new DraftService(repo, config, execute);
  await service.create(owner, task());
  await service.process(owner, 'billing-job');
  return { repo, service, execute, record: feeRecord((await repo.read(owner)).jobs['billing-job']!) };
}
const resolution = (revision: number, costMicros = 0, id = 'invoice-1') => ({
  id,
  expectedRevision: revision,
  costMicros,
  reference: 'fixture-invoice-line-1',
  note: '已按合成账单逐项核对。',
});

it('keeps uncertain holds unchanged when a user requests review, and retries the same request idempotently', async () => {
  const { repo, service, record, execute } = await failed(undefined, 200);
  expect(record.status).toBe('uncertain');
  expect(record.recordedMicros).toBe(200);
  expect(record.heldMicros).toBeGreaterThan(0);
  const request = { id: 'review-1', expectedRevision: record.revision, reason: '响应超时，请核对最终账单。' };
  const first = await service.billing.requestReview(owner, record.jobId, request);
  const again = await service.billing.requestReview(owner, record.jobId, request);
  expect(first.reviews).toHaveLength(1);
  expect(again).toEqual(first);
  expect(first.status).toBe('review-requested');
  expect(first.heldMicros).toBe(record.heldMicros);
  expect(Object.values((await repo.read(owner)).budget)[0]).toEqual({
    reserved: record.heldMicros,
    spent: 200,
  });
  await expect(
    service.billing.requestReview(owner, record.jobId, { ...request, reason: 'changed' }),
  ).rejects.toThrow('IDEMPOTENCY_CONFLICT');
  await service.process(owner, record.jobId);
  expect(execute).toHaveBeenCalledTimes(1);
});

it('records zero-cost uncertainty explicitly and serializes competing review requests', async () => {
  const { repo, service, record } = await failed();
  await repo.mutate(owner, (tenant) => {
    const job = tenant.jobs[record.jobId]!;
    tenant.budget[job.month]!.reserved = 0;
    job.estimatedMicros = 0;
    job.heldMicros = 0;
    job.reservationHeld = false;
  });
  expect(feeRecord((await repo.read(owner)).jobs[record.jobId]!).status).toBe('uncertain');
  const outcomes = await Promise.allSettled(
    ['one', 'two'].map((id) =>
      service.billing.requestReview(owner, record.jobId, {
        id,
        expectedRevision: record.revision,
        reason: '合成核对申请',
      }),
    ),
  );
  expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
  expect(outcomes.find((item) => item.status === 'rejected')).toMatchObject({
    reason: { code: 'BILLING_CHANGED' },
  });
});

it('separates operator permission from installation credentials and returns only source-free billing metadata', async () => {
  const { repo, service, record } = await failed();
  const app = createApp(service, async () => {}, undefined, admin);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const list = await app.request('/v1/billing', { headers });
  expect(list.status).toBe(200);
  expect(list.headers.get('Cache-Control')).toBe('private, no-store');
  const raw = await list.text();
  for (const privateValue of ['PRIVATE-BILLING-ORIGINAL', 'PRIVATE-API-KEY', 'secret-path', 'inputHash'])
    expect(raw).not.toContain(privateValue);
  expect(JSON.parse(raw).items[0].jobId).toBe(record.jobId);
  expect(
    (
      await app.request(`/v1/billing/${record.jobId}`, {
        headers: { Authorization: `Bearer ${'b'.repeat(72)}` },
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await app.request(`/internal/billing/${owner}/${record.jobId}/resolve`, {
        method: 'POST',
        headers,
        body: JSON.stringify(resolution(record.revision)),
      })
    ).status,
  ).toBe(401);
  expect(
    (
      await app.request(`/v1/billing/${record.jobId}/resolve`, {
        method: 'POST',
        headers,
        body: JSON.stringify(resolution(record.revision)),
      })
    ).status,
  ).toBe(404);
  const denied = await app.request(`/v1/billing/${record.jobId}/reviews`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: 'bad', expectedRevision: record.revision, reason: 'test', costMicros: 0 }),
  });
  expect(denied.status).toBe(400);
  const disabled = createApp(service, async () => {});
  expect(
    (await disabled.request('/internal/billing', { headers: { Authorization: `Bearer ${admin}` } })).status,
  ).toBe(404);
  const operatorList = await app.request('/internal/billing', {
    headers: { Authorization: `Bearer ${admin}` },
  });
  expect(operatorList.status).toBe(200);
  expect((await operatorList.json()).items[0].owner).toBe(owner);
  const allowed = await app.request(`/internal/billing/${owner}/${record.jobId}/resolve`, {
    method: 'POST',
    headers: { ...headers, Authorization: `Bearer ${admin}` },
    body: JSON.stringify(resolution(record.revision)),
  });
  expect(allowed.status).toBe(200);
  expect((await allowed.json()).status).toBe('confirmed');
  expect(Object.values((await repo.read(owner)).budget)[0]).toEqual({ spent: 0, reserved: 0 });
  expect(() => createApp(service, async () => {}, undefined, 'weak')).toThrow('INVALID_BILLING_ADMIN_TOKEN');
});

it('adjusts the original month exactly once, retains corrections, and records a real amount even above the estimate', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-31T23:59:00Z'));
  const { repo, service, record } = await failed(undefined, 200);
  vi.setSystemTime(new Date('2026-11-01T00:01:00Z'));
  const first = await service.billing.resolve(owner, record.jobId, resolution(record.revision, 0));
  expect(first.knownUsageMicros).toBe(200);
  expect(first.recordedMicros).toBe(0);
  expect(first.heldMicros).toBe(0);
  const correction = resolution(first.revision, 2000000, 'invoice-correction');
  const corrected = await service.billing.resolve(owner, record.jobId, correction);
  const replay = await service.billing.resolve(owner, record.jobId, correction);
  expect(replay).toEqual(corrected);
  expect(corrected.resolutions).toHaveLength(2);
  const tenant = await repo.read(owner);
  expect(tenant.budget['2026-10']).toEqual({ reserved: 0, spent: 2000000 });
  expect(tenant.budget['2026-11']).toBeUndefined();
  await expect(
    service.billing.resolve(owner, record.jobId, { ...correction, costMicros: 1 }),
  ).rejects.toThrow('IDEMPOTENCY_CONFLICT');
  await expect(
    service.billing.resolve(owner, record.jobId, resolution(first.revision, 1, 'stale')),
  ).rejects.toThrow('BILLING_CHANGED');
  // Replaying an older confirmation does not roll back a later correction.
  expect(
    (await service.billing.resolve(owner, record.jobId, resolution(record.revision, 0))).recordedMicros,
  ).toBe(2000000);
  vi.setSystemTime(new Date('2026-10-31T23:59:30Z'));
  await expect(service.create(owner, task('next-task'))).rejects.toThrow('BUDGET_EXCEEDED');
});

it('serializes concurrent operator confirmations without double releasing a reservation', async () => {
  const { repo, service, record } = await failed();
  const outcomes = await Promise.allSettled(
    [100, 200].map((cost, index) =>
      service.billing.resolve(owner, record.jobId, resolution(record.revision, cost, `invoice-${index}`)),
    ),
  );
  expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
  const confirmed = feeRecord((await repo.read(owner)).jobs[record.jobId]!);
  expect(confirmed.resolutions).toHaveLength(1);
  expect(Object.values((await repo.read(owner)).budget)[0]).toEqual({
    reserved: 0,
    spent: confirmed.recordedMicros,
  });
});

it('refuses to reconcile a cancelled task until its live execution has ended', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let began!: () => void;
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  const repo = new MemoryRepository();
  const service = new DraftService(repo, config, async (_task, _config, hooks) => {
    await hooks!.beforeCall!('draft', 'drafting');
    began();
    await gate;
    return result;
  });
  await service.create(owner, task());
  const process = service.process(owner, 'billing-job');
  await started;
  await service.cancel(owner, 'billing-job');
  const running = feeRecord((await repo.read(owner)).jobs['billing-job']!);
  expect(running.canResolve).toBe(false);
  await expect(service.billing.resolve(owner, running.jobId, resolution(running.revision))).rejects.toThrow(
    'BILLING_BUSY',
  );
  release();
  await process;
  const stopped = feeRecord((await repo.read(owner)).jobs[running.jobId]!);
  expect(stopped.canResolve).toBe(true);
  expect((await repo.read(owner)).jobs[running.jobId]!.result).toBeUndefined();
  const settled = await service.billing.resolve(owner, running.jobId, resolution(stopped.revision, 200));
  expect(settled.recordedMicros).toBe(200);
});

it('fences an abandoned execution, and reopens reconciliation when late usage arrives after confirmation', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-26T12:00:00Z'));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let began!: () => void;
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  const repo = new MemoryRepository();
  const steps: string[] = [];
  const service = new DraftService(repo, config, async (_task, _config, hooks) => {
    await hooks!.beforeCall!('draft', 'drafting');
    steps.push('draft');
    began();
    await gate;
    await hooks!.onUsage!({
      stepId: 'draft',
      taskType: 'draft',
      model: config.model,
      inputTokens: 200,
      outputTokens: 20,
      costMicros: 300,
    });
    await hooks!.beforeCall!('verify', 'checking');
    steps.push('verify');
    return result;
  });
  await service.create(owner, task());
  const process = service.process(owner, 'billing-job');
  await started;
  vi.setSystemTime(new Date('2026-10-26T12:06:00Z'));
  await service.sweep(async () => {});
  const abandoned = feeRecord((await repo.read(owner)).jobs['billing-job']!);
  expect(abandoned).toMatchObject({ taskStatus: 'failed', status: 'uncertain', canResolve: true });
  const first = await service.billing.resolve(owner, abandoned.jobId, resolution(abandoned.revision, 200));
  release();
  await process;
  const late = feeRecord((await repo.read(owner)).jobs[abandoned.jobId]!);
  expect(late).toMatchObject({
    status: 'review-required',
    recordedMicros: 200,
    knownUsageMicros: 300,
    taskStatus: 'failed',
  });
  expect(late.heldMicros).toBeGreaterThan(0);
  expect((await repo.read(owner)).jobs[abandoned.jobId]!.result).toBeUndefined();
  expect(steps).toEqual(['draft']);
  const second = await service.billing.resolve(
    owner,
    late.jobId,
    resolution(late.revision, 300, 'invoice-late'),
  );
  expect(second.resolutions[0]!.revision).toBe(first.revision);
  expect(Object.values((await repo.read(owner)).budget)[0]).toEqual({ spent: 300, reserved: 0 });
});

it('rechecks progress inside the transaction before abandoning a worker from an older read', async () => {
  const repo = new MemoryRepository();
  const service = new DraftService(repo, config, async () => result);
  await service.create(owner, task());
  await repo.mutate(owner, (tenant) => {
    const job = tenant.jobs['billing-job']!;
    job.status = 'running';
    job.executionId = 'active';
    job.progressAt = '2020-01-01T00:00:00Z';
  });
  const read = repo.read.bind(repo);
  vi.spyOn(repo, 'read').mockImplementationOnce(async (target) => {
    const stale = await read(target);
    await repo.mutate(target, (tenant) => {
      tenant.jobs['billing-job']!.progressAt = new Date().toISOString();
    });
    return stale;
  });
  await service.sweep(async () => {});
  expect((await read(owner)).jobs['billing-job']!.status).toBe('running');
});

it('persists review and confirmation history encrypted, independently of deleted source material', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'life-billing-'));
  const cipher = new DataCipher(randomBytes(32));
  const { repo, service, record } = await failed(new FileRepository(directory, cipher));
  const reviewed = await service.billing.requestReview(owner, record.jobId, {
    id: 'private-review',
    expectedRevision: record.revision,
    reason: 'PRIVATE-BILLING-REVIEW-NOTE',
  });
  await service.removeEvidence(owner, 'e1');
  const current = feeRecord((await repo.read(owner)).jobs[record.jobId]!);
  expect(current.revision).toBeGreaterThan(reviewed.revision);
  await service.billing.resolve(owner, current.jobId, resolution(current.revision, 123));
  const reopened = new FileRepository(directory, cipher);
  const stored = await reopened.read(owner);
  expect(stored.jobs[record.jobId]!.task).toBeUndefined();
  expect(feeRecord(stored.jobs[record.jobId]!).recordedMicros).toBe(123);
  expect(feeRecord(stored.jobs[record.jobId]!).reviews[0]!.reason).toBe('PRIVATE-BILLING-REVIEW-NOTE');
  const raw = await readFile(path.join(directory, `${owner}.json`), 'utf8');
  expect(raw).not.toContain('PRIVATE-BILLING-REVIEW-NOTE');
  expect(raw).not.toContain('fixture-invoice-line-1');
});

it('paginates task-level billing without truncating a month or leaking the original task payload', async () => {
  const repo = new MemoryRepository();
  const service = new DraftService(repo, config);
  for (let index = 0; index < 55; index++)
    await service.create(owner, {
      ...task(`task-${String(index).padStart(2, '0')}`),
      monthlyBudgetMicros: 1000000000,
    });
  const tenant = await repo.read(owner);
  const first = billingPage(tenant);
  const next = billingPage(tenant, first.nextCursor);
  expect(first.items).toHaveLength(50);
  expect(next.items).toHaveLength(5);
  expect(new Set([...first.items, ...next.items].map((item) => item.jobId)).size).toBe(55);
  expect(next.nextCursor).toBeUndefined();
  expect(billingPage(tenant, undefined, '2000-01').items).toEqual([]);
  expect(JSON.stringify(first)).not.toContain('PRIVATE-BILLING-ORIGINAL');
});

it('exports the full selected ledger from one snapshot, with explicit estimate/confirmation context', async () => {
  const repo = new MemoryRepository();
  const service = new DraftService(repo, config);
  for (let index = 0; index < 55; index++)
    await service.create(owner, { ...task(`export-${index}`), monthlyBudgetMicros: 1000000000 });
  const app = createApp(service, async () => {});
  const headers = { Authorization: `Bearer ${token}` };
  const response = await app.request('/v1/billing/export?kind=diary', { headers });
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  const report = await response.json();
  expect(report.records).toHaveLength(55);
  expect(report).toMatchObject({
    format: 'life-scribe-fees-v1',
    currency: 'CNY',
    notice: '费用估算与人工核定记录，不是付款凭证。',
  });
  expect(JSON.stringify(report)).not.toContain('PRIVATE-BILLING-ORIGINAL');
  expect((await (await app.request('/v1/billing/export?kind=share', { headers })).json()).records).toEqual(
    [],
  );
  expect((await app.request('/v1/billing?day=2026-02-30', { headers })).status).toBe(400);
});

it('runs the operator CLI against the authenticated API without exposing keys or source text', async () => {
  const { service, record } = await failed();
  const app = createApp(service, async () => {}, undefined, admin);
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('NO_TEST_PORT');
  const run = (args: string[], key = admin) =>
    new Promise<{ code: number | null; output: string; error: string }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url)),
          fileURLToPath(new URL('./billing-cli.ts', import.meta.url)),
          ...args,
        ],
        {
          env: {
            ...process.env,
            BILLING_ADMIN_TOKEN: key,
            BILLING_API_URL: `http://127.0.0.1:${address.port}`,
          },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let output = '';
      let error = '';
      child.stdout.setEncoding('utf8').on('data', (part) => {
        output += part;
      });
      child.stderr.setEncoding('utf8').on('data', (part) => {
        error += part;
      });
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('CLI_TEST_TIMEOUT'));
      }, 10000);
      child.once('error', (failure) => {
        clearTimeout(timer);
        reject(failure);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve({ code, output, error });
      });
    });
  try {
    const listed = await run(['list']);
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.output).items[0].record.jobId).toBe(record.jobId);
    const directory = await mkdtemp(path.join(tmpdir(), 'life-billing-cli-'));
    const input = path.join(directory, 'resolution.json');
    await writeFile(
      input,
      JSON.stringify({ owner, jobId: record.jobId, resolution: resolution(record.revision, 321) }),
    );
    const resolved = await run(['resolve', input]);
    expect(resolved.code).toBe(0);
    expect(JSON.parse(resolved.output).recordedMicros).toBe(321);
    const shown = await run(['show', owner, record.jobId]);
    expect(shown.code).toBe(0);
    expect(JSON.parse(shown.output).resolutions).toHaveLength(1);
    const denied = await run(['list'], '');
    expect(denied.code).toBe(1);
    for (const result of [listed, resolved, shown, denied])
      for (const privateValue of [admin, 'PRIVATE-API-KEY', 'PRIVATE-BILLING-ORIGINAL'])
        expect(result.output + result.error).not.toContain(privateValue);
  } finally {
    if ('closeAllConnections' in server) server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
