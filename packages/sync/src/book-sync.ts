import { base64 } from '@scure/base';
import { strToU8, strFromU8 } from 'fflate';
import {
  automationConditions,
  automationWindow,
  bookChangesSchema,
  bookDateSchema,
  bookHeaderSchema,
  bookNodeSchema,
  bookNodeIdentity,
  bookPartSchema,
  bookUploadSchema,
  pageContent,
  bookMergeReason,
  mergeBookContents,
  deleteEvidence,
  evidenceDeletionAssets,
  evidenceSchema,
  SOURCE_TRANSFER_PART_SIZE,
  BOOK_MAX_ENCODED_LENGTH,
  type BookNode,
  type BookHeader,
  type BookInbox,
  type BookOutbox,
  type BookLink,
  type BookManifest,
  type Library,
  type Page,
  type SourcePeer,
} from '@life/core';
import { checksumText, newId } from '@life/platform';
import { SourceTransferError as ErrorCode, sourceErrorCode, type SourceHost } from './source-host';
import type { AutomationExecution } from './index';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const headIds = (manifest: BookManifest) => manifest.heads.map((item) => item.id).sort();
const inboxAssets = (inbox: BookInbox) =>
  inbox.downloads.flatMap((item) => item.chunks.map((chunk) => chunk.assetId));
export const encodeBookNode = (node: BookNode) =>
  base64.encode(strToU8(JSON.stringify(bookNodeSchema.parse(node))));
export async function createBookNode(
  page: Page,
  generation: number,
  parents: string[],
  evidence: BookNode['evidence'],
): Promise<{ node: BookNode; header: BookHeader; pageHash: string }> {
  const content = pageContent(page);
  const value = {
    date: page.date,
    generation,
    parents: [...new Set(parents)].sort(),
    evidence: [...evidence].sort((a, b) => a.id.localeCompare(b.id)),
    content,
    createdAt: page.updatedAt,
  };
  const node = bookNodeSchema.parse({ ...value, id: await checksumText(bookNodeIdentity(value)) });
  const encoded = encodeBookNode(node);
  if (encoded.length > BOOK_MAX_ENCODED_LENGTH) throw new ErrorCode('BOOK_TOO_LARGE');
  const header = bookHeaderSchema.parse({
    ...node,
    checksum: await checksumText(encoded),
    encodedLength: encoded.length,
  });
  return { node, header, pageHash: await checksumText(JSON.stringify(content)) };
}
export class BookTransfers {
  private active?: Promise<void>;
  constructor(private readonly host: SourceHost) {}
  private grant(library: Library, grantId?: string, ignorePause = false) {
    const settings = library.settings;
    const grant = settings.sourceSyncGrant;
    if (
      !grant ||
      (grantId && grant.id !== grantId) ||
      !grant.policy.book ||
      settings.mode !== 'platform' ||
      grant.serviceUrl !== settings.apiUrl ||
      !same(grant.policy, settings.sourceSyncPolicy)
    )
      throw new ErrorCode('SYNC_WAIT_AUTHORIZATION');
    if (!ignorePause && settings.sourceSyncPaused) throw new ErrorCode('SYNC_WAIT_PAUSED');
    if (!grant.disclosure?.scopeId || grant.disclosure.bookProtocol !== 1)
      throw new ErrorCode('BOOK_UNSUPPORTED');
    return grant;
  }
  private async checkpoint(grantId: string, execution: AutomationExecution) {
    if (execution.stopped || Date.now() >= execution.deadline) throw new ErrorCode('SYNC_DEFERRED');
    await this.host.refreshFromVault();
    const grant = this.grant(this.host.snapshot(), grantId);
    const wait = automationConditions(grant.policy, await execution.environment());
    if (wait) throw new ErrorCode(`SYNC_WAIT_${wait.toUpperCase()}`);
    return grant;
  }
  private link(library: Library, serviceUrl: string, scopeId: string, date: string) {
    return library.bookLinks.find(
      (item) => item.serviceUrl === serviceUrl && item.scopeId === scopeId && item.date === date,
    );
  }
  private setLink(library: Library, link: BookLink): Library {
    return {
      ...library,
      bookLinks: [
        ...library.bookLinks.filter(
          (item) =>
            item.serviceUrl !== link.serviceUrl || item.scopeId !== link.scopeId || item.date !== link.date,
        ),
        link,
      ],
    };
  }
  private peer(library: Library, serviceUrl: string, scopeId: string) {
    return library.bookPeers.find((item) => item.serviceUrl === serviceUrl && item.scopeId === scopeId);
  }
  private setPeer(library: Library, peer: SourcePeer): Library {
    return {
      ...library,
      bookPeers: [
        ...library.bookPeers.filter(
          (item) => item.serviceUrl !== peer.serviceUrl || item.scopeId !== peer.scopeId,
        ),
        peer,
      ],
    };
  }
  private async proofs(library: Library, page: Page): Promise<BookNode['evidence']> {
    const result: BookNode['evidence'] = [];
    for (const id of page.evidenceIds) {
      const source = library.evidence.find((item) => item.id === id);
      if (!source || library.tombstones.some((item) => item.id === id))
        throw new ErrorCode('DELETED_EVIDENCE');
      const asset =
        source.type !== 'text' && source.assetId
          ? await this.host.vault.readAsset(source.assetId)
          : undefined;
      if (source.type !== 'text' && !asset) throw new ErrorCode('BOOK_WAIT_SOURCES');
      result.push({
        id,
        fingerprint: await checksumText(
          JSON.stringify({
            source: evidenceSchema.parse(source),
            assetChecksum: asset ? await checksumText(asset) : null,
          }),
        ),
      });
    }
    return result.sort((a, b) => a.id.localeCompare(b.id));
  }
  async queue(execution: AutomationExecution): Promise<void> {
    const library = this.host.snapshot();
    if (!library.settings.sourceSyncGrant?.policy.book) return;
    const grant = this.grant(library, undefined, true);
    const scopeId = grant.disclosure!.scopeId!;
    for (const page of library.pages) {
      if (execution.stopped || Date.now() >= execution.deadline) return;
      const content = pageContent(page);
      const pageHash = await checksumText(JSON.stringify(content));
      const link = this.link(library, grant.serviceUrl, scopeId, page.date);
      const latest = this.host
        .snapshot()
        .bookOutbox.filter(
          (item) =>
            item.serviceUrl === grant.serviceUrl &&
            item.scopeId === scopeId &&
            item.header.date === page.date &&
            item.header.generation === (link?.generation ?? 0) &&
            item.status !== 'cancelled' &&
            item.status !== 'blocked',
        )
        .at(-1);
      if (
        latest?.pageHash === pageHash ||
        (link?.appliedHash === pageHash && !latest) ||
        (!link &&
          content.intent === 'source' &&
          content.versions.every((item) => item.source === 'evidence') &&
          !content.notes.length &&
          content.status === 'original')
      )
        continue;
      const evidence = await this.proofs(library, page);
      const value = await createBookNode(
        page,
        link?.generation ?? 0,
        latest ? [latest.header.id] : (link?.bases ?? []),
        evidence,
      );
      await this.host.update((current) => {
        this.grant(current, grant.id, true);
        const live = current.pages.find((item) => item.id === page.id);
        if (!live || !same(pageContent(live), content)) throw new ErrorCode('SYNC_LOCAL_CHANGED');
        const blocked = current.bookOutbox.find(
          (item) =>
            item.header.date === value.header.date &&
            item.grantId === grant.id &&
            item.status === 'blocked' &&
            item.pageHash === value.pageHash,
        );
        if (blocked)
          return {
            ...current,
            bookOutbox: current.bookOutbox.map((item) =>
              item === blocked
                ? {
                    ...item,
                    ...value,
                    serviceUrl: grant.serviceUrl,
                    scopeId,
                    grantId: grant.id,
                    status: 'queued' as const,
                    progress: 0,
                    errorCode: undefined,
                  }
                : item,
            ),
          };
        if (
          current.bookOutbox.some(
            (item) =>
              item.header.id === value.header.id && item.grantId === grant.id && item.status !== 'cancelled',
          )
        )
          return current;
        return {
          ...current,
          bookOutbox: [
            ...current.bookOutbox,
            {
              ...value,
              serviceUrl: grant.serviceUrl,
              scopeId,
              grantId: grant.id,
              status: 'queued',
              progress: 0,
              createdAt: new Date().toISOString(),
            },
          ],
        };
      });
    }
  }
  private async upload(entry: BookOutbox, execution: AutomationExecution): Promise<void> {
    try {
      const grant = await this.checkpoint(entry.grantId, execution);
      const live = this.host
        .snapshot()
        .bookOutbox.find(
          (item) =>
            item.header.id === entry.header.id &&
            item.grantId === entry.grantId &&
            item.status !== 'cancelled',
        );
      if (!live?.node) return;
      const encoded = encodeBookNode(live.node);
      if (
        (await checksumText(encoded)) !== entry.header.checksum ||
        encoded.length !== entry.header.encodedLength
      )
        throw new ErrorCode('BOOK_CHECKSUM_MISMATCH');
      const authorize = { authorizedStorage: grant.storageRevision, scopeId: entry.scopeId };
      const count = Math.ceil(encoded.length / SOURCE_TRANSFER_PART_SIZE);
      let status = bookUploadSchema.parse(
        await this.host.request(
          '/v1/book/uploads',
          { method: 'POST', body: JSON.stringify({ ...authorize, header: entry.header }) },
          entry.serviceUrl,
        ),
      );
      const valid = () => {
        if (
          status.id !== entry.header.id ||
          new Set(status.completedParts).size !== status.completedParts.length ||
          status.completedParts.some((item) => item >= count)
        )
          throw new ErrorCode('BOOK_CHECKSUM_MISMATCH');
      };
      valid();
      for (let index = 0; index < count && !status.complete; index++) {
        await this.checkpoint(entry.grantId, execution);
        if (
          !this.host
            .snapshot()
            .bookOutbox.some(
              (item) =>
                item.header.id === entry.header.id &&
                item.grantId === entry.grantId &&
                item.status !== 'cancelled',
            )
        )
          throw new ErrorCode('DELETED_EVIDENCE');
        if (!status.completedParts.includes(index))
          status = bookUploadSchema.parse(
            await this.host.request(
              `/v1/book/uploads/${entry.header.id}/parts/${index}`,
              {
                method: 'PUT',
                body: JSON.stringify({
                  ...authorize,
                  base64: encoded.slice(
                    index * SOURCE_TRANSFER_PART_SIZE,
                    (index + 1) * SOURCE_TRANSFER_PART_SIZE,
                  ),
                }),
              },
              entry.serviceUrl,
            ),
          );
        valid();
        await this.host.update((library) => ({
          ...library,
          bookOutbox: library.bookOutbox.map((item) =>
            item.header.id === entry.header.id &&
            item.grantId === entry.grantId &&
            item.status !== 'cancelled'
              ? { ...item, status: 'uploading', progress: status.completedParts.length / count }
              : item,
          ),
        }));
      }
      await this.checkpoint(entry.grantId, execution);
      if (!status.complete) {
        status = bookUploadSchema.parse(
          await this.host.request(
            `/v1/book/uploads/${entry.header.id}/complete`,
            { method: 'POST', body: JSON.stringify(authorize) },
            entry.serviceUrl,
          ),
        );
        valid();
        if (!status.complete) throw new ErrorCode('BOOK_PART_MISSING');
      }
      const currentPage = this.host.snapshot().pages.find((item) => item.date === entry.header.date);
      const currentHash = currentPage
        ? await checksumText(JSON.stringify(pageContent(currentPage)))
        : undefined;
      await this.host.update((library) => {
        const row = library.bookOutbox.find(
          (item) =>
            item.header.id === entry.header.id &&
            item.grantId === entry.grantId &&
            item.status !== 'cancelled',
        );
        if (!row) return library;
        let next = {
          ...library,
          bookOutbox: library.bookOutbox.map((item) =>
            item === row
              ? { ...item, status: 'uploaded' as const, progress: 1, node: undefined, errorCode: undefined }
              : item,
          ),
          bookPeers: library.bookPeers.map((item) =>
            item.serviceUrl === entry.serviceUrl && item.scopeId === entry.scopeId
              ? { ...item, completedAt: undefined }
              : item,
          ),
        };
        const link = this.link(library, entry.serviceUrl, entry.scopeId, entry.header.date);
        if (
          (!link || link.bases.every((id) => id === entry.header.id || entry.header.parents.includes(id))) &&
          currentHash === entry.pageHash &&
          library.pages.find((item) => item.date === entry.header.date) === currentPage
        )
          next = this.setLink(next, {
            serviceUrl: entry.serviceUrl,
            scopeId: entry.scopeId,
            date: entry.header.date,
            generation: entry.header.generation,
            bases: [entry.header.id],
            appliedHash: entry.pageHash,
          });
        return next;
      });
    } catch (error) {
      const code = sourceErrorCode(error);
      if (code === 'VAULT_WRITE_CONFLICT') return;
      await this.host
        .update((library) => ({
          ...library,
          bookOutbox: library.bookOutbox.map((item) =>
            item.header.id === entry.header.id &&
            item.grantId === entry.grantId &&
            item.status !== 'cancelled'
              ? {
                  ...item,
                  status:
                    ['OFFLINE', 'SYNC_DEFERRED', 'BOOK_PART_MISSING'].includes(code) ||
                    code.startsWith('SYNC_WAIT_')
                      ? 'queued'
                      : 'blocked',
                  errorCode: code,
                }
              : item,
          ),
        }))
        .catch(() => {});
    }
  }
  private async download(
    inboxId: string,
    header: BookHeader,
    snapshot: number,
    grantId: string,
    execution: AutomationExecution,
  ): Promise<BookNode> {
    const initial = this.host.snapshot().bookInbox.find((item) => item.id === inboxId)!;
    const stored = initial.nodes.find((item) => item.id === header.id);
    if (stored) return stored;
    const count = Math.ceil(header.encodedLength / SOURCE_TRANSFER_PART_SIZE);
    const pieces: string[] = [];
    for (let index = 0; index < count; index++) {
      await this.checkpoint(grantId, execution);
      const live = this.host.snapshot().bookInbox.find((item) => item.id === inboxId);
      if (!live || !live.manifest.heads.some((item) => item.id === header.id))
        throw new ErrorCode('SYNC_LOCAL_CHANGED');
      const chunk = live.downloads
        .find((item) => item.header.id === header.id)
        ?.chunks.find((item) => item.index === index);
      const cached = chunk ? await this.host.vault.readAsset(chunk.assetId) : null;
      const expected = Math.min(
        SOURCE_TRANSFER_PART_SIZE,
        header.encodedLength - index * SOURCE_TRANSFER_PART_SIZE,
      );
      if (
        cached &&
        cached.length === expected &&
        chunk!.encodedLength === expected &&
        (await checksumText(cached)) === chunk!.checksum
      ) {
        pieces.push(cached);
        continue;
      }
      const part = bookPartSchema.parse(
        await this.host.request(
          `/v1/book/nodes/${header.id}/parts/${index}?version=${snapshot}`,
          {},
          initial.serviceUrl,
        ),
      );
      if (
        part.scopeId !== initial.scopeId ||
        part.version !== snapshot ||
        part.id !== header.id ||
        part.index !== index ||
        part.base64.length !== expected ||
        (await checksumText(part.base64)) !== part.checksum
      )
        throw new ErrorCode('BOOK_CHECKSUM_MISMATCH');
      const assetId = newId();
      await this.host.update(
        (library) => {
          this.grant(library, grantId);
          const live = library.bookInbox.find((item) => item.id === inboxId);
          if (
            !live ||
            !live.manifest.heads.some((item) => item.id === header.id) ||
            header.evidence.some((item) => library.tombstones.some((deleted) => deleted.id === item.id))
          )
            throw new ErrorCode('SYNC_LOCAL_CHANGED');
          const download = live.downloads.find((item) => item.header.id === header.id);
          if (download?.chunks.find((item) => item.index === index)?.assetId !== chunk?.assetId)
            throw new ErrorCode('SYNC_LOCAL_CHANGED');
          return {
            ...library,
            bookInbox: library.bookInbox.map((item) =>
              item.id === inboxId
                ? {
                    ...item,
                    downloads: [
                      ...item.downloads.filter((item) => item.header.id !== header.id),
                      {
                        header,
                        chunks: [
                          ...(download?.chunks.filter((item) => item.index !== index) ?? []),
                          { index, assetId, checksum: part.checksum, encodedLength: expected },
                        ].sort((a, b) => a.index - b.index),
                      },
                    ],
                  }
                : item,
            ),
          };
        },
        [{ id: assetId, base64: part.base64 }],
        chunk ? [chunk.assetId] : [],
      );
      pieces.push(part.base64);
    }
    const encoded = pieces.join('');
    if (encoded.length !== header.encodedLength || (await checksumText(encoded)) !== header.checksum)
      throw new ErrorCode('BOOK_CHECKSUM_MISMATCH');
    const node = bookNodeSchema.parse(JSON.parse(strFromU8(base64.decode(encoded))));
    if (
      (await checksumText(bookNodeIdentity(node))) !== header.id ||
      !same(
        bookHeaderSchema.parse({ ...node, checksum: header.checksum, encodedLength: header.encodedLength }),
        header,
      )
    )
      throw new ErrorCode('BOOK_CHECKSUM_MISMATCH');
    await this.host.update(
      (library) => {
        this.grant(library, grantId);
        const live = library.bookInbox.find((item) => item.id === inboxId);
        if (
          !live ||
          !live.manifest.heads.some((item) => item.id === node.id) ||
          node.evidence.some((item) => library.tombstones.some((deleted) => deleted.id === item.id))
        )
          throw new ErrorCode('SYNC_LOCAL_CHANGED');
        return {
          ...library,
          bookInbox: library.bookInbox.map((item) =>
            item.id === inboxId
              ? {
                  ...item,
                  nodes: [...item.nodes.filter((item) => item.id !== node.id), node],
                  downloads: item.downloads.filter((item) => item.header.id !== node.id),
                }
              : item,
          ),
        };
      },
      [],
      (library) =>
        library.bookInbox
          .find((item) => item.id === inboxId)
          ?.downloads.find((item) => item.header.id === node.id)
          ?.chunks.map((item) => item.assetId) ?? [],
    );
    return node;
  }
  private async sourcesReady(library: Library, nodes: BookNode[]): Promise<boolean> {
    for (const node of nodes) {
      const page = { evidenceIds: node.content.evidenceIds } as Page;
      try {
        if (
          !same(
            await this.proofs(library, page),
            [...node.evidence].sort((a, b) => a.id.localeCompare(b.id)),
          )
        )
          return false;
      } catch {
        return false;
      }
    }
    return true;
  }
  private async receive(
    manifest: BookManifest,
    snapshot: number,
    grantId: string,
    execution: AutomationExecution,
  ): Promise<void> {
    const grant = await this.checkpoint(grantId, execution);
    const serviceUrl = grant.serviceUrl;
    const scopeId = grant.disclosure!.scopeId!;
    if (manifest.heads.some((item) => item.date !== manifest.date || item.generation !== manifest.generation))
      throw new ErrorCode('BOOK_CHECKSUM_MISMATCH');
    const before = this.host.snapshot();
    const oldLink = this.link(before, serviceUrl, scopeId, manifest.date);
    if (manifest.resetSources.length && oldLink && oldLink.generation < manifest.generation) {
      await this.host.update(
        (library) => {
          this.grant(library, grantId);
          let next = library;
          for (const id of manifest.resetSources)
            if (next.evidence.some((item) => item.id === id))
              next = deleteEvidence(next, id, new Date().toISOString());
          return this.setLink(
            {
              ...next,
              bookOutbox: next.bookOutbox.filter(
                (item) =>
                  item.serviceUrl !== serviceUrl ||
                  item.scopeId !== scopeId ||
                  item.header.date !== manifest.date ||
                  item.header.generation >= manifest.generation,
              ),
            },
            { serviceUrl, scopeId, date: manifest.date, generation: manifest.generation, bases: [] },
          );
        },
        [],
        (library) => [...new Set(manifest.resetSources.flatMap((id) => evidenceDeletionAssets(library, id)))],
      );
      void this.host.syncDeletes();
    }
    const library = this.host.snapshot();
    const link = this.link(library, serviceUrl, scopeId, manifest.date);
    const existing = library.bookInbox.find(
      (item) =>
        !item.archived &&
        item.serviceUrl === serviceUrl &&
        item.scopeId === scopeId &&
        item.manifest.date === manifest.date,
    );
    if (
      !manifest.heads.length ||
      (link?.generation === manifest.generation && same([...link.bases].sort(), headIds(manifest)))
    ) {
      await this.host.update(
        (library) => {
          this.grant(library, grantId);
          const next = {
            ...library,
            bookInbox: library.bookInbox.filter((item) => item.id !== existing?.id),
          };
          return manifest.heads.length
            ? next
            : this.setLink(next, {
                serviceUrl,
                scopeId,
                date: manifest.date,
                generation: manifest.generation,
                bases: [],
              });
        },
        [],
        existing ? inboxAssets(existing) : [],
      );
      return;
    }
    if (
      manifest.heads.some((item) =>
        item.evidence.some((source) => library.tombstones.some((deleted) => deleted.id === source.id)),
      )
    ) {
      void this.host.syncDeletes();
      return;
    }
    const inboxId = existing?.id ?? newId();
    await this.host.update(
      (library) => {
        this.grant(library, grantId);
        const previous = library.bookInbox.find((item) => item.id === inboxId);
        return {
          ...library,
          bookInbox: [
            ...library.bookInbox.filter((item) => item.id !== inboxId),
            {
              id: inboxId,
              serviceUrl,
              scopeId,
              manifest,
              nodes:
                previous?.nodes.filter((node) => manifest.heads.some((head) => head.id === node.id)) ?? [],
              downloads:
                previous?.downloads.filter((download) =>
                  manifest.heads.some((head) => same(head, download.header)),
                ) ?? [],
              archived: false,
              reason: 'downloading',
              updatedAt: new Date().toISOString(),
            },
          ],
        };
      },
      [],
      (library) =>
        library.bookInbox
          .find((item) => item.id === inboxId)
          ?.downloads.filter((download) => !manifest.heads.some((head) => same(head, download.header)))
          .flatMap((item) => item.chunks.map((chunk) => chunk.assetId)) ?? [],
    );
    for (const header of manifest.heads) await this.download(inboxId, header, snapshot, grantId, execution);
    const current = this.host.snapshot();
    const inbox = current.bookInbox.find((item) => item.id === inboxId)!;
    if (!(await this.sourcesReady(current, inbox.nodes))) {
      await this.reason(inboxId, 'sources');
      return;
    }
    const local = current.pages.find((item) => item.date === manifest.date);
    const localHash = local ? await checksumText(JSON.stringify(pageContent(local))) : undefined;
    const base = this.link(current, serviceUrl, scopeId, manifest.date);
    const detail = bookDateSchema.parse(
      await this.host.request(
        `/v1/book/dates/${manifest.date}?version=${snapshot}${base?.bases.length ? `&known=${base.bases.join(',')}` : ''}`,
        {},
        serviceUrl,
      ),
    );
    if (detail.scopeId !== scopeId || detail.version !== snapshot || !same(detail.manifest, manifest))
      throw new ErrorCode('BOOK_CURSOR_CHANGED');
    const descends =
      !!base?.bases.length &&
      base.bases.every((known) =>
        detail.ancestry.some(
          (item) => item.head === manifest.heads[0]?.id && item.known === known && item.contains,
        ),
      );
    const pending = current.bookOutbox.some(
      (item) =>
        item.serviceUrl === serviceUrl &&
        item.scopeId === scopeId &&
        item.header.date === manifest.date &&
        ['queued', 'uploading', 'blocked'].includes(item.status),
    );
    const reason = bookMergeReason(local, localHash, base?.appliedHash, inbox.nodes, descends, pending);
    if (reason !== 'ready') {
      await this.reason(inboxId, reason);
      return;
    }
    await this.applyInbox(inboxId, inbox.nodes[0]!.content, false, grantId);
  }
  private async reason(id: string, reason: BookInbox['reason']) {
    await this.host.update((library) => ({
      ...library,
      bookInbox: library.bookInbox.map((item) => (item.id === id ? { ...item, reason } : item)),
    }));
  }
  private async applyInbox(id: string, chosen: BookNode['content'], resolution: boolean, grantId?: string) {
    const before = this.host.snapshot();
    const inbox = before.bookInbox.find((item) => item.id === id);
    if (!inbox) throw new ErrorCode('BOOK_REVIEW_MISSING');
    if (!(await this.sourcesReady(before, inbox.nodes))) throw new ErrorCode('BOOK_WAIT_SOURCES');
    const now = new Date().toISOString();
    let next = mergeBookContents(before, inbox.manifest.date, inbox.nodes, chosen, now);
    const page = next.pages.find((item) => item.date === inbox.manifest.date)!;
    let outgoing: BookOutbox | undefined;
    if (resolution && !inbox.archived && inbox.serviceUrl && inbox.scopeId) {
      const grant = this.grant(before, undefined, true);
      if (grant.serviceUrl !== inbox.serviceUrl || grant.disclosure?.scopeId !== inbox.scopeId)
        throw new ErrorCode('SYNC_SCOPE_CHANGED');
      page.syncIntent = 'human';
      const pending = before.bookOutbox
        .filter(
          (item) =>
            item.serviceUrl === inbox.serviceUrl &&
            item.scopeId === inbox.scopeId &&
            item.header.date === inbox.manifest.date &&
            item.header.generation === inbox.manifest.generation &&
            ['queued', 'uploading', 'blocked'].includes(item.status),
        )
        .at(-1);
      const parents = [...new Set([...headIds(inbox.manifest), ...(pending ? [pending.header.id] : [])])];
      const value = await createBookNode(
        page,
        inbox.manifest.generation,
        parents,
        await this.proofs(next, page),
      );
      outgoing = {
        ...value,
        serviceUrl: inbox.serviceUrl,
        scopeId: inbox.scopeId,
        grantId: grant.id,
        status: 'queued',
        progress: 0,
        createdAt: now,
      };
    }
    const appliedHash = await checksumText(JSON.stringify(pageContent(page)));
    await this.host.update(
      (library) => {
        if (library !== before) throw new ErrorCode('SYNC_LOCAL_CHANGED');
        if (grantId) this.grant(library, grantId);
        next = {
          ...next,
          bookInbox: next.bookInbox.filter((item) => item.id !== id),
          bookOutbox: outgoing ? [...next.bookOutbox, outgoing] : next.bookOutbox,
        };
        return inbox.archived || !inbox.serviceUrl || !inbox.scopeId
          ? next
          : this.setLink(next, {
              serviceUrl: inbox.serviceUrl,
              scopeId: inbox.scopeId,
              date: inbox.manifest.date,
              generation: inbox.manifest.generation,
              bases: headIds(inbox.manifest),
              appliedHash,
            });
      },
      [],
      inboxAssets(inbox),
    );
  }
  async resolve(inboxId: string, choice: 'local' | string): Promise<void> {
    await this.host.refreshFromVault();
    const library = this.host.snapshot();
    const inbox = library.bookInbox.find((item) => item.id === inboxId);
    if (!inbox || inbox.nodes.length !== inbox.manifest.heads.length)
      throw new ErrorCode('BOOK_REVIEW_MISSING');
    const local = library.pages.find((item) => item.date === inbox.manifest.date);
    if (choice !== 'local' && local?.status === 'locked') throw new ErrorCode('BOOK_LOCKED');
    const chosen =
      choice === 'local'
        ? local && pageContent(local)
        : inbox.nodes.find((item) => item.id === choice)?.content;
    if (!chosen) throw new ErrorCode('BOOK_REVIEW_MISSING');
    await this.applyInbox(inboxId, chosen, true);
  }
  run(execution: AutomationExecution, manual = false, now = new Date()): Promise<void> {
    if (this.active) return this.active;
    const operation = this.runOnce(execution, manual, now).finally(() => {
      if (this.active === operation) this.active = undefined;
    });
    this.active = operation;
    return operation;
  }
  private async runOnce(execution: AutomationExecution, manual: boolean, now: Date) {
    const initial = this.host.snapshot().settings.sourceSyncGrant;
    if (!initial?.policy.book) return;
    const grant = await this.checkpoint(initial.id, execution);
    const scopeId = grant.disclosure!.scopeId!;
    await this.queue(execution);
    if (!manual && grant.policy.schedule === 'manual') return;
    const due = (time: Date) =>
      automationWindow(
        { schedule: 'nightly', timezone: grant.policy.timezone, time: grant.policy.time, weekday: 0 },
        time,
      ).cutoff!;
    let sent = 0;
    for (const entry of this.host.snapshot().bookOutbox) {
      if (execution.stopped || Date.now() >= execution.deadline || sent >= 20) break;
      if (
        entry.grantId !== grant.id ||
        entry.serviceUrl !== grant.serviceUrl ||
        entry.scopeId !== scopeId ||
        !['queued', 'uploading', 'blocked'].includes(entry.status)
      )
        continue;
      if (!manual && grant.policy.schedule === 'daily' && due(new Date(entry.header.createdAt)) >= due(now))
        continue;
      sent++;
      await this.upload(entry, execution);
    }
    if (grant.policy.direction !== 'both') return;
    const windowKey =
      grant.policy.schedule === 'daily'
        ? automationWindow(
            { schedule: 'nightly', timezone: grant.policy.timezone, time: grant.policy.time, weekday: 0 },
            now,
          ).key
        : undefined;
    let peer = this.peer(this.host.snapshot(), grant.serviceUrl, scopeId);
    if (
      !manual &&
      windowKey &&
      peer?.windowKey === windowKey &&
      peer.completedAt &&
      peer.grantId === grant.id
    )
      return;
    if (!peer || peer.grantId !== grant.id || (windowKey && peer.windowKey !== windowKey)) {
      peer = {
        serviceUrl: grant.serviceUrl,
        scopeId,
        grantId: grant.id,
        after: 0,
        windowKey,
        checkedAt: new Date().toISOString(),
      };
      const value = peer;
      await this.host.update((library) => {
        this.grant(library, grant.id);
        return this.setPeer(library, value);
      });
    }
    try {
      let processed = 0;
      while (processed < 20) {
        await this.checkpoint(grant.id, execution);
        peer = this.peer(this.host.snapshot(), grant.serviceUrl, scopeId)!;
        const query = new URLSearchParams({ after: String(peer.after) });
        if (peer.snapshotVersion !== undefined) query.set('version', String(peer.snapshotVersion));
        const feed = bookChangesSchema.parse(
          await this.host.request(`/v1/book/changes?${query}`, {}, grant.serviceUrl),
        );
        if (feed.scopeId !== scopeId || feed.version < peer.after) throw new ErrorCode('BOOK_CURSOR_CHANGED');
        const snapshot = feed.version;
        await this.host.update((library) => {
          this.grant(library, grant.id);
          const current = this.peer(library, grant.serviceUrl, scopeId)!;
          if (current.after !== peer!.after) throw new ErrorCode('SYNC_LOCAL_CHANGED');
          return this.setPeer(library, { ...current, snapshotVersion: snapshot, completedAt: undefined });
        });
        let previous = peer.after;
        for (const manifest of feed.changes) {
          if (manifest.version <= previous || manifest.version > snapshot)
            throw new ErrorCode('BOOK_CHECKSUM_MISMATCH');
          previous = manifest.version;
          if (processed++ >= 20) return;
          await this.receive(manifest, snapshot, grant.id, execution);
          await this.host.update((library) => {
            this.grant(library, grant.id);
            const current = this.peer(library, grant.serviceUrl, scopeId)!;
            if (current.snapshotVersion !== snapshot) throw new ErrorCode('SYNC_LOCAL_CHANGED');
            return this.setPeer(library, {
              ...current,
              after: manifest.version,
              errorCode: undefined,
              checkedAt: new Date().toISOString(),
            });
          });
        }
        if (feed.nextAfter === undefined) {
          await this.host.update((library) => {
            this.grant(library, grant.id);
            const current = this.peer(library, grant.serviceUrl, scopeId)!;
            return this.setPeer(library, {
              ...current,
              after: snapshot,
              snapshotVersion: undefined,
              completedAt: new Date().toISOString(),
              errorCode: undefined,
            });
          });
          return;
        }
        if (!feed.changes.length || feed.nextAfter !== feed.changes.at(-1)!.version)
          throw new ErrorCode('BOOK_CHECKSUM_MISMATCH');
      }
    } catch (error) {
      const code = sourceErrorCode(error);
      if (['VAULT_WRITE_CONFLICT', 'SYNC_LOCAL_CHANGED'].includes(code)) return;
      await this.host
        .update((library) => {
          const peer = this.peer(library, grant.serviceUrl, scopeId);
          return peer
            ? this.setPeer(library, {
                ...peer,
                ...(code === 'BOOK_CURSOR_CHANGED'
                  ? { after: 0, snapshotVersion: undefined, completedAt: undefined }
                  : {}),
                errorCode: code,
              })
            : library;
        })
        .catch(() => {});
      if (code !== 'SYNC_DEFERRED') throw error;
    }
  }
}
