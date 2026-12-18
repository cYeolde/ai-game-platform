import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { jobAccepted, jobResponse, publishResponse } from '../../packages/contracts/src/create.js';
import { gameDetailSchema } from '../../packages/contracts/src/play.js';

async function waitJob(request: import('@playwright/test').APIRequestContext, id: string) {
  const read = async () => {
    const response = await request.get('/api/jobs/' + id);
    expect(response.status()).toBe(200);
    return jobResponse.parse(await response.json());
  };
  await expect.poll(async () => (await read()).status, { timeout: 20_000 }).toBe('succeeded');
  return read();
}

test('guest clicks Remix from Play, signs in, generates, publishes with provenance, and cross-author private remix is blocked', async ({ page, playwright, baseURL }) => {
  expect(process.env.P3_TEST_FIXTURE).toBe('1');

  // Create an author-owned unpublished draft first to verify cross-author private Remix is rejected.
  const authorA = await playwright.request.newContext({ baseURL });
  let privateVersionId = '';
  try {
    expect((await authorA.post('/api/auth/register', { data: {
      email: randomUUID() + '@example.test', password: randomUUID(), displayName: '私密作者',
    } })).status()).toBe(201);
    const privSubmit = await authorA.post('/api/jobs', {
      data: { prompt: '私密未公开竞速' },
      headers: { 'Idempotency-Key': randomUUID() },
    });
    expect(privSubmit.status()).toBe(202);
    const privJob = await waitJob(authorA, jobAccepted.parse(await privSubmit.json()).jobId);
    privateVersionId = privJob.result!.versionId;
  } finally {
    await authorA.dispose();
  }

  // Guest opens public Play page and clicks Remix -> redirected to login -> registers -> returns to /studio/remix/star-catcher.
  await page.goto('/play/star-catcher');
  await page.getByRole('link', { name: '登录后 Remix 二创' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('link', { name: '注册', exact: true }).click();
  await page.getByLabel('昵称').fill('二创作者');
  await page.getByLabel('邮箱').fill(randomUUID() + '@example.test');
  await page.getByLabel('密码').fill(randomUUID());
  await page.getByRole('button', { name: '注册', exact: true }).click();
  await expect(page).toHaveURL(/\/studio\/remix\/star-catcher$/);
  await expect(page.getByRole('heading', { name: /基于《星星接力》二创/ })).toBeVisible();

  // Cross-author attempt to remix authorA's unpublished version must fail with 404 BASE_VERSION_UNAVAILABLE.
  const forbiddenRemix = await page.request.post('/api/jobs', {
    data: { mode: 'remix', baseVersionId: privateVersionId, instruction: '尝试跨作者二创私密草稿' },
    headers: { 'Idempotency-Key': randomUUID() },
  });
  expect(forbiddenRemix.status()).toBe(404);
  expect(await forbiddenRemix.json()).toMatchObject({ code: 'BASE_VERSION_UNAVAILABLE' });

  // Submit Remix via UI with a replacement image upload -> lands on Studio draft/job page -> wait -> preview -> publish.
  await page.getByLabel('你的二创想法').fill('把星星接力改成更快节奏的霓虹版');
  await page.getByRole('radio', { name: '上传新图片替换' }).check();
  await page.locator('#remix-image').setInputFiles('db/seeds/star-catcher/cover.png');
  const uploaded = page.waitForResponse((res) => res.url().endsWith('/api/assets') && res.request().method() === 'POST');
  const submitted = page.waitForResponse((res) => res.url().endsWith('/api/jobs') && res.request().method() === 'POST');
  await page.getByRole('button', { name: '开始 Remix 生成' }).click();
  expect((await uploaded).status()).toBe(201);
  const accepted = jobAccepted.parse(await (await submitted).json());
  await expect(page).toHaveURL(new RegExp(`/studio/drafts/${accepted.gameId}\\?job=${accepted.jobId}$`));

  await waitJob(page.request, accepted.jobId);
  await page.getByRole('button', { name: '预览游戏' }).click();
  await expect(page.getByRole('status').filter({ hasText: '游戏已就绪' })).toBeVisible();
  const publishedRes = page.waitForResponse((res) => res.url().endsWith(`/api/games/${accepted.gameId}/publish`));
  await page.getByRole('button', { name: '发布', exact: true }).click();
  const published = publishResponse.parse(await (await publishedRes).json());

  // Guest verifies public Play and Discover show Remix provenance linking back to star-catcher.
  const guest = await playwright.request.newContext({ baseURL });
  try {
    const detail = gameDetailSchema.parse(await (await guest.get(`/api/games/${published.slug}`)).json());
    expect(detail.remixedFrom).toEqual({ slug: 'star-catcher', title: '星星接力', author: expect.any(String) });
  } finally {
    await guest.dispose();
  }

  await page.goto(`/play/${published.slug}`);
  const originLink = page.locator('.remix-origin-pill').getByRole('link', { name: '星星接力' });
  await expect(originLink).toBeVisible();
  await originLink.click();
  await expect(page).toHaveURL(/\/play\/star-catcher$/);
});
