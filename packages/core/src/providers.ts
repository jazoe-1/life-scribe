import { z } from 'zod';

export const providerPolicySchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  region: z.string().trim().min(1).max(200).optional(),
  retention: z.string().trim().min(1).max(1500).optional(),
  downstream: z.string().trim().min(1).max(1000).optional(),
  privacyUrl: z.string().url().max(2000).optional(),
});
export type ProviderPolicy = z.infer<typeof providerPolicySchema>;
export const modelDisclosureSchema = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  routes: z
    .array(
      z.object({
        role: z.enum(['text', 'vision', 'asr', 'image']),
        configured: z.boolean(),
        endpointOrigin: z.string().max(300),
        model: z.string().max(300),
        purpose: z.string().max(500),
        policy: providerPolicySchema,
      }),
    )
    .max(4),
});
export type ModelDisclosure = z.infer<typeof modelDisclosureSchema>;
