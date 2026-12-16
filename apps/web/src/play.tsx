import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { gameDetailSchema, manifestSchema, runtimeMessageSchema, versionPrefix } from '../../../packages/contracts/src/play.js';
import type { RuntimeMessage } from '../../../packages/contracts/src/play.js';
import type { z } from 'zod';
import { readJson } from './http.js';

type GameDetail = z.infer<typeof gameDetailSchema>;
type GameLoad = { phase: 'loading' | 'failed' } | { phase: 'loaded'; game: GameDetail; entry: URL };
type FrameStatus = { phase: 'loading' | 'ready' | 'failed' }
  | { phase: 'ended'; result: Extract<RuntimeMessage, { type: 'game-over' }> };

export function Play({ slug }: { slug: string }) {
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<GameLoad>({ phase: 'loading' });

  useEffect(() => {
    const controller = new AbortController();

    async function loadGame() {
      try {
        const raw = await readJson(`/api/games/${encodeURIComponent(slug)}`, controller.signal);
        const game = gameDetailSchema.parse(raw);
        const manifestUrl = new URL(game.manifestUrl);
        const prefix = versionPrefix(game.id, game.versionId);
        const expected = new URL(`${prefix}manifest.json`, manifestUrl.origin);
        if (manifestUrl.hostname === location.hostname || manifestUrl.href !== expected.href) {
          throw new Error('Unexpected manifest URL');
        }
        const manifest = manifestSchema.parse(await readJson(manifestUrl.href, controller.signal));
        if (manifest.gameId !== game.id || manifest.versionId !== game.versionId) {
          throw new Error('Unexpected manifest version');
        }
        if (!controller.signal.aborted) {
          setLoad({ phase: 'loaded', game, entry: new URL(manifest.entry, manifestUrl) });
        }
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

function LoadError({ retry }: { retry: () => void }) {
  return <div className="notice" role="alert"><p>游戏加载失败，请重试。</p><button onClick={retry}>重试</button></div>;
}

function GameFrame({ entry, title, retry }: { entry: URL; title: string; retry: () => void }) {
  const [round, setRound] = useState(0);
  return <GameRound key={round} entry={entry} title={title} retry={retry} restart={() => setRound(round + 1)} />;
}

function GameRound({ entry, title, retry, restart }: {
  entry: URL;
  title: string;
  retry: () => void;
  restart: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [session] = useState(() => crypto.randomUUID());
  const [status, setStatus] = useState<FrameStatus>({ phase: 'loading' });
  const source = new URL(entry);
  source.hash = new URLSearchParams({ session, parentOrigin: location.origin }).toString();

  useLayoutEffect(() => {
    const timeout = window.setTimeout(() => {
      setStatus((current) => current.phase === 'loading' ? { phase: 'failed' } : current);
    }, 12_000);
    function receive(event: MessageEvent<unknown>) {
      if (event.origin !== 'null' || !frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const message = runtimeMessageSchema.safeParse(event.data);
      if (!message.success || message.data.session !== session) return;
      const data = message.data;
      setStatus((current) => {
        if (data.type === 'runtime-error' && (current.phase === 'loading' || current.phase === 'ready')) {
          return { phase: 'failed' };
        }
        if (data.type === 'ready' && current.phase === 'loading') return { phase: 'ready' };
        if (data.type === 'game-over' && current.phase === 'ready') return { phase: 'ended', result: data };
        return current;
      });
    }
    window.addEventListener('message', receive);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener('message', receive);
    };
  }, [session]);

  if (status.phase === 'failed') return <LoadError retry={retry} />;

  return <section aria-label="游戏">
    <div className="game-stage">
      <iframe ref={frameRef} title={`${title}游戏`} src={source.href} sandbox="allow-scripts" referrerPolicy="no-referrer" />
      {status.phase === 'loading' && <div className="stage-overlay" role="status">正在启动游戏…</div>}
      {status.phase === 'ended' && <div className="stage-overlay end-screen">
        <div role="status">
          <h2>{status.result.outcome === 'win' ? '挑战成功' : '挑战结束'}</h2>
          {status.result.reason && <p>{status.result.reason}</p>}
          {status.result.score !== undefined && <p>得分 {status.result.score}</p>}
        </div>
        <button onClick={restart}>再玩一次</button>
      </div>}
    </div>
    {status.phase === 'ready' && <div className="play-actions">
      <span role="status">游戏已就绪 · 点击画面后可用键盘操作</span>
      <button type="button" onClick={restart}>重新开始</button>
    </div>}
  </section>;
}
