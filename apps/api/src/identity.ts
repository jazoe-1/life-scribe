import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  deviceIdSchema,
  deviceLabelSchema,
  deviceTokenSchema,
  pairingCodeSchema,
  recoveryKeySchema,
  type DeviceAccount,
  type PairedDevice,
  type PairingStatus,
} from '@life/core';
import type { Repository, Tenant } from './repository';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const identifier = () => randomBytes(16).toString('hex');
const nowIso = (time: number) => new Date(time).toISOString();
const DEVICE_LIFETIME = 90 * 86400000;
const INVITE_LIFETIME = 10 * 60000;
const sameHash = (a: string, b: string) =>
  /^[a-f0-9]{64}$/.test(a) &&
  /^[a-f0-9]{64}$/.test(b) &&
  timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
export type DeviceIdentity = { owner: string; deviceId?: string; tokenHash: string };
type StoredDevice = PairedDevice & {
  tokenHash: string;
  kind: 'legacy' | 'device';
  pairing?: { invitationId: string; requestId: string; codeHash: string; expiresAt: string };
};
type StoredRequest = {
  id: string;
  deviceId: string;
  label: string;
  tokenHash: string;
  verificationCode: string;
  createdAt: string;
  status: 'pending' | 'approved' | 'rejected';
};
type StoredPairing = {
  id: string;
  issuerDeviceId: string;
  secretHash: string;
  createdAt: string;
  expiresAt: string;
  consumedAt?: string;
  revokedAt?: string;
  requests: StoredRequest[];
};
export type StoredIdentity = {
  devices: StoredDevice[];
  pairings: StoredPairing[];
  recoveryHash?: string;
  recoveryUpdatedAt?: string;
  recoveryRevision?: number;
  recoveryFailures?: { start: number; count: number };
  lastRecovery?: { id: string; deviceId: string; tokenHash: string; inputHash: string };
};
export class IdentityError extends Error {
  constructor(
    readonly code: string,
    readonly status: 401 | 409 | 429 = 409,
  ) {
    super(code);
  }
}
const unauthorized = () => new IdentityError('DEVICE_UNAUTHORIZED', 401);
function parseToken(token: string): DeviceIdentity & { deviceId: string } {
  if (!deviceTokenSchema.safeParse(token).success) throw unauthorized();
  const [, owner, deviceId] = token.split('.');
  return { owner: owner!, deviceId: deviceId!, tokenHash: hash(token) };
}
function live(device: StoredDevice | undefined, time: number): device is StoredDevice {
  return !!device && !device.revokedAt && Date.parse(device.expiresAt) > time;
}
function deviceFor(identity: StoredIdentity, actor: DeviceIdentity, time: number): StoredDevice {
  const device = identity.devices.find(
    (item) => item.id === actor.deviceId && sameHash(item.tokenHash, actor.tokenHash),
  );
  if (!live(device, time)) throw unauthorized();
  return device;
}
function publicAccount(owner: string, identity?: StoredIdentity, currentDeviceId?: string): DeviceAccount {
  return {
    enabled: !!identity,
    owner,
    currentDeviceId,
    devices:
      identity?.devices.map(({ id, label, createdAt, expiresAt, revokedAt }) => ({
        id,
        label,
        createdAt,
        expiresAt,
        revokedAt,
      })) ?? [],
    pairings:
      identity?.pairings.map(({ secretHash: _secret, requests, ...item }) => ({
        ...item,
        requests: requests.map(({ tokenHash: _hash, ...request }) => request),
      })) ?? [],
    recoveryUpdatedAt: identity?.recoveryUpdatedAt,
    recoveryRevision: identity?.recoveryRevision ?? 0,
  };
}
export class IdentityService {
  constructor(
    readonly repository: Repository,
    readonly time: () => number = Date.now,
  ) {}
  async authenticate(token: string): Promise<DeviceIdentity> {
    if (token.startsWith('lsd1.')) {
      const actor = parseToken(token);
      const identity = (await this.repository.read(actor.owner)).identity;
      if (!identity) throw unauthorized();
      deviceFor(identity, actor, this.time());
      return actor;
    }
    if (!/^[a-zA-Z0-9-]{64,128}$/.test(token)) throw unauthorized();
    const tokenHash = hash(token);
    const identity = (await this.repository.read(tokenHash)).identity;
    if (!identity) return { owner: tokenHash, tokenHash };
    const device = identity.devices.find(
      (item) => item.kind === 'legacy' && sameHash(item.tokenHash, tokenHash),
    );
    if (!live(device, this.time())) throw unauthorized();
    return { owner: tokenHash, tokenHash, deviceId: device.id };
  }
  async account(actor: DeviceIdentity): Promise<DeviceAccount> {
    const identity = (await this.repository.read(actor.owner)).identity;
    if (identity) deviceFor(identity, actor, this.time());
    return publicAccount(actor.owner, identity, actor.deviceId);
  }
  async enroll(actor: DeviceIdentity, label: string): Promise<DeviceAccount> {
    const parsed = deviceLabelSchema.parse(label);
    return this.repository.mutate(actor.owner, (tenant) => {
      if (!tenant.identity) {
        if (actor.deviceId || actor.owner !== actor.tokenHash) throw unauthorized();
        tenant.identity = {
          devices: [
            {
              id: identifier(),
              label: parsed,
              tokenHash: actor.tokenHash,
              kind: 'legacy',
              createdAt: nowIso(this.time()),
              expiresAt: nowIso(this.time() + DEVICE_LIFETIME),
            },
          ],
          pairings: [],
        };
        return publicAccount(actor.owner, tenant.identity, tenant.identity.devices[0]!.id);
      }
      const currentActor = actor.deviceId
        ? actor
        : {
            ...actor,
            deviceId: tenant.identity.devices.find(
              (item) => item.kind === 'legacy' && sameHash(item.tokenHash, actor.tokenHash),
            )?.id,
          };
      const device = deviceFor(tenant.identity, currentActor, this.time());
      return publicAccount(actor.owner, tenant.identity, device.id);
    });
  }
  private mutate<T>(
    actor: DeviceIdentity,
    action: (identity: StoredIdentity, tenant: Tenant) => T,
  ): Promise<T> {
    return this.repository.mutate(actor.owner, (tenant) => {
      if (!tenant.identity) throw new IdentityError('ACCOUNT_NOT_ENABLED');
      deviceFor(tenant.identity, actor, this.time());
      return action(tenant.identity, tenant);
    });
  }
  async rename(actor: DeviceIdentity, label: string): Promise<DeviceAccount> {
    const parsed = deviceLabelSchema.parse(label);
    return this.mutate(actor, (identity) => {
      deviceFor(identity, actor, this.time()).label = parsed;
      return publicAccount(actor.owner, identity, actor.deviceId);
    });
  }
  async renew(actor: DeviceIdentity): Promise<DeviceAccount> {
    return this.mutate(actor, (identity) => {
      deviceFor(identity, actor, this.time()).expiresAt = nowIso(this.time() + DEVICE_LIFETIME);
      return publicAccount(actor.owner, identity, actor.deviceId);
    });
  }
  async revoke(actor: DeviceIdentity, deviceId: string): Promise<DeviceAccount> {
    deviceIdSchema.parse(deviceId);
    if (deviceId === actor.deviceId) throw new IdentityError('CANNOT_REVOKE_CURRENT_DEVICE');
    return this.mutate(actor, (identity) => {
      const device = identity.devices.find((item) => item.id === deviceId);
      if (!device) throw new IdentityError('DEVICE_NOT_FOUND');
      device.revokedAt ??= nowIso(this.time());
      for (const pairing of identity.pairings)
        if (pairing.issuerDeviceId === deviceId) pairing.revokedAt ??= nowIso(this.time());
      return publicAccount(actor.owner, identity, actor.deviceId);
    });
  }
  async invite(actor: DeviceIdentity) {
    const id = identifier();
    const code = `lsi1.${actor.owner}.${id}.${randomBytes(32).toString('hex')}`;
    const expiresAt = nowIso(this.time() + INVITE_LIFETIME);
    await this.mutate(actor, (identity) => {
      identity.pairings = identity.pairings.filter(
        (item) => Date.parse(item.expiresAt) > this.time() - 86400000,
      );
      if (
        identity.pairings.length >= 32 ||
        identity.pairings.filter(
          (item) => !item.consumedAt && !item.revokedAt && Date.parse(item.expiresAt) > this.time(),
        ).length >= 3
      )
        throw new IdentityError('PAIRING_LIMIT');
      identity.pairings.push({
        id,
        secretHash: hash(code),
        issuerDeviceId: actor.deviceId!,
        createdAt: nowIso(this.time()),
        expiresAt,
        requests: [],
      });
    });
    return { id, code, expiresAt };
  }
  async cancelInvite(actor: DeviceIdentity, id: string): Promise<void> {
    deviceIdSchema.parse(id);
    await this.mutate(actor, (identity) => {
      const pairing = identity.pairings.find((item) => item.id === id);
      if (!pairing) throw new IdentityError('PAIRING_INVALID');
      pairing.revokedAt ??= nowIso(this.time());
    });
  }
  private pairing(identity: StoredIdentity | undefined, code: string): StoredPairing {
    const [, , id] = pairingCodeSchema.parse(code).split('.');
    const pairing = identity?.pairings.find((item) => item.id === id);
    if (!pairing || !sameHash(pairing.secretHash, hash(code))) throw new IdentityError('PAIRING_INVALID');
    return pairing;
  }
  private available(identity: StoredIdentity, pairing: StoredPairing): void {
    if (
      pairing.revokedAt ||
      pairing.consumedAt ||
      Date.parse(pairing.expiresAt) <= this.time() ||
      !live(
        identity.devices.find((item) => item.id === pairing.issuerDeviceId),
        this.time(),
      )
    )
      throw new IdentityError('PAIRING_INVALID');
  }
  private approvedReceipt(
    identity: StoredIdentity | undefined,
    actor: DeviceIdentity,
    code: string,
    requestId: string,
  ): PairingStatus | undefined {
    const device = identity?.devices.find(
      (item) => item.id === actor.deviceId && sameHash(item.tokenHash, actor.tokenHash),
    );
    const receipt = device?.pairing;
    if (
      !device ||
      !receipt ||
      receipt.invitationId !== code.split('.')[2] ||
      receipt.requestId !== requestId ||
      !sameHash(receipt.codeHash, hash(code))
    )
      return;
    const verificationCode = String(
      Number.parseInt(hash(`${receipt.invitationId}/${requestId}/${actor.tokenHash}`).slice(0, 12), 16) %
        1000000,
    ).padStart(6, '0');
    return {
      owner: actor.owner,
      deviceId: device.id,
      requestId,
      verificationCode,
      expiresAt: receipt.expiresAt,
      status: live(device, this.time()) ? 'approved' : 'rejected',
    };
  }
  async requestPairing(
    token: string,
    codeInput: string,
    requestId: string,
    label: string,
  ): Promise<PairingStatus> {
    const code = pairingCodeSchema.parse(codeInput);
    const actor = parseToken(token);
    deviceIdSchema.parse(requestId);
    const name = deviceLabelSchema.parse(label);
    if (code.split('.')[1] !== actor.owner) throw new IdentityError('PAIRING_INVALID');
    await this.repository.mutate(actor.owner, (tenant) => {
      if (this.approvedReceipt(tenant.identity, actor, code, requestId)) return;
      const pairing = this.pairing(tenant.identity, code);
      const existing = pairing.requests.find((item) => item.id === requestId);
      if (existing) {
        if (
          existing.deviceId !== actor.deviceId ||
          !sameHash(existing.tokenHash, actor.tokenHash) ||
          existing.label !== name
        )
          throw new IdentityError('PAIRING_INVALID');
        return;
      }
      this.available(tenant.identity!, pairing);
      if (pairing.requests.length >= 5 || tenant.identity!.devices.some((item) => item.id === actor.deviceId))
        throw new IdentityError('PAIRING_LIMIT');
      const verificationCode = String(
        Number.parseInt(hash(`${pairing.id}/${requestId}/${actor.tokenHash}`).slice(0, 12), 16) % 1000000,
      ).padStart(6, '0');
      pairing.requests.push({
        id: requestId,
        deviceId: actor.deviceId,
        label: name,
        tokenHash: actor.tokenHash,
        verificationCode,
        createdAt: nowIso(this.time()),
        status: 'pending',
      });
    });
    return this.pairingStatus(token, code, requestId);
  }
  async pairingStatus(token: string, code: string, requestId: string): Promise<PairingStatus> {
    const actor = parseToken(token);
    deviceIdSchema.parse(requestId);
    if (pairingCodeSchema.parse(code).split('.')[1] !== actor.owner)
      throw new IdentityError('PAIRING_INVALID');
    const identity = (await this.repository.read(actor.owner)).identity;
    const approved = this.approvedReceipt(identity, actor, code, requestId);
    if (approved) return approved;
    const pairing = this.pairing(identity, code);
    const request = pairing.requests.find(
      (item) =>
        item.id === requestId &&
        item.deviceId === actor.deviceId &&
        sameHash(item.tokenHash, actor.tokenHash),
    );
    if (!request) throw new IdentityError('PAIRING_INVALID');
    let status: PairingStatus['status'] = request.status;
    if (request.status === 'approved') {
      if (
        !live(
          identity!.devices.find(
            (item) => item.id === actor.deviceId && sameHash(item.tokenHash, actor.tokenHash),
          ),
          this.time(),
        )
      )
        status = 'rejected';
    } else if (
      pairing.revokedAt ||
      Date.parse(pairing.expiresAt) <= this.time() ||
      !live(
        identity!.devices.find((item) => item.id === pairing.issuerDeviceId),
        this.time(),
      )
    )
      status = 'expired';
    return {
      owner: actor.owner,
      deviceId: actor.deviceId,
      requestId,
      status,
      verificationCode: request.verificationCode,
      expiresAt: pairing.expiresAt,
    };
  }
  async decide(
    actor: DeviceIdentity,
    pairingId: string,
    requestId: string,
    approve: boolean,
    verificationCode: string,
  ): Promise<DeviceAccount> {
    deviceIdSchema.parse(pairingId);
    deviceIdSchema.parse(requestId);
    return this.mutate(actor, (identity) => {
      const pairing = identity.pairings.find((item) => item.id === pairingId);
      const request = pairing?.requests.find((item) => item.id === requestId);
      if (!pairing || !request || pairing.issuerDeviceId !== actor.deviceId)
        throw new IdentityError('PAIRING_INVALID');
      if (request.status !== 'pending') return publicAccount(actor.owner, identity, actor.deviceId);
      this.available(identity, pairing);
      if (request.verificationCode !== verificationCode) throw new IdentityError('PAIRING_CODE_MISMATCH');
      if (!approve) request.status = 'rejected';
      else {
        if (
          identity.devices.length >= 100 ||
          identity.devices.filter((item) => live(item, this.time())).length >= 20 ||
          identity.devices.some((item) => item.id === request.deviceId)
        )
          throw new IdentityError('DEVICE_LIMIT');
        identity.devices.push({
          id: request.deviceId,
          label: request.label,
          tokenHash: request.tokenHash,
          kind: 'device',
          createdAt: nowIso(this.time()),
          expiresAt: nowIso(this.time() + DEVICE_LIFETIME),
          pairing: {
            invitationId: pairing.id,
            requestId,
            codeHash: pairing.secretHash,
            expiresAt: pairing.expiresAt,
          },
        });
        request.status = 'approved';
        pairing.consumedAt = nowIso(this.time());
        for (const other of pairing.requests) if (other.status === 'pending') other.status = 'rejected';
      }
      return publicAccount(actor.owner, identity, actor.deviceId);
    });
  }
  async setRecovery(
    actor: DeviceIdentity,
    recoveryHash: string,
    expectedRevision?: number,
  ): Promise<DeviceAccount> {
    z.string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(recoveryHash);
    return this.mutate(actor, (identity) => {
      if (identity.recoveryHash && sameHash(identity.recoveryHash, recoveryHash))
        return publicAccount(actor.owner, identity, actor.deviceId);
      if (expectedRevision !== undefined && expectedRevision !== (identity.recoveryRevision ?? 0))
        throw new IdentityError('RECOVERY_CHANGED');
      identity.recoveryHash = recoveryHash;
      identity.recoveryUpdatedAt = nowIso(this.time());
      identity.recoveryRevision = (identity.recoveryRevision ?? 0) + 1;
      identity.recoveryFailures = undefined;
      return publicAccount(actor.owner, identity, actor.deviceId);
    });
  }
  async recover(
    token: string,
    keyInput: string,
    label: string,
    nextRecoveryHash: string,
    operationId: string,
  ): Promise<DeviceAccount> {
    const actor = parseToken(token);
    const key = recoveryKeySchema.parse(keyInput);
    deviceLabelSchema.parse(label);
    deviceIdSchema.parse(operationId);
    z.string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(nextRecoveryHash);
    if (key.split('.')[1] !== actor.owner || nextRecoveryHash === hash(key))
      throw new IdentityError('RECOVERY_INVALID');
    const inputHash = hash(JSON.stringify({ label, nextRecoveryHash, operationId }));
    if (!(await this.repository.read(actor.owner)).identity) throw new IdentityError('RECOVERY_INVALID');
    const result = await this.repository.mutate(
      actor.owner,
      (tenant): { account: DeviceAccount } | { error: string } => {
        const identity = tenant.identity;
        if (!identity) return { error: 'RECOVERY_INVALID' };
        if (
          identity.lastRecovery?.id === operationId &&
          identity.lastRecovery.deviceId === actor.deviceId &&
          sameHash(identity.lastRecovery.tokenHash, actor.tokenHash) &&
          sameHash(identity.lastRecovery.inputHash, inputHash)
        ) {
          deviceFor(identity, actor, this.time());
          return { account: publicAccount(actor.owner, identity, actor.deviceId) };
        }
        const failures = identity.recoveryFailures;
        if (failures && failures.start + 60000 > this.time() && failures.count >= 10)
          return { error: 'IDENTITY_RATE_LIMIT' };
        if (!identity.recoveryHash || !sameHash(identity.recoveryHash, hash(key))) {
          identity.recoveryFailures = {
            start: failures && failures.start + 60000 > this.time() ? failures.start : this.time(),
            count: failures && failures.start + 60000 > this.time() ? failures.count + 1 : 1,
          };
          return { error: 'RECOVERY_INVALID' };
        }
        if (identity.devices.some((item) => item.id === actor.deviceId) || identity.devices.length >= 100)
          return { error: 'DEVICE_LIMIT' };
        for (const device of identity.devices) device.revokedAt ??= nowIso(this.time());
        for (const pairing of identity.pairings) pairing.revokedAt ??= nowIso(this.time());
        identity.devices.push({
          id: actor.deviceId,
          label: deviceLabelSchema.parse(label),
          tokenHash: actor.tokenHash,
          kind: 'device',
          createdAt: nowIso(this.time()),
          expiresAt: nowIso(this.time() + DEVICE_LIFETIME),
        });
        identity.recoveryHash = nextRecoveryHash;
        identity.recoveryUpdatedAt = nowIso(this.time());
        identity.recoveryRevision = (identity.recoveryRevision ?? 0) + 1;
        identity.recoveryFailures = undefined;
        identity.lastRecovery = {
          id: operationId,
          deviceId: actor.deviceId,
          tokenHash: actor.tokenHash,
          inputHash,
        };
        return { account: publicAccount(actor.owner, identity, actor.deviceId) };
      },
    );
    if ('error' in result)
      throw new IdentityError(result.error, result.error === 'IDENTITY_RATE_LIMIT' ? 429 : 409);
    return result.account;
  }
  async cancelRequest(token: string, code: string, requestId: string): Promise<void> {
    const actor = parseToken(token);
    deviceIdSchema.parse(requestId);
    if (pairingCodeSchema.parse(code).split('.')[1] !== actor.owner)
      throw new IdentityError('PAIRING_INVALID');
    await this.repository.mutate(actor.owner, (tenant) => {
      if (this.approvedReceipt(tenant.identity, actor, code, requestId)) {
        const device = tenant.identity!.devices.find((item) => item.id === actor.deviceId)!;
        device.revokedAt ??= nowIso(this.time());
        const retained = tenant
          .identity!.pairings.find((item) => item.id === code.split('.')[2])
          ?.requests.find((item) => item.id === requestId);
        if (retained) retained.status = 'rejected';
        return;
      }
      if (!tenant.identity?.pairings.some((item) => item.id === code.split('.')[2])) {
        if (tenant.identity?.devices.some((item) => item.id === actor.deviceId))
          throw new IdentityError('PAIRING_INVALID');
        return;
      }
      const pairing = this.pairing(tenant.identity, code);
      const request = pairing.requests.find((item) => item.id === requestId);
      if (!request) {
        if (tenant.identity!.devices.some((item) => item.id === actor.deviceId))
          throw new IdentityError('PAIRING_INVALID');
        return;
      }
      if (request.deviceId !== actor.deviceId || !sameHash(request.tokenHash, actor.tokenHash))
        throw new IdentityError('PAIRING_INVALID');
      request.status = 'rejected';
      const device = tenant.identity!.devices.find(
        (item) => item.id === actor.deviceId && sameHash(item.tokenHash, actor.tokenHash),
      );
      if (device) device.revokedAt ??= nowIso(this.time());
    });
  }
}
export function identityApp(service: IdentityService) {
  const app = new Hono<{ Variables: { identity: DeviceIdentity } }>();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
  });
  app.get('/account', (c) => service.account(c.get('identity')).then((value) => c.json(value)));
  app.post('/account', async (c) =>
    c.json(
      await service.enroll(
        c.get('identity'),
        z
          .object({ label: deviceLabelSchema })
          .strict()
          .parse(await c.req.json()).label,
      ),
    ),
  );
  app.patch('/account/device', async (c) =>
    c.json(
      await service.rename(
        c.get('identity'),
        z
          .object({ label: deviceLabelSchema })
          .strict()
          .parse(await c.req.json()).label,
      ),
    ),
  );
  app.post('/account/renew', async (c) => c.json(await service.renew(c.get('identity'))));
  app.delete('/account/devices/:id', async (c) =>
    c.json(await service.revoke(c.get('identity'), c.req.param('id'))),
  );
  app.post('/account/pairings', async (c) => c.json(await service.invite(c.get('identity'))));
  app.delete('/account/pairings/:id', async (c) => {
    await service.cancelInvite(c.get('identity'), c.req.param('id'));
    return c.json({ ok: true });
  });
  app.post('/account/pairings/:id/decision', async (c) => {
    const body = z
      .object({
        requestId: deviceIdSchema,
        approve: z.boolean(),
        verificationCode: z.string().regex(/^\d{6}$/),
      })
      .strict()
      .parse(await c.req.json());
    return c.json(
      await service.decide(
        c.get('identity'),
        c.req.param('id'),
        body.requestId,
        body.approve,
        body.verificationCode,
      ),
    );
  });
  app.put('/account/recovery', async (c) => {
    const body = z
      .object({
        recoveryHash: z.string().regex(/^[a-f0-9]{64}$/),
        expectedRevision: z.number().int().nonnegative(),
      })
      .strict()
      .parse(await c.req.json());
    return c.json(await service.setRecovery(c.get('identity'), body.recoveryHash, body.expectedRevision));
  });
  return app;
}
export function publicIdentityApp(service: IdentityService) {
  const app = new Hono();
  const limits = new Map<string, { count: number; start: number }>();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    c.header('Referrer-Policy', 'no-referrer');
    const token = c.req.header('Authorization')?.replace(/^Bearer /, '') ?? '';
    const actor = parseToken(token);
    const key = actor.owner;
    const current = limits.get(key);
    if (current && current.start + 60000 > service.time()) {
      if (++current.count > 120) throw new IdentityError('IDENTITY_RATE_LIMIT', 429);
    } else {
      if (limits.size >= 10000) {
        for (const [id, value] of limits) if (value.start + 60000 <= service.time()) limits.delete(id);
        if (!limits.has(key) && limits.size >= 10000) throw new IdentityError('IDENTITY_RATE_LIMIT', 429);
      }
      limits.set(key, { count: 1, start: service.time() });
    }
    await next();
  });
  const token = (c: { req: { header(name: string): string | undefined } }) =>
    c.req.header('Authorization')!.replace(/^Bearer /, '');
  app.post('/pairings/request', async (c) => {
    const body = z
      .object({ code: pairingCodeSchema, requestId: deviceIdSchema, label: deviceLabelSchema })
      .strict()
      .parse(await c.req.json());
    return c.json(await service.requestPairing(token(c), body.code, body.requestId, body.label));
  });
  app.post('/pairings/status', async (c) => {
    const body = z
      .object({ code: pairingCodeSchema, requestId: deviceIdSchema })
      .strict()
      .parse(await c.req.json());
    return c.json(await service.pairingStatus(token(c), body.code, body.requestId));
  });
  app.post('/pairings/cancel', async (c) => {
    const body = z
      .object({ code: pairingCodeSchema, requestId: deviceIdSchema })
      .strict()
      .parse(await c.req.json());
    await service.cancelRequest(token(c), body.code, body.requestId);
    return c.json({ ok: true });
  });
  app.post('/recovery', async (c) => {
    const body = z
      .object({
        key: recoveryKeySchema,
        label: deviceLabelSchema,
        nextRecoveryHash: z.string().regex(/^[a-f0-9]{64}$/),
        operationId: deviceIdSchema,
      })
      .strict()
      .parse(await c.req.json());
    return c.json(
      await service.recover(token(c), body.key, body.label, body.nextRecoveryHash, body.operationId),
    );
  });
  return app;
}
