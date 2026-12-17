import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { draftResponse, workPage } from '../../../packages/contracts/src/studio.js';
import type { Draft } from '../../../packages/contracts/src/studio.js';
import { Create } from './create.js';
import { ApiError, displayError, requestApi } from './http.js';

type WorkPage = ReturnType<typeof workPage.parse>;

function WorkCoverImage({ src, alt, title }: { src: string | null; alt: string; title: string }) {
  const [failed, setFailed] = useState(false);
  return failed || !src ? <span className="work-cover-label">{title}</span>
    : <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} />;
}

export function DraftRoute({ onSessionExpired }: { onSessionExpired: () => void }) {
  const { gameId = '' } = useParams();
  return <DraftEditor key={gameId} gameId={gameId} onSessionExpired={onSessionExpired} />;
}

function DraftEditor({ gameId, onSessionExpired }: { gameId: string; onSessionExpired: () => void }) {
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void requestApi('/api/studio/drafts/' + encodeURIComponent(gameId), { signal: controller.signal })
      .then((value) => { if (!controller.signal.aborted) setDraft(draftResponse.parse(value)); })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else setError(displayError(failure));
      });
    return () => controller.abort();
  }, [gameId, attempt, onSessionExpired]);

  if (draft) return <Create initialDraft={draft} onSessionExpired={onSessionExpired} />;
  return <main className="container">
    <div style={{ marginBottom: '16px' }}>
      <Link className="back-link" to="/studio/works">← 返回作品管理</Link>
    </div>
    {error ? <div className="notice" role="alert"><p>{error}</p>
      <button onClick={() => { setError(''); setAttempt(attempt + 1); }}>重试</button>
    </div> : <p className="meta" role="status">正在读取草稿…</p>}
  </main>;
}

export function WorksRoute({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [params] = useSearchParams();
  const tab = params.get('tab') === 'published' ? 'published' : 'drafts';
  return <Works key={tab} tab={tab} onSessionExpired={onSessionExpired} />;
}

function Works({ tab, onSessionExpired }: { tab: 'drafts' | 'published'; onSessionExpired: () => void }) {
  const [page, setPage] = useState<WorkPage>();
  const [cursor, setCursor] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [deletions, setDeletions] = useState<Record<string, { pending: boolean; error?: string }>>({});

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ tab });
    if (cursor) query.set('cursor', cursor);
    void requestApi('/api/studio/works?' + query, { signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted) return;
        const next = workPage.parse(value);
        setPage((current) => ({ ...next, items: [...(current?.items ?? []), ...next.items] }));
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else setError(displayError(failure));
      })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [tab, cursor, attempt, onSessionExpired]);

  const statuses = { pending: '等待生成', running: '生成中', succeeded: '可预览', failed: '生成失败' };

  async function deleteDraft(gameId: string) {
    setDeletions((current) => ({ ...current, [gameId]: { pending: true } }));
    try {
      await requestApi('/api/studio/drafts/' + gameId, { method: 'DELETE' });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        onSessionExpired();
        return;
      }
      if (!(failure instanceof ApiError && failure.code === 'DRAFT_NOT_FOUND')) {
        setDeletions((current) => ({ ...current, [gameId]: { pending: false, error: displayError(failure) } }));
        return;
      }
    }
    setPage((current) => current && { ...current, items: current.items.filter((work) => work.gameId !== gameId) });
    setDeletions((current) => {
      const next = { ...current };
      delete next[gameId];
      return next;
    });
  }

  function statusInfo(work: WorkPage['items'][number]) {
    if (tab === 'published') return { label: '已发布', dot: 'live' };
    if (work.latestJob?.availability === 'revoked') return { label: '版本已撤下', dot: 'failed' };
    if (!work.latestJob) return { label: '草稿', dot: '' };
    const dot = work.latestJob.status === 'failed' ? 'failed'
      : work.latestJob.status === 'running' || work.latestJob.status === 'pending' ? 'running' : 'live';
    return { label: statuses[work.latestJob.status], dot };
  }

  return <main className="container management page-enter">
    <div className="page-heading">
      <h1>作品管理</h1>
      <Link className="action" to="/studio"><span aria-hidden="true">＋ </span>新建创作</Link>
    </div>
    <nav className="page-tabs" aria-label="作品状态">
      <Link to="/studio/works" aria-current={tab === 'drafts' ? 'page' : undefined}>草稿</Link>
      <Link to="/studio/works?tab=published" aria-current={tab === 'published' ? 'page' : undefined}>已发布</Link>
      <Link to="/me/bookmarks">我的收藏</Link>
    </nav>
    {page?.items.length ? <ul className="work-grid">
      {page.items.map((work) => {
        const badge = statusInfo(work);
        const deletion = deletions[work.gameId];
        const cover = work.assetId ? '/api/assets/' + work.assetId : work.coverUrl;
        return <li key={work.gameId} className="work-card">
          <div className="work-cover">
            <span className="work-status-badge">
              <span className={`work-dot ${badge.dot}`} />{badge.label}
            </span>
            <WorkCoverImage key={cover} src={cover} alt={tab === 'published' ? '游戏封面' : '草稿附图'} title={work.title} />
          </div>
          <div className="work-card-body">
            <div>
              <h2>{work.title}</h2>
              <p className="meta">
                {badge.label} · <time dateTime={work.updatedAt}>{new Date(work.updatedAt).toLocaleDateString('zh-CN')}</time>
              </p>
            </div>
            <div className="work-card-footer">
              <span className="meta">{tab === 'published' ? '公开可玩' : '创作者私有'}</span>
              <div className="work-card-actions">
                <Link className={tab === 'published' ? 'action secondary' : 'action'}
                  to={tab === 'published' ? '/play/' + work.slug : '/studio/drafts/' + work.gameId}>
                  {tab === 'published' ? '查看作品' : '继续编辑'}
                </Link>
                {tab === 'published' && <Link className="action" to={'/studio/drafts/' + work.gameId}>继续迭代</Link>}
                {tab === 'drafts' && <button type="button" className="secondary work-delete" disabled={deletion?.pending}
                  onClick={() => void deleteDraft(work.gameId)}>{deletion?.pending ? '删除中…' : '删除'}</button>}
              </div>
            </div>
            {deletion?.error && <p className="form-error" role="alert">{deletion.error}</p>}
          </div>
        </li>;
      })}
    </ul> : page && <div className="notice">{tab === 'drafts' ? '还没有保存的草稿。' : '还没有已发布的作品。'}</div>}
    {busy && <p className="meta" role="status">正在加载作品…</p>}
    {error && <div className="notice" role="alert">
      <p>{error}</p>
      <button onClick={() => { setError(''); setBusy(true); setAttempt(attempt + 1); }}>重试</button>
    </div>}
    {page?.nextCursor && !error && <div className="feed-status">
      <button className="secondary" disabled={busy}
        onClick={() => { setBusy(true); setCursor(page.nextCursor ?? undefined); }}>加载更多</button>
    </div>}
  </main>;
}
