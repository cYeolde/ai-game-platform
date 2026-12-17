import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { gamePage } from '../../../packages/contracts/src/discovery.js';
import type { GamePage } from '../../../packages/contracts/src/discovery.js';
import { ApiError, displayError, requestApi } from './http.js';

export function Bookmarks({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [page, setPage] = useState<GamePage>();
  const [request, setRequest] = useState<{ cursor?: string }>({});
  const [busy, setBusy] = useState(true);
  const [removing, setRemoving] = useState<string>();
  const [error, setError] = useState('');
  const [removalError, setRemovalError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const query = request.cursor ? '?' + new URLSearchParams({ cursor: request.cursor }) : '';
    void requestApi('/api/me/bookmarks' + query, { signal: controller.signal })
      .then((body) => {
        if (controller.signal.aborted) return;
        const next = gamePage.parse(body);
        setPage((current) => ({ ...next, items: [...(request.cursor ? current?.items ?? [] : []), ...next.items] }));
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else setError(displayError(failure));
      })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [request, onSessionExpired]);

  function load(cursor?: string) {
    setBusy(true);
    setError('');
    setRequest({ cursor });
  }

  async function remove(gameId: string) {
    if (removing) return;
    setRemoving(gameId);
    setRemovalError('');
    try {
      await requestApi('/api/games/' + gameId + '/bookmark', { method: 'DELETE' });
      setPage((current) => current && { ...current, items: current.items.filter((game) => game.id !== gameId) });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
      else if (failure instanceof ApiError && failure.status === 404) load();
      else setRemovalError(displayError(failure));
    } finally {
      setRemoving(undefined);
    }
  }

  return <main className="container management page-enter">
    <div className="page-heading">
      <h1>我的收藏</h1>
      <div className="form-actions">
        <Link className="action secondary" to="/studio/works">作品管理</Link>
        <Link className="action" to="/discover">发现游戏</Link>
      </div>
    </div>
    {page?.items.length ? <ul className="work-grid">
      {page.items.map((game) => <li key={game.id} className="work-card bookmark-card">
        <Link className="bookmark-link-wrap" to={'/play/' + game.slug}>
          <div className="work-cover" style={{ backgroundColor: game.themeColor }}>
            <img src={game.coverUrl} alt="" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />
            <span className="work-status-badge"><span className="work-dot live" />已收藏</span>
            <span className="glass-play-overlay" aria-hidden="true">
              <span className="glass-play-pill">▶ 开始玩</span>
            </span>
          </div>
          <div className="card-content">
            <h2>{game.title}</h2>
            <p className="card-author">{game.author}</p>
          </div>
        </Link>
        <div className="work-card-footer bookmark-card-footer">
          <span className="meta">
            <time dateTime={game.publishedAt}>{new Date(game.publishedAt).toLocaleDateString('zh-CN')}</time>
          </span>
          <button className="secondary" disabled={busy || !!removing} onClick={() => void remove(game.id)}>取消收藏</button>
        </div>
      </li>)}
    </ul> : page && !page.nextCursor && <div className="notice">还没有收藏的游戏。去发现广场试玩并收藏喜欢的作品吧。</div>}
    {busy && <p className="meta" role="status">正在加载收藏…</p>}
    {removalError && <p className="form-error" role="alert">{removalError}</p>}
    {error && <div className="notice" role="alert"><p>{error}</p>
      <button onClick={() => load(request.cursor)}>重试</button>
    </div>}
    {page?.nextCursor && !error && <div className="feed-status">
      <button className="secondary" disabled={busy || !!removing}
        onClick={() => load(page.nextCursor ?? undefined)}>加载更多</button>
    </div>}
  </main>;
}
