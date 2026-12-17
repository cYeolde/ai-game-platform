import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { draftResponse, workPage } from '../../../packages/contracts/src/studio.js';
import type { Draft } from '../../../packages/contracts/src/studio.js';
import { Create } from './create.js';
import { ApiError, displayError, requestApi } from './http.js';

type WorkPage = ReturnType<typeof workPage.parse>;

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
    <Link className="back-link" to="/studio/works">返回作品管理</Link>
    {error ? <div className="notice" role="alert"><p>{error}</p>
      <button onClick={() => { setError(''); setAttempt(attempt + 1); }}>重试</button>
    </div> : <p role="status">正在读取草稿…</p>}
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
  return <main className="container management">
    <div className="page-heading"><h1>作品管理</h1><Link className="action" to="/studio">新建创作</Link></div>
    <nav className="page-tabs" aria-label="作品状态">
      <Link to="/studio/works" aria-current={tab === 'drafts' ? 'page' : undefined}>草稿</Link>
      <Link to="/studio/works?tab=published" aria-current={tab === 'published' ? 'page' : undefined}>已发布</Link>
    </nav>
    {page?.items.length ? <ul className="work-list">
      {page.items.map((work) => <li key={work.gameId}>
        <div>
          <h2>{work.title}</h2>
          <p className="meta">{tab === 'published' ? '已发布' : work.latestJob?.availability === 'revoked'
            ? '版本已撤下' : work.latestJob ? statuses[work.latestJob.status] : '草稿'}
            {' · '}<time dateTime={work.updatedAt}>{new Date(work.updatedAt).toLocaleDateString('zh-CN')}</time></p>
        </div>
        <Link className="action secondary" to={tab === 'published' ? '/play/' + work.slug : '/studio/drafts/' + work.gameId}>
          {tab === 'published' ? '查看作品' : '继续编辑'}
        </Link>
      </li>)}
    </ul> : page && <p className="notice">{tab === 'drafts' ? '还没有保存的草稿。' : '还没有已发布的作品。'}</p>}
    {busy && <p role="status">正在加载作品…</p>}
    {error && <div className="notice" role="alert">
      <p>{error}</p>
      <button onClick={() => { setError(''); setBusy(true); setAttempt(attempt + 1); }}>重试</button>
    </div>}
    {page?.nextCursor && !error && <button className="secondary" disabled={busy}
      onClick={() => { setBusy(true); setCursor(page.nextCursor ?? undefined); }}>加载更多</button>}
  </main>;
}
