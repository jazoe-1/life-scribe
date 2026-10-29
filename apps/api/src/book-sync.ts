import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { AiError } from '@life/ai';
import {
  bookHeaderSchema,
  bookNodeSchema,
  bookNodeIdentity,
  SOURCE_TRANSFER_PART_SIZE,
  dateSchema,
  type BookHeader,
  type BookManifest,
} from '@life/core';
import type { Repository, Tenant } from './repository';
import type { BookObjects } from './book-objects';
import { bookState, bookDate, isBookAncestor, type StoredBookNode } from './book-state';
import type { SourceSyncService } from './source-sync';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const scope = (owner: string) => hash(`life-scribe/source-space/v1/${owner}`);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const version = (value?: string) =>
  z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional().parse(value);
export class BookSyncService {
  constructor(
    readonly repository: Repository,
    readonly objects: BookObjects | undefined,
    readonly sources: SourceSyncService,
  ) {}
  private context(tenant: Tenant, header: BookHeader) {
    const state = bookState(tenant);
    const date = bookDate(state, header.date);
    if (header.generation !== date.generation) throw new AiError('BOOK_GENERATION_CHANGED');
    const ids = new Set<string>();
    for (const proof of header.evidence) {
      if (ids.has(proof.id)) throw new AiError('INVALID_INPUT');
      ids.add(proof.id);
      if (tenant.deleted.includes(proof.id)) throw new AiError('DELETED_EVIDENCE');
      const entries = tenant.sourceSync?.entries;
      const source = entries && Object.hasOwn(entries, proof.id) ? entries[proof.id] : undefined;
      if (
        !source ||
        source.receipt.fingerprint !== proof.fingerprint ||
        source.source.occurredOn !== header.date
      )
        throw new AiError('BOOK_WAIT_SOURCES');
    }
    if (new Set(header.parents).size !== header.parents.length || header.parents.includes(header.id))
      throw new AiError('INVALID_INPUT');
    for (const id of header.parents) {
      const parent = state.nodes[id];
      if (
        !parent?.complete ||
        parent.deleted ||
        parent.header.date !== header.date ||
        parent.header.generation !== header.generation
      )
        throw new AiError('BOOK_PARENT_MISSING');
    }
    return { state, date };
  }
  private status(node: StoredBookNode) {
    return {
      id: node.header.id,
      completedParts: Object.keys(node.parts)
        .map(Number)
        .sort((a, b) => a - b),
      complete: node.complete,
    };
  }
  private requireObjects(): BookObjects {
    if (!this.objects) throw new AiError('BOOK_STORAGE_UNAVAILABLE');
    return this.objects;
  }
  async begin(owner: string, input: unknown) {
    this.requireObjects();
    const header = bookHeaderSchema.parse(input);
    return this.repository.mutate(owner, (tenant) => {
      const { state, date } = this.context(tenant, header);
      const old = state.nodes[header.id];
      if (old) {
        if (old.deleted) throw new AiError('BOOK_NODE_DELETED');
        if (JSON.stringify(old.header) !== JSON.stringify(header)) throw new AiError('BOOK_NODE_CONFLICT');
        return this.status(old);
      }
      const node = { header, parts: {}, complete: false };
      state.nodes[header.id] = node;
      state.dates[header.date] = {
        ...date,
        sourceIds: [...new Set([...(date.sourceIds ?? []), ...header.evidence.map((item) => item.id)])],
      };
      return this.status(node);
    });
  }
  async put(owner: string, id: string, index: number, encoded: string) {
    const objects = this.requireObjects();
    return this.repository.mutate(owner, async (tenant) => {
      const node = bookState(tenant).nodes[id];
      if (!node || node.deleted) throw new AiError('BOOK_NODE_DELETED');
      this.context(tenant, node.header);
      const expected = Math.min(
        SOURCE_TRANSFER_PART_SIZE,
        node.header.encodedLength - index * SOURCE_TRANSFER_PART_SIZE,
      );
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        expected <= 0 ||
        encoded.length !== expected ||
        Buffer.from(encoded, 'base64').toString('base64') !== encoded
      )
        throw new AiError('INVALID_INPUT');
      const checksum = hash(encoded);
      if (node.parts[String(index)] && node.parts[String(index)] !== checksum)
        throw new AiError('BOOK_NODE_CONFLICT');
      await objects.put(owner, id, index, encoded);
      node.parts[String(index)] = checksum;
      return this.status(node);
    });
  }
  async complete(owner: string, id: string) {
    const objects = this.requireObjects();
    return this.repository.mutate(owner, async (tenant) => {
      const node = bookState(tenant).nodes[id];
      if (!node || node.deleted) throw new AiError('BOOK_NODE_DELETED');
      const { state, date } = this.context(tenant, node.header);
      if (node.complete) return this.status(node);
      const chunks: string[] = [];
      for (let index = 0; index < Math.ceil(node.header.encodedLength / SOURCE_TRANSFER_PART_SIZE); index++) {
        const data = await objects.get(owner, id, index);
        if (!data || hash(data) !== node.parts[String(index)]) throw new AiError('BOOK_PART_MISSING');
        chunks.push(data);
      }
      const encoded = chunks.join('');
      if (encoded.length !== node.header.encodedLength || hash(encoded) !== node.header.checksum)
        throw new AiError('BOOK_CHECKSUM_MISMATCH');
      let value;
      try {
        value = bookNodeSchema.parse(
          JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(encoded, 'base64'))),
        );
      } catch {
        throw new AiError('BOOK_INVALID_CONTENT');
      }
      if (
        hash(bookNodeIdentity(value)) !== id ||
        JSON.stringify(
          bookHeaderSchema.parse({
            ...value,
            checksum: node.header.checksum,
            encodedLength: node.header.encodedLength,
          }),
        ) !== JSON.stringify(node.header)
      )
        throw new AiError('BOOK_CHECKSUM_MISMATCH');
      const heads = date.heads.filter((head) => !isBookAncestor(state, head, node.header.parents));
      if (heads.length >= 64) throw new AiError('BOOK_BRANCH_LIMIT');
      node.complete = true;
      node.savedAt = new Date().toISOString();
      state.dates[node.header.date] = { ...date, version: ++state.version, heads: [...heads, id].sort() };
      return this.status(node);
    });
  }
  private manifest(tenant: Tenant, date: string): BookManifest {
    const state = bookState(tenant);
    const value = bookDate(state, date);
    return {
      date: value.date,
      generation: value.generation,
      version: value.version,
      resetSources: value.resetSources,
      heads: value.heads
        .map((id) => state.nodes[id])
        .filter((node): node is StoredBookNode => !!node?.complete && !node.deleted)
        .map((node) => node.header),
    };
  }
  private pinned(tenant: Tenant, expected?: number) {
    if (expected !== undefined && bookState(tenant).version !== expected)
      throw new AiError('BOOK_CURSOR_CHANGED');
  }
  async changes(owner: string, after: number, expected?: number) {
    const tenant = await this.repository.read(owner);
    this.pinned(tenant, expected);
    const state = bookState(tenant);
    if (after > state.version) throw new AiError('BOOK_CURSOR_CHANGED');
    const dates = Object.values(state.dates)
      .filter((item) => item.version > after)
      .sort((a, b) => a.version - b.version);
    const page = dates.slice(0, 50);
    return {
      scopeId: scope(owner),
      version: state.version,
      changes: page.map((item) => this.manifest(tenant, item.date)),
      ...(dates.length > page.length ? { nextAfter: page.at(-1)!.version } : {}),
    };
  }
  async date(owner: string, date: string, known: string[], expected?: number) {
    dateSchema.parse(date);
    const tenant = await this.repository.read(owner);
    this.pinned(tenant, expected);
    const state = bookState(tenant);
    const manifest = this.manifest(tenant, date);
    return {
      scopeId: scope(owner),
      version: state.version,
      manifest,
      ancestry: manifest.heads.flatMap((head) =>
        known.map((id) => ({ head: head.id, known: id, contains: isBookAncestor(state, id, [head.id]) })),
      ),
    };
  }
  async part(owner: string, id: string, index: number, expected?: number) {
    const objects = this.requireObjects();
    const tenant = await this.repository.read(owner);
    this.pinned(tenant, expected);
    const node = bookState(tenant).nodes[id];
    if (!node?.complete || node.deleted) throw new AiError('BOOK_NODE_DELETED');
    this.context(tenant, node.header);
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= Math.ceil(node.header.encodedLength / SOURCE_TRANSFER_PART_SIZE)
    )
      throw new AiError('INVALID_INPUT');
    const encoded = await objects.get(owner, id, index);
    if (!encoded || hash(encoded) !== node.parts[String(index)]) throw new AiError('BOOK_PART_MISSING');
    const current = await this.repository.read(owner);
    this.pinned(current, expected);
    const live = bookState(current).nodes[id];
    if (!live?.complete || live.deleted) throw new AiError('BOOK_NODE_DELETED');
    this.context(current, live.header);
    return {
      scopeId: scope(owner),
      version: bookState(current).version,
      id,
      index,
      base64: encoded,
      checksum: node.parts[String(index)]!,
    };
  }
}
export function bookSyncApp(service: BookSyncService) {
  const app = new Hono<{ Variables: { owner: string } }>();
  const authorized = (owner: string, body: { authorizedStorage: string; scopeId: string }) => {
    service.sources.assertDisclosure(body.authorizedStorage);
    if (body.scopeId !== scope(owner)) throw new AiError('SYNC_SCOPE_CHANGED');
  };
  app.post('/book/uploads', async (c) => {
    const body = z
      .object({ header: bookHeaderSchema, authorizedStorage: digest, scopeId: digest })
      .strict()
      .parse(await c.req.json());
    authorized(c.get('owner'), body);
    return c.json(await service.begin(c.get('owner'), body.header));
  });
  app.put('/book/uploads/:id/parts/:index', async (c) => {
    const body = z
      .object({
        base64: z.string().min(4).max(SOURCE_TRANSFER_PART_SIZE),
        authorizedStorage: digest,
        scopeId: digest,
      })
      .strict()
      .parse(await c.req.json());
    authorized(c.get('owner'), body);
    return c.json(
      await service.put(
        c.get('owner'),
        digest.parse(c.req.param('id')),
        z.coerce.number().int().nonnegative().parse(c.req.param('index')),
        body.base64,
      ),
    );
  });
  app.post('/book/uploads/:id/complete', async (c) => {
    const body = z
      .object({ authorizedStorage: digest, scopeId: digest })
      .strict()
      .parse(await c.req.json());
    authorized(c.get('owner'), body);
    return c.json(await service.complete(c.get('owner'), digest.parse(c.req.param('id'))));
  });
  app.get('/book/changes', async (c) =>
    c.json(
      await service.changes(
        c.get('owner'),
        version(c.req.query('after')) ?? 0,
        version(c.req.query('version')),
      ),
    ),
  );
  app.get('/book/dates/:date', async (c) => {
    const known = c.req.query('known') ? z.array(digest).max(64).parse(c.req.query('known')!.split(',')) : [];
    return c.json(
      await service.date(c.get('owner'), c.req.param('date'), known, version(c.req.query('version'))),
    );
  });
  app.get('/book/nodes/:id/parts/:index', async (c) =>
    c.json(
      await service.part(
        c.get('owner'),
        digest.parse(c.req.param('id')),
        z.coerce.number().int().nonnegative().parse(c.req.param('index')),
        version(c.req.query('version')),
      ),
    ),
  );
  return app;
}
