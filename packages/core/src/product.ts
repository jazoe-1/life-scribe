import { z } from 'zod';

const id = z.string().min(1).max(100);
const isoTime = z.iso.datetime({ offset: true });

export const packagingKindSchema = z.enum(['film', 'documentary', 'anime']);
export type PackagingKind = z.infer<typeof packagingKindSchema>;

export const packagingOptionSchema = z.object({
  id,
  kind: packagingKindSchema,
  label: z.string().min(1).max(40),
  narrative: z.string().max(200),
  visualStyle: z.string().max(200),
  rhythm: z.string().max(200),
});
export type PackagingOption = z.infer<typeof packagingOptionSchema>;

export const defaultPackagingOptions: PackagingOption[] = [
  {
    id: 'film',
    kind: 'film',
    label: '电影感',
    narrative: '用镜头感记录正在发生的生活。',
    visualStyle: '低饱和、宽画幅、留白',
    rhythm: '短句与场景切换',
  },
  {
    id: 'documentary',
    kind: 'documentary',
    label: '纪录片',
    narrative: '保留证据与细节，让事实自己说话。',
    visualStyle: '自然光、原色、时间标记',
    rhythm: '克制、连续、可追溯',
  },
  {
    id: 'anime',
    kind: 'anime',
    label: '番剧',
    narrative: '把日常写成一集正在连载的故事。',
    visualStyle: '明亮色块、章节卡、动势',
    rhythm: '片段、转场、下一集预告',
  },
];

export const packagingProfileSchema = z.object({
  selectedId: z.string().min(1).default('film'),
  locked: z.boolean().default(false),
  aiRecommendationEnabled: z.boolean().default(true),
  explorationRatio: z.number().min(0).max(0.2).default(0.1),
  options: z.array(packagingOptionSchema).min(1).default(defaultPackagingOptions),
  lastReason: z.string().max(500).optional(),
  updatedAt: isoTime.optional(),
});
export type PackagingProfile = z.infer<typeof packagingProfileSchema>;

export const preferenceSignalSchema = z.object({
  id,
  kind: z.enum(['open', 'reread', 'share', 'skip', 'switch-packaging', 'time', 'topic']),
  value: z.string().max(500),
  createdAt: isoTime,
});
export type PreferenceSignal = z.infer<typeof preferenceSignalSchema>;

export const preferenceProfileSchema = z.object({
  enabled: z.boolean().default(true),
  signals: z.array(preferenceSignalSchema).max(1000).default([]),
  updatedAt: isoTime.optional(),
});
export type PreferenceProfile = z.infer<typeof preferenceProfileSchema>;

export const promptRunSchema = z.object({
  id,
  templateId: z.string().min(1).max(100),
  templateVersion: z.string().min(1).max(100),
  intent: z.string().max(500),
  packagingId: z.string().min(1).max(100).optional(),
  slots: z.record(z.string(), z.string().max(5000)).default({}),
  safetyRules: z.array(z.string().max(300)).default([]),
  dependencies: z.array(z.string().max(200)).default([]),
  compiledPrompt: z.string().max(12000).default(''),
  createdAt: isoTime,
});
export type PromptRun = z.infer<typeof promptRunSchema>;

export const promptCompileRequestSchema = z.object({
  templateId: z.string().min(1).max(100).default('diary'),
  templateVersion: z.string().min(1).max(100).default('1'),
  intent: z.string().min(1).max(500),
  packagingId: z.string().min(1).max(100).optional(),
  slots: z.record(z.string(), z.string().max(5000)).default({}),
  personalizationEnabled: z.boolean().default(true),
});
export type PromptCompileRequest = z.infer<typeof promptCompileRequestSchema>;

export const promptCompileResultSchema = z.object({
  templateId: z.string().min(1).max(100),
  templateVersion: z.string().min(1).max(100),
  prompt: z.string().min(1).max(12000),
  safetyRules: z.array(z.string().max(300)),
  dependencies: z.array(z.string().max(200)),
});
export type PromptCompileResult = z.infer<typeof promptCompileResultSchema>;

const promptSafetyRules = [
  '只使用已提供的事实和用户明确授权的记忆，不把推测写成事实。',
  '保留原始证据、来源和用户锁定内容，不覆盖原始记录。',
  '不得输出隐私、凭据、联系方式或可识别的第三方信息。',
];

/** Compile a deterministic prompt so a run can be inspected and replayed offline. */
export function compilePrompt(
  request: z.input<typeof promptCompileRequestSchema>,
  packaging?: Pick<PackagingOption, 'id' | 'label' | 'narrative' | 'visualStyle' | 'rhythm'>,
  memories: Pick<MemoryItem, 'key' | 'value'>[] = [],
): PromptCompileResult {
  const parsed = promptCompileRequestSchema.parse(request);
  const slots = Object.entries(parsed.slots).sort(([a], [b]) => a.localeCompare(b));
  const dependencies = [
    `template:${parsed.templateId}@${parsed.templateVersion}`,
    ...(packaging ? [`packaging:${packaging.id}`] : []),
    ...(parsed.personalizationEnabled && memories.length ? ['memory:confirmed'] : []),
    ...slots.map(([key]) => `slot:${key}`),
  ];
  const lines = [
    `模板 ${parsed.templateId}@${parsed.templateVersion}`,
    `任务：${parsed.intent.trim()}`,
    packaging
      ? `讲法：${packaging.label}；叙事：${packaging.narrative}；视觉：${packaging.visualStyle}；节奏：${packaging.rhythm}`
      : '讲法：使用默认事实整理，保持原始语气。',
    parsed.personalizationEnabled && memories.length
      ? `已确认偏好：${memories.map((item) => `${item.key}=${item.value}`).join('；')}`
      : '个性化：关闭；仅使用当前输入和原始证据。',
    ...slots.map(([key, value]) => `插槽 ${key}：${value}`),
    `安全约束：${promptSafetyRules.join('；')}`,
  ];
  return promptCompileResultSchema.parse({
    templateId: parsed.templateId,
    templateVersion: parsed.templateVersion,
    prompt: lines.join('\n'),
    safetyRules: promptSafetyRules,
    dependencies,
  });
}

export const memoryItemSchema = z.object({
  id,
  category: z.enum(['fact', 'preference', 'language', 'relationship', 'event', 'feedback']),
  key: z.string().min(1).max(100),
  value: z.string().min(1).max(2000),
  sourceIds: z.array(id).max(30).default([]),
  confidence: z.number().min(0).max(1).default(1),
  userConfirmed: z.boolean().default(false),
  createdAt: isoTime,
  updatedAt: isoTime,
});
export type MemoryItem = z.infer<typeof memoryItemSchema>;

export const assistantMessageSchema = z.object({
  id,
  role: z.enum(['user', 'assistant', 'tool']),
  text: z.string().max(12000),
  tool: z.string().max(100).optional(),
  /** Stable correlation id for rendering a tool card and issuing an undo. */
  toolCallId: id.optional(),
  toolStatus: z.enum(['preview', 'applied', 'rejected', 'failed']).optional(),
  action: z.string().max(40).optional(),
  reversible: z.boolean().default(false),
  createdAt: isoTime,
});
export type AssistantMessage = z.infer<typeof assistantMessageSchema>;

/** The auditable result of an assistant action request. Mutating actions must
 * be previewed first and only become `applied` after explicit confirmation. */
export const assistantToolResultSchema = z.object({
  toolCallId: id,
  action: z.string().max(40),
  tool: z.string().max(100),
  status: z.enum(['preview', 'applied', 'rejected', 'failed']),
  reversible: z.boolean().default(false),
  summary: z.string().max(12000),
  undoToken: id.optional(),
});
export type AssistantToolResult = z.infer<typeof assistantToolResultSchema>;

export const assistantActionSchema = z.enum([
  'chat',
  'generate',
  'rewrite',
  'package',
  'find',
  'remember',
  'share',
  'settings',
]);
export type AssistantAction = z.infer<typeof assistantActionSchema>;

export const assistantThreadSchema = z.object({
  id,
  messages: z.array(assistantMessageSchema).max(500).default([]),
  updatedAt: isoTime,
});
export type AssistantThread = z.infer<typeof assistantThreadSchema>;

export const sealedPageSchema = z.object({
  id,
  text: z.string().min(1).max(20000),
  openAt: isoTime,
  status: z.enum(['sealed', 'unlocked', 'opened']).default('sealed'),
  createdAt: isoTime,
  openedAt: isoTime.optional(),
});
export type SealedPage = z.infer<typeof sealedPageSchema>;

export const notificationScheduleSchema = z.object({
  enabled: z.boolean().default(false),
  onlyWhenContent: z.boolean().default(true),
  revealTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('22:30'),
  quietStart: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('23:30'),
  quietEnd: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('08:00'),
  weeklyReviewWeekday: z.number().int().min(0).max(6).default(0),
  weeklyReviewEnabled: z.boolean().default(true),
  letterReminders: z.boolean().default(true),
  soundAndVibration: z.boolean().default(false),
});
export type NotificationSchedule = z.infer<typeof notificationScheduleSchema>;

export const bookStatsPreferenceSchema = z.object({
  show: z.boolean().default(true),
});
export type BookStatsPreference = z.infer<typeof bookStatsPreferenceSchema>;

export const consentRecordSchema = z.object({
  localPersonalization: z.boolean().default(true),
  delegatedDecisions: z.boolean().default(true),
  anonymousImprovement: z.boolean().default(false),
  crossDeviceSync: z.boolean().default(false),
  updatedAt: isoTime.optional(),
});
export type ConsentRecord = z.infer<typeof consentRecordSchema>;

/**
 * Controls where automation sits on the spectrum from fully manual to
 * delegated. Keeping this separate from consent makes the user's choice
 * explicit per capability and gives the assistant a stable policy to inspect.
 */
export const delegationSettingSchema = z.object({
  generation: z.enum(['manual', 'suggest', 'delegate']).default('manual'),
  packaging: z.enum(['manual', 'suggest', 'delegate']).default('suggest'),
  sharing: z.enum(['manual', 'suggest', 'delegate']).default('manual'),
  reminders: z.enum(['manual', 'suggest', 'delegate']).default('manual'),
  updatedAt: isoTime.optional(),
});
export type DelegationSetting = z.infer<typeof delegationSettingSchema>;

export const openingStateSchema = z.object({
  pageId: id.optional(),
  quote: z.string().max(1000).optional(),
  quoteSource: z.enum(['user', 'public-domain', 'licensed', 'ai']).optional(),
  refreshedAt: isoTime.optional(),
  weeklyLimit: z.number().int().min(1).max(7).default(1),
  weeklyShown: z
    .array(
      z.object({
        week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        pageIds: z.array(id).max(7),
      }),
    )
    .max(52)
    .default([]),
  savedPageIds: z.array(id).max(100).default([]),
  ignoredPageIds: z.array(id).max(100).default([]),
});
export type OpeningState = z.infer<typeof openingStateSchema>;

export const defaultPackagingProfile = (): PackagingProfile => packagingProfileSchema.parse({});
export const defaultPreferenceProfile = (): PreferenceProfile => preferenceProfileSchema.parse({});
export const defaultNotificationSchedule = (): NotificationSchedule => notificationScheduleSchema.parse({});
export const defaultConsentRecord = (): ConsentRecord => consentRecordSchema.parse({});
export const defaultDelegationSetting = (): DelegationSetting => delegationSettingSchema.parse({});
export const defaultBookStatsPreference = (): BookStatsPreference => bookStatsPreferenceSchema.parse({});

export function recommendPackaging(
  profile: PackagingProfile,
  signals: PreferenceSignal[],
): { kind: PackagingKind; reason: string } {
  if (!profile.aiRecommendationEnabled)
    return {
      kind: profile.options.find((item) => item.id === profile.selectedId)?.kind ?? 'film',
      reason: '已关闭个性化推荐，保持当前讲法。',
    };
  const counts = new Map<PackagingKind, number>(profile.options.map((item) => [item.kind, 0]));
  for (const signal of signals)
    if (signal.kind === 'switch-packaging' && counts.has(signal.value as PackagingKind))
      counts.set(signal.value as PackagingKind, (counts.get(signal.value as PackagingKind) ?? 0) + 1);
  const current = profile.options.find((item) => item.id === profile.selectedId)?.kind ?? 'film';
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!best || best[1] === 0) return { kind: current, reason: '还没有足够的本机偏好信号，保持当前讲法。' };
  return {
    kind: best[0],
    reason: best[0] === current ? '最近的本机选择仍然偏好当前讲法。' : '根据最近的本机选择，推荐这一种讲法。',
  };
}
