import { z } from 'zod';
import {
  deviceAccountSchema,
  deviceLabelSchema,
  deviceTokenSchema,
  pairingCodeSchema,
  pairingInvitationSchema,
  pairingStatusSchema,
  recoveryKeySchema,
  trustedIdentityService,
  type DeviceAccount,
  type Library,
} from '@life/core';
import { checksumText, newId, type Vault } from '@life/platform';

type Secrets = { name: string; value: string | null }[];
type Host = {
  vault: Vault;
  snapshot(): Library;
  refreshFromVault(): Promise<void>;
  update(change: (library: Library) => Library, secrets?: Secrets): Promise<void>;
  request<T>(path: string, options?: RequestInit, serviceUrl?: string): Promise<T>;
};
const basePending = { serviceUrl: z.string(), label: deviceLabelSchema, createdAt: z.iso.datetime() };
const pendingSchema = z.discriminatedUnion('kind', [
  z.object({
    ...basePending,
    kind: z.literal('pairing'),
    token: deviceTokenSchema,
    code: pairingCodeSchema,
    requestId: z.string().regex(/^[a-f0-9]{32}$/),
    status: pairingStatusSchema.optional(),
  }),
  z.object({
    ...basePending,
    kind: z.literal('recovery'),
    token: deviceTokenSchema,
    key: recoveryKeySchema,
    nextKey: recoveryKeySchema,
    operationId: z.string().regex(/^[a-f0-9]{32}$/),
    submittedAt: z.iso.datetime().optional(),
  }),
  z.object({
    ...basePending,
    kind: z.literal('recovery-key'),
    operationId: z.string().regex(/^[a-f0-9]{32}$/),
    key: recoveryKeySchema,
    owner: z.string(),
    deviceId: z.string(),
    expectedRevision: z.number().int().nonnegative(),
    submittedAt: z.iso.datetime().optional(),
  }),
]);
type Pending = z.infer<typeof pendingSchema>;
export type PendingDeviceOperation =
  | {
      kind: 'pairing';
      serviceUrl: string;
      label: string;
      verificationCode?: string;
      status?: string;
      expiresAt?: string;
    }
  | {
      kind: 'recovery' | 'recovery-key';
      serviceUrl: string;
      label: string;
      recoveryKey: string;
      submitted: boolean;
    };
export class DeviceConnectionError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
function fail(code: string): never {
  throw new DeviceConnectionError(code);
}
const id = () => newId().replace(/-/g, '');
const token = (owner: string) => `lsd1.${owner}.${id()}.${id()}${id()}`;
const recovery = (owner: string) => `lsr1.${owner}.${id()}${id()}`;
export const connectionTokenKey = async (serviceUrl: string) =>
  `connection-token-${await checksumText(serviceUrl.replace(/\/$/, ''))}`;
export class DeviceConnections {
  constructor(private readonly host: Host) {}
  private service() {
    if (this.host.snapshot().settings.mode !== 'platform') fail('IDENTITY_PLATFORM_REQUIRED');
    try {
      return trustedIdentityService(this.host.snapshot().settings.apiUrl);
    } catch {
      return fail('IDENTITY_SECURE_CONNECTION_REQUIRED');
    }
  }
  private async key(serviceUrl: string) {
    return `identity-pending-${await checksumText(serviceUrl)}`;
  }
  private async load(serviceUrl = this.service()): Promise<Pending | undefined> {
    const raw = await this.host.vault.getSecret(await this.key(serviceUrl));
    return raw ? pendingSchema.parse(JSON.parse(raw)) : undefined;
  }
  private assertJoinable(library: Library, owner: string) {
    if (
      library.deviceConnections.length &&
      library.deviceConnections.every(
        (item) => item.serviceUrl === library.settings.apiUrl.replace(/\/$/, '') && item.owner === owner,
      )
    )
      return;
    if (
      library.evidence.length ||
      library.captureDrafts.length ||
      library.jobs.length ||
      library.jobTombstones.length ||
      library.tombstones.length ||
      library.usage.length ||
      library.sourceDownloads.length ||
      library.sourceConflicts.length ||
      library.sourceReplicas.length ||
      library.sourceOutbox.length ||
      library.bookInbox.length ||
      library.bookOutbox.length ||
      library.bookLinks.length ||
      library.deviceConnections.length ||
      library.billingReviewOutbox.length ||
      library.billingLedgers.some(
        (item) =>
          item.records.length || Object.values(item.months).some((month) => month.reserved || month.spent),
      )
    )
      fail('IDENTITY_REQUIRES_FRESH_BOOK');
  }
  private async store(pending: Pending, starting = false): Promise<void> {
    const key = await this.key(pending.serviceUrl);
    await this.host.update(
      (library) => {
        if (
          library.settings.apiUrl.replace(/\/$/, '') !== pending.serviceUrl ||
          library.settings.mode !== 'platform'
        )
          fail('SERVICE_CHANGED');
        const operationId = pending.kind === 'pairing' ? pending.requestId : pending.operationId;
        if (library.identityJoin && library.identityJoin.operationId !== operationId)
          fail('IDENTITY_JOIN_PENDING');
        if (pending.kind !== 'recovery-key') this.assertJoinable(library, pending.token.split('.')[1]!);
        return {
          ...library,
          identityJoin: {
            serviceUrl: pending.serviceUrl,
            operationId,
            kind: pending.kind,
            createdAt: pending.createdAt,
          },
          ...(starting
            ? {
                automationStatus: undefined,
                sourceSyncStatus: undefined,
                sourcePeers: [],
                bookOutbox: library.bookOutbox.map((item) =>
                  ['queued', 'uploading'].includes(item.status)
                    ? { ...item, status: 'cancelled' as const }
                    : item,
                ),
                sourceOutbox: library.sourceOutbox.map((item) =>
                  ['queued', 'uploading'].includes(item.status)
                    ? { ...item, status: 'cancelled' as const }
                    : item,
                ),
                settings: {
                  ...library.settings,
                  aiPaused: true,
                  automation: false,
                  automationGrant: undefined,
                  sourceSyncPaused: true,
                  sourceSyncGrant: undefined,
                },
              }
            : {}),
        };
      },
      [{ name: key, value: JSON.stringify(pending) }],
    );
  }
  async pending(): Promise<PendingDeviceOperation | undefined> {
    const pending = await this.load();
    if (!pending) return;
    return pending.kind === 'pairing'
      ? {
          kind: pending.kind,
          serviceUrl: pending.serviceUrl,
          label: pending.label,
          verificationCode: pending.status?.verificationCode,
          status: pending.status?.status,
          expiresAt: pending.status?.expiresAt,
        }
      : {
          kind: pending.kind,
          serviceUrl: pending.serviceUrl,
          label: pending.label,
          recoveryKey: pending.kind === 'recovery' ? pending.nextKey : pending.key,
          submitted: !!pending.submittedAt,
        };
  }
  async account(): Promise<DeviceAccount> {
    return deviceAccountSchema.parse(await this.host.request('/v1/account', {}, this.service()));
  }
  private connection(library: Library, account: DeviceAccount, serviceUrl: string): Library {
    if (library.settings.apiUrl.replace(/\/$/, '') !== serviceUrl || library.settings.mode !== 'platform')
      fail('SERVICE_CHANGED');
    const device = account.devices.find((item) => item.id === account.currentDeviceId);
    if (!account.enabled || !device || device.revokedAt) fail('DEVICE_UNAUTHORIZED');
    return {
      ...library,
      deviceConnections: [
        ...library.deviceConnections.filter((item) => item.serviceUrl !== serviceUrl),
        {
          serviceUrl,
          owner: account.owner,
          deviceId: device.id,
          label: device.label,
          connectedAt: new Date().toISOString(),
        },
      ],
    };
  }
  async enroll(label: string): Promise<DeviceAccount> {
    const serviceUrl = this.service();
    if (this.host.snapshot().identityJoin) fail('IDENTITY_JOIN_PENDING');
    const account = deviceAccountSchema.parse(
      await this.host.request(
        '/v1/account',
        { method: 'POST', body: JSON.stringify({ label: deviceLabelSchema.parse(label) }) },
        serviceUrl,
      ),
    );
    await this.host.update((library) => this.connection(library, account, serviceUrl));
    return account;
  }
  async rename(label: string): Promise<DeviceAccount> {
    const serviceUrl = this.service();
    const account = deviceAccountSchema.parse(
      await this.host.request(
        '/v1/account/device',
        { method: 'PATCH', body: JSON.stringify({ label: deviceLabelSchema.parse(label) }) },
        serviceUrl,
      ),
    );
    await this.host.update((library) => this.connection(library, account, serviceUrl));
    return account;
  }
  async renew(): Promise<DeviceAccount> {
    return deviceAccountSchema.parse(
      await this.host.request('/v1/account/renew', { method: 'POST' }, this.service()),
    );
  }
  async revoke(deviceId: string): Promise<DeviceAccount> {
    return deviceAccountSchema.parse(
      await this.host.request(
        `/v1/account/devices/${encodeURIComponent(deviceId)}`,
        { method: 'DELETE' },
        this.service(),
      ),
    );
  }
  async invite() {
    return pairingInvitationSchema.parse(
      await this.host.request('/v1/account/pairings', { method: 'POST' }, this.service()),
    );
  }
  async cancelInvite(invitationId: string): Promise<void> {
    await this.host.request(
      `/v1/account/pairings/${encodeURIComponent(invitationId)}`,
      { method: 'DELETE' },
      this.service(),
    );
  }
  async decide(
    invitationId: string,
    requestId: string,
    verificationCode: string,
    approve: boolean,
  ): Promise<DeviceAccount> {
    return deviceAccountSchema.parse(
      await this.host.request(
        `/v1/account/pairings/${encodeURIComponent(invitationId)}/decision`,
        { method: 'POST', body: JSON.stringify({ requestId, approve, verificationCode }) },
        this.service(),
      ),
    );
  }
  async beginPairing(codeInput: string, label: string): Promise<void> {
    await this.host.refreshFromVault();
    const serviceUrl = this.service();
    if (await this.load(serviceUrl)) fail('IDENTITY_JOIN_PENDING');
    const code = pairingCodeSchema.parse(codeInput);
    const owner = code.split('.')[1]!;
    this.assertJoinable(this.host.snapshot(), owner);
    const pending: Pending = {
      kind: 'pairing',
      code,
      token: token(owner),
      requestId: id(),
      serviceUrl,
      label: deviceLabelSchema.parse(label),
      createdAt: new Date().toISOString(),
    };
    await this.store(pending, true);
    await this.checkPairing();
  }
  async checkPairing(): Promise<void> {
    const pending = await this.load();
    if (pending?.kind !== 'pairing') fail('PAIRING_INVALID');
    const status = pairingStatusSchema.parse(
      await this.host.request(
        '/auth/pairings/request',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${pending.token}` },
          body: JSON.stringify({ code: pending.code, requestId: pending.requestId, label: pending.label }),
        },
        pending.serviceUrl,
      ),
    );
    if (
      status.owner !== pending.token.split('.')[1] ||
      status.deviceId !== pending.token.split('.')[2] ||
      status.requestId !== pending.requestId
    )
      fail('PAIRING_INVALID');
    await this.store({ ...pending, status });
    if (status.status === 'approved') {
      const account = deviceAccountSchema.parse(
        await this.host.request(
          '/v1/account',
          { headers: { Authorization: `Bearer ${pending.token}` } },
          pending.serviceUrl,
        ),
      );
      await this.activate(pending, account);
    }
  }
  private async activate(
    pending: Exclude<Pending, { kind: 'recovery-key' }>,
    account: DeviceAccount,
  ): Promise<void> {
    if (
      account.owner !== pending.token.split('.')[1] ||
      account.currentDeviceId !== pending.token.split('.')[2]
    )
      fail('DEVICE_UNAUTHORIZED');
    const key = await this.key(pending.serviceUrl);
    const credentialKey = await connectionTokenKey(pending.serviceUrl);
    await this.host.update(
      (library) => {
        this.assertJoinable(library, account.owner);
        const operationId = pending.kind === 'pairing' ? pending.requestId : pending.operationId;
        if (library.identityJoin?.operationId !== operationId || this.service() !== pending.serviceUrl)
          fail('IDENTITY_JOIN_PENDING');
        return {
          ...this.connection(library, account, pending.serviceUrl),
          identityJoin: undefined,
          sourcePeers: [],
          sourceRemoteDeletes: library.deviceConnections.some(
            (item) => item.serviceUrl === pending.serviceUrl && item.owner === account.owner,
          )
            ? library.sourceRemoteDeletes
            : [],
          settings: {
            ...library.settings,
            aiPaused: true,
            automation: false,
            automationGrant: undefined,
            sourceSyncPaused: true,
            sourceSyncGrant: undefined,
          },
        };
      },
      [
        { name: credentialKey, value: pending.token },
        { name: key, value: null },
      ],
    );
  }
  async prepareRecoveryKey(): Promise<void> {
    const serviceUrl = this.service();
    if (await this.load(serviceUrl)) fail('IDENTITY_JOIN_PENDING');
    const account = await this.account();
    const device = account.devices.find((item) => item.id === account.currentDeviceId);
    if (!account.enabled || !device) fail('ACCOUNT_NOT_ENABLED');
    await this.store({
      kind: 'recovery-key',
      operationId: id(),
      serviceUrl,
      label: device.label,
      key: recovery(account.owner),
      owner: account.owner,
      deviceId: device.id,
      expectedRevision: account.recoveryRevision,
      createdAt: new Date().toISOString(),
    });
  }
  async enableRecoveryKey(): Promise<void> {
    const pending = await this.load();
    if (pending?.kind !== 'recovery-key') fail('RECOVERY_INVALID');
    try {
      const account = await this.account();
      if (account.owner !== pending.owner || account.currentDeviceId !== pending.deviceId)
        fail('SERVICE_CHANGED');
      await this.store({ ...pending, submittedAt: pending.submittedAt ?? new Date().toISOString() });
      await this.host.request(
        '/v1/account/recovery',
        {
          method: 'PUT',
          body: JSON.stringify({
            recoveryHash: await checksumText(pending.key),
            expectedRevision: pending.expectedRevision,
          }),
        },
        pending.serviceUrl,
      );
      await this.host.update(
        (library) => {
          if (library.identityJoin?.operationId !== pending.operationId) fail('RECOVERY_CHANGED');
          return { ...library, identityJoin: undefined };
        },
        [{ name: await this.key(pending.serviceUrl), value: null }],
      );
    } catch (error) {
      await this.resetRejected(pending, error);
    }
  }
  private async resetRejected(
    pending: Extract<Pending, { submittedAt?: string }>,
    error: unknown,
  ): Promise<never> {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (
      [
        'RECOVERY_INVALID',
        'IDENTITY_RATE_LIMIT',
        'DEVICE_UNAUTHORIZED',
        'RECOVERY_CHANGED',
        'DEVICE_LIMIT',
        'INVALID_INPUT',
      ].includes(code)
    )
      await this.store({ ...pending, submittedAt: undefined }).catch(() => {});
    throw error;
  }
  async prepareRecovery(keyInput: string, label: string): Promise<void> {
    await this.host.refreshFromVault();
    const serviceUrl = this.service();
    if (await this.load(serviceUrl)) fail('IDENTITY_JOIN_PENDING');
    const key = recoveryKeySchema.parse(keyInput);
    const owner = key.split('.')[1]!;
    this.assertJoinable(this.host.snapshot(), owner);
    await this.store(
      {
        kind: 'recovery',
        serviceUrl,
        label: deviceLabelSchema.parse(label),
        key,
        nextKey: recovery(owner),
        token: token(owner),
        operationId: id(),
        createdAt: new Date().toISOString(),
      },
      true,
    );
  }
  async finishRecovery(): Promise<void> {
    const pending = await this.load();
    if (pending?.kind !== 'recovery') fail('RECOVERY_INVALID');
    try {
      await this.store({ ...pending, submittedAt: pending.submittedAt ?? new Date().toISOString() });
      const account = deviceAccountSchema.parse(
        await this.host.request(
          '/auth/recovery',
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${pending.token}` },
            body: JSON.stringify({
              key: pending.key,
              label: pending.label,
              operationId: pending.operationId,
              nextRecoveryHash: await checksumText(pending.nextKey),
            }),
          },
          pending.serviceUrl,
        ),
      );
      await this.activate(pending, account);
    } catch (error) {
      await this.resetRejected(pending, error);
    }
  }
  async cancelPending(): Promise<void> {
    const pending = await this.load();
    if (!pending) return;
    if (pending.kind === 'pairing')
      await this.host.request(
        '/auth/pairings/cancel',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${pending.token}` },
          body: JSON.stringify({ code: pending.code, requestId: pending.requestId }),
        },
        pending.serviceUrl,
      );
    else if (pending.submittedAt) fail('RECOVERY_IN_PROGRESS');
    const operationId = pending.kind === 'pairing' ? pending.requestId : pending.operationId;
    await this.host.update(
      (library) => ({
        ...library,
        ...(library.identityJoin?.operationId === operationId ? { identityJoin: undefined } : {}),
      }),
      [{ name: await this.key(pending.serviceUrl), value: null }],
    );
  }
}
