import type { Library } from '@life/core';

export interface Vault {
  load(): Promise<Library | null>;
  save(library: Library, expected?: Library | null): Promise<void>;
  commit(
    library: Library,
    assets?: { id: string; base64: string }[],
    removedAssetIds?: string[],
    expected?: Library | null,
    secrets?: { name: string; value: string | null }[],
  ): Promise<void>;
  putAsset(id: string, base64: string): Promise<void>;
  readAsset(id: string): Promise<string | null>;
  removeAsset(id: string): Promise<void>;
  getSecret(name: string): Promise<string | null>;
  setSecret(name: string, value: string): Promise<void>;
  getOrCreateSecret(name: string, proposed: string): Promise<string>;
  clear(): Promise<void>;
}

export interface CipherStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  setMany(
    entries: [string, string][],
    removedKeys?: string[],
    expectedLibrary?: string | null,
  ): Promise<void>;
  setIfAbsent(key: string, proposed: string): Promise<string>;
  remove(key: string): Promise<void>;
  clear(): Promise<void>;
}

const snapshots = new WeakMap<Library, string>();
export function vaultFromStore(store: CipherStore): Vault {
  let current: string | null | undefined;
  async function commit(
    library: Library,
    assets: { id: string; base64: string }[] = [],
    removed: string[] = [],
    expected?: Library | null,
    secrets: { name: string; value: string | null }[] = [],
  ) {
    if (current === undefined) current = await store.get('library');
    const previous = expected === undefined ? current : expected === null ? null : snapshots.get(expected);
    if (previous === undefined) throw new Error('VAULT_SNAPSHOT_UNKNOWN');
    const raw = JSON.stringify(library);
    await store.setMany(
      [
        ...assets.map((asset): [string, string] => [`asset:${asset.id}`, asset.base64]),
        ...secrets.flatMap((item): [string, string][] =>
          item.value === null ? [] : [[`secret:${item.name}`, item.value]],
        ),
        ['library', raw],
      ],
      [
        ...removed.map((id) => `asset:${id}`),
        ...secrets.filter((item) => item.value === null).map((item) => `secret:${item.name}`),
      ],
      previous,
    );
    current = raw;
    snapshots.set(library, raw);
  }
  return {
    async load() {
      const raw = await store.get('library');
      current = raw;
      if (!raw) return null;
      // A corrupt vault must never be silently replaced with an empty library.
      const { librarySchema } = await import('@life/core');
      const library = librarySchema.parse(JSON.parse(raw));
      snapshots.set(library, raw);
      return library;
    },
    save: (library, expected) => commit(library, [], [], expected),
    commit,
    putAsset: (id, value) => store.set(`asset:${id}`, value),
    readAsset: (id) => store.get(`asset:${id}`),
    removeAsset: (id) => store.remove(`asset:${id}`),
    getSecret: (name) => store.get(`secret:${name}`),
    setSecret: (name, value) => store.set(`secret:${name}`, value),
    getOrCreateSecret: (name, proposed) => store.setIfAbsent(`secret:${name}`, proposed),
    clear: async () => {
      await store.clear();
      current = null;
    },
  };
}
