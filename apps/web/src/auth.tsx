import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { sessionResponse } from '../../../packages/contracts/src/create.js';
import type { SessionUser } from '../../../packages/contracts/src/create.js';
import { displayError, jsonPost, requestApi } from './http.js';

export function AuthForm({ register, user, sessionError, onSession }: {
  register: boolean;
  user: SessionUser | null | undefined;
  sessionError: string;
  onSession: (user: SessionUser) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [oauthTip, setOauthTip] = useState('');
  const navigate = useNavigate();
  const location = useLocation();
  const to = typeof location.state?.from === 'string'
    && /^\/(?:discover|play\/[a-z0-9]+(?:-[a-z0-9]+)*|me\/bookmarks|create|studio(?:\/works|\/drafts\/[0-9a-f-]{36})?)?(?:\?|$)/i.test(location.state.from)
    ? location.state.from : '/studio';
  const returnState = to.startsWith('/play/') && location.state?.fromDiscover === true ? { fromDiscover: true } : undefined;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const input = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try {
      const response = await requestApi(register ? '/api/auth/register' : '/api/auth/login', jsonPost(input));
      const { user } = sessionResponse.parse(response);
      if (!user) throw new Error('Session missing');
      onSession(user);
      navigate(to, { replace: true, state: returnState });
    } catch (error) {
      setError(displayError(error));
    } finally {
      setBusy(false);
    }
  }

  if (user === undefined && !sessionError) {
    return <main className="container account-layout"><p role="status">正在恢复会话…</p></main>;
  }
  if (user) return <Navigate to={to} state={returnState} replace />;
  const title = register ? '注册' : '登录';
  return (
    <main className="container account-layout">
      <section className="account-panel" aria-labelledby="account-title">
        <div className="auth-brand" aria-hidden="true">✦ Museplay</div>
        <h1 id="account-title">{title}</h1>
        <p className="auth-subtitle">{register ? '创建账号以创作、保存草稿并发布你的互动游戏' : '登录以继续创作、管理草稿与收藏作品'}</p>
        <nav className="auth-tabs" aria-label="登录或注册">
          <Link to="/login" state={location.state} aria-current={!register ? 'page' : undefined}>登录</Link>
          <Link to="/register" state={location.state} aria-current={register ? 'page' : undefined}>注册</Link>
        </nav>
        <form className="creator-form" onSubmit={submit}>
          {register && <label>昵称<input name="displayName" type="text" autoComplete="nickname" required maxLength={40} placeholder="你的创作者昵称" /></label>}
          <label>邮箱<input name="email" type="email" autoComplete="email" required maxLength={254} placeholder="name@example.com" /></label>
          <label>密码<input name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'}
            required minLength={register ? 8 : 1} maxLength={128} placeholder={register ? '至少 8 位字符' : '输入密码'} /></label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="auth-submit" disabled={busy}>{busy ? '提交中…' : title}</button>
        </form>
        <div className="auth-divider">第三方账号（OAuth 扩展位）</div>
        <div className="oauth-row">
          <button type="button" className="secondary oauth-btn"
            onClick={() => setOauthTip('Google OAuth 接入方案已纳入系统设计文档，当前请使用邮箱登录或注册。')}>Google</button>
          <button type="button" className="secondary oauth-btn"
            onClick={() => setOauthTip('GitHub OAuth 接入方案已纳入系统设计文档，当前请使用邮箱登录或注册。')}>GitHub</button>
        </div>
        {oauthTip && <p className="oauth-note" role="status">{oauthTip}</p>}
      </section>
    </main>
  );
}
