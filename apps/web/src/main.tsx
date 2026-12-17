import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { z } from 'zod';
import { gameCardSchema } from '../../../packages/contracts/src/play.js';
import type { GameCard } from '../../../packages/contracts/src/play.js';
import { sessionResponse } from '../../../packages/contracts/src/create.js';
import type { SessionUser } from '../../../packages/contracts/src/create.js';
import { displayError, readJson, requestApi } from './http.js';
import { AuthForm } from './auth.js';
import { Create } from './create.js';
import { Play } from './play.js';
import { DraftRoute, WorksRoute } from './studio.js';
import './styles.css';

type DiscoveryVisit = { slugs: string[]; cardTop: number; openedSlug: string };

function Home({ visit }: { visit: RefObject<DiscoveryVisit | null> }) {
  const [games, setGames] = useState<GameCard[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const returnVisit = useRef(visit.current);

  useEffect(() => {
    const controller = new AbortController();
    void readJson('/api/games', controller.signal)
      .then((body) => setGames(z.array(gameCardSchema).parse(body)))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);

  useLayoutEffect(() => {
    const previous = returnVisit.current;
    if (!games || !previous) return;
    const card = document.getElementById(`game-${previous.openedSlug}`);
    if (card) {
      window.scrollBy(0, card.getBoundingClientRect().top - previous.cardTop);
      card.focus({ preventScroll: true });
    }
    returnVisit.current = null;
  }, [games]);

  function rememberGame(slug: string, cardTop: number) {
    if (games) visit.current = { slugs: games.map((game) => game.slug), cardTop, openedSlug: slug };
  }

  return (
    <main className="container discovery">
      <div className="discovery-heading"><h1>发现游戏</h1></div>
      {failed ? (
        <div className="notice" role="alert">
          <p>暂时无法加载游戏。</p>
          <button onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>重试</button>
        </div>
      ) : !games ? <p className="notice" role="status">正在加载游戏…</p>
        : games.length === 0 ? <p className="notice">暂无已发布的游戏。</p>
        : <div className="game-feed">{games.map((game, index) => <GameTile key={game.id} game={game}
          eager={index === 0} onOpen={(cardTop) => rememberGame(game.slug, cardTop)} />)}</div>}
    </main>
  );
}

function GameTile({ game, eager, onOpen }: { game: GameCard; eager: boolean; onOpen: (cardTop: number) => void }) {
  const [missingCoverUrl, setMissingCoverUrl] = useState<string>();
  const label = useId();
  const actionLabel = useId();
  return (
    <article className="game-card">
      <Link id={`game-${game.slug}`} className="card-link" to={`/play/${game.slug}`} state={{ fromDiscover: true }}
        aria-labelledby={`${label} ${actionLabel}`} onClick={(event) => onOpen(event.currentTarget.getBoundingClientRect().top)}>
        <div className="cover" style={{ backgroundColor: game.themeColor }}>{missingCoverUrl === game.coverUrl
          ? <span aria-hidden="true">{game.title}</span>
          : <img src={game.coverUrl} alt="" loading={eager ? 'eager' : 'lazy'}
            onError={() => setMissingCoverUrl(game.coverUrl)} />}</div>
        <div className="card-content">
          <div className="card-byline">
            <h2 id={label}>{game.title}</h2>
            <p className="meta">{game.author}</p>
          </div>
          <span id={actionLabel} className="action">开始玩 <span aria-hidden="true">↗</span></span>
        </div>
      </Link>
      <details className="card-details">
        <summary>作品信息</summary>
        <div className="card-details-body">
          <p>{game.description}</p>
          <p className="meta">发布于 <time dateTime={game.publishedAt}>
            {new Date(game.publishedAt).toLocaleDateString('zh-CN')}
          </time></p>
          <ul className="tags" aria-label="游戏标签">
            {game.createSample && <li>由 Create 生成</li>}
            {game.tags.map((tag) => <li key={tag}>{tag}</li>)}
          </ul>
        </div>
      </details>
    </article>
  );
}

function PlayRoute({ visit }: { visit: RefObject<DiscoveryVisit | null> }) {
  const { slug = '' } = useParams();
  const location = useLocation();
  const slugs = location.state?.fromDiscover === true ? visit.current?.slugs : undefined;
  const index = slugs?.indexOf(slug) ?? -1;
  return <Play key={slug} slug={slug} nextSlug={index >= 0 ? slugs?.[index + 1] : undefined} />;
}

function ResetScroll() {
  const { pathname } = useLocation();
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return null;
}

function SessionGate({ user, error, retry, children }: {
  user: SessionUser | null | undefined;
  error: string;
  retry: () => void;
  children: ReactNode;
}) {
  const location = useLocation();
  if (error) return <main className="container"><p role="alert">{error}</p><button onClick={retry}>重试</button></main>;
  if (user === undefined) return <main className="container"><p role="status">正在恢复会话…</p></main>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return children;
}

function App() {
  const discoveryVisit = useRef<DiscoveryVisit | null>(null);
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

  function openDiscovery() {
    discoveryVisit.current = null;
    window.scrollTo(0, 0);
  }

  const gate = { user, error: sessionError, retry: restoreSession };

  return (
    <BrowserRouter>
      <ResetScroll />
      <header className="site-header">
        <nav className="container site-nav" aria-label="主导航">
          <Link className="brand" to="/" onClick={openDiscovery}><span aria-hidden="true">✦</span> 游乐场</Link>
          <div className="main-nav">
            <NavLink to="/" end onClick={openDiscovery}>发现</NavLink>
            <NavLink to="/studio">创作</NavLink>
          </div>
          <div className="account-nav">
            {user ? <>
              <span className="account-name">{user.displayName}</span>
              <button className="secondary" disabled={loggingOut} onClick={() => void logout()}>退出登录</button>
            </> : <Link className="action" to="/login">登录</Link>}
          </div>
        </nav>
        {logoutError && <p className="container form-error" role="alert">{logoutError}</p>}
      </header>
      <Routes>
        <Route path="/" element={<Home visit={discoveryVisit} />} />
        <Route path="/play/:slug" element={<PlayRoute visit={discoveryVisit} />} />
        <Route path="/login" element={<AuthForm key="login" register={false} user={user} sessionError={sessionError} onSession={startSession} />} />
        <Route path="/register" element={<AuthForm key="register" register user={user} sessionError={sessionError} onSession={startSession} />} />
        <Route path="/studio" element={<SessionGate {...gate}><Create onSessionExpired={endSession} /></SessionGate>} />
        <Route path="/create" element={<SessionGate {...gate}><Create onSessionExpired={endSession} /></SessionGate>} />
        <Route path="/studio/drafts/:gameId" element={<SessionGate {...gate}><DraftRoute onSessionExpired={endSession} /></SessionGate>} />
        <Route path="/studio/works" element={<SessionGate {...gate}><WorksRoute onSessionExpired={endSession} /></SessionGate>} />
        <Route path="*" element={<main className="container"><h1>页面不存在</h1><Link to="/">返回首页</Link></main>} />
      </Routes>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
