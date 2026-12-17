import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { Pool } from 'pg';
import { maxGameBytes } from '../../../packages/contracts/src/generation.js';
import type { Diagnostic } from '../../../packages/contracts/src/generation.js';
import { versionPrefix } from '../../../packages/contracts/src/play.js';
import { beginUpload, commitVersion, readCheckpoint, recordProgress, writeGraphCheckpoint } from './queue.js';
import type { Checkpoint, Claim, Progress } from './queue.js';
import { GenerationError } from './responses.js';
import type { BaseContext, Model, PlanningImage } from './responses.js';
import { readAsset, RetryableStorageError, sha256 } from './storage.js';
import type { Asset, Storage } from './storage.js';
import { buildPackage, uploadPackage } from './package.js';
import { validateGame, validatorVersion } from './validator.js';
import { checkInstruction } from './safety-guard.js';
import { invalidBase, readBaseVersion } from './base-version.js';
import { requestSmoke } from './smoke-client.js';
import { smokeVersion } from './smoke-runner.js';
import { runGraph } from './state-graph.js';
import type { Node } from './state-graph.js';

const checkpointLost = new Error('Worker claim is no longer current');
const graphVersion = 1;
type NodeId = 'guard' | 'input' | 'planner' | 'iterationPlanner' | 'coder' | 'patcher' | 'static' | 'smoke' | 'repair' | 'package';
type GraphState = {
  checkpoint: Checkpoint;
  base?: BaseContext;
  asset: Asset | null;
};

const emptyCheckpoint: Checkpoint = {
  design: null, candidate: null, diagnostics: null, validated_sha256: null, validator_version: null,
  repairs_reserved: 0, candidate_revision: null, graph_version: graphVersion, next_node: 'guard',
  guard_decision: null, planning: null, base_sha256: null, change_summary: null, smoke_sha256: null, smoke_version: null,
};

export async function generate(database: Pool, storage: Storage, model: Model, job: Claim, signal: AbortSignal) {
  let step = 'checking_input';
  let agent = 'SafetyGuard';
  const started = performance.now();
  function requireWrite(written: boolean) {
    if (!written) throw checkpointLost;
    signal.throwIfAborted();
  }
  async function progress(type: string, summary: string) {
    requireWrite(await recordProgress(database, job, { step, agent, type, summary, durationMs: null }));
  }
  async function persist(state: GraphState, next: NodeId | null, event: Omit<Progress, 'step'> & { step?: string }) {
    state.checkpoint.next_node = next;
    state.checkpoint.graph_version = graphVersion;
    requireWrite(await writeGraphCheckpoint(database, job, state.checkpoint, { step, agent, ...event }));
    return next;
  }
  async function plan(state: GraphState, iteration: boolean) {
    step = 'planning';
    agent = iteration ? 'IterationPlanner' : 'Planner';
    await progress('started', (model.testFixture ? '测试模型替身 · ' : '') + '正在规划玩法并检查创意。');
    const image = state.asset ? await planningImage(state.asset) : null;
    const result = iteration && state.base
      ? await model.iterate(job.instruction, image, state.base, signal)
      : await model.plan(job.instruction, image, signal);
    signal.throwIfAborted();
    state.checkpoint.guard_decision = result.value.decision;
    const usage = { durationMs: result.durationMs, ...result.usage };
    if (result.value.decision === 'block') {
      return persist(state, null, { type: 'failed', errorCode: 'CONTENT_BLOCKED',
        diagnosticCodes: [result.value.reasonCode], summary: '创意被合规检查拦截。', ...usage });
    }
    const existing = state.checkpoint.design;
    state.checkpoint.design = existing ?? result.value.design;
    state.checkpoint.planning = { ...result.value, design: state.checkpoint.design };
    const next = state.checkpoint.candidate !== null ? 'static' : iteration ? 'patcher' : 'coder';
    return persist(state, next, { type: 'completed', summary: '已保存玩法、操作和胜负条件。', ...usage });
  }
  async function code(state: GraphState, repair: boolean) {
    const checkpoint = state.checkpoint;
    if (!checkpoint.design) throw new Error('Design checkpoint missing');
    const patch = job.mode !== 'create';
    step = repair ? 'repairing' : 'coding';
    agent = patch ? 'Patcher' : 'Coder';
    if (!repair) {
      await progress('started', patch ? '正在按规划修改游戏脚本。' : '正在根据已保存的规划生成游戏脚本。');
    }
    const revision = checkpoint.repairs_reserved;
    const correction = repair && checkpoint.candidate !== null
      ? { source: checkpoint.candidate, diagnostics: checkpoint.diagnostics ?? [] } : undefined;
    const result = patch && state.base && checkpoint.planning
      ? await model.patch(checkpoint.planning, state.base, signal, correction)
      : await model.code(checkpoint.design, signal, correction);
    signal.throwIfAborted();
    const source = typeof result.value === 'string' ? result.value : result.value.source;
    if (typeof result.value !== 'string') checkpoint.change_summary = result.value.changeSummary;
    const originalInvalid = source.includes('\0') || /[\uD800-\uDFFF]/u.test(source) || Buffer.byteLength(source) > maxGameBytes;
    checkpoint.candidate = repairableSource(source);
    checkpoint.candidate_revision = revision;
    checkpoint.diagnostics = originalInvalid ? validateSource(source, state.asset?.id ?? null) : null;
    checkpoint.validated_sha256 = null;
    checkpoint.validator_version = null;
    checkpoint.smoke_sha256 = null;
    checkpoint.smoke_version = null;
    return persist(state, 'static', {
      type: 'completed', summary: '已收到完整候选脚本。', durationMs: result.durationMs, ...result.usage,
    });
  }
  const graph = {
    guard: { edges: ['input'], async run(state) {
      const reason = checkInstruction(job.instruction);
      state.checkpoint.guard_decision = reason ? 'block' : 'rules_passed';
      return persist(state, reason ? null : 'input', reason
        ? { type: 'failed', errorCode: 'CONTENT_BLOCKED', diagnosticCodes: [reason], summary: '创意被规则拦截。', durationMs: null }
        : { type: 'completed', summary: '已完成前置规则检查。', durationMs: null });
    } },
    input: { edges: ['planner', 'iterationPlanner', 'coder', 'patcher', 'static', 'smoke', 'repair', 'package'], async run(state) {
      const checkpoint = state.checkpoint;
      step = 'checking_input';
      agent = 'Worker';
      if (job.mode !== 'create') {
        const { base, asset, digest } = await readBaseVersion(database, storage, job, signal);
        if (checkpoint.base_sha256 && checkpoint.base_sha256 !== digest) throw invalidBase();
        checkpoint.base_sha256 = digest;
        state.base = base;
        state.asset = asset;
      }
      if (job.asset_id) state.asset = await readAsset(database, storage, job, signal);
      const next = checkpoint.guard_decision !== 'allow' || !checkpoint.design
        ? job.mode === 'create' ? 'planner' : 'iterationPlanner'
        : nextAfterInput(checkpoint, job);
      return persist(state, next, { type: 'completed', durationMs: Math.round(performance.now() - started),
        summary: state.asset ? '已从对象存储读取图片并核对校验摘要。' : '已确认任务无需附图。' });
    } },
    planner: { edges: ['coder', 'static'], run: (state) => plan(state, false) },
    iterationPlanner: { edges: ['patcher', 'static'], run: (state) => plan(state, true) },
    coder: { edges: ['static'], run: (state) => code(state, false) },
    patcher: { edges: ['static'], run: (state) => code(state, false) },
    static: { edges: ['repair', 'smoke'], async run(state) {
      step = 'validating';
      agent = 'Validator';
      const checkpoint = state.checkpoint;
      if (checkpoint.candidate === null) throw new Error('Candidate checkpoint missing');
      const diagnostics = checkpoint.diagnostics?.filter(({ code }) => ['INVALID_SOURCE_TEXT', 'SOURCE_TOO_LARGE'].includes(code));
      const rejected = diagnostics?.length ? diagnostics : validateSource(checkpoint.candidate, state.asset?.id ?? null);
      checkpoint.diagnostics = rejected.length ? rejected : null;
      checkpoint.validated_sha256 = rejected.length ? null : sha256(checkpoint.candidate);
      checkpoint.validator_version = rejected.length ? null : validatorVersion;
      return persist(state, rejected.length ? 'repair' : 'smoke', validationEvent(rejected));
    } },
    smoke: { edges: ['repair', 'package'], async run(state) {
      step = 'smoke_testing';
      agent = 'HeadlessSmokeTester';
      const checkpoint = state.checkpoint;
      const { candidate } = checkpoint;
      if (candidate === null || checkpoint.validated_sha256 !== sha256(candidate)) throw Error('Static validation missing');
      const asset = state.asset && { id: state.asset.id, width: state.asset.width, height: state.asset.height, mediaType: state.asset.media_type };
      const started = performance.now();
      const diagnostics = await requestSmoke({ source: candidate, asset }, signal).catch(() => {
        signal.throwIfAborted();
        throw new RetryableStorageError('SMOKE_UNAVAILABLE', '冒烟执行服务暂不可用，将在下次领取时重试。');
      });
      checkpoint.diagnostics = diagnostics.length ? diagnostics : null;
      if (diagnostics.length) {
        checkpoint.validated_sha256 = null;
        checkpoint.validator_version = null;
      }
      checkpoint.smoke_sha256 = diagnostics.length ? null : sha256(candidate);
      checkpoint.smoke_version = diagnostics.length ? null : smokeVersion;
      return persist(state, diagnostics.length ? 'repair' : 'package', {
        type: diagnostics.length ? 'rejected' : 'completed',
        summary: diagnostics.length ? '脚本未通过运行期冒烟测试。' : '已通过多帧和输入场景冒烟测试。',
        durationMs: Math.round(performance.now() - started), diagnosticCodes: diagnostics.map(({ code }) => code),
      });
    } },
    repair: { edges: ['static'], async run(state) {
      const checkpoint = state.checkpoint;
      if (checkpoint.repairs_reserved >= 2) {
        step = 'validating';
        agent = 'Validator';
        throw checkpoint.candidate_revision === checkpoint.repairs_reserved
          ? new GenerationError('VALIDATION_FAILED', '两次修复后，游戏脚本仍未通过校验。')
          : new GenerationError('REPAIR_INTERRUPTED', '最后一次修复中断，无法确认结果。');
      }
      step = 'repairing';
      agent = job.mode === 'create' ? 'Coder' : 'Patcher';
      const ordinal = ++checkpoint.repairs_reserved;
      await persist(state, 'repair', { type: 'started', durationMs: null, repairNumber: ordinal,
        summary: '正在进行第 ' + ordinal + ' 次代码修复。' });
      return code(state, true);
    } },
    package: { edges: [], async run(state) {
      const { design, candidate } = state.checkpoint;
      if (!design || candidate === null) throw new Error('Validated source is missing');
      step = 'packaging';
      agent = 'Worker';
      await progress('started', '正在构建版本运行包。');
      const versionId = randomUUID();
      const gamePackage = await buildPackage(job.game_id, versionId, design, candidate, state.asset);
      signal.throwIfAborted();
      step = 'uploading';
      requireWrite(await beginUpload(database, job, versionId));
      console.info('Worker uploading version', { jobId: job.id, attempt: job.attempts, objectPrefix: versionPrefix(job.game_id, versionId) });
      await uploadPackage(storage, gamePackage, signal);
      signal.throwIfAborted();
      if (await commitVersion(database, job, gamePackage.manifest, design, Math.round(performance.now() - started))) {
        console.info('Worker committed version', { jobId: job.id, versionId, attempt: job.attempts });
      }
      return null;
    } },
  } satisfies Record<NodeId, Node<GraphState, NodeId>>;
  try {
    const checkpoint = await readCheckpoint(database, job) ?? { ...emptyCheckpoint };
    await runGraph<GraphState, NodeId>(graph, { checkpoint, asset: null }, checkpoint.guard_decision ? 'input' : 'guard', signal);
  } catch (error) {
    if (signal.aborted || error === checkpointLost) return;
    if (error instanceof RetryableStorageError) {
      await recordProgress(database, job, {
        step, agent, type: 'retryable_error', summary: error.summary, retryErrorCode: error.code,
        durationMs: Math.round(performance.now() - started),
      });
    }
    if (error instanceof GenerationError) {
      await recordProgress(database, job, { step, agent, type: 'failed', summary: error.message, errorCode: error.code,
        durationMs: error.modelResult?.durationMs ?? null, ...error.modelResult?.usage });
      return;
    }
    console.warn('Worker stage interrupted, lease will expire', { jobId: job.id, attempt: job.attempts, step });
  }
}

function nextAfterInput(checkpoint: Checkpoint, job: Claim): NodeId {
  if (checkpoint.candidate === null) return job.mode === 'create' ? 'coder' : 'patcher';
  if (checkpoint.next_node === 'repair' && checkpoint.diagnostics?.length) return 'repair';
  if (checkpoint.validated_sha256 === sha256(checkpoint.candidate) && checkpoint.validator_version === validatorVersion &&
      checkpoint.diagnostics === null) {
    return checkpoint.smoke_version === smokeVersion && checkpoint.smoke_sha256 === checkpoint.validated_sha256
      ? 'package' : 'smoke';
  }
  return 'static';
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
    diagnosticCodes: diagnostics.map(({ code }) => code),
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
