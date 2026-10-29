import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  capture,
  editPage,
  emptyLibrary,
  pageContent,
  bookNodeIdentity,
  bookHeaderSchema,
  SOURCE_TRANSFER_PART_SIZE,
  type Evidence,
  type BookNode,
  type Library,
} from '@life/core';
import { DataCipher, MemoryRepository, FileRepository, type Repository } from './repository';
import { MediaService, FileBlobStore, type BlobStore } from './media';
import { SourceSyncService } from './source-sync';
import { BookSyncService } from './book-sync';
import { DraftService } from './service';
import { createApp } from './app';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const token = 'book-transfer-test'.padEnd(72, 'a');
const owner = hash(token);
const evidence: Evidence = {
  id: 'original',
  type: 'text',
  text: 'RAW PRIVATE ORIGINAL',
  occurredOn: '2026-10-26',
  capturedAt: '2026-10-26T12:00:00Z',
  importedAt: '2026-10-26T12:00:00Z',
  timezone: 'UTC',
  dateSource: 'device',
  revision: 1,
};
class Blobs implements BlobStore {
  rows = new Map<string, string>();
  async put(id: string, value: string) {
    this.rows.set(id, value);
  }
  async get(id: string) {
    return this.rows.get(id) ?? null;
  }
  async remove(id: string) {
    this.rows.delete(id);
  }
}
async function fixture(
  repository: Repository = new MemoryRepository(),
  blobs: BlobStore = new Blobs(),
  cipher = new DataCipher(randomBytes(32)),
) {
  const media = new MediaService(repository, blobs, cipher);
  const sources = new SourceSyncService(repository, media);
  const receipt = await sources.put(owner, evidence.id, {
    source: evidence,
    authorizedStorage: sources.disclosure.revision,
  });
  const books = new BookSyncService(repository, media.bookObjects, sources);
  const execute = vi.fn(async () => {
    throw new Error('Never run a model for a manuscript');
  });
  const drafts = new DraftService(
    repository,
    { baseUrl: '', apiKey: '', model: '', inputPriceMicros: 0, outputPriceMicros: 0 },
    execute,
    media,
  );
  const app = createApp(
    drafts,
    vi.fn(async () => {}),
  );
  const original = capture(emptyLibrary(), evidence, evidence.importedAt);
  const pack = (label: string, parents: string[] = [], library?: Library, generation = 0) => {
    const changed =
      library ??
      editPage(
        original,
        original.pages[0]!.id,
        label,
        `PRIVATE MANUSCRIPT ${label}`,
        `version-${label}`,
        evidence.importedAt,
      );
    const value = {
      date: evidence.occurredOn,
      generation,
      parents: [...parents].sort(),
      evidence: [{ id: evidence.id, fingerprint: receipt.fingerprint }],
      content: pageContent(changed.pages[0]!),
      createdAt: evidence.importedAt,
    };
    const node: BookNode = { ...value, id: hash(bookNodeIdentity(value)) };
    const encoded = Buffer.from(JSON.stringify(node)).toString('base64');
    return {
      node,
      encoded,
      header: bookHeaderSchema.parse({ ...node, checksum: hash(encoded), encodedLength: encoded.length }),
    };
  };
  const upload = async (value: ReturnType<typeof pack>) => {
    const status = await books.begin(owner, value.header);
    for (let index = 0; index < Math.ceil(value.encoded.length / SOURCE_TRANSFER_PART_SIZE); index++)
      if (!status.completedParts.includes(index))
        await books.put(
          owner,
          value.node.id,
          index,
          value.encoded.slice(index * SOURCE_TRANSFER_PART_SIZE, (index + 1) * SOURCE_TRANSFER_PART_SIZE),
        );
    return books.complete(owner, value.node.id);
  };
  return { repository, blobs, cipher, media, sources, books, execute, drafts, app, original, pack, upload };
}

it('stores immutable manuscripts while AI is paused, encrypts their parts and replays an accepted receipt once', async () => {
  const f = await fixture();
  await f.repository.mutate(owner, (tenant) => {
    tenant.paused = true;
  });
  const first = f.pack('first');
  await f.upload(first);
  await f.upload(first);
  const feed = await f.books.changes(owner, 0);
  expect(feed.version).toBe(1);
  expect(feed.changes[0]?.heads.map((item) => item.id)).toEqual([first.node.id]);
  const part = await f.books.part(owner, first.node.id, 0, feed.version);
  expect(part.base64).toBe(first.encoded);
  expect(part.checksum).toBe(hash(part.base64));
  expect(JSON.stringify([...(f.blobs as Blobs).rows.values()])).not.toContain('PRIVATE MANUSCRIPT');
  const tenant = await f.repository.read(owner);
  expect(tenant.jobs).toEqual({});
  expect(tenant.budget).toEqual({});
  expect(tenant.paused).toBe(true);
  expect(f.execute).not.toHaveBeenCalled();
  const other = hash('another-owner');
  expect((await f.books.changes(other, 0)).changes).toEqual([]);
  await expect(f.books.part(other, first.node.id, 0)).rejects.toThrow('BOOK_NODE_DELETED');
});

it('keeps concurrent human branches and only joins them through a node that names both reviewed parents', async () => {
  const f = await fixture();
  const root = f.pack('root');
  await f.upload(root);
  const left = f.pack('left', [root.node.id]);
  const right = f.pack('right', [root.node.id]);
  await Promise.all([f.upload(left), f.upload(right)]);
  expect(
    (await f.books.date(owner, evidence.occurredOn, [root.node.id])).manifest.heads
      .map((item) => item.id)
      .sort(),
  ).toEqual([left.node.id, right.node.id].sort());
  const leftAgain = f.pack('left-again', [left.node.id]);
  await f.upload(leftAgain);
  const branched = await f.books.date(owner, evidence.occurredOn, [root.node.id, left.node.id]);
  expect(branched.manifest.heads.map((item) => item.id).sort()).toEqual(
    [leftAgain.node.id, right.node.id].sort(),
  );
  expect(
    branched.ancestry.find((item) => item.head === leftAgain.node.id && item.known === root.node.id)
      ?.contains,
  ).toBe(true);
  const joined = f.pack('joined', [leftAgain.node.id, right.node.id]);
  await f.upload(joined);
  expect(
    (await f.books.date(owner, evidence.occurredOn, [right.node.id])).manifest.heads.map((item) => item.id),
  ).toEqual([joined.node.id]);
  expect((await f.books.part(owner, left.node.id, 0)).base64).toBe(left.encoded); // Original branch history is immutable.
  await expect(f.books.changes(owner, 0, branched.version)).rejects.toThrow('BOOK_CURSOR_CHANGED');
});

it('invalidates all affected history on source deletion and cannot finish an old staged branch or resurrect old parents', async () => {
  const f = await fixture();
  const first = f.pack('first');
  await f.upload(first);
  const pending = f.pack('pending', [first.node.id]);
  await f.books.begin(owner, pending.header);
  await f.books.put(owner, pending.node.id, 0, pending.encoded);
  await f.drafts.removeEvidence(owner, evidence.id);
  const state = await f.books.date(owner, evidence.occurredOn, []);
  expect(state.manifest).toMatchObject({ generation: 1, heads: [], resetSources: [evidence.id] });
  await expect(f.books.complete(owner, pending.node.id)).rejects.toThrow('BOOK_NODE_DELETED');
  await expect(f.books.begin(owner, pending.header)).rejects.toThrow('BOOK_GENERATION_CHANGED');
  expect((f.blobs as Blobs).rows.size).toBe(0);
  expect(Object.keys((await f.repository.read(owner)).bookSync!.nodes)).toEqual([]);
  const forged = f.pack('forged', [], undefined, 1);
  await expect(f.books.begin(owner, forged.header)).rejects.toThrow('DELETED_EVIDENCE');
});

it('does not return a part read before a concurrent source deletion commits', async () => {
  const f = await fixture();
  const first = f.pack('first');
  await f.upload(first);
  const originalGet = f.blobs.get.bind(f.blobs);
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reading = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const spy = vi.spyOn(f.blobs, 'get').mockImplementation(async (key) => {
    const value = await originalGet(key);
    entered();
    await waiting;
    return value;
  });
  const read = f.books.part(owner, first.node.id, 0);
  await reading;
  await f.drafts.removeEvidence(owner, evidence.id);
  release();
  await expect(read).rejects.toThrow('BOOK_NODE_DELETED');
  spy.mockRestore();
});

it('rejects missing source proofs, missing parents, corrupt content and changed storage authorization before accepting a manuscript', async () => {
  const f = await fixture();
  const first = f.pack('first');
  await expect(
    f.books.begin(owner, { ...first.header, evidence: [{ id: evidence.id, fingerprint: 'b'.repeat(64) }] }),
  ).rejects.toThrow('BOOK_WAIT_SOURCES');
  await expect(f.books.begin(owner, { ...first.header, parents: ['c'.repeat(64)] })).rejects.toThrow(
    'BOOK_PARENT_MISSING',
  );
  await f.books.begin(owner, first.header);
  await f.books.put(
    owner,
    first.node.id,
    0,
    Buffer.from('Invalid JSON'.padEnd(Buffer.from(first.encoded, 'base64').length, ' ')).toString('base64'),
  );
  await expect(f.books.complete(owner, first.node.id)).rejects.toThrow('BOOK_CHECKSUM_MISMATCH');
  const response = await f.app.request('/v1/book/uploads', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      header: first.header,
      scopeId: (await f.sources.changes(owner, 0)).scopeId,
      authorizedStorage: 'a'.repeat(64),
    }),
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'STORAGE_DISCLOSURE_CHANGED' });
});

it('resumes a manuscript larger than the request limit through encrypted files after recreating the service', async () => {
  const parent = path.resolve('.work');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(path.join(parent, 'book-sync-test-'));
  const cipher = new DataCipher(randomBytes(32));
  const vaults = path.join(directory, 'vaults');
  const mediaPath = path.join(directory, 'parts');
  try {
    const repository = new FileRepository(vaults, cipher);
    const f = await fixture(repository, new FileBlobStore(mediaPath), cipher);
    let library = f.original;
    for (let index = 0; index < 110; index++)
      library = editPage(
        library,
        library.pages[0]!.id,
        `History ${index}`,
        `PRIVATE LARGE HISTORY ${index} ${'x'.repeat(19000)}`,
        `large-version-${index}`,
        evidence.importedAt,
      );
    const large = f.pack('large', [], library);
    expect(large.encoded.length).toBeGreaterThan(2000000);
    await f.books.begin(owner, large.header);
    await f.books.put(owner, large.node.id, 0, large.encoded.slice(0, SOURCE_TRANSFER_PART_SIZE));
    await repository.close();
    const reopened = new FileRepository(vaults, cipher);
    const media = new MediaService(reopened, new FileBlobStore(mediaPath), cipher);
    const sources = new SourceSyncService(reopened, media);
    const books = new BookSyncService(reopened, media.bookObjects, sources);
    const status = await books.begin(owner, large.header);
    expect(status.completedParts).toEqual([0]);
    for (let index = 1; index < Math.ceil(large.encoded.length / SOURCE_TRANSFER_PART_SIZE); index++)
      await books.put(
        owner,
        large.node.id,
        index,
        large.encoded.slice(index * SOURCE_TRANSFER_PART_SIZE, (index + 1) * SOURCE_TRANSFER_PART_SIZE),
      );
    await books.complete(owner, large.node.id);
    const returned = [];
    for (let index = 0; index < Math.ceil(large.encoded.length / SOURCE_TRANSFER_PART_SIZE); index++)
      returned.push((await books.part(owner, large.node.id, index)).base64);
    expect(returned.join('')).toBe(large.encoded);
    const metadata = await readFile(path.join(vaults, `${owner}.json`), 'utf8');
    expect(metadata).not.toContain('PRIVATE LARGE HISTORY');
    expect(metadata.length).toBeLessThan(30000);
    for (const name of await readdir(mediaPath))
      expect((await readFile(path.join(mediaPath, name), 'utf8')).includes('PRIVATE LARGE HISTORY')).toBe(
        false,
      );
    await reopened.close();
  } finally {
    if (path.dirname(path.resolve(directory)) !== parent) throw new Error('Unsafe cleanup');
    await rm(directory, { recursive: true, force: true });
  }
});
