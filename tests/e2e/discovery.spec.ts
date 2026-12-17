import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { gamePage } from '../../packages/contracts/src/discovery.js';

test('discovery cursors cover every public game and play continues across pages', async ({ page }) => {
  const legacy = await (await page.request.get('/api/games')).json() as { id: string }[];
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: '1' });
    if (cursor) query.set('cursor', cursor);
    const response = await page.request.get('/api/discover?' + query);
    expect(response.status()).toBe(200);
    const result = gamePage.parse(await response.json());
    seen.push(...result.items.map((game) => game.id));
    cursor = result.nextCursor;
  } while (cursor && seen.length < 100);
  expect(new Set(seen).size).toBe(seen.length);
  expect(seen).toEqual(expect.arrayContaining(legacy.map((game) => game.id)));
  expect((await page.request.get('/api/discover?cursor=invalid')).status()).toBe(400);

  const previews: string[] = [];
  await page.route('**/api/discover*', async (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('limit', '1');
    previews.push(url.search);
    await route.continue({ url: url.href });
  });
  await page.goto('/discover');
  const cards = page.getByRole('link', { name: /开始玩/ });
  await expect(cards).toHaveCount(1);
  await page.getByRole('button', { name: '加载更多游戏' }).click();
  await expect(cards).toHaveCount(2);
  const second = await cards.nth(1).getAttribute('href');
  await cards.nth(1).click();
  await expect(page).toHaveURL(new RegExp(second + '$'));
  await page.getByRole('button', { name: '下一款' }).click();
  await expect.poll(() => previews.length).toBe(3);
  await expect(page).not.toHaveURL(new RegExp(second + '$'));
  await expect(page.locator('iframe')).toHaveCount(1);
  await page.getByRole('link', { name: '返回发现' }).click();
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(1)).toBeFocused();
});

test('next game keeps the selected tag across pages and stops after the last match', async ({ page }) => {
  const { items } = gamePage.parse(await (await page.request.get('/api/discover')).json());
  const first = items.find((game) => game.slug === 'star-catcher')!;
  const second = items.find((game) => game.slug === 'lighthouse-maze')!;
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  const tag = '回归筛选';
  const unrelated = (suffix: string) => ({ ...second, id: randomUUID(), slug: 'other-' + suffix, tags: ['其他'] });
  const pages = [
    { items: [{ ...first, tags: [tag] }, unrelated('one')], nextCursor: 'two' },
    { items: [unrelated('two')], nextCursor: 'three' },
    { items: [unrelated('three'), { ...second, tags: [tag] }], nextCursor: 'four' },
    { items: [unrelated('four')], nextCursor: null },
  ];
  await page.route('**/api/discover*', async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    const index = [null, 'two', 'three', 'four'].indexOf(cursor);
    await route.fulfill({ json: pages[index] });
  });

  await page.goto('/discover');
  await page.getByRole('button', { name: tag }).click();
  const cards = page.getByRole('link', { name: /开始玩/ });
  await expect(cards).toHaveCount(1);
  await cards.first().click();
  await expect(page).toHaveURL(/\/play\/star-catcher$/);
  await page.getByRole('button', { name: '下一款' }).click();
  await expect(page).toHaveURL(/\/play\/lighthouse-maze$/);
  await page.getByRole('button', { name: '下一款' }).click();
  await expect(page.getByText('已浏览全部作品。')).toBeVisible();
  await expect(page).toHaveURL(/\/play\/lighthouse-maze$/);
  await page.getByRole('link', { name: '返回发现' }).click();
  await expect(page.getByRole('button', { name: tag })).toHaveAttribute('aria-pressed', 'true');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toBeFocused();
});

test('guest signs in from Play, sets private interactions and removes a bookmark', async ({ page, playwright, baseURL }) => {
  await page.goto('/play/star-catcher');
  const game = await (await page.request.get('/api/games/star-catcher')).json();
  const endpoint = '/api/games/' + game.id;
  expect((await page.request.put(endpoint + '/like')).status()).toBe(401);
  await page.getByRole('link', { name: '登录后收藏' }).click();
  await page.getByRole('link', { name: '注册', exact: true }).click();
  await page.getByLabel('昵称').fill('收藏玩家');
  await page.getByLabel('邮箱').fill(randomUUID() + '@example.test');
  await page.getByLabel('密码').fill(randomUUID());
  await page.getByRole('button', { name: '注册', exact: true }).click();
  await expect(page).toHaveURL(/\/play\/star-catcher$/);
  const like = page.getByRole('button', { name: '点赞' });
  const bookmark = page.getByRole('button', { name: '收藏', exact: true });
  await expect(bookmark).toHaveAttribute('aria-pressed', 'false');
  await like.click();
  await expect(like).toHaveAttribute('aria-pressed', 'true');
  await bookmark.click();
  await expect(bookmark).toHaveAttribute('aria-pressed', 'true');
  for (const kind of ['like', 'bookmark']) expect((await page.request.put(endpoint + '/' + kind)).status()).toBe(204);
  expect((await page.request.delete(endpoint + '/like', { headers: { Origin: 'https://other.example.test' } })).status()).toBe(403);
  const statesUrl = '/api/me/game-interactions?gameIds=' + game.id;
  const states = await page.request.get(statesUrl);
  expect(states.headers()['cache-control']).toBe('no-store');
  expect(await states.json()).toEqual([{ gameId: game.id, liked: true, bookmarked: true }]);
  const other = await playwright.request.newContext({ baseURL });
  try {
    expect((await other.post('/api/auth/register', { data: {
      email: randomUUID() + '@example.test', password: randomUUID(), displayName: '另一玩家',
    } })).status()).toBe(201);
    expect(await (await other.get(statesUrl)).json()).toEqual([{ gameId: game.id, liked: false, bookmarked: false }]);
    expect(await (await other.get('/api/me/bookmarks')).json()).toEqual({ items: [], nextCursor: null });
  } finally {
    await other.dispose();
  }
  await page.reload();
  await expect(like).toHaveAttribute('aria-pressed', 'true');
  await expect(bookmark).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('link', { name: '我的收藏' }).click();
  await expect(page.getByRole('link', { name: /星星接力/ })).toBeVisible();
  await page.getByRole('button', { name: '取消收藏' }).click();
  await expect(page.getByText('还没有收藏的游戏。')).toBeVisible();
  expect((await page.request.delete(endpoint + '/bookmark')).status()).toBe(204);
  await page.goto('/play/star-catcher');
  await expect(bookmark).toHaveAttribute('aria-pressed', 'false');
  await like.click();
  await expect(like).toHaveAttribute('aria-pressed', 'false');
  expect((await page.request.delete(endpoint + '/like')).status()).toBe(204);
});

test('discover supports server-side search, wildcard escaping, tag filtering and live play/like stats', async ({ page }) => {
  const baseline = gamePage.parse(await (await page.request.get('/api/discover')).json());
  expect(baseline.availableTags?.length).toBeGreaterThan(0);
  const star = baseline.items.find((item) => item.slug === 'star-catcher')!;
  expect(star).toBeDefined();
  const initialPlays = star.playCount;
  const initialLikes = star.likeCount;

  // Wildcard characters must be treated literally and not match all records.
  const wildcard = gamePage.parse(await (await page.request.get('/api/discover?q=%25_')).json());
  expect(wildcard.items).toEqual([]);
  expect((await page.request.get('/api/discover?q=' + 'a'.repeat(61))).status()).toBe(400);

  await page.goto('/discover');
  const searchBox = page.getByRole('searchbox', { name: '搜索游戏' });
  await searchBox.fill('灯塔');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.getByRole('link', { name: /礁岸灯塔/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /星星接力/ })).toHaveCount(0);

  await page.getByRole('button', { name: '清空', exact: true }).click();
  await expect(page.getByRole('link', { name: /星星接力/ })).toBeVisible();

  // Visit Play to emit load_ready, then verify playCount increments by 1.
  const readyEvent = page.waitForResponse((res) => res.url().endsWith('/api/play-events') && res.status() === 204
    && (res.request().postData() ?? '').includes('"load_ready"'));
  await page.getByRole('link', { name: /星星接力/ }).click();
  await expect(page).toHaveURL(/\/play\/star-catcher$/);
  await readyEvent;

  const afterPlay = await (await page.request.get('/api/games/star-catcher')).json() as { playCount: number; likeCount: number };
  expect(afterPlay.playCount).toBe(initialPlays + 1);

  // Register and like the game, verifying live count update and persistence after reload.
  expect((await page.request.post('/api/auth/register', { data: {
    email: randomUUID() + '@example.test', password: randomUUID(), displayName: '统计玩家',
  } })).status()).toBe(201);
  await page.reload();
  await expect(page.getByLabel(`游玩 ${initialPlays + 1} 次`)).toBeVisible();
  const likeBtn = page.getByRole('button', { name: /点赞/ });
  await expect(likeBtn).toContainText(String(initialLikes));
  await likeBtn.click();
  await expect(likeBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(likeBtn).toContainText(String(initialLikes + 1));

  await page.reload();
  await expect(likeBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(likeBtn).toContainText(String(initialLikes + 1));
  await likeBtn.click();
  await expect(likeBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(likeBtn).toContainText(String(initialLikes));
});
