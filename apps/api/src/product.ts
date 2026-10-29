import { Hono } from 'hono';
import { z } from 'zod';
import {
  defaultBookStatsPreference,
  defaultConsentRecord,
  defaultNotificationSchedule,
  defaultPackagingProfile,
  defaultPreferenceProfile,
  openingStateSchema,
  compilePrompt,
  memoryItemSchema,
  notificationScheduleSchema,
  packagingKindSchema,
  packagingProfileSchema,
  promptCompileRequestSchema,
  promptRunSchema,
  assistantActionSchema,
  assistantToolResultSchema,
  sealedPageSchema,
  letterThreadSchema,
  letterSchema,
  mailboxEntrySchema,
  letterReportSchema,
  letterBlockSchema,
  canStartLetter,
  canSendLetter,
  deliverLetter,
  markLetterRead,
  sendReminder,
  closeLetterThread,
  setMailboxLocation,
  setLetterExportPermission,
  shouldOfferReminder,
  type LetterThread,
  type Letter,
  type LetterReminder,
  type MailboxEntry,
  shareSchema,
  createPublication,
  reviewPublication,
  setPublicationReceiveLetters,
  revokePublication,
  removePublication,
  addResonance,
  blockPublication,
  createWeeklyIssue,
  publishWeeklyIssue,
  reportPublication,
  type ShareDocument,
  type Evidence,
  type AssistantMessage,
  type AssistantThread,
  type MemoryItem,
  type SealedPage,
} from '@life/core';
import type { DataRevocationReceipt, Repository, Tenant } from './repository';
import type { MediaService } from './media';

function ensureProduct(tenant: Tenant) {
  tenant.product ??= {
    packaging: defaultPackagingProfile(),
    preferences: defaultPreferenceProfile(),
    promptRuns: [],
    memories: [],
    assistantThreads: [],
    sealedPages: [],
    notificationSchedule: defaultNotificationSchedule(),
    bookStats: defaultBookStatsPreference(),
    consents: defaultConsentRecord(),
    opening: openingStateSchema.parse({}),
    letterThreads: [],
    letters: [],
    letterReminders: [],
    mailbox: [],
    letterReports: [],
    letterBlocks: [],
    communityPublications: [],
    communityResonances: [],
    communityReports: [],
    communityBlocks: [],
    weeklyIssues: [],
  };
  tenant.product.promptRuns ??= [];
  tenant.product.letterThreads ??= [];
  tenant.product.letters ??= [];
  tenant.product.letterReminders ??= [];
  tenant.product.mailbox ??= [];
  tenant.product.letterReports ??= [];
  tenant.product.letterBlocks ??= [];
  tenant.product.communityPublications ??= [];
  tenant.product.communityResonances ??= [];
  tenant.product.communityReports ??= [];
  tenant.product.communityBlocks ??= [];
  tenant.product.weeklyIssues ??= [];
  return tenant.product;
}

async function findLetterThread(repository: Repository, id: string) {
  for (const owner of await repository.owners()) {
    const product = ensureProduct(await repository.read(owner));
    const thread = product.letterThreads.find((item) => item.id === id);
    if (thread) return { owner, thread };
  }
  return undefined;
}

async function findLetter(repository: Repository, id: string) {
  for (const owner of await repository.owners()) {
    const product = ensureProduct(await repository.read(owner));
    const letter = product.letters.find((item) => item.id === id);
    if (letter) return { owner, letter };
  }
  return undefined;
}

async function findCommunityPublication(repository: Repository, id: string) {
  for (const owner of await repository.owners()) {
    const product = ensureProduct(await repository.read(owner));
    const publication = product.communityPublications.find((item) => item.id === id);
    if (publication) return { owner, publication };
  }
  return undefined;
}

async function markCommunityReportsReviewed(repository: Repository, publicationId: string) {
  for (const owner of await repository.owners())
    await repository.mutate(owner, (tenant) => {
      const product = ensureProduct(tenant);
      product.communityReports = product.communityReports.map((report) =>
        report.publicationId === publicationId ? { ...report, status: 'reviewed' as const } : report,
      );
    });
}

async function publicCommunityFeed(repository: Repository, reader: string) {
  const own = ensureProduct(await repository.read(reader));
  const blocked = new Set(
    own.communityBlocks.filter((item) => item.blockerId === reader).map((item) => item.publicationId),
  );
  const publications = new Map<string, (typeof own.communityPublications)[number]>();
  const issues = [];
  for (const owner of await repository.owners()) {
    const product = ensureProduct(await repository.read(owner));
    for (const item of product.communityPublications)
      if (item.status === 'published' && !blocked.has(item.id) && !publications.has(item.id))
        publications.set(item.id, item);
    issues.push(...product.weeklyIssues.filter((item) => item.status === 'published'));
  }
  return { own, publications: [...publications.values()], issues };
}

function refreshSealedPage(page: SealedPage, now = new Date().toISOString()): SealedPage {
  if (page.status === 'sealed' && page.openAt <= now) return { ...page, status: 'unlocked' };
  return page;
}

function publicSealedPage(page: SealedPage) {
  const refreshed = refreshSealedPage(page);
  return {
    id: refreshed.id,
    openAt: refreshed.openAt,
    status: refreshed.status,
    createdAt: refreshed.createdAt,
    ...(refreshed.status === 'sealed' ? {} : { text: refreshed.text }),
    ...(refreshed.openedAt ? { openedAt: refreshed.openedAt } : {}),
  };
}

export type ProductAppOptions = {
  communityAdminToken?: string;
  media?: Pick<MediaService, 'readOriginal' | 'readGenerated'>;
};

export function productApp(repository: Repository, options: ProductAppOptions = {}) {
  const app = new Hono<{ Variables: { owner: string } }>();
  const communityAdminToken = options.communityAdminToken?.trim() ?? '';
  const media = options.media;
  type ProductContext = {
    req: { header(name: string): string | undefined };
    json(body: unknown, status?: number): Response;
  };
  const isCommunityAdmin = (c: ProductContext) =>
    Boolean(communityAdminToken) && c.req.header('X-Community-Admin-Token') === communityAdminToken;
  const requireCommunityAdmin = (c: ProductContext): Response | undefined => {
    if (!communityAdminToken) return c.json({ error: 'COMMUNITY_ADMIN_NOT_CONFIGURED' }, 503);
    if (!isCommunityAdmin(c)) return c.json({ error: 'COMMUNITY_ADMIN_REQUIRED' }, 403);
    return undefined;
  };
  app.onError((error, c) => {
    if (error instanceof z.ZodError) return c.json({ error: 'INVALID_REQUEST', issues: error.issues }, 400);
    return c.json({ error: 'PRODUCT_ROUTE_FAILED' }, 500);
  });

  app.get('/opening/random', async (c) => {
    const tenant = await repository.read(c.get('owner'));
    const product = ensureProduct(tenant);
    return c.json({
      pageId: product.opening.pageId,
      quote: product.opening.quote ?? '你以后会回来看这一页。',
      quoteSource: product.opening.quoteSource ?? 'public-domain',
      sample: !product.opening.pageId,
    });
  });
  app.post('/opening/line', async (c) => {
    const body = z
      .object({
        quote: z.string().min(1).max(1000),
        quoteSource: z.enum(['user', 'public-domain', 'licensed', 'ai']),
      })
      .parse(await c.req.json());
    return c.json(
      await repository.mutate(c.get('owner'), (tenant) => {
        const product = ensureProduct(tenant);
        product.opening = { ...product.opening, ...body, refreshedAt: new Date().toISOString() };
        return product.opening;
      }),
    );
  });

  app.get('/packaging', async (c) => c.json(ensureProduct(await repository.read(c.get('owner'))).packaging));
  app.post('/packaging/select', async (c) => {
    const body = z
      .object({
        kind: packagingKindSchema,
        locked: z.boolean().optional(),
        reason: z.string().max(500).optional(),
      })
      .parse(await c.req.json());
    const current = ensureProduct(await repository.read(c.get('owner'))).packaging;
    const target = current.options.find((item) => item.kind === body.kind);
    if (!target) return c.json({ error: 'PACKAGING_NOT_FOUND' }, 404);
    if (current.locked && current.selectedId !== target.id) return c.json({ error: 'PACKAGING_LOCKED' }, 409);
    return c.json(
      await repository.mutate(c.get('owner'), (tenant) => {
        const product = ensureProduct(tenant);
        const option = product.packaging.options.find((item) => item.kind === body.kind);
        if (!option) throw new Error('PACKAGING_NOT_FOUND');
        if (product.packaging.locked && product.packaging.selectedId !== option.id)
          throw new Error('PACKAGING_LOCKED');
        product.packaging = packagingProfileSchema.parse({
          ...product.packaging,
          selectedId: option.id,
          locked: body.locked ?? product.packaging.locked,
          lastReason: body.reason,
          updatedAt: new Date().toISOString(),
        });
        return product.packaging;
      }),
    );
  });

  app.get('/prompt/runs', async (c) => {
    const product = ensureProduct(await repository.read(c.get('owner')));
    return c.json({ runs: product.promptRuns ?? [] });
  });
  app.post('/prompt/compile', async (c) => {
    const body = promptCompileRequestSchema.parse(await c.req.json());
    return c.json(
      await repository.mutate(c.get('owner'), (tenant) => {
        const product = ensureProduct(tenant);
        const packaging = body.packagingId
          ? product.packaging.options.find((item) => item.id === body.packagingId)
          : product.packaging.options.find((item) => item.id === product.packaging.selectedId);
        const result = compilePrompt(
          body,
          packaging,
          body.personalizationEnabled ? product.memories.filter((item) => item.userConfirmed) : [],
        );
        const run = promptRunSchema.parse({
          id: `prompt-${crypto.randomUUID()}`,
          ...body,
          packagingId: packaging?.id,
          ...result,
          compiledPrompt: result.prompt,
          createdAt: new Date().toISOString(),
        });
        product.promptRuns = [...(product.promptRuns ?? []), run].slice(-200);
        return { run, ...result };
      }),
      201,
    );
  });

  app.post('/sealed', async (c) => {
    const body = z
      .object({ text: z.string().min(1).max(20000), openAt: z.iso.datetime({ offset: true }) })
      .parse(await c.req.json());
    return c.json(
      await repository.mutate(c.get('owner'), (tenant) => {
        const product = ensureProduct(tenant);
        const page = sealedPageSchema.parse({
          id: `sealed-${crypto.randomUUID()}`,
          text: body.text,
          openAt: body.openAt,
          createdAt: new Date().toISOString(),
        });
        product.sealedPages.push(page);
        return publicSealedPage(page);
      }),
      201,
    );
  });
  app.get('/sealed', async (c) => {
    return c.json(
      await repository.mutate(c.get('owner'), (tenant) => {
        const product = ensureProduct(tenant);
        product.sealedPages = product.sealedPages.map((page) => refreshSealedPage(page));
        return { pages: product.sealedPages.map(publicSealedPage) };
      }),
    );
  });
  app.get('/sealed/:id', async (c) => {
    const id = c.req.param('id');
    const result = await repository.mutate(c.get('owner'), (tenant) => {
      const product = ensureProduct(tenant);
      const index = product.sealedPages.findIndex((page) => page.id === id);
      if (index < 0) return null;
      product.sealedPages[index] = refreshSealedPage(product.sealedPages[index]!);
      return publicSealedPage(product.sealedPages[index]!);
    });
    return result ? c.json(result) : c.json({ error: 'SEALED_PAGE_NOT_FOUND' }, 404);
  });
  app.post('/sealed/:id/open', async (c) => {
    const id = c.req.param('id');
    const result = await repository.mutate(c.get('owner'), (tenant) => {
      const product = ensureProduct(tenant);
      const index = product.sealedPages.findIndex((page) => page.id === id);
      if (index < 0) return { error: 'SEALED_PAGE_NOT_FOUND' };
      const page = refreshSealedPage(product.sealedPages[index]!);
      if (page.status === 'sealed') return { error: 'SEALED_UNTIL', openAt: page.openAt };
      const opened = sealedPageSchema.parse({
        ...page,
        status: 'opened',
        openedAt: new Date().toISOString(),
      });
      product.sealedPages[index] = opened;
      return publicSealedPage(opened);
    });
    if ('error' in result) return c.json(result, result.error === 'SEALED_UNTIL' ? 409 : 404);
    return c.json(result);
  });

  app.get('/memory', async (c) => {
    const product = ensureProduct(await repository.read(c.get('owner')));
    return c.json({ enabled: product.preferences.enabled, items: product.memories });
  });
  app.delete('/memory', async (c) => {
    const result = await repository.mutate(c.get('owner'), (tenant) => {
      const product = ensureProduct(tenant);
      const removed = product.memories.length;
      product.memories = [];
      product.preferences = { ...product.preferences, signals: [], updatedAt: new Date().toISOString() };
      return { removed };
    });
    return c.json({ ok: true, ...result });
  });
  app.post('/memory', async (c) => {
    const body = z
      .object({
        category: z.enum(['fact', 'preference', 'language', 'relationship', 'event', 'feedback']),
        key: z.string().min(1).max(100),
        value: z.string().min(1).max(2000),
      })
      .parse(await c.req.json());
    return c.json(
      await repository.mutate(c.get('owner'), (tenant) => {
        const product = ensureProduct(tenant);
        const now = new Date().toISOString();
        const delegatedActionsEnabled = product.consents.delegatedDecisions;
        const item = memoryItemSchema.parse({
          ...body,
          id: `memory-${crypto.randomUUID()}`,
          sourceIds: [],
          confidence: 1,
          userConfirmed: true,
          createdAt: now,
          updatedAt: now,
        });
        product.memories.push(item);
        return item;
      }),
      201,
    );
  });
  app.patch('/memory/:id', async (c) => {
    const body = z
      .object({
        key: z.string().min(1).max(100).optional(),
        value: z.string().min(1).max(2000).optional(),
        userConfirmed: z.boolean().optional(),
      })
      .parse(await c.req.json());
    const result = await repository.mutate(c.get('owner'), (tenant) => {
      const product = ensureProduct(tenant);
      const item = product.memories.find((entry) => entry.id === c.req.param('id'));
      if (!item) return null;
      Object.assign(item, body, { updatedAt: new Date().toISOString() });
      return item;
    });
    return result ? c.json(result) : c.json({ error: 'MEMORY_NOT_FOUND' }, 404);
  });
  app.delete('/memory/:id', async (c) => {
    await repository.mutate(c.get('owner'), (tenant) => {
      const product = ensureProduct(tenant);
      product.memories = product.memories.filter((item) => item.id !== c.req.param('id'));
    });
    return c.json({ ok: true });
  });

  app.get('/assistant/messages', async (c) => {
    const product = ensureProduct(await repository.read(c.get('owner')));
    return c.json(
      product.assistantThreads[0] ?? {
        id: 'assistant-default',
        messages: [],
        updatedAt: new Date().toISOString(),
      },
    );
  });
  app.post('/assistant/messages', async (c) => {
    const body = z
      .object({
        threadId: z.string().max(100).optional(),
        text: z.string().min(1).max(12000),
        action: assistantActionSchema.default('chat'),
        packagingId: z.string().max(100).optional(),
        memory: z
          .object({
            category: z.enum(['fact', 'preference', 'language', 'relationship', 'event', 'feedback']),
            key: z.string().min(1).max(100),
            value: z.string().min(1).max(2000),
          })
          .optional(),
        // Mutating actions can be sent as a preview (`confirm: false`) and
        // must be explicitly confirmed by the client before applying.
        confirm: z.boolean().default(true),
      })
      .parse(await c.req.json());
    return c.json(
      await repository.mutate(c.get('owner'), (tenant) => {
        const product = ensureProduct(tenant);
        const now = new Date().toISOString();
        const delegatedActionsEnabled = product.consents.delegatedDecisions;
        let thread = product.assistantThreads.find((item) => item.id === body.threadId);
        if (!thread) {
          thread = { id: `assistant-${crypto.randomUUID()}`, messages: [], updatedAt: now };
          product.assistantThreads.push(thread);
        }
        const user: AssistantMessage = {
          id: `message-${crypto.randomUUID()}`,
          role: 'user',
          text: body.text,
          reversible: false,
          createdAt: now,
        };
        let tool: AssistantMessage | undefined;
        const toolCallId = `tool-${crypto.randomUUID()}`;
        const addTool = (input: {
          tool: string;
          text: string;
          status: 'preview' | 'applied' | 'rejected' | 'failed';
          reversible?: boolean;
          undoToken?: string;
        }) => {
          const result = assistantToolResultSchema.parse({
            toolCallId,
            action: body.action,
            ...input,
            summary: input.text,
          });
          tool = {
            id: toolCallId,
            role: 'tool',
            tool: result.tool,
            text: result.summary,
            reversible: result.reversible,
            toolCallId: result.toolCallId,
            toolStatus: result.status,
            action: result.action,
            createdAt: now,
          };
        };
        if (body.action === 'remember') {
          if (!body.memory) {
            addTool({
              tool: 'memory.save',
              text: 'Need a memory key and value before saving.',
              status: 'rejected',
            });
          } else if (!body.confirm || !delegatedActionsEnabled) {
            addTool({
              tool: 'memory.save',
              text: !delegatedActionsEnabled
                ? 'Delegated assistant actions are disabled. Review and confirm this memory change manually.'
                : `Ready to save memory ${body.memory.key}. Confirm to apply this change.`,
              status: 'preview',
              reversible: true,
            });
          } else {
            const item: MemoryItem = {
              ...body.memory,
              id: `memory-${crypto.randomUUID()}`,
              sourceIds: [],
              confidence: 1,
              userConfirmed: true,
              createdAt: now,
              updatedAt: now,
            };
            product.memories.push(item);
            addTool({
              tool: 'memory.save',
              text: `Saved memory ${item.key}.`,
              status: 'applied',
              reversible: true,
              undoToken: item.id,
            });
          }
        } else if (body.action === 'package') {
          const option = body.packagingId
            ? product.packaging.options.find((item) => item.id === body.packagingId)
            : undefined;
          if (!option) {
            addTool({
              tool: 'packaging.preview',
              text: 'Choose a packagingId to preview a packaging change.',
              status: 'rejected',
            });
          } else if (product.packaging.locked && product.packaging.selectedId !== option.id) {
            addTool({
              tool: 'packaging.select',
              text: 'Packaging is locked; no change was made.',
              status: 'rejected',
            });
          } else if (!body.confirm || !delegatedActionsEnabled) {
            addTool({
              tool: 'packaging.select',
              text: !delegatedActionsEnabled
                ? 'Delegated assistant actions are disabled. Review and confirm this packaging change manually.'
                : `Ready to select ${option.label}. Confirm to apply this change.`,
              status: 'preview',
              reversible: true,
            });
          } else {
            product.packaging = packagingProfileSchema.parse({
              ...product.packaging,
              selectedId: option.id,
              updatedAt: now,
            });
            addTool({
              tool: 'packaging.select',
              text: `Selected ${option.label}.`,
              status: 'applied',
              reversible: true,
              undoToken: option.id,
            });
          }
        } else if (body.action === 'find') {
          const matches = product.memories
            .filter((item) => `${item.key} ${item.value}`.toLowerCase().includes(body.text.toLowerCase()))
            .slice(0, 5);
          addTool({
            tool: 'memory.find',
            text: matches.length
              ? matches.map((item) => `${item.key}=${item.value}`).join('; ')
              : 'No confirmed memories matched.',
            status: 'applied',
          });
        } else if (body.action === 'share') {
          addTool({
            tool: 'share.preview',
            text: 'Prepared a private share preview. Nothing was published.',
            status: 'preview',
            reversible: true,
          });
        } else if (body.action !== 'chat') {
          addTool({
            tool: `assistant.${body.action}`,
            text: `Prepared a ${body.action} action for review.`,
            status: 'preview',
            reversible: true,
          });
        }
        const response = /照旧|老地方/.test(body.text)
          ? `已恢复“${product.packaging.options.find((item) => item.id === product.packaging.selectedId)?.label ?? '电影感'}”讲法。`
          : /太煽|冷一点|短一点/.test(body.text)
            ? '收到。我会把下一版写得更克制，并保留原始依据。'
            : '我会按你的要求处理，并保留原始记录与可撤销的修改。';
        const assistant: AssistantMessage = {
          id: `message-${crypto.randomUUID()}`,
          role: 'assistant',
          text: response,
          reversible: true,
          createdAt: new Date().toISOString(),
        };
        const messages = tool ? [user, tool, assistant] : [user, assistant];
        thread.messages = [...thread.messages, ...messages].slice(-500);
        thread.updatedAt = assistant.createdAt;
        return { threadId: thread.id, messages };
      }),
    );
  });

  app.get('/letters/threads', async (c) => {
    const owner = c.get('owner');
    const threads: LetterThread[] = [];
    const letters: Letter[] = [];
    const reminders: LetterReminder[] = [];
    const mailbox: MailboxEntry[] = [];
    const reports = [];
    const blocks = [];
    for (const tenantOwner of await repository.owners()) {
      const product = ensureProduct(await repository.read(tenantOwner));
      threads.push(
        ...product.letterThreads.filter((thread) => thread.authorId === owner || thread.readerId === owner),
      );
      letters.push(
        ...product.letters.filter((letter) => letter.senderId === owner || letter.recipientId === owner),
      );
      reminders.push(
        ...product.letterReminders.filter((reminder) =>
          product.letterThreads.some(
            (thread) =>
              thread.id === reminder.threadId && (thread.authorId === owner || thread.readerId === owner),
          ),
        ),
      );
      mailbox.push(...product.mailbox.filter((entry) => entry.ownerId === owner));
      reports.push(...product.letterReports.filter((report) => report.reporterId === owner));
      blocks.push(...product.letterBlocks.filter((block) => block.blockerId === owner));
    }
    return c.json({
      threads,
      letters,
      reminders,
      mailbox,
      reports,
      blocks,
    });
  });
  app.post('/letters/threads', async (c) => {
    const owner = c.get('owner');
    const body = z
      .object({
        pageId: z.string().min(1).max(100),
        readerId: z.string().min(1).max(100),
        pageOpen: z.boolean().default(true),
      })
      .parse(await c.req.json());
    const now = new Date().toISOString();
    const result = await repository.mutate(owner, (tenant) => {
      const product = ensureProduct(tenant);
      const publication = product.communityPublications.find((item) => item.pageId === body.pageId);
      if (publication?.status === 'revoked' || publication?.status === 'removed')
        return { error: 'PAGE_NOT_PUBLIC' } as const;
      if (publication?.status === 'published' && !publication.receiveLetters)
        return { error: 'LETTERS_DISABLED' } as const;
      const blockedPair = product.letterBlocks.some((block) => {
        const blockedThread = product.letterThreads.find((thread) => thread.id === block.threadId);
        return Boolean(
          blockedThread &&
            ((blockedThread.authorId === owner && blockedThread.readerId === body.readerId) ||
              (blockedThread.readerId === owner && blockedThread.authorId === body.readerId)),
        );
      });
      const decision = canStartLetter({
        authorHasBook: true,
        pageOpen: body.pageOpen,
        existingThread: product.letterThreads.find(
          (thread) =>
            thread.pageId === body.pageId && thread.readerId === body.readerId && thread.authorId === owner,
        ),
        threads: product.letterThreads,
        ownerId: owner,
        now,
        outgoingLetters: product.letters,
        dayStart: `${now.slice(0, 10)}T00:00:00.000Z`,
        blocked: blockedPair,
      });
      if (!decision.ok) return { error: decision.error };
      const thread = letterThreadSchema.parse({
        id: `thread-${crypto.randomUUID()}`,
        pageId: body.pageId,
        authorId: owner,
        readerId: body.readerId,
        createdAt: now,
        updatedAt: now,
        lastActivityAt: now,
      });
      product.letterThreads.push(thread);
      return thread;
    });
    return 'error' in result ? c.json(result, 409) : c.json(result, 201);
  });
  app.post('/letters/threads/:id/messages', async (c) => {
    const owner = c.get('owner');
    const body = z.object({ text: z.string().min(1).max(800) }).parse(await c.req.json());
    const now = new Date().toISOString();
    const located = await findLetterThread(repository, c.req.param('id'));
    if (!located) return c.json({ error: 'THREAD_NOT_FOUND' }, 404);
    const result = await repository.mutate(located.owner, (tenant) => {
      const product = ensureProduct(tenant);
      const index = product.letterThreads.findIndex((thread) => thread.id === c.req.param('id'));
      if (index < 0) return { error: 'THREAD_NOT_FOUND' } as const;
      const thread = product.letterThreads[index]!;
      if (thread.authorId !== owner && thread.readerId !== owner)
        return { error: 'THREAD_NOT_FOUND' } as const;
      if (product.letterBlocks.some((block) => block.threadId === thread.id))
        return { error: 'BLOCKED' } as const;
      const recipientId = thread.authorId === owner ? thread.readerId : thread.authorId;
      const decision = canSendLetter({
        thread,
        letters: product.letters,
        senderId: owner,
        pageId: thread.pageId,
        recipientId,
        text: body.text,
        now,
        pageInboxTotal: product.letters.filter(
          (letter) => letter.pageId === thread.pageId && letter.recipientId === recipientId,
        ).length,
      });
      if (!decision.ok) return { error: decision.error } as const;
      const delivered = deliverLetter(thread, {
        id: `letter-${crypto.randomUUID()}`,
        threadId: thread.id,
        pageId: thread.pageId,
        senderId: owner,
        recipientId,
        text: body.text,
        createdAt: now,
      });
      product.letterThreads[index] = delivered.thread;
      const letter = setLetterExportPermission(delivered.letter, true, now);
      product.letters.push(letter);
      return { thread: delivered.thread, letter } as const;
    });
    return 'error' in result
      ? c.json(result, result.error === 'THREAD_NOT_FOUND' ? 404 : 409)
      : c.json(result, 201);
  });
  app.post('/letters/threads/:id/report', async (c) => {
    const owner = c.get('owner');
    const body = z.object({ reason: z.string().trim().min(1).max(500) }).parse(await c.req.json());
    const located = await findLetterThread(repository, c.req.param('id'));
    if (!located) return c.json({ error: 'THREAD_NOT_FOUND' }, 404);
    const result = await repository.mutate(located.owner, (tenant) => {
      const product = ensureProduct(tenant);
      const thread = product.letterThreads.find((item) => item.id === c.req.param('id'));
      if (!thread || (thread.authorId !== owner && thread.readerId !== owner))
        return { error: 'THREAD_NOT_FOUND' } as const;
      const existing = product.letterReports.find(
        (report) => report.threadId === thread.id && report.reporterId === owner,
      );
      if (existing) return { error: 'ALREADY_REPORTED' } as const;
      const report = letterReportSchema.parse({
        id: `letter-report-${crypto.randomUUID()}`,
        threadId: thread.id,
        reporterId: owner,
        reason: body.reason,
        createdAt: new Date().toISOString(),
      });
      product.letterReports.push(report);
      return report;
    });
    return 'error' in result
      ? c.json(result, result.error === 'THREAD_NOT_FOUND' ? 404 : 409)
      : c.json(result, 201);
  });
  app.post('/letters/threads/:id/block', async (c) => {
    const owner = c.get('owner');
    const located = await findLetterThread(repository, c.req.param('id'));
    if (!located) return c.json({ error: 'THREAD_NOT_FOUND' }, 404);
    const result = await repository.mutate(located.owner, (tenant) => {
      const product = ensureProduct(tenant);
      const thread = product.letterThreads.find((item) => item.id === c.req.param('id'));
      if (!thread || (thread.authorId !== owner && thread.readerId !== owner))
        return { error: 'THREAD_NOT_FOUND' } as const;
      const existing = product.letterBlocks.find(
        (block) => block.threadId === thread.id && block.blockerId === owner,
      );
      if (existing) return existing;
      const block = letterBlockSchema.parse({
        threadId: thread.id,
        blockerId: owner,
        createdAt: new Date().toISOString(),
      });
      product.letterBlocks.push(block);
      return block;
    });
    return 'error' in result ? c.json(result, 404) : c.json(result, 201);
  });
  app.delete('/letters/threads/:id/block', async (c) => {
    const owner = c.get('owner');
    const located = await findLetterThread(repository, c.req.param('id'));
    if (!located) return c.json({ error: 'THREAD_NOT_FOUND' }, 404);
    const result = await repository.mutate(located.owner, (tenant) => {
      const product = ensureProduct(tenant);
      const thread = product.letterThreads.find((item) => item.id === c.req.param('id'));
      if (!thread || (thread.authorId !== owner && thread.readerId !== owner))
        return { error: 'THREAD_NOT_FOUND' } as const;
      product.letterBlocks = product.letterBlocks.filter(
        (block) => !(block.threadId === thread.id && block.blockerId === owner),
      );
      return { ok: true } as const;
    });
    return 'error' in result ? c.json(result, 404) : c.json(result);
  });
  app.post('/letters/:id/read', async (c) => {
    const owner = c.get('owner');
    const now = new Date().toISOString();
    const located = await findLetter(repository, c.req.param('id'));
    if (!located) return c.json({ error: 'LETTER_NOT_FOUND' }, 404);
    const result = await repository.mutate(located.owner, (tenant) => {
      const product = ensureProduct(tenant);
      const letterIndex = product.letters.findIndex((letter) => letter.id === c.req.param('id'));
      if (letterIndex < 0) return { error: 'LETTER_NOT_FOUND' } as const;
      const letter = product.letters[letterIndex]!;
      const threadIndex = product.letterThreads.findIndex((thread) => thread.id === letter.threadId);
      if (threadIndex < 0 || letter.recipientId !== owner) return { error: 'LETTER_NOT_FOUND' } as const;
      const read = markLetterRead(product.letterThreads[threadIndex]!, letter, owner, now);
      product.letters[letterIndex] = read.letter;
      product.letterThreads[threadIndex] = read.thread;
      return read;
    });
    return 'error' in result ? c.json(result, 404) : c.json(result);
  });
  app.post('/letters/threads/:id/reminder', async (c) => {
    const owner = c.get('owner');
    const now = new Date().toISOString();
    const located = await findLetterThread(repository, c.req.param('id'));
    if (!located) return c.json({ error: 'THREAD_NOT_FOUND' }, 404);
    const result = await repository.mutate(located.owner, (tenant) => {
      const product = ensureProduct(tenant);
      const index = product.letterThreads.findIndex((thread) => thread.id === c.req.param('id'));
      if (index < 0 || product.letterThreads[index]!.authorId !== owner)
        return { error: 'THREAD_NOT_FOUND' } as const;
      const thread = product.letterThreads[index]!;
      if (!shouldOfferReminder(thread, now)) return { error: 'REMINDER_UNAVAILABLE' } as const;
      const sent = sendReminder(thread, now);
      product.letterThreads[index] = sent.thread;
      product.letterReminders.push(sent.reminder);
      return sent;
    });
    return 'error' in result
      ? c.json(result, result.error === 'THREAD_NOT_FOUND' ? 404 : 409)
      : c.json(result);
  });
  app.post('/letters/threads/:id/close', async (c) => {
    const owner = c.get('owner');
    const located = await findLetterThread(repository, c.req.param('id'));
    if (!located) return c.json({ error: 'THREAD_NOT_FOUND' }, 404);
    const result = await repository.mutate(located.owner, (tenant) => {
      const product = ensureProduct(tenant);
      const index = product.letterThreads.findIndex((thread) => thread.id === c.req.param('id'));
      if (
        index < 0 ||
        ![product.letterThreads[index]!.authorId, product.letterThreads[index]!.readerId].includes(owner)
      )
        return { error: 'THREAD_NOT_FOUND' } as const;
      const thread = closeLetterThread(product.letterThreads[index]!, new Date().toISOString());
      product.letterThreads[index] = thread;
      return thread;
    });
    return 'error' in result ? c.json(result, 404) : c.json(result);
  });
  app.patch('/letters/:id/mailbox', async (c) => {
    const owner = c.get('owner');
    const body = z.object({ stored: z.boolean() }).parse(await c.req.json());
    const located = await findLetter(repository, c.req.param('id'));
    if (!located) return c.json({ error: 'LETTER_NOT_FOUND' }, 404);
    const result = await repository.mutate(owner, (tenant) => {
      const product = ensureProduct(tenant);
      const letter =
        located.owner === owner
          ? product.letters.find((item) => item.id === c.req.param('id'))
          : located.letter;
      if (!letter || ![letter.senderId, letter.recipientId].includes(owner))
        return { error: 'LETTER_NOT_FOUND' } as const;
      const location = letter.recipientId === owner ? 'inbox' : 'sent';
      const entry = mailboxEntrySchema.parse({
        letterId: letter.id,
        ownerId: owner,
        location,
        stored: body.stored,
        updatedAt: new Date().toISOString(),
      });
      product.mailbox = [
        ...product.mailbox.filter((item) => !(item.letterId === letter.id && item.ownerId === owner)),
        entry,
      ];
      if (located.owner === owner)
        product.letters = product.letters.map((item) =>
          item.id === letter.id
            ? setMailboxLocation(item, body.stored ? location : 'none', new Date().toISOString())
            : item,
        );
      return entry;
    });
    return 'error' in result ? c.json(result, 404) : c.json(result);
  });
  app.patch('/letters/:id/export', async (c) => {
    const owner = c.get('owner');
    const body = z.object({ approved: z.boolean() }).parse(await c.req.json());
    const located = await findLetter(repository, c.req.param('id'));
    if (!located) return c.json({ error: 'LETTER_NOT_FOUND' }, 404);
    const result = await repository.mutate(located.owner, (tenant) => {
      const product = ensureProduct(tenant);
      const index = product.letters.findIndex((item) => item.id === c.req.param('id'));
      const letter = product.letters[index];
      if (!letter || letter.senderId !== owner) return { error: 'LETTER_EXPORT_AUTH_REQUIRED' } as const;
      const next = setLetterExportPermission(letter, body.approved, new Date().toISOString());
      product.letters[index] = next;
      return next;
    });
    return 'error' in result ? c.json(result, 403) : c.json(result);
  });

  app.get('/community', async (c) => {
    const owner = c.get('owner');
    const feed = await publicCommunityFeed(repository, owner);
    return c.json({
      publications: feed.publications,
      issues: feed.issues,
      reports: feed.own.communityReports.filter((item) => item.reporterId === owner),
      blocks: feed.own.communityBlocks.filter((item) => item.blockerId === owner),
    });
  });
  app.post('/community/publications', async (c) => {
    const body = z
      .object({ share: z.unknown(), anonymousId: z.string().regex(/^旅人-\d{4}$/) })
      .parse(await c.req.json());
    const share = shareSchema.parse(body.share) as ShareDocument;
    const publication = await repository.mutate(c.get('owner'), (tenant) => {
      const product = ensureProduct(tenant);
      const created = createPublication(share, body.anonymousId, new Date().toISOString());
      product.communityPublications = [
        ...product.communityPublications.filter((item) => item.id !== created.id),
        created,
      ];
      return created;
    });
    return c.json(publication, 201);
  });
  app.post('/community/publications/:id/review', async (c) => {
    if (communityAdminToken) {
      const denied = requireCommunityAdmin(c);
      if (denied) return denied;
    }
    const body = z
      .object({ approved: z.boolean(), reason: z.string().max(500).optional() })
      .parse(await c.req.json());
    const located = communityAdminToken
      ? await findCommunityPublication(repository, c.req.param('id'))
      : { owner: c.get('owner') };
    if (!located) return c.json({ error: 'PUBLICATION_NOT_FOUND' }, 404);
    const result = await repository.mutate(located.owner, (tenant) => {
      const product = ensureProduct(tenant);
      const index = product.communityPublications.findIndex((item) => item.id === c.req.param('id'));
      if (index < 0) return null;
      const next = reviewPublication(
        product.communityPublications[index]!,
        body.approved,
        new Date().toISOString(),
        body.reason,
      );
      product.communityPublications[index] = next;
      return next;
    });
    return result ? c.json(result) : c.json({ error: 'PUBLICATION_NOT_FOUND' }, 404);
  });
  app.get('/community/moderation/publications', async (c) => {
    const denied = requireCommunityAdmin(c);
    if (denied) return denied;
    const publications: {
      owner: string;
      publication: ReturnType<typeof ensureProduct>['communityPublications'][number];
    }[] = [];
    const reports: { owner: string; report: ReturnType<typeof ensureProduct>['communityReports'][number] }[] =
      [];
    const letterReports: {
      owner: string;
      report: ReturnType<typeof ensureProduct>['letterReports'][number];
    }[] = [];
    for (const owner of await repository.owners()) {
      const product = ensureProduct(await repository.read(owner));
      for (const publication of product.communityPublications)
        if (publication.status === 'pending_review' || publication.moderation === 'pending')
          publications.push({ owner, publication });
      for (const report of product.communityReports) reports.push({ owner, report });
      for (const report of product.letterReports)
        if (report.status === 'pending') letterReports.push({ owner, report });
    }
    return c.json({ publications, reports, letterReports });
  });
  app.post('/community/moderation/publications/:id/review', async (c) => {
    const denied = requireCommunityAdmin(c);
    if (denied) return denied;
    const body = z
      .object({ approved: z.boolean(), reason: z.string().max(500).optional() })
      .parse(await c.req.json());
    const found = await findCommunityPublication(repository, c.req.param('id'));
    if (!found) return c.json({ error: 'PUBLICATION_NOT_FOUND' }, 404);
    const result = await repository.mutate(found.owner, (tenant) => {
      const product = ensureProduct(tenant);
      const index = product.communityPublications.findIndex((item) => item.id === c.req.param('id'));
      if (index < 0) return null;
      const next = reviewPublication(
        product.communityPublications[index]!,
        body.approved,
        new Date().toISOString(),
        body.reason,
      );
      product.communityPublications[index] = next;
      return next;
    });
    if (result) await markCommunityReportsReviewed(repository, c.req.param('id'));
    return result ? c.json(result) : c.json({ error: 'PUBLICATION_NOT_FOUND' }, 404);
  });
  app.post('/community/moderation/publications/:id/remove', async (c) => {
    const denied = requireCommunityAdmin(c);
    if (denied) return denied;
    const body = z.object({ reason: z.string().trim().min(1).max(500) }).parse(await c.req.json());
    const found = await findCommunityPublication(repository, c.req.param('id'));
    if (!found) return c.json({ error: 'PUBLICATION_NOT_FOUND' }, 404);
    const result = await repository.mutate(found.owner, (tenant) => {
      const product = ensureProduct(tenant);
      const index = product.communityPublications.findIndex((item) => item.id === c.req.param('id'));
      if (index < 0) return null;
      const next = removePublication(
        product.communityPublications[index]!,
        new Date().toISOString(),
        body.reason,
      );
      product.communityPublications[index] = next;
      return next;
    });
    if (result) await markCommunityReportsReviewed(repository, c.req.param('id'));
    return result ? c.json(result) : c.json({ error: 'PUBLICATION_NOT_FOUND' }, 404);
  });
  app.post('/community/moderation/letters/:id/review', async (c) => {
    const denied = requireCommunityAdmin(c);
    if (denied) return denied;
    for (const owner of await repository.owners()) {
      const tenant = await repository.read(owner);
      const product = ensureProduct(tenant);
      if (!product.letterReports.some((report) => report.id === c.req.param('id'))) continue;
      const result = await repository.mutate(owner, (nextTenant) => {
        const nextProduct = ensureProduct(nextTenant);
        const index = nextProduct.letterReports.findIndex((report) => report.id === c.req.param('id'));
        if (index < 0) return null;
        const next = letterReportSchema.parse({ ...nextProduct.letterReports[index]!, status: 'reviewed' });
        nextProduct.letterReports[index] = next;
        return next;
      });
      return result ? c.json(result) : c.json({ error: 'LETTER_REPORT_NOT_FOUND' }, 404);
    }
    return c.json({ error: 'LETTER_REPORT_NOT_FOUND' }, 404);
  });
  app.post('/community/publications/:id/resonance', async (c) => {
    const owner = c.get('owner');
    const found = await findCommunityPublication(repository, c.req.param('id'));
    if (!found) return c.json({ error: 'PUBLICATION_NOT_FOUND' }, 404);
    const result = await repository.mutate(owner, (tenant) => {
      const product = ensureProduct(tenant);
      const added = addResonance(
        found.publication,
        product.communityResonances,
        owner,
        new Date().toISOString(),
      );
      if (!added.decision.ok) return { error: added.decision.error } as const;
      product.communityResonances.push(added.resonance!);
      return added.resonance!;
    });
    return 'error' in result
      ? c.json(result, result.error === 'PUBLICATION_NOT_FOUND' ? 404 : 409)
      : c.json(result, 201);
  });
  app.post('/community/publications/:id/revoke', async (c) => {
    const owner = c.get('owner');
    const result = await repository.mutate(owner, (tenant) => {
      const product = ensureProduct(tenant);
      const index = product.communityPublications.findIndex((item) => item.id === c.req.param('id'));
      if (index < 0) return null;
      const next = revokePublication(product.communityPublications[index]!, new Date().toISOString());
      product.communityPublications[index] = next;
      return next;
    });
    if (result) {
      for (const otherOwner of await repository.owners()) {
        if (otherOwner === owner) continue;
        await repository.mutate(otherOwner, (tenant) => {
          const product = ensureProduct(tenant);
          product.communityPublications = product.communityPublications.filter(
            (item) => item.id !== c.req.param('id'),
          );
          product.communityResonances = product.communityResonances.filter(
            (item) => item.publicationId !== c.req.param('id'),
          );
          product.communityReports = product.communityReports.filter(
            (item) => item.publicationId !== c.req.param('id'),
          );
          product.communityBlocks = product.communityBlocks.filter(
            (item) => item.publicationId !== c.req.param('id'),
          );
          product.weeklyIssues = product.weeklyIssues
            .map((issue) => ({
              ...issue,
              publicationIds: issue.publicationIds.filter((id) => id !== c.req.param('id')),
            }))
            .filter((issue) => issue.publicationIds.length > 0);
        });
      }
    }
    return result ? c.json(result) : c.json({ error: 'PUBLICATION_NOT_FOUND' }, 404);
  });
  app.patch('/community/publications/:id/letters', async (c) => {
    const body = z.object({ receiveLetters: z.boolean() }).parse(await c.req.json());
    const result = await repository.mutate(c.get('owner'), (tenant) => {
      const product = ensureProduct(tenant);
      const index = product.communityPublications.findIndex((item) => item.id === c.req.param('id'));
      if (index < 0) return { error: 'PUBLICATION_NOT_FOUND' } as const;
      try {
        const next = setPublicationReceiveLetters(product.communityPublications[index]!, body.receiveLetters);
        product.communityPublications[index] = next;
        return next;
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'PUBLICATION_UPDATE_FAILED' } as const;
      }
    });
    return 'error' in result
      ? c.json(result, result.error === 'PUBLICATION_NOT_FOUND' ? 404 : 409)
      : c.json(result);
  });
  app.post('/community/publications/:id/report', async (c) => {
    const owner = c.get('owner');
    const body = z.object({ reason: z.string().min(1).max(500) }).parse(await c.req.json());
    const found = await findCommunityPublication(repository, c.req.param('id'));
    if (!found) return c.json({ error: 'PUBLICATION_NOT_FOUND' }, 404);
    const result = await repository.mutate(owner, (tenant) => {
      const product = ensureProduct(tenant);
      try {
        const report = reportPublication(
          found.publication,
          product.communityReports,
          owner,
          body.reason,
          new Date().toISOString(),
        );
        product.communityReports.push(report);
        return report;
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'REPORT_FAILED' } as const;
      }
    });
    return 'error' in result
      ? c.json(result, result.error === 'PUBLICATION_NOT_FOUND' ? 404 : 409)
      : c.json(result, 201);
  });
  app.post('/community/publications/:id/block', async (c) => {
    const owner = c.get('owner');
    const found = await findCommunityPublication(repository, c.req.param('id'));
    if (!found) return c.json({ error: 'PUBLICATION_NOT_FOUND' }, 404);
    const result = await repository.mutate(owner, (tenant) => {
      const product = ensureProduct(tenant);
      const block = blockPublication(
        found.publication,
        product.communityBlocks,
        owner,
        new Date().toISOString(),
      );
      product.communityBlocks = [
        ...product.communityBlocks.filter(
          (item) => !(item.publicationId === block.publicationId && item.blockerId === owner),
        ),
        block,
      ];
      return block;
    });
    return 'error' in result ? c.json(result, 404) : c.json(result, 201);
  });
  app.delete('/community/publications/:id/block', async (c) => {
    const owner = c.get('owner');
    await repository.mutate(owner, (tenant) => {
      const product = ensureProduct(tenant);
      product.communityBlocks = product.communityBlocks.filter(
        (item) => !(item.publicationId === c.req.param('id') && item.blockerId === owner),
      );
    });
    return c.json({ ok: true });
  });
  app.post('/community/issues', async (c) => {
    const body = z
      .object({
        issueDate: z.string(),
        title: z.string().min(1).max(80),
        publicationIds: z.array(z.string()).min(1).max(50),
        publish: z.boolean().default(false),
      })
      .parse(await c.req.json());
    const result = await repository.mutate(c.get('owner'), (tenant) => {
      const product = ensureProduct(tenant);
      const issue = createWeeklyIssue(
        body.issueDate,
        body.publicationIds,
        body.title,
        new Date().toISOString(),
      );
      const next = body.publish ? publishWeeklyIssue(issue, new Date().toISOString()) : issue;
      product.weeklyIssues = [...product.weeklyIssues.filter((item) => item.id !== next.id), next];
      return next;
    });
    return c.json(result, 201);
  });

  app.get('/notifications', async (c) =>
    c.json(ensureProduct(await repository.read(c.get('owner'))).notificationSchedule),
  );
  app.patch('/notifications', async (c) => {
    const body = notificationScheduleSchema.partial().parse(await c.req.json());
    return c.json(
      await repository.mutate(c.get('owner'), (tenant) => {
        const product = ensureProduct(tenant);
        product.notificationSchedule = notificationScheduleSchema.parse({
          ...product.notificationSchedule,
          ...body,
        });
        return product.notificationSchedule;
      }),
    );
  });
  app.get('/book/stats', async (c) => c.json(ensureProduct(await repository.read(c.get('owner'))).bookStats));
  app.patch('/book/stats', async (c) => {
    const body = z.object({ show: z.boolean() }).parse(await c.req.json());
    return c.json(
      await repository.mutate(c.get('owner'), (tenant) => {
        const product = ensureProduct(tenant);
        product.bookStats = body;
        return product.bookStats;
      }),
    );
  });
  app.get('/consents', async (c) => c.json(ensureProduct(await repository.read(c.get('owner'))).consents));
  app.patch('/consents', async (c) => {
    const body = z
      .object({
        localPersonalization: z.boolean().optional(),
        delegatedDecisions: z.boolean().optional(),
        anonymousImprovement: z.boolean().optional(),
        crossDeviceSync: z.boolean().optional(),
      })
      .parse(await c.req.json());
    return c.json(
      await repository.mutate(c.get('owner'), (tenant) => {
        const product = ensureProduct(tenant);
        product.consents = { ...product.consents, ...body, updatedAt: new Date().toISOString() };
        product.preferences.enabled = product.consents.localPersonalization;
        if (!product.consents.localPersonalization)
          product.preferences = {
            ...product.preferences,
            enabled: false,
            signals: [],
            updatedAt: new Date().toISOString(),
          };
        return product.consents;
      }),
    );
  });
  app.post('/data/export', async (c) => {
    const tenant = await repository.read(c.get('owner'));
    const product = ensureProduct(tenant);
    const mediaManifest = {
      originals: Object.values(tenant.uploads ?? {}).map((upload) => ({
        id: upload.id,
        evidenceId: upload.evidenceId,
        mimeType: upload.mimeType,
        encodedLength: upload.encodedLength,
        checksum: upload.checksum,
        durationMs: upload.durationMs,
        complete: upload.complete,
        deleted: Boolean(upload.deleted),
        partsRetained: Boolean(upload.partsRetained),
        downloadPath: `/v1/data/export/original/${encodeURIComponent(upload.id)}`,
      })),
      generatedImages: Object.values(tenant.generatedImages ?? {}).map((image) => ({
        assetId: image.assetId,
        mimeType: image.mimeType,
        checksum: image.checksum,
        width: image.width,
        height: image.height,
        approved: image.approved,
        jobId: image.jobId,
        downloadPath: `/v1/data/export/generated/${encodeURIComponent(image.assetId)}`,
      })),
      note: '该清单描述服务端媒体副本状态；实际字节可通过清单中的授权下载路径或本机备份获取。',
    };
    return c.json({
      format: 'life-scribe-account-v1',
      exportedAt: new Date().toISOString(),
      scope: {
        product: true,
        jobs: true,
        uploads: true,
        generatedImages: true,
        synchronization: true,
      },
      product,
      mediaManifest,
      server: {
        jobs: tenant.jobs,
        uploads: tenant.uploads ?? {},
        generatedImages: tenant.generatedImages ?? {},
        budget: tenant.budget,
        paused: tenant.paused,
        deleted: tenant.deleted,
        cancelledJobs: tenant.cancelledJobs ?? [],
        sourceParents: tenant.sourceParents ?? {},
        sourceSync: tenant.sourceSync,
        bookSync: tenant.bookSync,
      },
      revocationReceipts: tenant.revocationReceipts ?? [],
      redactions: ['installation credentials', 'model API keys', 'server encryption keys'],
    });
  });
  app.get('/data/revocations', async (c) =>
    c.json({ receipts: (await repository.read(c.get('owner'))).revocationReceipts ?? [] }),
  );
  app.get('/data/export/original/:id', async (c) => {
    if (!media) return c.json({ error: 'MEDIA_EXPORT_UNAVAILABLE' }, 503);
    const owner = c.get('owner');
    const id = z.string().min(1).max(100).parse(c.req.param('id'));
    const tenant = await repository.read(owner);
    const upload = tenant.uploads?.[id];
    if (!upload || !upload.complete || upload.deleted)
      return c.json({ error: 'MEDIA_EXPORT_UNAVAILABLE' }, 404);
    try {
      const source = {
        id: upload.evidenceId,
        assetId: upload.id,
        mimeType: upload.mimeType,
      } as Evidence;
      const asset = await media.readOriginal(owner, source, upload.checksum);
      return c.json({ format: 'life-scribe-media-v1', kind: 'original', asset });
    } catch {
      return c.json({ error: 'MEDIA_EXPORT_UNAVAILABLE' }, 404);
    }
  });
  app.get('/data/export/generated/:id', async (c) => {
    if (!media) return c.json({ error: 'MEDIA_EXPORT_UNAVAILABLE' }, 503);
    const owner = c.get('owner');
    const id = z
      .string()
      .regex(/^art-[a-f0-9]{32}$/)
      .parse(c.req.param('id'));
    try {
      const asset = await media.readGenerated(owner, id);
      return c.json({ format: 'life-scribe-media-v1', kind: 'generated-image', asset });
    } catch {
      return c.json({ error: 'MEDIA_EXPORT_UNAVAILABLE' }, 404);
    }
  });
  app.delete('/data', async (c) => {
    const owner = c.get('owner');
    const before = await repository.read(owner);
    const beforeProduct = ensureProduct(before);
    const removedPublicationIds = new Set(beforeProduct.communityPublications.map((item) => item.id));
    const removedThreadIds = new Set(beforeProduct.letterThreads.map((item) => item.id));
    const removedLetterIds = new Set(beforeProduct.letters.map((item) => item.id));
    const result = await repository.mutate(owner, (tenant) => {
      const product = ensureProduct(tenant);
      const deletedAt = new Date().toISOString();
      const counts = {
        jobs: Object.keys(tenant.jobs).length,
        uploads: Object.keys(tenant.uploads ?? {}).length,
        generatedImages: Object.keys(tenant.generatedImages ?? {}).length,
        letters: product.letters.length,
        publications: product.communityPublications.length,
      };
      const externalCopies = {
        modelService: counts.jobs > 0 || counts.uploads > 0 || counts.generatedImages > 0,
        sourceSync: Boolean(tenant.sourceSync),
        bookSync: Boolean(tenant.bookSync),
        community: counts.publications > 0,
        letters: counts.letters > 0,
      };
      product.packaging = defaultPackagingProfile();
      product.preferences = defaultPreferenceProfile();
      product.memories = [];
      product.assistantThreads = [];
      product.promptRuns = [];
      product.sealedPages = [];
      product.letterThreads = [];
      product.letters = [];
      product.letterReminders = [];
      product.mailbox = [];
      product.letterReports = [];
      product.letterBlocks = [];
      product.communityPublications = [];
      product.communityResonances = [];
      product.weeklyIssues = [];
      product.notificationSchedule = defaultNotificationSchedule();
      product.bookStats = defaultBookStatsPreference();
      product.consents = defaultConsentRecord();
      product.opening = openingStateSchema.parse({});
      tenant.jobs = {};
      tenant.uploads = {};
      tenant.generatedImages = {};
      tenant.budget = {};
      tenant.paused = false;
      tenant.cancelledJobs = [];
      tenant.sourceParents = {};
      tenant.sourceSync = undefined;
      tenant.bookSync = undefined;
      tenant.deleted = [...new Set([...tenant.deleted, 'account'])];
      const receipt: DataRevocationReceipt = {
        id: `revocation-${crypto.randomUUID()}`,
        requestedAt: deletedAt,
        deletedAt,
        counts,
        externalCopies,
        notice:
          'The service has removed its retained account records. Copies already delivered to model, storage, community, or letter recipients require provider-side revocation or confirmation.',
      };
      tenant.revocationReceipts = [...(tenant.revocationReceipts ?? []), receipt].slice(-20);
      return { counts, deletedAt, remoteRevocationRequired: true, revocation: receipt };
    });
    for (const otherOwner of await repository.owners()) {
      if (otherOwner === owner) continue;
      await repository.mutate(otherOwner, (tenant) => {
        const product = ensureProduct(tenant);
        product.communityPublications = product.communityPublications.filter(
          (item) => !removedPublicationIds.has(item.id),
        );
        product.communityResonances = product.communityResonances.filter(
          (item) => !removedPublicationIds.has(item.publicationId),
        );
        product.communityReports = product.communityReports.filter(
          (item) => !removedPublicationIds.has(item.publicationId),
        );
        product.communityBlocks = product.communityBlocks.filter(
          (item) => !removedPublicationIds.has(item.publicationId),
        );
        product.weeklyIssues = product.weeklyIssues
          .map((issue) => ({
            ...issue,
            publicationIds: issue.publicationIds.filter((id) => !removedPublicationIds.has(id)),
          }))
          .filter((issue) => issue.publicationIds.length > 0);
        product.letterThreads = product.letterThreads.filter((item) => !removedThreadIds.has(item.id));
        product.letters = product.letters.filter((item) => !removedLetterIds.has(item.id));
        product.letterReminders = product.letterReminders.filter(
          (item) => !removedThreadIds.has(item.threadId),
        );
        product.mailbox = product.mailbox.filter((item) => !removedLetterIds.has(item.letterId));
        product.letterReports = product.letterReports.filter((item) => !removedThreadIds.has(item.threadId));
        product.letterBlocks = product.letterBlocks.filter((item) => !removedThreadIds.has(item.threadId));
      });
    }
    return c.json({ ok: true, ...result });
  });
  return app;
}
