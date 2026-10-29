import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import {
  capture,
  communityPublicationSchema,
  currentVersion,
  emptyLibrary,
  evidenceSchema,
  pageShareText,
  shareSchema,
} from '@life/core';
import { createVault } from '@life/platform';
import { BookController } from './index';

afterEach(() => vi.unstubAllGlobals());

it('syncs approved cross-account community pages and reader-private moderation state', async () => {
  const controller = new BookController(await createVault(`community-sync-${crypto.randomUUID()}`));
  await controller.initialize();
  const now = '2026-10-28T00:00:00.000Z';
  const publication = communityPublicationSchema.parse({
    id: 'publication-remote',
    shareId: 'share-remote',
    anonymousId: '旅人-0001',
    title: '远方的一页',
    text: '一页只留下已经审核过的文字。',
    fiction: false,
    aiLabel: 'AI 辅助脱敏',
    status: 'published',
    moderation: 'approved',
    createdAt: now,
    publishedAt: now,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        publications: [publication],
        issues: [],
        reports: [],
        blocks: [{ publicationId: publication.id, blockerId: 'local-owner', createdAt: now }],
      }),
    ),
  );
  await controller.syncCommunity();
  expect(controller.snapshot().communityPublications).toEqual([publication]);
  expect(controller.snapshot().communityBlocks[0]?.publicationId).toBe(publication.id);
});

it('persists a daily three-page random community limit', async () => {
  const controller = new BookController(await createVault(`community-daily-limit-${crypto.randomUUID()}`));
  await controller.initialize();
  const now = '2026-10-28T12:00:00.000Z';
  const publications = [1, 2, 3, 4].map((index) =>
    communityPublicationSchema.parse({
      id: `publication-daily-${index}`,
      shareId: `share-daily-${index}`,
      anonymousId: `旅人-${String(index).padStart(4, '0')}`,
      title: `随机页 ${index}`,
      text: '一段可公开的文字。',
      fiction: false,
      aiLabel: 'AI 辅助脱敏',
      status: 'published',
      moderation: 'approved',
      createdAt: now,
      publishedAt: now,
    }),
  );
  await controller.update((library) => ({ ...library, communityPublications: publications }));
  const selected = new Set<string>();
  for (let index = 0; index < 3; index++)
    selected.add(await controller.randomCommunityPublication(new Date(now)));
  expect(selected).toHaveLength(3);
  expect(controller.snapshot().communityRandomPageIds).toHaveLength(3);
  await expect(controller.randomCommunityPublication(new Date(now))).rejects.toThrow('COMMUNITY_DAILY_LIMIT');
  const nextDay = await controller.randomCommunityPublication(new Date('2026-10-29T12:00:00.000Z'));
  expect(nextDay).toBeTruthy();
});

it('removes a remote publication copy after the author revokes it', async () => {
  const controller = new BookController(await createVault(`community-revocation-${crypto.randomUUID()}`));
  await controller.initialize();
  const now = '2026-10-28T00:00:00.000Z';
  const publication = communityPublicationSchema.parse({
    id: 'publication-revoked',
    shareId: 'share-revoked',
    anonymousId: '旅人-0004',
    title: '已撤回的一页',
    text: '这份公开副本随后会从远端 feed 消失。',
    fiction: false,
    aiLabel: 'AI 辅助脱敏',
    status: 'published',
    moderation: 'approved',
    createdAt: now,
    publishedAt: now,
  });
  let remotePublications: unknown[] = [publication];
  let remoteReports: unknown[] = [
    {
      id: 'report-revoked',
      publicationId: publication.id,
      reporterId: 'local-owner',
      reason: '等待撤回清理',
      createdAt: now,
      status: 'pending',
    },
  ];
  let remoteBlocks: unknown[] = [{ publicationId: publication.id, blockerId: 'local-owner', createdAt: now }];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        publications: remotePublications,
        issues: [],
        reports: remoteReports,
        blocks: remoteBlocks,
      }),
    ),
  );
  await controller.syncCommunity();
  expect(controller.snapshot().communityPublications).toHaveLength(1);
  expect(controller.snapshot().communityReports).toHaveLength(1);
  expect(controller.snapshot().communityBlocks).toHaveLength(1);
  remotePublications = [];
  remoteReports = [];
  remoteBlocks = [];
  await controller.syncCommunity();
  expect(controller.snapshot().communityPublications).toEqual([]);
  expect(controller.snapshot().communityReports).toEqual([]);
  expect(controller.snapshot().communityBlocks).toEqual([]);
});

it('loads and mutates the operator moderation queue with an ephemeral token', async () => {
  const controller = new BookController(await createVault(`community-operator-${crypto.randomUUID()}`));
  await controller.initialize();
  const now = '2026-10-28T00:00:00.000Z';
  const publication = communityPublicationSchema.parse({
    id: 'publication-operator',
    shareId: 'share-operator',
    anonymousId: '旅人-0002',
    title: '待审核的一页',
    text: '运营队列中的安全文字。',
    fiction: false,
    aiLabel: 'AI 辅助脱敏',
    status: 'pending_review',
    moderation: 'pending',
    createdAt: now,
  });
  const report = {
    id: 'report-operator',
    publicationId: publication.id,
    reporterId: 'reader-operator',
    reason: '需要人工复核',
    createdAt: now,
    status: 'pending',
  };
  const requests: { url: string; method: string; token?: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({
        url,
        method: options?.method ?? 'GET',
        token: new Headers(options?.headers).get('X-Community-Admin-Token') ?? undefined,
      });
      if (url.endsWith('/moderation/publications'))
        return Response.json({
          publications: [{ owner: 'owner-operator', publication }],
          reports: [{ owner: 'owner-operator', report }],
        });
      if (url.endsWith('/review'))
        return Response.json({
          ...publication,
          status: 'published',
          moderation: 'approved',
          publishedAt: now,
        });
      return Response.json({ ...publication, status: 'removed', moderation: 'removed', removedAt: now });
    }),
  );
  const queue = await controller.fetchCommunityModeration('operator-secret');
  expect(queue.publications[0]?.owner).toBe('owner-operator');
  expect(queue.reports[0]?.report.id).toBe(report.id);
  await controller.reviewCommunityModeration('operator-secret', publication.id, true);
  await controller.removeCommunityModeration('operator-secret', publication.id, '运营移除');
  expect(requests.every((item) => item.token === 'operator-secret')).toBe(true);
  expect(requests.map((item) => item.method)).toEqual(['GET', 'POST', 'POST']);
});

it('loads and resolves letter reports from the operator queue', async () => {
  const controller = new BookController(await createVault(`letter-moderation-${crypto.randomUUID()}`));
  await controller.initialize();
  const report = {
    id: 'letter-report-sync',
    threadId: 'thread-sync',
    reporterId: 'reader-sync',
    reason: '请复核这段来信。',
    createdAt: '2026-10-28T00:00:00.000Z',
    status: 'pending',
  };
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      requests.push(new URL(url).pathname);
      if (url.endsWith('/moderation/publications'))
        return Response.json({ publications: [], reports: [], letterReports: [{ owner: 'owner', report }] });
      return Response.json({ ...report, status: 'reviewed' });
    }),
  );
  const queue = await controller.fetchCommunityModeration('operator-secret');
  expect(queue.letterReports[0]?.report.id).toBe(report.id);
  const reviewed = await controller.reviewLetterModeration('operator-secret', report.id);
  expect(reviewed.status).toBe('reviewed');
  expect(requests).toEqual([
    '/v1/community/moderation/publications',
    `/v1/community/moderation/letters/${report.id}/review`,
  ]);
});

it('keeps a local author switch when the remote publication service is offline', async () => {
  const controller = new BookController(
    await createVault(`community-letters-offline-${crypto.randomUUID()}`),
  );
  await controller.initialize();
  const now = '2026-10-28T00:00:00.000Z';
  const evidence = evidenceSchema.parse({
    id: 'evidence-local',
    type: 'text',
    text: '本机原始证据',
    occurredOn: '2026-10-28',
    capturedAt: now,
    importedAt: now,
    timezone: 'UTC',
    dateSource: 'device',
    revision: 1,
  });
  const base = capture(emptyLibrary(), evidence, now);
  const page = base.pages[0]!;
  const version = currentVersion(page);
  const share = shareSchema.parse({
    id: 'share-local',
    pageId: page.id,
    sourceVersionId: version.id,
    sourceRevision: page.revision,
    evidenceIds: page.evidenceIds,
    originalTitle: version.title,
    originalText: pageShareText(page),
    sourceHasFiction: false,
    receiveLetters: true,
    level: 2,
    title: '可收信的一页',
    text: '一段已通过隐私检查的分享文字。',
    privateTerms: [],
    revision: 1,
    model: 'test',
    reviewedPrivacy: true,
    createdAt: now,
    check: {
      report: { score: 0, risks: [], hasOtherPeople: false },
      revision: 1,
      model: 'test',
      createdAt: now,
    },
  });
  const publication = communityPublicationSchema.parse({
    id: 'publication-local',
    shareId: share.id,
    pageId: share.pageId,
    anonymousId: '旅人-0003',
    title: share.title,
    text: share.text,
    fiction: false,
    receiveLetters: true,
    aiLabel: 'AI 辅助脱敏',
    status: 'published',
    moderation: 'approved',
    createdAt: now,
    publishedAt: now,
  });
  await controller.update((library) => ({
    ...library,
    ...base,
    shares: [share],
    communityPublications: [publication],
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('offline');
    }),
  );

  await controller.setCommunityPublicationReceiveLetters(publication.id, false);
  expect(controller.snapshot().communityPublications[0]?.receiveLetters).toBe(false);
  await controller.revokeCommunityPublication(publication.id);
  expect(controller.snapshot().communityPublications[0]?.status).toBe('revoked');
});

it('posts a locally prepared publication once connected without duplicating its ID', async () => {
  const controller = new BookController(await createVault(`community-publish-remote-${crypto.randomUUID()}`));
  await controller.initialize();
  const now = '2026-10-28T00:00:00.000Z';
  const evidence = evidenceSchema.parse({
    id: 'evidence-remote',
    type: 'text',
    text: '本机准备发送的证据',
    occurredOn: '2026-10-28',
    capturedAt: now,
    importedAt: now,
    timezone: 'UTC',
    dateSource: 'device',
    revision: 1,
  });
  const base = capture(emptyLibrary(), evidence, now);
  const page = base.pages[0]!;
  const version = currentVersion(page);
  const share = shareSchema.parse({
    id: 'share-remote-local',
    pageId: page.id,
    sourceVersionId: version.id,
    sourceRevision: page.revision,
    evidenceIds: page.evidenceIds,
    originalTitle: version.title,
    originalText: pageShareText(page),
    sourceHasFiction: false,
    receiveLetters: false,
    level: 2,
    title: '连接后寄出的页',
    text: '这段内容已经通过隐私检查。',
    privateTerms: [],
    revision: 1,
    model: 'test',
    reviewedPrivacy: true,
    createdAt: now,
    check: {
      report: { score: 0, risks: [], hasOtherPeople: false },
      revision: 1,
      model: 'test',
      createdAt: now,
    },
  });
  await controller.update((library) => ({ ...library, ...base, shares: [share] }));
  const requests: { path: string; method: string; body?: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      const path = new URL(url).pathname;
      requests.push({
        path,
        method: options?.method ?? 'GET',
        body: typeof options?.body === 'string' ? options.body : undefined,
      });
      if (path === '/v1/community/publications')
        return Response.json(
          {
            id: `publication-${share.id}`,
            shareId: share.id,
            pageId: share.pageId,
            anonymousId: '旅人-0005',
            title: share.title,
            text: share.text,
            fiction: false,
            receiveLetters: false,
            aiLabel: 'AI 辅助脱敏',
            status: 'pending_review',
            moderation: 'pending',
            createdAt: now,
          },
          { status: 201 },
        );
      if (path === '/v1/community')
        return Response.json({ publications: [], issues: [], reports: [], blocks: [] });
      throw new Error(`unexpected ${path}`);
    }),
  );

  const id = await controller.publishCommunityShare(share.id, '旅人-0005');
  expect(id).toBe(`publication-${share.id}`);
  await vi.waitFor(() => expect(requests.map((item) => item.method)).toEqual(['POST', 'GET']));
  const posted = JSON.parse(requests[0]!.body!);
  expect(posted.share.originalText).toBe('');
  expect(posted.share.privateTerms).toEqual([]);
  expect(posted.share.evidenceIds).toEqual(['public-source']);
  expect(posted.share.check.report).toEqual({ score: 0, risks: [], hasOtherPeople: false });
  expect(controller.snapshot().communityPublications).toHaveLength(1);
  expect(controller.snapshot().communityPublications[0]?.id).toBe(id);
});
