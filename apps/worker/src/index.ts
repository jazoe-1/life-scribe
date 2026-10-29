import { Worker } from 'bullmq';
import { createRuntime, redisConnection } from '../../api/src/runtime';
import { WORKER_QUEUE_NAMES } from '../../api/src/queues';

if (!process.env.DATABASE_URL || !process.env.REDIS_URL)
  throw new Error(
    'Standalone worker requires DATABASE_URL and REDIS_URL; use API in-process execution for local development.',
  );
const runtime = await createRuntime();
const processJob = async (job: { data: { owner: string; id: string } }) => {
  await runtime.service.process(job.data.owner, job.data.id);
};
const workers = WORKER_QUEUE_NAMES.map(
  (name) =>
    new Worker<{ owner: string; id: string }>(name, processJob, {
      connection: redisConnection(),
      concurrency: 2,
      stalledInterval: 30000,
      maxStalledCount: 2,
    }),
);
for (const worker of workers)
  worker.on('error', () => {
    process.stderr.write(`worker_connection_error:${worker.name}\n`);
  });
for (const worker of workers)
  worker.on('failed', (job, error) => {
    process.stderr.write(
      `worker_job_failed:${worker.name}:${job?.id ?? 'unknown'}:${error?.name ?? 'unknown'}\n`,
    );
  });
process.stdout.write(`life-scribe workers ready: ${WORKER_QUEUE_NAMES.join(', ')}\n`);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    void Promise.all(workers.map((worker) => worker.close()))
      .then(() => runtime.close())
      .then(() => process.exit(0));
  });
