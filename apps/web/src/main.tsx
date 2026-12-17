import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { z } from 'zod';
import { gameCardSchema } from '../../../packages/contracts/src/play.js';
import type { GameCard } from '../../../packages/contracts/src/play.js';
import { sessionResponse } from '../../../packages/contracts/src/create.js';
import type { SessionUser } from '../../../packages/contracts/src/create.js';
import { displayError, readJson, requestApi } from './http.js';
import { AuthForm } from './auth.js';
import { Create } from './create.js';
import { Play } from './play.js';
import './styles.css';

function Home() {
  const [games, setGames] = useState<GameCard[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void readJson('/api/games', controller.signal)
      .then((body) => setGames(z.array(gameCardSchema).parse(body)))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);

  return (
    <main className="container">
      <h1>发现游戏</h1>
      {failed ? (
        <div className="notice" role="alert">
          <p>暂时无法加载游戏。</p>
          <button onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>重试</button>
        </div>
      ) : !games ? <p role="status">正在加载游戏…</p>
        : games.length === 0 ? <p>暂无已发布的游戏。</p>
        : <div className="game-grid">{games.map((game) => <GameTile key={game.id} game={game} />)}</div>}
    </main>
  );
}

function GameTile({ game }: { game: GameCard }) {
  const [missingCover, setMissingCover] = useState(false);
  return (
    <article className="game-card">
      <Link className="card-link" to={`/play/${game.slug}`}>
        <div className="cover" style={{ backgroundColor: game.themeColor }}>{missingCover
          ? <span aria-hidden="true">{game.title}</span>
          : <img src={game.coverUrl} alt="" onError={() => setMissingCover(true)} />}</div>
        <div className="card-content">
          <h2>{game.title}</h2>
          <p className="meta">作者 {game.author} · <time dateTime={game.publishedAt}>
            {new Date(game.publishedAt).toLocaleDateString('zh-CN')}
          </time></p>
          <p>{game.description}</p>
          <ul className="tags" aria-label="游戏标签">
            {game.createSample && <li>由 Create 生成</li>}
            {game.tags.map((tag) => <li key={tag}>{tag}</li>)}
          </ul>
        </div>
      </Link>
    </article>
  );
}

function PlayRoute() {
  const { slug = '' } = useParams();
  return <Play key={slug} slug={slug} />;
}

function CreateGate({ user, error, retry, onSessionExpired }: {
  user: SessionUser | null | undefined;
  error: string;
  retry: () => void;
  onSessionExpired: () => void;
}) {
  const location = useLocation();
  if (error) return <main className="container"><p role="alert">{error}</p><button onClick={retry}>重试</button></main>;
  if (user === undefined) return <main className="container"><p role="status">正在恢复会话…</p></main>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <Create onSessionExpired={onSessionExpired} />;
}

function App() {
  const [user, setUser] = useState<SessionUser | null>();
  const [sessionError, setSessionError] = useState('');
  const [sessionCheck, setSessionCheck] = useState(0);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void requestApi('/api/auth/session', { signal: controller.signal })
      .then((body) => { if (!controller.signal.aborted) setUser(sessionResponse.parse(body).user); })
      .catch((error) => { if (!controller.signal.aborted) setSessionError(displayError(error)); });
    return () => controller.abort();
  }, [sessionCheck]);

  function restoreSession() {
    setSessionError('');
    setSessionCheck((check) => check + 1);
  }

  function startSession(session: SessionUser) {
    setSessionError('');
    setUser(session);
  }

  const endSession = useCallback(() => setUser(null), []);

  async function logout() {
    setLoggingOut(true);
    setLogoutError('');
    try {
      await requestApi('/api/auth/logout', { method: 'POST' });
      endSession();
    } catch (error) {
      setLogoutError(displayError(error));
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <BrowserRouter>
      <header className="site-header">
        <nav className="container" aria-label="主导航">
          <Link className="brand" to="/"><span aria-hidden="true">✦</span> 游乐场</Link>
          <div className="account-nav">
            <Link to="/create">创作</Link>
            {user ? <>
              <span className="account-name">{user.displayName}</span>
              <button disabled={loggingOut} onClick={() => void logout()}>退出登录</button>
            </> : <Link to="/login">登录</Link>}
          </div>
        </nav>
        {logoutError && <p className="container form-error" role="alert">{logoutError}</p>}
      </header>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/play/:slug" element={<PlayRoute />} />
        <Route path="/login" element={<AuthForm key="login" register={false} user={user} sessionError={sessionError} onSession={startSession} />} />
        <Route path="/register" element={<AuthForm key="register" register user={user} sessionError={sessionError} onSession={startSession} />} />
        <Route path="/create" element={<CreateGate user={user} error={sessionError} retry={restoreSession} onSessionExpired={endSession} />} />
        <Route path="*" element={<main className="container"><h1>页面不存在</h1><Link to="/">返回首页</Link></main>} />
      </Routes>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
