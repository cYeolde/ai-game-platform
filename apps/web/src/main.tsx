import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode, RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { gamePage } from '../../../packages/contracts/src/discovery.js';
import type { GamePage } from '../../../packages/contracts/src/discovery.js';
import type { GameCard } from '../../../packages/contracts/src/play.js';
import { sessionResponse } from '../../../packages/contracts/src/create.js';
import type { SessionUser } from '../../../packages/contracts/src/create.js';
import { displayError, readJson, requestApi } from './http.js';
import { AccountSettings } from './account.js';
import { AuthForm } from './auth.js';
import { Create } from './create.js';
import { Play } from './play.js';
import { RemixRoute } from './remix.js';
import { DraftRoute, WorksRoute } from './studio.js';
import { Bookmarks } from './bookmarks.js';
import { InteractionButtons, useInteractions } from './interactions.js';
import type { PlayerSession } from './interactions.js';
import './styles.css';

type DiscoveryVisit = {
  pages: GamePage[];
  cardTop: number;
  openedSlug: string;
  selectedTag: string | null;
  searchQuery: string;
  knownTags: string[];
};

function discover(params: { cursor?: string; q?: string; tag?: string }, signal: AbortSignal) {
  const query = new URLSearchParams();
  if (params.cursor) query.set('cursor', params.cursor);
  if (params.q) query.set('q', params.q);
  if (params.tag) query.set('tag', params.tag);
  const qs = query.toString();
  return readJson('/api/discover' + (qs ? '?' + qs : ''), signal).then(gamePage.parse);
}

function deriveTags(items: GameCard[], selectedTag: string | null) {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const tags = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([tag]) => tag);
  if (selectedTag && !tags.includes(selectedTag)) {
    if (tags.length >= 8) tags[tags.length - 1] = selectedTag;
    else tags.push(selectedTag);
  }
  return tags;
}

function Landing() {
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  const touchStartY = useRef<number | null>(null);
  const transitionTimer = useRef<number | undefined>(undefined);

  const enterDiscover = useCallback(() => {
    if (transitionTimer.current !== undefined) return;
    setLeaving(true);
    transitionTimer.current = window.setTimeout(() => navigate('/discover'), 260);
  }, [navigate]);

  useEffect(() => () => window.clearTimeout(transitionTimer.current), []);

  useEffect(() => {
    function onWheel(event: WheelEvent) {
      if (event.deltaY > 36) enterDiscover();
    }
    function onTouchStart(event: TouchEvent) {
      touchStartY.current = event.touches[0]?.clientY ?? null;
    }
    function onTouchMove(event: TouchEvent) {
      const start = touchStartY.current;
      const current = event.touches[0]?.clientY;
      if (start !== null && current !== undefined && start - current > 48) {
        enterDiscover();
      }
    }
    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
    };
  }, [enterDiscover]);

  return (
    <main className={`landing-screen${leaving ? ' is-leaving' : ''}`} aria-label="欢迎开始页">
      <div className="hero-inner">
        <span className="hero-badge">AI 原生互动游戏平台</span>
        <h1 className="hero-title">一句灵感，即刻开玩</h1>
        <p className="hero-subtitle">用自然语言与图片轻松创作可玩的小游戏，探索社区里的轻量互动作品。</p>
        <div className="hero-ctas">
          <button type="button" onClick={enterDiscover}>开始探索</button>
          <Link className="action glass-btn" to="/studio">进入创作</Link>
        </div>
      </div>

      <button type="button" className="scroll-cue" onClick={enterDiscover}>
        进入发现广场 <span aria-hidden="true">↓</span>
      </button>
    </main>
  );
}

function Discover({ visit, session }: { visit: RefObject<DiscoveryVisit | null>; session: PlayerSession }) {
  const returnVisit = useRef(visit.current);
  const [restoring] = useState(() => Boolean(returnVisit.current));
  const [pages, setPages] = useState<GamePage[]>(() => returnVisit.current?.pages ?? []);
  const [selectedTag, setSelectedTag] = useState<string | null>(() => returnVisit.current?.selectedTag ?? null);
  const [searchQuery, setSearchQuery] = useState(() => returnVisit.current?.searchQuery ?? '');
  const [searchInput, setSearchInput] = useState(() => returnVisit.current?.searchQuery ?? '');
  const [knownTags, setKnownTags] = useState<string[]>(() => returnVisit.current?.knownTags ?? []);
  const [request, setRequest] = useState<{ cursor?: string; q?: string; tag?: string } | null>(
    () => (returnVisit.current ? null : {}),
  );
  const [busy, setBusy] = useState(!returnVisit.current);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void discover(request, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setPages((current) => (request.cursor ? [...current, next] : [next]));
        if (next.availableTags) {
          setKnownTags(next.availableTags);
        } else if (!request.tag && !request.q) {
          setKnownTags((prev) => {
            const derived = deriveTags(next.items, null);
            return derived.length ? derived : prev;
          });
        }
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

  const allItems = useMemo(() => pages.flatMap((p) => p.items), [pages]);
  const availableTags = useMemo(() => {
    const base = knownTags.length > 0 ? [...knownTags] : deriveTags(allItems, selectedTag);
    if (selectedTag && !base.includes(selectedTag)) base.push(selectedTag);
    return base;
  }, [knownTags, allItems, selectedTag]);

  const visibleCount = useMemo(
    () => (selectedTag ? allItems.filter((item) => item.tags.includes(selectedTag)).length : allItems.length),
    [allItems, selectedTag],
  );

  function rememberGame(slug: string) {
    const card = document.getElementById(`game-${slug}`);
    if (card) {
      visit.current = {
        pages,
        cardTop: card.getBoundingClientRect().top,
        openedSlug: slug,
        selectedTag,
        searchQuery,
        knownTags: availableTags,
      };
    }
  }

  function runQuery(nextQuery: string, nextTag: string | null, cursor?: string) {
    setBusy(true);
    setFailed(false);
    if (!cursor) setPages([]);
    setRequest({
      cursor,
      q: nextQuery || undefined,
      tag: nextTag ?? undefined,
    });
  }

  function selectTag(nextTag: string | null) {
    if (nextTag === selectedTag) return;
    setSelectedTag(nextTag);
    runQuery(searchQuery, nextTag);
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = searchInput.trim();
    setSearchInput(trimmed);
    setSearchQuery(trimmed);
    runQuery(trimmed, selectedTag);
  }

  function clearFilters() {
    setSearchInput('');
    setSearchQuery('');
    setSelectedTag(null);
    runQuery('', null);
  }

  const nextCursor = pages.at(-1)?.nextCursor;
  const hasFilters = Boolean(searchQuery || selectedTag);

  return (
    <main className={restoring ? 'container discovery' : 'container discovery page-enter'}>
      <div className="discover-toolbar">
        <div className="discover-top-row">
          <div className="discover-title-group">
            <h1>发现游戏</h1>
            {visibleCount > 0 && <span className="discover-count">{visibleCount} 个作品</span>}
          </div>
          <form className="discover-search" role="search" onSubmit={submitSearch}>
            <input
              type="search"
              aria-label="搜索游戏"
              maxLength={60}
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="搜索标题、简介、作者或标签…"
            />
            <button type="submit" className="secondary search-submit-btn">搜索</button>
            {(hasFilters || searchInput) && (
              <button type="button" className="secondary search-clear-btn" onClick={clearFilters}>清空</button>
            )}
          </form>
        </div>
        {availableTags.length > 0 && (
          <div className="tag-filter-bar" role="group" aria-label="按标签筛选">
            <button type="button" className={`filter-pill${selectedTag === null ? ' active' : ''}`}
              aria-pressed={selectedTag === null} onClick={() => selectTag(null)}>全部</button>
            {availableTags.map((tag) => (
              <button key={tag} type="button" className={`filter-pill${selectedTag === tag ? ' active' : ''}`}
                aria-pressed={selectedTag === tag} onClick={() => selectTag(tag)}>{tag}</button>
            ))}
          </div>
        )}
      </div>

      <div className="game-feed">
        {pages.map((page, index) => <DiscoveryPage key={index} page={page} first={index === 0}
          activeTag={selectedTag} rememberGame={rememberGame} session={session} />)}
      </div>

      {!busy && !failed && pages.length > 0 && visibleCount === 0 && (
        <div className="notice">
          <p>{hasFilters ? '没有找到匹配当前搜索或标签的作品。' : '暂无已发布的游戏。'}</p>
          {hasFilters && <button type="button" className="secondary" onClick={clearFilters}>重置筛选</button>}
        </div>
      )}
      {busy && <p className="notice feed-status" role="status">正在加载游戏…</p>}
      {failed && <div className="notice feed-status" role="alert"><p>暂时无法加载游戏。</p>
        <button onClick={() => runQuery(searchQuery, selectedTag, request?.cursor)}>重试</button>
      </div>}
      {nextCursor && !failed && (
        <div className="feed-status">
          <button className="secondary" disabled={busy} onClick={() => runQuery(searchQuery, selectedTag, nextCursor)}>加载更多游戏</button>
        </div>
      )}
    </main>
  );
}

function DiscoveryPage({ page, first, activeTag, rememberGame, session }: {
  page: GamePage; first: boolean; activeTag: string | null; rememberGame: (slug: string) => void; session: PlayerSession;
}) {
  const visibleItems = activeTag ? page.items.filter((game) => game.tags.includes(activeTag)) : page.items;
  const state = useInteractions(visibleItems.map((game) => game.id).join(','), session);
  return <>
    {visibleItems.map((game, index) => <GameTile key={game.id} game={game} eager={first && index === 0}
      onOpen={() => rememberGame(game.slug)}>
      <InteractionButtons key={session.userId ?? 'guest'} gameId={game.id} likeCount={game.likeCount} session={session}
        state={state.values?.[game.id]} change={state.change} onSignIn={() => rememberGame(game.slug)} />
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
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsTrigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const label = useId();
  const actionLabel = useId();
  const detailsId = useId();
  const detailsTitle = useId();
  const publishedDate = new Date(game.publishedAt).toLocaleDateString('zh-CN');

  useLayoutEffect(() => {
    if (detailsOpen) closeButton.current?.focus({ preventScroll: true });
  }, [detailsOpen]);

  function closeDetails() {
    setDetailsOpen(false);
    detailsTrigger.current?.focus({ preventScroll: true });
  }

  return (
    <article className={`game-card${detailsOpen ? ' has-drawer-open' : ''}`}>
      <div className="card-preview">
        <Link id={`game-${game.slug}`} className="card-link" to={`/play/${game.slug}`} state={{ fromDiscover: true }}
          aria-labelledby={`${label} ${actionLabel}`} tabIndex={detailsOpen ? -1 : undefined} onClick={onOpen}>
          <div className="cover" style={{ backgroundColor: game.themeColor }}>
            {missingCoverUrl === game.coverUrl
              ? <span className="cover-fallback-title" aria-hidden="true">{game.title}</span>
              : <img src={game.coverUrl} alt="" loading={eager ? 'eager' : 'lazy'}
                onError={() => setMissingCoverUrl(game.coverUrl)} />}
            {game.createSample && <span className="create-sample-badge" aria-hidden="true">AI 原创</span>}
            <span className="glass-play-overlay">
              <span id={actionLabel} className="glass-play-pill"><span aria-hidden="true">▶</span> 开始玩</span>
            </span>
          </div>
          <div className="card-content">
            <div className="card-byline">
              <h2 id={label}>{game.title}</h2>
              <p className="card-author">{game.author}</p>
            </div>
            <p className="card-description">{game.description}</p>
            <div className="card-metadata">
              <ul className="tags" aria-label="核心标签">
                {game.tags.slice(0, 2).map((tag) => <li key={tag}>{tag}</li>)}
              </ul>
              <span className="card-stats-meta">
                <span className="card-play-count" aria-label={`游玩 ${game.playCount} 次`}>▶ {game.playCount}</span>
                <time className="meta" dateTime={game.publishedAt}>{publishedDate}</time>
              </span>
            </div>
          </div>
        </Link>
        <div className="card-drawer-viewport">
          <section id={detailsId} aria-labelledby={detailsTitle} inert={!detailsOpen}
            className={`card-drawer${detailsOpen ? ' is-open' : ''}`}
            onKeyDown={(event) => {
              if (event.key === 'Escape') closeDetails();
            }}>
            <div className="card-drawer-grabber" aria-hidden="true" />
            <header className="card-drawer-header">
              <div className="card-drawer-heading">
                <h3 id={detailsTitle} title={game.title}>{game.title}</h3>
                <div className="card-drawer-meta">{game.author} · {publishedDate} · {game.playCount} 次游玩</div>
              </div>
              <button ref={closeButton} className="card-drawer-close" type="button" aria-label="关闭作品信息"
                onClick={closeDetails}>
                <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M3.5 3.5L10.5 10.5M10.5 3.5L3.5 10.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
              </button>
            </header>
            <div className="card-drawer-body" tabIndex={0}>
              <p className="card-drawer-desc">{game.description}</p>
              {game.remixedFrom && (
                <p className="card-drawer-remix">
                  改编自 <Link to={`/play/${game.remixedFrom.slug}`}>{game.remixedFrom.title}</Link> · {game.remixedFrom.author}
                </p>
              )}
              {(game.createSample || game.tags.length > 0) && (
                <ul className="tags card-drawer-tags" aria-label="其他作品信息">
                  {game.createSample && <li className="drawer-ai-tag">由 Create 生成</li>}
                  {game.tags.map((tag) => <li key={tag}>{tag}</li>)}
                </ul>
              )}
            </div>
          </section>
        </div>
      </div>
      <div className="card-footer">
        {children}
        <button ref={detailsTrigger} className="card-details-toggle" type="button"
          aria-expanded={detailsOpen} aria-controls={detailsId}
          onClick={() => detailsOpen ? closeDetails() : setDetailsOpen(true)}>
          作品信息
          <svg className="card-details-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.75 7.5L6 4.25L9.25 7.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
    </article>
  );
}

function PlayRoute({ visit, session }: { visit: RefObject<DiscoveryVisit | null>; session: PlayerSession }) {
  const { slug = '' } = useParams();
  const location = useLocation();
  const activeVisit = location.state?.fromDiscover === true ? visit.current : null;
  const tag = activeVisit?.selectedTag;
  const matchesTag = (game: GameCard) => !tag || game.tags.includes(tag);
  const slugs = activeVisit?.pages.flatMap((page) => page.items.filter(matchesTag).map((game) => game.slug)) ?? [];
  const index = slugs.indexOf(slug);
  const nextSlug = index >= 0 ? slugs[index + 1] : undefined;
  const nextCursor = index >= 0 ? activeVisit?.pages.at(-1)?.nextCursor : null;
  async function readNext(signal: AbortSignal) {
    if (!activeVisit) return undefined;
    let cursor = activeVisit.pages.at(-1)?.nextCursor;
    while (cursor) {
      const page = await discover({
        cursor,
        q: activeVisit.searchQuery || undefined,
        tag: activeVisit.selectedTag ?? undefined,
      }, signal);
      if (signal.aborted || visit.current !== activeVisit) return undefined;
      activeVisit.pages = [...activeVisit.pages, page];
      const next = page.items.find(matchesTag);
      if (next) return next.slug;
      cursor = page.nextCursor;
    }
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
        <div className="site-nav-shell">
          <nav className="site-nav" aria-label="主导航">
            <Link className="brand" to="/">Museplay</Link>
            <div className="main-nav">
              <NavLink to="/discover" onClick={openDiscovery}>发现</NavLink>
              <NavLink to="/studio" end>创作</NavLink>
              <NavLink to="/studio/works">作品</NavLink>
            </div>
            <div className="account-nav">
              {user ? <>
                <NavLink className="collection-link" to="/me/bookmarks">我的收藏</NavLink>
                <NavLink className="collection-link" to="/me/account">账号</NavLink>
                <button className="secondary nav-logout" disabled={loggingOut} onClick={() => void logout()}>退出登录</button>
              </> : <Link className="action nav-login" to="/login">登录</Link>}
            </div>
          </nav>
        </div>
        {logoutError && <p className="header-error form-error" role="alert">{logoutError}</p>}
      </header>
      <div className="app-shell">
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/discover" element={<Discover visit={discoveryVisit} session={playerSession} />} />
          <Route path="/play/:slug" element={<PlayRoute visit={discoveryVisit} session={playerSession} />} />
          <Route path="/login" element={<AuthForm key="login" register={false} user={user} sessionError={sessionError} onSession={startSession} />} />
          <Route path="/register" element={<AuthForm key="register" register user={user} sessionError={sessionError} onSession={startSession} />} />
          <Route path="/studio" element={<SessionGate {...gate}><Create onSessionExpired={endSession} /></SessionGate>} />
          <Route path="/create" element={<SessionGate {...gate}><Create onSessionExpired={endSession} /></SessionGate>} />
          <Route path="/studio/drafts/:gameId" element={<SessionGate {...gate}><DraftRoute onSessionExpired={endSession} /></SessionGate>} />
          <Route path="/studio/remix/:slug" element={<SessionGate {...gate}><RemixRoute onSessionExpired={endSession} /></SessionGate>} />
          <Route path="/studio/works" element={<SessionGate {...gate}><WorksRoute onSessionExpired={endSession} /></SessionGate>} />
          <Route path="/me/bookmarks" element={<SessionGate {...gate}><Bookmarks onSessionExpired={endSession} /></SessionGate>} />
          <Route path="/me/account" element={<SessionGate {...gate}><AccountSettings onSessionExpired={endSession} /></SessionGate>} />
          <Route path="*" element={<main className="container"><h1>页面不存在</h1><Link className="action secondary" to="/discover">返回发现广场</Link></main>} />
        </Routes>
      </div>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
