import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { feeResolutionRequestSchema } from '@life/core';
import { AiError } from '@life/ai';
import type { DraftService } from './service';
import { feeRecord } from './billing';

export function billingAdminApp(service: DraftService, token = '') {
  if (token && !/^[A-Za-z0-9_-]{64,128}$/.test(token)) throw new Error('INVALID_BILLING_ADMIN_TOKEN');
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (!token) return c.json({ error: 'NOT_FOUND' }, 404);
    const provided = c.req.header('Authorization')?.replace(/^Bearer /, '') ?? '';
    if (
      !timingSafeEqual(
        createHash('sha256').update(token).digest(),
        createHash('sha256').update(provided).digest(),
      )
    )
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    c.header('Cache-Control', 'private, no-store');
    await next();
  });
  const params = z.object({ owner: z.string().regex(/^[a-f0-9]{64}$/), id: z.string().min(1).max(100) });
  app.get('/', async (c) => {
    const after = z.string().max(500).optional().parse(c.req.query('after'));
    const rows: { owner: string; record: ReturnType<typeof feeRecord> }[] = [];
    for (const owner of await service.repository.owners()) {
      const tenant = await service.repository.read(owner);
      for (const job of Object.values(tenant.jobs)) {
        const record = feeRecord(job);
        if (['uncertain', 'review-requested', 'review-required'].includes(record.status))
          rows.push({ owner, record });
      }
    }
    rows.sort(
      (a, b) =>
        b.record.createdAt.localeCompare(a.record.createdAt) ||
        `${b.owner}/${b.record.jobId}`.localeCompare(`${a.owner}/${a.record.jobId}`),
    );
    const index = after ? rows.findIndex((row) => `${row.owner}/${row.record.jobId}` === after) : -1;
    if (after && index < 0) throw new AiError('BILLING_CURSOR_CHANGED');
    const items = rows.slice(index + 1, index + 51);
    const last = items.at(-1);
    return c.json({
      items,
      ...(rows.length > index + 51 && last ? { nextCursor: `${last.owner}/${last.record.jobId}` } : {}),
    });
  });
  app.get('/:owner/:id', async (c) => {
    const { owner, id } = params.parse(c.req.param());
    const job = (await service.repository.read(owner)).jobs[id];
    return job ? c.json(feeRecord(job)) : c.json({ error: 'JOB_NOT_FOUND' }, 404);
  });
  app.post('/:owner/:id/resolve', async (c) => {
    const { owner, id } = params.parse(c.req.param());
    return c.json(
      await service.billing.resolve(owner, id, feeResolutionRequestSchema.parse(await c.req.json())),
    );
  });
  return app;
}
