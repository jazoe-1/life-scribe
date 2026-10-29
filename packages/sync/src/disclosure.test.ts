import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createVault } from '@life/platform';
import type { ModelDisclosure } from '@life/core';
import { BookController } from './index';

afterEach(() => vi.unstubAllGlobals());
const disclosure: ModelDisclosure = {
  revision: 'a'.repeat(64),
  routes: [
    {
      role: 'text',
      configured: true,
      model: 'test-model',
      endpointOrigin: 'https://model.invalid',
      purpose: 'Fixture only',
      policy: {},
    },
  ],
};
async function controller() {
  const value = new BookController(await createVault(`disclosure-${crypto.randomUUID()}`));
  await value.initialize();
  await value.addEvidence({
    type: 'photo',
    text: '照片背景',
    asset: { base64: 'AQID', mimeType: 'image/png' },
  });
  await value.update((library) => ({ ...library, settings: { ...library.settings, aiPaused: false } }));
  return value;
}

it('checks the authorized disclosure before sending any source or media to a missing job', async () => {
  const value = await controller();
  const requests: { path: string; method: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      const path = new URL(url).pathname;
      requests.push({ path, method: options?.method ?? 'GET' });
      if (path.startsWith('/v1/jobs/')) return Response.json({ error: 'JOB_NOT_FOUND' }, { status: 404 });
      if (path === '/v1/disclosure') return Response.json({ ...disclosure, revision: 'b'.repeat(64) });
      throw new Error('unexpected private upload');
    }),
  );
  const pageId = value.snapshot().pages[0]!.id;
  await expect(value.queueDraft(pageId)).rejects.toThrow('请先查看本次模型服务说明');
  await value.queueDraft(pageId, {
    mediaConsent: { photos: true, audio: false },
    authorizedDisclosure: disclosure.revision,
    authorizedServiceUrl: value.snapshot().settings.apiUrl,
  });
  await vi.waitFor(() => expect(value.snapshot().jobs[0]!.errorCode).toBe('DISCLOSURE_CHANGED'));
  expect(requests.map((request) => request.method)).toEqual(['GET', 'GET']);
  expect(requests.some((request) => request.path.includes('/uploads'))).toBe(false);
  expect(value.snapshot().evidence).toHaveLength(1);
});

it('persists the accepted disclosure receipt on read-only recovery and clears authorization on backup restore', async () => {
  const value = await controller();
  const page = value.snapshot().pages[0]!;
  await value.update((library) => ({
    ...library,
    jobs: [
      {
        id: 'existing',
        pageId: page.id,
        date: page.date,
        evidenceIds: page.evidenceIds,
        inputRevision: page.revision,
        fingerprint: '',
        executionLocation: 'server',
        status: 'running',
        serviceUrl: library.settings.apiUrl,
        authorizedDisclosure: disclosure.revision,
        createdAt: new Date().toISOString(),
      },
    ],
  }));
  const methods: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, options?: RequestInit) => {
      methods.push(options?.method ?? 'GET');
      return Response.json({
        id: 'existing',
        status: 'failed',
        errorCode: 'MODEL_TIMEOUT_UNCERTAIN',
        disclosure,
      });
    }),
  );
  await value.recoverPending();
  expect(methods).toEqual(['GET']);
  expect(value.snapshot().jobs[0]!.disclosure).toEqual(disclosure);
  const raw = await value.exportJson();
  const target = new BookController(await createVault(`restore-disclosure-${crypto.randomUUID()}`));
  await target.initialize();
  await target.importJson(raw);
  expect(target.snapshot().jobs[0]!.authorizedDisclosure).toBeUndefined();
  expect(target.snapshot().jobs[0]!.disclosure).toEqual(disclosure);
});

it('binds an estimate to the connection used for the request and rejects authorization after switching services', async () => {
  const value = await controller();
  const original = value.snapshot().settings.apiUrl;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ estimatedMicros: 100, disclosure, serviceUrl: 'https://injected.invalid' }),
    ),
  );
  const pageId = value.snapshot().pages[0]!.id;
  const estimate = await value.estimate(pageId);
  expect(estimate.serviceUrl).toBe(original);
  await value.update((library) => ({
    ...library,
    settings: { ...library.settings, apiUrl: 'https://different-service.invalid' },
  }));
  await expect(
    value.queueDraft(pageId, {
      authorizedDisclosure: disclosure.revision,
      authorizedServiceUrl: estimate.serviceUrl,
    }),
  ).rejects.toMatchObject({ code: 'SERVICE_CHANGED' });
  expect(value.snapshot().jobs).toHaveLength(0);
  expect(fetch).toHaveBeenCalledTimes(1);
});
