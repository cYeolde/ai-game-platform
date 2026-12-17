import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { manifestSchema, previewPrefix, readPreviewToken, runtimeMessageSchema, versionPrefix } from '../../../packages/contracts/src/play.js';
import type { PlayLoadErrorCode, RuntimeMessage } from '../../../packages/contracts/src/play.js';
import { ApiError, readJson } from './http.js';

type FrameError = 'START_TIMEOUT' | 'RUNTIME_ERROR';
export class ManifestLoadError extends Error {
  constructor(readonly code: Exclude<PlayLoadErrorCode, FrameError>) {
    super(code);
  }
}

export async function loadManifest(target: { gameId: string; versionId: string; manifestUrl: string },
  signal: AbortSignal, preview = false) {
  const url = new URL(target.manifestUrl);
  const token = readPreviewToken(url.pathname);
  if (preview && !token) throw new ManifestLoadError('MANIFEST_INVALID');
  const prefix = preview && token
    ? previewPrefix(token, target.gameId, target.versionId) : versionPrefix(target.gameId, target.versionId);
  const expected = new URL(prefix + 'manifest.json', url.origin);
  if (!['http:', 'https:'].includes(url.protocol) || url.hostname === location.hostname || url.href !== expected.href) {
    throw new ManifestLoadError('MANIFEST_INVALID');
  }
  let body: unknown;
  try {
    body = await readJson(url.href, signal);
  } catch (error) {
    const code = error instanceof ApiError && error.status === 404 ? 'MANIFEST_NOT_FOUND'
      : error instanceof SyntaxError ? 'MANIFEST_INVALID' : 'MANIFEST_UNAVAILABLE';
    throw new ManifestLoadError(code);
  }
  const parsed = manifestSchema.safeParse(body);
  if (!parsed.success || parsed.data.gameId !== target.gameId || parsed.data.versionId !== target.versionId) {
    throw new ManifestLoadError('MANIFEST_INVALID');
  }
  const manifest = parsed.data;
  return { manifest, entry: new URL(manifest.entry, url), token };
}

type FrameStatus = { phase: 'loading' | 'ready' } | { phase: 'failed'; code: FrameError }
  | { phase: 'ended'; result: Extract<RuntimeMessage, { type: 'game-over' }> };

const errorMessages: Record<PlayLoadErrorCode, string> = {
  MANIFEST_NOT_FOUND: '此版本的游戏文件已不可用。',
  MANIFEST_UNAVAILABLE: '暂时无法读取游戏文件。',
  MANIFEST_INVALID: '游戏文件与发布版本不一致。',
  START_TIMEOUT: '游戏启动超时。',
  RUNTIME_ERROR: '运行中断。',
};

export function LoadError({ retry, code }: { retry: () => void; code?: PlayLoadErrorCode }) {
  return <div className="notice" role="alert">
    <p>游戏加载失败。{code ? errorMessages[code] : '请重试。'}</p><button onClick={retry}>重试</button>
  </div>;
}

export function GameFrame({ entry, title, retry, renewRound, onReady, onFailure, onGameOver, onAssetDrawn }: {
  entry: URL; title: string; retry: () => void; renewRound?: () => void; onReady?: () => void; onFailure?: (code: FrameError) => void; onGameOver?: () => void;
  onAssetDrawn?: () => void;
}) {
  const [round, setRound] = useState(0);
  return <GameRound key={round} entry={entry} title={title} retry={retry} onReady={onReady} onFailure={onFailure}
    onGameOver={onGameOver} onAssetDrawn={onAssetDrawn} restart={renewRound ?? (() => setRound(round + 1))} />;
}

function GameRound({ entry, title, retry, restart, onReady, onFailure, onGameOver, onAssetDrawn }: {
  entry: URL;
  title: string;
  retry: () => void;
  restart: () => void;
  onReady?: () => void; onFailure?: (code: FrameError) => void; onGameOver?: () => void;
  onAssetDrawn?: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [session] = useState(() => crypto.randomUUID());
  const [status, setStatus] = useState<FrameStatus>({ phase: 'loading' });
  const source = new URL(entry);
  source.hash = new URLSearchParams({ session }).toString();

  useLayoutEffect(() => {
    const timeout = window.setTimeout(() => {
      setStatus((current) => current.phase === 'loading' ? { phase: 'failed', code: 'START_TIMEOUT' } : current);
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
          return { phase: 'failed', code: 'RUNTIME_ERROR' };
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
    if (status.phase === 'failed') onFailure?.(status.code);
    if (status.phase === 'ended') onGameOver?.();
  }, [onReady, onFailure, onGameOver, status]);

  if (status.phase === 'failed') return <LoadError retry={retry} code={status.code} />;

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
      <p role="status">游戏已就绪<span className="keyboard-hint"> · 点击画面后可用键盘操作</span></p>
      <button className="secondary" type="button" onClick={restart}>重新开始</button>
    </div>}
  </section>;
}
