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
  const navigate = useNavigate();
  const location = useLocation();
  const to = typeof location.state?.from === 'string'
    && /^\/(?:play\/[a-z0-9]+(?:-[a-z0-9]+)*|me\/bookmarks|create|studio(?:\/works|\/drafts\/[0-9a-f-]{36})?)?(?:\?|$)/i.test(location.state.from)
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
    return <main className="container"><p role="status">正在恢复会话…</p></main>;
  }
  if (user) return <Navigate to={to} state={returnState} replace />;
  const title = register ? '注册' : '登录';
  return (
    <main className="container account-layout">
      <section className="account-panel" aria-labelledby="account-title">
        <h1 id="account-title">{title}</h1>
        <nav className="auth-tabs" aria-label="登录或注册">
          <Link to="/login" state={location.state} aria-current={!register ? 'page' : undefined}>登录</Link>
          <Link to="/register" state={location.state} aria-current={register ? 'page' : undefined}>注册</Link>
        </nav>
        <form className="creator-form" onSubmit={submit}>
          {register && <label>昵称<input name="displayName" autoComplete="nickname" required maxLength={40} /></label>}
          <label>邮箱<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
          <label>密码<input name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'}
            required minLength={register ? 8 : 1} maxLength={128} /></label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button disabled={busy}>{busy ? '提交中…' : title}</button>
        </form>
      </section>
    </main>
  );
}
