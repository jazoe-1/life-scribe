import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createVault } from '@life/platform';
import type { FeeRecord, FeeReviewRequest } from '@life/core';
import { BookController } from './index';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const fee: FeeRecord = {
  jobId: 'fee-job',
  createdAt: '2026-10-26T12:00:00Z',
  month: '2026-10',
  taskStatus: 'failed',
  status: 'uncertain',
  revision: 4,
  estimatedMicros: 1000,
  knownUsageMicros: 200,
  recordedMicros: 200,
  heldMicros: 800,
  canResolve: true,
  calls: [
    {
      stepId: 'draft',
      taskType: 'draft',
      model: 'fixture',
      inputTokens: 100,
      outputTokens: 20,
      costMicros: 200,
    },
  ],
  reviews: [],
  resolutions: [],
};
const page = (record = fee) => ({
  version: record.revision,
  months: { '2026-10': { spent: record.recordedMicros, reserved: record.heldMicros } },
  items: [record],
});
const reviewed = (request: FeeReviewRequest): FeeRecord => ({
  ...fee,
  revision: 5,
  status: 'review-requested',
  reviews: [{ ...request, revision: 5, createdAt: new Date().toISOString() }],
});
async function cached(name = `fee-${crypto.randomUUID()}`) {
  const vault = await createVault(name);
  const controller = new BookController(vault);
  await controller.initialize();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(page())),
  );
  await controller.refreshBilling();
  vi.unstubAllGlobals();
  return { name, vault, controller, serviceUrl: controller.snapshot().settings.apiUrl };
}

it('keeps an offline review durable across reopening and sends it only to its original service with the same id', async () => {
  const { controller, name, serviceUrl } = await cached();
  const bodies: FeeReviewRequest[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, options) => {
      bodies.push(JSON.parse(options.body));
      throw new TypeError('offline');
    }),
  );
  await expect(
    controller.requestBillingReview(serviceUrl, fee.jobId, '请核对响应超时的费用。'),
  ).rejects.toMatchObject({ code: 'OFFLINE' });
  const pending = controller.snapshot().billingReviewOutbox[0]!;
  expect(pending).toMatchObject({ serviceUrl, errorCode: 'OFFLINE', reason: '请核对响应超时的费用。' });
  const fetches = vi.fn(async (url, options) => {
    expect(String(url)).toBe(`${serviceUrl}/v1/billing/fee-job/reviews`);
    bodies.push(JSON.parse(options.body));
    return Response.json(reviewed(bodies.at(-1)!));
  });
  vi.stubGlobal('fetch', fetches);
  const reopened = new BookController(await createVault(name));
  await reopened.initialize();
  expect(fetches).not.toHaveBeenCalled();
  await reopened.update((library) => ({
    ...library,
    settings: { ...library.settings, apiUrl: 'https://different.invalid' },
  }));
  await reopened.sendBillingReview(pending.id);
  expect(bodies[0]).toEqual(bodies[1]);
  expect(reopened.snapshot().billingReviewOutbox).toEqual([]);
  expect(
    reopened.snapshot().billingLedgers.find((ledger) => ledger.serviceUrl === serviceUrl)!.records[0]!.status,
  ).toBe('review-requested');
  expect(fetches).toHaveBeenCalledTimes(1);
});

it('does not send a review until its local intent commits, and does not hide a failed commit', async () => {
  const { controller, vault, serviceUrl } = await cached();
  const fetches = vi.fn();
  vi.stubGlobal('fetch', fetches);
  vi.spyOn(vault, 'save').mockImplementationOnce(async () => {
    throw new Error('disk-full');
  });
  await expect(controller.requestBillingReview(serviceUrl, fee.jobId, '核对说明')).rejects.toThrow(
    'disk-full',
  );
  expect(fetches).not.toHaveBeenCalled();
  expect(controller.snapshot().billingReviewOutbox).toEqual([]);
  expect((await vault.load())!.billingReviewOutbox).toEqual([]);
});

it('does not let an older fee refresh overwrite a later amount, hold or reconciliation state', async () => {
  const { controller } = await cached();
  const responses: ((value: Response) => void)[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Promise<Response>((resolve) => {
          responses.push(resolve);
        }),
    ),
  );
  const first = controller.refreshBilling();
  const second = controller.refreshBilling();
  await vi.waitFor(() => expect(responses).toHaveLength(2));
  const updated: FeeRecord = { ...fee, revision: 8, recordedMicros: 300, heldMicros: 0, status: 'confirmed' };
  responses[1]!(Response.json(page(updated)));
  await second;
  responses[0]!(Response.json(page(fee)));
  await first;
  expect(controller.snapshot().billingLedgers[0]!.records[0]).toEqual(updated);
  expect(controller.snapshot().billingLedgers[0]!.months['2026-10']).toEqual({ spent: 300, reserved: 0 });
});

it('restores billing history and unsent notes as archives without restoring destinations or submission authority', async () => {
  const { controller, serviceUrl } = await cached();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('offline');
    }),
  );
  await expect(
    controller.requestBillingReview(serviceUrl, fee.jobId, '备份中的核对说明'),
  ).rejects.toMatchObject({ code: 'OFFLINE' });
  const raw = await controller.exportJson();
  const fetches = vi.fn();
  vi.stubGlobal('fetch', fetches);
  const restored = new BookController(await createVault(`fee-restore-${crypto.randomUUID()}`));
  await restored.initialize();
  await restored.importJson(raw);
  await restored.importJson(raw);
  expect(restored.snapshot().billingLedgers).toHaveLength(1);
  expect(restored.snapshot().billingReviewOutbox).toHaveLength(1);
  expect(restored.snapshot().billingLedgers[0]).toMatchObject({ archived: true, records: [fee] });
  expect(restored.snapshot().billingLedgers[0]!.serviceUrl).toBeUndefined();
  const pending = restored.snapshot().billingReviewOutbox[0]!;
  expect(pending).toMatchObject({ archived: true, reason: '备份中的核对说明' });
  expect(pending.serviceUrl).toBeUndefined();
  await expect(restored.sendBillingReview(pending.id)).rejects.toMatchObject({ code: 'BILLING_ARCHIVED' });
  expect(fetches).not.toHaveBeenCalled();
});

it('prevents a second simultaneous review for the same task, retaining the first authorized note', async () => {
  const { controller, serviceUrl } = await cached();
  let finish!: (response: Response) => void;
  let sent!: FeeReviewRequest;
  const fetches = vi.fn(async (_url, options) => {
    sent = JSON.parse(options.body);
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  vi.stubGlobal('fetch', fetches);
  const first = controller.requestBillingReview(serviceUrl, fee.jobId, '第一份说明');
  await vi.waitFor(() => expect(fetches).toHaveBeenCalledTimes(1));
  await expect(controller.requestBillingReview(serviceUrl, fee.jobId, '第二份说明')).rejects.toMatchObject({
    code: 'BILLING_REVIEW_PENDING',
  });
  await expect(
    controller.discardBillingReview(controller.snapshot().billingReviewOutbox[0]!.id),
  ).rejects.toMatchObject({ code: 'BILLING_BUSY' });
  finish(Response.json(reviewed(sent)));
  await first;
  expect(sent.reason).toBe('第一份说明');
  expect(fetches).toHaveBeenCalledTimes(1);
});

it('retains a request with its original revision on a server conflict, and does not modify the recorded balance', async () => {
  const { controller, serviceUrl } = await cached();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ error: 'BILLING_CHANGED' }, { status: 409 })),
  );
  await expect(
    controller.requestBillingReview(serviceUrl, fee.jobId, '需重新查看账单'),
  ).rejects.toMatchObject({ code: 'BILLING_CHANGED' });
  expect(controller.snapshot().billingReviewOutbox[0]).toMatchObject({
    expectedRevision: 4,
    errorCode: 'BILLING_CHANGED',
  });
  expect(controller.snapshot().billingLedgers[0]!.records[0]).toEqual(fee);
  expect(controller.snapshot().billingLedgers[0]!.months['2026-10']).toEqual({ spent: 200, reserved: 800 });
});
