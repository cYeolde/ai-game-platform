import { z } from 'zod';
import { designSchema, generationMode } from './generation.js';

import { gameCardSchema, gameIdSchema, slugSchema } from './play.js';

export const emptyDraftMessage = '请填写游戏创意或上传一张图片。';

export const draftRevision = z.int().min(1).max(2_147_483_647);
export const draftInput = z.strictObject({
  prompt: z.string().trim().max(4000).refine((text) => !text.includes('\0') && !/[\uD800-\uDFFF]/u.test(text)),
  assetId: z.uuid().nullable().default(null),
});
export const draftUpdate = draftInput.extend({ revision: draftRevision });
export const draftReference = z.strictObject({ gameId: gameIdSchema, revision: draftRevision });
const jobSummary = z.strictObject({
  jobId: z.uuid(),
  status: z.enum(['pending', 'running', 'succeeded', 'failed']),
  availability: z.enum(['ready', 'revoked']).nullable(),
});
export const savedDraft = draftUpdate.extend({
  gameId: gameIdSchema,
  updatedAt: z.iso.datetime(),
});
export const draftResponse = savedDraft.extend({
  latestJob: jobSummary.nullable(),
  publishedSlug: slugSchema.nullable(),
});
export type Draft = z.infer<typeof draftResponse>;

export const worksTab = z.enum(['drafts', 'published']);
export const workPage = z.strictObject({
  items: z.array(z.strictObject({
    gameId: gameIdSchema, slug: slugSchema, title: z.string(), updatedAt: z.iso.datetime(), latestJob: jobSummary.nullable(),
    assetId: z.uuid().nullable(),
    coverUrl: gameCardSchema.shape.coverUrl.nullable(),
  })),
  nextCursor: z.string().nullable(),
});

export const versionHistory = z.object({
  items: z.array(z.object({
    versionId: z.uuid(), versionNumber: z.int().positive(), parentVersionId: z.uuid().nullable(),
    sourceJobId: z.uuid().nullable(), status: z.enum(['ready', 'revoked']), title: z.string(),
    design: designSchema.nullable(), changeSummary: z.string().nullable(), createdAt: z.iso.datetime(),
    hasAsset: z.boolean().default(false),
    assetId: z.uuid().nullable().default(null),
  })),
  nextCursor: z.string().nullable(),
  publishedVersionId: z.uuid().nullable(),
  publicationRevision: z.int().nonnegative(),
  publishedSlug: slugSchema.nullable(),
});
export const jobHistory = z.object({
  items: z.array(z.object({
    jobId: z.uuid(), mode: generationMode, instruction: z.string(), baseVersionId: z.uuid().nullable(),
    resultVersionId: z.uuid().nullable(), retryOfJobId: z.uuid().nullable(), changeSummary: z.string().nullable(),
    status: z.enum(['pending', 'running', 'succeeded', 'failed']), createdAt: z.iso.datetime(),
  })),
  nextCursor: z.string().nullable(),
});
