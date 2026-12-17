import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { jobHistory, versionHistory } from '../../../packages/contracts/src/studio.js';
import { ApiError, displayError, requestApi } from './http.js';
import { ImageUploadField } from './image-upload.js';
import type { SelectedImageFile } from './image-upload.js';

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
  return <section className="glass-card history-card" aria-label="创作历史">
    <div className="history-card-head">
      <h2>创作历史</h2>
      <span className="history-count-pill">{jobs.items.length} 条记录</span>
    </div>
    {jobs.items.length > 0 && <ol className="studio-rounds">
      {[...jobs.items].reverse().map((job) => {
        const isSelected = job.jobId === jobId;
        const version = versionLabel(job.resultVersionId);
        return <li key={job.jobId} className={`studio-round-item is-${job.status}${isSelected ? ' is-active' : ''}`}>
          <span className="round-timeline-dot" aria-hidden="true" />
          <div className="round-card">
            <div className="round-card-top">
              <button type="button" className="round-select-btn" aria-pressed={isSelected} onClick={() => selectJob(job.jobId)}>
                <span className="round-mode-chip">{modeLabels[job.mode]}</span>
                <span className={`round-status-text is-${job.status}`}>{statusLabels[job.status]}</span>
                {version && <span className="round-version-chip">{version}</span>}
              </button>
              {isSelected && <span className="round-viewing-tag">当前</span>}
            </div>
            <p className="round-instruction">{job.instruction}</p>
            {job.changeSummary && <small className="round-summary">{job.changeSummary}</small>}
          </div>
        </li>;
      })}
    </ol>}
    {jobs.nextCursor && (
      <div className="history-more-row">
        <button type="button" className="secondary history-more-btn" onClick={more}>加载更早的记录</button>
      </div>
    )}
  </section>;
}

function IterationAssetSlot({ versionNumber, baseHasAsset, baseAssetId, busy, onAssetChange }: {
  versionNumber: number;
  baseHasAsset: boolean;
  baseAssetId: string | null;
  busy: boolean;
  onAssetChange?: () => void;
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  const [selectedFile, setSelectedFile] = useState<SelectedImageFile | null>(null);
  const [removed, setRemoved] = useState(false);

  useEffect(() => () => {
    if (selectedFile) URL.revokeObjectURL(selectedFile.url);
  }, [selectedFile]);

  useEffect(() => {
    const form = slotRef.current?.closest('form');
    if (!form) return;
    function handleReset() {
      setSelectedFile((current) => {
        if (current) URL.revokeObjectURL(current.url);
        return null;
      });
      setRemoved(false);
    }
    form.addEventListener('reset', handleReset);
    return () => form.removeEventListener('reset', handleReset);
  }, []);

  function handleFileChange(file: File | undefined) {
    setSelectedFile((current) => {
      if (current) URL.revokeObjectURL(current.url);
      return file ? { name: file.name, size: file.size, url: URL.createObjectURL(file) } : null;
    });
    if (file) setRemoved(false);
    onAssetChange?.();
  }

  function handleRemoveInherited() {
    if (busy) return;
    setRemoved(true);
    onAssetChange?.();
  }

  function handleRestoreInherited() {
    if (busy) return;
    setRemoved(false);
    onAssetChange?.();
  }

  const policy = selectedFile ? 'replace' : baseHasAsset && removed ? 'remove' : 'inherit';
  const label = baseHasAsset ? '本版附图' : '添加附图';
  const hint = selectedFile
    ? (baseHasAsset ? `将替换 v${versionNumber} 附图` : '将加入下一版')
    : baseHasAsset
      ? (removed ? '下一版不使用附图' : `沿用自 v${versionNumber}`)
      : '可选 · 最大 5 MiB';

  const inherited = baseHasAsset && !removed && !selectedFile ? {
    url: baseAssetId ? '/api/assets/' + baseAssetId : undefined,
    title: `沿用 v${versionNumber} 附图`,
    subtitle: '保持不变，可拖入新图替换或点击右侧移除',
    badge: '当前沿用',
    removeLabel: `移除 v${versionNumber} 附图`,
    onRemove: handleRemoveInherited,
  } : null;

  return (
    <div ref={slotRef} className="iteration-asset-slot">
      <input type="hidden" name="assetPolicy" value={policy} />
      <ImageUploadField
        id="iteration-image"
        label={label}
        hint={hint}
        hintAccent={Boolean(selectedFile)}
        selectedNote={baseHasAsset ? `将替换 v${versionNumber} 附图` : '将加入下一版'}
        accept="image/png,image/jpeg,image/webp"
        disabled={busy}
        file={selectedFile}
        inherited={inherited}
        clearLabel={baseHasAsset ? `撤销新图，恢复 v${versionNumber} 附图` : '移除已选图片'}
        onFileChange={handleFileChange}
      />
      {baseHasAsset && removed && !selectedFile && (
        <div className="asset-removed-bar" role="status">
          <span>已移除 v{versionNumber} 附图，下一版将不使用图片</span>
          <button type="button" className="asset-restore-btn" disabled={busy} onClick={handleRestoreInherited}>
            恢复 v{versionNumber} 附图
          </button>
        </div>
      )}
    </div>
  );
}

export function IterationComposer({ versionId, versionNumber, baseHasAsset, baseAssetId, busy, submit, onAssetChange }: {
  versionId: string;
  versionNumber: number;
  baseHasAsset: boolean;
  baseAssetId: string | null;
  busy: boolean;
  submit: (event: FormEvent<HTMLFormElement>) => void;
  onAssetChange?: () => void;
}) {
  return <form className="glass-card creator-form composer" onSubmit={submit}>
    <div className="form-field">
      <div className="composer-label-row">
        <label htmlFor="iteration-instruction">修改需求</label>
        <span className="upload-hint-tag">基于 v{versionNumber}</span>
      </div>
      <textarea required id="iteration-instruction" name="instruction" maxLength={4000} rows={4} disabled={busy}
        placeholder={'基于 v' + versionNumber + ' 描述要修改的玩法、难度或画面效果'} />
    </div>
    <IterationAssetSlot
      key={versionId}
      versionNumber={versionNumber}
      baseHasAsset={baseHasAsset}
      baseAssetId={baseAssetId}
      busy={busy}
      onAssetChange={onAssetChange}
    />
    <div className="form-actions">
      <button disabled={busy}>{busy ? '生成中…' : '生成下一版'}</button>
    </div>
  </form>;
}
