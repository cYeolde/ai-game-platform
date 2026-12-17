import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { designSchema } from '../../../packages/contracts/src/generation.js';
import { requireUser } from './auth.js';
import { invalidPage, pageQuery, pageRows, readCursor } from './pagination.js';
import { RequestError } from './request-errors.js';

export function registerHistory(api: FastifyInstance, database: Pool) {
  api.get<{ Params: { gameId: string; history: 'versions' | 'jobs' } }>('/api/games/:gameId/:history', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id: userId } = await requireUser(database, request);
    const gameId = z.uuid().safeParse(request.params.gameId);
    const kind = request.params.history;
    if (!gameId.success || !['versions', 'jobs'].includes(kind)) throw missing();
    const query = pageQuery.safeParse(request.query);
    if (!query.success) throw invalidPage();
    const limit = query.data.limit ?? 20;
    const { rows: [game] } = await database.query<{
      published_version_id: string | null; publication_revision: number; slug: string;
    }>('SELECT published_version_id, publication_revision, slug FROM games WHERE id = $1 AND author_id = $2',
      [gameId.data, userId]);
    if (!game) throw missing();
    if (kind === 'versions') {
      const cursor = query.data.cursor;
      const before = cursor ? z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.int().max(2147483647)).safeParse(cursor) : null;
      if (before && !before.success) throw invalidPage();
      const { rows } = await database.query<{
        id: string; version_number: number; parent_version_id: string | null; source_job_id: string | null;
        status: string; title: string; design_json: unknown; change_summary: string | null; created_at: Date;
      }>(`
        SELECT id, version_number, parent_version_id, source_job_id, status, title, design_json, change_summary, created_at
          FROM game_versions WHERE game_id = $1 AND ($2::integer IS NULL OR version_number < $2)
         ORDER BY version_number DESC LIMIT $3
      `, [gameId.data, before?.data ?? null, limit + 1]);
      return { items: rows.slice(0, limit).map((row) => ({
        versionId: row.id, versionNumber: row.version_number, parentVersionId: row.parent_version_id, sourceJobId: row.source_job_id,
        status: row.status, title: row.title, design: designSchema.safeParse(row.design_json).data ?? null, changeSummary: row.change_summary,
        createdAt: row.created_at.toISOString(),
      })), nextCursor: rows.length > limit ? String(rows[limit - 1]?.version_number) : null,
      publishedVersionId: game.published_version_id, publicationRevision: game.publication_revision,
      publishedSlug: game.published_version_id ? game.slug : null };
    }
    const cursor = readCursor(query.data.cursor);
    const { rows } = await database.query<{
      id: string; cursor_at: string; mode: string; instruction: string; base_version_id: string | null;
      result_version_id: string | null; retry_of_job_id: string | null; change_summary: string | null; status: string; created_at: Date;
    }>(`
      SELECT j.id, j.mode, j.instruction, j.base_version_id, j.result_version_id, j.retry_of_job_id, j.status, j.created_at,
             v.change_summary, to_char(j.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
        FROM generation_jobs j LEFT JOIN game_versions v ON v.id = j.result_version_id
       WHERE j.game_id = $1 AND ($2::timestamptz IS NULL OR (j.created_at, j.id) < ($2, $3::uuid))
       ORDER BY j.created_at DESC, j.id DESC LIMIT $4
    `, [gameId.data, cursor?.at ?? null, cursor?.id ?? null, limit + 1]);
    const page = pageRows(rows, limit);
    return { items: page.items.map((row) => ({
      jobId: row.id, mode: row.mode, instruction: row.instruction, baseVersionId: row.base_version_id,
      resultVersionId: row.result_version_id, retryOfJobId: row.retry_of_job_id, changeSummary: row.change_summary,
      status: row.status, createdAt: row.created_at.toISOString(),
    })), nextCursor: page.nextCursor };
  });
}

function missing() {
  return new RequestError(404, 'GAME_NOT_FOUND', '找不到可管理的作品。');
}
