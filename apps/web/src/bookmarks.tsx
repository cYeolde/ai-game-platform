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

  return <main className="container management">
    <div className="page-heading"><h1>我的收藏</h1><Link className="action secondary" to="/">发现游戏</Link></div>
    {page?.items.length ? <ul className="work-list">
      {page.items.map((game) => <li key={game.id}>
        <Link className="bookmark-game" to={'/play/' + game.slug}>
          <span className="bookmark-cover" style={{ backgroundColor: game.themeColor }}>
            <img src={game.coverUrl} alt="" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />
          </span>
          <span><strong>{game.title}</strong><span className="meta">{game.author}</span></span>
        </Link>
        <button className="secondary" disabled={busy || !!removing} onClick={() => void remove(game.id)}>取消收藏</button>
      </li>)}
    </ul> : page && !page.nextCursor && <p className="notice">还没有收藏的游戏。</p>}
    {busy && <p role="status">正在加载收藏…</p>}
    {removalError && <p className="form-error" role="alert">{removalError}</p>}
    {error && <div className="notice" role="alert"><p>{error}</p>
      <button onClick={() => load(request.cursor)}>重试</button>
    </div>}
    {page?.nextCursor && !error && <button className="secondary" disabled={busy || !!removing}
      onClick={() => load(page.nextCursor ?? undefined)}>加载更多</button>}
  </main>;
}
