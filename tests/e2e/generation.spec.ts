import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import sharp from 'sharp';
import { jobAccepted, jobResponse, previewResponse, publishResponse } from '../../packages/contracts/src/create.js';
import { versionPrefix } from '../../packages/contracts/src/play.js';
import { registerWithEmailCode } from './helpers/auth.js';

const runtime = process.env.PLAYWRIGHT_RUNTIME_ORIGIN ?? 'http://127.0.0.1:8081';

async function register(request: APIRequestContext) {
  expect((await registerWithEmailCode(request, {
    email: randomUUID() + '@example.test', password: randomUUID(), displayName: 'P3 测试作者',
  })).status()).toBe(201);
}

test.describe('P3 Responses fixture', () => {
  test.skip(process.env.P3_TEST_FIXTURE !== '1', 'Run with the explicit integration test provider.');

  test('verified thumbnail, Canvas preview, idempotent publication and visitor play', async ({ page, browser }, info) => {
    await register(page.request);
    const visitor = await browser.newContext();
    try {
      const screenshotImage = await sharp({ create: {
        width: 960, height: 640, channels: 3, background: '#ff00cc',
      } }).png().toBuffer();
      await page.goto('/create');
      await page.getByLabel('游戏创意').fill('[repair] 按右方向键，让图中的角色走到终点。');
      await page.getByLabel('附图').setInputFiles({ name: 'player.png', mimeType: 'image/png', buffer: screenshotImage });
      const accepted = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/jobs' && r.request().method() === 'POST');
      await page.getByRole('button', { name: '提交创意' }).click();
      const { jobId } = jobAccepted.parse(await (await accepted).json());
      await expect(page.getByRole('button', { name: '预览游戏' })).toBeVisible({ timeout: 25_000 });
      await page.reload();
      let job = jobResponse.parse(await (await page.request.get('/api/jobs/' + jobId)).json());
      expect(job.result?.availability).toBe('ready');
      expect(job.result?.publication).toBeNull();
      expect(job.events.filter((event) => event.step === 'repairing' && event.type === 'started')).toHaveLength(1);
      const { gameId, versionId } = job.result!;
      const slug = 'game-' + gameId;
      const draftManifest = runtime + '/' + versionPrefix(gameId, versionId) + 'manifest.json';
      const api = '/api/games/' + gameId;
      const previewApi = api + '/versions/' + versionId + '/preview';
      const origin = new URL(page.url()).origin;
      expect(await (await visitor.request.get(origin + '/api/games')).json()).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: gameId })]),
      );
      expect((await visitor.request.get(origin + '/api/games/' + slug)).status()).toBe(404);
      expect((await visitor.request.get(draftManifest)).status()).toBe(404);
      expect((await visitor.request.get(origin + previewApi)).status()).toBe(401);
      await registerVisitor(browser, origin, previewApi, api, versionId);
      expect((await page.request.post(api + '/publish', {
        data: { versionId }, headers: { Origin: 'https://other.example.test' },
      })).status()).toBe(403);

      const issued = page.waitForResponse((r) => new URL(r.url()).pathname === previewApi);
      const requests: { file: string; mode: string; status: number }[] = [];
      page.on('response', (r) => {
        const url = new URL(r.url());
        if (url.origin !== runtime) return;
        requests.push({ file: url.pathname.split('/').at(-1) ?? '', mode: url.pathname.startsWith('/preview/') ? 'preview' : 'public',
          status: r.status() });
      });
      await page.getByRole('button', { name: '预览游戏' }).click();
      const response = await issued;
      expect(await response.headerValue('cache-control')).toBe('no-store');
      const preview = previewResponse.parse(await response.json());
      const manifestURL = new URL(preview.manifestUrl);
      const changed = manifestURL.pathname.split('/');
      changed[2] = changed[2]!.slice(0, -2) + (changed[2]!.at(-2) === 'A' ? 'B' : 'A') + changed[2]!.at(-1);
      expect((await visitor.request.get(runtime + changed.join('/'))).status()).toBe(404);
      await expect(page.getByText('游戏已就绪')).toBeVisible();
      await expect(page.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
      const canvas = page.locator('iframe').contentFrame().locator('canvas');
      const canvasPixels = await sharp(await canvas.screenshot()).removeAlpha().raw().toBuffer();
      let pink = 0;
      for (let index = 0; index < canvasPixels.length; index += 3) {
        if (canvasPixels[index]! > 240 && canvasPixels[index + 1]! < 15 && canvasPixels[index + 2]! > 190) pink++;
      }
      expect(pink).toBeGreaterThan(2500);
      await page.screenshot({ path: info.outputPath('preview-fixture.png') });
      const published = page.waitForResponse((r) => new URL(r.url()).pathname === api + '/publish' && r.request().method() === 'POST');
      await page.getByRole('button', { name: '发布', exact: true }).click();
      const first = publishResponse.parse(await (await published).json());
      const repeats = await Promise.all([1, 2].map(() => page.request.post(api + '/publish', { data: { versionId } })));
      for (const repeat of repeats) expect(publishResponse.parse(await repeat.json())).toEqual(first);
      await page.reload();
      await expect(page.getByRole('link', { name: '打开公开游戏' })).toBeVisible();
      job = jobResponse.parse(await (await page.request.get('/api/jobs/' + jobId)).json());
      expect(job.result?.publication).toEqual({ slug, publishedAt: first.publishedAt });

      const guest = await visitor.newPage();
      guest.on('response', (r) => {
        const url = new URL(r.url());
        if (url.origin === runtime) requests.push({ file: url.pathname.split('/').at(-1) ?? '', mode: 'public', status: r.status() });
      });
      await guest.goto(new URL('/discover', origin).href);
      const card = guest.locator('a[href="/play/' + slug + '"]');
      await expect(card).toContainText('彩色竞速');
      await card.click();
      await expect(guest.getByText('游戏已就绪')).toBeVisible();
      await guest.locator('iframe').contentFrame().locator('canvas').click();
      await guest.keyboard.down('ArrowRight');
      await expect(guest.getByRole('heading', { name: '挑战成功' })).toBeVisible();
      await guest.keyboard.up('ArrowRight');
      const paths = ['manifest.json', 'index.html', 'game.js', 'runtime-shell.js', 'runtime.css', job.assetId + '.png'];
      for (const mode of ['preview', 'public']) {
        for (const file of paths) expect(requests).toContainEqual({ file, mode, status: 200 });
      }
      await writeFile(info.outputPath('fixture-run.json'), JSON.stringify({
        model: 'test Responses fixture', jobId, gameId, versionId, assetId: job.assetId, status: job.status,
        attempts: job.attempts, events: job.events, publishedAt: first.publishedAt, pinkPixels: pink, requests,
      }, null, 2) + '\n');
    } finally {
      await visitor.close();
    }
  });

  test('three rejected candidates exhaust exactly two repairs and produce no version', async ({ request }, info) => {
    await register(request);
    const { jobId } = jobAccepted.parse(await (await request.post('/api/jobs', {
      data: { prompt: '[exhaust] 连续生成无效候选的验收用例' },
    })).json());
    await expect.poll(async () => jobResponse.parse(await (await request.get('/api/jobs/' + jobId)).json()), { timeout: 20_000 })
      .toMatchObject({ status: 'failed', result: null, error: { code: 'VALIDATION_FAILED', step: 'validating' } });
    const job = jobResponse.parse(await (await request.get('/api/jobs/' + jobId)).json());
    expect(job.events.filter((event) => event.agent === 'Coder' && event.type === 'completed')).toHaveLength(3);
    expect(job.events.filter((event) => event.step === 'repairing' && event.type === 'started')).toHaveLength(2);
    expect(job.events.some((event) => event.step === 'uploading')).toBe(false);
    await writeFile(info.outputPath('validator-exhausted.json'), JSON.stringify({
      jobId, status: job.status, result: job.result, error: job.error, events: job.events,
    }, null, 2) + '\n');
  });

  test('planner request exceeds the production deadline and leaves no version', async ({ request }, info) => {
    test.setTimeout(65_000);
    await register(request);
    const { jobId } = jobAccepted.parse(await (await request.post('/api/jobs', {
      data: { prompt: '[timeout] 测试规划模型长时间未返回' },
    })).json());
    const read = async () => jobResponse.parse(await (await request.get('/api/jobs/' + jobId)).json());
    await expect.poll(read, { timeout: 55_000, intervals: [1000] })
      .toMatchObject({ status: 'failed', result: null, error: { code: 'MODEL_TIMEOUT', step: 'planning' } });
    const job = await read();
    expect(job.events.some((event) => event.agent === 'Coder')).toBe(false);
    const failed = job.events.at(-1);
    expect(failed).toMatchObject({ agent: 'Planner', type: 'failed' });
    expect(failed?.durationMs).toBeGreaterThanOrEqual(44_000);
    expect(failed?.durationMs).toBeLessThan(50_000);
    expect(job.timing?.totalDurationMs).toBeGreaterThanOrEqual(failed!.durationMs!);
    await writeFile(info.outputPath('model-timeout.json'), JSON.stringify({
      jobId, status: job.status, result: job.result, error: job.error, events: job.events,
    }, null, 2) + '\n');
  });
});

async function registerVisitor(browser: import('@playwright/test').Browser, origin: string, preview: string, api: string, versionId: string) {
  const other = await browser.newContext({ baseURL: origin });
  try {
    await register(other.request);
    expect((await other.request.get(preview)).status()).toBe(404);
    expect((await other.request.post(api + '/publish', { data: { versionId } })).status()).toBe(404);
  } finally {
    await other.close();
  }
}
