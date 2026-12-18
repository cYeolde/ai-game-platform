import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import sharp from 'sharp';
import { jobAccepted, jobResponse, previewResponse, publishResponse } from '../../packages/contracts/src/create.js';
import { readPreviewToken } from '../../packages/contracts/src/play.js';
import type { GenerationJob } from '../../packages/contracts/src/create.js';
import { registerWithEmailCode } from './helpers/auth.js';

const collection = '做一个叫《彩色货仓》的 Canvas 限时收集游戏。观察附图的颜色和形状，为货物取名并把图绘制为货物。' +
  '720×450 画布中，三个货物依次固定在 (180,225)、(360,225)、(540,225)，每个中心的点击半径至少 55 像素。' +
  '加载即开始，无启动按钮或菜单。第一份货物立即可见。点击当前货物得一分并出现下一个。收齐三个就胜利，20 秒未收齐就失败。显示得分、限时与当前目标。';
const dodge = '做一个叫《轨道闪避》的 Canvas 躲避游戏。玩家角色从 720×450 画布底部中央开始，只能按左右方向键横向移动。' +
  '加载即开始，无启动按钮或菜单。所有障碍固定从 x=360 的中央通道上方落下，碰到玩家就失败。全程待在最左侧即可躲避，存活约 6 秒就胜利，HUD 显示生存时间。' +
  '没有上传图片，用基本形状画出清晰的轮廓，保持玩法简短、反馈明确。';

test.describe('P3 real Responses', () => {
  test.skip(process.env.P3_REAL_MODEL !== '1', 'Requires a Compose Worker with real Responses credentials.');
  test.describe.configure({ mode: 'parallel', timeout: 540_000 });

  for (const imageGame of [true, false]) {
    test(imageGame ? 'real image collection and visitor win' : 'real obstacle dodge and visitor win', async ({ page, browser }, info) => {
      const credentials = {
        email: randomUUID() + '@example.test', password: randomUUID(), displayName: '真实生成验收',
      };
      const response = await registerWithEmailCode(page.request, credentials);
      expect(response.status()).toBe(201);
      await page.goto(imageGame ? '/studio' : '/create');
      await page.getByLabel('游戏创意').fill(imageGame ? collection : dodge);
      if (imageGame) {
        const sprite = Buffer.from('<svg width="880" height="600"><rect width="880" height="600" fill="#ff00cc"/>' +
          '<circle cx="440" cy="300" r="155" fill="#45ffed"/></svg>');
        const rendered = await sharp(sprite).png().toBuffer();
        await page.getByLabel('附图').setInputFiles({ name: 'cargo.png', mimeType: 'image/png', buffer: rendered });
        await page.getByRole('button', { name: '保存草稿' }).click();
        await expect(page).toHaveURL(/\/studio\/drafts\/[a-f0-9-]{36}$/);
        await expect(page.getByLabel('游戏创意')).toHaveValue(collection);
      }
      const accepted = page.waitForResponse((result) => new URL(result.url()).pathname === '/api/jobs' &&
        result.request().method() === 'POST');
      await page.getByRole('button', { name: '提交创意' }).click();
      const { jobId } = jobAccepted.parse(await (await accepted).json());
      const jobUrl = '/api/jobs/' + jobId;
      let job: GenerationJob | undefined;
      await expect.poll(async () => {
        job = jobResponse.parse(await (await page.request.get(jobUrl)).json());
        return job.status;
      }, { timeout: 495_000, intervals: [1000, 2000, 4000] }).toMatch(/^(succeeded|failed)$/);
      if (!job) throw new Error('Generation job could not be read');
      if (job.status === 'failed') {
        await writeFile(info.outputPath('real-model-failure.json'), JSON.stringify({ jobId, error: job.error, events: job.events }, null, 2));
      }
      expect(job.status, 'job ' + jobId + ' ' + (job.error?.code ?? '')).toBe('succeeded');
      expect(job.events.some((event) => event.summary.includes('测试模型替身'))).toBe(false);
      for (const agent of ['Planner', 'Coder', 'Validator']) {
        expect(job.events).toEqual(expect.arrayContaining([expect.objectContaining({ agent, type: 'completed' })]));
      }
      if (!job.result) throw new Error('Version missing');
      const { gameId, versionId } = job.result;
      expect(job.result.publication).toBeNull();
      await page.reload();
      const publishApi = '/api/games/' + gameId + '/publish';
      const previewApi = '/api/games/' + gameId + '/versions/' + versionId + '/preview';
      const guest = await browser.newContext();
      try {
        const web = new URL(page.url()).origin;
        expect((await guest.request.get(web + '/api/games/game-' + gameId)).status()).toBe(404);
        expect((await page.request.post(publishApi, { data: { versionId } })).status()).toBe(409);
        if (imageGame) {
          const secondSession = await browser.newContext({ baseURL: web });
          try {
            expect((await secondSession.request.post('/api/auth/login', {
              data: { email: credentials.email, password: credentials.password },
            })).status()).toBe(200);
            const issued = await secondSession.request.get(previewApi);
            expect(issued.status()).toBe(200);
            const { manifestUrl } = previewResponse.parse(await issued.json());
            const token = readPreviewToken(new URL(manifestUrl).pathname);
            expect(token !== undefined).toBe(true);
            expect((await guest.request.get(manifestUrl)).status()).toBe(200);
            expect((await secondSession.request.post(previewApi + '/confirm', { data: { token } })).status()).toBe(404);
            expect((await guest.request.get(new URL('index.html', manifestUrl).href)).status()).toBe(200);
            expect((await page.request.post(previewApi + '/confirm', { data: { token } })).status()).toBe(404);
            expect((await secondSession.request.post('/api/auth/logout')).status()).toBe(204);
            expect((await guest.request.get(manifestUrl)).status()).toBe(404);
          } finally {
            await secondSession.close();
          }
        }
        await page.getByRole('button', { name: '预览游戏' }).click();
        await expect(page.getByText('游戏已就绪')).toBeVisible({ timeout: 16_000 });
        if (imageGame) {
          const pixels = await sharp(await canvasOf(page).screenshot()).removeAlpha().raw().toBuffer();
          let spritePixels = 0;
          for (let i = 0; i < pixels.length; i += 3) {
            if (pixels[i]! > 240 && pixels[i + 1]! < 20 && pixels[i + 2]! > 185) spritePixels++;
          }
          expect(spritePixels).toBeGreaterThan(100);
        }
        await page.screenshot({ path: info.outputPath('real-preview.png') });
        await playWinningRound(page, imageGame);
        const publication = page.waitForResponse((result) => new URL(result.url()).pathname === publishApi &&
          result.request().method() === 'POST');
        await page.getByRole('button', { name: '发布', exact: true }).click();
        const published = publishResponse.parse(await (await publication).json());
        expect(published.versionId).toBe(versionId);
        const duplicate = await page.request.post(publishApi, { data: { versionId } });
        expect(duplicate.status()).toBe(200);
        expect(publishResponse.parse(await duplicate.json())).toEqual(published);
        if (imageGame) {
          await page.goto('/studio/works?tab=published');
          await expect(page.getByRole('link', { name: '查看作品' })).toHaveAttribute('href', '/play/' + published.slug);
        }
        const visitor = await guest.newPage();
        const hits: { path: string; status: number }[] = [];
        const prefix = '/games/' + gameId + '/versions/' + versionId + '/';
        visitor.on('response', (result) => {
          const { pathname } = new URL(result.url());
          if (pathname.startsWith(prefix)) hits.push({ path: pathname, status: result.status() });
        });
        await visitor.goto(new URL('/discover', web).href);
        await visitor.locator('a[href="/play/' + published.slug + '"]').click();
        await expect(visitor.getByText('游戏已就绪')).toBeVisible();
        await playWinningRound(visitor, imageGame);
        await visitor.screenshot({ path: info.outputPath('real-visitor.png') });
        const title = await visitor.getByRole('heading', { level: 1 }).textContent();
        const outcome = await visitor.locator('.end-screen [role="status"]').innerText();
        expect(hits).toContainEqual({ path: prefix + 'game.js', status: 200 });
        await writeFile(info.outputPath('real-run.json'), JSON.stringify({
          model: 'real Responses', task: imageGame ? 'timed collection' : 'obstacle dodge',
          jobId, gameId, versionId, assetId: job.assetId, title, outcome, publishedAt: published.publishedAt,
          events: job.events, runtimeRequests: hits,
        }, null, 2) + '\n');
      } finally {
        await guest.close();
      }
    });
  }
});

function canvasOf(page: Page): Locator {
  return page.locator('iframe').contentFrame().locator('canvas');
}

async function playWinningRound(page: Page, imageGame: boolean) {
  const canvas = canvasOf(page);
  if (imageGame) {
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error('Canvas bounds missing');
    for (const x of [180, 360, 540]) {
      await page.mouse.move(bounds.x + bounds.width * x / 720, bounds.y + bounds.height / 2);
      await page.mouse.down();
      // The Shell samples input on animation frames.
      await page.waitForTimeout(110);
      await page.mouse.up();
      await page.waitForTimeout(110);
    }
  } else {
    await canvas.click();
    await page.keyboard.down('ArrowLeft');
    await page.waitForTimeout(1400);
    await page.keyboard.up('ArrowLeft');
  }
  await expect(page.getByRole('heading', { name: '挑战成功' })).toBeVisible({ timeout: 24_000 });
}
