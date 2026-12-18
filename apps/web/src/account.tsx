import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  accountResponse,
  oauthErrorMessage,
  oauthLinkStartResponse,
} from '../../../packages/contracts/src/create.js';
import type { AccountInfo } from '../../../packages/contracts/src/create.js';
import { ApiError, displayError, jsonPost, requestApi } from './http.js';

export function AccountSettings({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [account, setAccount] = useState<AccountInfo>();
  const [loadError, setLoadError] = useState('');
  const [reloadCount, setReloadCount] = useState(0);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    const oauthStatus = searchParams.get('oauth');
    const oauthErr = searchParams.get('oauthError');
    if (oauthStatus || oauthErr) {
      if (oauthStatus === 'linked') setNotice('GitHub 账号已成功绑定，并已刷新当前会话。');
      if (oauthErr) setActionError(oauthErrorMessage(oauthErr));
      const next = new URLSearchParams(searchParams);
      next.delete('oauth');
      next.delete('oauthError');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    const controller = new AbortController();
    setLoadError('');
    void requestApi('/api/auth/account', { signal: controller.signal })
      .then((body) => {
        if (!controller.signal.aborted) setAccount(accountResponse.parse(body));
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) onSessionExpired();
        else setLoadError(displayError(error));
      });
    return () => controller.abort();
  }, [reloadCount, onSessionExpired]);

  const githubLink = account?.oauthAccounts.find((item) => item.provider === 'github');

  async function handleBindGithub(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || busy) return;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const response = await requestApi('/api/auth/oauth/github/link-start', jsonPost({ password }));
      const { authorizeUrl } = oauthLinkStartResponse.parse(response);
      window.location.assign(authorizeUrl);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && error.code === 'AUTH_REQUIRED') {
        onSessionExpired();
        return;
      }
      setActionError(displayError(error));
      setBusy(false);
    }
  }

  async function handleUnbindGithub(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || busy) return;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      await requestApi('/api/auth/oauth/github', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(account.user.hasPassword ? { password } : {}),
      });
      setPassword('');
      setNotice('已解绑 GitHub 账号，并已刷新当前会话。');
      setReloadCount((c) => c + 1);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && error.code === 'AUTH_REQUIRED') {
        onSessionExpired();
        return;
      }
      setActionError(displayError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="container management page-enter">
      <div className="page-heading">
        <h1>账号设置</h1>
        <div className="form-actions">
          <Link className="action secondary" to="/studio/works">作品管理</Link>
          <Link className="action secondary" to="/me/bookmarks">我的收藏</Link>
        </div>
      </div>

      {!account && !loadError && <p className="meta" role="status">正在加载账号信息…</p>}
      {loadError && (
        <div className="notice" role="alert">
          <p>{loadError}</p>
          <button type="button" onClick={() => setReloadCount((c) => c + 1)}>重试</button>
        </div>
      )}

      {account && (
        <div className="account-settings-grid">
          <section className="glass-card account-info-card" aria-label="基本信息">
            <h2>基本信息</h2>
            <dl className="account-meta-list">
              <div><dt>昵称</dt><dd>{account.user.displayName}</dd></div>
              <div><dt>邮箱</dt><dd>{account.user.email}</dd></div>
              <div><dt>邮箱验证</dt><dd>{account.user.emailVerified ? '已验证' : '未验证（历史账号）'}</dd></div>
              <div><dt>本地密码</dt><dd>{account.user.hasPassword ? '已设置' : '未设置（第三方登录创建）'}</dd></div>
            </dl>
          </section>

          <section className="glass-card account-oauth-card" aria-label="第三方登录绑定">
            <h2>GitHub OAuth 绑定</h2>
            {notice && <p className="account-success" role="status">{notice}</p>}
            {actionError && <p className="form-error" role="alert">{actionError}</p>}

            {githubLink ? (
              <div className="oauth-bound-panel">
                <p className="oauth-bound-summary">
                  已绑定 GitHub：<strong>@{githubLink.providerLogin ?? 'GitHub 用户'}</strong>
                  {githubLink.providerEmail ? `（${githubLink.providerEmail}）` : ''}
                </p>
                <p className="meta">绑定时间：{new Date(githubLink.connectedAt).toLocaleString('zh-CN')}</p>
                {account.user.hasPassword ? (
                  <form className="creator-form oauth-action-form" onSubmit={(e) => void handleUnbindGithub(e)}>
                    <label>
                      输入当前密码以确认解绑
                      <input type="password" required maxLength={128} autoComplete="current-password"
                        value={password} onChange={(e) => setPassword(e.target.value)} placeholder="输入本地密码" disabled={busy} />
                    </label>
                    <div className="form-actions">
                      <button type="submit" className="secondary" disabled={busy}>{busy ? '解绑中…' : '解绑 GitHub'}</button>
                    </div>
                  </form>
                ) : (
                  <form className="oauth-action-form" onSubmit={(e) => void handleUnbindGithub(e)}>
                    <p className="meta">当前账号未设置本地密码，GitHub 为唯一登录方式。</p>
                    <button type="submit" className="secondary" disabled={busy}>{busy ? '检查中…' : '解绑 GitHub'}</button>
                  </form>
                )}
              </div>
            ) : account.providers.github.enabled ? (
              <form className="creator-form oauth-action-form" onSubmit={(e) => void handleBindGithub(e)}>
                <p className="meta">绑定已有本地账号需先验证当前密码，确认对本账号的控制权后将跳转 GitHub 授权。</p>
                <label>
                  当前账号密码
                  <input type="password" required maxLength={128} autoComplete="current-password"
                    value={password} onChange={(e) => setPassword(e.target.value)} placeholder="输入当前本地密码" disabled={busy} />
                </label>
                <div className="form-actions">
                  <button type="submit" disabled={busy}>{busy ? '正在跳转 GitHub…' : '验证并绑定 GitHub'}</button>
                </div>
              </form>
            ) : (
              <p className="meta">当前环境尚未配置 GitHub OAuth 凭证（<code>GITHUB_CLIENT_ID</code> / <code>GITHUB_CLIENT_SECRET</code>）。配置后即可在此绑定。</p>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
