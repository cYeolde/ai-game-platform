import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Response } from '@playwright/test';

const gameTitle = '星星接力';
const runtimeOrigin = process.env.PLAYWRIGHT_RUNTIME_ORIGIN ?? 'http://127.0.0.1:8081';
const packageFiles = ['cover.png', 'manifest.json', 'index.html', 'runtime.css', 'runtime-shell.js', 'game.js'];

test('visitor loads the MinIO package, catches a star, restarts, and exits', async ({ page }, testInfo) => {
  const objects = new Map<string, Response>();
  page.on('response', (response) => {
    const url = new URL(response.url());
    const name = url.pathname.split('/').at(-1) ?? '';
    if (url.origin === runtimeOrigin && packageFiles.includes(name) && !objects.has(name)) {
      objects.set(name, response);
    }
  });

  const list = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/games');
  await page.goto('/');
  expect((await list).status()).toBe(200);
  const card = page.getByRole('link', { name: new RegExp(gameTitle) });
  await expect(card).toContainText('街机工坊');
  await expect(card.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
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
  await page.getByRole('link', { name: '返回首页' }).click();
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
