import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { bodyLimit } from 'hono/body-limit';
import {
  AiError,
  estimateRequestBreakdown,
  estimateRequestSchema,
  MEDIA_PART_SIZE,
  modelConfigured,
  imageConfigured,
  taskSchema,
  uploadSchema,
  type StoragePolicy,
} from '@life/ai';
import { z } from 'zod';
import { feeReviewRequestSchema, billingFilterSchema } from '@life/core';
import { publicJob, imageWeek, usedImages, type DraftService } from './service';
import { modelDisclosure } from './disclosure';
import { billingPage, billingJobs, feeRecord } from './billing';
import { billingAdminApp } from './billing-admin';
import { SourceSyncService, sourceSyncApp } from './source-sync';
import { BookSyncService, bookSyncApp } from './book-sync';
import {
  IdentityService,
  IdentityError,
  identityApp,
  publicIdentityApp,
  type DeviceIdentity,
} from './identity';
import { productApp } from './product';

type AppVariables = { owner: string; identity: DeviceIdentity };
export function createApp(
  service: DraftService,
  schedule: (owner: string, id: string) => Promise<void>,
  origins = [
    'http://localhost:8081',
    'http://127.0.0.1:8081',
    'http://localhost:8082',
    'http://127.0.0.1:8082',
    'http://tauri.localhost',
    'tauri://localhost',
  ],
  billingAdminToken = '',
  storagePolicy: StoragePolicy = {},
  requireAccountAuth = false,
  communityAdminToken = '',
): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();
  const identities = new IdentityService(service.repository);
  app.use(
    '*',
    cors({
      origin: origins,
      allowHeaders: ['Content-Type', 'Authorization', 'X-Community-Admin-Token'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      maxAge: 600,
    }),
  );
  app.use('*', bodyLimit({ maxSize: 2000000, onError: (c) => c.json({ error: 'PAYLOAD_TOO_LARGE' }, 413) }));
  app.get('/health', (c) =>
    c.json({ ok: true, service: 'life-scribe', modelConfigured: modelConfigured(service.config) }),
  );
  app.use('/v1/*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    const token = c.req.header('Authorization')?.replace(/^Bearer /, '') ?? '';
    const identity = await identities.authenticate(token);
    // Development fixtures may use an un-enrolled installation token as a
    // private anonymous space. Production deployments can require an enrolled
    // device identity so an otherwise valid random bearer cannot create a new
    // account implicitly.
    if (requireAccountAuth && !identity.deviceId) throw new IdentityError('ACCOUNT_NOT_ENABLED', 401);
    c.set('owner', identity.owner);
    c.set('identity', identity);
    await next();
  });
  app.route('/auth', publicIdentityApp(identities));
  app.route('/v1', identityApp(identities));
  const sources = new SourceSyncService(service.repository, service.media, storagePolicy);
  app.route('/v1', sourceSyncApp(sources));
  app.route('/v1', bookSyncApp(new BookSyncService(service.repository, service.media?.bookObjects, sources)));
  app.route('/v1', productApp(service.repository, { communityAdminToken, media: service.media }));
  app.get('/v1/disclosure', (c) => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(modelDisclosure(service.config));
  });
  app.post('/v1/estimate', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const request = estimateRequestSchema.parse(await c.req.json());
    const tenant = await service.repository.read(c.get('owner'));
    const trusted = {
      ...request,
      audio: request.audio.map((source) => {
        const upload = source.assetId ? tenant.uploads?.[source.assetId] : undefined;
        return upload?.complete && !upload.deleted && upload.evidenceId === source.evidenceId
          ? { ...source, durationMs: upload.durationMs ?? source.durationMs }
          : source;
      }),
    };
    const breakdown = estimateRequestBreakdown(trusted, service.config);
    return c.json({
      estimatedMicros: breakdown.totalMicros,
      breakdown,
      model: service.config.model,
      configured: modelConfigured(service.config),
      disclosure: modelDisclosure(service.config, request),
      capabilities: {
        image: imageConfigured(service.config),
        imageModel: service.config.imageModel ?? '',
        imageQuota: {
          week: imageWeek(),
          used: usedImages(tenant),
          limit: service.config.imageWeeklyLimit ?? 3,
        },
        vision: Boolean(service.config.visionModel),
        asr: Boolean(service.config.asrModel && service.config.asrPriceMicrosPerMinute !== undefined),
        visionModel: service.config.visionModel ?? '',
        asrModel: service.config.asrModel ?? '',
      },
    });
  });
  app.post('/v1/jobs', async (c) => {
    const task = taskSchema.parse(await c.req.json());
    if (task.assets.length > 0) return c.json({ error: 'USE_MEDIA_UPLOAD' }, 400);
    const owner = c.get('owner');
    const job = await service.create(owner, task);
    if (job.status === 'queued') {
      try {
        await schedule(owner, job.id);
      } catch {
        /* Durable sweep retries queue submission, not model calls. */
      }
    }
    return c.json(publicJob(job), job.status === 'completed' ? 200 : 202);
  });
  app.get('/v1/jobs/:id', async (c) => {
    const job = (await service.repository.read(c.get('owner'))).jobs[c.req.param('id')];
    return job ? c.json(publicJob(job)) : c.json({ error: 'JOB_NOT_FOUND' }, 404);
  });
  app.delete('/v1/jobs/:id', async (c) => {
    const id = z.string().min(1).max(100).parse(c.req.param('id'));
    await service.cancel(c.get('owner'), id);
    return c.json({ ok: true });
  });
  app.get('/v1/images/:id', async (c) => {
    if (!service.media) return c.json({ error: 'IMAGE_UNAVAILABLE' }, 404);
    const id = z
      .string()
      .regex(/^art-[a-f0-9]{32}$/)
      .parse(c.req.param('id'));
    c.header('Cache-Control', 'private, no-store');
    return c.json(await service.media.readGenerated(c.get('owner'), id));
  });
  app.post('/v1/uploads', async (c) => {
    if (!service.media) return c.json({ error: 'MEDIA_NOT_CONFIGURED' }, 503);
    return c.json(await service.media.begin(c.get('owner'), uploadSchema.parse(await c.req.json())));
  });
  app.put('/v1/uploads/:id/parts/:index', async (c) => {
    if (!service.media) return c.json({ error: 'MEDIA_NOT_CONFIGURED' }, 503);
    const { base64 } = z.object({ base64: z.string().min(4).max(MEDIA_PART_SIZE) }).parse(await c.req.json());
    return c.json(
      await service.media.part(c.get('owner'), c.req.param('id'), Number(c.req.param('index')), base64),
    );
  });
  app.post('/v1/uploads/:id/complete', async (c) => {
    if (!service.media) return c.json({ error: 'MEDIA_NOT_CONFIGURED' }, 503);
    return c.json(await service.media.complete(c.get('owner'), c.req.param('id')));
  });
  app.delete('/v1/evidence/:id', async (c) => {
    await service.removeEvidence(c.get('owner'), c.req.param('id'));
    return c.json({ ok: true });
  });
  app.patch('/v1/settings', async (c) => {
    const { paused } = z.object({ paused: z.boolean() }).parse(await c.req.json());
    await service.repository.mutate(c.get('owner'), (tenant) => {
      tenant.paused = paused;
    });
    return c.json({ ok: true });
  });
  app.get('/v1/billing', async (c) => {
    const after = z.string().min(1).max(100).optional().parse(c.req.query('after'));
    const filter = billingFilterSchema.parse({
      month: c.req.query('month'),
      kind: c.req.query('kind'),
      day: c.req.query('day'),
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json(
      billingPage(
        await service.repository.read(c.get('owner')),
        after,
        filter.month,
        filter.kind,
        filter.day,
      ),
    );
  });
  app.get('/v1/billing/export', async (c) => {
    const filter = billingFilterSchema.parse({
      month: c.req.query('month'),
      kind: c.req.query('kind'),
      day: c.req.query('day'),
    });
    const tenant = await service.repository.read(c.get('owner'));
    const data = JSON.stringify({
      format: 'life-scribe-fees-v1',
      currency: 'CNY',
      generatedAt: new Date().toISOString(),
      notice: '费用估算与人工核定记录，不是付款凭证。',
      filter,
      version: Object.values(tenant.jobs).reduce((sum, job) => sum + (job.billingRevision ?? 1), 0),
      months: tenant.budget,
      records: billingJobs(tenant, filter).map(feeRecord),
    });
    if (Buffer.byteLength(data) > 20000000) throw new AiError('BILLING_EXPORT_TOO_LARGE');
    c.header('Cache-Control', 'private, no-store');
    c.header('Content-Type', 'application/json; charset=UTF-8');
    return c.body(data);
  });
  app.get('/v1/billing/:id', async (c) => {
    const job = (await service.repository.read(c.get('owner'))).jobs[c.req.param('id')];
    c.header('Cache-Control', 'private, no-store');
    return job ? c.json(feeRecord(job)) : c.json({ error: 'JOB_NOT_FOUND' }, 404);
  });
  app.post('/v1/billing/:id/reviews', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(
      await service.billing.requestReview(
        c.get('owner'),
        c.req.param('id'),
        feeReviewRequestSchema.parse(await c.req.json()),
      ),
    );
  });
  app.route('/internal/billing', billingAdminApp(service, billingAdminToken));
  app.get('/v1/usage', async (c) => {
    const tenant = await service.repository.read(c.get('owner'));
    return c.json({
      months: tenant.budget,
      images: { week: imageWeek(), used: usedImages(tenant), limit: service.config.imageWeeklyLimit ?? 3 },
    });
  });
  app.onError((error, c) => {
    if (error instanceof IdentityError) return c.json({ error: error.code }, error.status);
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return c.json({ error: 'INVALID_INPUT' }, 400);
    if (error instanceof AiError)
      return c.json({ error: error.code }, error.code === 'MODEL_NOT_CONFIGURED' ? 503 : 409);
    // Never send raw provider errors, source content or credentials to logs or the browser.
    return c.json({ error: 'INTERNAL_ERROR' }, 500);
  });
  return app;
}
