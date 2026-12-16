import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { gameDetailSchema } from '../../../packages/contracts/src/play.js';
import type { z } from 'zod';
import { GameFrame, LoadError, loadManifest } from './game-frame.js';
import { readJson } from './http.js';

type GameDetail = z.infer<typeof gameDetailSchema>;
type GameLoad = { phase: 'loading' | 'failed' } | { phase: 'loaded'; game: GameDetail; entry: URL };
export function Play({ slug }: { slug: string }) {
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<GameLoad>({ phase: 'loading' });

  useEffect(() => {
    const controller = new AbortController();

    async function loadGame() {
      try {
        const raw = await readJson(`/api/games/${encodeURIComponent(slug)}`, controller.signal);
        const game = gameDetailSchema.parse(raw);
        const { entry } = await loadManifest({ gameId: game.id, ...game }, controller.signal);
        if (!controller.signal.aborted) setLoad({ phase: 'loaded', game, entry });
      } catch {
        if (!controller.signal.aborted) setLoad({ phase: 'failed' });
      }
    }

    void loadGame();
    return () => controller.abort();
  }, [slug, attempt]);

  function retry() {
    setLoad({ phase: 'loading' });
    setAttempt(attempt + 1);
  }

  return (
    <main className="container play-page">
      <Link className="back-link" to="/">← 返回首页</Link>
      <h1>{load.phase === 'loaded' ? load.game.title : '游玩'}</h1>
      {load.phase === 'loading' && <div className="notice" role="status">正在加载游戏…</div>}
      {load.phase === 'failed' && <LoadError retry={retry} />}
      {load.phase === 'loaded' && <>
        <p className="instructions">{load.game.instructions}</p>
        <GameFrame entry={load.entry} title={load.game.title} retry={retry} />
      </>}
    </main>
  );
}
