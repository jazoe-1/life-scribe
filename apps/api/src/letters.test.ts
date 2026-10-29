import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { productApp } from './product';
import { MemoryRepository } from './repository';

function fixture(communityAdminToken = '') {
  const repo = new MemoryRepository();
  const app = new Hono<{ Variables: { owner: string } }>();
  app.use('*', async (c, next) => {
    c.set('owner', c.req.header('x-test-owner') ?? 'a'.repeat(64));
    await next();
  });
  app.route('/v1', productApp(repo, { communityAdminToken }));
  return app;
}

const text = 'a'.repeat(100);
const ownerA = { 'x-test-owner': 'a'.repeat(64) };
const ownerB = { 'x-test-owner': 'b'.repeat(64) };

describe('letter product routes', () => {
  it('starts a thread, delivers one letter and supports mailbox storage', async () => {
    const app = fixture();
    const started = await app.request('/v1/letters/threads', {
      method: 'POST',
      body: JSON.stringify({ pageId: 'page-1', readerId: 'reader-1' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(started.status).toBe(201);
    const thread = await started.json();
    const delivered = await app.request(`/v1/letters/threads/${thread.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text }),
      headers: { 'content-type': 'application/json' },
    });
    expect(delivered.status).toBe(201);
    const body = await delivered.json();
    expect(body.letter.status).toBe('delivered');
    const stored = await app.request(`/v1/letters/${body.letter.id}/mailbox`, {
      method: 'PATCH',
      body: JSON.stringify({ stored: true }),
      headers: { 'content-type': 'application/json' },
    });
    expect(stored.status).toBe(200);
    expect((await stored.json()).location).toBe('sent');
    const listed = await app.request('/v1/letters/threads');
    const envelope = await listed.json();
    expect(envelope.threads).toHaveLength(1);
    expect(envelope.letters).toHaveLength(1);
    expect(envelope.mailbox).toHaveLength(1);
    expect(envelope.reminders).toEqual([]);
  });

  it('rejects invalid letter text and enforces one thread per page/reader', async () => {
    const app = fixture();
    const body = JSON.stringify({ pageId: 'page-1', readerId: 'reader-1' });
    const first = await app.request('/v1/letters/threads', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
    });
    expect(first.status).toBe(201);
    const duplicate = await app.request('/v1/letters/threads', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
    });
    expect(duplicate.status).toBe(409);
    const thread = await first.json();
    const invalid = await app.request(`/v1/letters/threads/${thread.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text: `${text} https://example.com` }),
      headers: { 'content-type': 'application/json' },
    });
    expect(invalid.status).toBe(409);
    expect((await invalid.json()).error).toBe('INVALID_TEXT');
  });

  it('delivers a cross-account reply while keeping the reader mailbox private', async () => {
    const app = fixture();
    const started = await app.request('/v1/letters/threads', {
      method: 'POST',
      body: JSON.stringify({ pageId: 'page-cross', readerId: ownerB['x-test-owner'] }),
      headers: { 'content-type': 'application/json', ...ownerA },
    });
    expect(started.status).toBe(201);
    const thread = await started.json();
    const first = await app.request(`/v1/letters/threads/${thread.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text }),
      headers: { 'content-type': 'application/json', ...ownerA },
    });
    expect(first.status).toBe(201);
    const firstLetter = (await first.json()).letter;
    const incomingStored = await app.request(`/v1/letters/${firstLetter.id}/mailbox`, {
      method: 'PATCH',
      body: JSON.stringify({ stored: true }),
      headers: { 'content-type': 'application/json', ...ownerB },
    });
    expect(incomingStored.status).toBe(200);
    expect((await incomingStored.json()).location).toBe('inbox');
    const delivered = await app.request(`/v1/letters/threads/${thread.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text }),
      headers: { 'content-type': 'application/json', ...ownerB },
    });
    expect(delivered.status).toBe(201);
    const letter = (await delivered.json()).letter;

    const readerFeed = await (await app.request('/v1/letters/threads', { headers: ownerB })).json();
    expect(readerFeed.threads).toHaveLength(1);
    expect(readerFeed.letters).toHaveLength(2);
    expect(readerFeed.mailbox).toHaveLength(1);

    const stored = await app.request(`/v1/letters/${letter.id}/mailbox`, {
      method: 'PATCH',
      body: JSON.stringify({ stored: true }),
      headers: { 'content-type': 'application/json', ...ownerB },
    });
    expect(stored.status).toBe(200);
    expect((await stored.json()).location).toBe('sent');
    const storedFeed = await (await app.request('/v1/letters/threads', { headers: ownerB })).json();
    expect(storedFeed.mailbox).toHaveLength(2);

    const read = await app.request(`/v1/letters/${letter.id}/read`, {
      method: 'POST',
      headers: ownerA,
    });
    expect(read.status).toBe(200);
    expect((await read.json()).letter.status).toBe('read');
  });

  it('requires the original sender to approve exporting an incoming letter', async () => {
    const app = fixture();
    const started = await app.request('/v1/letters/threads', {
      method: 'POST',
      body: JSON.stringify({ pageId: 'page-export', readerId: ownerB['x-test-owner'] }),
      headers: { 'content-type': 'application/json', ...ownerA },
    });
    const thread = await started.json();
    const delivered = await app.request(`/v1/letters/threads/${thread.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text }),
      headers: { 'content-type': 'application/json', ...ownerA },
    });
    const letter = (await delivered.json()).letter;
    const rejected = await app.request(`/v1/letters/${letter.id}/export`, {
      method: 'PATCH',
      body: JSON.stringify({ approved: true }),
      headers: { 'content-type': 'application/json', ...ownerB },
    });
    expect(rejected.status).toBe(403);
    const approved = await app.request(`/v1/letters/${letter.id}/export`, {
      method: 'PATCH',
      body: JSON.stringify({ approved: true }),
      headers: { 'content-type': 'application/json', ...ownerA },
    });
    expect(approved.status).toBe(200);
    expect((await approved.json()).exportApprovedAt).toBeTruthy();
  });

  it('allows participants to report or block a thread and blocks delivery until unblocked', async () => {
    const app = fixture();
    const started = await app.request('/v1/letters/threads', {
      method: 'POST',
      body: JSON.stringify({ pageId: 'page-moderation', readerId: ownerB['x-test-owner'] }),
      headers: { 'content-type': 'application/json', ...ownerA },
    });
    const thread = await started.json();
    const report = await app.request(`/v1/letters/threads/${thread.id}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason: '需要人工处理这段来信。' }),
      headers: { 'content-type': 'application/json', ...ownerB },
    });
    expect(report.status).toBe(201);
    const duplicate = await app.request(`/v1/letters/threads/${thread.id}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason: '重复举报。' }),
      headers: { 'content-type': 'application/json', ...ownerB },
    });
    expect(duplicate.status).toBe(409);
    const blocked = await app.request(`/v1/letters/threads/${thread.id}/block`, {
      method: 'POST',
      headers: ownerB,
    });
    expect(blocked.status).toBe(201);
    const refused = await app.request(`/v1/letters/threads/${thread.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text }),
      headers: { 'content-type': 'application/json', ...ownerA },
    });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toBe('BLOCKED');
    const futureThread = await app.request('/v1/letters/threads', {
      method: 'POST',
      body: JSON.stringify({ pageId: 'page-moderation-2', readerId: ownerB['x-test-owner'] }),
      headers: { 'content-type': 'application/json', ...ownerA },
    });
    expect(futureThread.status).toBe(409);
    expect((await futureThread.json()).error).toBe('BLOCKED');
    const unblocked = await app.request(`/v1/letters/threads/${thread.id}/block`, {
      method: 'DELETE',
      headers: ownerB,
    });
    expect(unblocked.status).toBe(200);
    const delivered = await app.request(`/v1/letters/threads/${thread.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text }),
      headers: { 'content-type': 'application/json', ...ownerA },
    });
    expect(delivered.status).toBe(201);
  });

  it('exposes letter reports to operators and marks them reviewed', async () => {
    const app = fixture('letters-admin-secret');
    const started = await app.request('/v1/letters/threads', {
      method: 'POST',
      body: JSON.stringify({ pageId: 'page-operator', readerId: ownerB['x-test-owner'] }),
      headers: { 'content-type': 'application/json', ...ownerA },
    });
    const thread = await started.json();
    const report = await app.request(`/v1/letters/threads/${thread.id}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason: '运营需要查看这段来信。' }),
      headers: { 'content-type': 'application/json', ...ownerB },
    });
    const reportBody = await report.json();
    const queue = await app.request('/v1/community/moderation/publications', {
      headers: { 'X-Community-Admin-Token': 'letters-admin-secret' },
    });
    expect(queue.status).toBe(200);
    expect((await queue.json()).letterReports).toHaveLength(1);
    const reviewed = await app.request(`/v1/community/moderation/letters/${reportBody.id}/review`, {
      method: 'POST',
      headers: { 'X-Community-Admin-Token': 'letters-admin-secret' },
    });
    expect(reviewed.status).toBe(200);
    expect((await reviewed.json()).status).toBe('reviewed');
  });
});
