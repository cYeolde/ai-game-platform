import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { jobHistory, versionHistory } from '../../../packages/contracts/src/studio.js';
import { ApiError, displayError, requestApi } from './http.js';
import { ImageUploadField } from './image-upload.js';

export type Versions = ReturnType<typeof versionHistory.parse>;
type Jobs = ReturnType<typeof jobHistory.parse>;

export function useHistory(gameId: string | undefined, revision: string, expired: () => void) {
  const [data, setData] = useState<{ gameId: string; versions: Versions; jobs: Jobs }>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!gameId) return;
    const controller = new AbortController();
    const route = '/api/games/' + gameId;
    void Promise.all([
      requestApi(route + '/versions', { signal: controller.signal }),
      requestApi(route + '/jobs', { signal: controller.signal }),
    ]).then(([versions, jobs]) => {
      if (!controller.signal.aborted) {
        setData({ gameId, versions: versionHistory.parse(versions), jobs: jobHistory.parse(jobs) });
        setError('');
      }
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) expired();
      else setError(displayError(failure));
    });
    return () => controller.abort();
  }, [gameId, revision, refresh, expired]);
  const current = data && data.gameId === gameId ? data : undefined;

  async function more(kind: 'versions' | 'jobs') {
    const cursor = current?.[kind].nextCursor;
    if (!cursor || !gameId) return;
    try {
      const result = await requestApi('/api/games/' + gameId + '/' + kind + '?cursor=' + encodeURIComponent(cursor));
      setData((previous) => {
        if (!previous || previous.gameId !== gameId || previous[kind].nextCursor !== cursor) return previous;
        if (kind === 'versions') {
          const next = versionHistory.parse(result);
          return { ...previous, versions: { ...next, items: [...previous.versions.items, ...next.items] } };
        }
        const next = jobHistory.parse(result);
        return { ...previous, jobs: { ...next, items: [...previous.jobs.items, ...next.items] } };
      });
      setError('');
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) expired();
      else setError(displayError(failure));
    }
  }
  return { ...current, error, reload: () => setRefresh((value) => value + 1), more };
}

const statusLabels = { pending: '等待领取', running: '生成中', succeeded: '已完成', failed: '生成失败' };
const modeLabels = { create: '创作', iterate: '迭代', remix: 'Remix' };

export function StudioHistory({ jobs, versions, jobId, selectJob, more }: {
  jobs: Jobs; versions: Versions; jobId?: string; selectJob: (id: string) => void; more: () => void;
}) {
  function versionLabel(id: string | null) {
    const item = versions.items.find((version) => version.versionId === id);
    return item ? 'v' + item.versionNumber : null;
  }
  return <section className="glass-card progress-card" aria-label="需求历史">
    <h2>需求历史</h2>
    {jobs.items.length > 0 && <ol className="studio-rounds">
      {[...jobs.items].reverse().map((job) => <li key={job.jobId}>
        <button type="button" className="secondary" aria-pressed={job.jobId === jobId} onClick={() => selectJob(job.jobId)}>
          {modeLabels[job.mode]} · {statusLabels[job.status]} {versionLabel(job.resultVersionId)}
        </button>
        <p>{job.instruction}</p>
        {job.changeSummary && <small>{job.changeSummary}</small>}
      </li>)}
    </ol>}
    {jobs.nextCursor && <button type="button" className="secondary" onClick={more}>加载更早的需求</button>}
  </section>;
}

export function IterationComposer({ versionNumber, busy, submit }: {
  versionNumber: number; busy: boolean;
  submit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return <form className="glass-card creator-form composer" onSubmit={submit}>
    <div className="form-field">
      <label htmlFor="iteration-instruction">修改需求</label>
      <textarea required id="iteration-instruction" name="instruction" maxLength={4000} rows={4} disabled={busy}
        placeholder={'基于 v' + versionNumber + ' 描述要修改的玩法或画面'} />
    </div>
    <ImageUploadField
      id="iteration-image"
      label="替换附图"
      hint="可选 · 最大 5 MiB"
      accept="image/png,image/jpeg,image/webp"
      disabled={busy}
    />
    <label className="remove-asset">
      <input type="checkbox" name="removeAsset" disabled={busy} />移除基版附图
    </label>
    <button disabled={busy}>生成下一版</button>
  </form>;
}
