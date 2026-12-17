import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { gameDetailSchema } from '../../../packages/contracts/src/play.js';
import type { PlayEvent, PlayLoadErrorCode } from '../../../packages/contracts/src/play.js';
import type { z } from 'zod';
import { GameFrame, LoadError, ManifestLoadError, loadManifest } from './game-frame.js';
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

export function Play({ slug }: { slug: string }) {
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

  return (
    <main className="container play-page">
      <Link className="back-link" to="/">← 返回首页</Link>
      <h1>{load.phase === 'loaded' ? load.game.title : '游玩'}</h1>
      {load.phase === 'loading' && <div className="notice" role="status">正在加载游戏…</div>}
      {load.phase === 'failed' && <LoadError retry={retry} code={load.code} />}
      {load.phase === 'loaded' && <>
        <p className="instructions">{load.game.instructions}</p>
        <GameFrame entry={load.entry} title={load.game.title} retry={retry} renewRound={retry}
          onReady={() => load.report({ eventType: 'load_ready', durationMs: Math.round(performance.now() - load.startedAt) })}
          onFailure={(errorCode) => load.report({ eventType: 'load_error', errorCode })}
          onGameOver={() => load.report({ eventType: 'game_over' })} />
      </>}
    </main>
  );
}
