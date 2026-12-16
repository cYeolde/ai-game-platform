import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

export type Claim = { id: string; user_id: string; asset_id: string | null; claim_id: string; attempts: number };

export async function claimJob(database: Pool, leaseMs: number, maxAttempts: number) {
  const { rows } = await database.query<Claim | { id: string; claim_id: null }>(`
    WITH candidate AS (
      SELECT id, status AS previous_status
        FROM generation_jobs
       WHERE status = 'pending' OR (status = 'running' AND lease_expires_at <= clock_timestamp())
       ORDER BY created_at, id
       LIMIT 1 FOR UPDATE SKIP LOCKED
    ), updated AS (
      UPDATE generation_jobs j SET
        status = CASE WHEN j.attempts < $3 THEN 'running' ELSE 'failed' END,
        step = CASE WHEN j.attempts < $3 THEN 'checking_input' ELSE j.step END,
        attempts = LEAST(j.attempts + 1, $3),
        claim_id = CASE WHEN j.attempts < $3 THEN $1::uuid END,
        lease_expires_at = CASE WHEN j.attempts < $3 THEN clock_timestamp() + $2 * interval '1 millisecond' END,
        error_code = CASE WHEN j.attempts >= $3 THEN 'WORKER_RETRY_EXHAUSTED' END,
        updated_at = clock_timestamp()
      FROM candidate c WHERE j.id = c.id
      RETURNING j.*, c.previous_status
    ), event AS (
      INSERT INTO agent_events (job_id, attempt, agent, step, event_type, summary)
      SELECT id, attempts, 'Worker', step,
        CASE WHEN claim_id IS NULL THEN 'failed' WHEN previous_status = 'running' THEN 'reclaimed' ELSE 'claimed' END,
        CASE WHEN claim_id IS NULL THEN '租约已过期，领取次数已耗尽。'
             WHEN previous_status = 'running' THEN '上一轮租约已过期，Worker 重新领取。'
             ELSE 'Worker 已领取，开始检查任务输入。' END
      FROM updated
    )
    SELECT id, user_id, asset_id, claim_id, attempts FROM updated
  `, [randomUUID(), leaseMs, maxAttempts]);
  const job = rows[0];
  return job?.claim_id ? job : null;
}

export async function renewLease(database: Pool, job: Claim, leaseMs: number) {
  const { rowCount } = await database.query(`
    UPDATE generation_jobs SET lease_expires_at = clock_timestamp() + $3 * interval '1 millisecond'
    WHERE id = $1 AND claim_id = $2 AND status = 'running' AND lease_expires_at > clock_timestamp()
  `, [job.id, job.claim_id, leaseMs]);
  return rowCount === 1;
}

type Progress = { step: string; type: string; summary: string; durationMs: number | null; errorCode?: string };

export async function recordProgress(database: Pool, job: Claim, progress: Progress) {
  const { rowCount } = await database.query(`
    WITH updated AS (
      UPDATE generation_jobs SET
        status = CASE WHEN $7::text IS NULL THEN status ELSE 'failed' END,
        step = $3, error_code = $7, updated_at = clock_timestamp(),
        claim_id = CASE WHEN $7 IS NULL THEN claim_id END,
        lease_expires_at = CASE WHEN $7 IS NULL THEN lease_expires_at END
      WHERE id = $1 AND claim_id = $2 AND status = 'running' AND lease_expires_at > clock_timestamp()
      RETURNING id, attempts, step
    )
    INSERT INTO agent_events (job_id, attempt, agent, step, event_type, summary, duration_ms)
    SELECT id, attempts, 'Worker', step, $4, $5, $6 FROM updated
  `, [job.id, job.claim_id, progress.step, progress.type, progress.summary, progress.durationMs, progress.errorCode ?? null]);
  return rowCount === 1;
}
