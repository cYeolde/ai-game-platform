import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { jobErrorMessage, jobInput } from '../../../packages/contracts/src/create.js';
import type { GenerationJob } from '../../../packages/contracts/src/create.js';
import { draftReference } from '../../../packages/contracts/src/studio.js';
import { protectMutation, requireUser } from './auth.js';
import { assetMissing, draftConflict, draftMissing, lockDraftGame, matchesDraft } from './studio.js';
import { RequestError } from './request-errors.js';

type JobRow = Pick<GenerationJob, 'status' | 'step' | 'attempts' | 'prompt'> & {
  id: string;
  asset_id: string | null;
  game_id: string;
  draft_game_id: string | null;
  result_version_id: string | null;
  version_status: 'ready' | 'revoked' | null;
  current_draft: boolean;
  slug: string;
  published_version_id: string | null;
  published_at: Date | null;
  error_code: string | null;
  events: GenerationJob['events'];
};

export function registerJobs(api: FastifyInstance, database: Pool, webOrigin: string) {
  api.post('/api/jobs', { bodyLimit: 32_768 }, async (request, reply) => {
    protectMutation(request, webOrigin);
    const user = await requireUser(database, request);
    const input = z.union([jobInput, draftReference]).safeParse(request.body);
    if (!input.success) throw new RequestError(400, 'INVALID_JOB', '请输入 1–4000 个字符的游戏创意。');
    const submission = z.uuid().optional().safeParse(request.headers['idempotency-key']);
    if (!submission.success) throw new RequestError(400, 'INVALID_SUBMISSION_ID', '提交标识无效。');

    const jobId = randomUUID();
    const reference = 'gameId' in input.data ? input.data : null;
    const legacy = 'prompt' in input.data ? input.data : null;
    const gameId = reference?.gameId.toLowerCase() ?? randomUUID();
    const assetId = legacy?.assetId?.toLowerCase() ?? null;
    const connection = await database.connect();
    let failed = false;
    try {
      await connection.query('BEGIN');
      await connection.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [user.id]);
      const { rows: [existing] } = await connection.query<{
        id: string; prompt: string; asset_id: string | null; game_id: string; draft_revision: number | null;
      }>(`
        SELECT id, prompt, asset_id, game_id, draft_revision FROM generation_jobs WHERE user_id = $1 AND submission_id = $2
      `, [user.id, submission.data ?? null]);
      if (existing) {
        const same = reference ? existing.game_id === gameId && existing.draft_revision === reference.revision
          : existing.draft_revision === null && existing.prompt === legacy?.prompt && existing.asset_id === assetId;
        if (!same) {
          throw new RequestError(409, 'SUBMISSION_CONFLICT', '此提交标识已用于另一份创意。');
        }
        await connection.query('COMMIT');
        return reply.code(202).send({ jobId: existing.id });
      }
      const { rows: [quota] } = await connection.query<{ blocked: boolean }>(`
        SELECT (SELECT count(*) FROM generation_jobs WHERE user_id = $1 AND status IN ('pending', 'running')) >= 2
            OR (SELECT count(*) FROM generation_jobs WHERE user_id = $1
                  AND created_at > clock_timestamp() - interval '1 hour') >= 10 AS blocked
      `, [user.id]);
      if (quota?.blocked) throw new RequestError(429, 'JOB_LIMIT_REACHED', '已达到生成任务上限，请稍后再试。');
      if (reference) {
        await lockDraftGame(connection, gameId, user.id);
        const { rows: [draft] } = await connection.query<{ revision: number; prompt: string; asset_id: string | null }>(
          'SELECT revision, prompt, asset_id FROM game_drafts WHERE game_id = $1 AND user_id = $2', [gameId, user.id],
        );
        if (!draft) throw draftMissing();
        if (draft.revision !== reference.revision) throw draftConflict();
        if (!draft.prompt) throw new RequestError(400, 'INVALID_JOB', '请先填写并保存游戏创意。');
        await connection.query(`
          INSERT INTO generation_jobs (id, user_id, game_id, prompt, asset_id, submission_id, draft_revision)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
        `, [jobId, user.id, gameId, draft.prompt, draft.asset_id, submission.data ?? null, draft.revision]);
      } else {
        const { rowCount } = await connection.query(`
          WITH work AS (
            INSERT INTO games (id, author_id, slug)
            SELECT $1, $2, $3
             WHERE $4::uuid IS NULL OR EXISTS (SELECT 1 FROM assets WHERE id = $4 AND user_id = $2)
            RETURNING id
          ), draft AS (
            INSERT INTO game_drafts (game_id, user_id, prompt, asset_id)
            SELECT id, $2, $6, $4 FROM work RETURNING game_id
          )
          INSERT INTO generation_jobs (id, user_id, game_id, prompt, asset_id, submission_id)
          SELECT $5, $2, game_id, $6, $4, $7 FROM draft
        `, [gameId, user.id, `game-${gameId}`, assetId, jobId, legacy?.prompt, submission.data ?? null]);
        if (!rowCount) throw assetMissing();
      }
      await connection.query('COMMIT');
      return reply.code(202).send({ jobId });
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => { failed = true; });
      throw error;
    } finally {
      connection.release(failed);
    }
  });

  api.get<{ Params: { id: string } }>('/api/jobs/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(database, request);
    const jobId = z.uuid().safeParse(request.params.id);
    if (!jobId.success) throw new RequestError(404, 'JOB_NOT_FOUND', '找不到这个任务。');

    const { rows } = await database.query<JobRow>(`
      SELECT j.id, j.prompt, j.asset_id, j.game_id, d.game_id AS draft_game_id, j.status, j.step, j.attempts, j.result_version_id, j.error_code,
             g.slug, g.published_version_id, g.published_at, v.status AS version_status, ${matchesDraft} AS current_draft,
             COALESCE(e.events, '[]'::jsonb) AS events
        FROM generation_jobs j
        JOIN games g ON g.id = j.game_id
        LEFT JOIN game_drafts d ON d.game_id = g.id
        LEFT JOIN game_versions v ON v.id = j.result_version_id
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object(
            'attempt', a.attempt, 'agent', a.agent, 'step', a.step, 'type', a.event_type, 'summary', a.summary,
            'durationMs', a.duration_ms, 'at', to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          ) ORDER BY a.id) AS events
          FROM (SELECT * FROM agent_events WHERE job_id = j.id ORDER BY id DESC LIMIT 50) a
        ) e ON true
       WHERE j.id = $1 AND j.user_id = $2
    `, [jobId.data, user.id]);
    const job = rows[0];
    if (!job) throw new RequestError(404, 'JOB_NOT_FOUND', '找不到这个任务。');
    return {
      jobId: job.id,
      draftGameId: job.draft_game_id,
      prompt: job.prompt,
      assetId: job.asset_id,
      status: job.status,
      step: job.step,
      attempts: job.attempts,
      events: job.events,
      result: job.result_version_id && job.version_status ? {
        gameId: job.game_id, versionId: job.result_version_id, availability: job.version_status,
        canPublish: job.current_draft && !job.published_version_id,
        publication: job.published_version_id === job.result_version_id && job.published_at
          ? { slug: job.slug, publishedAt: job.published_at.toISOString() } : null,
      } : null,
      error: job.error_code ? { code: job.error_code, step: job.step, message: jobErrorMessage(job.error_code) } : null,
    } satisfies GenerationJob;
  });
}
