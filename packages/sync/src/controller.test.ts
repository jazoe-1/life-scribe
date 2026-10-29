import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import {
  echoWeekKey,
  evidenceFingerprint,
  emptyPortrait,
  portraitFingerprint,
  shareFingerprint,
  type Job,
} from '@life/core';
import { createVault } from '@life/platform';
import { BookController } from './index';

afterEach(() => vi.unstubAllGlobals());

it('forwards assistant preview confirmation and packaging context', async () => {
  const controller = new BookController(await createVault(`assistant-options-${crypto.randomUUID()}`));
  await controller.initialize();
  let body = '';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, options?: RequestInit) => {
      body = typeof options?.body === 'string' ? options.body : '';
      return Response.json({ threadId: 'assistant-fixture', messages: [] });
    }),
  );
  await controller.sendAssistantMessage('包装成纪录片', 'package', undefined, {
    confirm: false,
    packagingId: controller.snapshot().packaging.selectedId,
  });
  expect(JSON.parse(body)).toMatchObject({
    text: '包装成纪录片',
    action: 'package',
    confirm: false,
    packagingId: controller.snapshot().packaging.selectedId,
  });
});

it('inherits the global letter default only when preparing a new share', async () => {
  const controller = new BookController(await createVault(`share-letter-default-${crypto.randomUUID()}`));
  await controller.initialize();
  await controller.addEvidence({ type: 'text', text: '第一天的记录。', date: '2026-10-25' });
  await controller.saveSettings({ defaultReceiveLetters: true });
  const firstId = await controller.prepareShare(controller.snapshot().pages[0]!.id);
  expect(controller.snapshot().shares.find((share) => share.id === firstId)?.receiveLetters).toBe(true);

  await controller.saveSettings({ defaultReceiveLetters: false });
  await controller.addEvidence({ type: 'text', text: '第二天的记录。', date: '2026-10-26' });
  const secondId = await controller.prepareShare(controller.snapshot().pages[1]!.id);
  expect(controller.snapshot().shares.find((share) => share.id === firstId)?.receiveLetters).toBe(true);
  expect(controller.snapshot().shares.find((share) => share.id === secondId)?.receiveLetters).toBe(false);
});

it('respects the weekly echo limit and persists save/ignore choices', async () => {
  const controller = new BookController(await createVault(`echo-limits-${crypto.randomUUID()}`));
  await controller.initialize();
  await controller.addEvidence({ type: 'text', text: '一页旧记录。', date: '2026-10-25' });
  const pageId = controller.snapshot().pages[0]!.id;
  await controller.update((library) => ({
    ...library,
    opening: { ...library.opening, weeklyLimit: 3 },
  }));
  await controller.refreshOpening();
  await controller.refreshOpening();
  await controller.refreshOpening();
  expect(
    controller.snapshot().opening.weeklyShown.find((item) => item.week === echoWeekKey())?.pageIds,
  ).toEqual([pageId, pageId, pageId]);
  await controller.saveEcho(pageId);
  expect(controller.snapshot().opening.savedPageIds).toContain(pageId);
  await controller.openSavedEcho();
  expect(controller.snapshot().opening.pageId).toBe(pageId);
  await controller.ignoreEcho(pageId);
  expect(controller.snapshot().opening.ignoredPageIds).toContain(pageId);
  expect(controller.snapshot().opening.savedPageIds).not.toContain(pageId);
  await controller.restoreEcho(pageId);
  expect(controller.snapshot().opening.ignoredPageIds).not.toContain(pageId);
  await controller.ignoreEcho(pageId);
  await controller.refreshOpening();
  expect(controller.snapshot().opening.pageId).toBeUndefined();
});

async function queuedShare(name: string) {
  const controller = new BookController(await createVault(name));
  await controller.initialize();
  await controller.addEvidence({
    type: 'text',
    text: '只有私书里有的名字和电话13800138000。',
    date: '2026-10-25',
  });
  const id = await controller.prepareShare(controller.snapshot().pages[0]!.id);
  await controller.editShare(id, { title: '沿途', text: '一个温暖的季节，一位旅人想起一段时光。' });
  const share = controller.snapshot().shares[0]!;
  const job: Job = {
    id: 'existing-share-task',
    kind: 'share',
    shareId: id,
    shareOperation: 'check',
    pageId: share.pageId,
    date: '2026-10-25',
    evidenceIds: share.evidenceIds,
    inputRevision: share.revision,
    fingerprint: shareFingerprint(share),
    executionLocation: 'server',
    status: 'running',
    serviceUrl: controller.snapshot().settings.apiUrl,
    createdAt: new Date().toISOString(),
  };
  await controller.update((library) => ({
    ...library,
    jobs: [job],
    settings: { ...library.settings, aiPaused: true },
  }));
  const completed = {
    id: job.id,
    status: 'completed',
    result: {
      kind: 'share',
      candidate: { title: share.title, text: share.text },
      report: { score: 0, risks: [], hasOtherPeople: false },
      model: 'privacy-fixture',
      enrichments: [],
      inputTokens: 100,
      outputTokens: 20,
      costMicros: 200,
    },
  };
  return { controller, id, completed };
}

it('recovers an existing share check without re-uploading, and never restores export approval from a backup', async () => {
  const name = `share-recovery-${crypto.randomUUID()}`;
  const { id, completed } = await queuedShare(name);
  const methods: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, options?: RequestInit) => {
      methods.push(options?.method ?? 'GET');
      return Response.json(completed);
    }),
  );
  const reopened = new BookController(await createVault(name));
  await reopened.initialize();
  await reopened.recoverPending();
  expect(methods).toEqual(['GET']);
  expect(() => reopened.approvedShare(id)).toThrow('SHARE_REVIEW_REQUIRED');
  await reopened.reviewShare(id, true);
  expect(reopened.approvedShare(id).text).toBe(completed.result.candidate.text);
  const target = new BookController(await createVault(`share-import-${crypto.randomUUID()}`));
  await target.initialize();
  await target.importJson(await reopened.exportJson());
  expect(target.snapshot().shares[0]!.check).toBeUndefined();
  expect(() => target.approvedShare(id)).toThrow('SHARE_REVIEW_REQUIRED');
});

it('does not resurrect a share removed while its server response is in flight, and still records the known cost', async () => {
  const { controller, id, completed } = await queuedShare(`share-race-${crypto.randomUUID()}`);
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const methods: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, options?: RequestInit) => {
      const method = options?.method ?? 'GET';
      methods.push(method);
      return method === 'DELETE' ? Response.json({ ok: true }) : pending;
    }),
  );
  const recovering = controller.recoverPending();
  await vi.waitFor(() => expect(methods).toContain('GET'));
  await controller.removeShare(id);
  finish(Response.json(completed));
  await recovering;
  expect(controller.snapshot().shares).toEqual([]);
  expect(controller.snapshot().usage[0]!.costMicros).toBe(200);
  expect(controller.snapshot().jobs[0]!.status).toBe('cancelled');
  expect(controller.snapshot().jobTombstones[0]!.id).toBe('existing-share-task');
  expect(methods).toContain('DELETE');
  expect(methods).not.toContain('POST');
});

it('recovers a portrait without resubmitting and preserves an independent distance note, then durably deletes derived results', async () => {
  const name = `portrait-recovery-${crypto.randomUUID()}`;
  const controller = new BookController(await createVault(name));
  await controller.initialize();
  const evidenceId = await controller.addEvidence({
    type: 'text',
    text: '我想有一天住在海边。',
    date: '2026-10-25',
  });
  await controller.update((library) => ({
    ...library,
    portraits: [emptyPortrait('2026-10')],
    settings: { ...library.settings, aiPaused: true },
    jobs: [
      {
        id: 'portrait-in-progress',
        kind: 'portrait',
        portraitMonth: '2026-10',
        date: '2026-10-01',
        evidenceIds: [evidenceId],
        inputRevision: 1,
        fingerprint: portraitFingerprint(library, '2026-10'),
        executionLocation: 'server',
        status: 'running',
        serviceUrl: library.settings.apiUrl,
        createdAt: new Date().toISOString(),
      },
    ],
  }));
  await controller.savePortraitNote('2026-10', '这段距离由我自己理解。');
  const methods: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, options?: RequestInit) => {
      methods.push(options?.method ?? 'GET');
      return options?.method === 'DELETE'
        ? Response.json({ ok: true })
        : Response.json({
            id: 'portrait-in-progress',
            status: 'completed',
            result: {
              kind: 'portrait',
              portrait: {
                title: '海边的愿望',
                real: [],
                imagined: [
                  {
                    text: '你说过想有一天住在海边。',
                    kind: 'wish',
                    citations: [{ evidenceId, field: 'text', quote: '我想有一天住在海边。' }],
                  },
                ],
              },
              enrichments: [],
              model: 'fixture',
              inputTokens: 100,
              outputTokens: 20,
              costMicros: 200,
            },
          });
    }),
  );
  const reopened = new BookController(await createVault(name));
  await reopened.initialize();
  await reopened.recoverPending();
  expect(methods).toEqual(['GET']);
  expect(reopened.snapshot().portraits[0]!.distanceNote).toBe('这段距离由我自己理解。');
  expect(reopened.snapshot().portraits[0]!.versions).toHaveLength(1);
  expect(reopened.snapshot().settings.aiPaused).toBe(true);
  expect(reopened.markdown()).toContain('海边的愿望');
  await reopened.removePortrait('2026-10');
  const afterDeletion = new BookController(await createVault(name));
  await afterDeletion.initialize();
  await afterDeletion.syncDeletes();
  expect(afterDeletion.snapshot().portraits).toEqual([]);
  expect(afterDeletion.snapshot().evidence).toHaveLength(1);
  expect(afterDeletion.snapshot().jobTombstones[0]!.id).toBe('portrait-in-progress');
  expect(methods.filter((method) => method === 'DELETE').length).toBeGreaterThan(0);
  expect(methods).not.toContain('POST');
});

it('merges citation-scoped portrait batches into one local full-month version for review', async () => {
  const controller = new BookController(await createVault(`portrait-batches-${crypto.randomUUID()}`));
  await controller.initialize();
  const first = await controller.addEvidence({
    type: 'text',
    text: '窗边留了一盆薄荷。',
    date: '2026-10-04',
  });
  const second = await controller.addEvidence({
    type: 'text',
    text: '我想在秋天去海边。',
    date: '2026-10-18',
  });
  const planned = await controller.planPortraitBatches('2026-10', { maxEvidence: 1, maxCharacters: 100 });
  expect(planned).toHaveLength(2);
  expect(controller.snapshot().portraits[0]!.batches.every((batch) => batch.status === 'planned')).toBe(true);
  const versionId = await controller.mergePortraitBatches('2026-10', [
    {
      evidenceIds: [first],
      draft: {
        title: '十月的你',
        real: [
          {
            text: '你会照料身边的小事。',
            kind: 'theme',
            citations: [{ evidenceId: first, field: 'text', quote: '窗边留了一盆薄荷。' }],
          },
        ],
        imagined: [],
      },
    },
    {
      evidenceIds: [second],
      draft: {
        title: '十月的你',
        real: [],
        imagined: [
          {
            text: '你仍想把日子带到海边。',
            kind: 'wish',
            citations: [{ evidenceId: second, field: 'text', quote: '我想在秋天去海边。' }],
          },
        ],
      },
    },
  ]);
  const portrait = controller.snapshot().portraits.find((item) => item.month === '2026-10')!;
  const version = portrait.versions.find((item) => item.id === versionId)!;
  expect(portrait.batches.every((batch) => batch.status === 'needs-review')).toBe(true);
  expect(version.sourceIds).toEqual([first, second]);
  expect(version.real[0]).toMatchObject({ review: 'unreviewed', text: '你会照料身边的小事。' });
  expect(version.imagined[0]).toMatchObject({ review: 'unreviewed', text: '你仍想把日子带到海边。' });
  await controller.reviewPortrait('2026-10', versionId, version.real[0]!.id, 'accepted');
  expect(controller.snapshot().portraits[0]!.versions[0]!.real[0]!.review).toBe('accepted');
  expect(controller.snapshot().portraits[0]!.batches.every((batch) => batch.status === 'needs-review')).toBe(
    true,
  );
  await controller.reviewPortrait('2026-10', versionId, version.imagined[0]!.id, 'accepted');
  expect(controller.snapshot().portraits[0]!.batches.every((batch) => batch.status === 'reviewed')).toBe(
    true,
  );
});

it('queues portrait batches independently and stores drafts until an explicit merge', async () => {
  const controller = new BookController(await createVault(`portrait-batch-jobs-${crypto.randomUUID()}`));
  await controller.initialize();
  await controller.saveModelConnection({
    mode: 'local',
    endpoint: 'https://model.example/v1',
    model: 'fixture-model',
  });
  const first = await controller.addEvidence({
    type: 'text',
    text: 'first batch source',
    date: '2026-10-04',
  });
  const second = await controller.addEvidence({
    type: 'text',
    text: 'second batch source',
    date: '2026-10-18',
  });
  await controller.planPortraitBatches('2026-10', { maxEvidence: 1 });
  const disclosure = 'a'.repeat(64);
  let portraitCalls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, options?: RequestInit) => {
      const body = typeof options?.body === 'string' ? options.body : '';
      if (!body.includes('first batch source') && !body.includes('second batch source'))
        return Response.json({ choices: [{ message: { content: JSON.stringify({ supported: true }) } }] });
      portraitCalls += 1;
      const evidenceId = body.includes('first batch source') ? first : second;
      const quote = body.includes('first batch source') ? 'first batch source' : 'second batch source';
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify(
                portraitCalls % 2 === 1
                  ? {
                      title: 'Batch portrait',
                      real: [
                        {
                          text: `theme ${quote}`,
                          kind: 'theme',
                          citations: [{ evidenceId, field: 'text', quote }],
                        },
                      ],
                      imagined: [],
                    }
                  : { supported: true },
              ),
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 8 },
      });
    }),
  );
  await controller.queuePortraitBatches('2026-10', 0, disclosure, controller.snapshot().settings.apiUrl);
  await vi.waitFor(() => {
    const jobs = controller.snapshot().jobs.filter((job) => job.portraitBatch);
    expect(jobs).toHaveLength(2);
    expect(jobs.every((job) => job.status === 'completed')).toBe(true);
  });
  const state = controller.snapshot();
  expect(state.portraits[0]!.versions).toHaveLength(0);
  expect(state.portraits[0]!.batches.every((batch) => batch.draft && batch.status === 'needs-review')).toBe(
    true,
  );
  expect(new Set(state.jobs.filter((job) => job.portraitBatch).flatMap((job) => job.evidenceIds))).toEqual(
    new Set([first, second]),
  );
  const planId = state.portraits[0]!.batches[0]!.planId!;
  const versionId = await controller.mergePortraitBatchPlan('2026-10', planId);
  expect(controller.snapshot().portraits[0]!.versions.some((version) => version.id === versionId)).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 20));
});

it('recovers an already completed task after restart by reading its original service, even while paused', async () => {
  const name = `job-recovery-${crypto.randomUUID()}`;
  const original = new BookController(await createVault(name));
  await original.initialize();
  const evidenceId = await original.addEvidence({ type: 'text', text: '傍晚在公园散步。' });
  await original.update((library) => ({
    ...library,
    jobs: [
      {
        id: 'authorized-task',
        pageId: library.pages[0]!.id,
        date: library.pages[0]!.date,
        evidenceIds: [evidenceId],
        inputRevision: library.pages[0]!.revision,
        fingerprint: evidenceFingerprint(library.evidence),
        executionLocation: 'server',
        status: 'running',
        createdAt: new Date().toISOString(),
        serviceUrl: library.settings.apiUrl,
      },
    ],
    settings: { ...library.settings, aiPaused: true, apiUrl: 'https://new-service.invalid' },
  }));
  const requests: { url: string; method: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ url, method: options?.method ?? 'GET' });
      return Response.json({
        id: 'authorized-task',
        status: 'completed',
        result: {
          draft: {
            title: '傍晚的公园',
            statements: [{ text: '你说傍晚在公园散步。', kind: 'reported', evidenceIds: [evidenceId] }],
            imaginedText: '',
          },
          model: 'recovery-fixture',
          enrichments: [],
          calls: [],
          inputTokens: 10,
          outputTokens: 5,
          costMicros: 15,
        },
      });
    }),
  );
  const reopened = new BookController(await createVault(name));
  await reopened.initialize();
  await reopened.recoverPending();
  await reopened.recoverPending();
  expect(requests).toEqual([{ url: 'http://localhost:4000/v1/jobs/authorized-task', method: 'GET' }]);
  expect(reopened.snapshot().settings.aiPaused).toBe(true);
  expect(reopened.snapshot().jobs[0]!.status).toBe('completed');
  expect(reopened.snapshot().pages[0]!.versions.at(-1)!.title).toBe('傍晚的公园');
  expect(reopened.snapshot().usage).toHaveLength(1);
  expect((await reopened.vault.load())!.jobs[0]!.status).toBe('completed');
});

it('does not dispatch a locally queued task during read-only startup recovery', async () => {
  const controller = new BookController(await createVault(`queued-recovery-${crypto.randomUUID()}`));
  await controller.initialize();
  const evidenceId = await controller.addEvidence({ type: 'text', text: '离线留下的一句话' });
  await controller.update((library) => ({
    ...library,
    jobs: [
      {
        id: 'not-yet-dispatched',
        pageId: library.pages[0]!.id,
        date: library.pages[0]!.date,
        evidenceIds: [evidenceId],
        inputRevision: library.pages[0]!.revision,
        fingerprint: evidenceFingerprint(library.evidence),
        executionLocation: 'server',
        status: 'queued',
        createdAt: new Date().toISOString(),
      },
    ],
  }));
  const request = vi.fn(async (_url: string, options?: RequestInit) => {
    expect(options?.method ?? 'GET').toBe('GET');
    expect(options?.body).toBeUndefined();
    return Response.json({ error: 'JOB_NOT_FOUND' }, { status: 404 });
  });
  vi.stubGlobal('fetch', request);
  await controller.recoverPending();
  expect(request).toHaveBeenCalledTimes(1);
  expect(controller.snapshot().jobs[0]!.status).toBe('queued');
  expect(controller.snapshot().pages[0]!.versions).toHaveLength(1);
});

it('serializes simultaneous offline captures and recovers all sources after a restart', async () => {
  const name = `controller-test-${crypto.randomUUID()}`;
  const controller = new BookController(await createVault(name));
  await controller.initialize();
  await Promise.all(
    ['第一件事', '第二件事', '第三件事'].map((text) =>
      controller.addEvidence({ type: 'text', text, date: '2026-10-25' }),
    ),
  );
  const reopened = new BookController(await createVault(name));
  await reopened.initialize();
  expect(reopened.snapshot().evidence).toHaveLength(3);
  expect(reopened.snapshot().pages).toHaveLength(1);
  expect(reopened.snapshot().pages[0]!.evidenceIds).toHaveLength(3);
  const exported = JSON.parse(await reopened.exportJson());
  expect(exported.library.evidence).toHaveLength(3);
  expect(JSON.stringify(exported)).not.toContain('installation-token');
});

it('keeps different service credentials separate and recovers the same credential after reopening', async () => {
  const requests: { url: string; token: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ url, token: (options?.headers as Record<string, string>).Authorization! });
      return new Response(JSON.stringify({ months: {} }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  const name = `service-isolation-${crypto.randomUUID()}`;
  const controller = new BookController(await createVault(name));
  await controller.initialize();
  await controller.serverUsage();
  await controller.saveSettings({ apiUrl: 'https://second-service.invalid' });
  await controller.serverUsage();
  const reopened = new BookController(await createVault(name));
  await reopened.initialize();
  await reopened.serverUsage();
  expect(requests[0]!.token).not.toBe(requests[1]!.token);
  expect(requests[1]!.token).toBe(requests[2]!.token);
  expect(requests[2]!.url).toBe('https://second-service.invalid/v1/usage');
});

it('sends a deletion to the original service even after the user changes connections', async () => {
  const destinations = new Set<string>();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      if (options?.method === 'DELETE') destinations.add(new URL(url).origin);
      return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
    }),
  );
  const controller = new BookController(await createVault(`delete-services-${crypto.randomUUID()}`));
  await controller.initialize();
  const id = await controller.addEvidence({ type: 'text', text: '稍后删除的原话' });
  await controller.update((library) => ({
    ...library,
    jobs: [
      {
        id: 'old-job',
        pageId: library.pages[0]!.id,
        date: library.pages[0]!.date,
        evidenceIds: [id],
        inputRevision: library.pages[0]!.revision,
        fingerprint: evidenceFingerprint(library.evidence),
        executionLocation: 'server',
        status: 'completed',
        serviceUrl: library.settings.apiUrl,
        createdAt: new Date().toISOString(),
      },
    ],
  }));
  await controller.saveSettings({ apiUrl: 'https://second-service.invalid' });
  await controller.removeEvidence(id);
  await controller.syncDeletes();
  expect(destinations).toEqual(new Set(['http://localhost:4000', 'https://second-service.invalid']));
  expect(controller.snapshot().evidence).toHaveLength(0);
});

it('estimates from counts without sending private words or event dates before confirmation', async () => {
  const requests: { url: string; body: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ url, body: String(options?.body) });
      return new Response(JSON.stringify({ estimatedMicros: 0 }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  const controller = new BookController(await createVault(`private-estimate-${crypto.randomUUID()}`));
  await controller.initialize();
  const privateWords = '这段原话包含只有自己知道的秘密。';
  await controller.addEvidence({ type: 'text', text: privateWords, date: '2008-07-06' });
  await controller.estimate(controller.snapshot().pages[0]!.id);
  const estimates = requests.filter((request) => request.url.endsWith('/v1/estimate'));
  expect(estimates).toHaveLength(1);
  expect(estimates[0]!.body).not.toContain(privateWords);
  expect(estimates[0]!.body).not.toContain('2008-07-06');
  expect(JSON.parse(estimates[0]!.body).textCharacters).toBe(privateWords.length);
});

it('rejects broken backup references and preserves the local service selection when restoring', async () => {
  const source = new BookController(await createVault(`backup-source-${crypto.randomUUID()}`));
  await source.initialize();
  await source.addEvidence({ type: 'text', text: '完整的原始记录' });
  const valid = JSON.parse(await source.exportJson());
  const broken = structuredClone(valid);
  broken.library.pages[0].currentVersionId = 'missing-version';
  const target = new BookController(await createVault(`backup-target-${crypto.randomUUID()}`));
  await target.initialize();
  await expect(target.importJson(JSON.stringify(broken))).rejects.toThrow('Current version is missing');
  expect(await target.vault.load()).toBeNull();
  valid.library.settings.apiUrl = 'https://do-not-restore-this-connection.invalid';
  valid.library.jobTombstones = [
    { id: 'foreign-task', serviceUrl: 'https://do-not-contact.invalid', createdAt: new Date().toISOString() },
  ];
  valid.library.tombstones = [
    {
      id: 'deleted-in-backup',
      deletedAt: new Date().toISOString(),
      serviceUrls: ['https://do-not-contact.invalid'],
    },
  ];
  await target.importJson(JSON.stringify(valid));
  expect(target.snapshot().settings.apiUrl).toBe('http://localhost:4000');
  expect(target.snapshot().settings.aiPaused).toBe(true);
  const destinations: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      destinations.push(new URL(url).origin);
      return Response.json({ ok: true });
    }),
  );
  await target.syncDeletes();
  expect(destinations).toEqual([]);
  await target.removeEvidence(target.snapshot().evidence[0]!.id);
  await target.syncDeletes();
  expect(new Set(destinations)).toEqual(new Set(['http://localhost:4000']));
});
