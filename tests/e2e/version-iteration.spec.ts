import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { jobAccepted, jobResponse, publishResponse } from '../../packages/contracts/src/create.js';
import { versionHistory, jobHistory } from '../../packages/contracts/src/studio.js';
import { registerWithEmailCode } from './helpers/auth.js';

async function register(request: APIRequestContext) {
  const response = await registerWithEmailCode(request, {
    email: randomUUID() + '@example.test', password: randomUUID(), displayName: '版本验收',
  });
  expect(response.status()).toBe(201);
}

async function submit(request: APIRequestContext, data: object, key = randomUUID()) {
  const response = await request.post('/api/jobs', { data, headers: { 'Idempotency-Key': key } });
  expect(response.status()).toBe(202);
  return jobAccepted.parse(await response.json());
}

async function waitJob(request: APIRequestContext, id: string, expected = 'succeeded') {
  const read = async () => {
    const response = await request.get('/api/jobs/' + id);
    expect(response.status()).toBe(200);
    return jobResponse.parse(await response.json());
  };
  await expect.poll(async () => (await read()).status, { timeout: 15_000 }).toBe(expected);
  return read();
}

function ready(job: Awaited<ReturnType<typeof waitJob>>) {
  if (!job.result || job.result.availability !== 'ready') throw Error('No ready version');
  return job.result;
}

async function expectPublishedCover(page: Page, versionId: string) {
  const cover = page.getByRole('img', { name: '游戏封面' });
  await expect(cover).toHaveAttribute('src', new RegExp('/versions/' + versionId + '/cover\\.'));
  await expect.poll(() => cover.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
}

test('public v1 remains live during Studio iteration and rollback updates one slug', async ({ page, browser }) => {
  expect(process.env.P3_TEST_FIXTURE).toBe('1');
  await register(page.request);
  const first = await submit(page.request, { prompt: '第一轮方向键竞速' });
  const v1 = ready(await waitJob(page.request, first.jobId));
  const route = '/api/games/' + v1.gameId;
  await page.goto('/create?job=' + first.jobId);
  await page.getByRole('button', { name: '预览游戏' }).click();
  await expect(page.getByRole('status').filter({ hasText: '游戏已就绪' })).toBeVisible();
  const firstPublish = page.waitForResponse((response) => response.url().endsWith(route + '/publish'));
  await page.getByRole('button', { name: '发布', exact: true }).click();
  const publication = publishResponse.parse(await (await firstPublish).json());
  expect(publication.publicationRevision).toBe(1);
  await page.goto('/studio/works?tab=published');
  await expectPublishedCover(page, v1.versionId);
  await page.getByRole('link', { name: '继续迭代' }).click();
  await page.getByLabel('修改需求').fill('第二轮加快角色');
  const acceptedTask = page.waitForResponse((response) => response.url().endsWith('/api/jobs') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '生成下一版' }).click();
  const second = jobAccepted.parse(await (await acceptedTask).json());
  const v2 = ready(await waitJob(page.request, second.jobId));
  expect(v2.versionNumber).toBe(2);

  const visitor = await browser.newContext();
  try {
    const play = await visitor.newPage();
    await play.goto('/play/' + publication.slug);
    await expect(play.locator('iframe')).toHaveAttribute('src', new RegExp(v1.versionId));
    const selector = page.getByRole('combobox', { name: '版本' });
    await selector.selectOption(v2.versionId);
    await page.getByRole('button', { name: '预览游戏' }).click();
    await expect(page.getByRole('button', { name: '切换线上版本' })).toBeVisible();
    await page.getByRole('button', { name: '切换线上版本' }).click();
    await expect.poll(async () => (await (await page.request.get(route + '/versions')).json()).publishedVersionId).toBe(v2.versionId);
    await play.reload();
    await expect(play.locator('iframe')).toHaveAttribute('src', new RegExp(v2.versionId));
    const works = await page.context().newPage();
    await works.goto('/studio/works?tab=published');
    await expectPublishedCover(works, v2.versionId);

    const third = await submit(page.request, { mode: 'iterate', gameId: v1.gameId, baseVersionId: v2.versionId, instruction: '第三轮调低难度' });
    const v3 = ready(await waitJob(page.request, third.jobId));
    expect(v3.versionNumber).toBe(3);
    await page.reload();
    await selector.selectOption(v1.versionId);
    await page.getByRole('button', { name: '预览游戏' }).click();
    const pending = page.waitForResponse((response) => response.url().endsWith(route + '/publish'));
    await page.getByRole('button', { name: '切换线上版本' }).click();
    const rollback = publishResponse.parse(await (await pending).json());
    expect(rollback).toMatchObject({ versionId: v1.versionId, publishedAt: publication.publishedAt, publicationRevision: 3 });
    await works.reload();
    await expectPublishedCover(works, v1.versionId);
    await works.route('**/versions/' + v1.versionId + '/cover.*', (request) => request.abort());
    await works.reload();
    await expect(works.locator('.work-cover-label')).toBeVisible();
    await works.close();
    const manifestV2 = new URL('/games/' + v2.gameId + '/versions/' + v2.versionId + '/manifest.json',
      process.env.PLAYWRIGHT_RUNTIME_ORIGIN);
    const superseded = await visitor.request.get(manifestV2.href);
    expect(superseded.status()).toBe(200);
    expect(await superseded.json()).toMatchObject({ versionId: v2.versionId });
    const stale = await page.request.post(route + '/publish', { data: { versionId: v2.versionId, expectedPublicationRevision: 1 } });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'PUBLICATION_CONFLICT' });
    const versions = versionHistory.parse(await (await page.request.get(route + '/versions?limit=2')).json());
    expect(versions.items.map(({ versionNumber, parentVersionId }) => [versionNumber, parentVersionId])).toEqual([
      [3, v2.versionId], [2, v1.versionId],
    ]);
    const older = versionHistory.parse(await (await page.request.get(route + '/versions?cursor=' + versions.nextCursor)).json());
    expect(older.items.map(({ versionId }) => versionId)).toEqual([v1.versionId]);
    const jobs = jobHistory.parse(await (await page.request.get(route + '/jobs')).json());
    expect(jobs.items.map(({ mode }) => mode)).toEqual(['iterate', 'iterate', 'create']);
    await play.reload();
    await expect(play.locator('iframe')).toHaveAttribute('src', new RegExp(v1.versionId));

    // The previously confirmed v2 and a separately previewed v3 race from the same publication revision.
    const anotherTab = await page.context().newPage();
    await anotherTab.goto('/studio/drafts/' + v3.gameId + '?job=' + third.jobId);
    const confirm = anotherTab.waitForResponse((response) => response.url().endsWith('/preview/confirm') && response.status() === 204);
    await anotherTab.getByRole('button', { name: '预览游戏' }).click();
    await confirm;
    const results = await Promise.all([v2, v3].map((version) => page.request.post(route + '/publish', {
      data: { versionId: version.versionId, expectedPublicationRevision: 3 },
    })));
    expect(results.map((result) => result.status()).sort()).toEqual([200, 409]);
  } finally {
    await visitor.close();
  }
});

test('iterate and cross-author Remix can be their work’s first publication, with private history and idempotent retry', async ({ page, playwright, baseURL }) => {
  expect(process.env.P3_TEST_FIXTURE).toBe('1');
  const other = await playwright.request.newContext({ baseURL });
  try {
    await register(page.request);
    await register(other);
    const first = await submit(page.request, { prompt: '草稿第一轮竞速' });
    const v1 = ready(await waitJob(page.request, first.jobId));
    const second = await submit(page.request, { mode: 'iterate', gameId: v1.gameId, baseVersionId: v1.versionId, instruction: '先修正再首次发布' });
    const v2 = ready(await waitJob(page.request, second.jobId));
    expect(v2.versionNumber).toBe(2);
    expect((await other.get('/api/games/' + v1.gameId + '/versions')).status()).toBe(404);
    await page.goto('/studio/drafts/' + v1.gameId + '?job=' + second.jobId);
    await page.getByRole('button', { name: '预览游戏' }).click();
    const publishV2 = page.waitForResponse((response) => response.url().endsWith('/publish'));
    await page.getByRole('button', { name: '发布', exact: true }).click();
    expect(publishResponse.parse(await (await publishV2).json()).versionId).toBe(v2.versionId);

    const remix = await submit(other, { mode: 'remix', baseVersionId: v2.versionId, instruction: '重新混合' });
    const remixJob = await waitJob(other, remix.jobId);
    const copy = ready(remixJob);
    expect(copy.gameId).not.toBe(v1.gameId);
    expect(copy.versionNumber).toBe(1);
    expect(remixJob.usage).toMatchObject({ inputTokens: 22, outputTokens: 34, totalTokens: 56 });
    await page.context().clearCookies();
    await page.context().addCookies(await other.storageState().then((state) => state.cookies));
    await page.goto('/studio/drafts/' + copy.gameId + '?job=' + remix.jobId);
    await page.getByRole('button', { name: '预览游戏' }).click();
    const publishRemix = page.waitForResponse((response) => response.url().endsWith('/publish'));
    await page.getByRole('button', { name: '发布', exact: true }).click();
    expect(publishResponse.parse(await (await publishRemix).json()).versionId).toBe(copy.versionId);

    const failed = await submit(other, { prompt: '[exhaust] 竞速' });
    await waitJob(other, failed.jobId, 'failed');
    const headers = { 'Idempotency-Key': randomUUID() };
    const result = await other.post('/api/jobs/' + failed.jobId + '/retry', { headers });
    expect(result.status()).toBe(202);
    const retry = jobAccepted.parse(await result.json());
    const duplicate = await other.post('/api/jobs/' + failed.jobId + '/retry', { headers });
    expect(await duplicate.json()).toEqual(retry);
    const outcome = await waitJob(other, retry.jobId, 'failed');
    expect(outcome.retryOfJobId).toBe(failed.jobId);
    expect(outcome.error?.code).toBe('VALIDATION_FAILED');
  } finally {
    await other.dispose();
  }
});
