import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes, useParams } from 'react-router-dom';
import { z } from 'zod';
import { gameCardSchema } from '../../../packages/contracts/src/play.js';
import type { GameCard } from '../../../packages/contracts/src/play.js';
import { readJson } from './http.js';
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
        <div className="cover">{missingCover
          ? <span aria-hidden="true">{game.title}</span>
          : <img src={game.coverUrl} alt="" onError={() => setMissingCover(true)} />}</div>
        <div className="card-content">
          <h2>{game.title}</h2>
          <p className="meta">作者 {game.author} · <time dateTime={game.publishedAt}>
            {new Date(game.publishedAt).toLocaleDateString('zh-CN')}
          </time></p>
          <p>{game.description}</p>
          <ul className="tags" aria-label="玩法标签">{game.tags.map((tag) => <li key={tag}>{tag}</li>)}</ul>
        </div>
      </Link>
    </article>
  );
}

function PlayRoute() {
  const { slug = '' } = useParams();
  return <Play key={slug} slug={slug} />;
}

function App() {
  return (
    <BrowserRouter>
      <header className="site-header">
        <nav className="container" aria-label="主导航">
          <Link className="brand" to="/"><span aria-hidden="true">✦</span> 游乐场</Link>
        </nav>
      </header>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/play/:slug" element={<PlayRoute />} />
        <Route path="*" element={<main className="container"><h1>页面不存在</h1><Link to="/">返回首页</Link></main>} />
      </Routes>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
