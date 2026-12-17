import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { gameDetailSchema, playEventSchema } from '../../packages/contracts/src/play.js';
import type { PlayEvent } from '../../packages/contracts/src/play.js';

const warehouse = '彩色货仓';
const maze = '礁岸灯塔';

test('seeded visitor plays both added samples and records a new round on restart', async ({ page }, info) => {
  const events: PlayEvent[] = [];
  const requests = new Set<string>();
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (response.status() === 204 && pathname === '/api/play-events') {
      events.push(playEventSchema.parse(response.request().postDataJSON()));
    }
    if (response.status() === 200 && pathname.includes('/versions/')) requests.add(pathname);
  });

  await page.goto('/discover');
  await expect(page.getByRole('link', { name: /星星接力/ })).toBeVisible();
  const warehouseCard = page.getByRole('link', { name: new RegExp(warehouse) });
  const warehouseArticle = page.getByRole('article').filter({ has: warehouseCard });
  await warehouseArticle.getByRole('button', { name: '作品信息', exact: true }).click();
  await expect(warehouseArticle.getByText('由 Create 生成')).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(maze) })).toBeVisible();
  await page.screenshot({ path: info.outputPath('home-three-samples.png') });
  await warehouseArticle.getByRole('button', { name: '关闭作品信息' }).click();
  await warehouseCard.click();
  await expect(page.getByText('游戏已就绪')).toBeVisible();
  const frame = page.locator('iframe');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
  const canvas = frame.contentFrame().locator('canvas');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Canvas missing its bounds');
  const scale = Math.min(box.width / 720, box.height / 450);
  for (const x of [180, 360, 540]) {
    const clickX = box.x + (box.width - 720 * scale) / 2 + x * scale;
    const clickY = box.y + box.height / 2;
    await page.mouse.move(clickX, clickY);
    await page.mouse.down();
    await page.waitForTimeout(65);
    await page.mouse.up();
    await page.waitForTimeout(65);
  }
  await expect(page.getByRole('heading', { name: '挑战成功' })).toBeVisible();
  await expect(page.getByText('得分 3')).toBeVisible();
  await expect.poll(() => events.filter((event) => event.eventType === 'game_over').length).toBe(1);
  await page.screenshot({ path: info.outputPath('color-warehouse-win.png') });

  await page.getByRole('button', { name: '再玩一次' }).click();
  await expect(page.getByText('游戏已就绪')).toBeVisible();
  await expect.poll(() => events.filter((event) => event.eventType === 'load_ready').length).toBe(2);
  const roundIds = events.filter((event) => event.eventType === 'load_start').map((event) => event.playSessionId);
  expect(new Set(roundIds).size).toBe(2);
  expect(events.filter((event) => event.playSessionId === roundIds[0]).map((event) => event.eventType).sort())
    .toEqual(['game_over', 'load_ready', 'load_start']);
  const gameId = events[0]?.gameId;
  expect([...requests].some((path) => path.includes(gameId + '/') && path.includes('/assets/'))).toBe(true);

  await page.route('**/api/play-events', (route) => route.fulfill({ status: 503 }));
  await page.getByRole('link', { name: '返回发现' }).click();
  await page.getByRole('link', { name: new RegExp(maze) }).click();
  await expect(page.getByText('游戏已就绪')).toBeVisible();
  await canvas.click();
  for (const [key, time] of [
    ['ArrowRight', 850], ['ArrowDown', 270], ['ArrowLeft', 850], ['ArrowDown', 270], ['ArrowRight', 850],
  ] as const) {
    await page.keyboard.down(key);
    await page.waitForTimeout(time);
    await page.keyboard.up(key);
  }
  await expect(page.getByRole('heading', { name: '挑战成功' })).toBeVisible();
  await expect(page.getByText('已抵达灯塔')).toBeVisible();
  await page.screenshot({ path: info.outputPath('lighthouse-win.png') });
  await writeFile(info.outputPath('play-success.json'), JSON.stringify({ events, requests: [...requests] }, null, 2) + '\n');
});

test('failure reports an error code and retry gets its own session', async ({ page }, info) => {
  const events: PlayEvent[] = [];
  page.on('response', (response) => {
    if (response.status() === 204 && new URL(response.url()).pathname === '/api/play-events') {
      events.push(playEventSchema.parse(response.request().postDataJSON()));
    }
  });
  await page.route('**/manifest.json', (route) => route.abort('failed'), { times: 1 });
  await page.goto('/play/star-catcher');
  await expect(page.getByRole('alert')).toContainText('暂时无法读取游戏文件');
  await expect.poll(() => events.find((event) => event.eventType === 'load_error')).toMatchObject({
    eventType: 'load_error', errorCode: 'MANIFEST_UNAVAILABLE',
  });
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByText('游戏已就绪')).toBeVisible();
  await expect.poll(() => events.find((event) => event.eventType === 'load_ready')).toMatchObject({
    eventType: 'load_ready', durationMs: expect.any(Number),
  });
  expect(new Set(events.filter((event) => event.eventType === 'load_start').map((event) => event.playSessionId)).size).toBe(2);
  await writeFile(info.outputPath('play-recovery.json'), JSON.stringify(events, null, 2) + '\n');
});

test('visitor event endpoint validates data, publication, body size and origin', async ({ request }, info) => {
  const game = gameDetailSchema.parse(await (await request.get('/api/games/star-catcher')).json());
  const event = { gameId: game.id, versionId: game.versionId, playSessionId: randomUUID(), eventType: 'load_start' };
  const path = '/api/play-events';
  const checks = {
    accepted: (await request.post(path, { data: event })).status(),
    duplicate: (await request.post(path, { data: event })).status(),
    extraField: (await request.post(path, { data: { ...event, durationMs: 17 } })).status(),
    wrongVersion: (await request.post(path, { data: { ...event, versionId: randomUUID() } })).status(),
    oversized: (await request.post(path, { data: { ...event, padding: 'x'.repeat(1024) } })).status(),
    crossOrigin: (await request.post(path, { data: event, headers: { Origin: 'https://example.invalid' } })).status(),
  };
  expect(checks).toEqual({ accepted: 204, duplicate: 204, extraField: 400, wrongVersion: 404, oversized: 413, crossOrigin: 403 });
  await writeFile(info.outputPath('event-api.json'), JSON.stringify({ event, checks }, null, 2) + '\n');
});
