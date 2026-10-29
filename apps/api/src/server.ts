import { serve } from '@hono/node-server';
import { createApp } from './app';
import { createRuntime } from './runtime';
import { storagePolicyFromEnv } from './source-sync';

const runtime = await createRuntime();
const port = Number(process.env.PORT ?? 4000);
const hostname = process.env.HOST ?? '127.0.0.1';
const requireAccountAuth =
  process.env.REQUIRE_ACCOUNT_AUTH === 'true' ||
  (process.env.NODE_ENV === 'production' && process.env.REQUIRE_ACCOUNT_AUTH !== 'false');
const app = createApp(
  runtime.service,
  runtime.schedule,
  process.env.CORS_ORIGINS?.split(',').map((value) => value.trim()),
  process.env.BILLING_ADMIN_TOKEN ?? '',
  storagePolicyFromEnv(process.env),
  requireAccountAuth,
  process.env.COMMUNITY_ADMIN_TOKEN ?? '',
);
const server = serve({ fetch: app.fetch, port, hostname });
process.stdout.write(
  `life-scribe API http://${hostname}:${port} (${runtime.queue ? 'postgres/queue' : 'local encrypted development store'})\n`,
);
const sweep = setInterval(() => {
  void runtime.service.sweep(runtime.schedule).catch(() => process.stderr.write('queue_sweep_failed\n'));
}, 15000);
void runtime.service.sweep(runtime.schedule);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    clearInterval(sweep);
    server.close(() => {
      void runtime.close().then(() => process.exit(0));
    });
  });
