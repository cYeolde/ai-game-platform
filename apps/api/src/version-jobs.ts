import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { z } from 'zod';
import type { versionJobInput } from '../../../packages/contracts/src/create.js';
import type { AssetPolicy, GenerationMode } from '../../../packages/contracts/src/generation.js';
import { RequestError } from './request-errors.js';
import { assetMissing, draftConflict } from './studio.js';

type VersionInput = z.infer<typeof versionJobInput>;
type Snapshot = {
  id: string; game_id: string; status: string; error_code: string | null; mode: GenerationMode; instruction: string;
  base_version_id: string | null; draft_revision: number | null; asset_id: string | null; asset_policy: AssetPolicy;
};

export async function assertQuota(connection: PoolClient, userId: string) {
  const { rows: [quota] } = await connection.query<{ blocked: boolean }>(`
    SELECT (SELECT count(*) FROM generation_jobs WHERE user_id = $1 AND status IN ('pending', 'running')) >= 2
        OR (SELECT count(*) FROM generation_jobs WHERE user_id = $1
              AND created_at > clock_timestamp() - interval '1 hour') >= 10 AS blocked
  `, [userId]);
  if (quota?.blocked) throw new RequestError(429, 'JOB_LIMIT_REACHED', '已达到生成任务上限，请稍后再试。');
}

export async function assertGameIdle(connection: PoolClient, gameId: string) {
  const { rowCount } = await connection.query(
    "SELECT 1 FROM generation_jobs WHERE game_id = $1 AND status IN ('pending', 'running') LIMIT 1", [gameId],
  );
  if (rowCount) throw new RequestError(409, 'GAME_JOB_ACTIVE', '此作品已有正在处理的任务。');
}

export async function submitVersionJob(database: Pool, userId: string, key: string, input: VersionInput | { retry: string }) {
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const connection = await database.connect();
  let discard = false;
  try {
    await connection.query('BEGIN');
    await connection.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
    const { rows: [previous] } = await connection.query<{ id: string; game_id: string; request_fingerprint: string | null }>(
      'SELECT id, game_id, request_fingerprint FROM generation_jobs WHERE user_id = $1 AND submission_id = $2', [userId, key],
    );
    if (previous) {
      if (previous.request_fingerprint !== fingerprint) {
        throw new RequestError(409, 'SUBMISSION_CONFLICT', '此提交标识已用于另一份需求。');
      }
      await connection.query('COMMIT');
      return { jobId: previous.id, gameId: previous.game_id };
    }
    await assertQuota(connection, userId);
    const retry = 'retry' in input ? await readRetry(connection, input.retry, userId) : null;
    const request = 'retry' in input ? null : input;
    const mode = retry?.mode ?? request?.mode;
    const instruction = retry?.instruction ?? request?.instruction;
    if (!mode || !instruction) throw Error('Generation snapshot missing');
    const baseId = retry ? retry.base_version_id : request?.baseVersionId.toLowerCase() ?? null;
    const gameId = retry?.game_id ?? (request?.mode === 'iterate' ? request.gameId.toLowerCase() : randomUUID());
    const assetId = retry ? retry.asset_id : request?.asset?.policy === 'replace' ? request.asset.assetId.toLowerCase() : null;
    const assetPolicy = retry?.asset_policy ?? request?.asset?.policy ?? 'inherit';
    const fresh = !retry && mode === 'remix';
    await connection.query(`
      SELECT id FROM games WHERE id = $1 OR id = (SELECT game_id FROM game_versions WHERE id = $2)
      ORDER BY id FOR NO KEY UPDATE
    `, [gameId, baseId]);
    if (!fresh) {
      const target = await connection.query('SELECT 1 FROM games WHERE id = $1 AND author_id = $2', [gameId, userId]);
      if (!target.rowCount) throw new RequestError(404, 'GAME_NOT_FOUND', '找不到可管理的作品。');
      await assertGameIdle(connection, gameId);
    }
    if (baseId) {
      const result = await connection.query(`
        SELECT 1 FROM game_versions v JOIN games g ON g.id = v.game_id
         WHERE v.id = $1 AND v.status = 'ready' AND (
           ($4 = 'iterate' AND g.id = $2 AND g.author_id = $3)
           OR ($4 = 'remix' AND (g.author_id = $3 OR (g.published_version_id = v.id AND g.published_at IS NOT NULL)))
         )
      `, [baseId, gameId, userId, mode]);
      if (!result.rowCount) throw new RequestError(404, 'BASE_VERSION_UNAVAILABLE', '找不到可使用的基版。');
    }
    if (assetId && !(await connection.query('SELECT 1 FROM assets WHERE user_id = $1 AND id = $2', [userId, assetId])).rowCount) {
      throw assetMissing();
    }
    if (retry?.draft_revision) {
      const current = await connection.query('SELECT 1 FROM game_drafts WHERE game_id = $1 AND revision = $2',
        [gameId, retry.draft_revision]);
      if (!current.rowCount) throw draftConflict();
    }
    if (fresh) {
      await connection.query(
        'INSERT INTO games (id, author_id, slug, remixed_from_version_id) VALUES ($1, $2, $3, $4)',
        [gameId, userId, 'game-' + gameId, baseId],
      );
      await connection.query('INSERT INTO game_drafts (game_id, user_id, prompt, asset_id) VALUES ($1, $2, $3, $4)',
        [gameId, userId, instruction, assetId]);
    }
    const jobId = randomUUID();
    await connection.query(`
      INSERT INTO generation_jobs (id, user_id, game_id, prompt, instruction, asset_id, submission_id, draft_revision,
        mode, base_version_id, retry_of_job_id, asset_policy, request_fingerprint)
      VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9, $10, $11, $12)
    `, [jobId, userId, gameId, instruction, assetId, key, retry?.draft_revision ?? null,
      mode, baseId, retry?.id ?? null, assetPolicy, fingerprint]);
    await connection.query('COMMIT');
    return { jobId, gameId };
  } catch (error) {
    await connection.query('ROLLBACK').catch(() => { discard = true; });
    throw error;
  } finally {
    connection.release(discard);
  }
}

async function readRetry(connection: PoolClient, jobId: string, userId: string) {
  const { rows: [job] } = await connection.query<Snapshot>(
    'SELECT * FROM generation_jobs WHERE id = $1 AND user_id = $2', [jobId, userId],
  );
  if (!job) throw new RequestError(404, 'JOB_NOT_FOUND', '找不到这个任务。');
  if (job.status !== 'failed' || job.error_code === 'CONTENT_BLOCKED') {
    throw new RequestError(409, 'JOB_NOT_RETRYABLE', '此任务无法直接重试。');
  }
  return job;
}
