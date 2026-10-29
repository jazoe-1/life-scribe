import { z } from 'zod';
import { dateSchema } from './dates';
import { pageSchema, versionSchema, type Library, type Page, type PageVersion } from './index';
import { SOURCE_TRANSFER_PART_SIZE, sourcePeerSchema } from './source-sync';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().min(1).max(100);
const instant = z.iso.datetime({ offset: true });
export const BOOK_MAX_ENCODED_LENGTH = 44739244; // 32 MiB of UTF-8, transferred as checked base64 parts.
export type BookContent = Pick<
  Page,
  'date' | 'evidenceIds' | 'currentVersionId' | 'status' | 'notes' | 'visibility'
> & {
  versions: Omit<PageVersion, 'number'>[];
  intent: 'human' | 'ai' | 'source';
};
export const bookContentSchema: z.ZodType<BookContent> = z
  .lazy(() =>
    pageSchema.omit({ id: true, revision: true, updatedAt: true, versions: true, syncIntent: true }).extend({
      versions: z.array(versionSchema.omit({ number: true })).min(1),
      intent: z.enum(['human', 'ai', 'source']),
    }),
  )
  .superRefine((value, context) => {
    const sources = new Set(value.evidenceIds);
    if (
      !sources.size ||
      sources.size !== value.evidenceIds.length ||
      new Set(value.versions.map((item) => item.id)).size !== value.versions.length ||
      !value.versions.some((item) => item.id === value.currentVersionId) ||
      new Set(value.notes.map((item) => item.id)).size !== value.notes.length ||
      value.versions.some((item) =>
        item.statements.some((statement) => statement.evidenceIds.some((id) => !sources.has(id))),
      )
    )
      context.addIssue({ code: 'custom', message: 'Invalid manuscript references or duplicate identifiers' });
  });
export const bookProofSchema = z.object({ id, fingerprint: digest });
export const bookNodeSchema = z
  .object({
    id: digest,
    date: dateSchema,
    generation: z.number().int().nonnegative(),
    parents: z.array(digest).max(64),
    evidence: z.array(bookProofSchema).min(1),
    content: bookContentSchema,
    createdAt: instant,
  })
  .superRefine((value, context) => {
    const ids = new Set(value.evidence.map((item) => item.id));
    if (
      value.content.date !== value.date ||
      ids.size !== value.evidence.length ||
      ids.size !== value.content.evidenceIds.length ||
      value.content.evidenceIds.some((id) => !ids.has(id)) ||
      new Set(value.parents).size !== value.parents.length ||
      value.parents.includes(value.id)
    )
      context.addIssue({ code: 'custom', message: 'Invalid manuscript source proof or ancestry' });
  });
export type BookNode = z.infer<typeof bookNodeSchema>;
export const bookHeaderSchema = z.object({
  id: digest,
  date: dateSchema,
  generation: z.number().int().nonnegative(),
  parents: z.array(digest).max(64),
  evidence: z.array(bookProofSchema).min(1),
  createdAt: instant,
  checksum: digest,
  encodedLength: z
    .number()
    .int()
    .min(4)
    .max(BOOK_MAX_ENCODED_LENGTH)
    .refine((value) => value % 4 === 0),
});
export type BookHeader = z.infer<typeof bookHeaderSchema>;
export const bookManifestSchema = z.object({
  date: dateSchema,
  generation: z.number().int().nonnegative(),
  version: z.number().int().nonnegative(),
  heads: z.array(bookHeaderSchema).max(64),
  resetSources: z.array(id),
});
export type BookManifest = z.infer<typeof bookManifestSchema>;
export const bookChangesSchema = z.object({
  scopeId: digest,
  version: z.number().int().nonnegative(),
  changes: z.array(bookManifestSchema).max(50),
  nextAfter: z.number().int().nonnegative().optional(),
});
export const bookDateSchema = z.object({
  scopeId: digest,
  version: z.number().int().nonnegative(),
  manifest: bookManifestSchema,
  ancestry: z.array(z.object({ head: digest, known: digest, contains: z.boolean() })).max(4096),
});
export const bookUploadSchema = z.object({
  id: digest,
  completedParts: z.array(z.number().int().nonnegative()),
  complete: z.boolean(),
});
export const bookPartSchema = z.object({
  scopeId: digest,
  version: z.number().int().nonnegative(),
  id: digest,
  index: z.number().int().nonnegative(),
  base64: z.string().min(4).max(SOURCE_TRANSFER_PART_SIZE),
  checksum: digest,
});
export const bookOutboxSchema = z.object({
  header: bookHeaderSchema,
  node: bookNodeSchema.optional(),
  pageHash: digest,
  serviceUrl: z.string().max(2000),
  scopeId: digest,
  grantId: id,
  status: z.enum(['queued', 'uploading', 'uploaded', 'blocked', 'cancelled']),
  progress: z.number().min(0).max(1).default(0),
  errorCode: z.string().max(100).optional(),
  createdAt: instant,
});
export type BookOutbox = z.infer<typeof bookOutboxSchema>;
export const bookLinkSchema = z.object({
  serviceUrl: z.string().max(2000),
  scopeId: digest,
  date: dateSchema,
  generation: z.number().int().nonnegative(),
  bases: z.array(digest).max(64),
  appliedHash: digest.optional(),
});
export type BookLink = z.infer<typeof bookLinkSchema>;
export const bookInboxSchema = z.object({
  id,
  serviceUrl: z.string().max(2000).optional(),
  scopeId: digest.optional(),
  manifest: bookManifestSchema,
  nodes: z.array(bookNodeSchema).default([]),
  archived: z.boolean().default(false),
  reason: z.enum(['downloading', 'sources', 'conflict', 'locked', 'ai', 'ready']).default('downloading'),
  downloads: z
    .array(
      z.object({
        header: bookHeaderSchema,
        chunks: z.array(
          z.object({
            index: z.number().int().nonnegative(),
            assetId: id,
            checksum: digest,
            encodedLength: z.number().int().min(4).max(SOURCE_TRANSFER_PART_SIZE),
          }),
        ),
      }),
    )
    .default([]),
  updatedAt: instant,
});
export type BookInbox = z.infer<typeof bookInboxSchema>;
export const bookPeerSchema = sourcePeerSchema;

export function pageContent(page: Page): BookContent {
  const current = page.versions.find((item) => item.id === page.currentVersionId)!;
  return bookContentSchema.parse({
    date: page.date,
    evidenceIds: [...page.evidenceIds].sort(),
    currentVersionId: page.currentVersionId,
    status: page.status,
    notes: [...page.notes].sort((a, b) => a.id.localeCompare(b.id)),
    versions: page.versions
      .map(({ number: _number, ...version }) => version)
      .sort((a, b) => a.id.localeCompare(b.id)),
    intent:
      page.syncIntent ??
      (current.source === 'user' || ['locked', 'accepted'].includes(page.status) || page.notes.length
        ? 'human'
        : current.source === 'ai'
          ? 'ai'
          : 'source'),
  });
}
export function bookNodeIdentity(node: Omit<BookNode, 'id'> | BookNode): string {
  return JSON.stringify({
    date: node.date,
    generation: node.generation,
    parents: [...node.parents].sort(),
    evidence: [...node.evidence].sort((a, b) => a.id.localeCompare(b.id)),
    content: bookContentSchema.parse(node.content),
    createdAt: node.createdAt,
  });
}
export function bookSourceIds(library: Library, date: string): string[] {
  return [
    ...new Set([
      ...library.pages.filter((item) => item.date === date).flatMap((item) => item.evidenceIds),
      ...library.bookOutbox
        .filter((item) => item.header.date === date)
        .flatMap((item) => item.header.evidence.map((item) => item.id)),
      ...library.bookInbox
        .filter((item) => item.manifest.date === date)
        .flatMap((item) => item.manifest.heads.flatMap((head) => head.evidence.map((item) => item.id))),
    ]),
  ];
}
export function bookMergeReason(
  local: Page | undefined,
  localHash: string | undefined,
  appliedHash: string | undefined,
  incoming: BookNode[],
  descends: boolean,
  pending: boolean,
): 'ready' | 'conflict' | 'locked' | 'ai' {
  if (incoming.length !== 1) return 'conflict';
  if (!local) return 'ready';
  const remote = incoming[0]!.content;
  const current = local.versions.find((item) => item.id === local.currentVersionId)!;
  const next = remote.versions.find((item) => item.id === remote.currentVersionId)!;
  if (
    local.status === 'locked' &&
    (local.currentVersionId !== remote.currentVersionId || remote.status !== 'locked')
  )
    return 'locked';
  if (
    (next.source === 'ai' || remote.intent === 'ai') &&
    (current.source === 'user' || local.syncIntent === 'human') &&
    local.currentVersionId !== remote.currentVersionId
  )
    return 'ai';
  if (
    !pending &&
    ((localHash === appliedHash && descends) ||
      (local.status === 'original' && current.source === 'evidence' && !local.notes.length && !appliedHash))
  )
    return 'ready';
  return 'conflict';
}
// Each branch remains immutable in the inbox. A chosen branch only selects the
// current manuscript; the union of histories and appended notes stays readable.
export function mergeBookContents(
  library: Library,
  date: string,
  nodes: BookNode[],
  chosen: BookContent,
  now: string,
): Library {
  const local = library.pages.find((item) => item.date === date);
  const sources = new Set(library.evidence.filter((item) => item.occurredOn === date).map((item) => item.id));
  const contexts = [...(local ? [pageContent(local)] : []), ...nodes.map((item) => item.content), chosen];
  const evidenceIds = [...new Set(contexts.flatMap((item) => item.evidenceIds))].sort();
  if (evidenceIds.some((id) => !sources.has(id) || library.tombstones.some((item) => item.id === id)))
    throw new Error('BOOK_WAIT_SOURCES');
  const versions: PageVersion[] = [];
  const notes: Page['notes'] = [];
  let currentVersionId = chosen.currentVersionId;
  const signatures = new Map<string, string>();
  for (const [branch, content] of contexts.entries()) {
    for (const version of content.versions) {
      const signature = JSON.stringify(version);
      let key = signatures.get(signature);
      if (!key) {
        key = version.id;
        if (versions.some((item) => item.id === key))
          key = `sync-${nodes[branch - (local ? 1 : 0)]?.id.slice(0, 48) ?? 'local'}-${branch}-${versions.length}`;
        versions.push({ ...version, id: key, number: versions.length + 1 });
        signatures.set(signature, key);
      }
      if (content === chosen && version.id === chosen.currentVersionId) currentVersionId = key;
    }
    for (const note of content.notes) {
      const existing = notes.find((item) => item.id === note.id);
      if (!existing) notes.push(note);
      else if (JSON.stringify(existing) !== JSON.stringify(note))
        notes.push({ ...note, id: `note-${branch}-${notes.length}-${note.id}`.slice(0, 100) });
    }
  }
  versions.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  notes.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const page: Page = {
    id: local?.id ?? `page-${date}-${evidenceIds[0]}`,
    date,
    evidenceIds,
    versions: versions.map((item, index) => ({ ...item, number: index + 1 })),
    currentVersionId,
    status: chosen.status,
    notes,
    revision: (local?.revision ?? 0) + 1,
    updatedAt: now,
    syncIntent: chosen.intent,
    visibility: chosen.visibility,
  };
  return { ...library, pages: [...library.pages.filter((item) => item.date !== date), page] };
}
