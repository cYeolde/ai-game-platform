import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { accountResponse, oauthProvidersResponse, sessionResponse } from '../../packages/contracts/src/create.js';
import { registerWithEmailCode } from './helpers/auth.js';

const stubOrigin = process.env.OAUTH_STUB_ORIGIN;

async function setNextGithub(request: import('@playwright/test').APIRequestContext, payload: object) {
  const res = await request.post(`${stubOrigin}/__control/next`, { data: payload });
  expect(res.status()).toBe(200);
}

test('GitHub OAuth full flow: signup, repeat login, anti-lockout, anti-takeover, link, unbind and replay protection', async ({ page, browser, playwright, baseURL }) => {
  expect(stubOrigin).toBeTruthy();

  const providers = oauthProvidersResponse.parse(await (await page.request.get('/api/auth/providers')).json());
  expect(providers).toEqual({
    github: { enabled: true },
    google: { enabled: false },
    emailVerification: { enabled: true },
  });

  const ghUser1 = { id: 710001 + Math.floor(Math.random() * 100000), login: 'gh-creator-' + randomUUID().slice(0, 6), name: 'GitHub 创作者' };
  const ghEmail1 = `${ghUser1.login}@example.test`;

  // 1. User cancels authorization on GitHub -> redirected back to /login with clear message.
  await setNextGithub(page.request, { mode: 'deny' });
  await page.goto('/login');
  await page.getByRole('button', { name: '使用 GitHub 继续' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('alert')).toContainText('已取消 GitHub 授权');

  // 2. Unverified primary email is rejected.
  await setNextGithub(page.request, {
    mode: 'approve',
    user: ghUser1,
    emails: [{ email: ghEmail1, primary: true, verified: false }],
  });
  await page.getByRole('button', { name: '使用 GitHub 继续' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('alert')).toContainText('验证主邮箱');

  // 3. New GitHub user signs up via cross-origin redirect + PKCE S256 -> lands on /studio with valid SameSite=Strict session.
  await setNextGithub(page.request, {
    mode: 'approve',
    user: ghUser1,
    emails: [{ email: ghEmail1, primary: true, verified: true }],
  });
  let callbackUrl = '';
  page.on('request', (req) => {
    if (req.url().includes('/api/auth/oauth/github/callback?')) callbackUrl = req.url();
  });
  await page.getByRole('button', { name: '使用 GitHub 继续' }).click();
  await expect(page).toHaveURL(/\/studio$/);
  const firstSession = sessionResponse.parse(await (await page.request.get('/api/auth/session')).json());
  expect(firstSession.user?.email).toBe(ghEmail1);
  expect(callbackUrl).toContain('state=');

  // 4. Passwordless OAuth account cannot unbind its last auth method (409 LAST_AUTH_METHOD).
  await page.goto('/me/account');
  await expect(page.getByText('@' + ghUser1.login)).toBeVisible();
  const accountInfo = accountResponse.parse(await (await page.request.get('/api/auth/account')).json());
  expect(accountInfo.user.hasPassword).toBe(false);
  expect(accountInfo.oauthAccounts).toHaveLength(1);
  await page.getByRole('button', { name: '解绑 GitHub' }).click();
  await expect(page.getByRole('alert')).toContainText('至少需保留一种登录方式');

  // 5. State replay attack is rejected.
  const replay = await playwright.request.newContext({ baseURL });
  try {
    const replayRes = await replay.get(callbackUrl, { maxRedirects: 0 });
    expect(replayRes.status()).toBe(302);
    expect(replayRes.headers().location).toContain('oauthError=OAUTH_STATE_INVALID');
  } finally {
    await replay.dispose();
  }

  // 6. Logout and sign back in via GitHub -> reuses exact same user ID.
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await setNextGithub(page.request, {
    mode: 'approve',
    user: ghUser1,
    emails: [{ email: ghEmail1, primary: true, verified: true }],
  });
  await page.getByRole('button', { name: '使用 GitHub 继续' }).click();
  await expect(page).toHaveURL(/\/(studio|me\/account)$/);
  const repeatSession = sessionResponse.parse(await (await page.request.get('/api/auth/session')).json());
  expect(repeatSession.user?.id).toBe(firstSession.user?.id);
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page).toHaveURL(/\/login$/);

  // 7. Existing local email account: GitHub login with same email MUST NOT auto-merge.
  const localEmail = `local-${randomUUID().slice(0, 8)}@example.test`;
  const localPassword = 'LocalPass1234!';
  const ghUser2 = { id: 810001 + Math.floor(Math.random() * 100000), login: 'gh-local-' + randomUUID().slice(0, 6), name: '本地合并测试' };
  const registerRes = await registerWithEmailCode(page.request, {
    email: localEmail, password: localPassword, displayName: '本地用户',
  });
  expect(registerRes.status()).toBe(201);
  await page.request.post('/api/auth/logout');

  await setNextGithub(page.request, {
    mode: 'approve',
    user: ghUser2,
    emails: [{ email: localEmail, primary: true, verified: true }],
  });
  await page.goto('/login');
  await page.getByRole('button', { name: '使用 GitHub 继续' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('alert')).toContainText('该邮箱已注册本地账号');
  expect(sessionResponse.parse(await (await page.request.get('/api/auth/session')).json()).user).toBeNull();

  // 8. Local user logs in, proves control with password, links GitHub, rotates session, and then unbinds.
  await page.getByLabel('邮箱').fill(localEmail);
  await page.getByLabel('密码').fill(localPassword);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).toHaveURL(/\/studio$/);
  await page.goto('/me/account');

  // Wrong password rejected before redirect.
  await page.getByLabel('当前账号密码').fill('WrongPassword99!');
  await page.getByRole('button', { name: '验证并绑定 GitHub' }).click();
  await expect(page.getByRole('alert')).toContainText('当前密码不正确');

  // Correct password starts link flow and binds GitHub.
  const cookiesBefore = await page.context().cookies();
  const sessionBefore = cookiesBefore.find((c) => c.name === 'game_session')?.value;
  await setNextGithub(page.request, {
    mode: 'approve',
    user: ghUser2,
    emails: [{ email: localEmail, primary: true, verified: true }],
  });
  await page.getByLabel('当前账号密码').fill(localPassword);
  await page.getByRole('button', { name: '验证并绑定 GitHub' }).click();
  await expect(page).toHaveURL(/\/me\/account$/);
  await expect(page.getByRole('status')).toContainText('GitHub 账号已成功绑定');
  await expect(page.getByText('@' + ghUser2.login)).toBeVisible();
  const cookiesAfter = await page.context().cookies();
  const sessionAfter = cookiesAfter.find((c) => c.name === 'game_session')?.value;
  expect(sessionAfter).toBeTruthy();
  expect(sessionAfter).not.toBe(sessionBefore);

  // 9. Another user trying to bind the already-bound ghUser2 is rejected with OAUTH_ALREADY_BOUND.
  const otherCtx = await browser.newContext({ baseURL });
  try {
    const otherPage = await otherCtx.newPage();
    const otherPass = 'OtherPass1234!';
    expect((await registerWithEmailCode(otherPage.request, {
      email: `other-${randomUUID().slice(0, 8)}@example.test`, password: otherPass, displayName: '其他用户',
    })).status()).toBe(201);
    await otherPage.goto('/me/account');
    await setNextGithub(otherPage.request, {
      mode: 'approve',
      user: ghUser2,
      emails: [{ email: localEmail, primary: true, verified: true }],
    });
    await otherPage.getByLabel('当前账号密码').fill(otherPass);
    await otherPage.getByRole('button', { name: '验证并绑定 GitHub' }).click();
    await expect(otherPage).toHaveURL(/\/me\/account$/);
    await expect(otherPage.getByRole('alert')).toContainText('已绑定其他业务账号');
  } finally {
    await otherCtx.close();
  }

  // 10. Original local user unbinds GitHub after verifying password.
  await page.getByLabel('输入当前密码以确认解绑').fill('WrongPassword99!');
  await page.getByRole('button', { name: '解绑 GitHub' }).click();
  await expect(page.getByRole('alert')).toContainText('当前密码不正确');

  await page.getByLabel('输入当前密码以确认解绑').fill(localPassword);
  await page.getByRole('button', { name: '解绑 GitHub' }).click();
  await expect(page.getByRole('status')).toContainText('已解绑 GitHub');
  await expect(page.getByRole('button', { name: '验证并绑定 GitHub' })).toBeVisible();
});
