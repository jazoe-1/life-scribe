import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { automationPolicySchema, type ModelDisclosure } from '@life/core';
import { createVault } from '@life/platform';
import { BookController, type AutomationExecution } from './index';

afterEach(() => vi.unstubAllGlobals());
const disclosure: ModelDisclosure = {
  revision: 'a'.repeat(64),
  routes: [
    {
      role: 'text',
      configured: true,
      model: 'fixture',
      endpointOrigin: 'https://fixture.invalid',
      purpose: 'Fixture only',
      policy: {},
    },
  ],
};
const month = () => new Date().toISOString().slice(0, 7);
const now = new Date('2026-10-26T18:00:00Z');
const context = (): AutomationExecution => ({
  deadline: Date.now() + 20000,
  environment: async () => ({ online: true, network: 'wifi', charging: true }),
});
type Request = { path: string; method: string; body?: any };
async function fixture(
  options: {
    lostResponse?: boolean;
    uncertain?: boolean;
    spent?: number;
    estimate?: number;
    maxPages?: number;
  } = {},
) {
  const name = `automatic-${crypto.randomUUID()}`;
  const controller = new BookController(await createVault(name));
  await controller.initialize();
  await controller.addEvidence({ type: 'text', text: 'Private original text', date: '2026-10-25' });
  await controller.update((library) => ({
    ...library,
    evidence: library.evidence.map((item) => ({ ...item, importedAt: '2026-10-25T10:00:00Z' })),
  }));
  let lost = options.lostResponse;
  let revision = disclosure.revision;
  const requests: Request[] = [];
  const accepted = new Map<string, object>();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      const request = {
        path,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      };
      requests.push(request);
      if (path === '/v1/disclosure') return Response.json({ ...disclosure, revision });
      if (path === '/v1/usage')
        return Response.json({ months: { [month()]: { spent: options.spent ?? 0, reserved: 0 } } });
      if (path === '/v1/estimate')
        return Response.json({
          estimatedMicros: options.estimate ?? 100,
          configured: true,
          disclosure: { ...disclosure, revision },
        });
      if (path === '/v1/jobs') {
        const task = request.body;
        const result = options.uncertain
          ? { id: task.id, status: 'failed', errorCode: 'MODEL_TIMEOUT_UNCERTAIN' }
          : {
              id: task.id,
              status: 'completed',
              result: {
                draft: {
                  title: 'An authorized page',
                  statements: [
                    {
                      text: 'Private original text',
                      kind: 'reported',
                      evidenceIds: task.evidence.map((item: { id: string }) => item.id),
                    },
                  ],
                  imaginedText: '',
                },
                enrichments: [],
                model: 'fixture',
                inputTokens: 10,
                outputTokens: 10,
                costMicros: 100,
              },
            };
        accepted.set(task.id, result);
        if (lost) {
          lost = false;
          throw new TypeError('response lost after acceptance');
        }
        return Response.json(result);
      }
      if (path.startsWith('/v1/jobs/')) {
        const result = accepted.get(decodeURIComponent(path.slice('/v1/jobs/'.length)));
        if (request.method === 'DELETE') return Response.json({ ok: true });
        return result ? Response.json(result) : Response.json({ error: 'JOB_NOT_FOUND' }, { status: 404 });
      }
      throw new Error(`Unexpected network operation: ${path}`);
    }),
  );
  const policy = automationPolicySchema.parse({
    schedule: 'immediate',
    timezone: 'UTC',
    maxPagesPerWindow: options.maxPages ?? 3,
  });
  await controller.configureAutomation(policy, {
    serviceUrl: controller.snapshot().settings.apiUrl,
    disclosureRevision: disclosure.revision,
    monthlyBudgetMicros: controller.snapshot().settings.monthlyBudgetMicros,
  });
  return {
    controller,
    name,
    policy,
    requests,
    accepted,
    changeDisclosure() {
      revision = 'b'.repeat(64);
    },
  };
}

it('never sends sources or estimates while conditions are unknown, paused, or authorization is revoked', async () => {
  const { controller, requests } = await fixture();
  requests.length = 0;
  await controller.runAutomation(
    { ...context(), environment: async () => ({ online: true, network: 'unknown', charging: true }) },
    now,
  );
  expect(controller.snapshot().automationStatus?.reason).toBe('wifi');
  expect(requests).toEqual([]);
  await controller.saveSettings({ aiPaused: true });
  requests.length = 0;
  await controller.runAutomation(context(), now);
  expect(controller.snapshot().automationStatus?.reason).toBe('paused');
  expect(requests).toEqual([]);
  await controller.saveSettings({ monthlyBudgetMicros: 20000000, aiPaused: false });
  expect(controller.snapshot().settings.automationGrant).toBeUndefined();
  requests.length = 0;
  await controller.runAutomation(context(), now);
  expect(requests).toEqual([]);
});

it('uses source-free estimates, persists a single task and never regenerates its completed page on another wake', async () => {
  const { controller, requests, name } = await fixture();
  await controller.runAutomation(context(), now);
  expect(controller.snapshot().jobs).toHaveLength(1);
  expect(controller.snapshot().jobs[0]?.status).toBe('completed');
  expect(controller.snapshot().pages[0]?.status).toBe('unreviewed');
  expect(JSON.stringify(requests.filter((item) => item.path === '/v1/estimate'))).not.toContain(
    'Private original text',
  );
  const reopened = new BookController(await createVault(name));
  await reopened.initialize({ recoverCaptures: false });
  await reopened.runAutomation(context(), now);
  expect(requests.filter((item) => item.path === '/v1/jobs' && item.method === 'POST')).toHaveLength(1);
  const target = new BookController(await createVault(`automatic-restore-${crypto.randomUUID()}`));
  await target.initialize();
  await target.importJson(await controller.exportJson());
  expect(target.snapshot().settings.automation).toBe(false);
  expect(target.snapshot().settings.automationGrant).toBeUndefined();
});

it('recovers a lost response using only the original task ID after reopening', async () => {
  const { controller, requests, name } = await fixture({ lostResponse: true });
  await controller.runAutomation(context(), now);
  const id = controller.snapshot().jobs[0]!.id;
  expect(controller.snapshot().jobs[0]?.status).toBe('queued');
  const reopened = new BookController(await createVault(name));
  await reopened.initialize({ recoverCaptures: false });
  const beforeRecovery = requests.length;
  await reopened.recoverPending({ includeAutomatic: false });
  expect(requests).toHaveLength(beforeRecovery);
  expect(reopened.snapshot().jobs[0]?.status).toBe('queued');
  await reopened.runAutomation(context(), now);
  expect(reopened.snapshot().jobs[0]?.id).toBe(id);
  expect(reopened.snapshot().jobs[0]?.status).toBe('completed');
  expect(requests.filter((item) => item.path === '/v1/jobs' && item.method === 'POST')).toHaveLength(1);
});

it('does not start a new job for uncertain failures, changed disclosures, or estimates beyond authorization', async () => {
  const uncertain = await fixture({ uncertain: true });
  await uncertain.controller.runAutomation(context(), now);
  await uncertain.controller.runAutomation(context(), now);
  expect(uncertain.requests.filter((item) => item.path === '/v1/jobs')).toHaveLength(1);
  expect(uncertain.controller.snapshot().jobs[0]?.errorCode).toBe('MODEL_TIMEOUT_UNCERTAIN');
  const changed = await fixture();
  changed.changeDisclosure();
  await changed.controller.runAutomation(context(), now);
  expect(changed.controller.snapshot().automationStatus?.reason).toBe('disclosure');
  expect(changed.controller.snapshot().jobs).toHaveLength(0);
  const expensive = await fixture({ estimate: 100001 });
  await expensive.controller.runAutomation(context(), now);
  expect(expensive.controller.snapshot().automationStatus?.reason).toBe('estimate');
  expect(expensive.controller.snapshot().jobs).toHaveLength(0);
});

it('warns at 80 percent, waits at 100 percent, and never fills the next window with a failed page', async () => {
  const warning = await fixture({ spent: 8000000 });
  await warning.controller.runAutomation(context(), now);
  expect(warning.controller.snapshot().automationStatus?.budgetWarning).toBe(true);
  expect(warning.controller.snapshot().jobs).toHaveLength(1);
  const full = await fixture({ spent: 10000000 });
  await full.controller.runAutomation(context(), now);
  expect(full.controller.snapshot().automationStatus?.reason).toBe('budget');
  expect(full.controller.snapshot().jobs).toHaveLength(0);
  expect(full.requests.some((item) => item.path === '/v1/estimate')).toBe(false);
});

it('enforces the durable per-window limit across restarts and protects human edits', async () => {
  const { controller, name, requests } = await fixture({ maxPages: 1 });
  await controller.addEvidence({ type: 'text', text: 'second page', date: '2026-10-24' });
  await controller.addEvidence({ type: 'text', text: 'third page', date: '2026-10-23' });
  await controller.update((library) => ({
    ...library,
    evidence: library.evidence.map((item) => ({ ...item, importedAt: '2026-10-25T10:00:00Z' })),
  }));
  const human = controller.snapshot().pages.find((item) => item.date === '2026-10-24')!;
  await controller.edit(human.id, 'human title', 'human changes');
  await controller.runAutomation(context(), now);
  const reopened = new BookController(await createVault(name));
  await reopened.initialize({ recoverCaptures: false });
  await reopened.runAutomation(context(), now);
  expect(requests.filter((item) => item.path === '/v1/jobs')).toHaveLength(1);
  expect(reopened.snapshot().pages.find((item) => item.date === '2026-10-25')?.status).toBe('original');
  expect(
    reopened
      .snapshot()
      .pages.find((item) => item.id === human.id)
      ?.versions.at(-1)?.source,
  ).toBe('user');
});

it('rechecks durable revocation before uploading any content after a network operation', async () => {
  const { controller, requests, name } = await fixture();
  const other = new BookController(await createVault(name));
  await other.initialize({ recoverCaptures: false });
  const original = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const result = await original(url, init);
      if (new URL(url).pathname.startsWith('/v1/jobs/')) {
        await other.refreshFromVault();
        await other.saveSettings({ aiPaused: true });
      }
      return result;
    }),
  );
  await controller.runAutomation(context(), now);
  expect(requests.some((item) => item.path === '/v1/jobs' || item.path.includes('/uploads'))).toBe(false);
  expect(controller.snapshot().settings.aiPaused).toBe(true);
});

it('allows only one durable automatic task when two runtimes wake together', async () => {
  const { controller, name, requests } = await fixture();
  const other = new BookController(await createVault(name));
  await other.initialize({ recoverCaptures: false });
  await Promise.all([controller.runAutomation(context(), now), other.runAutomation(context(), now)]);
  const reopened = new BookController(await createVault(name));
  await reopened.initialize({ recoverCaptures: false });
  expect(reopened.snapshot().jobs).toHaveLength(1);
  expect(requests.filter((item) => item.path === '/v1/jobs')).toHaveLength(1);
});
