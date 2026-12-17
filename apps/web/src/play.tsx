import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { gameDetailSchema } from '../../../packages/contracts/src/play.js';
import type { PlayEvent, PlayLoadErrorCode } from '../../../packages/contracts/src/play.js';
import type { z } from 'zod';
import { GameFrame, LoadError, ManifestLoadError, loadManifest } from './game-frame.js';
import { InteractionButtons, useInteractions } from './interactions.js';
import type { PlayerSession } from './interactions.js';
import { jsonPost, readJson } from './http.js';

type GameDetail = z.infer<typeof gameDetailSchema>;
type PlayEventData =
  | { eventType: 'load_start' | 'game_over' }
  | { eventType: 'load_ready'; durationMs: number }
  | { eventType: 'load_error'; errorCode: PlayLoadErrorCode };
type GameLoad = { phase: 'loading' } | { phase: 'failed'; code?: PlayLoadErrorCode }
  | { phase: 'loaded'; game: GameDetail; entry: URL; report: (event: PlayEventData) => void; startedAt: number };

function trackRound(game: GameDetail) {
  const target = { playSessionId: crypto.randomUUID(), gameId: game.id, versionId: game.versionId };
  const sent = new Set<PlayEvent['eventType']>();
  return (event: PlayEventData) => {
    if (sent.has(event.eventType)) return;
    sent.add(event.eventType);
    void fetch('/api/play-events', { ...jsonPost({ ...target, ...event }), credentials: 'omit', keepalive: true })
      .catch(() => {});
  };
}

export function Play({ slug, nextSlug, loadNext, session }: {
  slug: string;
  nextSlug?: string;
  loadNext?: (signal: AbortSignal) => Promise<string | undefined>;
  session: PlayerSession;
}) {
  const navigate = useNavigate();
  const nextRequest = useRef<AbortController | null>(null);
  const [nextStatus, setNextStatus] = useState<'loading' | 'end' | 'failed'>();
  useEffect(() => () => nextRequest.current?.abort(), []);

  async function advance() {
    if (!loadNext || nextRequest.current) return;
    const controller = new AbortController();
    nextRequest.current = controller;
    setNextStatus('loading');
    try {
      const next = await loadNext(controller.signal);
      if (controller.signal.aborted) return;
      if (next) navigate('/play/' + next, { state: { fromDiscover: true } });
      else setNextStatus('end');
    } catch {
      if (!controller.signal.aborted) setNextStatus('failed');
    } finally {
      nextRequest.current = null;
    }
  }

  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<GameLoad>({ phase: 'loading' });

  useEffect(() => {
    const controller = new AbortController();

    async function loadGame() {
      let report: ReturnType<typeof trackRound> | undefined;
      try {
        const raw = await readJson(`/api/games/${encodeURIComponent(slug)}`, controller.signal);
        const game = gameDetailSchema.parse(raw);
        if (controller.signal.aborted) return;
        report = trackRound(game);
        const startedAt = performance.now();
        report({ eventType: 'load_start' });
        const { entry } = await loadManifest({ gameId: game.id, ...game }, controller.signal);
        if (!controller.signal.aborted) setLoad({ phase: 'loaded', game, entry, report, startedAt });
      } catch (error) {
        if (controller.signal.aborted) return;
        const code = error instanceof ManifestLoadError ? error.code : undefined;
        if (report) report({ eventType: 'load_error', errorCode: code ?? 'MANIFEST_UNAVAILABLE' });
        setLoad({ phase: 'failed', code });
      }
    }

    void loadGame();
    return () => controller.abort();
  }, [slug, attempt]);

  function retry() {
    setLoad({ phase: 'loading' });
    setAttempt((current) => current + 1);
  }

  const sandboxLabel = load.phase === 'loaded' ? '安全沙箱运行中'
    : load.phase === 'failed' ? '沙箱加载异常' : '正在连接远端沙箱';

  return (
    <main className="container play-page page-enter">
      <div className="play-topbar">
        <Link className="back-link" to="/discover"><span aria-hidden="true">← </span>返回发现</Link>
        <div className="sandbox-pill">
          <span className={`status-dot ${load.phase}`} aria-hidden="true" />
          <span>{sandboxLabel}</span>
        </div>
      </div>

      <div className="play-stage-row">
        <div className="play-canvas-shell">
          {load.phase === 'loading' && <div className="stage-placeholder" role="status">正在加载游戏…</div>}
          {load.phase === 'failed' && <LoadError retry={retry} code={load.code} />}
          {load.phase === 'loaded' && <GameFrame entry={load.entry} title={load.game.title} retry={retry} renewRound={retry}
            onReady={() => load.report({ eventType: 'load_ready', durationMs: Math.round(performance.now() - load.startedAt) })}
            onFailure={(errorCode) => load.report({ eventType: 'load_error', errorCode })}
            onGameOver={() => load.report({ eventType: 'game_over' })} />}
        </div>

        {(load.phase === 'loaded' || nextSlug || loadNext) && (
          <aside className="play-dock" aria-label="游玩互动栏">
            {load.phase === 'loaded' && <PlayInteractions key={load.game.id} gameId={load.game.id} session={session} />}
            {nextSlug && (
              <Link className="action secondary dock-action" to={`/play/${nextSlug}`} state={{ fromDiscover: true }}>
                <span className="dock-icon" aria-hidden="true">↓</span>
                <span>下一款</span>
              </Link>
            )}
            {!nextSlug && loadNext && nextStatus !== 'end' && (
              <button className="secondary dock-action" type="button" disabled={nextStatus === 'loading'}
                onClick={() => void advance()}>
                <span className="dock-icon" aria-hidden="true">↓</span>
                <span>{nextStatus === 'loading' ? '加载中…' : '下一款'}</span>
              </button>
            )}
            {nextStatus === 'end' && <p className="dock-status" role="status">已浏览全部作品。</p>}
            {nextStatus === 'failed' && <p className="form-error dock-status" role="alert">暂时无法加载下一款，请重试。</p>}
          </aside>
        )}
      </div>

      <section className="play-meta-strip" aria-label="游玩指南">
        <div className="play-title-block">
          <h1>{load.phase === 'loaded' ? load.game.title : '游玩'}</h1>
          {load.phase === 'loaded' && (
            <div className="play-badges">
              <span className="author-pill">{load.game.author}</span>
              <ul className="tags" aria-label="游戏标签">
                {load.game.createSample && <li>AI 生成</li>}
                {load.game.tags.map((tag) => <li key={tag}>{tag}</li>)}
              </ul>
              <span className="meta">
                <time dateTime={load.game.publishedAt}>{new Date(load.game.publishedAt).toLocaleDateString('zh-CN')}</time>
              </span>
            </div>
          )}
        </div>
        {load.phase === 'loaded' && (
          <div className="play-guide-inline">
            <h2>怎么玩</h2>
            <p className="instructions">{load.game.instructions}</p>
          </div>
        )}
      </section>
    </main>
  );
}

function PlayInteractions({ gameId, session }: { gameId: string; session: PlayerSession }) {
  const state = useInteractions(gameId, session);
  return <>
    <InteractionButtons key={session.userId ?? 'guest'} gameId={gameId} session={session}
      state={state.values?.[gameId]} change={state.change} dock />
    {state.error && <div role="alert" className="dock-status"><p>{state.error}</p><button onClick={state.retry}>重试互动状态</button></div>}
  </>;
}
