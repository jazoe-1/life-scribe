import { z } from 'zod';
import { modelDisclosureSchema } from './providers';
import { dateSchema } from './dates';

const id = z.string().min(1).max(100);
const micros = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const callUsageSchema = z.object({
  stepId: z.string().min(1).max(200),
  taskType: z.enum([
    'vision',
    'asr',
    'draft',
    'verify',
    'portrait',
    'redact',
    'privacy',
    'image-prompt',
    'image',
    'image-check',
  ]),
  model: z.string().max(300),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costMicros: micros,
  estimateOnly: z.boolean().optional(),
  providerRequestId: z.string().max(200).optional(),
});
export type CallUsage = z.infer<typeof callUsageSchema>;
export const feeReviewRequestSchema = z
  .object({
    id,
    expectedRevision: z.number().int().positive(),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type FeeReviewRequest = z.infer<typeof feeReviewRequestSchema>;
export const feeReviewSchema = feeReviewRequestSchema.extend({
  revision: z.number().int().positive(),
  createdAt: z.iso.datetime(),
});
export const feeResolutionRequestSchema = z
  .object({
    id,
    expectedRevision: z.number().int().positive(),
    costMicros: micros.max(1000000000000),
    reference: z.string().trim().min(1).max(200),
    note: z.string().trim().min(1).max(500),
  })
  .strict();
export type FeeResolutionRequest = z.infer<typeof feeResolutionRequestSchema>;
export const feeResolutionSchema = feeResolutionRequestSchema.extend({
  revision: z.number().int().positive(),
  resolvedAt: z.iso.datetime(),
  actor: z.literal('platform-operator'),
});
export const feeRecordSchema = z.object({
  jobId: id,
  kind: z.enum(['diary', 'portrait', 'share', 'illustration']).optional(),
  createdAt: z.iso.datetime(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  taskStatus: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']),
  errorCode: z.string().max(100).optional(),
  lastActivityAt: z.iso.datetime().optional(),
  unconfirmedStep: z.string().max(200).optional(),
  status: z.enum(['reserved', 'estimated', 'uncertain', 'review-requested', 'confirmed', 'review-required']),
  revision: z.number().int().positive(),
  estimatedMicros: micros,
  knownUsageMicros: micros,
  recordedMicros: micros,
  heldMicros: micros,
  canResolve: z.boolean(),
  calls: z.array(callUsageSchema).max(1000),
  reviews: z.array(feeReviewSchema).max(100),
  resolutions: z.array(feeResolutionSchema).max(100),
  disclosure: modelDisclosureSchema.optional(),
});
export type FeeRecord = z.infer<typeof feeRecordSchema>;
export const budgetMonthsSchema = z.record(z.string(), z.object({ reserved: micros, spent: micros }));
export const billingPageSchema = z.object({
  version: z.number().int().nonnegative(),
  items: z.array(feeRecordSchema).max(50),
  nextCursor: z.string().max(500).optional(),
  months: budgetMonthsSchema,
});
export type BillingPage = z.infer<typeof billingPageSchema>;
export const billingFilterSchema = z
  .object({
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),
    day: dateSchema.optional(),
    kind: z.enum(['diary', 'portrait', 'share', 'illustration']).optional(),
  })
  .strict();
export type BillingFilter = z.infer<typeof billingFilterSchema>;
export const billingExportSchema = z.object({
  format: z.literal('life-scribe-fees-v1'),
  currency: z.literal('CNY'),
  generatedAt: z.iso.datetime(),
  notice: z.literal('费用估算与人工核定记录，不是付款凭证。'),
  filter: billingFilterSchema,
  version: z.number().int().nonnegative(),
  months: budgetMonthsSchema,
  records: z.array(feeRecordSchema),
});
export const billingLedgerSchema = z.object({
  version: z.number().int().nonnegative().default(0),
  serviceUrl: z.string().max(2000).optional(),
  archived: z.boolean().default(false),
  savedAt: z.iso.datetime(),
  months: budgetMonthsSchema,
  records: z.array(feeRecordSchema),
});
export const billingReviewOutboxSchema = feeReviewRequestSchema.extend({
  jobId: id,
  serviceUrl: z.string().max(2000).optional(),
  archived: z.boolean().default(false),
  createdAt: z.iso.datetime(),
  errorCode: z.string().max(100).optional(),
});
