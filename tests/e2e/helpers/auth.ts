import { expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';

export const smtpStubOrigin = process.env.SMTP_STUB_ORIGIN || `http://127.0.0.1:${process.env.SMTP_STUB_PORT || '58889'}`;

export async function fetchLatestVerificationCode(request: APIRequestContext, email: string): Promise<string> {
  const res = await request.get(`${smtpStubOrigin}/messages?to=${encodeURIComponent(email.trim().toLowerCase())}`);
  expect(res.status()).toBe(200);
  const data = await res.json() as { messages: Array<{ code: string | null }> };
  const code = data.messages[0]?.code;
  expect(code).toMatch(/^[0-9]{6}$/);
  return code!;
}

export async function requestVerificationCode(request: APIRequestContext, email: string): Promise<string> {
  const res = await request.post('/api/auth/email-codes', { data: { email } });
  expect(res.status()).toBe(200);
  return fetchLatestVerificationCode(request, email);
}

export async function registerWithEmailCode(
  request: APIRequestContext,
  account: { email: string; password: string; displayName: string },
) {
  const verificationCode = await requestVerificationCode(request, account.email);
  return request.post('/api/auth/register', { data: { ...account, verificationCode } });
}

export async function registerThroughUi(
  page: Page,
  account: { email: string; password: string; displayName: string },
) {
  await page.getByLabel('昵称').fill(account.displayName);
  await page.getByLabel('邮箱', { exact: true }).fill(account.email);
  const sent = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/auth/email-codes'
    && res.request().method() === 'POST');
  await page.getByRole('button', { name: '获取验证码' }).click();
  expect((await sent).status()).toBe(200);
  const code = await fetchLatestVerificationCode(page.request, account.email);
  await page.getByLabel('邮箱验证码').fill(code);
  await page.getByLabel('密码').fill(account.password);
  await page.getByRole('button', { name: '注册', exact: true }).click();
}
