import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { publishInput } from '../../../packages/contracts/src/create.js';
import { previewTokenPattern } from '../../../packages/contracts/src/play.js';
import { issuePreview, previewTokenHash, readPreviewKey, verifyPreview } from '../../../packages/platform/src/preview.js';
import { protectMutation, requireUser } from './auth.js';
import { RequestError } from './request-errors.js';
import { emptyDraft, matchesDraft } from './studio.js';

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
    const { token, ...preview } = issuePreview(previewKey, runtime, version.game_id, version.id);
    const grant = await database.query(`
      WITH expired AS (
        DELETE FROM preview_grants WHERE session_hash = $2 AND expires_at <= clock_timestamp()
      )
      INSERT INTO preview_grants (token_hash, session_hash, game_id, version_id, expires_at)
      SELECT $1, token_hash, $3, $4, $5 FROM sessions
       WHERE token_hash = $2 AND expires_at > clock_timestamp()
    `, [previewTokenHash(token), user.sessionHash, version.game_id, version.id, preview.expiresAt]);
    if (!grant.rowCount) throw new RequestError(401, 'AUTH_REQUIRED', '请先登录。');
    return preview;
  });

  api.post('/api/games/:gameId/versions/:versionId/preview/confirm', { bodyLimit: 512 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    protectMutation(request, web);
    const user = await requireUser(database, request);
    const ids = versionIds.safeParse(request.params);
    const proof = z.strictObject({ token: z.string().regex(previewTokenPattern) }).safeParse(request.body);
    if (!ids.success || !proof.success || !previewKey ||
        !verifyPreview(previewKey, proof.data.token, ids.data.gameId, ids.data.versionId)) throw missing();
    const { rowCount } = await database.query(`
      UPDATE preview_grants p SET confirmed_at = COALESCE(p.confirmed_at, clock_timestamp())
        FROM games g, game_versions v, sessions s
       WHERE p.token_hash = $1 AND p.session_hash = $2 AND p.game_id = $3 AND p.version_id = $4
         AND p.expires_at > clock_timestamp() AND p.entry_served_at IS NOT NULL
         AND s.token_hash = p.session_hash AND s.expires_at > clock_timestamp()
         AND g.id = p.game_id AND g.author_id = $5
         AND v.game_id = p.game_id AND v.id = p.version_id AND v.status = 'ready'
    `, [previewTokenHash(proof.data.token), user.sessionHash, ids.data.gameId, ids.data.versionId, user.id]);
    if (!rowCount) throw missing();
    return reply.code(204).send();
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
        id: string; slug: string; published_at: Date | null; published_version_id: string | null; publication_revision: number;
      }>(`
        SELECT id, slug, published_at, published_version_id, publication_revision FROM games WHERE id = $1 AND author_id = $2 FOR UPDATE
      `, [gameId, user.id]);
      if (!game) throw missing();
      const { rows: [version] } = await connection.query<{
        id: string; status: string; current_draft: boolean; mode: string | null; empty_draft: boolean;
      }>(`
        SELECT v.id, v.status, j.mode, ${matchesDraft} AS current_draft,
               (d.game_id IS NOT NULL AND btrim(d.prompt) = '' AND d.asset_id IS NULL) AS empty_draft
          FROM game_versions v
          LEFT JOIN generation_jobs j ON j.id = v.source_job_id
          LEFT JOIN game_drafts d ON d.game_id = v.game_id
         WHERE v.game_id = $1 AND v.id = $2
      `, [game.id, versionId]);
      if (!version) throw missing();
      if (version.status !== 'ready') throw unavailable();
      let publishedAt = game.published_at;
      let publicationRevision = game.publication_revision;
      if (game.published_version_id !== version.id) {
        const expected = input.data.expectedPublicationRevision;
        if ((expected !== undefined && expected !== publicationRevision) ||
            (expected === undefined && publicationRevision !== 0)) {
          throw new RequestError(409, 'PUBLICATION_CONFLICT', '线上版本已更新，请刷新版本历史。');
        }
        if (!publishedAt) {
          if (version.empty_draft) throw emptyDraft();
          if (version.mode === 'create' && !version.current_draft) {
            throw new RequestError(409, 'STALE_DRAFT_VERSION', '作品基于旧草稿。请用当前草稿重新生成后发布。');
          }
        }
        const { rowCount } = await connection.query(`
          SELECT 1 FROM preview_grants p JOIN sessions s ON s.token_hash = p.session_hash
           WHERE p.game_id = $1 AND p.version_id = $2 AND p.session_hash = $3
             AND p.confirmed_at IS NOT NULL AND p.expires_at > clock_timestamp()
             AND s.expires_at > clock_timestamp()
        `, [game.id, version.id, user.sessionHash]);
        if (!rowCount) throw new RequestError(409, 'PREVIEW_REQUIRED', '请重新完成预览后发布。');
        await connection.query(`
          UPDATE game_versions SET superseded_at = CASE WHEN id = $3 THEN clock_timestamp() END
           WHERE game_id = $1 AND id IN ($2, $3)
        `, [game.id, version.id, game.published_version_id]);
        const { rows: [updated] } = await connection.query<{ published_at: Date; publication_revision: number }>(`
          UPDATE games SET published_version_id = $2, published_at = COALESCE(published_at, clock_timestamp()),
                           publication_revision = publication_revision + 1, publication_updated_at = clock_timestamp()
           WHERE id = $1 RETURNING published_at, publication_revision
        `, [game.id, version.id]);
        if (!updated) throw new Error('Publish update returned no game');
        publishedAt = updated.published_at;
        publicationRevision = updated.publication_revision;
      }
      if (!publishedAt) throw new Error('Publication has no timestamp');
      await connection.query('COMMIT');
      return { gameId: game.id, versionId: version.id, slug: game.slug, publishedAt: publishedAt.toISOString(), publicationRevision };
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
  });
}
