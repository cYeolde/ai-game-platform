import { z } from 'zod';
import { gameCardSchema, gameIdSchema } from './play.js';

const validText = (text: string) => !text.includes('\0') && !/[\uD800-\uDFFF]/u.test(text);

export const discoverFilterQuery = z.object({
  q: z.string().trim().max(60).refine(validText).transform((value) => value || undefined).optional(),
  tag: z.string().trim().max(32).refine(validText).transform((value) => value || undefined).optional(),
});

export function escapeLikePattern(value: string) {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

export const gamePage = z.strictObject({
  items: z.array(gameCardSchema),
  nextCursor: z.string().nullable(),
  availableTags: z.array(z.string()).optional(),
});
export type GamePage = z.infer<typeof gamePage>;

export const interactionKind = z.enum(['like', 'bookmark']);
export type InteractionKind = z.infer<typeof interactionKind>;
export const interactionState = z.strictObject({ gameId: gameIdSchema, liked: z.boolean(), bookmarked: z.boolean() });
export type InteractionState = z.infer<typeof interactionState>;
