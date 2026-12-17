import { smokeVersion } from './smoke-runner.js';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AllowedPlan, AssetPolicy, Diagnostic, GameDesign, GenerationMode } from '../../../packages/contracts/src/generation.js';
import { versionPrefix } from '../../../packages/contracts/src/play.js';
import type { GameManifest } from '../../../packages/contracts/src/play.js';

export type Claim = { id: string; user_id: string; game_id: string; prompt: string; asset_id: string | null; claim_id: string; attempts: number;
  mode: GenerationMode; instruction: string; base_version_id: string | null; asset_policy: AssetPolicy;
};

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
        step = CASE WHEN j.status = 'pending' THEN 'checking_input' ELSE j.step END,
        attempts = LEAST(j.attempts + 1, $3),
        claim_id = CASE WHEN j.attempts < $3 THEN $1::uuid END,
        lease_expires_at = CASE WHEN j.attempts < $3 THEN clock_timestamp() + $2 * interval '1 millisecond' END,
        error_code = CASE WHEN j.attempts >= $3 THEN COALESCE(j.last_retry_error_code, 'WORKER_RETRY_EXHAUSTED') END,
        updated_at = clock_timestamp()
      FROM candidate c WHERE j.id = c.id
      RETURNING j.*, c.previous_status
    ), event AS (
      INSERT INTO agent_events (job_id, attempt, agent, step, event_type, summary)
      SELECT id, attempts, 'Worker', step,
        CASE WHEN claim_id IS NULL THEN 'failed' WHEN previous_status = 'running' THEN 'reclaimed' ELSE 'claimed' END,
        CASE WHEN claim_id IS NULL AND last_retry_error_code IS NOT NULL THEN '存储故障后的重试次数已耗尽。'
             WHEN claim_id IS NULL THEN '租约已过期，领取次数已耗尽。'
             WHEN previous_status = 'running' THEN '上一轮租约已过期，Worker 已重新领取并检查可恢复工件。'
             ELSE 'Worker 已领取，开始检查任务输入。' END
      FROM updated
    )
    SELECT id, user_id, game_id, prompt, asset_id, claim_id, attempts, mode, instruction, base_version_id, asset_policy FROM updated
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

export type Progress = {
  step: string; type: string; summary: string; durationMs: number | null; errorCode?: string; retryErrorCode?: string;
  agent?: string; inputTokens?: number; outputTokens?: number; modelName?: string; repairNumber?: number; diagnosticCodes?: string[];
};

const priceSchema = z.strictObject({
  model: z.string().min(1), version: z.string().min(1),
  inputPerMillionUsd: z.number().min(0).max(1000), outputPerMillionUsd: z.number().min(0).max(1000),
});

function readPricing() {
  const configured = process.env.MODEL_PRICING_JSON;
  if (!configured) return null;
  try { return priceSchema.parse(JSON.parse(configured)); }
  catch { throw new Error('MODEL_PRICING_JSON has an invalid shape'); }
}
const pricing = readPricing();

export async function recordProgress(database: Pick<Pool, 'query'>, job: Claim, progress: Progress) {
  const billable = pricing && pricing.model === progress.modelName &&
    progress.inputTokens !== undefined && progress.outputTokens !== undefined;
  const cost = billable
    ? Math.round(progress.inputTokens! * pricing.inputPerMillionUsd + progress.outputTokens! * pricing.outputPerMillionUsd)
    : null;
  const { rowCount } = await database.query(`
    WITH updated AS (
      UPDATE generation_jobs SET
        status = CASE WHEN $7::text IS NULL THEN status ELSE 'failed' END,
        step = $3, error_code = $7, updated_at = clock_timestamp(),
        last_retry_error_code = CASE WHEN step = $3 THEN COALESCE($11, last_retry_error_code) ELSE $11 END,
        claim_id = CASE WHEN $7 IS NULL THEN claim_id END,
        lease_expires_at = CASE WHEN $7 IS NULL THEN lease_expires_at END
      WHERE id = $1 AND claim_id = $2 AND status = 'running' AND lease_expires_at > clock_timestamp()
      RETURNING id, attempts, step
    )
    INSERT INTO agent_events (job_id, attempt, agent, step, event_type, summary, duration_ms, input_tokens, output_tokens, model_name, repair_number, diagnostic_codes, estimated_cost_microusd, pricing_version)
    SELECT id, attempts, $8, step, $4, $5, $6, $9, $10, $12, $13, $14, $15, $16 FROM updated
  `, [job.id, job.claim_id, progress.step, progress.type, progress.summary, progress.durationMs, progress.errorCode ?? null,
    progress.agent ?? 'Worker', progress.inputTokens ?? null, progress.outputTokens ?? null, progress.retryErrorCode ?? null,
    progress.modelName ?? null, progress.repairNumber ?? null, progress.diagnosticCodes ?? null, cost, billable ? pricing.version : null]);
  return rowCount === 1;
}

export type Checkpoint = {
  design: GameDesign | null;
  graph_version: number | null;
  next_node: string | null;
  guard_decision: 'rules_passed' | 'allow' | 'block' | null;
  planning: AllowedPlan | null;
  base_sha256: string | null;
  change_summary: string | null;
  smoke_sha256: string | null;
  smoke_version: number | null;
  candidate: string | null;
  diagnostics: Diagnostic[] | null;
  validated_sha256: string | null;
  validator_version: number | null;
  repairs_reserved: number;
  candidate_revision: number | null;
};

export async function readCheckpoint(database: Pool, job: Claim) {
  const { rows } = await database.query<Checkpoint>(
    'SELECT * FROM generation_checkpoints WHERE job_id = $1', [job.id],
  );
  return rows[0];
}

export async function savePlan(database: Pool, job: Claim, design: GameDesign, event: Progress) {
  return fencedTransaction(database, job, event, async (connection) => {
    const result = await connection.query(
      'INSERT INTO generation_checkpoints (job_id, design) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [job.id, design],
    );
    return result.rowCount === 1;
  });
}

export async function reserveRepair(database: Pool, job: Claim, ordinal: number, event: Progress) {
  return fencedTransaction(database, job, event, async (connection) => {
    const result = await connection.query(`
      UPDATE generation_checkpoints SET repairs_reserved = $2
       WHERE job_id = $1 AND $2 <= 2 AND repairs_reserved = $2::integer - 1 AND diagnostics IS NOT NULL
    `, [job.id, ordinal]);
    return result.rowCount === 1;
  });
}

export async function saveCandidate(database: Pool, job: Claim, input: {
  source: string; revision: number; diagnostics: Diagnostic[] | null; digest: string | null; validatorVersion: number | null;
}, event: Progress, coded?: Progress) {
  return fencedTransaction(database, job, event, async (connection) => {
    const result = await connection.query(`
      UPDATE generation_checkpoints
         SET candidate = $2, candidate_revision = $3, diagnostics = $4, validated_sha256 = $5, validator_version = $6
       WHERE job_id = $1 AND repairs_reserved = $3 AND (candidate_revision IS NULL OR candidate_revision <= $3)
    `, [job.id, input.source, input.revision, input.diagnostics ? JSON.stringify(input.diagnostics) : null,
      input.digest, input.validatorVersion]);
    return result.rowCount === 1 && (!coded || await recordProgress(connection, job, coded));
  });
}

export async function beginUpload(database: Pool, job: Claim, versionId: string) {
  return fencedTransaction(database, job, {
    step: 'uploading', type: 'started', summary: '正在上传运行包并逐项回读校验。', durationMs: null,
  }, async (connection) => {
    const result = await connection.query(
      'INSERT INTO generation_package_attempts (job_id, attempt, version_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [job.id, job.attempts, versionId],
    );
    return result.rowCount === 1;
  });
}

export async function commitVersion(database: Pool, job: Claim, manifest: GameManifest, design: GameDesign, durationMs: number) {
  const connection = await database.connect();
  let committing = false;
  let discard = false;
  try {
    await connection.query('BEGIN');
    await connection.query(`
      SELECT g.id FROM games g
       WHERE g.id = $1 OR g.id = (SELECT game_id FROM game_versions WHERE id = $2)
       ORDER BY g.id FOR NO KEY UPDATE
    `, [job.game_id, job.base_version_id ?? null]);
    if (!await lockClaim(connection, job)) {
      await connection.query('ROLLBACK');
      return false;
    }
    if (job.base_version_id) {
      const base = await connection.query(`
        SELECT 1 FROM game_versions v JOIN games g ON g.id = v.game_id
         WHERE v.id = $1 AND v.status = 'ready' AND (g.author_id = $2 OR g.published_version_id IS NOT NULL)
      `, [job.base_version_id, job.user_id]);
      if (!base.rowCount) {
        await recordProgress(connection, job, { step: 'uploading', type: 'failed', durationMs,
          errorCode: 'BASE_VERSION_UNAVAILABLE', summary: '基版在生成期间已不可用。' });
        await connection.query('COMMIT');
        return false;
      }
    }
    const versionId = manifest.versionId;
    const prefix = versionPrefix(job.game_id, versionId);
    const inserted = await connection.query(`
      INSERT INTO game_versions (
        id, game_id, source, source_job_id, status, title, description, instructions, tags, cover_key, manifest_key, theme_color, parent_version_id, design_json, change_summary, source_sha256
      )
      SELECT $1, $2, 'generation', $3, 'ready', $4, $5, $6, $7, $8, $9, $10, j.base_version_id, c.design, c.change_summary, c.validated_sha256
        FROM generation_package_attempts p
        JOIN generation_checkpoints c ON c.job_id = p.job_id AND c.smoke_sha256 = c.validated_sha256 AND c.smoke_version = $12
        JOIN generation_jobs j ON j.id = p.job_id
        WHERE p.job_id = $3 AND p.version_id = $1 AND p.attempt = $11
    `, [versionId, job.game_id, job.id, design.title, design.description, design.instructions, design.tags,
      prefix + manifest.cover, prefix + 'manifest.json', design.themeColor, job.attempts, smokeVersion]);
    if (inserted.rowCount !== 1) throw new Error('Candidate version is missing its validated script or upload record');
    const { rowCount } = await connection.query(`
      WITH completed AS (
        UPDATE generation_jobs
           SET status = 'succeeded', step = 'completed', result_version_id = $3,
               claim_id = NULL, lease_expires_at = NULL, updated_at = clock_timestamp()
         WHERE id = $1 AND claim_id = $2 AND status = 'running' AND lease_expires_at > clock_timestamp()
        RETURNING id, attempts
      )
      INSERT INTO agent_events (job_id, attempt, agent, step, event_type, summary, duration_ms)
      SELECT id, attempts, 'Worker', 'completed', 'completed', '运行包已回读校验并登记版本，可以预览。', $4 FROM completed
    `, [job.id, job.claim_id, versionId, durationMs]);
    if (rowCount !== 1) {
      await connection.query('ROLLBACK');
      return false;
    }
    committing = true;
    await connection.query('COMMIT');
    return true;
  } catch (error) {
    discard = true;
    await connection.query('ROLLBACK').catch(() => undefined);
    if (!committing) throw error;
  } finally {
    connection.release(discard);
  }
  // Reconcile an uncertain COMMIT result on another connection to the primary.
  const { rowCount } = await database.query(`
    SELECT 1 FROM generation_jobs j JOIN game_versions v ON v.id = j.result_version_id
     WHERE j.id = $1 AND j.status = 'succeeded' AND v.id = $2 AND v.source_job_id = j.id
  `, [job.id, manifest.versionId]);
  return rowCount === 1;
}

async function lockClaim(connection: Pick<Pool, 'query'>, job: Claim) {
  const { rowCount } = await connection.query(`
    SELECT 1 FROM generation_jobs
     WHERE id = $1 AND claim_id = $2 AND status = 'running' AND lease_expires_at > clock_timestamp()
       FOR UPDATE
  `, [job.id, job.claim_id]);
  return rowCount === 1;
}

export async function fencedTransaction(
  database: Pool, job: Claim, event: Progress, write: (connection: Pick<Pool, 'query'>) => Promise<boolean>,
) {
  const connection = await database.connect();
  let discard = false;
  try {
    await connection.query('BEGIN');
    const recorded = await lockClaim(connection, job) && await write(connection) && await recordProgress(connection, job, event);
    await connection.query(recorded ? 'COMMIT' : 'ROLLBACK');
    return recorded;
  } catch (error) {
    await connection.query('ROLLBACK').catch(() => undefined);
    discard = true;
    throw error;
  } finally {
    connection.release(discard);
  }
}

export async function writeGraphCheckpoint(database: Pool, job: Claim, checkpoint: Checkpoint, event: Progress) {
  return fencedTransaction(database, job, event, async (connection) => {
    const result = await connection.query(`
      INSERT INTO generation_checkpoints
        (job_id, design, candidate, diagnostics, validated_sha256, validator_version,
         repairs_reserved, candidate_revision, graph_version, next_node, guard_decision,
         planning, base_sha256, change_summary, smoke_sha256, smoke_version)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
      ON CONFLICT (job_id) DO UPDATE SET
        design = EXCLUDED.design, candidate = EXCLUDED.candidate, diagnostics = EXCLUDED.diagnostics,
        validated_sha256 = EXCLUDED.validated_sha256, validator_version = EXCLUDED.validator_version,
        repairs_reserved = EXCLUDED.repairs_reserved, candidate_revision = EXCLUDED.candidate_revision,
        graph_version = EXCLUDED.graph_version, next_node = EXCLUDED.next_node, guard_decision = EXCLUDED.guard_decision,
        planning = EXCLUDED.planning, base_sha256 = EXCLUDED.base_sha256, change_summary = EXCLUDED.change_summary,
        smoke_sha256 = EXCLUDED.smoke_sha256, smoke_version = EXCLUDED.smoke_version
    `, [job.id, checkpoint.design, checkpoint.candidate, checkpoint.diagnostics && JSON.stringify(checkpoint.diagnostics),
      checkpoint.validated_sha256, checkpoint.validator_version, checkpoint.repairs_reserved, checkpoint.candidate_revision,
      checkpoint.graph_version, checkpoint.next_node, checkpoint.guard_decision, checkpoint.planning, checkpoint.base_sha256,
      checkpoint.change_summary, checkpoint.smoke_sha256, checkpoint.smoke_version]);
    return result.rowCount === 1;
  });
}
