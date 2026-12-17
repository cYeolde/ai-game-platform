import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { gameIdSchema } from '../../../packages/contracts/src/play.js';
import { draftInput, draftUpdate, worksTab } from '../../../packages/contracts/src/studio.js';
import type { Draft } from '../../../packages/contracts/src/studio.js';
import { protectMutation, requireUser } from './auth.js';
import { invalidPage, pageQuery, pageRows, readCursor } from './pagination.js';
import { RequestError } from './request-errors.js';

const draftParams = z.strictObject({ gameId: gameIdSchema });
const worksQuery = pageQuery.extend({ tab: worksTab.default('drafts') });
export const draftMissing = () => new RequestError(404, 'DRAFT_NOT_FOUND', '找不到这个草稿。');
export const draftConflict = () => new RequestError(409, 'DRAFT_CONFLICT', '草稿已有更新，请读取最新修订。');
export const assetMissing = () => new RequestError(404, 'ASSET_NOT_FOUND', '找不到可使用的素材。');
export const matchesDraft = `(d.game_id IS NULL OR COALESCE(j.draft_revision = d.revision,
  d.revision = 1 AND j.prompt = d.prompt AND j.asset_id IS NOT DISTINCT FROM d.asset_id, false))`;

export async function lockDraftGame(connection: PoolClient, gameId: string, userId: string) {
  const { rows: [game] } = await connection.query<{ published_version_id: string | null }>(`
    SELECT published_version_id FROM games WHERE id = $1 AND author_id = $2 FOR NO KEY UPDATE
  `, [gameId, userId]);
  if (!game) throw draftMissing();
}

type DraftRow = { prompt: string; asset_id: string | null; revision: number; updated_at: Date };
const jobSummary = `CASE WHEN j.id IS NULL THEN NULL ELSE jsonb_build_object(
  'jobId', j.id, 'status', j.status, 'availability', v.status) END AS latest_job`;

export function registerStudio(api: FastifyInstance, database: Pool, web: string) {
  api.post('/api/studio/drafts', { bodyLimit: 32_768 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    protectMutation(request, web);
    const user = await requireUser(database, request);
    const input = draftInput.safeParse(request.body);
    if (!input.success) throw new RequestError(400, 'INVALID_DRAFT', '草稿格式无效。');
    const gameId = randomUUID();
    const { prompt, assetId } = input.data;
    const { rows: [row] } = await database.query<{ updated_at: Date }>(`
      WITH work AS (
        INSERT INTO games (id, author_id, slug)
        SELECT $1, $2, $3
         WHERE $4::uuid IS NULL OR EXISTS (SELECT 1 FROM assets WHERE id = $4 AND user_id = $2)
        RETURNING id
      )
      INSERT INTO game_drafts (game_id, user_id, prompt, asset_id)
      SELECT id, $2, $5, $4 FROM work
      RETURNING updated_at
    `, [gameId, user.id, 'game-' + gameId, assetId, prompt]);
    if (!row) throw assetMissing();
    return reply.code(201).send({ gameId, revision: 1, prompt, assetId: assetId?.toLowerCase() ?? null,
      updatedAt: row.updated_at.toISOString(), latestJob: null, publishedSlug: null } satisfies Draft);
  });

  api.get('/api/studio/drafts/:gameId', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(database, request);
    const params = draftParams.safeParse(request.params);
    if (!params.success) throw draftMissing();
    const { gameId } = params.data;
    const { rows: [row] } = await database.query<DraftRow & {
      latest_job: Draft['latestJob']; published_slug: string | null;
    }>(`
      SELECT COALESCE(d.prompt, '') AS prompt, d.asset_id, COALESCE(d.revision, 1) AS revision,
             COALESCE(d.updated_at, g.publication_updated_at, statement_timestamp()) AS updated_at, ${jobSummary},
             CASE WHEN g.published_version_id IS NOT NULL THEN g.slug END AS published_slug
        FROM games g
        LEFT JOIN game_drafts d ON g.id = d.game_id
        LEFT JOIN LATERAL (
          SELECT id, status, result_version_id, created_at FROM generation_jobs
           WHERE game_id = d.game_id
           ORDER BY created_at DESC, id DESC LIMIT 1
        ) j ON true
        LEFT JOIN game_versions v ON v.id = j.result_version_id
       WHERE g.id = $1 AND g.author_id = $2
    `, [gameId, user.id]);
    if (!row) throw draftMissing();
    return { gameId, prompt: row.prompt, assetId: row.asset_id, revision: row.revision,
      updatedAt: row.updated_at.toISOString(), latestJob: row.latest_job, publishedSlug: row.published_slug } satisfies Draft;
  });

  api.patch('/api/studio/drafts/:gameId', { bodyLimit: 32_768 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    protectMutation(request, web);
    const user = await requireUser(database, request);
    const params = draftParams.safeParse(request.params);
    const input = draftUpdate.safeParse(request.body);
    if (!params.success) throw draftMissing();
    if (!input.success) throw new RequestError(400, 'INVALID_DRAFT', '草稿格式无效。');
    const { gameId } = params.data;
    const { prompt, assetId, revision } = input.data;
    const connection = await database.connect();
    let failed = false;
    try {
      await connection.query('BEGIN');
      await lockDraftGame(connection, gameId, user.id);
      const { rows: [current] } = await connection.query<DraftRow>(`
        SELECT prompt, asset_id, revision, updated_at FROM game_drafts WHERE game_id = $1 AND user_id = $2
      `, [gameId, user.id]);
      if (!current) throw draftMissing();
      if (current.revision !== revision) throw draftConflict();
      const normalizedAsset = assetId?.toLowerCase() ?? null;
      let saved = current;
      if (prompt !== current.prompt || normalizedAsset !== current.asset_id) {
        const { rows: [updated] } = await connection.query<DraftRow>(`
          UPDATE game_drafts SET prompt = $2, asset_id = $3, revision = revision + 1, updated_at = clock_timestamp()
           WHERE game_id = $1 AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM assets WHERE id = $3 AND user_id = $4))
          RETURNING prompt, asset_id, revision, updated_at
        `, [gameId, prompt, normalizedAsset, user.id]);
        if (!updated) throw assetMissing();
        saved = updated;
      }
      await connection.query('COMMIT');
      return { gameId, prompt: saved.prompt, assetId: saved.asset_id, revision: saved.revision, updatedAt: saved.updated_at.toISOString() };
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => { failed = true; });
      throw error;
    } finally {
      connection.release(failed);
    }
  });

  api.get('/api/studio/works', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(database, request);
    const query = worksQuery.safeParse(request.query);
    if (!query.success) throw invalidPage();
    const { tab, limit = 12 } = query.data;
    const cursor = readCursor(query.data.cursor);
    const published = tab === 'published';
    const timestamp = published ? 'g.published_at' : 'COALESCE(d.updated_at, g.publication_updated_at, j.created_at)';
    const { rows } = await database.query<{
      id: string; slug: string; title: string; updated_at: Date; cursor_at: string; latest_job: Draft['latestJob'];
    }>(`
      SELECT g.id, g.slug, COALESCE(p.title, NULLIF(split_part(d.prompt, E'\\n', 1), ''), '未命名草稿') AS title,
             ${timestamp} AS updated_at,
             to_char(${timestamp} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
             ${jobSummary}
        FROM games g
        LEFT JOIN game_drafts d ON d.game_id = g.id
        LEFT JOIN game_versions p ON p.id = g.published_version_id AND p.status = 'ready'
        LEFT JOIN LATERAL (
          SELECT id, status, result_version_id, created_at FROM generation_jobs
           WHERE game_id = g.id ORDER BY created_at DESC, id DESC LIMIT 1
        ) j ON true
        LEFT JOIN game_versions v ON v.id = j.result_version_id
       WHERE g.author_id = $1 AND ${published ? 'p.id IS NOT NULL' : 'g.published_version_id IS NULL AND (d.game_id IS NOT NULL OR j.id IS NOT NULL OR g.publication_updated_at IS NOT NULL)'}
         AND ($2::timestamptz IS NULL OR (${timestamp}, g.id) < ($2, $3::uuid))
       ORDER BY ${timestamp} DESC, g.id DESC LIMIT $4
    `, [user.id, cursor?.at ?? null, cursor?.id ?? null, limit + 1]);
    const page = pageRows(rows, limit);
    return { items: page.items.map((row) => ({ gameId: row.id, slug: row.slug, title: row.title.slice(0, 100),
      updatedAt: row.updated_at.toISOString(), latestJob: row.latest_job })), nextCursor: page.nextCursor };
  });
}
