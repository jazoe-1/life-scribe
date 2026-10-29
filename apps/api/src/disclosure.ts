import { createHash } from 'node:crypto';
import { modelDisclosureSchema, providerPolicySchema, type ModelDisclosure } from '@life/core';
import { AiError, type EstimateRequest, type ModelConfig, type Task } from '@life/ai';

function origin(value: string): string {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : '';
  } catch {
    return '';
  }
}
function policy(config: ModelConfig, role: 'text' | 'asr' | 'image') {
  const raw =
    config.providerPolicies?.[role] ??
    ((role === 'asr' && (!config.asrBaseUrl || config.asrBaseUrl === config.baseUrl)) ||
    (role === 'image' && (!config.imageBaseUrl || config.imageBaseUrl === config.baseUrl))
      ? config.providerPolicies?.text
      : undefined);
  const parsed = providerPolicySchema.parse(raw ?? {});
  if (parsed.privacyUrl) {
    const url = new URL(parsed.privacyUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      delete parsed.privacyUrl;
  }
  return parsed;
}

export function modelDisclosure(config: ModelConfig, request?: EstimateRequest): ModelDisclosure {
  const routes: ModelDisclosure['routes'] = [
    {
      role: 'text',
      configured: Boolean(config.baseUrl && config.model),
      endpointOrigin: origin(config.baseUrl),
      model: config.model,
      purpose: '整理日页、双面小传与事实复核；分享脱敏及隐私检查；显影提示词抽象化。',
      policy: policy(config, 'text'),
    },
    {
      role: 'vision',
      configured: Boolean(config.baseUrl && config.visionModel),
      endpointOrigin: origin(config.baseUrl),
      model: config.visionModel ?? '',
      purpose: '经单独授权描述原始照片中的可见内容；检查生成插画。',
      policy: policy(config, 'text'),
    },
    {
      role: 'asr',
      configured: Boolean((config.asrBaseUrl || config.baseUrl) && config.asrModel),
      endpointOrigin: origin(config.asrBaseUrl || config.baseUrl),
      model: config.asrModel ?? '',
      purpose: '经单独授权将原始录音转成文字。',
      policy: policy(config, 'asr'),
    },
    {
      role: 'image',
      configured: Boolean((config.imageBaseUrl || config.baseUrl) && config.imageModel),
      endpointOrigin: origin(config.imageBaseUrl || config.baseUrl),
      model: config.imageModel ?? '',
      purpose: '接收抽象化后的文字提示词生成非实拍插画；不接收原始照片或录音。',
      policy: policy(config, 'image'),
    },
  ];
  // Full routing participates in the revision, but URL paths, queries and credentials never leave the server.
  const revision = createHash('sha256')
    .update(
      JSON.stringify({
        routes,
        endpoints: [
          config.baseUrl,
          config.asrBaseUrl || config.baseUrl,
          config.imageBaseUrl || config.baseUrl,
        ],
        imageDownloadHosts: config.imageDownloadHosts ?? [],
      }),
    )
    .digest('hex');
  const selected = !request
    ? routes
    : routes.filter(
        (route) =>
          route.role === 'text' ||
          (route.role === 'vision' && (request.photos.length > 0 || request.purpose === 'illustration')) ||
          (route.role === 'asr' && request.audio.length > 0) ||
          (route.role === 'image' && request.purpose === 'illustration'),
      );
  const textPurposes = {
    diary: '整理本次原话与已授权的机器转写/看图文字，并独立核对事实。',
    portrait: '整理本月原话、已有机器文字与纠错限制，生成并复核双面小传。',
    'share-redact': '将选段与敏感词整理成独立脱敏副本，并检查候选隐私。',
    'share-check': '检查本次选段、最终候选与敏感词，不改写候选。',
    illustration: '将本次文字片段与隐去限制抽象成非实拍插画提示词。',
  };
  return modelDisclosureSchema.parse({
    revision,
    routes: selected.map((route) => ({
      ...route,
      purpose: !request
        ? route.purpose
        : route.role === 'text'
          ? textPurposes[request.purpose ?? 'diary']
          : route.role === 'vision'
            ? request.purpose === 'illustration'
              ? '检查生成的插画，不接收原始照片。'
              : '描述本次单独授权的原始照片中的可见内容。'
            : route.purpose,
    })),
  });
}

export function assertModelDisclosure(task: Pick<Task, 'authorizedDisclosure'>, config: ModelConfig): void {
  if (!task.authorizedDisclosure) throw new AiError('DISCLOSURE_REQUIRED');
  if (task.authorizedDisclosure !== modelDisclosure(config).revision) throw new AiError('DISCLOSURE_CHANGED');
}

export function providerPoliciesFromEnv(
  env: Record<string, string | undefined>,
): ModelConfig['providerPolicies'] {
  const read = (prefix: string) => {
    const fields = {
      name: env[`${prefix}PROVIDER_NAME`]?.trim() || undefined,
      region: env[`${prefix}DATA_REGION`]?.trim() || undefined,
      retention: env[`${prefix}DATA_RETENTION`]?.trim() || undefined,
      downstream: env[`${prefix}DOWNSTREAM_PROVIDERS`]?.trim() || undefined,
      privacyUrl: env[`${prefix}PRIVACY_URL`]?.trim() || undefined,
    };
    return Object.values(fields).some(Boolean) ? providerPolicySchema.parse(fields) : undefined;
  };
  return { text: read('AI_'), asr: read('AI_ASR_'), image: read('AI_IMAGE_') };
}
