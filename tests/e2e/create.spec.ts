import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import type { APIRequestContext, APIResponse } from '@playwright/test';
import { assetResponse, jobAccepted, jobResponse, maxImageBytes, maxImageSide } from '../../packages/contracts/src/create.js';

const image = 'db/seeds/star-catcher/cover.png';

function credentials() {
  return { email: `creator-${randomUUID()}@example.test`, password: randomUUID(), displayName: '试玩作者' };
}

async function expectCode(response: APIResponse, status: number, code: string) {
  expect(response.status()).toBe(status);
  expect(await response.json()).toMatchObject({ code, requestId: expect.any(String) });
}

async function createAccount(request: APIRequestContext) {
  const response = await request.post('/api/auth/register', { data: credentials() });
  expect(response.status()).toBe(201);
}

test('creator registers, resumes a real job, signs out, and logs in again', async ({ page, context, playwright }, testInfo) => {
  await page.goto('/studio');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('link', { name: '注册', exact: true }).click();
  const account = credentials();
  await page.getByLabel('昵称').fill(account.displayName);
  await page.getByLabel('邮箱').fill(account.email.toUpperCase());
  await page.getByLabel('密码').fill(account.password);
  await page.getByRole('button', { name: '注册', exact: true }).click();

  await expect(page.getByRole('heading', { name: '创作游戏' })).toBeVisible();
  await expect(page).toHaveURL(/\/studio$/);
  const sessionCookie = (await context.cookies()).find((cookie) => cookie.name === 'game_session');
  expect(sessionCookie).toMatchObject({ httpOnly: true, sameSite: 'Strict' });
  expect(await page.evaluate(() => document.cookie)).not.toContain('game_session');

  const prompt = '移动篮子接住星星，30 秒内收集 10 颗。';
  await page.getByLabel('游戏创意').fill(prompt);
  await page.getByLabel('附图').setInputFiles(image);
  const accepted = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/jobs'
    && response.request().method() === 'POST');
  await page.getByRole('button', { name: '提交创意' }).click();
  const response = await accepted;
  expect(response.status()).toBe(202);
  const { jobId } = jobAccepted.parse(await response.json());
  await expect(page).toHaveURL(new RegExp(`/studio\\?job=${jobId}$`));
  await page.getByText('任务日志', { exact: true }).click();
  await expect(page.getByText('已从对象存储读取图片并核对校验摘要。')).toBeVisible();
  await page.goto(`/create?job=${jobId}`);
  await page.getByText('任务日志', { exact: true }).click();
  await expect(page.locator('details.job-log').getByText(prompt, { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: '任务日志' })).toContainText('已从对象存储读取图片并核对校验摘要。');
  await page.screenshot({ path: testInfo.outputPath('create-job.png') });
  const job = jobResponse.parse(await (await page.request.get('/api/jobs/' + jobId)).json());
  expect(job).toMatchObject({ attempts: 1, jobId });
  expect(job.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'completed', step: 'checking_input' }),
  ]));
  await writeFile(testInfo.outputPath('create-job.json'), JSON.stringify(job, null, 2) + '\n');

  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expectCode(await page.request.get('/api/jobs/' + jobId), 401, 'AUTH_REQUIRED');
  const revoked = await playwright.request.newContext({
    baseURL: new URL(page.url()).origin, extraHTTPHeaders: { Cookie: `game_session=${sessionCookie?.value}` },
  });
  try {
    expect(await (await revoked.get('/api/auth/session')).json()).toEqual({ user: null });
  } finally {
    await revoked.dispose();
  }

  await page.getByLabel('邮箱').fill(account.email);
  await page.getByLabel('密码').fill(randomUUID());
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('邮箱或密码不正确');
  await page.getByLabel('密码').fill(account.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/create\\?job=${jobId}$`));
  await page.getByText('任务日志', { exact: true }).click();
  await expect(page.locator('details.job-log').getByText(prompt, { exact: true })).toBeVisible();
});

test('assets and jobs enforce access, input limits, and account boundaries', async ({ request, playwright, baseURL }) => {
  const owner = await playwright.request.newContext({ baseURL });
  const other = await playwright.request.newContext({ baseURL });
  try {
    const prompt = '限时收集金币，躲开障碍。';
    await expectCode(await request.post('/api/assets', { multipart: { image } }), 401, 'AUTH_REQUIRED');
    await expectCode(await request.post('/api/jobs', { data: { prompt } }), 401, 'AUTH_REQUIRED');
    const account = credentials();
    expect((await owner.post('/api/auth/register', { data: account })).status()).toBe(201);
    await expectCode(await owner.post('/api/auth/register', { data: { ...account, email: account.email.toUpperCase() } }),
      409, 'EMAIL_IN_USE');
    await createAccount(other);
    await expectCode(await owner.post('/api/jobs', { data: { prompt }, headers: { Origin: 'https://other.example.test' } }),
      403, 'ORIGIN_FORBIDDEN');
    await expectCode(await owner.post('/api/assets', {
      multipart: { image: { name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('invalid image') } },
    }), 415, 'INVALID_IMAGE');
    await expectCode(await owner.post('/api/assets', {
      multipart: { image: { name: 'oversized.png', mimeType: 'image/png', buffer: Buffer.alloc(maxImageBytes + 8) } },
    }), 413, 'PAYLOAD_TOO_LARGE');

    const uploaded = await owner.post('/api/assets', {
      multipart: { image: { name: 'cover.png', mimeType: 'image/png', buffer: await readFile(image) } },
    });
    expect(uploaded.status()).toBe(201);
    const { assetId } = assetResponse.parse(await uploaded.json());
    await expectCode(await other.post('/api/jobs', { data: { prompt, assetId } }), 404, 'ASSET_NOT_FOUND');
    const accepted = await owner.post('/api/jobs', { data: { prompt, assetId } });
    expect(accepted.status()).toBe(202);
    const { jobId } = jobAccepted.parse(await accepted.json());
    await expectCode(await other.get('/api/jobs/' + jobId), 404, 'JOB_NOT_FOUND');
    await expectCode(await request.get('/api/jobs/' + jobId), 401, 'AUTH_REQUIRED');
    await expectCode(await owner.post('/api/auth/logout', { headers: { 'Sec-Fetch-Site': 'cross-site' } }),
      403, 'ORIGIN_FORBIDDEN');
    expect((await owner.get('/api/jobs/' + jobId)).status()).toBe(200);
    const withoutImage = await owner.post('/api/jobs', { data: { prompt } });
    expect(withoutImage.status()).toBe(202);
    const noImageId = jobAccepted.parse(await withoutImage.json()).jobId;
    await expect.poll(async () => jobResponse.parse(await (await owner.get('/api/jobs/' + noImageId)).json())
      .events.some((event) => event.step === 'checking_input' && event.type === 'completed')).toBe(true);
  } finally {
    await Promise.all([owner.dispose(), other.dispose()]);
  }
});

test('invalid text is rejected before writing a draft or uploading its image', async ({ page }) => {
  const account = credentials();
  await expectCode(await page.request.post('/api/auth/register', {
    data: { ...account, displayName: '坏\u0000昵称' },
  }), 400, 'INVALID_REGISTRATION');
  await expectCode(await page.request.post('/api/auth/register', {
    data: { ...account, email: 'invalid', password: 'short' },
  }), 400, 'INVALID_REGISTRATION');
  expect((await page.request.post('/api/auth/register', { data: account })).status()).toBe(201);
  expect(await (await page.request.get('/api/auth/session')).json()).toMatchObject({ user: { email: account.email } });
  for (const data of [
    { prompt: '   ' }, { prompt: 'x'.repeat(4001) }, { prompt: '文本\u0000' }, { prompt: '文本\ud800' },
    { prompt: '有效内容', assetId: 'invalid' }, { prompt: '有效内容', status: 'succeeded' },
  ]) {
    await expectCode(await page.request.post('/api/jobs', { data }), 400, 'INVALID_JOB');
  }
  await expectCode(await page.request.post('/api/jobs', { data: { prompt: '有效内容', assetId: randomUUID() } }),
    404, 'ASSET_NOT_FOUND');
  await expectCode(await page.request.get('/api/jobs/bad-id'), 404, 'JOB_NOT_FOUND');
  await expectCode(await page.request.get('/api/jobs/' + randomUUID()), 404, 'JOB_NOT_FOUND');

  const mutations: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') mutations.push(new URL(request.url()).pathname);
  });
  await page.goto('/create');
  await page.getByLabel('游戏创意').fill('   ');
  await page.getByLabel('附图').setInputFiles(image);
  await page.getByRole('button', { name: '提交创意' }).click();
  await expect(page.getByRole('alert')).toHaveText('请输入 1–4000 个字符的有效游戏创意。');
  expect(mutations).toEqual([]);
});

test('real image upload validates byte format, decoded dimensions and multipart shape', async ({ request }) => {
  await createAccount(request);
  const png = await readFile(image);
  const jpeg = await sharp(png).jpeg().toBuffer();
  const webp = await sharp(png).webp().toBuffer();
  const tooWide = await sharp({
    create: { width: maxImageSide + 1, height: 1, channels: 3, background: '#000' },
  }).png().toBuffer();
  const payload = (buffer: Buffer, mimeType = 'image/png') => ({ name: 'image', mimeType, buffer });

  for (const file of [payload(jpeg), payload(tooWide), payload(png.subarray(0, 128)), payload(png, 'image/svg+xml')]) {
    await expectCode(await request.post('/api/assets', { multipart: { image: file } }), 415, 'INVALID_IMAGE');
  }
  await expectCode(await request.post('/api/assets', { data: {} }), 400, 'IMAGE_REQUIRED');
  await expectCode(await request.post('/api/assets', { multipart: { other: payload(png) } }), 400, 'IMAGE_REQUIRED');
  const duplicate = new FormData();
  for (const buffer of [png, png]) duplicate.append('image', new Blob([Uint8Array.from(buffer)], { type: 'image/png' }), 'image.png');
  await expectCode(await request.post('/api/assets', { multipart: duplicate }), 413, 'PAYLOAD_TOO_LARGE');
  const beyondProxyLimit = Buffer.alloc(6 * 1024 * 1024 + 1);
  await expectCode(await request.post('/api/assets', { multipart: { image: payload(beyondProxyLimit) } }),
    413, 'PAYLOAD_TOO_LARGE');

  for (const file of [payload(jpeg, 'image/jpeg'), payload(webp, 'image/webp')]) {
    const response = await request.post('/api/assets', { multipart: { image: file } });
    expect(response.status()).toBe(201);
    const { assetId } = assetResponse.parse(await response.json());
    const accepted = await request.post('/api/jobs', { data: { prompt: '验证上传图片的读取', assetId } });
    expect(accepted.status()).toBe(202);
    const { jobId } = jobAccepted.parse(await accepted.json());
    await expect.poll(async () => {
      const result = await request.get('/api/jobs/' + jobId);
      expect(result.status()).toBe(200);
      return jobResponse.parse(await result.json());
    }).toMatchObject({ assetId, events: expect.arrayContaining([
      { type: 'claimed' }, { type: 'completed', summary: '已从对象存储读取图片并核对校验摘要。' },
    ].map((event) => expect.objectContaining(event))) });
  }
});
