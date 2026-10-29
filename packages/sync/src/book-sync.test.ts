import 'fake-indexeddb/auto';
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createVault } from '@life/platform';
import {
  bookHeaderSchema,
  bookInboxSchema,
  bookManifestSchema,
  bookNodeSchema,
  editPage,
  pageContent,
  sourceSyncPolicySchema,
} from '@life/core';
import { BookController, type AutomationExecution } from './index';
import { createApp } from '../../../apps/api/src/app';
import { DraftService } from '../../../apps/api/src/service';
import { MemoryRepository, DataCipher } from '../../../apps/api/src/repository';
import { MediaService, type BlobStore } from '../../../apps/api/src/media';

afterEach(() => vi.unstubAllGlobals());
const context = (): AutomationExecution => ({
  environment: async () => ({ online: true, network: 'wifi', charging: true }),
  deadline: Date.now() + 20000,
});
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
async function fixture() {
  const name = `book-client-${crypto.randomUUID()}`;
  const controller = new BookController(await createVault(name));
  await controller.initialize();
  const repository = new MemoryRepository();
  const media = new MediaService(repository, new Blobs(), new DataCipher(randomBytes(32)));
  const execute = vi.fn(async () => {
    throw new Error('Book sync never calls a model');
  });
  const schedule = vi.fn(async () => {});
  const app = createApp(
    new DraftService(
      repository,
      { baseUrl: '', apiKey: '', model: '', inputPriceMicros: 0, outputPriceMicros: 0 },
      execute,
      media,
    ),
    schedule,
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => app.request(url, init)),
  );
  await controller.addEvidence({ type: 'text', text: 'PRIVATE BOOK SOURCE' });
  const disclosure = await controller.sources.disclosure();
  await controller.sources.configure(
    sourceSyncPolicySchema.parse({
      schedule: 'when-ready',
      direction: 'upload',
      book: true,
      types: { text: true, photos: false, audio: false },
    }),
    { serviceUrl: controller.snapshot().settings.apiUrl, revision: disclosure.revision },
  );
  await controller.edit(controller.snapshot().pages[0]!.id, 'Private page', 'PRIVATE BOOK EDIT');
  return { controller, repository, execute, schedule };
}
it('queues, uploads and reopens an encrypted book revision without creating an AI job', async () => {
  const f = await fixture();
  await f.controller.sources.run(context());
  await f.controller.books.run(context());
  expect(f.controller.snapshot().bookOutbox[0]?.status).toBe('uploaded');
  expect(f.controller.snapshot().bookLinks[0]?.appliedHash).toBeTruthy();
  const tenant = await f.repository.read(
    createHash('sha256')
      .update((await f.controller.vault.getSecret('installation-token'))!)
      .digest('hex'),
  );
  expect(Object.keys(tenant.bookSync?.nodes ?? {})).toHaveLength(1);
  expect(tenant.jobs).toEqual({});
  expect(tenant.budget).toEqual({});
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.schedule).not.toHaveBeenCalled();
  const reopened = new BookController(f.controller.vault);
  await reopened.initialize();
  await reopened.books.run(context());
  expect(reopened.snapshot().bookOutbox[0]?.status).toBe('uploaded');
});
it('cancels a queued book revision when its source is deleted and does not send a stale manuscript', async () => {
  const f = await fixture();
  await f.controller.sources.run(context());
  await f.controller.books.queue(context());
  expect(f.controller.snapshot().bookOutbox).toHaveLength(1);
  const id = f.controller.snapshot().evidence[0]!.id;
  await f.controller.removeEvidence(id);
  expect(f.controller.snapshot().bookOutbox).toEqual([]);
  expect(f.controller.snapshot().bookInbox).toEqual([]);
  expect(f.controller.snapshot().tombstones.some((item) => item.id === id)).toBe(true);
  await f.controller.books.run(context());
  expect(
    Object.keys(
      (
        await f.repository.read(
          createHash('sha256')
            .update((await f.controller.vault.getSecret('installation-token'))!)
            .digest('hex'),
        )
      ).bookSync?.nodes ?? {},
    ),
  ).toHaveLength(0);
});

it('resolves a visible book branch by selecting the remote version while retaining local history', async () => {
  const f = await fixture();
  await f.controller.sources.run(context());
  await f.controller.books.run(context());
  const before = f.controller.snapshot();
  const localPage = before.pages[0]!;
  const remote = editPage(
    before,
    localPage.id,
    'Remote branch',
    'REMOTE BRANCH TEXT',
    'remote-branch-version',
    '2026-10-28T12:00:00.000Z',
  );
  const content = pageContent(remote.pages[0]!);
  const node = bookNodeSchema.parse({
    id: 'a'.repeat(64),
    date: localPage.date,
    generation: 0,
    parents: [],
    evidence: [f.controller.snapshot().bookOutbox[0]!.header.evidence[0]!],
    content,
    createdAt: '2026-10-28T12:00:00.000Z',
  });
  const header = bookHeaderSchema.parse({
    id: node.id,
    date: node.date,
    generation: node.generation,
    parents: node.parents,
    evidence: node.evidence,
    createdAt: node.createdAt,
    checksum: 'c'.repeat(64),
    encodedLength: 4,
  });
  const inbox = bookInboxSchema.parse({
    id: 'book-inbox-branch',
    manifest: bookManifestSchema.parse({
      date: node.date,
      generation: 0,
      version: 1,
      heads: [header],
      resetSources: [],
    }),
    nodes: [node],
    reason: 'conflict',
    updatedAt: '2026-10-28T12:00:00.000Z',
  });
  await f.controller.update((library) => ({ ...library, bookInbox: [inbox] }));
  await f.controller.books.resolve(inbox.id, node.id);
  const merged = f.controller.snapshot();
  expect(merged.bookInbox).toEqual([]);
  expect(
    merged.pages[0]!.versions.some((version) => version.statements[0]?.text === 'REMOTE BRANCH TEXT'),
  ).toBe(true);
  expect(merged.pages[0]!.versions.length).toBeGreaterThan(1);
  expect(
    merged.pages[0]!.versions.find((version) => version.id === merged.pages[0]!.currentVersionId)
      ?.statements[0]?.text,
  ).toBe('REMOTE BRANCH TEXT');
});
