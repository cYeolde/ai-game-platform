import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { gamePage } from '../../../packages/contracts/src/discovery.js';
import type { GamePage } from '../../../packages/contracts/src/discovery.js';
import type { GameCard } from '../../../packages/contracts/src/play.js';
import { sessionResponse } from '../../../packages/contracts/src/create.js';
import type { SessionUser } from '../../../packages/contracts/src/create.js';
import { displayError, readJson, requestApi } from './http.js';
import { AuthForm } from './auth.js';
import { Create } from './create.js';
import { Play } from './play.js';
import { DraftRoute, WorksRoute } from './studio.js';
import { Bookmarks } from './bookmarks.js';
import { InteractionButtons, useInteractions } from './interactions.js';
import type { PlayerSession } from './interactions.js';
import './styles.css';

type DiscoveryVisit = { pages: GamePage[]; cardTop: number; openedSlug: string };

function discover(cursor: string | undefined, signal: AbortSignal) {
  return readJson('/api/discover' + (cursor ? '?' + new URLSearchParams({ cursor }) : ''), signal).then(gamePage.parse);
}

function Home({ visit, session }: { visit: RefObject<DiscoveryVisit | null>; session: PlayerSession }) {
  const returnVisit = useRef(visit.current);
  const [pages, setPages] = useState<GamePage[]>(() => returnVisit.current?.pages ?? []);
  const [request, setRequest] = useState<{ cursor?: string } | null>(() => returnVisit.current ? null : {});
  const [busy, setBusy] = useState(!returnVisit.current);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void discover(request.cursor, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setPages((current) => request.cursor ? [...current, next] : [next]);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [request]);

  useLayoutEffect(() => {
    const previous = returnVisit.current;
    if (!pages.length || !previous) return;
    const card = document.getElementById(`game-${previous.openedSlug}`);
    if (card) {
      window.scrollBy(0, card.getBoundingClientRect().top - previous.cardTop);
      card.focus({ preventScroll: true });
    }
    returnVisit.current = null;
  }, [pages]);

  function rememberGame(slug: string) {
    const card = document.getElementById(`game-${slug}`);
    if (card) visit.current = { pages, cardTop: card.getBoundingClientRect().top, openedSlug: slug };
  }

  function load(cursor?: string) {
    setBusy(true);
    setFailed(false);
    setRequest({ cursor });
  }

  const nextCursor = pages.at(-1)?.nextCursor;
  return (
    <main className="container discovery">
      <div className="discovery-heading"><h1>发现游戏</h1></div>
      <div className="game-feed">
        {pages.map((page, index) => <DiscoveryPage key={index} page={page} first={index === 0}
          rememberGame={rememberGame} session={session} />)}
      </div>
      {pages.length > 0 && !pages[0]?.items.length && <p className="notice">暂无已发布的游戏。</p>}
      {busy && <p className="notice feed-status" role="status">正在加载游戏…</p>}
      {failed && <div className="notice feed-status" role="alert"><p>暂时无法加载游戏。</p>
        <button onClick={() => load(request?.cursor)}>重试</button>
      </div>}
      {nextCursor && !failed && <button className="secondary feed-status" disabled={busy}
        onClick={() => load(nextCursor)}>加载更多游戏</button>}
    </main>
  );
}

function DiscoveryPage({ page, first, rememberGame, session }: {
  page: GamePage; first: boolean; rememberGame: (slug: string) => void; session: PlayerSession;
}) {
  const state = useInteractions(page.items.map((game) => game.id).join(','), session);
  return <>
    {page.items.map((game, index) => <GameTile key={game.id} game={game} eager={first && index === 0}
      onOpen={() => rememberGame(game.slug)}>
      <InteractionButtons key={session.userId ?? 'guest'} gameId={game.id} session={session} state={state.values?.[game.id]}
        change={state.change} onSignIn={() => rememberGame(game.slug)} />
    </GameTile>)}
    {state.error && <div className="notice" role="alert"><p>{state.error}</p>
      <button onClick={state.retry}>重试互动状态</button>
    </div>}
  </>;
}

function GameTile({ game, eager, onOpen, children }: {
  game: GameCard; eager: boolean; onOpen: () => void; children: ReactNode;
}) {
  const [missingCoverUrl, setMissingCoverUrl] = useState<string>();
  const label = useId();
  const actionLabel = useId();
  return (
    <article className="game-card">
      <Link id={`game-${game.slug}`} className="card-link" to={`/play/${game.slug}`} state={{ fromDiscover: true }}
        aria-labelledby={`${label} ${actionLabel}`} onClick={onOpen}>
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
      {children}
    </article>
  );
}

function PlayRoute({ visit, session }: { visit: RefObject<DiscoveryVisit | null>; session: PlayerSession }) {
  const { slug = '' } = useParams();
  const location = useLocation();
  const activeVisit = location.state?.fromDiscover === true ? visit.current : null;
  const slugs = activeVisit?.pages.flatMap((page) => page.items.map((game) => game.slug)) ?? [];
  const index = slugs.indexOf(slug);
  const nextSlug = index >= 0 ? slugs[index + 1] : undefined;
  const nextCursor = index >= 0 ? activeVisit?.pages.at(-1)?.nextCursor : null;
  async function readNext(signal: AbortSignal) {
    if (!activeVisit || !nextCursor) return undefined;
    const page = await discover(nextCursor, signal);
    if (signal.aborted || visit.current !== activeVisit) return undefined;
    activeVisit.pages = [...activeVisit.pages, page];
    return page.items[0]?.slug;
  }
  return <Play key={slug} slug={slug} nextSlug={nextSlug} loadNext={!nextSlug && nextCursor ? readNext : undefined} session={session} />;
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
  const playerSession = { userId: user === undefined ? undefined : user?.id ?? null, onSessionExpired: endSession };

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
              <Link className="collection-link" to="/me/bookmarks">我的收藏</Link>
              <button className="secondary" disabled={loggingOut} onClick={() => void logout()}>退出登录</button>
            </> : <Link className="action" to="/login">登录</Link>}
          </div>
        </nav>
        {logoutError && <p className="container form-error" role="alert">{logoutError}</p>}
      </header>
      <Routes>
        <Route path="/" element={<Home visit={discoveryVisit} session={playerSession} />} />
        <Route path="/play/:slug" element={<PlayRoute visit={discoveryVisit} session={playerSession} />} />
        <Route path="/login" element={<AuthForm key="login" register={false} user={user} sessionError={sessionError} onSession={startSession} />} />
        <Route path="/register" element={<AuthForm key="register" register user={user} sessionError={sessionError} onSession={startSession} />} />
        <Route path="/studio" element={<SessionGate {...gate}><Create onSessionExpired={endSession} /></SessionGate>} />
        <Route path="/create" element={<SessionGate {...gate}><Create onSessionExpired={endSession} /></SessionGate>} />
        <Route path="/studio/drafts/:gameId" element={<SessionGate {...gate}><DraftRoute onSessionExpired={endSession} /></SessionGate>} />
        <Route path="/studio/works" element={<SessionGate {...gate}><WorksRoute onSessionExpired={endSession} /></SessionGate>} />
        <Route path="/me/bookmarks" element={<SessionGate {...gate}><Bookmarks onSessionExpired={endSession} /></SessionGate>} />
        <Route path="*" element={<main className="container"><h1>页面不存在</h1><Link to="/">返回首页</Link></main>} />
      </Routes>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
