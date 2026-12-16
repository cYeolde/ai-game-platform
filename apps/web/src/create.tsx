import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { assetResponse, imageMediaTypes, jobAccepted, jobInput, jobResponse, maxImageBytes } from '../../../packages/contracts/src/create.js';
import type { GenerationJob } from '../../../packages/contracts/src/create.js';
import { ApiError, displayError, jsonPost, requestApi } from './http.js';

const statuses = { pending: '等待领取', running: '处理中', failed: '任务结束', succeeded: '完成' };
const steps: Record<string, string> = { queued: '排队', checking_input: '检查创意与素材', planning: '规划' };

export function Create({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [params, setParams] = useSearchParams();
  const jobId = params.get('job');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const form = event.currentTarget;
    const input = new FormData(form);
    const image = input.get('image');
    setSubmitError('');
    setSubmitting(true);
    try {
      const draft = jobInput.safeParse({ prompt: input.get('prompt') });
      if (!draft.success) throw new ApiError(400, '请输入 1–4000 个字符的有效游戏创意。');
      let assetId: string | undefined;
      if (image instanceof File && image.name) {
        if (image.size > maxImageBytes) throw new ApiError(413, '图片不能超过 5 MiB。');
        const body = new FormData();
        body.append('image', image);
        assetId = assetResponse.parse(await requestApi('/api/assets', { method: 'POST', body })).assetId;
      }
      const response = await requestApi('/api/jobs', jsonPost({ prompt: draft.data.prompt, assetId }));
      form.reset();
      setParams({ job: jobAccepted.parse(response).jobId });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else setSubmitError(displayError(error));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="container account-layout">
      <section className="account-panel create-panel" aria-labelledby="create-title">
        <h1 id="create-title">创作游戏</h1>
        {jobId && <JobProgress key={jobId} jobId={jobId} onSessionExpired={onSessionExpired} />}
        <form className="creator-form composer" onSubmit={submit}>
          <label>游戏创意<textarea name="prompt" rows={4} maxLength={4000} required
            placeholder="描述玩法、操作和获胜条件。例如，移动篮子接住星星，30 秒内收集 10 颗。" /></label>
          <label>附图（可选，最大 5 MiB）<input name="image" type="file" accept={imageMediaTypes.join(',')} /></label>
          {submitError && <p className="form-error" role="alert">{submitError}</p>}
          <button disabled={submitting}>{submitting ? '提交中…' : '提交创意'}</button>
        </form>
      </section>
    </main>
  );
}

function JobProgress({ jobId, onSessionExpired }: { jobId: string; onSessionExpired: () => void }) {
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
  }, [jobId, onSessionExpired]);

  return (
    <section className="job-progress" aria-label="任务进度">
      {job && <p className="chat-message">{job.prompt}</p>}
      <div className="job-details">
        <p className="job-id">任务 {jobId}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        {!job && !error && <p role="status">正在读取任务…</p>}
        {job && <>
          <p role="status"><strong>{statuses[job.status]}</strong> · {steps[job.step] ?? job.step}
            {job.attempts > 0 && <> · 第 {job.attempts} 次领取</>}
          </p>
          {job.events.length > 0 && <ol className="job-events" aria-label="任务日志">
            {job.events.map((event, index) => <li key={index}>
              <span>{event.agent}</span> {event.summary}
            </li>)}
          </ol>}
          {job.error && <p className="form-error" role="status">{job.error.message}</p>}
        </>}
      </div>
    </section>
  );
}
