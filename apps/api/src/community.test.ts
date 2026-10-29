import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { anonymousTravelerId, letterReportSchema } from '@life/core';
import { productApp } from './product';
import { MemoryRepository } from './repository';

function fixture() {
  const repo = new MemoryRepository();
  const app = new Hono<{ Variables: { owner: string } }>();
  app.use('*', async (c, next) => {
    c.set('owner', c.req.header('x-owner') === 'b' ? 'b'.repeat(64) : 'a'.repeat(64));
    await next();
  });
  app.route('/v1', productApp(repo));
  return app;
}

function adminFixture() {
  const repo = new MemoryRepository();
  const app = new Hono<{ Variables: { owner: string } }>();
  app.use('*', async (c, next) => {
    c.set('owner', c.req.header('x-owner') === 'b' ? 'b'.repeat(64) : 'a'.repeat(64));
    await next();
  });
  app.route('/v1', productApp(repo, { communityAdminToken: 'community-admin-secret' }));
  return app;
}

function ownerHeaders(owner: 'a' | 'b') {
  return { 'x-owner': owner };
}

const share = {
  id: 'share-1',
  pageId: 'page-1',
  sourceVersionId: 'version-1',
  sourceRevision: 1,
  evidenceIds: ['evidence-1'],
  originalTitle: '原始标题',
  originalText: '原始正文',
  sourceHasFiction: false,
  level: 2,
  title: '匿名的一页',
  text: '今天的风从窗边经过，我把这一页寄给陌生人。',
  privateTerms: [],
  revision: 1,
  model: 'fixture',
  reviewedPrivacy: true,
  createdAt: '2026-10-28T00:00:00.000Z',
  check: {
    report: { score: 0, risks: [], hasOtherPeople: false },
    revision: 1,
    model: 'fixture',
    createdAt: '2026-10-28T00:00:00.000Z',
  },
};

describe('community product routes', () => {
  it('publishes an approved share, counts one resonance and supports revocation', async () => {
    const app = fixture();
    const created = await app.request('/v1/community/publications', {
      method: 'POST',
      body: JSON.stringify({ share, anonymousId: '旅人-0007' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(created.status).toBe(201);
    const publication = await created.json();
    expect(publication.status).toBe('pending_review');

    const reviewed = await app.request(`/v1/community/publications/${publication.id}/review`, {
      method: 'POST',
      body: JSON.stringify({ approved: true }),
      headers: { 'content-type': 'application/json' },
    });
    expect((await reviewed.json()).status).toBe('published');

    const resonance = await app.request(`/v1/community/publications/${publication.id}/resonance`, {
      method: 'POST',
    });
    expect(resonance.status).toBe(201);
    const duplicate = await app.request(`/v1/community/publications/${publication.id}/resonance`, {
      method: 'POST',
    });
    expect(duplicate.status).toBe(409);

    const report = await app.request(`/v1/community/publications/${publication.id}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason: '需要人工复核。' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(report.status).toBe(201);
    const duplicateReport = await app.request(`/v1/community/publications/${publication.id}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason: '重复举报。' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(duplicateReport.status).toBe(409);

    const blocked = await app.request(`/v1/community/publications/${publication.id}/block`, {
      method: 'POST',
    });
    expect(blocked.status).toBe(201);
    expect((await (await app.request('/v1/community')).json()).publications).toHaveLength(0);
    const unblocked = await app.request(`/v1/community/publications/${publication.id}/block`, {
      method: 'DELETE',
    });
    expect(unblocked.status).toBe(200);

    const revoked = await app.request(`/v1/community/publications/${publication.id}/revoke`, {
      method: 'POST',
    });
    expect((await revoked.json()).status).toBe('revoked');
  });

  it('creates a weekly issue and only exposes it after publishing', async () => {
    const app = fixture();
    const created = await app.request('/v1/community/issues', {
      method: 'POST',
      body: JSON.stringify({
        issueDate: '2026-10-28',
        title: '人间周刊 01',
        publicationIds: ['publication-1'],
      }),
      headers: { 'content-type': 'application/json' },
    });
    expect(created.status).toBe(201);
    expect((await (await app.request('/v1/community')).json()).issues).toHaveLength(0);

    const published = await app.request('/v1/community/issues', {
      method: 'POST',
      body: JSON.stringify({
        issueDate: '2026-10-29',
        title: '人间周刊 02',
        publicationIds: ['publication-1'],
        publish: true,
      }),
      headers: { 'content-type': 'application/json' },
    });
    expect((await published.json()).status).toBe('published');
    expect((await (await app.request('/v1/community')).json()).issues).toHaveLength(1);
  });

  it('allows only the author to change live letter reception and rejects revoked pages', async () => {
    const app = fixture();
    const created = await app.request('/v1/community/publications', {
      method: 'POST',
      body: JSON.stringify({
        share: { ...share, receiveLetters: true },
        anonymousId: anonymousTravelerId(13),
      }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    const createdPublication = await created.json();
    const reviewed = await app.request(`/v1/community/publications/${createdPublication.id}/review`, {
      method: 'POST',
      body: JSON.stringify({ approved: true }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    const publication = await reviewed.json();

    const closed = await app.request(`/v1/community/publications/${publication.id}/letters`, {
      method: 'PATCH',
      body: JSON.stringify({ receiveLetters: false }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    expect(closed.status).toBe(200);
    expect((await closed.json()).receiveLetters).toBe(false);

    const closedStart = await app.request('/v1/letters/threads', {
      method: 'POST',
      body: JSON.stringify({ pageId: share.pageId, readerId: 'b'.repeat(64) }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    expect(closedStart.status).toBe(409);
    expect((await closedStart.json()).error).toBe('LETTERS_DISABLED');

    const unauthorized = await app.request(`/v1/community/publications/${publication.id}/letters`, {
      method: 'PATCH',
      body: JSON.stringify({ receiveLetters: true }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('b') },
    });
    expect(unauthorized.status).toBe(404);

    await app.request(`/v1/community/publications/${publication.id}/revoke`, {
      method: 'POST',
      headers: ownerHeaders('a'),
    });
    const revoked = await app.request(`/v1/community/publications/${publication.id}/letters`, {
      method: 'PATCH',
      body: JSON.stringify({ receiveLetters: true }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    expect(revoked.status).toBe(409);
    expect((await revoked.json()).error).toBe('PUBLICATION_REVOKED');

    const afterRevoke = await app.request('/v1/letters/threads', {
      method: 'POST',
      body: JSON.stringify({ pageId: share.pageId, readerId: 'b'.repeat(64) }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    expect(afterRevoke.status).toBe(409);
    expect((await afterRevoke.json()).error).toBe('PAGE_NOT_PUBLIC');
  });

  it('exposes approved publications across owners while keeping reader blocks private', async () => {
    const app = fixture();
    const created = await app.request('/v1/community/publications', {
      method: 'POST',
      body: JSON.stringify({ share, anonymousId: anonymousTravelerId(11) }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    const createdPublication = await created.json();
    const reviewed = await app.request(`/v1/community/publications/${createdPublication.id}/review`, {
      method: 'POST',
      body: JSON.stringify({ approved: true }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    const publication = await reviewed.json();
    const feed = await app.request('/v1/community', { headers: ownerHeaders('b') });
    const feedBody = await feed.json();
    expect(feedBody.publications).toHaveLength(1);
    const resonance = await app.request(`/v1/community/publications/${publication.id}/resonance`, {
      method: 'POST',
      headers: ownerHeaders('b'),
    });
    expect(resonance.status).toBe(201);
    const blocked = await app.request(`/v1/community/publications/${publication.id}/block`, {
      method: 'POST',
      headers: ownerHeaders('b'),
    });
    expect(blocked.status).toBe(201);
    expect(
      (await (await app.request('/v1/community', { headers: ownerHeaders('b') })).json()).publications,
    ).toHaveLength(0);
    expect(
      (await (await app.request('/v1/community', { headers: ownerHeaders('a') })).json()).publications,
    ).toHaveLength(1);
  });

  it('removes synced publication copies when the author deletes account data', async () => {
    const repo = new MemoryRepository();
    const app = new Hono<{ Variables: { owner: string } }>();
    app.use('*', async (c, next) => {
      c.set('owner', c.req.header('x-owner') === 'b' ? 'b'.repeat(64) : 'a'.repeat(64));
      await next();
    });
    app.route('/v1', productApp(repo));
    const created = await app.request('/v1/community/publications', {
      method: 'POST',
      body: JSON.stringify({ share, anonymousId: anonymousTravelerId(14) }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    const createdPublication = await created.json();
    const reviewed = await app.request(`/v1/community/publications/${createdPublication.id}/review`, {
      method: 'POST',
      body: JSON.stringify({ approved: true }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    const publication = await reviewed.json();
    await repo.mutate('b'.repeat(64), (tenant) => {
      tenant.product!.communityPublications = [publication];
    });
    expect(
      (await (await app.request('/v1/community', { headers: ownerHeaders('b') })).json()).publications,
    ).toHaveLength(1);

    const deleted = await app.request('/v1/data', {
      method: 'DELETE',
      headers: ownerHeaders('a'),
    });
    expect(deleted.status).toBe(200);
    expect(
      (await (await app.request('/v1/community', { headers: ownerHeaders('b') })).json()).publications,
    ).toHaveLength(0);
  });

  it('removes synced publication copies when the author revokes a page', async () => {
    const repo = new MemoryRepository();
    const app = new Hono<{ Variables: { owner: string } }>();
    app.use('*', async (c, next) => {
      c.set('owner', c.req.header('x-owner') === 'b' ? 'b'.repeat(64) : 'a'.repeat(64));
      await next();
    });
    app.route('/v1', productApp(repo));
    const created = await app.request('/v1/community/publications', {
      method: 'POST',
      body: JSON.stringify({ share, anonymousId: anonymousTravelerId(15) }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    const createdPublication = await created.json();
    const reviewed = await app.request(`/v1/community/publications/${createdPublication.id}/review`, {
      method: 'POST',
      body: JSON.stringify({ approved: true }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    const publication = await reviewed.json();
    await repo.mutate('b'.repeat(64), (tenant) => {
      tenant.product!.communityPublications = [publication];
    });
    const revoked = await app.request(`/v1/community/publications/${publication.id}/revoke`, {
      method: 'POST',
      headers: ownerHeaders('a'),
    });
    expect(revoked.status).toBe(200);
    expect(
      (await (await app.request('/v1/community', { headers: ownerHeaders('b') })).json()).publications,
    ).toHaveLength(0);
  });

  it('protects moderation behind an operator token and allows cross-owner review and removal', async () => {
    const app = adminFixture();
    const created = await app.request('/v1/community/publications', {
      method: 'POST',
      body: JSON.stringify({ share, anonymousId: anonymousTravelerId(12) }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    const publication = await created.json();
    const denied = await app.request(`/v1/community/publications/${publication.id}/review`, {
      method: 'POST',
      body: JSON.stringify({ approved: true }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('a') },
    });
    expect(denied.status).toBe(403);

    const pending = await app.request('/v1/community/moderation/publications', {
      headers: { 'X-Community-Admin-Token': 'community-admin-secret', ...ownerHeaders('b') },
    });
    expect(pending.status).toBe(200);
    expect((await pending.json()).publications).toHaveLength(1);

    const reviewed = await app.request(`/v1/community/moderation/publications/${publication.id}/review`, {
      method: 'POST',
      body: JSON.stringify({ approved: true }),
      headers: {
        'content-type': 'application/json',
        'X-Community-Admin-Token': 'community-admin-secret',
        ...ownerHeaders('b'),
      },
    });
    expect((await reviewed.json()).status).toBe('published');

    const report = await app.request(`/v1/community/publications/${publication.id}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason: '运营复核' }),
      headers: { 'content-type': 'application/json', ...ownerHeaders('b') },
    });
    expect(report.status).toBe(201);

    const removed = await app.request(`/v1/community/moderation/publications/${publication.id}/remove`, {
      method: 'POST',
      body: JSON.stringify({ reason: '运营审核移除' }),
      headers: {
        'content-type': 'application/json',
        'X-Community-Admin-Token': 'community-admin-secret',
        ...ownerHeaders('b'),
      },
    });
    expect((await removed.json()).status).toBe('removed');
    const moderation = await app.request('/v1/community/moderation/publications', {
      headers: { 'X-Community-Admin-Token': 'community-admin-secret', ...ownerHeaders('b') },
    });
    expect((await moderation.json()).reports[0].report.status).toBe('reviewed');
  });

  it('exposes and resolves letter reports through the operator queue', async () => {
    const repo = new MemoryRepository();
    const owner = 'a'.repeat(64);
    const app = new Hono<{ Variables: { owner: string } }>();
    app.use('*', async (c, next) => {
      c.set('owner', owner);
      await next();
    });
    app.route('/v1', productApp(repo, { communityAdminToken: 'community-admin-secret' }));
    const report = letterReportSchema.parse({
      id: 'letter-report-operator',
      threadId: 'thread-operator',
      reporterId: owner,
      reason: '请运营复核这段来信。',
      createdAt: '2026-10-28T00:00:00.000Z',
    });
    await repo.mutate(owner, (tenant) => {
      tenant.product!.letterReports = [report];
    });
    const pending = await app.request('/v1/community/moderation/publications', {
      headers: { 'X-Community-Admin-Token': 'community-admin-secret' },
    });
    expect((await pending.json()).letterReports).toHaveLength(1);
    const reviewed = await app.request(`/v1/community/moderation/letters/${report.id}/review`, {
      method: 'POST',
      headers: { 'X-Community-Admin-Token': 'community-admin-secret' },
    });
    expect(reviewed.status).toBe(200);
    expect((await reviewed.json()).status).toBe('reviewed');
  });
});
