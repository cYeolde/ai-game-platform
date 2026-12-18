import { z } from 'zod';
import { generationMode, designSchema } from './generation.js';
import { slugSchema } from './play.js';

export const maxImageBytes = 5 * 1024 * 1024;
export const maxImageSide = 4096;
export const imageMediaTypes = ['image/png', 'image/jpeg', 'image/webp'] as const;

const validText = (text: string) => !text.includes('\0') && !/[\uD800-\uDFFF]/u.test(text);

export const normalizedEmailInput = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const verificationCodeInput = z.string().trim().regex(/^[0-9]{6}$/);

export const loginInput = z.object({
  email: normalizedEmailInput,
  password: z.string().min(1).max(128).refine(validText),
}).strict();

export const emailCodeRequestInput = z.object({
  email: normalizedEmailInput,
}).strict();

export const emailCodeResponse = z.strictObject({
  email: z.string(),
  expiresInSeconds: z.number().int().positive(),
  cooldownSeconds: z.number().int().positive(),
});

export const registerInput = loginInput.extend({
  displayName: z.string().trim().min(1).max(40).refine(validText),
  password: z.string().min(8).max(128).refine(validText),
  verificationCode: verificationCodeInput,
});

export const sessionResponse = z.object({
  user: z.object({ id: z.uuid(), email: z.string(), displayName: z.string() }).nullable(),
});

const safeReturnPathPattern = /^\/(?:discover|play\/[a-z0-9]+(?:-[a-z0-9]+)*|me\/(?:bookmarks|account)|create|studio(?:\/works|\/drafts\/[0-9a-fA-F-]{36}|\/remix\/[a-z0-9]+(?:-[a-z0-9]+)*)?)?(?:\?[a-zA-Z0-9_=&%+.-]{0,240})?$/;

export function sanitizeReturnPath(candidate: unknown, fallback = '/studio') {
  if (typeof candidate !== 'string') return fallback;
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.includes('\\')) return fallback;
  return safeReturnPathPattern.test(candidate) ? candidate : fallback;
}

export const oauthProviderSchema = z.enum(['github', 'google']);
export type OAuthProvider = z.infer<typeof oauthProviderSchema>;

export const oauthProvidersResponse = z.strictObject({
  github: z.strictObject({ enabled: z.boolean() }),
  google: z.strictObject({ enabled: z.boolean() }),
  emailVerification: z.strictObject({ enabled: z.boolean() }),
});
export type OAuthProviders = z.infer<typeof oauthProvidersResponse>;

export const oauthAccountSchema = z.strictObject({
  provider: oauthProviderSchema,
  providerLogin: z.string().nullable(),
  providerEmail: z.string().nullable(),
  connectedAt: z.iso.datetime(),
});

export const accountResponse = z.strictObject({
  user: z.strictObject({
    id: z.uuid(),
    email: z.string(),
    displayName: z.string(),
    hasPassword: z.boolean(),
    emailVerified: z.boolean(),
  }),
  oauthAccounts: z.array(oauthAccountSchema),
  providers: oauthProvidersResponse,
});
export type AccountInfo = z.infer<typeof accountResponse>;

export const oauthLinkStartInput = z.strictObject({
  password: z.string().min(1).max(128).refine(validText),
});
export const oauthLinkStartResponse = z.strictObject({
  authorizeUrl: z.url({ protocol: /^https?$/ }),
});
export const oauthUnlinkInput = z.strictObject({
  password: z.string().max(128).refine(validText).optional(),
});

const oauthErrorMessages: Readonly<Record<string, string>> = {
  OAUTH_NOT_CONFIGURED: '当前环境尚未配置 GitHub OAuth，请联系维护者或使用邮箱登录。',
  OAUTH_CANCELLED: '已取消 GitHub 授权，可随时重试。',
  OAUTH_STATE_INVALID: '授权状态已过期或失效，请重新发起 GitHub 登录。',
  OAUTH_PROVIDER_ERROR: '暂时无法完成 GitHub 身份校验，请稍后重试。',
  OAUTH_EMAIL_UNVERIFIED: '请在 GitHub 账号中设置并验证主邮箱后再试。',
  EMAIL_EXISTS_LINK_REQUIRED: '该邮箱已注册本地账号，请先使用邮箱密码登录，再前往「账号设置」绑定 GitHub。',
  OAUTH_ALREADY_BOUND: '该 GitHub 账号已绑定其他业务账号。',
  PROVIDER_ALREADY_LINKED: '当前账号已绑定 GitHub，请先解绑后再更换。',
};

export function oauthErrorMessage(code: string) {
  return oauthErrorMessages[code] ?? '第三方授权失败，请重试。';
}

export const jobInput = z.object({ prompt: z.string().trim().min(1).max(4000).refine(validText), assetId: z.uuid().optional() }).strict();
export const assetResponse = z.object({ assetId: z.uuid() });
export const jobAccepted = z.object({ jobId: z.uuid(), gameId: z.uuid().optional() });

const jobErrorMessages: Readonly<Record<string, string>> = {
  CONTENT_BLOCKED: '创意未通过合规检查，请修改需求后重新提交。',
  PATCH_INVALID_OUTPUT: '模型返回的改写格式无效，请重试。',
  BASE_VERSION_UNAVAILABLE: '基版已不可用，请选择其他版本。',
  BASE_READ_INTERRUPTED: '多次尝试后仍无法读取基版，请稍后重试。',
  SMOKE_UNAVAILABLE: '冒烟测试服务暂不可用，请稍后重试。',
  GENERATION_NOT_AVAILABLE: '输入检查已完成，游戏生成将在下一阶段开放。',
  ASSET_UNAVAILABLE: '任务无法读取所附图片，请重新上传后提交。',
  MODEL_NOT_CONFIGURED: '模型暂不可用，请联系维护者配置后再提交。',
  MODEL_TIMEOUT: '等待模型响应超时，请重新提交。',
  MODEL_UNAVAILABLE: '暂时无法连接模型服务，请稍后提交。',
  MODEL_HTTP_ERROR: '模型服务请求失败，请稍后提交。',
  MODEL_INCOMPLETE: '模型没有完成输出，请缩小玩法范围后重试。',
  MODEL_REFUSED: '模型无法处理这条创意，请调整内容后重试。',
  MODEL_INVALID_RESPONSE: '模型响应格式有误，请重试。',
  PLANNER_INVALID_OUTPUT: '游戏规划格式无效，请根据清晰的操作和胜负条件重新提交。',
  VALIDATION_FAILED: '脚本经两次修复仍未通过校验，请重新提交。',
  REPAIR_INTERRUPTED: '最后一次脚本修复中断，请重新提交。',
  PACKAGE_FAILED: '暂时无法构建运行包，请重新提交。',
  PACKAGE_INTEGRITY_FAILED: '运行包未通过存储完整性校验，请重新提交。',
  STORAGE_ACCESS_DENIED: '存储权限配置异常，请联系维护者。',
  ASSET_READ_INTERRUPTED: '多次尝试后仍无法读取素材存储，请稍后重新提交。',
  PACKAGE_UPLOAD_INTERRUPTED: '多次尝试后仍无法上传或回读运行包，请稍后重新提交。',
  WORKER_RETRY_EXHAUSTED: '任务多次中断，请重新提交。',
};

export function jobErrorMessage(code: string) {
  return jobErrorMessages[code] ?? '任务处理失败，请重新提交。';
}

export const publicationSchema = z.strictObject({ slug: slugSchema, publishedAt: z.iso.datetime() });
const versionIdentity = z.strictObject({ gameId: z.uuid(), versionId: z.uuid() });
export const previewResponse = versionIdentity.extend({
  manifestUrl: z.url({ protocol: /^https?$/ }), expiresAt: z.iso.datetime(),
});
export const publishInput = z.strictObject({ versionId: z.uuid(), expectedPublicationRevision: z.int().nonnegative().optional() });
export const publishResponse = versionIdentity.extend({ ...publicationSchema.shape, publicationRevision: z.int().nonnegative().optional() });

export const jobResponse = z.object({
  jobId: z.uuid(),
  gameId: z.uuid().optional(),
  mode: generationMode.optional(),
  baseVersionId: z.uuid().nullable().optional(),
  instruction: z.string().optional(),
  retryOfJobId: z.uuid().nullable().optional(),
  canRetry: z.boolean().optional(),
  planning: z.object({ decision: z.literal('allow'), design: designSchema,
    preservedRules: z.array(z.string()).optional(), changes: z.array(z.string()).optional() }).nullable().optional(),
  changeSummary: z.string().nullable().optional(),
  usage: z.object({ inputTokens: z.int().nonnegative().nullable(), outputTokens: z.int().nonnegative().nullable(),
    totalTokens: z.int().nonnegative().nullable(), modelCalls: z.int().nonnegative(),
    estimatedCostUsd: z.number().nonnegative().nullable(), estimateComplete: z.boolean() }).optional(),
  draftGameId: z.uuid().nullable().optional(),
  prompt: z.string(),
  assetId: z.uuid().nullable(),
  status: z.enum(['pending', 'running', 'succeeded', 'failed']),
  step: z.string(),
  attempts: z.number().int().nonnegative(),
  timing: z.object({ startedAt: z.iso.datetime(), totalDurationMs: z.int().nonnegative().nullable() }).optional(),
  events: z.array(z.object({
    attempt: z.number().int().positive(),
    agent: z.string(),
    step: z.string(),
    type: z.string(),
    summary: z.string(),
    durationMs: z.number().int().nonnegative().nullable(),
    at: z.iso.datetime(),
    inputTokens: z.int().nonnegative().nullable().optional(),
    outputTokens: z.int().nonnegative().nullable().optional(),
    modelName: z.string().nullable().optional(),
    diagnosticCodes: z.array(z.string()).nullable().optional(),
  })),
  result: versionIdentity.extend({
    versionNumber: z.int().positive().optional(), availability: z.enum(['ready', 'revoked']), publication: publicationSchema.nullable(), canPublish: z.boolean().optional(),
  }).nullable(),
  error: z.object({ code: z.string(), step: z.string(), message: z.string() }).nullable(),
});

export type SessionUser = NonNullable<z.infer<typeof sessionResponse>['user']>;
export type GenerationJob = z.infer<typeof jobResponse>;

const assetSelection = z.discriminatedUnion('policy', [
  z.strictObject({ policy: z.literal('inherit') }),
  z.strictObject({ policy: z.literal('remove') }),
  z.strictObject({ policy: z.literal('replace'), assetId: z.uuid() }),
]);
const revisionRequest = {
  baseVersionId: z.uuid(),
  instruction: jobInput.shape.prompt,
  asset: assetSelection.optional(),
};
export const versionJobInput = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('iterate'), gameId: z.uuid(), ...revisionRequest }),
  z.strictObject({ mode: z.literal('remix'), ...revisionRequest }),
]);
