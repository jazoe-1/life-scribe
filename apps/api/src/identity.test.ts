import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { deviceAccountSchema, type Evidence } from '@life/core';
import { IdentityService } from './identity';
import { MemoryRepository, FileRepository, DataCipher, type Repository } from './repository';
import { SourceSyncService } from './source-sync';
import { DraftService } from './service';
import { createApp } from './app';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const id = () => randomBytes(16).toString('hex');
const tokenFor = (owner: string) => `lsd1.${owner}.${id()}.${randomBytes(32).toString('hex')}`;
const recoveryFor = (owner: string) => `lsr1.${owner}.${randomBytes(32).toString('hex')}`;
const source: Evidence = {
  id: 'original',
  type: 'text',
  text: 'PRIVATE ACCOUNT ORIGINAL',
  revision: 1,
  occurredOn: '2026-10-26',
  capturedAt: '2026-10-26T12:00:00Z',
  importedAt: '2026-10-26T12:00:00Z',
  timezone: 'UTC',
  dateSource: 'device',
};
async function fixture(repository: Repository = new MemoryRepository()) {
  let now = Date.now();
  const identity = new IdentityService(repository, () => now);
  const token = randomBytes(36).toString('hex');
  const anonymous = await identity.authenticate(token);
  const sources = new SourceSyncService(repository);
  await sources.put(anonymous.owner, source.id, { source, authorizedStorage: sources.disclosure.revision });
  await identity.enroll(anonymous, 'First device');
  const actor = await identity.authenticate(token);
  const pair = async () => {
    const invite = await identity.invite(actor);
    const childToken = tokenFor(actor.owner);
    const pending = await identity.requestPairing(childToken, invite.code, id(), 'Second device');
    await identity.decide(actor, invite.id, pending.requestId, true, pending.verificationCode);
    return { token: childToken, actor: await identity.authenticate(childToken), invite, pending };
  };
  return {
    identity,
    sources,
    repository,
    actor,
    anonymous,
    token,
    pair,
    time: (next: number) => {
      now = next;
    },
    now: () => now,
  };
}

it('enrolls an existing space idempotently, requires trusted approval and gives the new device the same immutable sources', async () => {
  const repository = new MemoryRepository();
  const service = new IdentityService(repository);
  const token = randomBytes(36).toString('hex');
  const anonymous = await service.authenticate(token);
  const accounts = await Promise.all([
    service.enroll(anonymous, 'First'),
    service.enroll(anonymous, 'First'),
  ]);
  expect(accounts[0]?.currentDeviceId).toBe(accounts[1]?.currentDeviceId);
  expect(accounts[0]?.devices).toHaveLength(1);
  const f = await fixture();
  const invite = await f.identity.invite(f.actor);
  const child = tokenFor(f.actor.owner);
  const pending = await f.identity.requestPairing(child, invite.code, id(), 'New phone');
  await expect(f.identity.authenticate(child)).rejects.toThrow('DEVICE_UNAUTHORIZED');
  await expect(f.identity.decide(f.actor, invite.id, pending.requestId, true, 'invalid')).rejects.toThrow(
    'PAIRING_CODE_MISMATCH',
  );
  expect((await f.identity.account(f.actor)).devices).toHaveLength(1);
  await f.identity.decide(f.actor, invite.id, pending.requestId, true, pending.verificationCode);
  const paired = await f.identity.authenticate(child);
  expect(paired.owner).toBe(f.actor.owner);
  expect((await f.sources.changes(paired.owner, 0)).changes[0]).toMatchObject({
    kind: 'source',
    value: { source },
  });
  expect(await f.identity.pairingStatus(child, invite.code, pending.requestId)).toMatchObject({
    status: 'approved',
  });
  const app = createApp(
    new DraftService(f.repository, {
      baseUrl: '',
      apiKey: '',
      model: '',
      inputPriceMicros: 0,
      outputPriceMicros: 0,
    }),
    vi.fn(async () => {}),
  );
  expect((await app.request('/v1/evidence', { headers: { Authorization: `Bearer ${child}` } })).status).toBe(
    200,
  );
  const response = await app.request('/v1/account', { headers: { Authorization: `Bearer ${child}` } });
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(deviceAccountSchema.parse(await response.json()).currentDeviceId).toBe(paired.deviceId);
  const raw = JSON.stringify(await f.repository.read(f.actor.owner));
  for (const secret of [child, invite.code, f.token]) expect(raw).not.toContain(secret);
});

it('consumes an invitation only once under competing approvals and rejects another credential claiming a pending receipt', async () => {
  const f = await fixture();
  const invite = await f.identity.invite(f.actor);
  const tokens = [tokenFor(f.actor.owner), tokenFor(f.actor.owner)];
  const pending = await Promise.all(
    tokens.map((token) => f.identity.requestPairing(token, invite.code, id(), 'Candidate')),
  );
  await expect(f.identity.pairingStatus(tokens[1]!, invite.code, pending[0]!.requestId)).rejects.toThrow(
    'PAIRING_INVALID',
  );
  await Promise.allSettled(
    pending.map((request) =>
      f.identity.decide(f.actor, invite.id, request.requestId, true, request.verificationCode),
    ),
  );
  const statuses = await Promise.all(
    tokens.map((token, index) => f.identity.pairingStatus(token, invite.code, pending[index]!.requestId)),
  );
  expect(statuses.filter((item) => item.status === 'approved')).toHaveLength(1);
  expect((await f.identity.account(f.actor)).devices).toHaveLength(2);
  await expect(f.identity.requestPairing(tokenFor(f.actor.owner), invite.code, id(), 'Late')).rejects.toThrow(
    'PAIRING_INVALID',
  );
});

it('revokes the legacy first device without falling back to anonymous ownership and invalidates pending invitations', async () => {
  const f = await fixture();
  const child = await f.pair();
  const invite = await f.identity.invite(f.actor);
  const waitingToken = tokenFor(f.actor.owner);
  const waiting = await f.identity.requestPairing(waitingToken, invite.code, id(), 'Waiting');
  await f.identity.revoke(child.actor, f.actor.deviceId!);
  await expect(f.identity.authenticate(f.token)).rejects.toThrow('DEVICE_UNAUTHORIZED');
  await expect(f.identity.invite(f.actor)).rejects.toThrow('DEVICE_UNAUTHORIZED');
  expect((await f.identity.pairingStatus(waitingToken, invite.code, waiting.requestId)).status).toBe(
    'expired',
  );
  await expect(f.identity.revoke(child.actor, child.actor.deviceId!)).rejects.toThrow(
    'CANNOT_REVOKE_CURRENT_DEVICE',
  );
  const app = createApp(
    new DraftService(f.repository, {
      baseUrl: '',
      apiKey: '',
      model: '',
      inputPriceMicros: 0,
      outputPriceMicros: 0,
    }),
    vi.fn(async () => {}),
  );
  expect(
    (await app.request('/v1/evidence', { headers: { Authorization: `Bearer ${f.token}` } })).status,
  ).toBe(401);
  expect(
    (await app.request('/v1/evidence', { headers: { Authorization: `Bearer ${child.token}` } })).status,
  ).toBe(200);
});

it('expires pending invitations and devices, while explicit renewal extends only the current device', async () => {
  const f = await fixture();
  const child = await f.pair();
  const invite = await f.identity.invite(f.actor);
  const pendingToken = tokenFor(f.actor.owner);
  const pending = await f.identity.requestPairing(pendingToken, invite.code, id(), 'Late');
  f.time(f.now() + 11 * 60000);
  expect((await f.identity.pairingStatus(pendingToken, invite.code, pending.requestId)).status).toBe(
    'expired',
  );
  await expect(
    f.identity.decide(f.actor, invite.id, pending.requestId, true, pending.verificationCode),
  ).rejects.toThrow('PAIRING_INVALID');
  f.time(f.now() + 89 * 86400000);
  await f.identity.renew(child.actor);
  f.time(f.now() + 2 * 86400000);
  await expect(f.identity.authenticate(f.token)).rejects.toThrow('DEVICE_UNAUTHORIZED');
  expect((await f.identity.authenticate(child.token)).owner).toBe(f.actor.owner);
});

it('rotates a single-use recovery key atomically, revokes old devices and recovers a lost response without repeating the reset', async () => {
  const f = await fixture();
  const child = await f.pair();
  const key = recoveryFor(f.actor.owner);
  await f.identity.setRecovery(f.actor, hash(key));
  const replacement = tokenFor(f.actor.owner);
  const nextKey = recoveryFor(f.actor.owner);
  const operation = id();
  const request = () => f.identity.recover(replacement, key, 'Recovered phone', hash(nextKey), operation);
  await request();
  expect((await request()).currentDeviceId).toBe(replacement.split('.')[2]);
  await expect(f.identity.authenticate(f.token)).rejects.toThrow('DEVICE_UNAUTHORIZED');
  await expect(f.identity.authenticate(child.token)).rejects.toThrow('DEVICE_UNAUTHORIZED');
  const restored = await f.identity.authenticate(replacement);
  expect(restored.owner).toBe(f.actor.owner);
  expect((await f.sources.changes(restored.owner, 0)).changes).toHaveLength(1);
  await expect(
    f.identity.recover(tokenFor(f.actor.owner), key, 'Replay', hash(recoveryFor(f.actor.owner)), id()),
  ).rejects.toThrow('RECOVERY_INVALID');
  expect(JSON.stringify(await f.repository.read(f.actor.owner))).not.toContain(key);
  expect(JSON.stringify(await f.repository.read(f.actor.owner))).not.toContain(nextKey);
});

it('serializes competing recoveries and persists a short recovery attempt limit', async () => {
  const f = await fixture();
  const key = recoveryFor(f.actor.owner);
  await f.identity.setRecovery(f.actor, hash(key));
  const outcomes = await Promise.allSettled(
    [0, 1].map(() =>
      f.identity.recover(tokenFor(f.actor.owner), key, 'Recovered', hash(recoveryFor(f.actor.owner)), id()),
    ),
  );
  expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
  const badKey = recoveryFor(f.actor.owner);
  for (let index = 0; index < 10; index++)
    await f.identity
      .recover(tokenFor(f.actor.owner), badKey, 'Bad', hash(recoveryFor(f.actor.owner)), id())
      .catch(() => {});
  await expect(
    f.identity.recover(tokenFor(f.actor.owner), badKey, 'Bad', hash(recoveryFor(f.actor.owner)), id()),
  ).rejects.toThrow('IDENTITY_RATE_LIMIT');
  f.time(f.now() + 60001);
  await expect(
    f.identity.recover(tokenFor(f.actor.owner), badKey, 'Bad', hash(recoveryFor(f.actor.owner)), id()),
  ).rejects.toThrow('RECOVERY_INVALID');
});

it('reopens encrypted device records and never restores a revoked first credential', async () => {
  const parent = path.resolve('.work');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(path.join(parent, 'identity-test-'));
  const cipher = new DataCipher(randomBytes(32));
  try {
    const repository = new FileRepository(directory, cipher);
    const f = await fixture(repository);
    const paired = await f.pair();
    await f.identity.revoke(paired.actor, f.actor.deviceId!);
    await repository.close();
    const bytes = await readFile(path.join(directory, `${f.actor.owner}.json`), 'utf8');
    expect(bytes).not.toContain('PRIVATE ACCOUNT ORIGINAL');
    expect(bytes).not.toContain(paired.token);
    const reopened = new FileRepository(directory, cipher);
    const identity = new IdentityService(reopened);
    expect((await identity.authenticate(paired.token)).owner).toBe(f.actor.owner);
    await expect(identity.authenticate(f.token)).rejects.toThrow('DEVICE_UNAUTHORIZED');
    await reopened.close();
  } finally {
    if (path.dirname(path.resolve(directory)) !== parent) throw new Error('Unsafe test cleanup path');
    await rm(directory, { recursive: true, force: true });
  }
});

it('uses monotonic recovery revisions when competing changes have the same clock timestamp', async () => {
  const f = await fixture();
  const initial = await f.identity.account(f.actor);
  const first = hash(recoveryFor(f.actor.owner));
  const changed = await f.identity.setRecovery(f.actor, first, initial.recoveryRevision);
  expect(changed.recoveryRevision).toBe(initial.recoveryRevision + 1);
  expect((await f.identity.setRecovery(f.actor, first, initial.recoveryRevision)).recoveryRevision).toBe(
    changed.recoveryRevision,
  );
  await expect(
    f.identity.setRecovery(f.actor, hash(recoveryFor(f.actor.owner)), initial.recoveryRevision),
  ).rejects.toThrow('RECOVERY_CHANGED');
});

it('retains the approved receipt after invitation cleanup so delayed activation or cancellation remains possible', async () => {
  const f = await fixture();
  const paired = await f.pair();
  f.time(f.now() + 25 * 3600000);
  await f.identity.invite(f.actor);
  expect((await f.identity.account(f.actor)).pairings.some((item) => item.id === paired.invite.id)).toBe(
    false,
  );
  expect(
    (
      await f.identity.requestPairing(
        paired.token,
        paired.invite.code,
        paired.pending.requestId,
        'Second device',
      )
    ).status,
  ).toBe('approved');
  const state = await f.identity.account(paired.actor);
  expect(JSON.stringify(state)).not.toContain('codeHash');
  expect(JSON.stringify(state)).not.toContain('tokenHash');
  await f.identity.cancelRequest(paired.token, paired.invite.code, paired.pending.requestId);
  await expect(f.identity.authenticate(paired.token)).rejects.toThrow('DEVICE_UNAUTHORIZED');
  expect(
    (await f.identity.pairingStatus(paired.token, paired.invite.code, paired.pending.requestId)).status,
  ).toBe('rejected');
});

it('can require an enrolled device before accepting bearer access', async () => {
  const repository = new MemoryRepository();
  const identity = new IdentityService(repository);
  const token = randomBytes(36).toString('hex');
  const anonymous = await identity.authenticate(token);
  const app = createApp(
    new DraftService(repository, {
      baseUrl: '',
      apiKey: '',
      model: '',
      inputPriceMicros: 0,
      outputPriceMicros: 0,
    }),
    vi.fn(async () => {}),
    undefined,
    '',
    {},
    true,
  );
  const denied = await app.request('/v1/evidence', { headers: { Authorization: `Bearer ${token}` } });
  expect(denied.status).toBe(401);
  expect(await denied.json()).toEqual({ error: 'ACCOUNT_NOT_ENABLED' });
  await identity.enroll(anonymous, 'First device');
  const allowed = await app.request('/v1/evidence', { headers: { Authorization: `Bearer ${token}` } });
  expect(allowed.status).toBe(200);
});
