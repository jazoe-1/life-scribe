import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  AiError,
  sourcePutSchema,
  storagePolicySchema,
  uploadSchema,
  MEDIA_PART_SIZE,
  type SourceChange,
  type SourceReceipt,
  type StoragePolicy,
  type SyncedSource,
} from '@life/ai';
import { sourceAssetSchema, type Evidence } from '@life/core';
import type { Repository, Tenant } from './repository';
import type { MediaService } from './media';
import { ownValue, putOwn, sourceState, registerSourceParents } from './source-state';

const scopeFor = (owner: string) =>
  createHash('sha256').update(`life-scribe/source-space/v1/${owner}`).digest('hex');
const expectedVersion = (value?: string) =>
  z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional().parse(value);

export class SourceSyncService {
  readonly disclosure;
  constructor(
    readonly repository: Repository,
    readonly media?: MediaService,
    policy: StoragePolicy = {},
  ) {
    const parsed = storagePolicySchema.parse(policy);
    this.disclosure = {
      bookProtocol: 1 as const,
      policy: parsed,
      revision: createHash('sha256')
        .update(JSON.stringify({ protocol: 1, policy: parsed }))
        .digest('hex'),
    };
  }
  async put(owner: string, id: string, input: unknown): Promise<SourceReceipt> {
    const request = sourcePutSchema.parse(input);
    if (request.source.id !== id) throw new AiError('INVALID_INPUT');
    const { source, assetChecksum, authorizedStorage } = request;
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ source, assetChecksum: assetChecksum ?? null }))
      .digest('hex');
    return this.repository.mutate(owner, (tenant) => {
      if (tenant.deleted.includes(id)) throw new AiError('DELETED_EVIDENCE');
      registerSourceParents(tenant, [source]);
      const state = sourceState(tenant);
      const existing = ownValue(state.entries, id);
      // Replays of an acknowledged immutable object are safe after a policy change;
      // accepting new content always requires the currently displayed policy.
      if (existing) {
        if (existing.receipt.fingerprint !== fingerprint) throw new AiError('SOURCE_CONFLICT');
        return existing.receipt;
      }
      if (authorizedStorage !== this.disclosure.revision) throw new AiError('STORAGE_DISCLOSURE_CHANGED');
      if (source.type !== 'text') {
        const upload =
          source.assetId && tenant.uploads ? ownValue(tenant.uploads, source.assetId) : undefined;
        if (
          !upload?.complete ||
          upload.deleted ||
          upload.evidenceId !== id ||
          upload.checksum !== assetChecksum ||
          upload.mimeType !== source.mimeType
        )
          throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
        if (
          source.type === 'photo'
            ? !upload.mimeType.startsWith('image/')
            : !upload.mimeType.startsWith('audio/')
        )
          throw new AiError('MEDIA_TYPE_MISMATCH');
      }
      const receipt = {
        id,
        fingerprint,
        version: ++state.version,
        savedAt: new Date().toISOString(),
        storageRevision: authorizedStorage,
        storageDisclosure: this.disclosure,
      };
      putOwn(state.entries, id, { source, assetChecksum, receipt });
      return receipt;
    });
  }
  assertDisclosure(revision: string): void {
    if (revision !== this.disclosure.revision) throw new AiError('STORAGE_DISCLOSURE_CHANGED');
    if (!this.media) throw new AiError('MEDIA_NOT_CONFIGURED');
  }
  private projected(tenant: Tenant, value: SyncedSource): SyncedSource {
    if (value.source.type === 'text') return value;
    const upload =
      value.source.assetId && tenant.uploads ? ownValue(tenant.uploads, value.source.assetId) : undefined;
    if (
      !upload?.complete ||
      upload.deleted ||
      upload.evidenceId !== value.source.id ||
      upload.mimeType !== value.source.mimeType ||
      upload.checksum !== value.assetChecksum
    )
      throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
    return {
      ...value,
      asset: sourceAssetSchema.parse({
        id: upload.id,
        mimeType: upload.mimeType,
        encodedLength: upload.encodedLength,
        checksum: upload.checksum,
        durationMs: upload.durationMs,
      }),
    };
  }
  async changes(owner: string, after = 0, version?: number, types?: Evidence['type'][]) {
    const tenant = await this.repository.read(owner);
    const state = sourceState(tenant);
    if (version !== undefined && version !== state.version) throw new AiError('SYNC_CURSOR_CHANGED');
    if (after > state.version) throw new AiError('SYNC_CURSOR_CHANGED');
    const changes: SourceChange[] = [
      ...Object.values(state.entries)
        .filter((value) => !types || types.includes(value.source.type))
        .map((value) => ({
          kind: 'source' as const,
          version: value.receipt.version,
          value: this.projected(tenant, value),
        })),
      ...Object.entries(state.deleted).map(([id, value]) => ({ kind: 'deleted' as const, id, ...value })),
    ]
      .filter((item) => item.version > after)
      .sort((a, b) => a.version - b.version);
    return {
      scopeId: scopeFor(owner),
      version: state.version,
      changes: changes.slice(0, 50),
      nextAfter: changes.length > 50 ? changes[49]!.version : undefined,
    };
  }
  async detail(owner: string, id: string, version?: number) {
    const tenant = await this.repository.read(owner);
    const state = sourceState(tenant);
    if (version !== undefined && version !== state.version) throw new AiError('SYNC_CURSOR_CHANGED');
    const value = ownValue(state.entries, id);
    if (!value) throw new AiError('SOURCE_NOT_FOUND');
    return { scopeId: scopeFor(owner), version: state.version, value: this.projected(tenant, value) };
  }
  async part(owner: string, id: string, index: number, version?: number) {
    const { value } = await this.detail(owner, id, version);
    if (!this.media || value.source.type === 'text') throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
    const part = await this.media.readOriginalPart(owner, value.source, value.assetChecksum!, index);
    const current = await this.detail(owner, id, version);
    return { ...part, scopeId: current.scopeId, version: current.version };
  }
  async original(owner: string, id: string) {
    const state = sourceState(await this.repository.read(owner));
    const entry = ownValue(state.entries, id);
    if (!entry) throw new AiError('SOURCE_NOT_FOUND');
    if (!this.media || entry.source.type === 'text') throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
    return this.media.readOriginal(owner, entry.source, entry.assetChecksum!);
  }
}

export function sourceSyncApp(service: SourceSyncService) {
  const app = new Hono<{ Variables: { owner: string } }>();
  app.get('/storage/disclosure', (c) => {
    c.header('Cache-Control', 'private, no-store');
    return c.json({ ...service.disclosure, scopeId: scopeFor(c.get('owner')) });
  });
  app.post('/source-uploads', async (c) => {
    const body = z
      .object({ upload: uploadSchema, authorizedStorage: z.string() })
      .strict()
      .parse(await c.req.json());
    service.assertDisclosure(body.authorizedStorage);
    c.header('Cache-Control', 'private, no-store');
    return c.json(await service.media!.begin(c.get('owner'), body.upload));
  });
  app.put('/source-uploads/:id/parts/:index', async (c) => {
    const body = z
      .object({ base64: z.string().min(4).max(MEDIA_PART_SIZE), authorizedStorage: z.string() })
      .strict()
      .parse(await c.req.json());
    service.assertDisclosure(body.authorizedStorage);
    const index = z.coerce.number().int().nonnegative().parse(c.req.param('index'));
    c.header('Cache-Control', 'private, no-store');
    return c.json(await service.media!.part(c.get('owner'), c.req.param('id'), index, body.base64));
  });
  app.post('/source-uploads/:id/complete', async (c) => {
    const body = z
      .object({ authorizedStorage: z.string() })
      .strict()
      .parse(await c.req.json());
    service.assertDisclosure(body.authorizedStorage);
    c.header('Cache-Control', 'private, no-store');
    return c.json(await service.media!.complete(c.get('owner'), c.req.param('id')));
  });
  app.put('/evidence/:id', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(await service.put(c.get('owner'), c.req.param('id'), await c.req.json()));
  });
  app.get('/evidence', async (c) => {
    const after = z.coerce
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .default(0)
      .parse(c.req.query('after'));
    const version = expectedVersion(c.req.query('version'));
    const types =
      c.req.query('types') === undefined
        ? undefined
        : z
            .array(z.enum(['text', 'photo', 'voice']))
            .min(1)
            .max(3)
            .parse(c.req.query('types')!.split(','));
    c.header('Cache-Control', 'private, no-store');
    return c.json(await service.changes(c.get('owner'), after, version, types));
  });
  app.get('/evidence/:id', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(
      await service.detail(c.get('owner'), c.req.param('id'), expectedVersion(c.req.query('version'))),
    );
  });
  app.get('/evidence/:id/media/parts/:index', async (c) => {
    const index = z.coerce.number().int().nonnegative().parse(c.req.param('index'));
    c.header('Cache-Control', 'private, no-store');
    return c.json(
      await service.part(c.get('owner'), c.req.param('id'), index, expectedVersion(c.req.query('version'))),
    );
  });
  app.get('/evidence/:id/media', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(await service.original(c.get('owner'), c.req.param('id')));
  });
  return app;
}

export function storagePolicyFromEnv(env: NodeJS.ProcessEnv): StoragePolicy {
  const field = (name: string) => env[name]?.trim() || undefined;
  return storagePolicySchema.parse({
    name: field('STORAGE_PROVIDER_NAME'),
    region: field('STORAGE_PROVIDER_REGION'),
    retention: field('STORAGE_PROVIDER_RETENTION'),
    backups: field('STORAGE_PROVIDER_BACKUPS'),
    privacyUrl: field('STORAGE_PROVIDER_PRIVACY_URL'),
  });
}
