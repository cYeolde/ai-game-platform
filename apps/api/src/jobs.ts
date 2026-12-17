import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { jobErrorMessage, jobInput, versionJobInput } from '../../../packages/contracts/src/create.js';
import type { GenerationJob } from '../../../packages/contracts/src/create.js';
import { draftReference } from '../../../packages/contracts/src/studio.js';
import { protectMutation, requireUser } from './auth.js';
import { assetMissing, draftConflict, draftMissing, emptyDraft, lockDraftGame, matchesDraft } from './studio.js';
import { assertGameIdle, assertQuota, submitVersionJob } from './version-jobs.js';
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
  started_at: Date; updated_at: Date;
  mode: GenerationJob['mode']; instruction: string; base_version_id: string | null; retry_of_job_id: string | null;
  planning: GenerationJob['planning']; change_summary: string | null; version_number: number | null;
  input_tokens: string | null; output_tokens: string | null; estimated_cost: string | null;
  model_calls: number; price_calls: number;

};

export function registerJobs(api: FastifyInstance, database: Pool, webOrigin: string) {
  api.post('/api/jobs', { bodyLimit: 32_768 }, async (request, reply) => {
    protectMutation(request, webOrigin);
    const user = await requireUser(database, request);
    const input = z.union([jobInput, draftReference, versionJobInput]).safeParse(request.body);
    if (!input.success) throw new RequestError(400, 'INVALID_JOB', '请输入 1–4000 个字符的游戏创意。');
    const submission = z.uuid().optional().safeParse(request.headers['idempotency-key']);
    if (!submission.success) throw new RequestError(400, 'INVALID_SUBMISSION_ID', '提交标识无效。');

    if ('mode' in input.data) {
      if (!submission.data) throw new RequestError(400, 'INVALID_SUBMISSION_ID', '需要提供提交标识。');
      const accepted = await submitVersionJob(database, user.id, submission.data, input.data);
      return reply.code(202).send(accepted);
    }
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
        id: string; prompt: string; asset_id: string | null; game_id: string; draft_revision: number | null; request_fingerprint: string | null;
      }>(`
        SELECT id, prompt, asset_id, game_id, draft_revision, request_fingerprint FROM generation_jobs WHERE user_id = $1 AND submission_id = $2
      `, [user.id, submission.data ?? null]);
      if (existing) {
        const same = reference ? existing.game_id === gameId && existing.draft_revision === reference.revision
          : existing.draft_revision === null && existing.prompt === legacy?.prompt && existing.asset_id === assetId;
        if (!same || existing.request_fingerprint) {
          throw new RequestError(409, 'SUBMISSION_CONFLICT', '此提交标识已用于另一份创意。');
        }
        await connection.query('COMMIT');
        return reply.code(202).send({ jobId: existing.id, gameId: existing.game_id });
      }
      await assertQuota(connection, user.id);
      if (reference) {
        await lockDraftGame(connection, gameId, user.id);
        await assertGameIdle(connection, gameId);
        if ((await connection.query('SELECT 1 FROM games WHERE id = $1 AND published_version_id IS NOT NULL', [gameId])).rowCount) {
          throw new RequestError(409, 'ALREADY_PUBLISHED', '请选择基版继续迭代。');
        }
        const { rows: [draft] } = await connection.query<{ revision: number; prompt: string; asset_id: string | null }>(
          'SELECT revision, prompt, asset_id FROM game_drafts WHERE game_id = $1 AND user_id = $2', [gameId, user.id],
        );
        if (!draft) throw draftMissing();
        if (draft.revision !== reference.revision) throw draftConflict();
        if (!draft.prompt && !draft.asset_id) throw emptyDraft();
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
      return reply.code(202).send({ jobId, gameId });
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => { failed = true; });
      throw error;
    } finally {
      connection.release(failed);
    }
  });

  api.post<{ Params: { id: string } }>('/api/jobs/:id/retry', async (request, reply) => {
    protectMutation(request, webOrigin);
    const user = await requireUser(database, request);
    const jobId = z.uuid().safeParse(request.params.id);
    if (!jobId.success) throw new RequestError(404, 'JOB_NOT_FOUND', '找不到这个任务。');
    const key = z.uuid().safeParse(request.headers['idempotency-key']);
    if (!key.success) throw new RequestError(400, 'INVALID_SUBMISSION_ID', '需要提供提交标识。');
    return reply.code(202).send(await submitVersionJob(database, user.id, key.data, { retry: jobId.data }));
  });

  api.get<{ Params: { id: string } }>('/api/jobs/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(database, request);
    const jobId = z.uuid().safeParse(request.params.id);
    if (!jobId.success) throw new RequestError(404, 'JOB_NOT_FOUND', '找不到这个任务。');

    const { rows } = await database.query<JobRow>(`
      SELECT j.id, j.prompt, j.asset_id, j.game_id, d.game_id AS draft_game_id, j.status, j.step, j.attempts, j.result_version_id, j.error_code,
             j.mode, j.instruction, j.base_version_id, j.retry_of_job_id, v.version_number, c.planning, c.change_summary,
             COALESCE(totals.first_event_at, j.created_at) AS started_at, j.updated_at,
             totals.*, g.slug, g.published_version_id, g.published_at, v.status AS version_status, ${matchesDraft} AS current_draft,
             COALESCE(e.events, '[]'::jsonb) AS events
        FROM generation_jobs j
        JOIN games g ON g.id = j.game_id
        LEFT JOIN game_drafts d ON d.game_id = g.id
        LEFT JOIN game_versions v ON v.id = j.result_version_id
        LEFT JOIN generation_checkpoints c ON c.job_id = j.id
        LEFT JOIN LATERAL (
          SELECT min(created_at) first_event_at, sum(input_tokens) input_tokens, sum(output_tokens) output_tokens, sum(estimated_cost_microusd) estimated_cost,
                 count(*) FILTER (WHERE model_name IS NOT NULL OR input_tokens IS NOT NULL OR output_tokens IS NOT NULL)::int model_calls,
                 count(estimated_cost_microusd)::int price_calls
            FROM agent_events WHERE job_id = j.id
        ) totals ON true
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object(
            'attempt', a.attempt, 'agent', a.agent, 'step', a.step, 'type', a.event_type, 'summary', a.summary,
            'durationMs', CASE WHEN a.event_type = 'failed' THEN
              (SELECT round(greatest(0, extract(epoch FROM (a.created_at - started.created_at)) * 1000))
                 FROM agent_events started
                WHERE started.job_id = j.id AND started.attempt = a.attempt AND started.step = a.step
                  AND started.agent = a.agent AND started.event_type = 'started' AND started.id < a.id
                ORDER BY started.id DESC LIMIT 1)
              ELSE a.duration_ms END, 'modelName', a.model_name, 'inputTokens', a.input_tokens,
            'outputTokens', a.output_tokens, 'diagnosticCodes', a.diagnostic_codes, 'at', to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          ) ORDER BY a.id) AS events
          FROM (SELECT * FROM agent_events WHERE job_id = j.id ORDER BY id DESC LIMIT 50) a
        ) e ON true
       WHERE j.id = $1 AND j.user_id = $2
    `, [jobId.data, user.id]);
    const job = rows[0];
    if (!job) throw new RequestError(404, 'JOB_NOT_FOUND', '找不到这个任务。');
    return {
      jobId: job.id, gameId: job.game_id, mode: job.mode, instruction: job.instruction, baseVersionId: job.base_version_id,
      retryOfJobId: job.retry_of_job_id, canRetry: job.status === 'failed' && job.error_code !== 'CONTENT_BLOCKED',
      planning: job.planning, changeSummary: job.change_summary,
      usage: {
        inputTokens: job.input_tokens === null ? null : Number(job.input_tokens),
        outputTokens: job.output_tokens === null ? null : Number(job.output_tokens),
        totalTokens: job.input_tokens === null && job.output_tokens === null ? null : Number(job.input_tokens) + Number(job.output_tokens),
        modelCalls: job.model_calls, estimatedCostUsd: job.estimated_cost === null ? null : Number(job.estimated_cost) / 1_000_000,
        estimateComplete: job.model_calls > 0 && job.price_calls === job.model_calls,
      },
      draftGameId: job.draft_game_id,
      prompt: job.prompt,
      assetId: job.asset_id,
      status: job.status,
      step: job.step,
      attempts: job.attempts,
      timing: { startedAt: job.started_at.toISOString(),
        totalDurationMs: job.status === 'succeeded' || job.status === 'failed'
          ? Math.max(0, job.updated_at.getTime() - job.started_at.getTime()) : null },
      events: job.events,
      result: job.result_version_id && job.version_status ? {
        gameId: job.game_id, versionId: job.result_version_id, availability: job.version_status,
        versionNumber: job.version_number ?? undefined,
        canPublish: job.version_status === 'ready' && (job.mode !== 'create' || job.current_draft || !!job.published_version_id),
        publication: job.published_version_id === job.result_version_id && job.published_at
          ? { slug: job.slug, publishedAt: job.published_at.toISOString() } : null,
      } : null,
      error: job.error_code ? { code: job.error_code, step: job.step, message: jobErrorMessage(job.error_code) } : null,
    } satisfies GenerationJob;
  });
}
