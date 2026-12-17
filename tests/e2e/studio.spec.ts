import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { draftResponse } from '../../packages/contracts/src/studio.js';

function account() {
  return { email: randomUUID() + '@example.test', password: randomUUID(), displayName: '作品作者' };
}

test('reject blank drafts, show private draft images, and delete a draft from its card', async ({ page, request }) => {
  const owner = account();
  expect((await page.request.post('/api/auth/register', { data: owner })).status()).toBe(201);
  expect((await request.post('/api/auth/register', { data: account() })).status()).toBe(201);
  await page.goto('/studio');
  await page.getByLabel('游戏创意').fill('   ');
  for (const action of ['保存草稿', '提交创意']) {
    await page.getByRole('button', { name: action }).click();
    await expect(page.getByRole('alert')).toHaveText('请填写游戏创意或上传一张图片。');
  }
  const blank = await page.request.post('/api/studio/drafts', { data: { prompt: ' \t　' } });
  expect(blank.status()).toBe(400);
  expect(await blank.json()).toMatchObject({ code: 'EMPTY_DRAFT' });

  await page.getByLabel('附图').setInputFiles('db/seeds/star-catcher/cover.png');
  await page.getByRole('button', { name: '保存草稿' }).click();
  await expect(page).toHaveURL(/\/studio\/drafts\/[a-f0-9-]{36}$/);
  const api = '/api' + new URL(page.url()).pathname;
  const draft = draftResponse.parse(await (await page.request.get(api)).json());
  expect(draft).toMatchObject({ prompt: '', assetId: expect.any(String) });

  await page.getByLabel('移除已保存的附图').check();
  await page.getByRole('button', { name: '保存草稿' }).click();
  await expect(page.getByRole('alert')).toHaveText('请填写游戏创意或上传一张图片。');
  const blankUpdate = await page.request.patch(api, { data: { prompt: '', assetId: null, revision: draft.revision } });
  expect(blankUpdate.status()).toBe(400);
  expect(await blankUpdate.json()).toMatchObject({ code: 'EMPTY_DRAFT' });
  expect((await request.delete(api)).status()).toBe(404);
  expect((await request.get('/api/assets/' + draft.assetId)).status()).toBe(404);

  await page.getByRole('link', { name: '作品管理' }).click();
  const card = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: '未命名草稿' }) });
  const image = card.getByRole('img', { name: '草稿附图' });
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
  await expect(card.getByRole('link', { name: '继续编辑' })).toBeVisible();
  const deleted = page.waitForResponse((response) => response.request().method() === 'DELETE' && response.url().endsWith(api));
  await card.getByRole('button', { name: '删除' }).click();
  expect((await deleted).status()).toBe(204);
  expect((await page.request.get(api)).status()).toBe(404);
  await expect(page.getByText('还没有保存的草稿。')).toBeVisible();
  await page.reload();
  await expect(page.getByText('还没有保存的草稿。')).toBeVisible();
});

test('save a draft, resume it after reload, resolve a conflict and queue the saved revision', async ({ page, playwright, baseURL }) => {
  const other = await playwright.request.newContext({ baseURL });
  try {
    await page.goto('/studio/works');
    await expect(page).toHaveURL(/\/login$/);
    const owner = account();
    await page.getByRole('link', { name: '注册', exact: true }).click();
    await page.getByLabel('昵称').fill(owner.displayName);
    await page.getByLabel('邮箱').fill(owner.email);
    await page.getByLabel('密码').fill(owner.password);
    await page.getByRole('button', { name: '注册', exact: true }).click();
    await expect(page).toHaveURL(/\/studio\/works$/);
    await expect(page.getByText('还没有保存的草稿。')).toBeVisible();
    await page.getByRole('link', { name: '新建创作' }).click();
    await page.getByLabel('游戏创意').fill('第一份草稿');
    await page.getByLabel('附图').setInputFiles('db/seeds/star-catcher/cover.png');
    await page.getByRole('button', { name: '保存草稿' }).click();
    await expect(page).toHaveURL(/\/studio\/drafts\/[a-f0-9-]{36}$/);
    const gameId = new URL(page.url()).pathname.split('/').at(-1)!;
    const api = '/api/studio/drafts/' + gameId;
    const draft = draftResponse.parse(await (await page.request.get(api)).json());
    expect(draft).toMatchObject({ revision: 1, prompt: '第一份草稿', assetId: expect.any(String), latestJob: null });
    expect((await page.request.get('/api/games/game-' + gameId)).status()).toBe(404);
    expect((await other.post('/api/auth/register', { data: account() })).status()).toBe(201);
    expect((await other.get(api)).status()).toBe(404);
    expect((await other.patch(api, { data: { prompt: '跨账号', revision: 1 } })).status()).toBe(404);
    expect((await other.post('/api/jobs', { data: { gameId, revision: 1 } })).status()).toBe(404);
    expect(await (await other.get('/api/studio/works')).json()).toEqual({ items: [], nextCursor: null });
    await page.reload();
    await expect(page.getByLabel('游戏创意')).toHaveValue('第一份草稿');
    await page.getByRole('link', { name: '作品管理' }).click();
    await expect(page.getByRole('heading', { name: '第一份草稿' })).toBeVisible();
    await page.getByRole('link', { name: '继续编辑' }).click();
    await page.getByLabel('游戏创意').fill('当前设备编辑');
    const secondSave = await page.request.patch(api, { data: { prompt: '另一设备编辑', assetId: draft.assetId, revision: 1 } });
    expect(secondSave.status()).toBe(200);
    await page.getByRole('button', { name: '保存草稿' }).click();
    await expect(page.getByRole('alert')).toContainText('草稿已有更新');
    await page.getByRole('button', { name: '读取最新修订，保留编辑' }).click();
    await expect(page.getByLabel('游戏创意')).toHaveValue('当前设备编辑');
    await page.getByRole('button', { name: '保存草稿' }).click();
    await expect(page.getByText('草稿已保存。')).toBeVisible();
    expect((await page.request.post('/api/jobs', { data: { gameId, revision: 2 } })).status()).toBe(409);
    await page.getByRole('button', { name: '提交创意' }).click();
    await expect(page).toHaveURL(/\?job=[a-f0-9-]{36}$/);
    const jobId = new URL(page.url()).searchParams.get('job');
    const saved = draftResponse.parse(await (await page.request.get(api)).json());
    expect(saved).toMatchObject({ revision: 3, prompt: '当前设备编辑', assetId: draft.assetId, latestJob: { jobId } });
    expect(await (await page.request.get('/api/jobs/' + jobId)).json()).toMatchObject({
      draftGameId: gameId, prompt: '当前设备编辑', assetId: draft.assetId,
    });
    await page.goto('/studio/drafts/' + gameId);
    await expect(page.getByText('任务日志', { exact: true })).toBeVisible();
  } finally {
    await other.dispose();
  }
});

test('a generated version becomes ineligible after saving another draft revision', async ({ request }) => {
  test.skip(process.env.P3_TEST_FIXTURE !== '1', 'Uses the explicit integration test provider.');
  test.setTimeout(80_000);
  expect((await request.post('/api/auth/register', { data: account() })).status()).toBe(201);
  const draft = draftResponse.parse(await (await request.post('/api/studio/drafts', { data: { prompt: '按方向键移动。' } })).json());
  const submission = { data: { gameId: draft.gameId, revision: draft.revision },
    headers: { 'Idempotency-Key': randomUUID() } };
  const { jobId } = await (await request.post('/api/jobs', submission)).json();
  let versionId = '';
  await expect.poll(async () => {
    const job = await (await request.get('/api/jobs/' + jobId)).json();
    versionId = job.result?.versionId ?? '';
    return job.result?.canPublish;
  }, { timeout: 65_000 }).toBe(true);
  expect((await request.patch('/api/studio/drafts/' + draft.gameId, {
    data: { prompt: '新版改为点击移动。', revision: draft.revision },
  })).status()).toBe(200);
  expect((await (await request.post('/api/jobs', submission)).json()).jobId).toBe(jobId);
  const old = await request.post('/api/games/' + draft.gameId + '/publish', { data: { versionId } });
  expect(old.status()).toBe(409);
  expect(await old.json()).toMatchObject({ code: 'STALE_DRAFT_VERSION' });
  expect(await (await request.get('/api/jobs/' + jobId)).json()).toMatchObject({ result: { canPublish: false } });
});
