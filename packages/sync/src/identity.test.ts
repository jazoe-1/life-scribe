import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createVault, checksumText } from '@life/platform';
import { sourceSyncPolicySchema } from '@life/core';
import { BookController, type AutomationExecution } from './index';
import { connectionTokenKey } from './identity';
import { createApp } from '../../../apps/api/src/app';
import { DraftService } from '../../../apps/api/src/service';
import { MemoryRepository } from '../../../apps/api/src/repository';

afterEach(() => vi.unstubAllGlobals());
const context = (): AutomationExecution => ({
  environment: async () => ({ online: true, network: 'wifi', charging: true }),
  deadline: Date.now() + 20000,
});
async function controller() {
  const name = `device-client-${crypto.randomUUID()}`;
  const book = new BookController(await createVault(name));
  await book.initialize();
  return { name, book };
}
async function fixture() {
  const root = await controller();
  const repository = new MemoryRepository();
  const execute = vi.fn(async () => {
    throw new Error('Identity must never call a model');
  });
  const schedule = vi.fn(async () => {});
  const app = createApp(
    new DraftService(
      repository,
      { baseUrl: '', apiKey: '', model: '', inputPriceMicros: 0, outputPriceMicros: 0 },
      execute,
    ),
    schedule,
  );
  const requests: { path: string; authorization: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({
        path: new URL(url).pathname,
        authorization: new Headers(init?.headers).get('Authorization') ?? '',
      });
      return app.request(url, init);
    }),
  );
  await root.book.addEvidence({ type: 'text', text: 'PRIVATE PAIRED ACCOUNT SOURCE' });
  await root.book.devices.enroll('First computer');
  const disclosure = await root.book.sources.disclosure();
  await root.book.sources.configure(sourceSyncPolicySchema.parse({ schedule: 'when-ready' }), {
    serviceUrl: root.book.snapshot().settings.apiUrl,
    revision: disclosure.revision,
  });
  await root.book.sources.run(context());
  const invite = await root.book.devices.invite();
  const approve = async () => {
    const state = await root.book.devices.account();
    const request = state.pairings.find((item) => item.id === invite.id)!.requests[0]!;
    await root.book.devices.decide(invite.id, request.id, request.verificationCode, true);
  };
  return { root, repository, requests, invite, approve, execute, schedule, disclosure };
}

it('pairs a fresh device into the same space and requires fresh data/AI consent before taking any source', async () => {
  const f = await fixture();
  const reader = await controller();
  await reader.book.devices.beginPairing(f.invite.code, 'My phone');
  expect(await reader.book.devices.pending()).toMatchObject({ kind: 'pairing', status: 'pending' });
  await expect(reader.book.addEvidence({ type: 'text', text: 'Do not mix' })).rejects.toThrow(
    'IDENTITY_JOIN_PENDING',
  );
  await expect(reader.book.saveSettings({ apiUrl: 'https://different.invalid' })).rejects.toThrow(
    'IDENTITY_JOIN_PENDING',
  );
  await f.approve();
  await reader.book.devices.checkPairing();
  expect(reader.book.snapshot().deviceConnections).toHaveLength(1);
  expect(reader.book.snapshot().identityJoin).toBeUndefined();
  expect(reader.book.snapshot().evidence).toEqual([]);
  expect(reader.book.snapshot().settings.aiPaused).toBe(true);
  expect(reader.book.snapshot().settings.sourceSyncGrant).toBeUndefined();
  expect((await reader.book.sources.disclosure()).scopeId).toBe(f.disclosure.scopeId);
  const disclosure = await reader.book.sources.disclosure();
  await reader.book.sources.configure(
    sourceSyncPolicySchema.parse({ schedule: 'when-ready', direction: 'both' }),
    {
      serviceUrl: reader.book.snapshot().settings.apiUrl,
      revision: disclosure.revision,
      scopeId: disclosure.scopeId,
    },
  );
  await reader.book.sources.run(context());
  expect(reader.book.snapshot().evidence[0]?.text).toBe('PRIVATE PAIRED ACCOUNT SOURCE');
  const exported = await reader.book.exportJson();
  expect(exported).not.toContain('lsd1.');
  expect(exported).not.toContain(f.invite.code);
  const restored = await controller();
  await restored.book.importJson(exported);
  expect(restored.book.snapshot().deviceConnections).toEqual([]);
  await f.root.book.devices.revoke(reader.book.snapshot().deviceConnections[0]!.deviceId);
  await expect(reader.book.devices.account()).rejects.toMatchObject({ code: 'DEVICE_UNAUTHORIZED' });
  expect(reader.book.snapshot().evidence).toHaveLength(1); // Revocation cannot remotely erase offline copies.
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.schedule).not.toHaveBeenCalled();
});

it('recovers an accepted request and atomically installs the device credential after reopening', async () => {
  const f = await fixture();
  const reader = await controller();
  const transport = globalThis.fetch;
  let lost = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const response = await transport(url, init);
      if (new URL(url).pathname === '/auth/pairings/request' && !lost) {
        lost = true;
        throw new TypeError('Lost accepted response');
      }
      return response;
    }),
  );
  await expect(reader.book.devices.beginPairing(f.invite.code, 'Phone')).rejects.toMatchObject({
    code: 'OFFLINE',
  });
  const reopen = new BookController(await createVault(reader.name));
  await reopen.initialize();
  await reopen.devices.checkPairing();
  await f.approve();
  const originalCommit = reopen.vault.commit;
  const commit = vi.spyOn(reopen.vault, 'commit');
  commit.mockImplementation(async (...args) => {
    if (args[4]?.some((item) => item.name.startsWith('connection-token-')))
      throw new Error('Simulated quota');
    return originalCommit(...args);
  });
  await expect(reopen.devices.checkPairing()).rejects.toThrow('Simulated quota');
  const credentialName = await connectionTokenKey(reopen.snapshot().settings.apiUrl);
  expect(await reopen.vault.getSecret(credentialName)).toBeNull();
  expect(reopen.snapshot().deviceConnections).toEqual([]);
  expect(await reopen.devices.pending()).toMatchObject({ kind: 'pairing', status: 'approved' });
  commit.mockRestore();
  const recovered = new BookController(await createVault(reader.name));
  await recovered.initialize();
  await recovered.devices.checkPairing();
  expect(await recovered.vault.getSecret(credentialName)).toMatch(/^lsd1\./);
  expect(await recovered.devices.pending()).toBeUndefined();
  expect((await recovered.devices.account()).devices).toHaveLength(2);
});

it('rotates recovery safely across lost responses without putting a secret into backup or replacing the book', async () => {
  const f = await fixture();
  await f.root.book.devices.prepareRecoveryKey();
  const preparation = await f.root.book.devices.pending();
  if (preparation?.kind !== 'recovery-key') throw new Error('Missing prepared key');
  const recoveryKey = preparation.recoveryKey;
  const transport = globalThis.fetch;
  let lost = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const response = await transport(url, init);
      if (new URL(url).pathname === '/v1/account/recovery' && !lost) {
        lost = true;
        throw new TypeError('Lost receipt');
      }
      return response;
    }),
  );
  await expect(f.root.book.devices.enableRecoveryKey()).rejects.toMatchObject({ code: 'OFFLINE' });
  await expect(f.root.book.devices.cancelPending()).rejects.toMatchObject({ code: 'RECOVERY_IN_PROGRESS' });
  expect(await f.root.book.exportJson()).not.toContain(recoveryKey);
  await f.root.book.devices.enableRecoveryKey();
  expect(await f.root.book.devices.pending()).toBeUndefined();
  const reader = await controller();
  await reader.book.devices.prepareRecovery(recoveryKey, 'Recovered phone');
  const prepared = await reader.book.devices.pending();
  if (prepared?.kind !== 'recovery') throw new Error('Missing replacement key');
  expect(await reader.book.exportJson()).not.toContain(prepared.recoveryKey);
  let lostRecovery = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const response = await transport(url, init);
      if (new URL(url).pathname === '/auth/recovery' && !lostRecovery) {
        lostRecovery = true;
        throw new TypeError('Lost recovery');
      }
      return response;
    }),
  );
  await expect(reader.book.devices.finishRecovery()).rejects.toMatchObject({ code: 'OFFLINE' });
  await expect(reader.book.devices.cancelPending()).rejects.toMatchObject({ code: 'RECOVERY_IN_PROGRESS' });
  await reader.book.devices.finishRecovery();
  expect((await reader.book.sources.disclosure()).scopeId).toBe(f.disclosure.scopeId);
  await expect(f.root.book.devices.account()).rejects.toMatchObject({ code: 'DEVICE_UNAUTHORIZED' });
  const stored = await f.repository.read(reader.book.snapshot().deviceConnections[0]!.owner);
  expect(stored.identity?.recoveryHash).toBe(await checksumText(prepared.recoveryKey));
  expect(stored.jobs).toEqual({});
  expect(stored.budget).toEqual({});
});

it('refuses to join a different account over local originals or deletion history', async () => {
  const f = await fixture();
  const reader = await controller();
  const localId = await reader.book.addEvidence({ type: 'text', text: 'PRIVATE LOCAL ONLY' });
  await expect(reader.book.devices.beginPairing(f.invite.code, 'Not fresh')).rejects.toMatchObject({
    code: 'IDENTITY_REQUIRES_FRESH_BOOK',
  });
  expect(reader.book.snapshot().evidence[0]?.text).toBe('PRIVATE LOCAL ONLY');
  await reader.book.removeEvidence(localId);
  await expect(reader.book.devices.beginPairing(f.invite.code, 'Still not fresh')).rejects.toMatchObject({
    code: 'IDENTITY_REQUIRES_FRESH_BOOK',
  });
  expect(await reader.book.devices.pending()).toBeUndefined();
});

it('cancels even a server-approved pairing before activating it and then permits a separate local book', async () => {
  const f = await fixture();
  const reader = await controller();
  await reader.book.devices.beginPairing(f.invite.code, 'Cancel phone');
  await f.approve();
  await reader.book.devices.cancelPending();
  expect(await reader.book.devices.pending()).toBeUndefined();
  expect(reader.book.snapshot().identityJoin).toBeUndefined();
  const state = await f.root.book.devices.account();
  expect(state.devices.find((item) => item.label === 'Cancel phone')?.revokedAt).toBeTruthy();
  await reader.book.addEvidence({ type: 'text', text: 'Separate local book' });
  expect(reader.book.snapshot().deviceConnections).toEqual([]);
});

it('does not let concurrent key preparations silently replace a key already shown to the user', async () => {
  const f = await fixture();
  const other = new BookController(await createVault(f.root.name));
  await other.initialize();
  const outcomes = await Promise.allSettled([
    f.root.book.devices.prepareRecoveryKey(),
    other.devices.prepareRecoveryKey(),
  ]);
  expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
  await f.root.book.refreshFromVault();
  await other.refreshFromVault();
  expect(await f.root.book.devices.pending()).toEqual(await other.devices.pending());
  await f.root.book.addEvidence({ type: 'text', text: 'A recovery key preparation does not block capture' });
  await f.root.book.devices.cancelPending();
  expect(f.root.book.snapshot().evidence).toHaveLength(2);
});

it('reauthorizes a known space with the recovery key while keeping local originals and deletion history', async () => {
  const f = await fixture();
  await f.root.book.devices.prepareRecoveryKey();
  const prepared = await f.root.book.devices.pending();
  if (prepared?.kind !== 'recovery-key') throw new Error('Missing key');
  await f.root.book.devices.enableRecoveryKey();
  const deletedId = await f.root.book.addEvidence({ type: 'text', text: 'Deleted separately' });
  await f.root.book.removeEvidence(deletedId);
  const original = f.root.book.snapshot().evidence[0];
  await f.root.book.devices.prepareRecovery(prepared.recoveryKey, 'Reauthorized computer');
  await f.root.book.devices.finishRecovery();
  expect(f.root.book.snapshot().evidence[0]).toEqual(original);
  expect(f.root.book.snapshot().tombstones.some((item) => item.id === deletedId)).toBe(true);
  expect(f.root.book.snapshot().settings.sourceSyncGrant).toBeUndefined();
  expect((await f.root.book.sources.disclosure()).scopeId).toBe(f.disclosure.scopeId);
  expect((await f.root.book.devices.account()).devices.filter((item) => !item.revokedAt)).toHaveLength(1);
});

it('lets a definitively rejected recovery be cancelled without getting stuck in an uncertain state', async () => {
  const f = await fixture();
  const reader = await controller();
  const owner = (await f.root.book.devices.account()).owner;
  await reader.book.devices.prepareRecovery(`lsr1.${owner}.${'a'.repeat(64)}`, 'Wrong key');
  await expect(reader.book.devices.finishRecovery()).rejects.toMatchObject({ code: 'RECOVERY_INVALID' });
  expect(await reader.book.devices.pending()).toMatchObject({ submitted: false });
  await reader.book.devices.cancelPending();
  expect(reader.book.snapshot().identityJoin).toBeUndefined();
  await reader.book.addEvidence({ type: 'text', text: 'Still separate' });
});
