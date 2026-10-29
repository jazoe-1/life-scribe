import { createHash } from 'node:crypto';
import type { BlobStore } from './media';
import { DataCipher } from './repository';

export interface BookObjects {
  put(owner: string, id: string, index: number, value: string): Promise<void>;
  get(owner: string, id: string, index: number): Promise<string | null>;
  remove(owner: string, id: string, index: number): Promise<void>;
}
export class EncryptedBookObjects implements BookObjects {
  constructor(
    private readonly blobs: BlobStore,
    private readonly cipher: DataCipher,
  ) {}
  private context(owner: string, id: string, index: number) {
    if (
      !/^[a-f0-9]{64}$/.test(owner) ||
      !/^[a-f0-9]{64}$/.test(id) ||
      !Number.isSafeInteger(index) ||
      index < 0
    )
      throw new Error('INVALID_BOOK_OBJECT');
    return `life-scribe/book/v1/${owner}/${id}/${index}`;
  }
  private key(context: string) {
    return createHash('sha256').update(context).digest('hex');
  }
  async put(owner: string, id: string, index: number, value: string) {
    const context = this.context(owner, id, index);
    await this.blobs.put(this.key(context), this.cipher.encrypt({ value }, context));
  }
  async get(owner: string, id: string, index: number) {
    const context = this.context(owner, id, index);
    const raw = await this.blobs.get(this.key(context));
    return raw ? this.cipher.decrypt<{ value: string }>(raw, context).value : null;
  }
  async remove(owner: string, id: string, index: number) {
    await this.blobs.remove(this.key(this.context(owner, id, index)));
  }
}
