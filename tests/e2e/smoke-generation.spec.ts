import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { jobAccepted, jobResponse } from '../../packages/contracts/src/create.js';
import { registerWithEmailCode } from './helpers/auth.js';

for (const [prompt, success, repairs] of [
  ['[smoke] move with arrow keys', true, 1],
  ['[mixed] move with arrow keys', false, 2],
] as const) {
  test('explicit Responses fixture exercises AST and Headless Smoke · ' + prompt, async ({ request }) => {
    expect(process.env.P3_TEST_FIXTURE).toBe('1');
    const registration = await registerWithEmailCode(request, {
      email: randomUUID() + '@example.test', password: randomUUID(), displayName: 'Smoke check',
    });
    expect(registration.status()).toBe(201);
    const submitted = await request.post('/api/jobs', { data: { prompt } });
    expect(submitted.status()).toBe(202);
    const { jobId } = jobAccepted.parse(await submitted.json());
    async function readJob() {
      const response = await request.get('/api/jobs/' + jobId);
      expect(response.ok()).toBeTruthy();
      return jobResponse.parse(await response.json());
    }
    await expect.poll(async () => (await readJob()).status, { timeout: 15_000 }).toBe(success ? 'succeeded' : 'failed');
    const job = await readJob();
    const relevant = job.events.filter(({ agent, type }) =>
      (agent === 'Validator' || agent === 'HeadlessSmokeTester') && ['completed', 'rejected'].includes(type));
    expect(relevant.map(({ agent, type }) => [agent, type])).toEqual(success ? [
      ['Validator', 'completed'], ['HeadlessSmokeTester', 'rejected'],
      ['Validator', 'completed'], ['HeadlessSmokeTester', 'completed'],
    ] : [
      ['Validator', 'rejected'], ['Validator', 'completed'], ['HeadlessSmokeTester', 'rejected'], ['Validator', 'rejected'],
    ]);
    expect(job.events.filter(({ step, type }) => step === 'repairing' && type === 'started')).toHaveLength(repairs);
    expect(job.events.some(({ step }) => step === 'uploading')).toBe(success);
    if (success) expect(job.result?.availability).toBe('ready');
    else expect(job.error?.code).toBe('VALIDATION_FAILED');
  });
}
