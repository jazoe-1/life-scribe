import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  communityPublicationSchema,
  letterReminderSchema,
  letterSchema,
  letterThreadSchema,
  mailboxEntrySchema,
} from '@life/core';
import { productApp } from './product';
import { MemoryRepository } from './repository';

function fixture() {
  const repo = new MemoryRepository();
  const app = new Hono<{ Variables: { owner: string } }>();
  app.use('*', async (c, next) => {
    c.set('owner', 'a'.repeat(64));
    await next();
  });
  app.route('/v1', productApp(repo));
  return app;
}

describe('P0 product routes', () => {
  it('persists packaging, memory, assistant and stats preferences', async () => {
    const app = fixture();
    const packaging = await app.request('/v1/packaging/select', {
      method: 'POST',
      body: JSON.stringify({ kind: 'anime' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(packaging.status).toBe(200);
    expect((await packaging.json()).selectedId).toBe('anime');
    const memory = await app.request('/v1/memory', {
      method: 'POST',
      body: JSON.stringify({ category: 'preference', key: '照旧', value: '短句' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(memory.status).toBe(201);
    const assistant = await app.request('/v1/assistant/messages', {
      method: 'POST',
      body: JSON.stringify({ text: '照旧' }),
      headers: { 'content-type': 'application/json' },
    });
    expect((await assistant.json()).messages[1].text).toContain('番剧');
    const stats = await app.request('/v1/book/stats', {
      method: 'PATCH',
      body: JSON.stringify({ show: false }),
      headers: { 'content-type': 'application/json' },
    });
    expect((await stats.json()).show).toBe(false);
    const listed = await app.request('/v1/memory');
    expect((await listed.json()).items).toHaveLength(1);
  });

  it('compiles and stores a reproducible prompt run', async () => {
    const app = fixture();
    await app.request('/v1/memory', {
      method: 'POST',
      body: JSON.stringify({ category: 'preference', key: '节奏', value: '短句' }),
      headers: { 'content-type': 'application/json' },
    });
    const response = await app.request('/v1/prompt/compile', {
      method: 'POST',
      body: JSON.stringify({ intent: '重写这一页', slots: { tone: '克制' } }),
      headers: { 'content-type': 'application/json' },
    });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.run.templateVersion).toBe('1');
    expect(body.run.compiledPrompt).toContain('讲法：');
    expect(body.run.dependencies).toContain('memory:confirmed');
    const runs = await app.request('/v1/prompt/runs');
    expect((await runs.json()).runs).toHaveLength(1);
  });

  it('prevents changing a locked packaging profile', async () => {
    const app = fixture();
    const locked = await app.request('/v1/packaging/select', {
      method: 'POST',
      body: JSON.stringify({ kind: 'film', locked: true }),
      headers: { 'content-type': 'application/json' },
    });
    expect(locked.status).toBe(200);
    const rejected = await app.request('/v1/packaging/select', {
      method: 'POST',
      body: JSON.stringify({ kind: 'anime' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(rejected.status).toBe(409);
    expect((await rejected.json()).error).toBe('PACKAGING_LOCKED');
  });

  it('returns auditable assistant tool messages for memory actions', async () => {
    const app = fixture();
    const response = await app.request('/v1/assistant/messages', {
      method: 'POST',
      body: JSON.stringify({
        text: 'remember my preferred language',
        action: 'remember',
        memory: { category: 'language', key: 'language', value: '中文' },
      }),
      headers: { 'content-type': 'application/json' },
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.messages.map((item: { role: string }) => item.role)).toEqual(['user', 'tool', 'assistant']);
    expect(body.messages[1].tool).toBe('memory.save');
    expect(body.messages[1].reversible).toBe(true);
    const memories = await app.request('/v1/memory');
    expect((await memories.json()).items[0].value).toBe('中文');
  });

  it('previews mutating assistant actions until explicitly confirmed', async () => {
    const app = fixture();
    const response = await app.request('/v1/assistant/messages', {
      method: 'POST',
      body: JSON.stringify({
        text: 'save this preference',
        action: 'remember',
        confirm: false,
        memory: { category: 'preference', key: 'tone', value: 'short' },
      }),
      headers: { 'content-type': 'application/json' },
    });
    const body = await response.json();
    expect(body.messages[1].toolStatus).toBe('preview');
    expect(body.messages[1].toolCallId).toMatch(/^tool-/);
    expect((await (await app.request('/v1/memory')).json()).items).toHaveLength(0);
  });

  it('keeps sealed pages private until their opening time', async () => {
    const app = fixture();
    const future = new Date(Date.now() + 60_000).toISOString();
    const created = await app.request('/v1/sealed', {
      method: 'POST',
      body: JSON.stringify({ text: '只在未来打开的内容', openAt: future }),
      headers: { 'content-type': 'application/json' },
    });
    expect(created.status).toBe(201);
    const sealed = await created.json();
    expect(sealed.text).toBeUndefined();
    const blocked = await app.request(`/v1/sealed/${sealed.id}/open`, { method: 'POST' });
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error).toBe('SEALED_UNTIL');

    const available = await app.request('/v1/sealed', {
      method: 'POST',
      body: JSON.stringify({ text: '现在可以打开', openAt: new Date(Date.now() - 1_000).toISOString() }),
      headers: { 'content-type': 'application/json' },
    });
    const unlocked = await available.json();
    expect(unlocked.text).toBe('现在可以打开');
    const opened = await app.request(`/v1/sealed/${unlocked.id}/open`, { method: 'POST' });
    expect(opened.status).toBe(200);
    expect((await opened.json()).status).toBe('opened');
  });

  it('validates notification schedules and disables local signals when personalization is withdrawn', async () => {
    const app = fixture();
    const invalid = await app.request('/v1/notifications', {
      method: 'PATCH',
      body: JSON.stringify({ revealTime: '25:90' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(invalid.status).toBe(400);

    const valid = await app.request('/v1/notifications', {
      method: 'PATCH',
      body: JSON.stringify({ enabled: true, revealTime: '21:15', quietStart: '23:00', quietEnd: '07:30' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(valid.status).toBe(200);
    expect((await valid.json()).revealTime).toBe('21:15');

    const consent = await app.request('/v1/consents', {
      method: 'PATCH',
      body: JSON.stringify({ localPersonalization: false }),
      headers: { 'content-type': 'application/json' },
    });
    expect(consent.status).toBe(200);
    expect((await consent.json()).localPersonalization).toBe(false);
  });

  it('returns 404 for an unknown memory and clears product data on account deletion', async () => {
    const app = fixture();
    const missing = await app.request('/v1/memory/missing', {
      method: 'PATCH',
      body: JSON.stringify({ value: 'x' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toBe('MEMORY_NOT_FOUND');

    await app.request('/v1/memory', {
      method: 'POST',
      body: JSON.stringify({ category: 'fact', key: 'name', value: 'Ada' }),
      headers: { 'content-type': 'application/json' },
    });
    const exported = await app.request('/v1/data/export', { method: 'POST' });
    expect(exported.status).toBe(200);
    expect((await exported.json()).exportedAt).toBeTruthy();

    const deleted = await app.request('/v1/data', { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect((await (await app.request('/v1/memory')).json()).items).toHaveLength(0);
    expect((await (await app.request('/v1/packaging')).json()).selectedId).toBe('film');
  });

  it('removes participant-side letter copies when an account is deleted', async () => {
    const repo = new MemoryRepository();
    const author = 'a'.repeat(64);
    const reader = 'b'.repeat(64);
    const thread = letterThreadSchema.parse({
      id: 'thread-delete',
      pageId: 'page-delete',
      authorId: author,
      readerId: reader,
      createdAt: '2026-10-28T00:00:00.000Z',
      updatedAt: '2026-10-28T00:00:00.000Z',
      lastActivityAt: '2026-10-28T00:00:00.000Z',
    });
    const letter = letterSchema.parse({
      id: 'letter-delete',
      threadId: thread.id,
      pageId: thread.pageId,
      senderId: author,
      recipientId: reader,
      text: 'x'.repeat(100),
      createdAt: '2026-10-28T00:00:00.000Z',
    });
    const reminder = letterReminderSchema.parse({
      threadId: thread.id,
      sentAt: '2026-10-28T00:00:00.000Z',
      expiresAt: '2026-11-05T00:00:00.000Z',
    });
    const mailbox = mailboxEntrySchema.parse({
      letterId: letter.id,
      ownerId: reader,
      location: 'inbox',
      updatedAt: '2026-10-28T00:00:00.000Z',
    });
    await repo.mutate(author, (tenant) => {
      tenant.product!.letterThreads = [thread];
      tenant.product!.letters = [letter];
      tenant.product!.letterReminders = [reminder];
    });
    await repo.mutate(reader, (tenant) => {
      tenant.product!.letterThreads = [thread];
      tenant.product!.letters = [letter];
      tenant.product!.letterReminders = [reminder];
      tenant.product!.mailbox = [mailbox];
    });
    const app = new Hono<{ Variables: { owner: string } }>();
    app.use('*', async (c, next) => {
      c.set('owner', c.req.header('x-owner') === 'b' ? reader : author);
      await next();
    });
    app.route('/v1', productApp(repo));
    const deleted = await app.request('/v1/data', { method: 'DELETE', headers: { 'x-owner': 'a' } });
    expect(deleted.status).toBe(200);
    const after = (await repo.read(reader)).product!;
    expect(after.letterThreads).toEqual([]);
    expect(after.letters).toEqual([]);
    expect(after.letterReminders).toEqual([]);
    expect(after.mailbox).toEqual([]);
  });

  it('removes synced community publication copies when the author account is deleted', async () => {
    const repo = new MemoryRepository();
    const author = 'a'.repeat(64);
    const reader = 'b'.repeat(64);
    const publication = communityPublicationSchema.parse({
      id: 'publication-delete',
      shareId: 'share-delete',
      pageId: 'page-delete',
      anonymousId: '旅人-0001',
      title: '一页旧时光',
      text: '一段已经通过隐私检查的公开文字。',
      fiction: false,
      receiveLetters: false,
      aiLabel: 'AI 辅助脱敏 · 本人已核对',
      status: 'published',
      moderation: 'approved',
      createdAt: '2026-10-28T00:00:00.000Z',
      publishedAt: '2026-10-28T00:00:00.000Z',
    });
    await repo.mutate(author, (tenant) => {
      tenant.product!.communityPublications = [publication];
    });
    await repo.mutate(reader, (tenant) => {
      tenant.product!.communityPublications = [publication];
    });
    const app = new Hono<{ Variables: { owner: string } }>();
    app.use('*', async (c, next) => {
      c.set('owner', c.req.header('x-owner') === 'b' ? reader : author);
      await next();
    });
    app.route('/v1', productApp(repo));

    const before = await app.request('/v1/community', { headers: { 'x-owner': 'b' } });
    expect((await before.json()).publications).toHaveLength(1);
    const deleted = await app.request('/v1/data', { method: 'DELETE', headers: { 'x-owner': 'a' } });
    expect(deleted.status).toBe(200);

    const after = (await repo.read(reader)).product!;
    expect(after.communityPublications).toEqual([]);
    const feed = await app.request('/v1/community', { headers: { 'x-owner': 'b' } });
    expect((await feed.json()).publications).toEqual([]);
  });

  it('exports the account envelope and reports the server data deletion boundary', async () => {
    const app = fixture();
    await app.request('/v1/memory', {
      method: 'POST',
      body: JSON.stringify({ category: 'fact', key: 'city', value: 'Shanghai' }),
      headers: { 'content-type': 'application/json' },
    });
    const exported = await app.request('/v1/data/export', { method: 'POST' });
    const body = await exported.json();
    expect(body.format).toBe('life-scribe-account-v1');
    expect(body.scope).toEqual({
      product: true,
      jobs: true,
      uploads: true,
      generatedImages: true,
      synchronization: true,
    });
    expect(body.product.memories[0].key).toBe('city');
    expect(body.mediaManifest).toEqual({
      originals: [],
      generatedImages: [],
      note: expect.any(String),
    });
    expect(body.server).toHaveProperty('jobs');
    expect(body.redactions).toContain('model API keys');

    const deleted = await app.request('/v1/data', { method: 'DELETE' });
    const deletion = await deleted.json();
    expect(deletion.remoteRevocationRequired).toBe(true);
    expect(deletion.counts).toEqual({ jobs: 0, uploads: 0, generatedImages: 0, letters: 0, publications: 0 });
    expect(deletion.revocation.externalCopies).toEqual({
      modelService: false,
      sourceSync: false,
      bookSync: false,
      community: false,
      letters: false,
    });
    expect(deletion.revocation.requestedAt).toBe(deletion.deletedAt);
    expect(deletion.revocation.notice).toContain('provider-side revocation');
    const receipts = await app.request('/v1/data/revocations');
    expect((await receipts.json()).receipts).toHaveLength(1);
    expect((await (await app.request('/v1/data/export', { method: 'POST' })).json()).server.jobs).toEqual({});
  });

  it('returns authorized original and generated media through explicit account export paths', async () => {
    const repo = new MemoryRepository();
    const media = {
      readOriginal: async () => ({ id: 'asset-1', mimeType: 'image/png', base64: 'AAAA' }),
      readGenerated: async () => ({
        id: 'art-' + 'a'.repeat(32),
        assetId: 'art-' + 'a'.repeat(32),
        mimeType: 'image/png',
        checksum: 'b'.repeat(64),
        width: 64,
        height: 64,
        base64: 'AAAA',
      }),
    };
    await repo.mutate('a'.repeat(64), (tenant) => {
      tenant.uploads = {
        original: {
          id: 'original',
          evidenceId: 'evidence-1',
          mimeType: 'image/png',
          encodedLength: 4,
          checksum: 'c'.repeat(64),
          parts: {},
          complete: true,
          createdAt: new Date().toISOString(),
        },
      };
    });
    const app = new Hono<{ Variables: { owner: string } }>();
    app.use('*', async (c, next) => {
      c.set('owner', 'a'.repeat(64));
      await next();
    });
    app.route('/v1', productApp(repo, { media: media as never }));
    const original = await app.request('/v1/data/export/original/original');
    expect(original.status).toBe(200);
    expect((await original.json()).asset.base64).toBe('AAAA');
    const generated = await app.request(`/v1/data/export/generated/art-${'a'.repeat(32)}`);
    expect(generated.status).toBe(200);
    expect((await generated.json()).kind).toBe('generated-image');
  });
});
