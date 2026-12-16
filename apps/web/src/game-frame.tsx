import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { manifestSchema, previewPrefix, readPreviewToken, runtimeMessageSchema, versionPrefix } from '../../../packages/contracts/src/play.js';
import type { RuntimeMessage } from '../../../packages/contracts/src/play.js';
import { readJson } from './http.js';

export async function loadManifest(target: { gameId: string; versionId: string; manifestUrl: string },
  signal: AbortSignal, preview = false) {
  const url = new URL(target.manifestUrl);
  const token = readPreviewToken(url.pathname);
  if (preview && !token) throw new Error('Invalid preview address');
  const prefix = preview && token
    ? previewPrefix(token, target.gameId, target.versionId) : versionPrefix(target.gameId, target.versionId);
  const expected = new URL(prefix + 'manifest.json', url.origin);
  if (!['http:', 'https:'].includes(url.protocol) || url.hostname === location.hostname || url.href !== expected.href) {
    throw new Error('Unexpected manifest address');
  }
  const manifest = manifestSchema.parse(await readJson(url.href, signal));
  if (manifest.gameId !== target.gameId || manifest.versionId !== target.versionId) {
    throw new Error('Unexpected manifest version');
  }
  return { manifest, entry: new URL(manifest.entry, url), token };
}

type FrameStatus = { phase: 'loading' | 'ready' | 'failed' }
  | { phase: 'ended'; result: Extract<RuntimeMessage, { type: 'game-over' }> };

export function LoadError({ retry }: { retry: () => void }) {
  return <div className="notice" role="alert"><p>游戏加载失败，请重试。</p><button onClick={retry}>重试</button></div>;
}

export function GameFrame({ entry, title, retry, renewRound, onReady, onFailure, onAssetDrawn }: {
  entry: URL; title: string; retry: () => void; renewRound?: () => void; onReady?: () => void; onFailure?: () => void;
  onAssetDrawn?: () => void;
}) {
  const [round, setRound] = useState(0);
  return <GameRound key={round} entry={entry} title={title} retry={retry} onReady={onReady} onFailure={onFailure}
    onAssetDrawn={onAssetDrawn} restart={renewRound ?? (() => setRound(round + 1))} />;
}

function GameRound({ entry, title, retry, restart, onReady, onFailure, onAssetDrawn }: {
  entry: URL;
  title: string;
  retry: () => void;
  restart: () => void;
  onReady?: () => void; onFailure?: () => void;
  onAssetDrawn?: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [session] = useState(() => crypto.randomUUID());
  const [status, setStatus] = useState<FrameStatus>({ phase: 'loading' });
  const source = new URL(entry);
  source.hash = new URLSearchParams({ session }).toString();

  useLayoutEffect(() => {
    const timeout = window.setTimeout(() => {
      setStatus((current) => current.phase === 'loading' ? { phase: 'failed' } : current);
    }, 12_000);
    function receive(event: MessageEvent<unknown>) {
      if (event.origin !== 'null' || !frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const message = runtimeMessageSchema.safeParse(event.data);
      if (!message.success || message.data.session !== session) return;
      const data = message.data;
      if (data.type === 'asset-drawn') {
        onAssetDrawn?.();
        return;
      }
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
  }, [session, onAssetDrawn]);

  useEffect(() => {
    if (status.phase === 'ready' || status.phase === 'ended') onReady?.();
    if (status.phase === 'failed') onFailure?.();
  }, [onReady, onFailure, status.phase]);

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
