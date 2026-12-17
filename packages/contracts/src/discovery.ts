import { z } from 'zod';
import { gameCardSchema, gameIdSchema } from './play.js';

export const gamePage = z.strictObject({
  items: z.array(gameCardSchema),
  nextCursor: z.string().nullable(),
});
export type GamePage = z.infer<typeof gamePage>;

export const interactionKind = z.enum(['like', 'bookmark']);
export type InteractionKind = z.infer<typeof interactionKind>;
export const interactionState = z.strictObject({ gameId: gameIdSchema, liked: z.boolean(), bookmarked: z.boolean() });
export type InteractionState = z.infer<typeof interactionState>;
