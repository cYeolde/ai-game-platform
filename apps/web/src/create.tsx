import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { assetResponse, imageMediaTypes, jobAccepted, jobResponse, maxImageBytes, previewResponse, publishResponse } from '../../../packages/contracts/src/create.js';
import type { GenerationJob } from '../../../packages/contracts/src/create.js';
import { draftInput, draftResponse, emptyDraftMessage, savedDraft } from '../../../packages/contracts/src/studio.js';
import type { Draft } from '../../../packages/contracts/src/studio.js';
import { IterationComposer, StudioHistory, useHistory } from './studio-history.js';
import { GameFrame, loadManifest } from './game-frame.js';
import { ImageUploadField } from './image-upload.js';
import type { SelectedImageFile } from './image-upload.js';
import { formatDuration, generationDuration, stageDuration } from './generation-duration.js';
import { ApiError, displayError, jsonPost, requestApi } from './http.js';

const statuses = { pending: '等待领取', running: '构建中', failed: '生成失败', succeeded: '试玩就绪' };
const steps: Record<string, string> = {
  queued: '排队中', checking_input: '检查创意与素材', planning: '理解创意与规划', coding: '编写互动代码',
  validating: '安全与玩法校验', smoke_testing: '运行期冒烟测试', repairing: '自动修复代码', packaging: '构建运行包', uploading: '上传对象存储', completed: '版本就绪',
};

type StageStatus = 'done' | 'healed' | 'active' | 'failed' | 'pending';
interface ProgressStage {
  index: number;
  title: string;
  desc: string;
  status: StageStatus;
  durationText?: string;
  repairBadge?: string;
}

function deriveStageProgress(job: GenerationJob): { percent: number; stages: ProgressStage[] } {
  const stepOrder: Record<string, number> = {
    queued: 0,
    checking_input: 0,
    planning: 0,
    coding: 1,
    validating: 2,
    smoke_testing: 2,
    repairing: 2,
    packaging: 3,
    uploading: 3,
    completed: 4,
  };
  const percentMap: Record<string, number> = {
    queued: 8,
    checking_input: 15,
    planning: 26,
    coding: 48,
    validating: 68,
    smoke_testing: 72,
    repairing: 74,
    packaging: 86,
    uploading: 93,
    completed: 100,
  };

  const activeIdx = job.status === 'succeeded' ? 5 : (stepOrder[job.step] ?? 0);
  const failedIdx = job.status === 'failed' ? (stepOrder[job.error?.step ?? job.step] ?? activeIdx) : -1;
  const repairStarts = job.events.filter((e) => e.step === 'repairing' && e.type === 'started').length;
  const percent = job.status === 'succeeded' ? 100 : (percentMap[job.step] ?? 12);

  function stageState(idx: number): StageStatus {
    if (job.status === 'succeeded') {
      if (idx === 2 && repairStarts > 0) return 'healed';
      return 'done';
    }
    if (job.status === 'failed') {
      if (idx < failedIdx) return idx === 2 && repairStarts > 0 ? 'healed' : 'done';
      if (idx === failedIdx) return 'failed';
      return 'pending';
    }
    if (idx < activeIdx) return idx === 2 && repairStarts > 0 ? 'healed' : 'done';
    if (idx === activeIdx) return 'active';
    return 'pending';
  }

  const stageSpecs: { title: string; activeDesc: string; doneDesc: string; pendingDesc: string; steps: string[] }[] = [
    {
      title: '1. 理解创意与素材',
      activeDesc: job.step === 'queued' ? '任务已进入队列，正在准备开始…' : '正在解析游戏规则、操作方式与附图素材…',
      doneDesc: '已完成创意拆解与玩法规划',
      pendingDesc: '解析玩法规则与参考图片',
      steps: ['checking_input', 'planning'],
    },
    {
      title: '2. 编写互动游戏代码',
      activeDesc: '正在编写游戏交互与玩法逻辑…',
      doneDesc: '已完成游戏主循环、交互与胜负逻辑编写',
      pendingDesc: '生成可交互的游戏逻辑与画面',
      steps: ['coding'],
    },
    {
      title: '3. 玩法与稳定性检查',
      activeDesc: job.step === 'repairing' ? '发现代码问题，AI 正在自动修复并复检…' : '正在检查游戏代码与运行稳定性…',
      doneDesc: '已通过玩法与稳定性检查',
      pendingDesc: '自动检查代码质量并修复问题',
      steps: ['validating', 'smoke_testing', 'repairing'],
    },
    {
      title: '4. 打包游戏资源',
      activeDesc: '正在打包游戏资源并准备试玩环境…',
      doneDesc: '游戏包已准备就绪',
      pendingDesc: '打包游戏并准备试玩',
      steps: ['packaging', 'uploading'],
    },
    {
      title: '5. 试玩就绪',
      activeDesc: '即将开放试玩…',
      doneDesc: '已就绪，可在右侧试玩并发布',
      pendingDesc: '完成后可在右侧预览或发布到广场',
      steps: [],
    },
  ];

  const stages: ProgressStage[] = stageSpecs.map((spec, idx) => {
    const status = stageState(idx);
    const desc = status === 'failed'
      ? (job.error?.message ?? '当前步骤未能通过校验')
      : status === 'active' ? spec.activeDesc
      : status === 'done' || status === 'healed' ? spec.doneDesc
      : spec.pendingDesc;
    return {
      index: idx + 1,
      title: spec.title,
      desc,
      status,
      durationText: status === 'active' ? '进行中…' : status === 'pending' ? '待开始' : stageDuration(job.events, spec.steps),
      repairBadge: idx === 2 && repairStarts > 0 ? `⚡ AI 自动修复 ${repairStarts}/2 次` : undefined,
    };
  });

  return {
    percent,
    stages,
  };
}

export function Create({ onSessionExpired, initialDraft }: { onSessionExpired: () => void; initialDraft?: Draft }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [draft, setDraft] = useState(initialDraft);
  const jobId = params.get('job') ?? draft?.latestJob?.jobId;
  const [workspaceGameId, setWorkspaceGameId] = useState<string>();
  const [prompt, setPrompt] = useState(initialDraft?.prompt ?? '');
  const [removeAsset, setRemoveAsset] = useState(false);
  const [pendingImage, setPendingImage] = useState(false);
  const [selectedFile, setSelectedFile] = useState<SelectedImageFile | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [saveConflict, setSaveConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [activeJob, setActiveJob] = useState<GenerationJob>();
  const currentJob = activeJob?.jobId === jobId ? activeJob : undefined;
  const gameId = draft?.gameId ?? currentJob?.gameId ?? currentJob?.draftGameId ?? workspaceGameId;
  const history = useHistory(gameId, (currentJob?.jobId ?? '') + ':' + (currentJob?.status ?? '') + ':' + (draft?.revision ?? ''),
    onSessionExpired);
  const versions = history.versions;
  const versionId = params.get('version') ?? currentJob?.result?.versionId ?? versions?.publishedVersionId ?? versions?.items[0]?.versionId;
  const selectedVersion = versions?.items.find((item) => item.versionId === versionId);
  const busy = submitting || (currentJob?.status === 'pending' || currentJob?.status === 'running') ||
    history.jobs?.items.some((job) => job.status === 'pending' || job.status === 'running') === true;
  const retrySubmission = useRef<{ jobId: string; key: string }>(null);
  const iterationSubmission = useRef<{ key: string; assetId?: string }>(null);

  function selectJob(id: string) {
    setParams({ job: id });
  }

  async function submitIteration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!gameId || !selectedVersion || busy) return;
    const form = event.currentTarget;
    const body = new FormData(form);
    const instruction = String(body.get('instruction') ?? '').trim();
    if (!instruction) return;
    const image = body.get('image');
    const policy = String(body.get('assetPolicy') ?? 'inherit');
    setSubmitting(true);
    setSubmitError('');
    try {
      const attempt = iterationSubmission.current ??= { key: crypto.randomUUID() };
      if (policy === 'replace' && image instanceof File && image.name) {
        if (image.size > maxImageBytes) throw new ApiError(413, '图片不能超过 5 MiB。');
        if (!attempt.assetId) {
          const upload = new FormData();
          upload.append('image', image);
          attempt.assetId = assetResponse.parse(await requestApi('/api/assets', { method: 'POST', body: upload })).assetId;
        }
      }
      const asset = attempt.assetId ? { policy: 'replace', assetId: attempt.assetId }
        : { policy: policy === 'remove' ? 'remove' : 'inherit' };
      const request = jsonPost({ mode: 'iterate', gameId, baseVersionId: selectedVersion.versionId, instruction, asset });
      const headers = new Headers(request.headers);
      headers.set('Idempotency-Key', attempt.key);
      const next = jobAccepted.parse(await requestApi('/api/jobs', { ...request, headers }));
      iterationSubmission.current = null;
      form.reset();
      selectJob(next.jobId);
      history.reload();
    } catch (error) {
      report(error);
    } finally {
      setSubmitting(false);
    }
  }

  async function retryJob() {
    if (!currentJob?.canRetry || busy) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      if (retrySubmission.current?.jobId !== currentJob.jobId) {
        retrySubmission.current = { jobId: currentJob.jobId, key: crypto.randomUUID() };
      }
      const next = jobAccepted.parse(await requestApi('/api/jobs/' + currentJob.jobId + '/retry', {
        method: 'POST', headers: { 'Idempotency-Key': retrySubmission.current.key },
      }));
      retrySubmission.current = null;
      selectJob(next.jobId);
      history.reload();
    } catch (error) {
      report(error);
    } finally {
      setSubmitting(false);
    }
  }
  const submission = useRef<{ id: string; assetId?: string } | null>(null);
  const savedAssetId = removeAsset ? null : draft?.assetId ?? null;
  const hasContent = !!(prompt.trim() || pendingImage || savedAssetId);
  const dirty = !!draft && (draft.prompt !== prompt.trim() || pendingImage || removeAsset);

  useEffect(() => () => {
    if (selectedFile) URL.revokeObjectURL(selectedFile.url);
  }, [selectedFile]);

  function onFileSelected(file: File | undefined) {
    if (selectedFile) URL.revokeObjectURL(selectedFile.url);
    submission.current = null;
    setSaved(false);
    if (file) {
      setSelectedFile({ name: file.name, size: file.size, url: URL.createObjectURL(file) });
      setPendingImage(true);
    } else {
      setSelectedFile(null);
      setPendingImage(false);
    }
  }

  function report(error: unknown) {
    if (error instanceof ApiError && error.status === 401) onSessionExpired();
    else {
      setSubmitError(displayError(error));
      if (error instanceof ApiError && error.code === 'DRAFT_CONFLICT') setSaveConflict(true);
    }
  }

  async function readLatest() {
    if (!draft || submitting) return;
    setSubmitting(true);
    try {
      const latest = draftResponse.parse(await requestApi('/api/studio/drafts/' + draft.gameId));
      setDraft(latest);
      setSaveConflict(false);
      setSubmitError('');
      submission.current = null;
    } catch (error) {
      report(error);
    } finally {
      setSubmitting(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || draft?.publishedSlug) return;
    const form = event.currentTarget;
    const button = (event.nativeEvent as SubmitEvent).submitter;
    const saving = button?.getAttribute('value') === 'save';
    const image = new FormData(form).get('image');
    setSubmitError('');
    setSaved(false);
    setSubmitting(true);
    try {
      if (!hasContent) throw new ApiError(400, emptyDraftMessage);
      const parsed = draftInput.safeParse({ prompt });
      if (!parsed.success || (!saving && !parsed.data.prompt)) {
        throw new ApiError(400, '请输入 1–4000 个字符的有效游戏创意。');
      }
      if (!saving && (dirty || saveConflict)) throw new ApiError(409, '请先保存当前修改。');
      const attempt = submission.current ??= { id: crypto.randomUUID() };
      if (!attempt.assetId && image instanceof File && image.name) {
        if (image.size > maxImageBytes) throw new ApiError(413, '图片不能超过 5 MiB。');
        const body = new FormData();
        body.append('image', image);
        attempt.assetId = assetResponse.parse(await requestApi('/api/assets', { method: 'POST', body })).assetId;
      }
      if (saving) {
        const content = { prompt: parsed.data.prompt, assetId: attempt.assetId ?? savedAssetId };
        if (!draft) {
          const created = draftResponse.parse(await requestApi('/api/studio/drafts', jsonPost(content)));
          navigate('/studio/drafts/' + created.gameId);
          return;
        }
        const result = savedDraft.parse(await requestApi('/api/studio/drafts/' + draft.gameId, {
          ...jsonPost({ ...content, revision: draft.revision }), method: 'PATCH',
        }));
        setDraft({ ...draft, ...result });
        setPrompt(result.prompt);
        onFileSelected(undefined);
        setRemoveAsset(false);
        setSaveConflict(false);
        setSaved(true);
        form.reset();
      } else {
        const request = jsonPost(draft ? { gameId: draft.gameId, revision: draft.revision }
          : { prompt: parsed.data.prompt, assetId: attempt.assetId });
        const headers = new Headers(request.headers);
        headers.set('Idempotency-Key', attempt.id);
        const response = jobAccepted.parse(await requestApi('/api/jobs', { ...request, headers }));
        if (!draft) {
          form.reset();
          setPrompt('');
          onFileSelected(undefined);
        }
        setWorkspaceGameId(response.gameId);
        setParams({ job: response.jobId });
      }
      submission.current = null;
    } catch (error) {
      report(error);
    } finally {
      setSubmitting(false);
    }
  }

  const oldResult = currentJob?.result ?? undefined;
  const previewVersion: NonNullable<GenerationJob['result']> | undefined = selectedVersion && gameId ? {
    gameId, versionId: selectedVersion.versionId, versionNumber: selectedVersion.versionNumber, availability: selectedVersion.status,
    publication: oldResult?.versionId === selectedVersion.versionId ? oldResult.publication : null,
    canPublish: (oldResult?.versionId === selectedVersion.versionId ? oldResult.canPublish : undefined) ?? true,
  } : params.has('version') ? undefined : oldResult;
  const editable = !draft?.publishedSlug;
  const canIterate = selectedVersion?.status === 'ready' && !!gameId;
  const showInitialForm = !canIterate && !versions?.items.some((item) => item.status === 'ready');
  return (
    <main className="container studio-page page-enter">
      <div className="studio-subbar">
        <div className="studio-heading-left">
          <h1>{draft?.publishedSlug ? '继续迭代' : draft ? '编辑草稿' : '创作游戏'}</h1>
          {draft?.publishedSlug && (
            <span className="studio-live-pill">
              <span className="work-dot live" aria-hidden="true" />已发布作品
            </span>
          )}
        </div>
        {draft && (
          <div className="studio-subbar-actions">
            {draft.publishedSlug && (
              <Link className="back-link" to={'/play/' + draft.publishedSlug}>查看线上作品</Link>
            )}
            <Link className="back-link" to="/studio/works"><span aria-hidden="true">←</span> 返回作品管理</Link>
          </div>
        )}
      </div>

      <div className="studio-layout">
        <div className="studio-left">
          {showInitialForm && <form className="glass-card creator-form composer" onSubmit={submit} onChange={() => { submission.current = null; setSaved(false); }}>
            <div className="form-field">
              <label htmlFor="game-prompt">游戏创意</label>
              <textarea id="game-prompt" name="prompt" rows={4} maxLength={4000} value={prompt}
                onChange={(event) => setPrompt(event.target.value)} disabled={submitting || !editable}
                placeholder="描述玩法、操作和获胜条件。例如：移动篮子接住星星，30 秒内收集 10 颗。" />
            </div>
            {editable && <>
              <ImageUploadField
                id="game-image"
                label="附图"
                hint="可选 · 最大 5 MiB"
                accept={imageMediaTypes.join(',')}
                disabled={submitting}
                file={selectedFile}
                onFileChange={onFileSelected}
              />
              {draft?.assetId && <label className="remove-asset">
                <input type="checkbox" checked={removeAsset} disabled={submitting || pendingImage}
                  onChange={(event) => setRemoveAsset(event.target.checked)} />移除已保存的附图
              </label>}
              {submitError && <p className="form-error" role="alert">{submitError}</p>}
              {saved && <p className="meta" role="status">草稿已保存。</p>}
              {saveConflict && <button type="button" className="secondary" disabled={submitting} onClick={() => void readLatest()}>
                读取最新修订，保留编辑
              </button>}
              <div className="form-actions">
                <button disabled={submitting || (dirty && hasContent) || saveConflict}>{submitting ? '处理中…' : '提交创意'}</button>
                <button className="secondary" value="save" disabled={submitting || saveConflict}>保存草稿</button>
              </div>
              {dirty && !saveConflict && <small>保存修改后可以生成游戏。</small>}
            </>}
            {draft?.publishedSlug && <Link className="action secondary" to={'/play/' + draft.publishedSlug}>打开已发布作品</Link>}
          </form>}
          {history.jobs && versions && history.jobs.items.length > 0 && <StudioHistory jobs={history.jobs} versions={versions}
            jobId={jobId} selectJob={selectJob} more={() => void history.more('jobs')} />}
          {canIterate && <div onChange={() => { iterationSubmission.current = null; }}>
            <IterationComposer
              versionId={selectedVersion.versionId}
              versionNumber={selectedVersion.versionNumber}
              baseHasAsset={selectedVersion.hasAsset}
              baseAssetId={selectedVersion.assetId}
              busy={busy}
              submit={submitIteration}
              onAssetChange={() => { iterationSubmission.current = null; }}
            />
          </div>}
          {!showInitialForm && submitError && <p className="form-error" role="alert">{submitError}</p>}
          {history.error && <div className="notice" role="alert"><p>{history.error}</p><button onClick={history.reload}>重试读取</button></div>}
          {currentJob?.canRetry && <div className="studio-retry-row"><button className="secondary" disabled={busy} onClick={() => void retryJob()}>一键重试</button></div>}

          {jobId && (
            <JobProgress key={jobId} jobId={jobId} onSessionExpired={onSessionExpired}
              draftRevision={draft?.revision} expectedGameId={draft?.gameId} inDraft={!!draft}
              onJobUpdate={setActiveJob} />
          )}
        </div>

        <section className="studio-preview" aria-labelledby="studio-preview-title">
          <div className="preview-header">
            <h2 id="studio-preview-title">生成与预览</h2>
            {versions && versions.items.length > 0 && (
              <div className="version-toolbar">
                <div className={`version-picker${selectedVersion?.versionId === versions.publishedVersionId ? ' is-live' : ''}${selectedVersion?.status === 'revoked' ? ' is-revoked' : ''}`}>
                  <span className="version-picker-label" aria-hidden="true">
                    <span className="version-picker-dot" />
                    版本
                  </span>
                  <select className="version-select" aria-label="版本" value={selectedVersion?.versionId ?? ''} onChange={(event) => {
                    iterationSubmission.current = null;
                    setParams(current => {
                      const next = new URLSearchParams(current);
                      next.set('version', event.target.value);
                      return next;
                    });
                  }}>
                    {!selectedVersion && <option value="">选择版本</option>}
                    {versions.items.map((version) => <option key={version.versionId} value={version.versionId}>
                      v{version.versionNumber} · {version.title}{version.versionId === versions.publishedVersionId ? ' · 线上' : ''}
                      {version.status === 'revoked' ? ' · 已撤销' : ''}
                    </option>)}
                  </select>
                  <svg className="version-picker-chevron" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                    <path d="M3.5 5.25L7 8.75L10.5 5.25" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
                {versions.nextCursor && (
                  <button type="button" className="secondary version-more-btn" onClick={() => void history.more('versions')}>
                    加载更早的版本
                  </button>
                )}
              </div>
            )}
          </div>
          {previewVersion ? (
            <VersionActions key={previewVersion.versionId} jobId={jobId}
              version={previewVersion} publicVersionId={versions?.publishedVersionId}
              publicationRevision={versions?.publicationRevision} publicSlug={versions?.publishedSlug}
              onSessionExpired={onSessionExpired}
              onPublished={(slug) => {
                setDraft((current) => current && { ...current, publishedSlug: slug });
                history.reload();
              }} onConflict={history.reload} />
          ) : (
            <div className="preview-empty">
              <div className="preview-empty-icon" aria-hidden="true">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                  <rect x="3" y="4.5" width="18" height="15" rx="3.5" stroke="currentColor" strokeWidth="1.6" />
                  <path d="M10 9.5L15 12L10 14.5V9.5Z" fill="currentColor" />
                </svg>
              </div>
              <p style={{ margin: 0 }}>
                {jobId
                  ? (activeJob?.status === 'failed' ? '本次生成未能完成，请调整创意后重新提交。' : 'AI 正在创作你的互动游戏，完成后可在这里即时试玩。')
                  : '提交创意后，可在这里查看进度并即时试玩生成结果。'}
              </p>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

function JobProgress({ jobId, onSessionExpired, draftRevision, expectedGameId, inDraft, onJobUpdate }: {
  jobId: string;
  onSessionExpired: () => void;
  draftRevision?: number;
  expectedGameId?: string;
  inDraft: boolean;
  onJobUpdate: (job: GenerationJob | undefined) => void;
}) {
  const [job, setJob] = useState<GenerationJob>();
  const [error, setError] = useState('');

  useEffect(() => {
    onJobUpdate(undefined);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      try {
        const response = await requestApi('/api/jobs/' + encodeURIComponent(jobId), { signal: controller.signal });
        if (controller.signal.aborted) return;
        const latest = jobResponse.parse(response);
        if (expectedGameId && (latest.gameId ?? latest.draftGameId) !== expectedGameId) {
          throw new ApiError(404, '这个任务不属于当前作品。');
        }
        setJob(latest);
        onJobUpdate(latest);
        setError('');
        if (latest.status === 'succeeded' || latest.status === 'failed') return;
      } catch (error) {
        if (controller.signal.aborted) return;
        const status = error instanceof ApiError ? error.status : undefined;
        if (status === 401) {
          onSessionExpired();
          return;
        }
        setError(displayError(error));
        if (status === 404) return;
      }
      timer = setTimeout(() => void poll(), 1500);
    }

    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [jobId, onSessionExpired, draftRevision, expectedGameId, onJobUpdate]);

  const [now, setNow] = useState(Date.now);
  const active = job?.status === 'pending' || job?.status === 'running';
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  const progress = job ? deriveStageProgress(job) : null;
  const totalDuration = job && generationDuration(job, now);

  return (
    <section className="glass-card progress-card" aria-label="任务进度">
      {error && <p className="form-error" role="alert">{error}</p>}
      {!job && !error && <p className="meta" role="status">正在读取任务…</p>}

      {job && progress && <>
        <div className="progress-head">
          <p className="progress-status-line" role="status">
            <span className={`pulse-dot ${job.status}`} aria-hidden="true" />
            <strong>{statuses[job.status]}</strong>
            <span className="meta">· {steps[job.step] ?? job.step}</span>
          </p>
          <div className="progress-stats">
            {totalDuration && <span>累计 {totalDuration}</span>}
            <span className="progress-pct">{progress.percent}%</span>
          </div>
        </div>

        <div className="progress-bar-track" aria-hidden="true">
          <div className={`progress-bar-fill ${job.status}`} style={{ width: `${progress.percent}%` }} />
        </div>

        <ol className="stage-stepper" aria-label="生成阶段进度">
          {progress.stages.map((stage) => (
            <li key={stage.index} className={`stage-item ${stage.status}`}>
              <span className={`stage-badge-icon ${stage.status}`} aria-hidden="true">
                {stage.status === 'done' ? '✓'
                  : stage.status === 'healed' ? '✓'
                  : stage.status === 'failed' ? '!'
                  : stage.status === 'active' ? '◌'
                  : stage.index}
              </span>
              <div className="stage-body">
                <div className="stage-head">
                  <span className="stage-title">{stage.title}</span>
                  {stage.durationText && <span className="stage-time">{stage.durationText}</span>}
                </div>
                <div className="stage-desc">
                  <span>{stage.desc}</span>
                  {stage.repairBadge && <span className="heal-pill">{stage.repairBadge}</span>}
                </div>
              </div>
            </li>
          ))}
        </ol>

        {job.error && <p className="form-error" role="status">{job.error.message}</p>}
      </>}

      <details className="job-log">
        <summary>
          <span>任务日志</span>
          <span className="job-log-summary-meta" aria-hidden="true">
            <span>{job ? `${job.events.length} 条记录` : '展开'}</span>
            <svg className="job-log-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="M2.75 4.5L6 7.75L9.25 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
        </summary>
        <div className="job-log-content">
          <p className="meta" style={{ margin: 0 }}>任务 {jobId}{job && job.attempts > 0 ? ` · 第 ${job.attempts} 次领取` : ''}</p>
          {job && <p className="chat-message">{job.prompt}</p>}
          {job?.planning && <div>
            <p>{job.planning.design.mechanic}</p>
            {job.planning.changes?.length ? <p>{job.planning.changes.join(' · ')}</p> : null}
          </div>}
          {job?.usage && job.usage.modelCalls > 0 && <p className="meta">
            {job.usage.totalTokens ?? '暂无'} Token
            {job.usage.estimatedCostUsd === null ? ' · 暂无估价'
              : ' · 约 $' + job.usage.estimatedCostUsd.toFixed(6) + (job.usage.estimateComplete ? '' : '（部分调用）')}
          </p>}
          {job && job.events.length > 0 && <ol className="job-events" aria-label="任务日志">
            {job.events.map((event, index) => <li key={index}>
              <strong>{event.agent}</strong> {event.summary}
              {event.diagnosticCodes?.length ? ' · ' + event.diagnosticCodes.join(', ') : ''}
              {typeof event.durationMs === 'number' && <span className="meta">（{
                event.step === 'completed' ? '任务耗时' : event.type === 'retryable_error' ? '领取后耗时' : '本步耗时'
              } {formatDuration(event.durationMs)}）</span>}
            </li>)}
          </ol>}
        </div>
      </details>

      {!inDraft && job?.draftGameId && !job.result?.publication && (
        <div>
          <Link className="action secondary" to={'/studio/drafts/' + job.draftGameId}>继续编辑草稿</Link>
        </div>
      )}
    </section>
  );
}

function VersionActions({ jobId, version, publicVersionId, publicationRevision, publicSlug, onSessionExpired, onPublished, onConflict }: {
  jobId?: string;
  publicVersionId?: string | null;
  publicationRevision?: number;
  publicSlug?: string | null;
  onConflict: () => void;
  version: NonNullable<GenerationJob['result']>;
  onSessionExpired: () => void;
  onPublished: (slug: string) => void;
}) {
  const [load, setLoad] = useState<{
    entry: URL; title: string; instructions: string; round: number; token: string; assetCheck: boolean;
  }>();
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [assetDrawn, setAssetDrawn] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [optimisticPublication, setPublication] = useState<{ slug: string; publishedAt: string; revision?: number }>();
  const publication = optimisticPublication && (publicationRevision === undefined || (optimisticPublication.revision ?? 0) >= publicationRevision)
    ? optimisticPublication : publicVersionId === undefined ? version.publication
      : publicVersionId === version.versionId && publicSlug ? { slug: publicSlug } : null;
  const [publishBlocked, setPublishBlocked] = useState(false);
  const canPublish = version.canPublish !== false && !publishBlocked;
  const [refreshedAvailability, setAvailability] = useState(version.availability);
  const availability = version.availability === 'revoked' ? 'revoked' : refreshedAvailability;
  const [previewError, setPreviewError] = useState('');
  const [publishError, setPublishError] = useState('');
  const requests = useRef<AbortController | null>(null);
  const round = useRef(0);
  const markReady = useCallback(() => setPreviewReady(true), []);
  const markAssetDrawn = useCallback(() => setAssetDrawn(true), []);
  const markFailed = useCallback(() => {
    setPreviewReady(false);
    setConfirmed(false);
  }, []);
  const refresh = useCallback(async () => {
    const signal = requests.current?.signal;
    if (!signal || signal.aborted || !jobId) return;
    try {
      const latest = jobResponse.parse(await requestApi('/api/jobs/' + jobId, { signal })).result;
      if (signal.aborted || !latest || latest.versionId !== version.versionId) return;
      setAvailability(latest.availability);
      setPublishBlocked(latest.canPublish === false);
      if (latest.availability === 'revoked') setLoad(undefined);
    } catch (error) {
      if (!signal.aborted && error instanceof ApiError && error.status === 401) onSessionExpired();
    }
  }, [jobId, version.versionId, onSessionExpired]);

  useEffect(() => {
    const controller = new AbortController();
    requests.current = controller;
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      controller.abort();
    };
  }, [refresh]);

  useEffect(() => {
    if (!load || !previewReady || (load.assetCheck && !assetDrawn) || publication || !canPublish || availability !== 'ready') return;
    const controller = new AbortController();
    const { signal } = controller;
    const route = '/api/games/' + version.gameId + '/versions/' + version.versionId + '/preview/confirm';
    void requestApi(route, { ...jsonPost({ token: load.token }), signal })
      .then(() => { if (!signal.aborted) setConfirmed(true); })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) onSessionExpired();
        else {
          setPreviewError('无法确认本次预览，请重新打开预览。');
          void refresh();
        }
      });
    return () => controller.abort();
  }, [load, previewReady, assetDrawn, publication, canPublish, availability, version.gameId, version.versionId, onSessionExpired, refresh]);

  function report(error: unknown, setError: (message: string) => void) {
    if (error instanceof ApiError && error.status === 401) {
      onSessionExpired();
      return;
    }
    const suffix = error instanceof ApiError && error.requestId ? ' 请求 ' + error.requestId : '';
    setError(displayError(error) + suffix);
  }

  async function openPreview() {
    const signal = requests.current?.signal;
    if (!signal || signal.aborted || previewLoading) return;
    setPreviewLoading(true);
    setPreviewReady(false);
    setAssetDrawn(false);
    setConfirmed(false);
    setPreviewError('');
    setLoad(undefined);
    const nextRound = ++round.current;
    try {
      const raw = await requestApi('/api/games/' + version.gameId + '/versions/' + version.versionId + '/preview', { signal });
      const preview = previewResponse.parse(raw);
      if (preview.gameId !== version.gameId || preview.versionId !== version.versionId) throw new Error('Unexpected preview version');
      const { manifest, entry, token } = await loadManifest(preview, signal, true);
      if (!token) throw new Error('Preview token missing');
      if (!signal.aborted) setLoad({ entry, title: manifest.title, instructions: manifest.instructions,
        round: nextRound, token, assetCheck: manifest.assetDrawConfirmation ?? false });
    } catch (error) {
      if (!signal.aborted) {
        report(error, setPreviewError);
        void refresh();
      }
    } finally {
      if (!signal.aborted) setPreviewLoading(false);
    }
  }

  async function publish() {
    const signal = requests.current?.signal;
    if (!signal || signal.aborted || publishing || !previewReady || !confirmed || publication || !canPublish) return;
    setPublishing(true);
    setPublishError('');
    try {
      const raw = await requestApi('/api/games/' + version.gameId + '/publish', {
        ...jsonPost({ versionId: version.versionId, expectedPublicationRevision: publicationRevision }), signal,
      });
      const result = publishResponse.parse(raw);
      if (result.gameId !== version.gameId || result.versionId !== version.versionId) throw new Error('Unexpected published version');
      if (!signal.aborted) {
        setPublication({ slug: result.slug, publishedAt: result.publishedAt, revision: result.publicationRevision });
        onPublished(result.slug);
      }
    } catch (error) {
      if (!signal.aborted) {
        report(error, setPublishError);
        if (error instanceof ApiError && error.code === 'PREVIEW_REQUIRED') setConfirmed(false);
        if (error instanceof ApiError && error.code === 'PUBLICATION_CONFLICT') onConflict();
        void refresh();
      }
    } finally {
      if (!signal.aborted) setPublishing(false);
    }
  }

  if (availability === 'revoked') return <p className="notice" role="status">这个版本已下架。</p>;

  return <section className="version-actions" aria-label="游戏版本">
    {!load && (
      <div className="preview-empty">
        <div className="preview-empty-icon is-ready" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
            <path d="M8.5 6.8L17.2 12L8.5 17.2V6.8Z" fill="currentColor" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          </svg>
        </div>
        <p style={{ margin: 0 }}>新版本已准备就绪，点击下方按钮即可开始试玩。</p>
        <button type="button" disabled={previewLoading} onClick={() => void openPreview()}>
          {previewLoading ? '正在加载预览…' : previewError ? '重试预览' : '预览游戏'}
        </button>
      </div>
    )}
    {previewError && <p className="form-error" role="alert">{previewError}</p>}
    {load && <>
      <div className="preview-meta-head">
        <h3>{load.title}</h3>
        <p className="instructions">{load.instructions}</p>
      </div>
      <GameFrame key={load.round} entry={load.entry} title={load.title} onReady={markReady}
        onAssetDrawn={markAssetDrawn} onFailure={markFailed} retry={openPreview} renewRound={openPreview} />
      {!publication && previewReady && load.assetCheck && !assetDrawn &&
        <p className="meta" role="status">请试玩，等附图显示在画面中后即可发布。</p>}
    </>}
    <div className="version-dock">
      <div className="version-dock-status meta" role="status">
        {publication ? <>
          <span className="work-dot live" aria-hidden="true" />
          <span>已发布</span>
          <span className="version-dock-sep" aria-hidden="true">·</span>
          <Link className="version-dock-link" to={'/play/' + publication.slug}>打开公开游戏</Link>
        </>
          : !canPublish ? '此版本当前不可发布。'
          : confirmed ? '试玩已确认，可发布到发现广场'
          : '完成试玩预览后即可发布'}
      </div>
      <div className="version-dock-btns">
        {!publication && canPublish && previewReady && confirmed && (
          <button type="button" disabled={publishing} onClick={() => void publish()}>
            {publishing ? '发布中…' : publicVersionId ? '切换线上版本' : '发布'}
          </button>
        )}
      </div>
    </div>
    {publishError && <p className="form-error" role="alert">{publishError}</p>}
  </section>;
}
