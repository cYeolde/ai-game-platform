import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { publishInput } from '../../../packages/contracts/src/create.js';
import { issuePreview, readPreviewKey } from '../../../packages/platform/src/preview.js';
import { protectMutation, requireUser } from './auth.js';
import { RequestError } from './request-errors.js';

const versionIds = z.object({ gameId: z.uuid(), versionId: z.uuid() });
const missing = () => new RequestError(404, 'VERSION_NOT_FOUND', '找不到可访问的游戏版本。');
const unavailable = () => new RequestError(409, 'VERSION_UNAVAILABLE', '该版本当前不可用。');

export function registerGameMutations(api: FastifyInstance, database: Pool, web: string, runtime: string) {
  const previewKey = readPreviewKey();
  api.get('/api/games/:gameId/versions/:versionId/preview', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(database, request);
    const ids = versionIds.safeParse(request.params);
    if (!ids.success) throw missing();
    const { rows: [version] } = await database.query<{ game_id: string; id: string; status: string }>(`
      SELECT v.game_id, v.id, v.status FROM games g JOIN game_versions v ON v.game_id = g.id
       WHERE g.id = $1 AND v.id = $2 AND g.author_id = $3
    `, [ids.data.gameId, ids.data.versionId, user.id]);
    if (!version) throw missing();
    if (version.status !== 'ready') throw unavailable();
    if (!previewKey) throw new RequestError(503, 'PREVIEW_UNAVAILABLE', '预览服务尚未配置。');
    return issuePreview(previewKey, runtime, version.game_id, version.id);
  });

  api.post('/api/games/:gameId/publish', { bodyLimit: 2048 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    protectMutation(request, web);
    const user = await requireUser(database, request);
    const params = versionIds.pick({ gameId: true }).safeParse(request.params);
    const input = publishInput.safeParse(request.body);
    if (!params.success) throw missing();
    if (!input.success) throw new RequestError(400, 'INVALID_PUBLISH', '请选择有效的待发布版本。');
    const { gameId } = params.data;
    const { versionId } = input.data;
    const connection = await database.connect();
    try {
      await connection.query('BEGIN');
      const { rows: [game] } = await connection.query<{
        id: string; slug: string; published_at: Date | null; published_version_id: string | null;
      }>(`
        SELECT id, slug, published_at, published_version_id FROM games WHERE id = $1 AND author_id = $2 FOR UPDATE
      `, [gameId, user.id]);
      if (!game) throw missing();
      const { rows: [version] } = await connection.query<{ id: string; status: string }>(
        'SELECT id, status FROM game_versions WHERE game_id = $1 AND id = $2', [game.id, versionId],
      );
      if (!version) throw missing();
      if (version.status !== 'ready') throw unavailable();
      if (game.published_version_id && game.published_version_id !== version.id) {
        throw new RequestError(409, 'VERSION_CONFLICT', '此游戏已经发布了另一版本。');
      }
      let publishedAt = game.published_at;
      if (!publishedAt) {
        const { rows: [updated] } = await connection.query<{ published_at: Date }>(`
          UPDATE games SET published_version_id = $2, published_at = clock_timestamp()
           WHERE id = $1 RETURNING published_at
        `, [game.id, version.id]);
        if (!updated) throw new Error('Publish update returned no game');
        publishedAt = updated.published_at;
      }
      await connection.query('COMMIT');
      return { gameId: game.id, versionId: version.id, slug: game.slug, publishedAt: publishedAt.toISOString() };
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
  });
}
