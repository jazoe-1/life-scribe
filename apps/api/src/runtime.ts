import { randomBytes, createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { Queue } from 'bullmq';
import { CreateBucketCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import type { ModelConfig } from '@life/ai';
import { DataCipher, FileRepository, PostgresRepository, type Repository } from './repository';
import { DraftService } from './service';
import { FileBlobStore, MediaService, S3BlobStore, type BlobStore } from './media';
import { modelDisclosure, providerPoliciesFromEnv } from './disclosure';
import { queueForTaskKind, WORKER_JOB_OPTIONS, WORKER_QUEUE_NAMES, type WorkerQueueName } from './queues';

export function redisConnection() {
  const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username || undefined,
    password: url.password || undefined,
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
  };
}

export async function createRuntime() {
  const directory = path.resolve(process.env.DATA_DIRECTORY ?? '../../data/server');
  let key: Buffer;
  if (process.env.SERVER_DATA_KEY) key = Buffer.from(process.env.SERVER_DATA_KEY, 'base64');
  else {
    if (process.env.DATABASE_URL || process.env.REDIS_URL)
      throw new Error('SERVER_DATA_KEY_REQUIRED_FOR_SHARED_STORAGE');
    await mkdir(directory, { recursive: true });
    const keyPath = path.join(directory, '.local-server-key');
    try {
      key = Buffer.from(await readFile(keyPath, 'utf8'), 'base64');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      key = randomBytes(32);
      try {
        await writeFile(keyPath, key.toString('base64'), { mode: 0o600, flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        key = Buffer.from(await readFile(keyPath, 'utf8'), 'base64');
      }
    }
  }
  const cipher = new DataCipher(key);
  let repository: Repository;
  if (process.env.DATABASE_URL) {
    const postgres = new PostgresRepository(process.env.DATABASE_URL, cipher);
    await postgres.initialize();
    repository = postgres;
  } else repository = new FileRepository(path.join(directory, 'vaults'), cipher);
  const numberSetting = (name: string, fallback: number) => {
    const value = Number(process.env[name] ?? fallback);
    if (!Number.isFinite(value) || value < 0) throw new Error(`INVALID_${name}`);
    return value;
  };
  const config: ModelConfig = {
    baseUrl: process.env.AI_BASE_URL ?? '',
    providerPolicies: providerPoliciesFromEnv(process.env),
    apiKey: process.env.AI_API_KEY ?? '',
    model: process.env.AI_MODEL ?? '',
    inputPriceMicros: numberSetting('AI_INPUT_PRICE_MICROS', 1),
    outputPriceMicros: numberSetting('AI_OUTPUT_PRICE_MICROS', 5),
    visionModel: process.env.AI_VISION_MODEL || undefined,
    asrModel: process.env.AI_ASR_MODEL || undefined,
    asrBaseUrl: process.env.AI_ASR_BASE_URL || undefined,
    asrApiKey: process.env.AI_ASR_API_KEY || undefined,
    imageBaseUrl: process.env.AI_IMAGE_BASE_URL || process.env.AI_BASE_URL || undefined,
    imageApiKey: process.env.AI_IMAGE_API_KEY || process.env.AI_API_KEY || undefined,
    imageModel: process.env.AI_IMAGE_MODEL || undefined,
    imagePriceMicros: process.env.AI_IMAGE_PRICE_MICROS?.trim()
      ? numberSetting('AI_IMAGE_PRICE_MICROS', 0)
      : undefined,
    imageWeeklyLimit: numberSetting('AI_IMAGE_WEEKLY_LIMIT', 3),
    imageQuality: process.env.AI_IMAGE_QUALITY || undefined,
    imageResponseFormat:
      process.env.AI_IMAGE_RESPONSE_FORMAT === 'b64_json'
        ? 'b64_json'
        : process.env.AI_IMAGE_RESPONSE_FORMAT === 'url'
          ? 'url'
          : undefined,
    imageDownloadHosts: (process.env.AI_IMAGE_DOWNLOAD_HOSTS ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    imageAllowLocalDownloads: process.env.AI_IMAGE_ALLOW_LOCAL_DOWNLOADS === 'true',
    visionInputPriceMicros: numberSetting(
      'AI_VISION_INPUT_PRICE_MICROS',
      numberSetting('AI_INPUT_PRICE_MICROS', 1),
    ),
    visionOutputPriceMicros: numberSetting(
      'AI_VISION_OUTPUT_PRICE_MICROS',
      numberSetting('AI_OUTPUT_PRICE_MICROS', 5),
    ),
    visionInputTokenCeiling: numberSetting('AI_VISION_INPUT_TOKEN_CEILING', 32000),
    asrPriceMicrosPerMinute:
      process.env.AI_ASR_PRICE_MICROS_PER_MINUTE === undefined ||
      process.env.AI_ASR_PRICE_MICROS_PER_MINUTE === ''
        ? undefined
        : numberSetting('AI_ASR_PRICE_MICROS_PER_MINUTE', 0),
  };
  modelDisclosure(config);
  if (!Number.isSafeInteger(config.imageWeeklyLimit)) throw new Error('INVALID_AI_IMAGE_WEEKLY_LIMIT');
  if (
    process.env.AI_IMAGE_RESPONSE_FORMAT &&
    !['b64_json', 'url'].includes(process.env.AI_IMAGE_RESPONSE_FORMAT)
  )
    throw new Error('INVALID_AI_IMAGE_RESPONSE_FORMAT');
  let blobs: BlobStore = new FileBlobStore(path.join(directory, 'media'));
  if (process.env.S3_BUCKET) {
    const client = new S3Client({
      endpoint: process.env.S3_ENDPOINT || undefined,
      region: process.env.S3_REGION || 'us-east-1',
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
      ...(process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
        ? {
            credentials: {
              accessKeyId: process.env.S3_ACCESS_KEY_ID,
              secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
            },
          }
        : {}),
    });
    if (process.env.S3_CREATE_BUCKET === 'true') {
      try {
        await client.send(new HeadBucketCommand({ Bucket: process.env.S3_BUCKET }));
      } catch (error) {
        if (!['NotFound', 'NoSuchBucket'].includes((error as Error).name)) throw error;
        try {
          await client.send(new CreateBucketCommand({ Bucket: process.env.S3_BUCKET }));
        } catch (error) {
          if ((error as Error).name !== 'BucketAlreadyOwnedByYou') throw error;
        }
      }
    }
    blobs = new S3BlobStore(client, process.env.S3_BUCKET);
  }
  const media = new MediaService(repository, blobs, cipher);
  const service = new DraftService(repository, config, undefined, media);
  const queues: Partial<Record<WorkerQueueName, Queue>> = {};
  if (process.env.REDIS_URL)
    for (const name of WORKER_QUEUE_NAMES)
      queues[name] = new Queue(name, {
        connection: redisConnection(),
        defaultJobOptions: WORKER_JOB_OPTIONS,
      });
  const queue = queues.chapter;
  const schedule = async (owner: string, id: string) => {
    const tenant = await repository.read(owner);
    const queueName = queueForTaskKind(tenant.jobs[id]?.task?.kind);
    const target = queues[queueName];
    if (target)
      await target.add(
        queueName,
        { owner, id },
        { jobId: createHash('sha256').update(`${owner}/${id}`).digest('hex') },
      );
    else
      void service.process(owner, id).catch(() => {
        process.stderr.write('draft_processor_failed\n');
      });
  };
  return {
    service,
    schedule,
    queue,
    queues,
    close: async () => {
      await Promise.all(Object.values(queues).map((item) => item?.close()));
      await repository.close();
    },
  };
}
