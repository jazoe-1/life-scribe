import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createVault } from '@life/platform';
import { PNG } from 'pngjs';
import { BookController } from './index';

afterEach(() => vi.unstubAllGlobals());
const DISCLOSURE = 'a'.repeat(64);

async function configuredController(mode: 'byok' | 'local' = 'byok') {
  const controller = new BookController(await createVault(`byok-${crypto.randomUUID()}`));
  await controller.initialize();
  await controller.saveModelConnection(
    { mode, endpoint: 'https://model.example/v1', model: 'fixture-model' },
    mode === 'byok' ? 'fixture-secret' : undefined,
  );
  const evidenceId = await controller.addEvidence({
    type: 'text',
    text: '我在河边散步，记下了晚风。',
    date: '2026-10-25',
  });
  return { controller, evidenceId };
}

function modelResponse(value: unknown) {
  return Response.json({
    choices: [{ message: { content: JSON.stringify(value) } }],
    usage: { prompt_tokens: 12, completion_tokens: 8 },
  });
}

async function waitForJob(controller: BookController) {
  await vi.waitFor(() => {
    const job = controller.snapshot().jobs.at(-1);
    expect(job?.status, JSON.stringify(job)).toMatch(/failed|completed/);
  });
  return controller.snapshot().jobs.at(-1)!;
}

it('runs a text diary draft directly against a BYOK OpenAI-compatible endpoint', async () => {
  const { controller, evidenceId } = await configuredController();
  const calls: { url: string; authorization?: string }[] = [];
  let requestCount = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      calls.push({
        url,
        authorization: (options?.headers as Record<string, string> | undefined)?.Authorization,
      });
      requestCount += 1;
      return requestCount === 1
        ? modelResponse({
            title: '晚风里的河边',
            statements: [{ text: '你记下了晚风里的河边散步。', kind: 'reported', evidenceIds: [evidenceId] }],
            imaginedText: '',
          })
        : modelResponse({ supported: true });
    }),
  );

  await controller.queueDraft(controller.snapshot().pages[0]!.id, {
    authorizedDisclosure: DISCLOSURE,
    authorizedServiceUrl: controller.snapshot().settings.apiUrl,
  });
  const job = await waitForJob(controller);
  expect(job.status).toBe('completed');
  expect(job.executionLocation).toBe('device');
  expect(controller.snapshot().pages[0]!.versions.at(-1)!.title).toBe('晚风里的河边');
  expect(calls).toHaveLength(2);
  expect(calls.every((call) => call.url === 'https://model.example/v1/chat/completions')).toBe(true);
  expect(calls.every((call) => call.authorization === 'Bearer fixture-secret')).toBe(true);
});

it('keeps the parallel volume opt-in and forwards it only after the user enables it', async () => {
  const { controller, evidenceId } = await configuredController('local');
  await controller.saveSettings({ parallelVolumeEnabled: true });
  const bodies: string[] = [];
  let requestCount = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, options?: RequestInit) => {
      bodies.push(typeof options?.body === 'string' ? options.body : '');
      requestCount += 1;
      return requestCount === 1
        ? modelResponse({
            title: 'parallel fixture',
            statements: [{ text: 'supported fixture', kind: 'reported', evidenceIds: [evidenceId] }],
            imaginedText: '这是明确标记的虚构旁注。',
          })
        : modelResponse({ supported: true });
    }),
  );

  await controller.queueDraft(controller.snapshot().pages[0]!.id, {
    authorizedDisclosure: DISCLOSURE,
    authorizedServiceUrl: controller.snapshot().settings.apiUrl,
  });
  const job = await waitForJob(controller);
  expect(job.status).toBe('completed');
  const firstRequest = JSON.parse(bodies[0]!) as { messages?: Array<{ content?: string }> };
  expect(JSON.parse(firstRequest.messages?.[1]?.content ?? '{}').allowImagination).toBe(true);
  expect(controller.snapshot().pages[0]!.versions.at(-1)!.imaginedText).toBe('这是明确标记的虚构旁注。');
});

it('fails a BYOK job before network access when the model credential is missing', async () => {
  const controller = new BookController(await createVault(`byok-missing-${crypto.randomUUID()}`));
  await controller.initialize();
  await controller.saveModelConnection(
    { mode: 'byok', endpoint: 'https://model.example/v1', model: 'fixture-model' },
    '',
  );
  await controller.addEvidence({ type: 'text', text: '没有密钥也要保留原始记录。', date: '2026-10-25' });
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);

  await controller.queueDraft(controller.snapshot().pages[0]!.id, {
    authorizedDisclosure: DISCLOSURE,
    authorizedServiceUrl: controller.snapshot().settings.apiUrl,
  });
  const job = await waitForJob(controller);
  expect(job.status).toBe('failed');
  expect(job.errorCode).toBe('MODEL_NOT_CONFIGURED');
  expect(fetch).not.toHaveBeenCalled();
});

it('estimates a local text draft without contacting the platform service', async () => {
  const { controller } = await configuredController('local');
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const estimate = await controller.estimate(controller.snapshot().pages[0]!.id, {
    photos: false,
    audio: false,
  });
  expect(estimate.configured).toBe(true);
  expect(estimate.estimatedMicros).toBe(0);
  expect(estimate.disclosure?.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(estimate.capabilities.vision).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it('rejects media consent explicitly in the direct executor', async () => {
  const controller = await new BookController(await createVault(`byok-media-${crypto.randomUUID()}`));
  await controller.initialize();
  await controller.saveModelConnection({
    mode: 'local',
    endpoint: 'http://127.0.0.1:11434/v1',
    model: 'fixture-model',
  });
  await controller.addEvidence({
    type: 'photo',
    text: '',
    date: '2026-10-25',
    asset: { base64: 'AAAA', mimeType: 'image/png', name: 'fixture.png' },
  });
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await controller.queueDraft(controller.snapshot().pages[0]!.id, {
    mediaConsent: { photos: true, audio: false },
    authorizedDisclosure: DISCLOSURE,
    authorizedServiceUrl: controller.snapshot().settings.apiUrl,
  });
  const job = await waitForJob(controller);
  expect(job.status).toBe('failed');
  expect(job.errorCode).toBe('LOCAL_EXECUTION_UNAVAILABLE');
  expect(fetch).not.toHaveBeenCalled();
});

it('runs direct local photo enrichment when a vision model is explicitly configured', async () => {
  const controller = new BookController(await createVault(`byok-vision-${crypto.randomUUID()}`));
  await controller.initialize();
  await controller.saveModelConnection({
    mode: 'local',
    endpoint: 'https://vision.example/v1',
    model: 'text-fixture',
    visionModel: 'vision-fixture',
  });
  const evidenceId = await controller.addEvidence({
    type: 'photo',
    text: '',
    date: '2026-10-25',
    asset: { base64: 'AAAA', mimeType: 'image/png', name: 'fixture.png' },
  });
  let requestCount = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      requestCount += 1;
      if (requestCount === 1) return modelResponse({ observation: '窗边可见一盆薄荷。' });
      if (requestCount === 2)
        return modelResponse({
          title: '窗边的薄荷',
          statements: [
            { text: '照片里可以看到窗边的一盆薄荷。', kind: 'observed', evidenceIds: [evidenceId] },
          ],
          imaginedText: '',
        });
      return modelResponse({ supported: true });
    }),
  );
  const estimate = await controller.estimate(controller.snapshot().pages[0]!.id, {
    photos: true,
    audio: false,
  });
  expect(estimate.capabilities.vision).toBe(true);
  await controller.queueDraft(controller.snapshot().pages[0]!.id, {
    mediaConsent: { photos: true, audio: false },
    authorizedDisclosure: estimate.disclosure!.revision,
    authorizedServiceUrl: estimate.serviceUrl,
  });
  const job = await waitForJob(controller);
  expect(job.status).toBe('completed');
  expect(requestCount).toBe(3);
  expect(controller.snapshot().enrichments[0]?.observation).toContain('薄荷');
});

it('runs a portrait directly through a configured local text model', async () => {
  const { controller } = await configuredController('local');
  let requestCount = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      requestCount += 1;
      return requestCount === 1
        ? modelResponse({ title: '十月的书页', real: [], imagined: [] })
        : modelResponse({ supported: true });
    }),
  );
  await controller.queuePortrait('2026-10', 0, DISCLOSURE, controller.snapshot().settings.apiUrl);
  const job = await waitForJob(controller);
  expect(job.status).toBe('completed');
  expect(job.executionLocation).toBe('local-runner');
  expect(requestCount).toBe(2);
  expect(controller.snapshot().portraits[0]?.currentVersionId).toBe(`${job.id}-portrait`);
});

it('runs a privacy-share redact directly through the local text model', async () => {
  const { controller } = await configuredController('local');
  const page = controller.snapshot().pages[0]!;
  await controller.edit(page.id, '十月的一页', '今天在河边散步，晚风很轻。');
  const shareId = await controller.prepareShare(page.id);
  let requestCount = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      requestCount += 1;
      return requestCount === 1
        ? modelResponse({ title: '河边散步', text: '今天在河边散步，晚风很轻。' })
        : modelResponse({ score: 0, risks: [], hasOtherPeople: false });
    }),
  );
  await controller.queueShare(shareId, 'redact', 0, DISCLOSURE, controller.snapshot().settings.apiUrl);
  const job = await waitForJob(controller);
  expect(job.status).toBe('completed');
  expect(job.executionLocation).toBe('local-runner');
  expect(requestCount).toBe(2);
  const share = controller.snapshot().shares.find((item) => item.id === shareId);
  expect(share?.title).toBe('河边散步');
  expect(share?.check?.report.score).toBe(0);
});

it('keeps illustration jobs explicitly unavailable in the direct executor', async () => {
  const { controller } = await configuredController('local');
  const page = controller.snapshot().pages[0]!;
  await controller.edit(page.id, '十月的一页', '今天在河边散步，晚风很轻。');
  await controller.queueIllustration(
    {
      pageId: page.id,
      fragment: '今天在河边散步，晚风很轻。',
      style: 'watercolor',
      sourceRevision: controller.snapshot().pages[0]!.revision,
    },
    0,
    DISCLOSURE,
    controller.snapshot().settings.apiUrl,
  );
  const job = await waitForJob(controller);
  expect(job.status).toBe('failed');
  expect(job.executionLocation).toBe('local-runner');
  expect(job.errorCode).toBe('LOCAL_EXECUTION_UNAVAILABLE');
});

it('runs a local illustration through the configured image and vision endpoints', async () => {
  const { controller } = await configuredController('local');
  await controller.saveModelConnection({
    mode: 'local',
    endpoint: 'https://model.example/v1',
    model: 'fixture-model',
    visionModel: 'vision-fixture',
    imageModel: 'image-fixture',
  });
  const page = controller.snapshot().pages[0]!;
  await controller.edit(page.id, 'October page', '黄昏时我在河边散步。');
  const currentPage = controller.snapshot().pages[0]!;
  const png = PNG.sync
    .write({
      width: 64,
      height: 64,
      data: Buffer.alloc(64 * 64 * 4, 255),
    } as PNG)
    .toString('base64');
  let requestCount = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      requestCount += 1;
      if (url.endsWith('/images/generations')) return Response.json({ data: [{ b64_json: png }] });
      if (requestCount === 1)
        return modelResponse({ scene: 'an abstract lake at dusk', alt: '黄昏湖面的抽象插画' });
      return modelResponse({
        safe: true,
        hasPeople: false,
        identifiablePeople: false,
        photorealistic: false,
        readableText: false,
        identifyingDetails: false,
        reason: 'safe',
      });
    }),
  );
  await controller.queueIllustration(
    {
      pageId: page.id,
      fragment: '黄昏时我在河边散步。',
      style: 'watercolor',
      sourceRevision: currentPage.revision,
    },
    0,
    DISCLOSURE,
    controller.snapshot().settings.apiUrl,
  );
  const job = await waitForJob(controller);
  expect(job.status).toBe('completed');
  expect(job.executionLocation).toBe('local-runner');
  expect(requestCount).toBe(3);
  const art = controller.snapshot().illustrations.at(-1)!;
  expect(art.image?.mimeType).toBe('image/png');
  expect(await controller.vault.readAsset(art.image!.assetId)).toBe(png);
});
