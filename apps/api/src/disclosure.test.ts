import { expect, it, vi } from 'vitest';
import type { DraftResult, DraftTask, ModelConfig } from '@life/ai';
import { createApp } from './app';
import { modelDisclosure, providerPoliciesFromEnv } from './disclosure';
import { MemoryRepository } from './repository';
import { DraftService } from './service';

const config: ModelConfig = {
  baseUrl: 'https://text.invalid/private-route',
  apiKey: 'server-key-only',
  model: 'writer',
  inputPriceMicros: 1,
  outputPriceMicros: 5,
  visionModel: 'checker',
  asrBaseUrl: 'https://audio.invalid/v1',
  asrApiKey: 'audio-key-only',
  asrModel: 'transcriber',
  imageBaseUrl: 'https://images.invalid/v1',
  imageApiKey: 'image-key-only',
  imageModel: 'painter',
  providerPolicies: {
    text: { name: 'Fixture text operator', region: 'Test region', retention: 'Test retention' },
  },
};
function task(current = config): DraftTask {
  return {
    id: 'disclosure-test',
    authorizedDisclosure: modelDisclosure(current).revision,
    evidence: [
      {
        id: 'e1',
        type: 'text',
        text: 'PRIVATE-DISCLOSURE-EVIDENCE',
        occurredOn: '2026-10-25',
        capturedAt: '2026-10-25T12:00:00Z',
        importedAt: '2026-10-25T12:00:00Z',
        timezone: 'UTC',
        dateSource: 'user',
        revision: 1,
      },
    ],
    assets: [],
    enrichments: [],
    allowImagination: false,
    monthlyBudgetMicros: 1000000,
  };
}
const result: DraftResult = {
  draft: {
    title: '原话',
    statements: [{ text: 'PRIVATE-DISCLOSURE-EVIDENCE', evidenceIds: ['e1'], kind: 'reported' }],
    imaginedText: '',
  },
  enrichments: [],
  model: 'writer',
  inputTokens: 10,
  outputTokens: 10,
  costMicros: 60,
};

it('discloses effective destinations without URL credentials, paths, query tokens or API keys', () => {
  const current = structuredClone(config);
  current.baseUrl =
    'https://private-user:private-password@text.invalid/secret-path?token=private-query#private-fragment';
  current.providerPolicies!.text!.privacyUrl = 'https://policy.invalid/info?secret=policy-query';
  const value = modelDisclosure(current);
  expect(value.routes[0]).toMatchObject({
    endpointOrigin: 'https://text.invalid',
    policy: { name: 'Fixture text operator' },
  });
  expect(value.routes[0]!.policy.privacyUrl).toBeUndefined();
  expect(value.routes.find((route) => route.role === 'asr')!.policy).toEqual({});
  const raw = JSON.stringify(value);
  for (const word of [
    'private-user',
    'private-password',
    'secret-path',
    'private-query',
    'private-fragment',
    'server-key-only',
    'audio-key-only',
    'image-key-only',
    'policy-query',
  ])
    expect(raw).not.toContain(word);
  expect(modelDisclosure({ ...current, apiKey: 'rotated-key' }).revision).toBe(value.revision);
  expect(modelDisclosure({ ...current, model: 'new-model' }).revision).not.toBe(value.revision);
});

it('uses only selected processing routes in estimates and does not infer separate-provider policies', () => {
  const base = { textCharacters: 10, evidenceCount: 1, photos: [], audio: [] };
  expect(modelDisclosure(config, base).routes.map((route) => route.role)).toEqual(['text']);
  const image = modelDisclosure(config, { ...base, purpose: 'illustration' });
  expect(image.routes.map((route) => route.role)).toEqual(['text', 'vision', 'image']);
  expect(image.routes.find((route) => route.role === 'vision')!.purpose).toContain('不接收原始照片');
  expect(image.routes.find((route) => route.role === 'image')!.policy).toEqual({});
  const policies = providerPoliciesFromEnv({
    AI_PROVIDER_NAME: 'Gateway',
    AI_DATA_RETENTION: 'Declared retention',
    AI_ASR_PROVIDER_NAME: 'Audio operator',
    AI_API_KEY: 'never-disclosed',
  });
  const effective = modelDisclosure({
    ...config,
    asrBaseUrl: undefined,
    imageBaseUrl: config.baseUrl,
    providerPolicies: policies,
  });
  expect(effective.routes.find((route) => route.role === 'asr')!.policy.name).toBe('Audio operator');
  expect(effective.routes.find((route) => route.role === 'image')!.policy.retention).toBe(
    'Declared retention',
  );
});

it('requires the current disclosure before reserving budget or scheduling a model call', async () => {
  const repo = new MemoryRepository();
  const execute = vi.fn(async () => result);
  const schedule = vi.fn(async () => {});
  const app = createApp(new DraftService(repo, structuredClone(config), execute), schedule);
  const headers = { Authorization: `Bearer ${'a'.repeat(72)}`, 'Content-Type': 'application/json' };
  expect((await app.request('/v1/disclosure')).status).toBe(401);
  const disclosure = await app.request('/v1/disclosure', { headers });
  expect(disclosure.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await disclosure.json()).toEqual(modelDisclosure(config));
  for (const [authorization, error] of [
    [undefined, 'DISCLOSURE_REQUIRED'],
    ['a'.repeat(64), 'DISCLOSURE_CHANGED'],
  ] as const) {
    const response = await app.request('/v1/jobs', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...task(), authorizedDisclosure: authorization }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error });
  }
  expect(schedule).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
  const owners = await repo.owners();
  for (const owner of owners) expect((await repo.read(owner)).budget).toEqual({});
});

it('stops a queued job on a changed worker destination and retains the original disclosure receipt', async () => {
  const repo = new MemoryRepository();
  const current = structuredClone(config);
  const execute = vi.fn(async () => result);
  const service = new DraftService(repo, current, execute);
  const authorized = task(current);
  await service.create('alice', authorized);
  current.baseUrl = 'https://different-worker.invalid/v1';
  await service.process('alice', authorized.id);
  await service.create('alice', authorized);
  await service.process('alice', authorized.id);
  expect(execute).not.toHaveBeenCalled();
  const tenant = await repo.read('alice');
  expect(tenant.jobs[authorized.id]).toMatchObject({
    status: 'failed',
    errorCode: 'DISCLOSURE_CHANGED',
    disclosure: { revision: authorized.authorizedDisclosure },
  });
  expect(tenant.jobs[authorized.id]!.disclosure!.routes[0]!.endpointOrigin).toBe('https://text.invalid');
  expect(Object.values(tenant.budget)[0]).toEqual({ reserved: 0, spent: 0 });
});

it('stops before a later model step when policy changes, preserving only usage already incurred', async () => {
  const repo = new MemoryRepository();
  const current = structuredClone(config);
  const steps: string[] = [];
  const service = new DraftService(repo, current, async (_task, frozen, hooks) => {
    await hooks!.beforeCall!('draft', 'drafting');
    steps.push('draft');
    await hooks!.onUsage!({
      stepId: 'draft',
      taskType: 'draft',
      model: frozen.model,
      inputTokens: 10,
      outputTokens: 10,
      costMicros: 60,
    });
    current.providerPolicies!.text!.retention = 'Changed retention';
    expect(frozen.providerPolicies!.text!.retention).toBe('Test retention');
    await hooks!.beforeCall!('verify', 'checking');
    steps.push('verify');
    return result;
  });
  const authorized = task(current);
  await service.create('alice', authorized);
  await service.process('alice', authorized.id);
  const tenant = await repo.read('alice');
  expect(steps).toEqual(['draft']);
  expect(tenant.jobs[authorized.id]!.errorCode).toBe('DISCLOSURE_CHANGED');
  expect(Object.values(tenant.budget)[0]).toEqual({ reserved: 0, spent: 60 });
});

it('does not add authorization to a legacy queued task during recovery', async () => {
  const repo = new MemoryRepository();
  const execute = vi.fn(async () => result);
  const service = new DraftService(repo, config, execute);
  const authorized = task();
  await service.create('alice', authorized);
  await repo.mutate('alice', (tenant) => {
    delete tenant.jobs[authorized.id]!.task!.authorizedDisclosure;
  });
  await service.process('alice', authorized.id);
  expect(execute).not.toHaveBeenCalled();
  expect((await repo.read('alice')).jobs[authorized.id]!.errorCode).toBe('DISCLOSURE_REQUIRED');
});
