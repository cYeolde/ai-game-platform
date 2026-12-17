import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { z } from 'zod';
import { interactionState } from '../../../packages/contracts/src/discovery.js';
import type { InteractionKind, InteractionState } from '../../../packages/contracts/src/discovery.js';
import { ApiError, displayError, requestApi } from './http.js';

const interactions = z.array(interactionState);
export type PlayerSession = { userId?: string | null; onSessionExpired: () => void };

export function useInteractions(ids: string, { userId, onSessionExpired }: PlayerSession) {
  const [loaded, setLoaded] = useState<{ userId: string; ids: string; values: Record<string, InteractionState> }>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!userId || !ids) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ gameIds: ids });
    void requestApi('/api/me/game-interactions?' + query, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        const values = Object.fromEntries(interactions.parse(result).map((state) => [state.gameId, state]));
        setLoaded({ userId, ids, values });
        setError('');
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else setError(displayError(failure));
      });
    return () => controller.abort();
  }, [ids, userId, attempt, onSessionExpired]);

  const values = loaded?.userId === userId && loaded?.ids === ids ? loaded?.values : undefined;
  return {
    values,
    error: userId ? error : '',
    retry: () => { setError(''); setAttempt((current) => current + 1); },
    change: (state: InteractionState) => setLoaded((current) => current && current.userId === userId && current.ids === ids
      ? { ...current, values: { ...current.values, [state.gameId]: state } } : current),
  };
}

export function InteractionButtons({ gameId, session, state, change, onSignIn, dock = false, likeCount }: {
  gameId: string;
  session: PlayerSession;
  state?: InteractionState;
  change: (state: InteractionState) => void;
  onSignIn?: () => void;
  dock?: boolean;
  likeCount?: number;
}) {
  const location = useLocation();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [likeDelta, setLikeDelta] = useState<{ base: number; delta: number }>();

  const displayedLikes = likeCount === undefined
    ? undefined
    : Math.max(0, likeCount + (likeDelta?.base === likeCount ? likeDelta.delta : 0));

  async function toggle(kind: InteractionKind) {
    if (!state || pending) return;
    const field = kind === 'like' ? 'liked' : 'bookmarked';
    const nextValue = !state[field];
    setPending(true);
    setError('');
    try {
      await requestApi('/api/games/' + gameId + '/' + kind, { method: state[field] ? 'DELETE' : 'PUT' });
      change({ ...state, [field]: nextValue });
      if (kind === 'like' && likeCount !== undefined) {
        const diff = nextValue ? 1 : -1;
        setLikeDelta((current) => ({
          base: likeCount,
          delta: (current?.base === likeCount ? current.delta : 0) + diff,
        }));
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) session.onSessionExpired();
      else setError(displayError(failure));
    } finally {
      setPending(false);
    }
  }

  const signIn = { from: location.pathname + location.search, fromDiscover: location.state?.fromDiscover === true };
  if (session.userId === null) {
    return <div className="interaction-actions">
      <Link className="action secondary" to="/login" state={signIn} onClick={onSignIn} aria-label="登录后点赞">
        <span className={dock ? 'dock-icon' : undefined} aria-hidden="true">♡</span> 点赞
        {displayedLikes !== undefined && <span className="interaction-count">{displayedLikes}</span>}
      </Link>
      <Link className="action secondary" to="/login" state={signIn} onClick={onSignIn} aria-label="登录后收藏">
        <span className={dock ? 'dock-icon' : undefined} aria-hidden="true">☆</span> 收藏
      </Link>
    </div>;
  }
  if (!state) return <div className="interaction-placeholder" aria-hidden="true" />;
  return <div className="interaction-actions">
    <button className="secondary like-btn" type="button" disabled={pending} aria-pressed={state.liked}
      onClick={() => void toggle('like')}>
      <span className={dock ? 'dock-icon' : undefined} aria-hidden="true">{state.liked ? '♥' : '♡'}</span> 点赞
      {displayedLikes !== undefined && <span className="interaction-count">{displayedLikes}</span>}
    </button>
    <button className="secondary bookmark-btn" type="button" disabled={pending} aria-pressed={state.bookmarked}
      onClick={() => void toggle('bookmark')}>
      <span className={dock ? 'dock-icon' : undefined} aria-hidden="true">{state.bookmarked ? '★' : '☆'}</span> 收藏
    </button>
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
