import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { parseBuffer } from 'music-metadata';
import sharp from 'sharp';
import {
  AiError,
  MEDIA_PART_SIZE,
  uploadSchema,
  type Asset,
  type DraftTask,
  type ModelConfig,
  type UploadSpec,
  type UploadStatus,
} from '@life/ai';
import { generatedImageSchema, type Evidence, type GeneratedImage } from '@life/core';
import { annotateIllustrationPng, webmOpusDurationMs } from '@life/media';
import { downloadGeneratedImage } from './image-download';
import { DataCipher, type Repository, type StoredUpload } from './repository';
import { deleteSyncedSource, sourceDeletionIds } from './source-state';
import { EncryptedBookObjects } from './book-objects';
import { cleanDeletedBooks } from './book-state';

export interface BlobStore {
  put(key: string, value: string): Promise<void>;
  get(key: string): Promise<string | null>;
  remove(key: string): Promise<void>;
}

export class FileBlobStore implements BlobStore {
  constructor(private readonly directory: string) {}
  private file(key: string): string {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('INVALID_OBJECT_KEY');
    return path.join(this.directory, `${key}.blob`);
  }
  async put(key: string, value: string): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const file = this.file(key);
    const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temporary, value, { mode: 0o600 });
    await rename(temporary, file);
  }
  async get(key: string): Promise<string | null> {
    try {
      return await readFile(this.file(key), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
  async remove(key: string): Promise<void> {
    try {
      await unlink(this.file(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

export class S3BlobStore implements BlobStore {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {}
  async put(key: string, value: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: `private/${key}`,
        Body: value,
        ContentType: 'application/octet-stream',
      }),
    );
  }
  async get(key: string): Promise<string | null> {
    try {
      const object = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: `private/${key}` }),
      );
      return (await object.Body?.transformToString()) ?? null;
    } catch (error) {
      if (['NoSuchKey', 'NotFound'].includes((error as Error).name)) return null;
      throw error;
    }
  }
  async remove(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: `private/${key}` }));
  }
}

const checksum = (value: string) => createHash('sha256').update(value).digest('hex');
const objectKey = (owner: string, asset: string, part: number | 'complete') =>
  checksum(`${owner}/${asset}/${part}`);
const generatedAssetId = (owner: string, jobId: string) =>
  `art-${checksum(`generated/${owner}/${jobId}`).slice(0, 32)}`;
const generatedObjectKey = (owner: string, assetId: string) => checksum(`${owner}/generated/${assetId}`);
const partCount = (upload: UploadSpec) => Math.ceil(upload.encodedLength / MEDIA_PART_SIZE);
function status(upload: StoredUpload): UploadStatus {
  return {
    id: upload.id,
    completedParts: Object.keys(upload.parts).map(Number),
    complete: upload.complete,
    durationMs: upload.durationMs,
  };
}

export class MediaService {
  readonly bookObjects: EncryptedBookObjects;
  constructor(
    readonly repository: Repository,
    private readonly blobs: BlobStore,
    private readonly cipher: DataCipher,
  ) {
    this.bookObjects = new EncryptedBookObjects(blobs, cipher);
  }

  async prepareGenerated(
    owner: string,
    jobId: string,
    input: { base64?: string; url?: string },
    config: ModelConfig,
  ): Promise<{ image: GeneratedImage; asset: Asset }> {
    const raw = input.base64
      ? Buffer.from(input.base64, 'base64')
      : input.url
        ? await downloadGeneratedImage(input.url, config)
        : undefined;
    if (!raw || raw.length > 10000000) throw new AiError('INVALID_GENERATED_IMAGE');
    let png: Buffer;
    let width: number;
    let height: number;
    try {
      const metadata = await sharp(raw, { limitInputPixels: 16777216 }).metadata();
      if (!['png', 'jpeg', 'webp'].includes(metadata.format ?? '') || (metadata.pages ?? 1) > 1)
        throw new Error('FORMAT');
      const output = await sharp(raw, { limitInputPixels: 16777216 })
        .rotate()
        .resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer({ resolveWithObject: true });
      png = Buffer.from(annotateIllustrationPng(output.data));
      width = output.info.width;
      height = output.info.height;
    } catch {
      throw new AiError('INVALID_GENERATED_IMAGE');
    }
    if (png.length > 10000000 || width < 64 || height < 64) throw new AiError('INVALID_GENERATED_IMAGE');
    const assetId = generatedAssetId(owner, jobId);
    const encoded = png.toString('base64');
    const image = generatedImageSchema.parse({
      assetId,
      mimeType: 'image/png',
      checksum: checksum(encoded),
      width,
      height,
    });
    const key = generatedObjectKey(owner, assetId);
    // Manifest and encrypted write are serialized with cancellation/deletion for this owner.
    let wrote = false;
    try {
      await this.repository.mutate(owner, async (tenant) => {
        const job = tenant.jobs[jobId];
        if (
          !job ||
          job.status !== 'running' ||
          job.kind !== 'illustration' ||
          job.evidenceIds.some((id) => tenant.deleted.includes(id))
        )
          throw new AiError('TASK_CANCELLED');
        if (Object.values(tenant.generatedImages ?? {}).some((item) => item.jobId === jobId))
          throw new AiError('IDEMPOTENCY_CONFLICT');
        wrote = true;
        await this.blobs.put(key, this.cipher.encrypt({ encoded }, key));
        tenant.generatedImages ??= {};
        tenant.generatedImages[assetId] = { ...image, jobId, evidenceIds: job.evidenceIds, approved: false };
      });
    } catch (error) {
      if (wrote) await this.blobs.remove(key);
      throw error;
    }
    return { image, asset: { id: assetId, mimeType: 'image/png', base64: encoded } };
  }

  async readGenerated(owner: string, assetId: string): Promise<Asset & GeneratedImage> {
    // Keep the owner lock through the read so cancellation cannot expose a quarantined image.
    return this.repository.mutate(owner, async (tenant) => {
      const image = tenant.generatedImages?.[assetId];
      const job = image ? tenant.jobs[image.jobId] : undefined;
      if (
        !image?.approved ||
        job?.status !== 'completed' ||
        job.result?.kind !== 'illustration' ||
        job.result.image.assetId !== assetId ||
        image.evidenceIds.some((id) => tenant.deleted.includes(id))
      )
        throw new AiError('IMAGE_UNAVAILABLE');
      const key = generatedObjectKey(owner, assetId);
      const encrypted = await this.blobs.get(key);
      if (!encrypted) throw new AiError('IMAGE_UNAVAILABLE');
      const { encoded } = this.cipher.decrypt<{ encoded: string }>(encrypted, key);
      if (checksum(encoded) !== image.checksum) throw new AiError('MEDIA_CHECKSUM_MISMATCH');
      return { ...generatedImageSchema.parse(image), id: assetId, base64: encoded };
    });
  }

  async cleanGenerated(owner: string): Promise<void> {
    await this.repository.mutate(owner, async (tenant) => {
      // A process may stop after blob write but before manifest commit. Reconstruct its key from
      // the durable job, so a later failed/cancelled sweep also removes that orphan ciphertext.
      for (const job of Object.values(tenant.jobs)) {
        if (job.kind === 'illustration' && ['failed', 'cancelled'].includes(job.status))
          await this.blobs.remove(generatedObjectKey(owner, generatedAssetId(owner, job.id)));
      }
      for (const image of Object.values(tenant.generatedImages ?? {})) {
        const job = tenant.jobs[image.jobId];
        if (
          job &&
          ['running', 'completed'].includes(job.status) &&
          !image.evidenceIds.some((id) => tenant.deleted.includes(id))
        )
          continue;
        await this.blobs.remove(generatedObjectKey(owner, image.assetId));
        delete tenant.generatedImages![image.assetId];
      }
    });
  }

  async begin(owner: string, raw: UploadSpec): Promise<UploadStatus> {
    const spec = uploadSchema.parse(raw);
    return this.repository.mutate(owner, (tenant) => {
      if (tenant.deleted.includes(spec.evidenceId)) throw new AiError('DELETED_EVIDENCE');
      tenant.uploads ??= {};
      const existing = tenant.uploads[spec.id];
      if (existing) {
        if (existing.deleted) throw new AiError('DELETED_EVIDENCE');
        if (
          existing.checksum !== spec.checksum ||
          existing.evidenceId !== spec.evidenceId ||
          existing.mimeType !== spec.mimeType ||
          existing.encodedLength !== spec.encodedLength
        )
          throw new AiError('UPLOAD_CONFLICT');
        return status(existing);
      }
      const upload: StoredUpload = {
        ...spec,
        parts: {},
        complete: false,
        createdAt: new Date().toISOString(),
      };
      tenant.uploads[spec.id] = upload;
      return status(upload);
    });
  }

  async part(owner: string, id: string, index: number, encoded: string): Promise<UploadStatus> {
    return this.repository.mutate(owner, async (tenant) => {
      const upload = tenant.uploads?.[id];
      if (!upload || upload.deleted || tenant.deleted.includes(upload.evidenceId))
        throw new AiError('UPLOAD_NOT_FOUND');
      if (!Number.isInteger(index) || index < 0 || index >= partCount(upload))
        throw new AiError('INVALID_MEDIA_PART');
      const expected = Math.min(MEDIA_PART_SIZE, upload.encodedLength - index * MEDIA_PART_SIZE);
      if (
        encoded.length !== expected ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) ||
        (index < partCount(upload) - 1 && encoded.includes('='))
      )
        throw new AiError('INVALID_MEDIA_PART');
      const digest = checksum(encoded);
      if (upload.parts[index] && upload.parts[index] !== digest) throw new AiError('UPLOAD_CONFLICT');
      if (upload.complete) return status(upload);
      const key = objectKey(owner, id, index);
      await this.blobs.put(key, this.cipher.encrypt({ encoded }, key));
      upload.parts[index] = digest;
      return status(upload);
    });
  }

  async complete(owner: string, id: string): Promise<UploadStatus> {
    const result = await this.repository.mutate(owner, async (tenant) => {
      const upload = tenant.uploads?.[id];
      if (!upload || upload.deleted || tenant.deleted.includes(upload.evidenceId))
        throw new AiError('UPLOAD_NOT_FOUND');
      if (upload.complete) return { upload: structuredClone(upload), missing: false };
      const chunks: string[] = [];
      let missing = false;
      for (let index = 0; index < partCount(upload); index++) {
        const key = objectKey(owner, id, index);
        const raw = upload.parts[index] ? await this.blobs.get(key) : null;
        let encoded: string | undefined;
        try {
          if (raw) encoded = this.cipher.decrypt<{ encoded: string }>(raw, key).encoded;
        } catch {
          encoded = undefined;
        }
        if (!encoded || checksum(encoded) !== upload.parts[index]) {
          delete upload.parts[index];
          missing = true;
        } else chunks.push(encoded);
      }
      if (missing) return { upload: structuredClone(upload), missing: true };
      const encoded = chunks.join('');
      if (encoded.length !== upload.encodedLength || checksum(encoded) !== upload.checksum)
        throw new AiError('MEDIA_CHECKSUM_MISMATCH');
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.length > 10000000 || bytes.toString('base64') !== encoded) throw new AiError('INVALID_MEDIA');
      if (upload.mimeType.startsWith('image/')) {
        const jpeg = bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
        const png = bytes
          .subarray(0, 8)
          .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        const webp =
          bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
        if (!(upload.mimeType === 'image/jpeg' ? jpeg : upload.mimeType === 'image/png' ? png : webp))
          throw new AiError('MEDIA_TYPE_MISMATCH');
        let format: string | undefined;
        try {
          format = (await sharp(bytes, { limitInputPixels: 40000000 }).metadata()).format;
        } catch {
          throw new AiError('INVALID_MEDIA');
        }
        if (`image/${format}` !== upload.mimeType) throw new AiError('MEDIA_TYPE_MISMATCH');
      } else {
        // Restrict containers before parsing; untrusted files cannot choose arbitrary metadata parsers.
        const wave =
          bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WAVE';
        const mp4 = bytes.subarray(4, 8).toString() === 'ftyp';
        const webm = bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
        const mp3 =
          bytes.subarray(0, 3).toString() === 'ID3' ||
          (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0);
        const valid =
          upload.mimeType === 'audio/wav'
            ? wave
            : upload.mimeType === 'audio/webm'
              ? webm
              : upload.mimeType === 'audio/mpeg'
                ? mp3
                : mp4;
        if (!valid) throw new AiError('MEDIA_TYPE_MISMATCH');
        let duration: number | undefined;
        try {
          duration = (
            await parseBuffer(bytes, { mimeType: upload.mimeType }, { duration: true, skipCovers: true })
          ).format.duration;
        } catch {
          if (!webm) throw new AiError('INVALID_MEDIA');
        }
        if (!duration && webm) {
          const milliseconds = webmOpusDurationMs(bytes);
          if (milliseconds) duration = milliseconds / 1000;
        }
        if (!duration || !Number.isFinite(duration) || duration > 1800)
          throw new AiError('MEDIA_DURATION_UNKNOWN');
        upload.durationMs = Math.ceil(duration * 1000);
      }
      const key = objectKey(owner, id, 'complete');
      await this.blobs.put(key, this.cipher.encrypt({ encoded }, key));
      upload.complete = true;
      return { upload: structuredClone(upload), missing: false };
    });
    if (result.missing) throw new AiError('MEDIA_PART_MISSING');
    // Serialize pruning against the resumable reader's authenticated chunk cache.
    // The complete object is already durable before any original upload part is pruned.
    await this.repository.mutate(owner, async (tenant) => {
      if (tenant.uploads?.[id]?.partsRetained) return;
      await Promise.allSettled(
        Array.from({ length: partCount(result.upload) }, (_, index) =>
          this.blobs.remove(objectKey(owner, id, index)),
        ),
      );
    });
    return status(result.upload);
  }

  async readOriginal(owner: string, source: Evidence, expectedChecksum: string): Promise<Asset> {
    const tenant = await this.repository.read(owner);
    const upload =
      source.assetId && tenant.uploads && Object.hasOwn(tenant.uploads, source.assetId)
        ? tenant.uploads[source.assetId]
        : undefined;
    if (tenant.deleted.includes(source.id)) throw new AiError('DELETED_EVIDENCE');
    if (
      !upload?.complete ||
      upload.deleted ||
      upload.evidenceId !== source.id ||
      upload.mimeType !== source.mimeType ||
      upload.checksum !== expectedChecksum
    )
      throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
    const key = objectKey(owner, upload.id, 'complete');
    const raw = await this.blobs.get(key);
    if (!raw) throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
    const { encoded } = this.cipher.decrypt<{ encoded: string }>(raw, key);
    if (checksum(encoded) !== expectedChecksum) throw new AiError('MEDIA_CHECKSUM_MISMATCH');
    if ((await this.repository.read(owner)).deleted.includes(source.id))
      throw new AiError('DELETED_EVIDENCE');
    return { id: upload.id, mimeType: upload.mimeType, base64: encoded };
  }

  async readOriginalPart(owner: string, source: Evidence, expectedChecksum: string, index: number) {
    const tenant = await this.repository.read(owner);
    const upload =
      source.assetId && tenant.uploads && Object.hasOwn(tenant.uploads, source.assetId)
        ? tenant.uploads[source.assetId]
        : undefined;
    if (tenant.deleted.includes(source.id)) throw new AiError('DELETED_EVIDENCE');
    if (
      !upload?.complete ||
      upload.deleted ||
      upload.evidenceId !== source.id ||
      upload.checksum !== expectedChecksum ||
      upload.mimeType !== source.mimeType
    )
      throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
    if (!Number.isSafeInteger(index) || index < 0 || index >= partCount(upload))
      throw new AiError('INVALID_MEDIA_PART');
    const key = objectKey(owner, upload.id, index);
    let encoded: string | undefined;
    try {
      const cached = await this.blobs.get(key);
      if (cached) encoded = this.cipher.decrypt<{ encoded: string }>(cached, key).encoded;
      if (!encoded || checksum(encoded) !== upload.parts[index]) encoded = undefined;
    } catch {
      encoded = undefined;
    }
    if (!encoded) {
      // Legacy uploads have already pruned their parts. Materialize one encrypted
      // cache for all parts so a resumed download does not fetch the full S3 object
      // for every range. The tenant lock fences deletion and concurrent pruning.
      const original = await this.readOriginal(owner, source, expectedChecksum);
      await this.repository.mutate(owner, async (current) => {
        const live = current.uploads?.[upload.id];
        if (!live?.complete || live.deleted || current.deleted.includes(source.id))
          throw new AiError('DELETED_EVIDENCE');
        if (live.checksum !== expectedChecksum) throw new AiError('MEDIA_CHECKSUM_MISMATCH');
        for (let start = 0; start < partCount(live); start += 4) {
          await Promise.all(
            Array.from({ length: Math.min(4, partCount(live) - start) }, async (_, offset) => {
              const part = start + offset;
              const value = original.base64.slice(part * MEDIA_PART_SIZE, (part + 1) * MEDIA_PART_SIZE);
              if (checksum(value) !== live.parts[part]) throw new AiError('MEDIA_CHECKSUM_MISMATCH');
              const partKey = objectKey(owner, live.id, part);
              await this.blobs.put(partKey, this.cipher.encrypt({ encoded: value }, partKey));
            }),
          );
        }
        live.partsRetained = true;
      });
      encoded = original.base64.slice(index * MEDIA_PART_SIZE, (index + 1) * MEDIA_PART_SIZE);
    }
    const current = await this.repository.read(owner);
    if (current.deleted.includes(source.id) || current.uploads?.[upload.id]?.deleted)
      throw new AiError('DELETED_EVIDENCE');
    return {
      id: upload.id,
      index,
      count: partCount(upload),
      encodedLength: upload.encodedLength,
      checksum: upload.checksum,
      partChecksum: checksum(encoded),
      base64: encoded,
    };
  }

  async prepare(owner: string, task: DraftTask): Promise<DraftTask> {
    const tenant = await this.repository.read(owner);
    const evidence: Evidence[] = [];
    const assets: Asset[] = [];
    for (const source of task.evidence) {
      const allowed =
        source.type === 'photo'
          ? task.mediaConsent?.photos
          : source.type === 'voice'
            ? task.mediaConsent?.audio
            : false;
      const cached = task.enrichments.some(
        (item) =>
          item.evidenceId === source.id && (source.type === 'photo' ? item.observation : item.transcript),
      );
      if (!allowed || cached) {
        evidence.push(source);
        continue;
      }
      const upload = source.assetId ? tenant.uploads?.[source.assetId] : undefined;
      if (
        !upload?.complete ||
        upload.deleted ||
        upload.evidenceId !== source.id ||
        tenant.deleted.includes(source.id)
      )
        throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
      const key = objectKey(owner, upload.id, 'complete');
      const raw = await this.blobs.get(key);
      if (!raw) throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
      const { encoded } = this.cipher.decrypt<{ encoded: string }>(raw, key);
      if (checksum(encoded) !== upload.checksum) throw new AiError('MEDIA_CHECKSUM_MISMATCH');
      if (source.type === 'photo') {
        // The original remains intact. Strip EXIF and bound visual model input dimensions separately.
        const visual = await sharp(Buffer.from(encoded, 'base64'), { limitInputPixels: 40000000 })
          .rotate()
          .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 82 })
          .toBuffer();
        assets.push({ id: upload.id, mimeType: 'image/jpeg', base64: visual.toString('base64') });
      } else assets.push({ id: upload.id, mimeType: upload.mimeType, base64: encoded });
      evidence.push({ ...source, durationMs: upload.durationMs ?? source.durationMs });
    }
    return { ...task, evidence, assets };
  }

  async trustedDurations(owner: string, task: DraftTask, enforceComplete = true): Promise<DraftTask> {
    const tenant = await this.repository.read(owner);
    return {
      ...task,
      evidence: task.evidence.map((source) => {
        const upload = source.assetId ? tenant.uploads?.[source.assetId] : undefined;
        const allowed =
          source.type === 'photo'
            ? task.mediaConsent?.photos
            : source.type === 'voice'
              ? task.mediaConsent?.audio
              : false;
        const cached = task.enrichments.some(
          (item) =>
            item.evidenceId === source.id && (source.type === 'photo' ? item.observation : item.transcript),
        );
        if (
          enforceComplete &&
          allowed &&
          !cached &&
          (!upload?.complete || upload.deleted || upload.evidenceId !== source.id)
        )
          throw new AiError('MEDIA_UPLOAD_INCOMPLETE');
        return upload?.complete && !upload.deleted && upload.evidenceId === source.id
          ? { ...source, durationMs: upload.durationMs ?? source.durationMs }
          : source;
      }),
    };
  }

  async removeEvidence(owner: string, evidenceId: string): Promise<void> {
    const uploads = await this.repository.mutate(owner, (tenant) => {
      const ids = new Set(sourceDeletionIds(tenant, evidenceId));
      for (const id of ids) deleteSyncedSource(tenant, id);
      const matching = Object.values(tenant.uploads ?? {}).filter((upload) => ids.has(upload.evidenceId));
      matching.forEach((upload) => {
        upload.deleted = true;
      });
      return structuredClone(matching);
    });
    for (const upload of uploads) {
      await this.blobs.remove(objectKey(owner, upload.id, 'complete'));
      for (let index = 0; index < partCount(upload); index++)
        await this.blobs.remove(objectKey(owner, upload.id, index));
      await this.repository.mutate(owner, (tenant) => {
        if (tenant.uploads?.[upload.id]?.deleted) delete tenant.uploads[upload.id];
      });
    }
    await cleanDeletedBooks(this.repository, this.bookObjects, owner);
  }

  async cleanDeleted(owner: string): Promise<void> {
    await cleanDeletedBooks(this.repository, this.bookObjects, owner);
    await this.cleanGenerated(owner);
    const tenant = await this.repository.read(owner);
    const sources = new Set(
      Object.values(tenant.uploads ?? {})
        .filter((upload) => upload.deleted || tenant.deleted.includes(upload.evidenceId))
        .map((upload) => upload.evidenceId),
    );
    for (const sourceId of sources) await this.removeEvidence(owner, sourceId);
  }
}
