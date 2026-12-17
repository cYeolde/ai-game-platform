import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { discoverFilterQuery, escapeLikePattern, interactionKind } from '../../../packages/contracts/src/discovery.js';
import { gameIdSchema } from '../../../packages/contracts/src/play.js';
import { publishedGameColumns, publishedGameJoins, publicVersion, toGameCard } from '../../../packages/platform/src/published.js';
import type { PublishedGame } from '../../../packages/platform/src/published.js';
import { protectMutation, requireUser } from './auth.js';
import { invalidPage, pageQuery, pageRows, readCursor } from './pagination.js';
import { RequestError } from './request-errors.js';

const tables = { like: 'game_likes', bookmark: 'game_bookmarks' } as const;
const discoverQuery = pageQuery.merge(discoverFilterQuery);
const idsQuery = z.object({
  gameIds: z.string().max(1109).transform((ids) => ids.split(',')).pipe(z.array(gameIdSchema).min(1).max(30)),
});
const paramsSchema = z.object({ gameId: gameIdSchema });

export function registerDiscovery(api: FastifyInstance, database: Pool, web: string, runtime: string) {
  async function readAvailableTags() {
    const { rows } = await database.query<{ tag: string }>(`
      SELECT tag
        FROM games g
        JOIN game_versions v ON v.game_id = g.id AND v.id = g.published_version_id
        CROSS JOIN LATERAL unnest(v.tags) AS tag
       WHERE ${publicVersion} AND g.published_version_id IS NOT NULL
       GROUP BY tag
       ORDER BY count(*) DESC, tag ASC
       LIMIT 8
    `);
    return rows.map((row) => row.tag);
  }

  async function readPage(query: unknown, userId?: string) {
    let limit = 12;
    let cursorRaw: string | undefined;
    let search: string | undefined;
    let tag: string | undefined;
    if (userId) {
      const parsed = pageQuery.safeParse(query);
      if (!parsed.success) throw invalidPage();
      limit = parsed.data.limit ?? 12;
      cursorRaw = parsed.data.cursor;
    } else {
      const parsed = discoverQuery.safeParse(query);
      if (!parsed.success) throw invalidPage();
      limit = parsed.data.limit ?? 12;
      cursorRaw = parsed.data.cursor;
      search = parsed.data.q;
      tag = parsed.data.tag;
    }
    const cursor = readCursor(cursorRaw);
    const likePattern = search ? `%${escapeLikePattern(search)}%` : null;
    const timestamp = userId ? 'b.created_at' : 'g.published_at';
    const params: unknown[] = [cursor?.at ?? null, cursor?.id ?? null, limit + 1];
    let filterSql = '';
    if (userId) {
      params.push(userId);
    } else {
      params.push(tag ?? null, likePattern);
      filterSql = `
        AND ($4::text IS NULL OR $4 = ANY(v.tags))
        AND ($5::text IS NULL OR v.title ILIKE $5 ESCAPE '\\' OR v.description ILIKE $5 ESCAPE '\\'
             OR u.display_name ILIKE $5 ESCAPE '\\'
             OR EXISTS (SELECT 1 FROM unnest(v.tags) AS t WHERE t ILIKE $5 ESCAPE '\\'))`;
    }
    const [result, availableTags] = await Promise.all([
      database.query<PublishedGame & { cursor_at: string }>(`
        SELECT ${publishedGameColumns},
               to_char(${timestamp} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
        ${publishedGameJoins}
        ${userId ? 'JOIN game_bookmarks b ON b.game_id = g.id AND b.user_id = $4' : ''}
        WHERE ${publicVersion} AND g.published_version_id IS NOT NULL
          AND ($1::timestamptz IS NULL OR (${timestamp}, g.id) < ($1, $2::uuid))
          ${filterSql}
        ORDER BY ${timestamp} DESC, g.id DESC LIMIT $3
      `, params),
      userId ? Promise.resolve(undefined) : readAvailableTags(),
    ]);
    const page = pageRows(result.rows, limit);
    return {
      items: page.items.map((row) => toGameCard(row, runtime)),
      nextCursor: page.nextCursor,
      ...(availableTags !== undefined ? { availableTags } : {}),
    };
  }

  api.get('/api/discover', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return readPage(request.query);
  });

  api.get('/api/me/bookmarks', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(database, request);
    return readPage(request.query, user.id);
  });

  api.get('/api/me/game-interactions', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(database, request);
    const query = idsQuery.safeParse(request.query);
    if (!query.success) throw new RequestError(400, 'INVALID_GAME_IDS', '作品标识无效。');
    const { rows } = await database.query(`
      SELECT g.id AS "gameId", l.game_id IS NOT NULL AS liked, b.game_id IS NOT NULL AS bookmarked
        FROM games g
        JOIN game_versions v ON v.game_id = g.id AND v.id = g.published_version_id
        LEFT JOIN game_likes l ON l.game_id = g.id AND l.user_id = $1
        LEFT JOIN game_bookmarks b ON b.game_id = g.id AND b.user_id = $1
       WHERE g.id = ANY($2::uuid[]) AND ${publicVersion}
    `, [user.id, query.data.gameIds]);
    return rows;
  });

  for (const kind of interactionKind.options) {
    for (const method of ['PUT', 'DELETE'] as const) {
      api.route({
        method, url: '/api/games/:gameId/' + kind, bodyLimit: 512,
        handler: async (request, reply) => {
          reply.header('Cache-Control', 'no-store');
          protectMutation(request, web);
          const user = await requireUser(database, request);
          const params = paramsSchema.safeParse(request.params);
          if (!params.success) return reply.callNotFound();
          const table = tables[kind];
          const mutation = method === 'PUT'
            ? `INSERT INTO ${table} (user_id, game_id) SELECT $1, id FROM visible ON CONFLICT DO NOTHING`
            : `DELETE FROM ${table} t USING visible WHERE t.user_id = $1 AND t.game_id = visible.id`;
          const { rowCount } = await database.query(`
            WITH visible AS MATERIALIZED (
              SELECT g.id FROM games g
              JOIN game_versions v ON v.game_id = g.id AND v.id = g.published_version_id
              WHERE g.id = $2 AND ${publicVersion}
              FOR SHARE OF g
            ), changed AS (${mutation})
            SELECT id FROM visible
          `, [user.id, params.data.gameId]);
          if (!rowCount) return reply.callNotFound();
          return reply.code(204).send();
        },
      });
    }
  }
}
