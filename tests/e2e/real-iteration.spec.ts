import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { jobAccepted, jobResponse, publishResponse } from '../../packages/contracts/src/create.js';
import { registerWithEmailCode } from './helpers/auth.js';

const basePrompt = '制作方向键移动的目标游戏。玩家从画布左边出发，按住右方向键越过右侧终点即获胜。不要添加障碍物，20 秒未达到则失败。用彩色矩形绘制，画布加载后立即可玩。';

async function generate(page: Page, data: object) {
  const submitted = await page.request.post('/api/jobs', { data, headers: { 'Idempotency-Key': randomUUID() } });
  expect(submitted.status()).toBe(202);
  const { jobId } = jobAccepted.parse(await submitted.json());
  const read = async () => {
    const response = await page.request.get('/api/jobs/' + jobId);
    expect(response.ok()).toBeTruthy();
    return jobResponse.parse(await response.json());
  };
  await expect.poll(async () => (await read()).status, { timeout: 210_000, intervals: [1000, 2000] })
    .toMatch(/^(succeeded|failed)$/);
  const job = await read();
  expect(job.status, JSON.stringify({ jobId, error: job.error, events: job.events })).toBe('succeeded');
  expect(job.events.some((event) => event.summary.includes('测试模型替身'))).toBe(false);
  expect(job.events.some(({ modelName, inputTokens }) => !!modelName && (inputTokens ?? 0) > 0)).toBe(true);
  if (!job.result) throw Error('Generated version missing');
  return { job, version: job.result };
}

async function register(page: Page) {
  const registered = await registerWithEmailCode(page.request, {
    email: randomUUID() + '@example.test', password: randomUUID(), displayName: '真实链路验收',
  });
  expect(registered.status()).toBe(201);
}

async function play(page: Page) {
  const canvas = page.frameLocator('iframe').locator('canvas');
  await expect(canvas).toBeVisible();
  await page.bringToFront();
  await canvas.click();
  await expect.poll(() => canvas.evaluate((element) => document.activeElement === element && document.hasFocus())).toBe(true);
  await page.keyboard.down('ArrowRight');
  try { await expect(page.getByRole('heading', { name: '挑战成功', exact: true })).toBeVisible({ timeout: 16_000 }); }
  finally { await page.keyboard.up('ArrowRight'); }
}

async function preview(page: Page, jobId: string) {
  await page.goto('/create?job=' + jobId);
  await page.getByRole('button', { name: '预览游戏' }).click();
  await expect(page.getByText('游戏已就绪', { exact: false })).toBeVisible();
}

test('real Responses creates and iterates a publicly playable version', async ({ page, browser }, info) => {
  test.setTimeout(460_000);
  expect(process.env.P4_REAL_ITERATION).toBe('1');
  await register(page);
  const first = await generate(page, { prompt: basePrompt });
  const second = await generate(page, { mode: 'iterate', gameId: first.version.gameId, baseVersionId: first.version.versionId,
    instruction: '只把终点改成橙色并增加“终点”字样。保留向右移动、终点获胜和原有时限。' });
  expect(second.version.versionNumber).toBe(2);
  expect(second.job.baseVersionId).toBe(first.version.versionId);
  expect(second.job.planning?.changes?.length).toBeGreaterThan(0);
  expect(second.job.changeSummary?.length).toBeGreaterThan(0);
  await preview(page, second.job.jobId);
  const sent = page.waitForResponse((response) => response.url().endsWith('/publish'));
  await page.getByRole('button', { name: '发布', exact: true }).click();
  const publication = publishResponse.parse(await (await sent).json());
  expect(publication.versionId).toBe(second.version.versionId);
  const visitor = await browser.newPage();
  try {
    await visitor.goto('/play/' + publication.slug);
    await expect(visitor.locator('iframe')).toHaveAttribute('src', new RegExp(second.version.versionId));
    await play(visitor);
  } finally { await visitor.close(); }
  await info.attach('real-iteration', { contentType: 'application/json', body: JSON.stringify({
    firstJobId: first.job.jobId, secondJobId: second.job.jobId, versionId: second.version.versionId,
    usage: second.job.usage, agents: second.job.events.map(({ agent, type }) => [agent, type]),
  }) });
});

test('real Responses repairs one explicitly injected runtime fault', async ({ page }, info) => {
  test.setTimeout(250_000);
  expect(process.env.P4_REAL_FAULT).toBe('1');
  await register(page);
  const { job, version } = await generate(page, { prompt: basePrompt });
  const stages = job.events.filter(({ agent, type }) =>
    (agent === 'Validator' || agent === 'HeadlessSmokeTester') && ['completed', 'rejected'].includes(type));
  expect(stages.map(({ agent, type }) => [agent, type])).toEqual([
    ['Validator', 'completed'], ['HeadlessSmokeTester', 'rejected'],
    ['Validator', 'completed'], ['HeadlessSmokeTester', 'completed'],
  ]);
  expect(stages[1]?.diagnosticCodes).toEqual(['SMOKE_UPDATE_EXCEPTION']);
  expect(job.events.filter(({ step, type }) => step === 'repairing' && type === 'started')).toHaveLength(1);
  expect(job.events.find(({ step, type }) => step === 'repairing' && type === 'completed')?.outputTokens).toBeGreaterThan(0);
  await preview(page, job.jobId);
  await play(page);
  await info.attach('real-smoke-repair', { contentType: 'application/json', body: JSON.stringify({
    jobId: job.jobId, versionId: version.versionId, diagnostic: stages[1]?.diagnosticCodes, usage: job.usage,
  }) });
});
