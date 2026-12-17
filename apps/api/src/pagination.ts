import { z } from 'zod';
import { RequestError } from './request-errors.js';

const cursorData = z.strictObject({
  at: z.iso.datetime().refine((value) => !value.startsWith('0000-')),
  id: z.uuid(),
});
export type PageCursor = z.infer<typeof cursorData>;
export const pageQuery = z.object({
  cursor: z.string().max(200).regex(/^[A-Za-z0-9_-]+$/).optional(),
  limit: z.string().regex(/^[1-9][0-9]?$/).transform(Number).pipe(z.number().max(30)).optional(),
});

export function invalidPage() {
  return new RequestError(400, 'INVALID_PAGE', '分页参数无效。');
}

export function readCursor(encoded?: string): PageCursor | null {
  if (!encoded) return null;
  try {
    return cursorData.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')));
  } catch {
    throw invalidPage();
  }
}

export function pageRows<T extends { cursor_at: string; id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: last && rows.length > limit
      ? Buffer.from(JSON.stringify({ at: last.cursor_at, id: last.id })).toString('base64url')
      : null,
  };
}
