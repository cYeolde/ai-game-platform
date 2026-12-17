import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { Pool } from 'pg';
import { maxGameBytes } from '../../../packages/contracts/src/generation.js';
import type { Diagnostic } from '../../../packages/contracts/src/generation.js';
import { versionPrefix } from '../../../packages/contracts/src/play.js';
import { beginUpload, commitVersion, readCheckpoint, recordProgress, reserveRepair, saveCandidate, savePlan } from './queue.js';
import type { Claim, Progress } from './queue.js';
import { GenerationError } from './responses.js';
import type { Model, PlanningImage } from './responses.js';
import { readAsset, RetryableStorageError, sha256 } from './storage.js';
import type { Asset, Storage } from './storage.js';
import { buildPackage, uploadPackage } from './package.js';
import { validateGame, validatorVersion } from './validator.js';

const checkpointLost = new Error('Worker claim is no longer current');

export async function generate(database: Pool, storage: Storage, model: Model, job: Claim, signal: AbortSignal) {
  let step = 'checking_input';
  let agent = 'Worker';
  let versionId: string | undefined;
  const started = performance.now();

  function requireWrite(written: boolean) {
    if (!written) throw checkpointLost;
    signal.throwIfAborted();
  }

  async function event(type: string, summary: string, durationMs: number | null = null) {
    signal.throwIfAborted();
    requireWrite(await recordProgress(database, job, { step, agent, type, summary, durationMs }));
  }

  try {
    let checkpoint = await readCheckpoint(database, job);
    const asset = await readAsset(database, storage, job, signal);
    await event('completed', asset ? '已从对象存储读取图片并核对校验摘要。' : '已确认任务无需附图。',
      Math.round(performance.now() - started));

    if (!checkpoint) {
      step = 'planning';
      agent = 'Planner';
      const planning = asset ? '正在结合创意与图片缩略图制定游戏规划。' : '正在根据创意制定游戏规划。';
      if (model.testFixture) console.info('Using test Responses fixture', { jobId: job.id, attempt: job.attempts });
      await event('started', model.testFixture ? '测试模型替身 · ' + planning : planning);
      const image = asset ? await planningImage(asset) : null;
      const result = await model.plan(job.prompt, image, signal);
      signal.throwIfAborted();
      requireWrite(await savePlan(database, job, result.value, {
        step, agent, type: 'completed', durationMs: result.durationMs, ...result.usage,
        summary: asset ? '已保存玩法、胜负条件和图像用途。' : '已保存玩法、操作和胜负条件。',
      }));
      checkpoint = await readCheckpoint(database, job);
      if (!checkpoint) throw new Error('Plan checkpoint is missing');
    }

    const { design } = checkpoint;
    let { candidate, candidate_revision: revision, diagnostics, repairs_reserved: reserved } = checkpoint;
    let validated = candidate !== null && diagnostics === null && checkpoint.validator_version === validatorVersion &&
      checkpoint.validated_sha256 === sha256(candidate);

    if (!validated && candidate !== null && diagnostics === null) {
      step = 'validating';
      agent = 'Validator';
      diagnostics = validateSource(candidate, job.asset_id);
      validated = !diagnostics.length;
      requireWrite(await saveCandidate(database, job, {
        source: candidate, revision: revision ?? reserved, diagnostics: validated ? null : diagnostics,
        digest: validated ? sha256(candidate) : null, validatorVersion: validated ? validatorVersion : null,
      }, validationEvent(diagnostics)));
    }

    while (!validated) {
      signal.throwIfAborted();
      let repair: Parameters<Model['code']>[2];
      step = candidate === null ? 'coding' : 'repairing';
      agent = 'Coder';
      if (candidate === null) {
        await event('started', '正在根据已保存的规划生成游戏脚本。');
      } else {
        if (reserved >= 2) {
          step = 'validating';
          agent = 'Validator';
          throw revision === reserved
            ? new GenerationError('VALIDATION_FAILED', '两次修复后，游戏脚本仍未通过校验。')
            : new GenerationError('REPAIR_INTERRUPTED', '最后一次修复中断，无法确认结果。');
        }
        reserved += 1;
        requireWrite(await reserveRepair(database, job, reserved, {
          step, agent, type: 'started', durationMs: null, summary: '正在进行第 ' + reserved + ' 次代码修复。',
        }));
        repair = { source: candidate, diagnostics: diagnostics ?? [] };
      }
      const result = await model.code(design, signal, repair);
      signal.throwIfAborted();
      const coded: Progress = {
        step, agent, type: 'completed', summary: '已收到完整候选脚本。',
        durationMs: result.durationMs, ...result.usage,
      };
      step = 'validating';
      agent = 'Validator';
      revision = reserved;
      diagnostics = validateSource(result.value, job.asset_id);
      validated = !diagnostics.length;
      candidate = validated ? result.value : repairableSource(result.value);
      requireWrite(await saveCandidate(database, job, {
        source: candidate, revision, diagnostics: validated ? null : diagnostics,
        digest: validated ? sha256(candidate) : null, validatorVersion: validated ? validatorVersion : null,
      }, validationEvent(diagnostics), coded));
    }

    if (candidate === null) throw new Error('Validated source is missing');
    step = 'packaging';
    agent = 'Worker';
    await event('started', '正在构建版本运行包。');
    versionId = randomUUID();
    const gamePackage = await buildPackage(job.game_id, versionId, design, candidate, asset);
    signal.throwIfAborted();
    step = 'uploading';
    requireWrite(await beginUpload(database, job, versionId));
    console.info('Worker uploading version', { jobId: job.id, attempt: job.attempts, objectPrefix: versionPrefix(job.game_id, versionId) });
    await uploadPackage(storage, gamePackage, signal);
    signal.throwIfAborted();
    const committed = await commitVersion(database, job, gamePackage.manifest, design, Math.round(performance.now() - started));
    if (committed) console.info('Worker committed version', { jobId: job.id, versionId, attempt: job.attempts });
  } catch (error) {
    if (signal.aborted || error === checkpointLost) return;
    if (error instanceof RetryableStorageError) {
      await recordProgress(database, job, {
        step, agent, type: 'retryable_error', summary: error.summary, retryErrorCode: error.code,
        durationMs: Math.round(performance.now() - started),
      });
    }
    if (error instanceof GenerationError) {
      await recordProgress(database, job, {
        step, agent, type: 'failed', summary: error.message, errorCode: error.code,
        durationMs: Math.round(performance.now() - started),
      });
      return;
    }
    console.warn('Worker stage interrupted, lease will expire', { jobId: job.id, attempt: job.attempts, step, versionId });
  }
}

function validationEvent(diagnostics: Diagnostic[]): Progress {
  const diagnostic = diagnostics[0];
  let summary = '游戏脚本通过语法、运行协议和素材引用校验。';
  if (diagnostic) {
    summary = '脚本未通过校验，本轮记录了 ' + diagnostics.length + ' 条诊断。';
    if (diagnostics.some(({ code }) => code === 'DRAW_SCOPE')) {
      summary += ' 绘图调用必须直接写在 render 回调内，辅助函数只接收普通游戏数据。';
    }
  }
  return {
    step: 'validating', agent: 'Validator', type: diagnostic ? 'rejected' : 'completed', durationMs: null, summary,
  };
}

function validateSource(source: string, assetId: string | null): Diagnostic[] {
  if (source.includes('\0') || /[\uD800-\uDFFF]/u.test(source)) {
    return [{ code: 'INVALID_SOURCE_TEXT', line: null, column: null, message: 'Return valid Unicode source without NUL.' }];
  }
  return validateGame(source, assetId);
}

function repairableSource(source: string) {
  const cleaned = source.replaceAll('\0', '\uFFFD').replace(/[\uD800-\uDFFF]/gu, '\uFFFD');
  if (Buffer.byteLength(cleaned) <= maxGameBytes) return cleaned;
  return new TextDecoder().decode(Buffer.from(cleaned).subarray(0, maxGameBytes - 3));
}

async function planningImage(asset: Asset): Promise<PlanningImage> {
  try {
    const thumbnail = await sharp(asset.bytes).resize(768, 768, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 76 }).toBuffer();
    return { id: asset.id, mediaType: asset.media_type, width: asset.width, height: asset.height, thumbnail };
  } catch {
    throw new GenerationError('ASSET_UNAVAILABLE', '无法生成用于规划的图片缩略图。');
  }
}
