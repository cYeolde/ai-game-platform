import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  emailCodeResponse,
  oauthErrorMessage,
  oauthProvidersResponse,
  sanitizeReturnPath,
  sessionResponse,
} from '../../../packages/contracts/src/create.js';
import type { OAuthProviders, SessionUser } from '../../../packages/contracts/src/create.js';
import { displayError, jsonPost, requestApi } from './http.js';

export function AuthForm({ register, user, sessionError, onSession }: {
  register: boolean;
  user: SessionUser | null | undefined;
  sessionError: string;
  onSession: (user: SessionUser) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [codeNotice, setCodeNotice] = useState('');
  const [oauthTip, setOauthTip] = useState('');
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [providers, setProviders] = useState<OAuthProviders>({
    github: { enabled: false },
    google: { enabled: false },
    emailVerification: { enabled: false },
  });
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const to = sanitizeReturnPath(location.state?.from, '/studio');
  const returnState = to.startsWith('/play/') && location.state?.fromDiscover === true ? { fromDiscover: true } : undefined;

  useEffect(() => {
    const oauthError = searchParams.get('oauthError');
    if (oauthError) {
      setError(oauthErrorMessage(oauthError));
      const next = new URLSearchParams(searchParams);
      next.delete('oauthError');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    const controller = new AbortController();
    void requestApi('/api/auth/providers', { signal: controller.signal })
      .then((body) => {
        if (!controller.signal.aborted) {
          setProviders(oauthProvidersResponse.parse(body));
          setProvidersLoaded(true);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  async function sendVerificationCode() {
    if (sendingCode || cooldown > 0 || busy) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('请先输入邮箱地址。');
      return;
    }
    setSendingCode(true);
    setError('');
    setCodeNotice('');
    try {
      const response = await requestApi('/api/auth/email-codes', jsonPost({ email: trimmedEmail }));
      const data = emailCodeResponse.parse(response);
      setCooldown(data.cooldownSeconds);
      setCodeNotice(`验证码已发送至 ${data.email}，${Math.round(data.expiresInSeconds / 60)} 分钟内有效。`);
    } catch (err) {
      setError(displayError(err));
    } finally {
      setSendingCode(false);
    }
  }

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

  function startGithubOAuth() {
    if (!providers.github.enabled) {
      setOauthTip('GitHub OAuth 尚未配置服务端凭证（GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET），请先配置或使用邮箱登录。');
      return;
    }
    const query = new URLSearchParams({ from: to });
    window.location.assign('/api/auth/oauth/github?' + query);
  }

  if (user === undefined && !sessionError) {
    return <main className="container account-layout"><p role="status">正在恢复会话…</p></main>;
  }
  if (user) return <Navigate to={to} state={returnState} replace />;
  const title = register ? '注册' : '登录';
  return (
    <main className="container account-layout page-enter">
      <section className="account-panel" aria-labelledby="account-title">
        <div className="auth-brand" aria-hidden="true">Museplay</div>
        <h1 id="account-title">{title}</h1>
        <p className="auth-subtitle">{register ? '创建账号以创作、保存草稿并发布你的互动游戏' : '登录以继续创作、管理草稿与收藏作品'}</p>
        <nav className="auth-tabs" aria-label="登录或注册">
          <Link to="/login" state={location.state} aria-current={!register ? 'page' : undefined}>登录</Link>
          <Link to="/register" state={location.state} aria-current={register ? 'page' : undefined}>注册</Link>
        </nav>
        {register && providersLoaded && !providers.emailVerification.enabled && (
          <p className="auth-config-banner" role="status">
            当前环境尚未配置发信服务（SMTP），配置后即可通过真实邮箱验证码完成注册。
          </p>
        )}
        <form className="creator-form" onSubmit={submit}>
          {register && (
            <label>
              昵称
              <input name="displayName" type="text" autoComplete="nickname" required maxLength={40} placeholder="你的创作者昵称" />
            </label>
          )}
          <label>
            邮箱
            <input
              name="email"
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@example.com"
            />
          </label>
          {register && (
            <div className="auth-code-field">
              <label htmlFor="register-verification-code">邮箱验证码</label>
              <div className="auth-code-row">
                <input
                  id="register-verification-code"
                  name="verificationCode"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  autoComplete="one-time-code"
                  required
                  minLength={6}
                  maxLength={6}
                  placeholder="输入 6 位验证码"
                />
                <button
                  type="button"
                  className="secondary auth-code-btn"
                  disabled={sendingCode || cooldown > 0 || busy}
                  onClick={() => void sendVerificationCode()}
                >
                  {sendingCode ? '发送中…' : cooldown > 0 ? `${cooldown}s 后重试` : '获取验证码'}
                </button>
              </div>
              {codeNotice && <p className="auth-code-status" role="status">{codeNotice}</p>}
            </div>
          )}
          <label>
            密码
            <input
              name="password"
              type="password"
              autoComplete={register ? 'new-password' : 'current-password'}
              required
              minLength={register ? 8 : 1}
              maxLength={128}
              placeholder={register ? '至少 8 位字符' : '输入密码'}
            />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="auth-submit" disabled={busy}>{busy ? '提交中…' : title}</button>
        </form>
        <div className="auth-divider">第三方账号</div>
        <div className="oauth-row">
          <button type="button" className="secondary oauth-btn"
            onClick={() => setOauthTip('Google OAuth 接入方案已纳入系统设计文档，当前请使用 GitHub 或邮箱登录。')}>Google</button>
          <button type="button" className="secondary oauth-btn" onClick={startGithubOAuth}>
            {providers.github.enabled ? '使用 GitHub 继续' : 'GitHub'}
          </button>
        </div>
        {oauthTip && <p className="oauth-note" role="status">{oauthTip}</p>}
      </section>
    </main>
  );
}
