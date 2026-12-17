import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Response } from '@playwright/test';
import { gamePage } from '../../packages/contracts/src/discovery.js';

const gameTitle = '星星接力';
const runtimeOrigin = process.env.PLAYWRIGHT_RUNTIME_ORIGIN ?? 'http://127.0.0.1:8081';
const packageFiles = ['cover.png', 'manifest.json', 'index.html', 'runtime.css', 'runtime-shell.js', 'game.js'];

test('welcome uses published covers and opens the separate discovery gallery', async ({ page }) => {
  const published = () => page.waitForResponse((response) => new URL(response.url()).pathname === '/api/discover');
  const welcomeFetch = published();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '一句灵感，即刻开玩' })).toBeVisible();
  const welcomeResponse = await welcomeFetch;
  expect(welcomeResponse.ok()).toBe(true);
  const { items } = gamePage.parse(await welcomeResponse.json());
  expect(items.length).toBeGreaterThan(0);
  const cover = page.locator('.hero-peek-card').first().locator('img');
  await expect(cover).toHaveAttribute('src', items[0]!.coverUrl);
  await expect.poll(() => cover.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);

  const discoverFetch = published();
  await page.getByRole('button', { name: '开始探索' }).click();
  await expect(page).toHaveURL(/\/discover$/);
  await expect(page.getByRole('heading', { name: '发现游戏' })).toBeVisible();
  const discoveryResponse = await discoverFetch;
  expect(discoveryResponse.ok()).toBe(true);
  const gallery = gamePage.parse(await discoveryResponse.json());
  const firstCard = page.locator('.game-card .card-link').first();
  await expect(firstCard).toHaveAttribute('href', '/play/' + gallery.items[0]!.slug);
  await expect(firstCard.locator('img')).toHaveAttribute('src', gallery.items[0]!.coverUrl);
});

test('leaving the welcome page cancels the delayed discovery navigation', async ({ page }) => {
  await page.goto('/');
  const creator = page.getByRole('link', { name: '进入创作' });
  await expect(creator).toBeVisible();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 10_000));
  // Keep the whole interaction inside the transition window even on a slow runner.
  await page.getByRole('button', { name: '开始探索' }).dispatchEvent('click');
  await expect(page.getByRole('main', { name: '欢迎开始页' })).toHaveClass(/is-leaving/);
  await creator.dispatchEvent('click');
  await expect(page).toHaveURL(/\/(studio|login)$/);
  await page.clock.runFor(261);
  await expect(page).toHaveURL(/\/(studio|login)$/);
});

test('game details slide up over the card preview and scroll without resizing the grid', async ({ page }) => {
  await page.route('**/api/discover', async (route) => {
    const response = await route.fetch();
    const gallery = gamePage.parse(await response.json());
    const item = gallery.items[0]!;
    item.description = '用方向键移动篮子接住掉落的星星。'.repeat(18);
    await route.fulfill({ response, json: gallery });
  });

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/discover');
    const grid = page.locator('.game-feed');
    const card = grid.locator('.game-card').first();
    const trigger = card.getByRole('button', { name: '作品信息', exact: true });
    const close = card.getByRole('button', { name: '关闭作品信息' });
    await expect(trigger).toBeVisible();
    const sizes = () => grid.locator('.game-card').evaluateAll((cards) =>
      (cards as HTMLElement[]).map(({ clientWidth, clientHeight, offsetTop, offsetLeft }) =>
        [clientWidth, clientHeight, offsetTop, offsetLeft]));
    const before = await sizes();

    await trigger.press('Enter');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(close).toBeFocused();
    const drawer = card.getByRole('region');
    await expect(drawer).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
    expect(await drawer.boundingBox()).toEqual(await card.locator('.card-preview').boundingBox());
    expect(await sizes()).toEqual(before);

    const body = drawer.locator('.card-drawer-body');
    expect(await body.evaluate((element) => element.scrollHeight)).toBeGreaterThan(
      await body.evaluate((element) => element.clientHeight));
    await body.press('End');
    await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(close).toBeInViewport();
    if (width === 1280) await body.press('Escape');
    else await close.click();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(drawer).toBeHidden();
    expect(await sizes()).toEqual(before);
  }
});

test('visitor loads the MinIO package, catches a star, restarts, and exits', async ({ page }, testInfo) => {
  const objects = new Map<string, Response>();
  page.on('response', (response) => {
    const url = new URL(response.url());
    const name = url.pathname.split('/').at(-1) ?? '';
    if (url.origin === runtimeOrigin && packageFiles.includes(name) && !objects.has(name)) {
      objects.set(name, response);
    }
  });

  const list = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/discover');
  await page.goto('/discover');
  expect((await list).status()).toBe(200);
  const card = page.getByRole('link', { name: new RegExp(gameTitle) });
  await expect(card).toContainText('街机工坊');
  const article = page.getByRole('article').filter({ has: card });
  await expect(card.locator('.card-description')).toBeVisible();
  await expect(card.getByRole('list', { name: '核心标签' }).getByRole('listitem').first()).toBeVisible();
  await expect(article.locator('time')).toBeVisible();
  await expect(article.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
  await article.getByRole('button', { name: '作品信息', exact: true }).click();
  await expect(article.getByRole('region', { name: gameTitle }).locator('p')).toBeVisible();
  await article.getByRole('button', { name: '关闭作品信息' }).click();
  await expect.poll(() => card.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({ path: testInfo.outputPath('home.png') });
  await card.click();

  const frame = page.locator('iframe');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
  const entry = new URL((await frame.getAttribute('src'))!);
  expect([...new URLSearchParams(entry.hash.slice(1)).keys()]).toEqual(['session']);
  const origin = new URL(page.url()).origin;
  await expect(frame.contentFrame().locator('meta[name="game-web-origin"]')).toHaveAttribute('content', origin);
  await expect(page.getByText('游戏已就绪')).toBeVisible();
  const canvas = frame.contentFrame().locator('canvas');
  await canvas.click();
  await expect(canvas).toBeFocused();
  await page.keyboard.down('ArrowRight');
  // The first star is 137 canvas pixels right of center. The tray moves 380 pixels per second.
  await page.waitForTimeout(360);
  await page.keyboard.up('ArrowRight');
  await page.screenshot({ path: testInfo.outputPath('play.png') });

  await expect(page.getByRole('heading', { name: '挑战结束' })).toBeVisible({ timeout: 17_000 });
  await expect(page.getByText(/^得分 [1-4]$/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('game-over.png') });
  const firstEntry = await frame.getAttribute('src');
  await page.getByRole('button', { name: '再玩一次' }).click();
  await expect(page.getByText('游戏已就绪')).toBeVisible();
  await expect(frame).not.toHaveAttribute('src', firstEntry ?? '');
  await page.getByRole('link', { name: '返回发现' }).click();
  await expect(page.getByRole('heading', { name: '发现游戏' })).toBeVisible();

  const requests = [];
  for (const name of packageFiles) {
    const response = objects.get(name);
    expect(response, name).toBeDefined();
    if (!response) throw new Error(`Missing browser response for ${name}`);
    expect(response.status(), name).toBe(200);
    const headers = await response.allHeaders();
    const url = new URL(response.url());
    requests.push({ method: response.request().method(), url: url.origin + url.pathname,
      status: response.status(), contentType: headers['content-type'] });
  }

  const manifest = objects.get('manifest.json')!;
  expect(await manifest.headerValue('access-control-allow-origin')).toBe(new URL(page.url()).origin);
  const csp = await objects.get('index.html')!.headerValue('content-security-policy') ?? '';
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("connect-src 'none'");
  expect(csp).toContain(`frame-ancestors ${new URL(page.url()).origin}`);
  await writeFile(testInfo.outputPath('browser-network.json'), JSON.stringify(requests, null, 2) + '\n');
});

test('Play recovers after the browser loses its manifest request', async ({ page }) => {
  const manifestRoute = `${runtimeOrigin}/**/manifest.json`;
  await page.route(manifestRoute, (route) => route.abort('failed'), { times: 1 });
  await page.goto('/play/star-catcher');
  await expect(page.getByRole('alert')).toContainText('游戏加载失败');
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByText('游戏已就绪')).toBeVisible();
});

test('mobile visitors can switch games and return to their place in Discover', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('/discover');
    const cards = page.getByRole('link', { name: /开始玩/ });
    await expect(cards.nth(2)).toBeVisible();
    await expect(cards.first().locator('img')).toBeVisible();
    await expect(cards.first().locator('.card-description')).toHaveCSS('text-overflow', 'ellipsis');
    await expect(cards.first().getByRole('list', { name: '核心标签' })).toBeVisible();
    await expect(cards.first().locator('time')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({ path: testInfo.outputPath('discover-mobile.png') });
    const card = cards.nth(1);
    const nextPath = await cards.nth(2).getAttribute('href');
    await card.evaluate((element) => element.scrollIntoView({ block: 'start' }));
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const cardTop = (await card.boundingBox())!.y;
    await card.tap();
    await expect(page.getByText('游戏已就绪')).toBeVisible();
    const frame = page.locator('iframe');
    await expect(frame).toHaveCount(1);
    const canvas = frame.contentFrame().locator('canvas');
    await canvas.tap();
    await expect(canvas).toBeFocused();
    const firstEntry = await frame.getAttribute('src');
    await page.getByRole('link', { name: '下一款' }).tap();
    expect(new URL(page.url()).pathname).toBe(nextPath);
    await expect(page.getByText('游戏已就绪')).toBeVisible();
    await expect(frame).toHaveCount(1);
    await expect(frame).not.toHaveAttribute('src', firstEntry ?? '');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({ path: testInfo.outputPath('play-mobile.png') });
    await page.getByRole('link', { name: '返回发现' }).tap();
    await expect(card).toBeFocused();
    expect((await card.boundingBox())!.y).toBeCloseTo(cardTop, 0);
    await expect(frame).toHaveCount(0);
  } finally {
    await context.close();
  }
});
