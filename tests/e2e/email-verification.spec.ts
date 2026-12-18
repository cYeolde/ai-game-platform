import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { accountResponse, oauthProvidersResponse, sessionResponse } from '../../packages/contracts/src/create.js';
import { fetchLatestVerificationCode, requestVerificationCode } from './helpers/auth.js';

test('email verification flow: MX rejection, SMTP 550 rejection, cooldown, invalid code lock, and verified signup', async ({ page }) => {
  const providers = oauthProvidersResponse.parse(await (await page.request.get('/api/auth/providers')).json());
  expect(providers.emailVerification.enabled).toBe(true);

  await page.goto('/register');

  // 1. Domain without MX record is rejected immediately on code request.
  await page.getByLabel('邮箱', { exact: true }).fill(`ghost-${randomUUID().slice(0, 6)}@no-mx.test`);
  await page.getByRole('button', { name: '获取验证码' }).click();
  await expect(page.getByRole('alert')).toContainText('该邮箱域名不存在或无法接收邮件');

  // 2. Non-existent mailbox rejected by SMTP RCPT TO 550 reports clear error.
  await page.getByLabel('邮箱', { exact: true }).fill(`bounce-${randomUUID().slice(0, 6)}@example.test`);
  await page.getByRole('button', { name: '获取验证码' }).click();
  await expect(page.getByRole('alert')).toContainText('该邮箱无法接收邮件');

  // 3. Valid email receives real 6-digit code over SMTP, enforces 60s cooldown, and rejects wrong codes.
  const validEmail = `verified-${randomUUID().slice(0, 8)}@example.test`;
  const password = 'VerifiedPass1234!';
  await page.getByLabel('昵称').fill('真实邮箱作者');
  await page.getByLabel('邮箱', { exact: true }).fill(validEmail.toUpperCase());
  await page.getByRole('button', { name: '获取验证码' }).click();
  await expect(page.getByRole('status')).toContainText(`验证码已发送至 ${validEmail}`);
  await expect(page.getByRole('button', { name: /后重试/ })).toBeDisabled();

  // Direct API request during cooldown must return 429 EMAIL_CODE_COOLDOWN with Retry-After header.
  const cooldownRes = await page.request.post('/api/auth/email-codes', { data: { email: validEmail } });
  expect(cooldownRes.status()).toBe(429);
  expect(await cooldownRes.json()).toMatchObject({ code: 'EMAIL_CODE_COOLDOWN' });
  expect(Number(cooldownRes.headers()['retry-after'])).toBeGreaterThan(0);

  const realCode = await fetchLatestVerificationCode(page.request, validEmail);
  const wrongCode = realCode === '000000' ? '111111' : '000000';

  // Wrong code is rejected.
  await page.getByLabel('邮箱验证码').fill(wrongCode);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '注册', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('邮箱验证码不正确');

  // Correct code completes registration, sets verified status, and consumes code.
  await page.getByLabel('邮箱验证码').fill(realCode);
  await page.getByRole('button', { name: '注册', exact: true }).click();
  await expect(page).toHaveURL(/\/studio$/);
  const session = sessionResponse.parse(await (await page.request.get('/api/auth/session')).json());
  expect(session.user?.email).toBe(validEmail);

  await page.goto('/me/account');
  await expect(page.getByText('已验证')).toBeVisible();
  const account = accountResponse.parse(await (await page.request.get('/api/auth/account')).json());
  expect(account.user.emailVerified).toBe(true);

  // Requesting code for already-registered email returns 409 EMAIL_IN_USE.
  const dupCodeRes = await page.request.post('/api/auth/email-codes', { data: { email: validEmail } });
  expect(dupCodeRes.status()).toBe(409);
  expect(await dupCodeRes.json()).toMatchObject({ code: 'EMAIL_IN_USE' });

  // 4. Exhausting 5 failed verification attempts locks the code.
  const lockEmail = `lock-${randomUUID().slice(0, 8)}@example.test`;
  const lockCode = await requestVerificationCode(page.request, lockEmail);
  const badLockCode = lockCode === '999999' ? '888888' : '999999';
  for (let i = 0; i < 5; i++) {
    const attempt = await page.request.post('/api/auth/register', {
      data: { email: lockEmail, password, displayName: '锁定测试', verificationCode: badLockCode },
    });
    expect(attempt.status()).toBe(400);
    expect(await attempt.json()).toMatchObject({ code: 'EMAIL_CODE_INVALID' });
  }
  const lockedAttempt = await page.request.post('/api/auth/register', {
    data: { email: lockEmail, password, displayName: '锁定测试', verificationCode: lockCode },
  });
  expect(lockedAttempt.status()).toBe(400);
  expect(await lockedAttempt.json()).toMatchObject({ code: 'EMAIL_CODE_LOCKED' });
});
