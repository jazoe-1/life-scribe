import { z } from 'zod';

export const identityOwnerSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const deviceIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
export const deviceLabelSchema = z.string().trim().min(1).max(60);
export const deviceTokenSchema = z.string().regex(/^lsd1\.[a-f0-9]{64}\.[a-f0-9]{32}\.[a-f0-9]{64}$/);
export const pairingCodeSchema = z
  .string()
  .trim()
  .regex(/^lsi1\.[a-f0-9]{64}\.[a-f0-9]{32}\.[a-f0-9]{64}$/);
export const recoveryKeySchema = z
  .string()
  .trim()
  .regex(/^lsr1\.[a-f0-9]{64}\.[a-f0-9]{64}$/);
export const pairedDeviceSchema = z.object({
  id: deviceIdSchema,
  label: deviceLabelSchema,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().optional(),
});
export const pairingRequestSchema = z.object({
  id: deviceIdSchema,
  deviceId: deviceIdSchema,
  label: deviceLabelSchema,
  verificationCode: z.string().regex(/^\d{6}$/),
  createdAt: z.iso.datetime(),
  status: z.enum(['pending', 'approved', 'rejected']),
});
export const devicePairingSchema = z.object({
  id: deviceIdSchema,
  issuerDeviceId: deviceIdSchema,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  consumedAt: z.iso.datetime().optional(),
  revokedAt: z.iso.datetime().optional(),
  requests: z.array(pairingRequestSchema),
});
export const deviceAccountSchema = z.object({
  enabled: z.boolean(),
  owner: identityOwnerSchema,
  currentDeviceId: deviceIdSchema.optional(),
  devices: z.array(pairedDeviceSchema),
  pairings: z.array(devicePairingSchema),
  recoveryUpdatedAt: z.iso.datetime().optional(),
  recoveryRevision: z.number().int().nonnegative().default(0),
});
export type DeviceAccount = z.infer<typeof deviceAccountSchema>;
export type PairedDevice = z.infer<typeof pairedDeviceSchema>;
export const pairingStatusSchema = z.object({
  owner: identityOwnerSchema,
  deviceId: deviceIdSchema,
  requestId: deviceIdSchema,
  status: z.enum(['pending', 'approved', 'rejected', 'expired']),
  verificationCode: z.string().regex(/^\d{6}$/),
  expiresAt: z.iso.datetime(),
});
export type PairingStatus = z.infer<typeof pairingStatusSchema>;
export const pairingInvitationSchema = z.object({
  id: deviceIdSchema,
  code: pairingCodeSchema,
  expiresAt: z.iso.datetime(),
});
export const deviceConnectionSchema = z.object({
  serviceUrl: z.string().min(1).max(2000),
  owner: identityOwnerSchema,
  deviceId: deviceIdSchema,
  label: deviceLabelSchema,
  connectedAt: z.iso.datetime(),
});

export function trustedIdentityService(value: string): string {
  const url = new URL(value.replace(/\/$/, ''));
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw new Error('IDENTITY_SECURE_CONNECTION_REQUIRED');
  return value.replace(/\/$/, '');
}
