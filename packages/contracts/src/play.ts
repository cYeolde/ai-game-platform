import { z } from 'zod';
import { themeColorSchema } from './generation.js';

export const gameIdSchema = z.uuid();
export const slugSchema = z.string().max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const packagePathSchema = z.string().max(240).regex(
  /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/,
);

export function versionPrefix(gameId: string, versionId: string) {
  return `games/${gameId}/versions/${versionId}/`;
}

export function previewPrefix(token: string, gameId: string, versionId: string) {
  return 'preview/' + token + '/' + versionPrefix(gameId, versionId);
}

export const previewTokenPattern = /^[1-9][0-9]{8,11}\.[a-f0-9]{32}\.[A-Za-z0-9_-]{43}$/;

export function readPreviewToken(pathname: string) {
  const [, route, token] = pathname.split('/', 4);
  return route === 'preview' && token && previewTokenPattern.test(token) ? token : undefined;
}

export function isPackageFile(path: string) {
  return /^(?:manifest\.json|index\.html|runtime-shell\.js|game\.js|runtime\.css|cover\.(?:png|jpe?g|webp|svg)|assets\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp))$/.test(path);
}

export function objectContentType(path: string) {
  switch (path.split('.').at(-1)) {
    case 'html': return 'text/html; charset=utf-8';
    case 'json': return 'application/json; charset=utf-8';
    case 'css': return 'text/css; charset=utf-8';
    case 'js': return 'text/javascript; charset=utf-8';
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'webp': return 'image/webp';
    case 'svg': return 'image/svg+xml';
  }
}

const identifier = z.string().min(1).max(100);
export const manifestSchema = z.strictObject({
  protocolVersion: z.literal(1),
  gameId: gameIdSchema,
  versionId: gameIdSchema,
  entry: z.literal('index.html'),
  title: z.string().min(1).max(120),
  instructions: z.string().min(1).max(1000),
  cover: packagePathSchema,
  assetDrawConfirmation: z.literal(true).optional(),
  assets: z.record(identifier, z.strictObject({
    path: packagePathSchema,
    mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  })),
});
export type GameManifest = z.infer<typeof manifestSchema>;

export const remixedFromSchema = z.strictObject({
  slug: slugSchema,
  title: z.string(),
  author: z.string(),
});
export type RemixedFrom = z.infer<typeof remixedFromSchema>;

export const gameCardSchema = z.strictObject({
  id: gameIdSchema,
  versionId: gameIdSchema,
  slug: slugSchema,
  title: z.string(),
  description: z.string(),
  tags: z.array(z.string()),
  author: z.string(),
  publishedAt: z.iso.datetime(),
  themeColor: themeColorSchema,
  coverUrl: z.url({ protocol: /^https?$/ }),
  createSample: z.literal(true).optional(),
  playCount: z.int().nonnegative(),
  likeCount: z.int().nonnegative(),
  remixedFrom: remixedFromSchema.optional(),
});
export type GameCard = z.infer<typeof gameCardSchema>;

export const gameDetailSchema = gameCardSchema.extend({
  instructions: z.string(),
  manifestUrl: z.url({ protocol: /^https?$/ }),
});

const session = z.uuid();
export const runtimeMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready'), session }),
  z.strictObject({ type: z.literal('asset-drawn'), session }),
  z.strictObject({ type: z.literal('runtime-error'), session }),
  z.strictObject({
    type: z.literal('game-over'),
    session,
    outcome: z.enum(['win', 'lose']),
    score: z.number().optional(),
    reason: z.string().max(160).optional(),
  }),
]);
export type RuntimeMessage = z.infer<typeof runtimeMessageSchema>;

export const playLoadErrorCodeSchema = z.enum([
  'MANIFEST_NOT_FOUND', 'MANIFEST_UNAVAILABLE', 'MANIFEST_INVALID', 'START_TIMEOUT', 'RUNTIME_ERROR',
]);
export type PlayLoadErrorCode = z.infer<typeof playLoadErrorCodeSchema>;

const playEventTarget = { playSessionId: session, gameId: gameIdSchema, versionId: gameIdSchema };
export const playEventSchema = z.discriminatedUnion('eventType', [
  z.strictObject({ ...playEventTarget, eventType: z.literal('load_start') }),
  z.strictObject({ ...playEventTarget, eventType: z.literal('load_ready'), durationMs: z.int().min(0).max(120_000) }),
  z.strictObject({ ...playEventTarget, eventType: z.literal('load_error'), errorCode: playLoadErrorCodeSchema }),
  z.strictObject({ ...playEventTarget, eventType: z.literal('game_over') }),
]);
export type PlayEvent = z.infer<typeof playEventSchema>;
