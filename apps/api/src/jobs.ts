import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { jobErrorMessage, jobInput } from '../../../packages/contracts/src/create.js';
import type { GenerationJob } from '../../../packages/contracts/src/create.js';
import { protectMutation, requireUser } from './auth.js';
import { RequestError } from './request-errors.js';

type JobRow = Pick<GenerationJob, 'status' | 'step' | 'attempts' | 'prompt'> & {
  id: string;
  asset_id: string | null;
  game_id: string;
  result_version_id: string | null;
  version_status: 'ready' | 'revoked' | null;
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
    const input = jobInput.safeParse(request.body);
    if (!input.success) throw new RequestError(400, 'INVALID_JOB', '请输入 1–4000 个字符的游戏创意。');

    const jobId = randomUUID();
    const gameId = randomUUID();
    const { rowCount } = await database.query(`
      WITH draft AS (
        INSERT INTO games (id, author_id, slug)
        SELECT $1, $2, $3
        WHERE $4::uuid IS NULL OR EXISTS (SELECT 1 FROM assets WHERE id = $4 AND user_id = $2)
        RETURNING id
      )
      INSERT INTO generation_jobs (id, user_id, game_id, prompt, asset_id)
      SELECT $5, $2, draft.id, $6, $4 FROM draft
    `, [gameId, user.id, `game-${gameId}`, input.data.assetId ?? null, jobId, input.data.prompt]);
    if (!rowCount) throw new RequestError(404, 'ASSET_NOT_FOUND', '找不到可使用的素材。');
    return reply.code(202).send({ jobId });
  });

  api.get<{ Params: { id: string } }>('/api/jobs/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(database, request);
    const jobId = z.uuid().safeParse(request.params.id);
    if (!jobId.success) throw new RequestError(404, 'JOB_NOT_FOUND', '找不到这个任务。');

    const { rows } = await database.query<JobRow>(`
      SELECT j.id, j.prompt, j.asset_id, j.game_id, j.status, j.step, j.attempts, j.result_version_id, j.error_code,
             g.slug, g.published_version_id, g.published_at, v.status AS version_status,
             COALESCE(e.events, '[]'::jsonb) AS events
        FROM generation_jobs j
        JOIN games g ON g.id = j.game_id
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
      prompt: job.prompt,
      assetId: job.asset_id,
      status: job.status,
      step: job.step,
      attempts: job.attempts,
      events: job.events,
      result: job.result_version_id && job.version_status ? {
        gameId: job.game_id, versionId: job.result_version_id, availability: job.version_status,
        publication: job.published_version_id === job.result_version_id && job.published_at
          ? { slug: job.slug, publishedAt: job.published_at.toISOString() } : null,
      } : null,
      error: job.error_code ? { code: job.error_code, step: job.step, message: jobErrorMessage(job.error_code) } : null,
    } satisfies GenerationJob;
  });
}
