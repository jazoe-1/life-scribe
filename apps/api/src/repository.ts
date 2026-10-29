import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type { CallUsage, TaskResult, Task, UploadSpec, SyncedSource } from '@life/ai';
import {
  defaultBookStatsPreference,
  defaultConsentRecord,
  defaultNotificationSchedule,
  defaultPackagingProfile,
  defaultPreferenceProfile,
  openingStateSchema,
  type AssistantThread,
  type BookStatsPreference,
  type ConsentRecord,
  type MemoryItem,
  type NotificationSchedule,
  type OpeningState,
  type PackagingProfile,
  type PromptRun,
  type PreferenceProfile,
  type SealedPage,
  type LetterThread,
  type Letter,
  type LetterReminder,
  type MailboxEntry,
  type LetterReport,
  type LetterBlock,
  type CommunityPublication,
  type CommunityResonance,
  type CommunityReport,
  type CommunityBlock,
  type WeeklyIssue,
} from '@life/core';
import type { Enrichment, GeneratedImage, ModelDisclosure } from '@life/core';
import type { z } from 'zod';
import type { feeReviewSchema, feeResolutionSchema } from '@life/core';
import type { StoredIdentity } from './identity';
import type { BookSyncState } from './book-state';
import { applyMigrations } from './migrations';

export type StoredUpload = UploadSpec & {
  parts: Record<string, string>;
  complete: boolean;
  createdAt: string;
  durationMs?: number;
  deleted?: boolean;
  partsRetained?: boolean;
};
export type DataRevocationReceipt = {
  id: string;
  requestedAt: string;
  deletedAt: string;
  counts: {
    jobs: number;
    uploads: number;
    generatedImages: number;
    letters: number;
    publications: number;
  };
  externalCopies: {
    modelService: boolean;
    sourceSync: boolean;
    bookSync: boolean;
    community: boolean;
    letters: boolean;
  };
  notice: string;
};

export type StoredJob = {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  task?: Task;
  result?: TaskResult;
  evidenceIds: string[];
  inputHash: string;
  estimatedMicros: number;
  month: string;
  createdAt: string;
  startedAt?: string;
  errorCode?: string;
  reservationHeld: boolean;
  callInFlight?: string;
  calls?: CallUsage[];
  partialEnrichments?: Enrichment[];
  phase?: 'enriching' | 'drafting' | 'checking';
  progressAt?: string;
  accountedMicros?: number;
  heldMicros?: number;
  kind?: Task['kind'];
  batch?: {
    planId: string;
    index: number;
    total: number;
  };
  imageWeek?: string;
  disclosure?: ModelDisclosure;
  billingRevision?: number;
  costUncertain?: boolean;
  observedCostMicros?: number;
  feeReviews?: z.infer<typeof feeReviewSchema>[];
  feeResolutions?: z.infer<typeof feeResolutionSchema>[];
  lateUsageAfterResolution?: boolean;
  executionId?: string;
  executionEndedAt?: string;
};
export type Tenant = {
  revocationReceipts?: DataRevocationReceipt[];
  product?: {
    packaging: PackagingProfile;
    preferences: PreferenceProfile;
    memories: MemoryItem[];
    assistantThreads: AssistantThread[];
    promptRuns: PromptRun[];
    sealedPages: SealedPage[];
    notificationSchedule: NotificationSchedule;
    bookStats: BookStatsPreference;
    consents: ConsentRecord;
    opening: OpeningState;
    letterThreads: LetterThread[];
    letters: Letter[];
    letterReminders: LetterReminder[];
    mailbox: MailboxEntry[];
    letterReports: LetterReport[];
    letterBlocks: LetterBlock[];
    communityPublications: CommunityPublication[];
    communityResonances: CommunityResonance[];
    communityReports: CommunityReport[];
    communityBlocks: CommunityBlock[];
    weeklyIssues: WeeklyIssue[];
  };
  bookSync?: BookSyncState;
  identity?: StoredIdentity;
  jobs: Record<string, StoredJob>;
  deleted: string[];
  budget: Record<string, { reserved: number; spent: number }>;
  paused: boolean;
  uploads?: Record<string, StoredUpload>;
  sourceParents?: Record<string, string>;
  sourceSync?: {
    version: number;
    entries: Record<string, SyncedSource>;
    deleted: Record<string, { version: number; deletedAt?: string }>;
  };
  cancelledJobs?: string[];
  generatedImages?: Record<
    string,
    GeneratedImage & { jobId: string; evidenceIds: string[]; approved: boolean }
  >;
};
export function emptyTenant(): Tenant {
  return {
    revocationReceipts: [],
    jobs: {},
    deleted: [],
    budget: {},
    paused: false,
    product: {
      packaging: defaultPackagingProfile(),
      preferences: defaultPreferenceProfile(),
      memories: [],
      assistantThreads: [],
      promptRuns: [],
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
    },
  };
}
export interface Repository {
  mutate<T>(owner: string, action: (tenant: Tenant) => T | Promise<T>): Promise<T>;
  read(owner: string): Promise<Tenant>;
  owners(): Promise<string[]>;
  close(): Promise<void>;
}

export class DataCipher {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error('SERVER_DATA_KEY_MUST_BE_32_BYTES');
  }
  encrypt(data: unknown, owner: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(owner));
    const bytes = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    return JSON.stringify({
      iv: iv.toString('base64'),
      data: bytes.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
    });
  }
  decrypt<T = Tenant>(raw: string, owner: string): T {
    const payload = JSON.parse(raw) as { iv: string; tag: string; data: string };
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(payload.iv, 'base64'));
    decipher.setAAD(Buffer.from(owner));
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    return JSON.parse(
      Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]).toString(
        'utf8',
      ),
    ) as T;
  }
}

export class MemoryRepository implements Repository {
  private rows = new Map<string, Tenant>();
  private pending = new Map<string, Promise<unknown>>();
  async mutate<T>(owner: string, action: (tenant: Tenant) => T | Promise<T>): Promise<T> {
    const operation = (this.pending.get(owner) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const tenant = structuredClone(this.rows.get(owner) ?? emptyTenant());
        const result = await action(tenant);
        this.rows.set(owner, tenant);
        return result;
      });
    this.pending.set(owner, operation);
    return operation;
  }
  async read(owner: string): Promise<Tenant> {
    await this.pending.get(owner)?.catch(() => {});
    return structuredClone(this.rows.get(owner) ?? emptyTenant());
  }
  async owners(): Promise<string[]> {
    return [...this.rows.keys()];
  }
  async close(): Promise<void> {}
}

export class FileRepository implements Repository {
  private pending = new Map<string, Promise<unknown>>();
  constructor(
    private readonly directory: string,
    private readonly cipher: DataCipher,
  ) {}
  private file(owner: string) {
    if (!/^[a-f0-9]{64}$/.test(owner)) throw new Error('INVALID_OWNER');
    return path.join(this.directory, `${owner}.json`);
  }
  private async load(owner: string): Promise<Tenant> {
    try {
      return this.cipher.decrypt(await readFile(this.file(owner), 'utf8'), owner);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyTenant();
      throw error;
    }
  }
  async mutate<T>(owner: string, action: (tenant: Tenant) => T | Promise<T>): Promise<T> {
    const operation = (this.pending.get(owner) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const tenant = await this.load(owner);
        const result = await action(tenant);
        await mkdir(this.directory, { recursive: true });
        const temporary = `${this.file(owner)}.${randomBytes(6).toString('hex')}.tmp`;
        await writeFile(temporary, this.cipher.encrypt(tenant, owner), { mode: 0o600 });
        await rename(temporary, this.file(owner));
        return result;
      });
    this.pending.set(owner, operation);
    return operation;
  }
  async read(owner: string): Promise<Tenant> {
    await this.pending.get(owner)?.catch(() => {});
    return this.load(owner);
  }
  async owners(): Promise<string[]> {
    await mkdir(this.directory, { recursive: true });
    return (await readdir(this.directory))
      .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
      .map((name) => name.slice(0, -5));
  }
  async close(): Promise<void> {
    await Promise.allSettled(this.pending.values());
  }
}

export const vaults = pgTable('tenant_vaults', {
  owner: text('owner').primaryKey(),
  ciphertext: text('ciphertext').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export class PostgresRepository implements Repository {
  private readonly pool: Pool;
  private readonly db;
  constructor(
    url: string,
    private readonly cipher: DataCipher,
  ) {
    this.pool = new Pool({ connectionString: url, max: 10 });
    this.db = drizzle(this.pool);
  }
  async initialize(): Promise<void> {
    await applyMigrations(this.pool);
  }
  async mutate<T>(owner: string, action: (tenant: Tenant) => T | Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx
        .insert(vaults)
        .values({ owner, ciphertext: this.cipher.encrypt(emptyTenant(), owner) })
        .onConflictDoNothing();
      const rows = await tx.select().from(vaults).where(eq(vaults.owner, owner)).for('update');
      const tenant = this.cipher.decrypt(rows[0]!.ciphertext, owner);
      const result = await action(tenant);
      await tx
        .update(vaults)
        .set({ ciphertext: this.cipher.encrypt(tenant, owner), updatedAt: new Date() })
        .where(eq(vaults.owner, owner));
      return result;
    });
  }
  async read(owner: string): Promise<Tenant> {
    const rows = await this.db.select().from(vaults).where(eq(vaults.owner, owner));
    return rows[0] ? this.cipher.decrypt(rows[0].ciphertext, owner) : emptyTenant();
  }
  async owners(): Promise<string[]> {
    return (await this.db.select({ owner: vaults.owner }).from(vaults)).map((row) => row.owner);
  }
  async close(): Promise<void> {
    await this.pool.end();
  }
}
