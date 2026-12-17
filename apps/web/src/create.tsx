import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { assetResponse, imageMediaTypes, jobAccepted, jobInput, jobResponse, maxImageBytes, previewResponse, publishResponse } from '../../../packages/contracts/src/create.js';
import type { GenerationJob } from '../../../packages/contracts/src/create.js';
import { draftInput, draftResponse, savedDraft } from '../../../packages/contracts/src/studio.js';
import type { Draft } from '../../../packages/contracts/src/studio.js';
import { GameFrame, loadManifest } from './game-frame.js';
import { ApiError, displayError, jsonPost, requestApi } from './http.js';

const statuses = { pending: '等待领取', running: '处理中', failed: '生成失败', succeeded: '完成' };
const steps: Record<string, string> = {
  queued: '排队', checking_input: '检查创意与素材', planning: '规划', coding: '编写脚本',
  validating: '校验脚本', repairing: '修复脚本', packaging: '构建运行包', uploading: '上传并校验', completed: '版本就绪',
};

export function Create({ onSessionExpired, initialDraft }: { onSessionExpired: () => void; initialDraft?: Draft }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [draft, setDraft] = useState(initialDraft);
  const jobId = params.get('job') ?? draft?.latestJob?.jobId;
  const [prompt, setPrompt] = useState(initialDraft?.prompt ?? '');
  const [removeAsset, setRemoveAsset] = useState(false);
  const [pendingImage, setPendingImage] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [saveConflict, setSaveConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const submission = useRef<{ id: string; assetId?: string } | null>(null);
  const dirty = !!draft && (draft.prompt !== prompt.trim() || pendingImage || removeAsset);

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
      const parsed = (saving ? draftInput : jobInput).safeParse({ prompt });
      if (!parsed.success) throw new ApiError(400, '请输入 1–4000 个字符的有效游戏创意。');
      if (!saving && (dirty || saveConflict)) throw new ApiError(409, '请先保存当前修改。');
      const attempt = submission.current ??= { id: crypto.randomUUID() };
      if (!attempt.assetId && image instanceof File && image.name) {
        if (image.size > maxImageBytes) throw new ApiError(413, '图片不能超过 5 MiB。');
        const body = new FormData();
        body.append('image', image);
        attempt.assetId = assetResponse.parse(await requestApi('/api/assets', { method: 'POST', body })).assetId;
      }
      if (saving) {
        const content = { prompt: parsed.data.prompt, assetId: attempt.assetId ?? (removeAsset ? null : draft?.assetId ?? null) };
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
        setPendingImage(false);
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
          setPendingImage(false);
        }
        setParams({ job: response.jobId });
      }
      submission.current = null;
    } catch (error) {
      report(error);
    } finally {
      setSubmitting(false);
    }
  }

  const editable = !draft?.publishedSlug;
  return (
    <main className="container studio-page">
      <div className="page-heading">
        <h1>{draft ? '编辑草稿' : '创作游戏'}</h1>
        <Link className="action secondary" to="/studio/works">作品管理</Link>
      </div>
      <div className="studio-layout">
        <form className="creator-form composer" onSubmit={submit} onChange={() => { submission.current = null; setSaved(false); }}>
          <div className="form-field">
            <label htmlFor="game-prompt">游戏创意</label>
            <textarea id="game-prompt" name="prompt" rows={4} maxLength={4000} value={prompt}
              onChange={(event) => setPrompt(event.target.value)} disabled={submitting || !editable}
              placeholder="描述玩法、操作和获胜条件。例如，移动篮子接住星星，30 秒内收集 10 颗。" />
          </div>
          {editable && <>
            <label>附图（可选，最大 5 MiB）<input name="image" type="file" disabled={submitting} accept={imageMediaTypes.join(',')}
              onChange={(event) => setPendingImage(Boolean(event.target.files?.length))} /></label>
            {draft?.assetId && <label className="remove-asset">
              <input type="checkbox" checked={removeAsset} disabled={submitting || pendingImage}
                onChange={(event) => setRemoveAsset(event.target.checked)} />移除已保存的附图
            </label>}
            <small>附图的缩略图会发送给规划模型。发布后，访客可读取游戏包中的图片。</small>
            {submitError && <p className="form-error" role="alert">{submitError}</p>}
            {saved && <p className="meta" role="status">草稿已保存。</p>}
            {saveConflict && <button type="button" className="secondary" disabled={submitting} onClick={() => void readLatest()}>
              读取最新修订，保留编辑
            </button>}
            <div className="form-actions">
              <button disabled={submitting || dirty || saveConflict}>{submitting ? '处理中…' : '提交创意'}</button>
              <button className="secondary" value="save" disabled={submitting || saveConflict}>保存草稿</button>
            </div>
            {dirty && !saveConflict && <small>保存修改后可以生成游戏。</small>}
          </>}
          {draft?.publishedSlug && <Link to={'/play/' + draft.publishedSlug}>打开已发布作品</Link>}
        </form>
        <section className="studio-preview" aria-labelledby="studio-preview-title">
          <h2 id="studio-preview-title">生成与预览</h2>
          {jobId ? <JobProgress key={jobId} jobId={jobId} onSessionExpired={onSessionExpired}
            draftRevision={draft?.revision} inDraft={!!draft}
            onPublished={(slug) => setDraft((current) => current && { ...current, publishedSlug: slug })} />
            : <p className="meta">提交创意后，可在这里查看进度并试玩生成结果。</p>}
        </section>
      </div>
    </main>
  );
}

function JobProgress({ jobId, onSessionExpired, draftRevision, inDraft, onPublished }: {
  jobId: string; onSessionExpired: () => void; draftRevision?: number; inDraft: boolean; onPublished: (slug: string) => void;
}) {
  const [job, setJob] = useState<GenerationJob>();
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      try {
        const response = await requestApi('/api/jobs/' + encodeURIComponent(jobId), { signal: controller.signal });
        if (controller.signal.aborted) return;
        const latest = jobResponse.parse(response);
        setJob(latest);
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
  }, [jobId, onSessionExpired, draftRevision]);

  return (
    <section className="job-progress" aria-label="任务进度">
      <div className="job-details">
        {error && <p className="form-error" role="alert">{error}</p>}
        {!job && !error && <p role="status">正在读取任务…</p>}
        {job && <>
          <p role="status"><strong>{statuses[job.status]}</strong> · {steps[job.step] ?? job.step}
            {job.attempts > 0 && <> · 第 {job.attempts} 次领取</>}
          </p>
          {job.error && <p className="form-error" role="status">{job.error.message}</p>}
        </>}
        <details className="job-log">
          <summary>任务日志</summary>
          <p className="meta">任务 {jobId}</p>
          {job && <p className="chat-message">{job.prompt}</p>}
          {job && job.events.length > 0 && <ol className="job-events" aria-label="任务日志">
            {job.events.map((event, index) => <li key={index}>
              <strong>{event.agent}</strong> {event.summary}
            </li>)}
          </ol>}
        </details>
      </div>
      {!inDraft && job?.draftGameId && !job.result?.publication &&
        <Link to={'/studio/drafts/' + job.draftGameId}>继续编辑草稿</Link>}
      {job?.result && <VersionActions jobId={jobId} version={job.result} onSessionExpired={onSessionExpired}
        onPublished={onPublished} />}
    </section>
  );
}

function VersionActions({ jobId, version, onSessionExpired, onPublished }: {
  jobId: string;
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
  const [publication, setPublication] = useState(version.publication);
  const [publishBlocked, setPublishBlocked] = useState(false);
  const canPublish = version.canPublish !== false && !publishBlocked;
  const [availability, setAvailability] = useState(version.availability);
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
    if (!signal || signal.aborted) return;
    try {
      const latest = jobResponse.parse(await requestApi('/api/jobs/' + jobId, { signal })).result;
      if (signal.aborted || !latest || latest.versionId !== version.versionId) return;
      setAvailability(latest.availability);
      setPublishBlocked(latest.canPublish === false);
      setPublication(latest.publication);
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
        ...jsonPost({ versionId: version.versionId }), signal,
      });
      const result = publishResponse.parse(raw);
      if (result.gameId !== version.gameId || result.versionId !== version.versionId) throw new Error('Unexpected published version');
      if (!signal.aborted) {
        setPublication({ slug: result.slug, publishedAt: result.publishedAt });
        onPublished(result.slug);
      }
    } catch (error) {
      if (!signal.aborted) {
        report(error, setPublishError);
        if (error instanceof ApiError && error.code === 'PREVIEW_REQUIRED') setConfirmed(false);
        void refresh();
      }
    } finally {
      if (!signal.aborted) setPublishing(false);
    }
  }

  if (availability === 'revoked') return <p role="status">这个版本已下架。</p>;

  return <section className="version-actions" aria-label="游戏版本">
    {publication && <p role="status">已发布 · <Link to={'/play/' + publication.slug}>打开公开游戏</Link></p>}
    {!load && <button type="button" disabled={previewLoading} onClick={() => void openPreview()}>
      {previewLoading ? '正在加载预览…' : previewError ? '重试预览' : '预览游戏'}
    </button>}
    {previewError && <p className="form-error" role="alert">{previewError}</p>}
    {load && <>
      <h3>{load.title}</h3>
      <p className="instructions">{load.instructions}</p>
      <GameFrame key={load.round} entry={load.entry} title={load.title} onReady={markReady}
        onAssetDrawn={markAssetDrawn} onFailure={markFailed} retry={openPreview} renewRound={openPreview} />
      {!publication && previewReady && load.assetCheck && !assetDrawn &&
        <p role="status">请试玩，等附图显示在画面中后即可发布。</p>}
    </>}
    {!publication && !canPublish && <p className="meta">此版本当前不可发布。</p>}
    {!publication && canPublish && previewReady && confirmed && <button type="button" disabled={publishing} onClick={() => void publish()}>
      {publishing ? '发布中…' : '发布'}
    </button>}
    {publishError && <p className="form-error" role="alert">{publishError}</p>}
  </section>;
}
