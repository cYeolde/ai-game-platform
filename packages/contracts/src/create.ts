import { z } from 'zod';

export const maxImageBytes = 5 * 1024 * 1024;
export const maxImageSide = 4096;
export const imageMediaTypes = ['image/png', 'image/jpeg', 'image/webp'] as const;

const validText = (text: string) => !text.includes('\0') && !/[\uD800-\uDFFF]/u.test(text);

export const loginInput = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(1).max(128).refine(validText),
}).strict();

export const registerInput = loginInput.extend({
  displayName: z.string().trim().min(1).max(40).refine(validText),
  password: z.string().min(8).max(128).refine(validText),
});

export const sessionResponse = z.object({
  user: z.object({ id: z.uuid(), email: z.string(), displayName: z.string() }).nullable(),
});

export const jobInput = z.object({ prompt: z.string().trim().min(1).max(4000).refine(validText), assetId: z.uuid().optional() }).strict();
export const assetResponse = z.object({ assetId: z.uuid() });
export const jobAccepted = z.object({ jobId: z.uuid() });

const jobErrorMessages: Readonly<Record<string, string>> = {
  GENERATION_NOT_AVAILABLE: '输入检查已完成，游戏生成将在下一阶段开放。',
  ASSET_UNAVAILABLE: '任务无法读取所附图片，请重新上传后提交。',
  WORKER_RETRY_EXHAUSTED: '任务多次中断，请重新提交。',
};

export function jobErrorMessage(code: string) {
  return jobErrorMessages[code] ?? '任务处理失败，请重新提交。';
}

export const jobResponse = z.object({
  jobId: z.uuid(),
  prompt: z.string(),
  assetId: z.uuid().nullable(),
  status: z.enum(['pending', 'running', 'succeeded', 'failed']),
  step: z.string(),
  attempts: z.number().int().nonnegative(),
  events: z.array(z.object({
    attempt: z.number().int().positive(),
    agent: z.string(),
    step: z.string(),
    type: z.string(),
    summary: z.string(),
    durationMs: z.number().int().nonnegative().nullable(),
    at: z.iso.datetime(),
  })),
  result: z.object({ gameId: z.uuid(), versionId: z.uuid() }).nullable(),
  error: z.object({ code: z.string(), step: z.string(), message: z.string() }).nullable(),
});

export type SessionUser = NonNullable<z.infer<typeof sessionResponse>['user']>;
export type GenerationJob = z.infer<typeof jobResponse>;
