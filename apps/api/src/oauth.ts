import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  oauthLinkStartInput,
  oauthUnlinkInput,
  sanitizeReturnPath,
} from '../../../packages/contracts/src/create.js';
import type { AccountInfo, OAuthProviders } from '../../../packages/contracts/src/create.js';
import {
  hashToken,
  issueSessionCookie,
  protectMutation,
  requireUser,
  sessionTokenHash,
  verifyPassword,
} from './auth.js';
import { RequestError } from './request-errors.js';

const bindingCookieName = 'oauth_binding';
const stateTtlSeconds = 10 * 60;
const providerTimeoutMs = 10_000;

export interface GithubOAuthConfig {
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  apiBaseUrl: string;
}

export interface VerifiedOAuthIdentity {
  provider: 'github';
  providerUserId: string;
  providerLogin: string;
  email: string;
  displayName: string;
}

function validateEndpointUrl(raw: string, fallback: string) {
  const value = raw.trim() || fallback;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Invalid OAuth endpoint URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('OAuth endpoint must use http or https');
  }
  if (parsed.hostname.endsWith('.example') || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('OAuth endpoint URL contains unsupported components');
  }
  return parsed.href.replace(/\/+$/, '');
}

export function readGithubOAuthConfig(env: NodeJS.ProcessEnv = process.env): GithubOAuthConfig | null {
  const clientId = env.GITHUB_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.GITHUB_CLIENT_SECRET?.trim() ?? '';
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    authorizeUrl: validateEndpointUrl(env.GITHUB_OAUTH_AUTHORIZE_URL ?? '', 'https://github.com/login/oauth/authorize'),
    tokenUrl: validateEndpointUrl(env.GITHUB_OAUTH_TOKEN_URL ?? '', 'https://github.com/login/oauth/access_token'),
    apiBaseUrl: validateEndpointUrl(env.GITHUB_API_BASE_URL ?? '', 'https://api.github.com'),
  };
}

export function createPkceChallenge(verifier: string) {
  return createHash('sha256').update(verifier).digest('base64url');
}

function readBindingCookieHash(request: FastifyRequest) {
  const cookie = request.headers.cookie?.match(/(?:^|;\s*)oauth_binding=([a-f0-9]{64})(?:;|$)/);
  return cookie?.[1] ? hashToken(cookie[1]) : null;
}

function formatBindingCookie(webOrigin: string, token: string, maxAge: number) {
  const secure = webOrigin.startsWith('https:') ? '; Secure' : '';
  return `${bindingCookieName}=${token}; Path=/api/auth/oauth; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

const githubTokenSchema = z.object({
  access_token: z.string().min(1),
});

const githubUserSchema = z.object({
  id: z.union([z.number().int().positive(), z.string().regex(/^[1-9][0-9]*$/)]).transform(String),
  login: z.string().trim().min(1).max(128),
  name: z.string().nullable().optional(),
});

const githubEmailsSchema = z.array(z.object({
  email: z.string(),
  primary: z.boolean(),
  verified: z.boolean(),
}));

const normalizedEmailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

function sanitizeDisplayName(name: string | null | undefined, login: string) {
  const clean = (value: string) => value.replaceAll('\0', '').replace(/[\uD800-\uDFFF]/gu, '').trim();
  const preferred = name ? clean(name) : '';
  const fallback = clean(login);
  return (preferred || fallback || 'GitHub 创作者').slice(0, 40);
}

class OAuthFlowError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function exchangeGithubIdentity(
  config: GithubOAuthConfig,
  code: string,
  redirectUri: string,
  codeVerifier: string,
): Promise<VerifiedOAuthIdentity> {
  const tokenBody = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });
  let tokenResponse: Response;
  try {
    tokenResponse = await fetch(config.tokenUrl, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenBody,
      signal: AbortSignal.timeout(providerTimeoutMs),
    });
  } catch {
    throw new OAuthFlowError('OAUTH_PROVIDER_ERROR');
  }
  if (!tokenResponse.ok) throw new OAuthFlowError('OAUTH_PROVIDER_ERROR');
  const parsedToken = githubTokenSchema.safeParse(await tokenResponse.json().catch(() => null));
  if (!parsedToken.success) throw new OAuthFlowError('OAUTH_PROVIDER_ERROR');

  const authHeaders = {
    Authorization: `Bearer ${parsedToken.data.access_token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'museplay-oauth',
  };
  let userRes: Response;
  let emailsRes: Response;
  try {
    [userRes, emailsRes] = await Promise.all([
      fetch(`${config.apiBaseUrl}/user`, { headers: authHeaders, signal: AbortSignal.timeout(providerTimeoutMs) }),
      fetch(`${config.apiBaseUrl}/user/emails`, { headers: authHeaders, signal: AbortSignal.timeout(providerTimeoutMs) }),
    ]);
  } catch {
    throw new OAuthFlowError('OAUTH_PROVIDER_ERROR');
  }
  if (!userRes.ok || !emailsRes.ok) throw new OAuthFlowError('OAUTH_PROVIDER_ERROR');

  const parsedUser = githubUserSchema.safeParse(await userRes.json().catch(() => null));
  const parsedEmails = githubEmailsSchema.safeParse(await emailsRes.json().catch(() => null));
  if (!parsedUser.success || !parsedEmails.success) throw new OAuthFlowError('OAUTH_PROVIDER_ERROR');

  const primaryVerified = parsedEmails.data.find((entry) => entry.primary && entry.verified);
  if (!primaryVerified) throw new OAuthFlowError('OAUTH_EMAIL_UNVERIFIED');
  const validEmail = normalizedEmailSchema.safeParse(primaryVerified.email);
  if (!validEmail.success) throw new OAuthFlowError('OAUTH_EMAIL_UNVERIFIED');

  return {
    provider: 'github',
    providerUserId: parsedUser.data.id,
    providerLogin: parsedUser.data.login,
    email: validEmail.data,
    displayName: sanitizeDisplayName(parsedUser.data.name, parsedUser.data.login),
  };
}

function buildRedirectUrl(webOrigin: string, path: string, extraParams?: Record<string, string>) {
  const url = new URL(path, webOrigin);
  if (extraParams) {
    for (const [key, value] of Object.entries(extraParams)) url.searchParams.set(key, value);
  }
  return url.href;
}

type StateRow = {
  intent: 'login' | 'link';
  code_verifier: string;
  return_to: string;
  user_id: string | null;
  session_hash: string | null;
};

export function registerOAuth(
  api: FastifyInstance,
  database: Pool,
  webOrigin: string,
  emailVerificationEnabled = false,
) {
  const github = readGithubOAuthConfig();
  const providers: OAuthProviders = {
    github: { enabled: Boolean(github) },
    google: { enabled: false },
    emailVerification: { enabled: emailVerificationEnabled },
  };
  const callbackUri = new URL('/api/auth/oauth/github/callback', webOrigin).href;

  function requireGithub() {
    if (!github) throw new RequestError(503, 'OAUTH_NOT_CONFIGURED', '当前环境尚未配置 GitHub OAuth。');
    return github;
  }

  async function beginGithubFlow(options: {
    intent: 'login' | 'link';
    returnTo: string;
    userId: string | null;
    sessionHash: string | null;
  }) {
    const config = requireGithub();
    const state = randomBytes(32).toString('hex');
    const binding = randomBytes(32).toString('hex');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createPkceChallenge(codeVerifier);

    await database.query('DELETE FROM oauth_states WHERE expires_at <= now()');
    await database.query(`
      INSERT INTO oauth_states (
        state_hash, browser_binding_hash, provider, intent, code_verifier, return_to, user_id, session_hash, expires_at
      )
      VALUES ($1, $2, 'github', $3, $4, $5, $6, $7, now() + $8 * interval '1 second')
    `, [
      hashToken(state), hashToken(binding), options.intent, codeVerifier,
      options.returnTo, options.userId, options.sessionHash, stateTtlSeconds,
    ]);

    const authorize = new URL(config.authorizeUrl);
    authorize.searchParams.set('client_id', config.clientId);
    authorize.searchParams.set('redirect_uri', callbackUri);
    authorize.searchParams.set('scope', 'read:user user:email');
    authorize.searchParams.set('state', state);
    authorize.searchParams.set('code_challenge', codeChallenge);
    authorize.searchParams.set('code_challenge_method', 'S256');

    return {
      authorizeUrl: authorize.href,
      bindingCookie: formatBindingCookie(webOrigin, binding, stateTtlSeconds),
    };
  }

  function redirectWithClear(reply: FastifyReply, targetUrl: string, cookies: string[] = []) {
    return reply
      .code(302)
      .header('Cache-Control', 'no-store')
      .header('Referrer-Policy', 'no-referrer')
      .header('Set-Cookie', [formatBindingCookie(webOrigin, '', 0), ...cookies])
      .header('Location', targetUrl)
      .send();
  }

  api.get('/api/auth/providers', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return providers;
  });

  api.get('/api/auth/account', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(database, request);
    const [{ rows: [account] }, { rows: links }] = await Promise.all([
      database.query<{ password_hash: string | null; email_verified_at: Date | null }>(
        'SELECT password_hash, email_verified_at FROM users WHERE id = $1',
        [user.id],
      ),
      database.query<{
        provider: 'github' | 'google';
        provider_login: string | null;
        provider_email: string | null;
        created_at: Date;
      }>(`
        SELECT provider, provider_login, provider_email, created_at
          FROM oauth_accounts
         WHERE user_id = $1
         ORDER BY created_at ASC
      `, [user.id]),
    ]);
    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        hasPassword: Boolean(account?.password_hash),
        emailVerified: Boolean(account?.email_verified_at),
      },
      oauthAccounts: links.map((link) => ({
        provider: link.provider,
        providerLogin: link.provider_login,
        providerEmail: link.provider_email,
        connectedAt: link.created_at.toISOString(),
      })),
      providers,
    } satisfies AccountInfo;
  });

  api.get('/api/auth/oauth/github', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const rawFrom = (request.query as Record<string, unknown> | undefined)?.from;
    const returnTo = sanitizeReturnPath(rawFrom, '/studio');
    const flow = await beginGithubFlow({ intent: 'login', returnTo, userId: null, sessionHash: null });
    return reply
      .code(302)
      .header('Referrer-Policy', 'no-referrer')
      .header('Set-Cookie', flow.bindingCookie)
      .header('Location', flow.authorizeUrl)
      .send();
  });

  api.post('/api/auth/oauth/github/link-start', { bodyLimit: 4096 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    protectMutation(request, webOrigin);
    requireGithub();
    const user = await requireUser(database, request);
    const input = oauthLinkStartInput.safeParse(request.body);
    if (!input.success) throw new RequestError(400, 'INVALID_CREDENTIALS', '请输入当前账号密码以验证身份。');

    const { rows: [account] } = await database.query<{ password_hash: string | null; has_github: boolean }>(`
      SELECT u.password_hash,
             EXISTS (SELECT 1 FROM oauth_accounts o WHERE o.user_id = u.id AND o.provider = 'github') AS has_github
        FROM users u
       WHERE u.id = $1
    `, [user.id]);
    if (!account) throw new RequestError(401, 'AUTH_REQUIRED', '请先登录。');
    if (account.has_github) throw new RequestError(409, 'PROVIDER_ALREADY_LINKED', '当前账号已绑定 GitHub。');
    if (!(await verifyPassword(input.data.password, account.password_hash))) {
      throw new RequestError(401, 'INVALID_CREDENTIALS', '当前密码不正确。');
    }

    const flow = await beginGithubFlow({
      intent: 'link',
      returnTo: '/me/account',
      userId: user.id,
      sessionHash: user.sessionHash,
    });
    return reply.header('Set-Cookie', flow.bindingCookie).send({ authorizeUrl: flow.authorizeUrl });
  });

  api.get('/api/auth/oauth/github/callback', async (request, reply) => {
    const query = (request.query as Record<string, unknown> | undefined) ?? {};
    const stateParam = typeof query.state === 'string' && /^[a-f0-9]{64}$/.test(query.state) ? query.state : null;
    const bindingHash = readBindingCookieHash(request);

    if (!github) {
      return redirectWithClear(reply, buildRedirectUrl(webOrigin, '/login', { oauthError: 'OAUTH_NOT_CONFIGURED' }));
    }

    let consumed: StateRow | undefined;
    if (stateParam && bindingHash) {
      const { rows } = await database.query<StateRow>(`
        DELETE FROM oauth_states
         WHERE state_hash = $1 AND browser_binding_hash = $2 AND provider = 'github' AND expires_at > now()
        RETURNING intent, code_verifier, return_to, user_id, session_hash
      `, [hashToken(stateParam), bindingHash]);
      consumed = rows[0];
    }

    if (!consumed) {
      return redirectWithClear(reply, buildRedirectUrl(webOrigin, '/login', { oauthError: 'OAUTH_STATE_INVALID' }));
    }

    const errorPage = consumed.intent === 'link' ? '/me/account' : '/login';
    if (typeof query.error === 'string' && query.error) {
      const code = query.error === 'access_denied' ? 'OAUTH_CANCELLED' : 'OAUTH_PROVIDER_ERROR';
      return redirectWithClear(reply, buildRedirectUrl(webOrigin, errorPage, { oauthError: code }));
    }

    const authCode = typeof query.code === 'string' && query.code.trim().length > 0 && query.code.length <= 512
      ? query.code.trim()
      : null;
    if (!authCode) {
      return redirectWithClear(reply, buildRedirectUrl(webOrigin, errorPage, { oauthError: 'OAUTH_PROVIDER_ERROR' }));
    }

    let identity: VerifiedOAuthIdentity;
    try {
      identity = await exchangeGithubIdentity(github, authCode, callbackUri, consumed.code_verifier);
    } catch (error) {
      const code = error instanceof OAuthFlowError ? error.code : 'OAUTH_PROVIDER_ERROR';
      request.log.warn({ provider: 'github', code }, 'GitHub OAuth identity exchange failed');
      return redirectWithClear(reply, buildRedirectUrl(webOrigin, errorPage, { oauthError: code }));
    }

    const connection = await database.connect();
    let discard = false;
    try {
      await connection.query('BEGIN');
      if (consumed.intent === 'link') {
        if (!consumed.user_id || !consumed.session_hash) throw new OAuthFlowError('OAUTH_STATE_INVALID');
        const activeSession = await connection.query(
          'SELECT 1 FROM sessions WHERE token_hash = $1 AND user_id = $2 AND expires_at > now() FOR UPDATE',
          [consumed.session_hash, consumed.user_id],
        );
        if (!activeSession.rowCount) throw new OAuthFlowError('OAUTH_STATE_INVALID');
        await connection.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [consumed.user_id]);

        const { rows: [existingProvider] } = await connection.query<{ user_id: string }>(`
          SELECT user_id FROM oauth_accounts WHERE provider = 'github' AND provider_user_id = $1 FOR UPDATE
        `, [identity.providerUserId]);
        if (existingProvider && existingProvider.user_id !== consumed.user_id) {
          throw new OAuthFlowError('OAUTH_ALREADY_BOUND');
        }
        if (existingProvider) {
          await connection.query(`
            UPDATE oauth_accounts SET provider_login = $1, provider_email = $2
             WHERE provider = 'github' AND provider_user_id = $3
          `, [identity.providerLogin, identity.email, identity.providerUserId]);
        } else {
          const { rowCount: existingUserLink } = await connection.query(
            "SELECT 1 FROM oauth_accounts WHERE user_id = $1 AND provider = 'github'",
            [consumed.user_id],
          );
          if (existingUserLink) throw new OAuthFlowError('PROVIDER_ALREADY_LINKED');
          await connection.query(`
            INSERT INTO oauth_accounts (id, user_id, provider, provider_user_id, provider_login, provider_email)
            VALUES ($1, $2, 'github', $3, $4, $5)
          `, [randomUUID(), consumed.user_id, identity.providerUserId, identity.providerLogin, identity.email]);
        }
        const sessionCookie = await issueSessionCookie(connection, webOrigin, consumed.user_id, consumed.session_hash);
        await connection.query('COMMIT');
        return redirectWithClear(reply, buildRedirectUrl(webOrigin, '/me/account', { oauth: 'linked' }), [sessionCookie]);
      }

      // intent === 'login'
      const { rows: [existingLink] } = await connection.query<{ user_id: string }>(`
        SELECT user_id FROM oauth_accounts WHERE provider = 'github' AND provider_user_id = $1 FOR UPDATE
      `, [identity.providerUserId]);

      let userId: string;
      if (existingLink) {
        userId = existingLink.user_id;
        await connection.query(`
          UPDATE oauth_accounts SET provider_login = $1, provider_email = $2
           WHERE provider = 'github' AND provider_user_id = $3
        `, [identity.providerLogin, identity.email, identity.providerUserId]);
      } else {
        const { rowCount: existingEmail } = await connection.query(
          'SELECT 1 FROM users WHERE email = $1 FOR SHARE',
          [identity.email],
        );
        if (existingEmail) throw new OAuthFlowError('EMAIL_EXISTS_LINK_REQUIRED');
        userId = randomUUID();
        await connection.query(
          'INSERT INTO users (id, email, password_hash, display_name, email_verified_at) VALUES ($1, $2, NULL, $3, now())',
          [userId, identity.email, identity.displayName],
        );
        await connection.query(`
          INSERT INTO oauth_accounts (id, user_id, provider, provider_user_id, provider_login, provider_email)
          VALUES ($1, $2, 'github', $3, $4, $5)
        `, [randomUUID(), userId, identity.providerUserId, identity.providerLogin, identity.email]);
      }
      const sessionCookie = await issueSessionCookie(connection, webOrigin, userId, sessionTokenHash(request));
      await connection.query('COMMIT');
      return redirectWithClear(reply, buildRedirectUrl(webOrigin, consumed.return_to), [sessionCookie]);
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => { discard = true; });
      if (error instanceof OAuthFlowError) {
        const target = error.code === 'OAUTH_STATE_INVALID' ? '/login' : errorPage;
        return redirectWithClear(reply, buildRedirectUrl(webOrigin, target, { oauthError: error.code }));
      }
      const pgCode = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      if (pgCode === '23505') {
        const code = consumed.intent === 'link' ? 'OAUTH_ALREADY_BOUND' : 'EMAIL_EXISTS_LINK_REQUIRED';
        return redirectWithClear(reply, buildRedirectUrl(webOrigin, errorPage, { oauthError: code }));
      }
      request.log.error({ provider: 'github' }, 'GitHub OAuth callback transaction failed');
      return redirectWithClear(reply, buildRedirectUrl(webOrigin, errorPage, { oauthError: 'OAUTH_PROVIDER_ERROR' }));
    } finally {
      connection.release(discard);
    }
  });

  api.delete('/api/auth/oauth/github', { bodyLimit: 4096 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    protectMutation(request, webOrigin);
    const user = await requireUser(database, request);
    const input = oauthUnlinkInput.safeParse(request.body ?? {});
    if (!input.success) throw new RequestError(400, 'INVALID_CREDENTIALS', '密码格式无效。');

    const connection = await database.connect();
    let discard = false;
    try {
      await connection.query('BEGIN');
      const { rows: [account] } = await connection.query<{ password_hash: string | null }>(
        'SELECT password_hash FROM users WHERE id = $1 FOR UPDATE',
        [user.id],
      );
      if (!account) throw new RequestError(401, 'AUTH_REQUIRED', '请先登录。');
      const { rows: links } = await connection.query<{ provider: string }>(
        'SELECT provider FROM oauth_accounts WHERE user_id = $1 FOR UPDATE',
        [user.id],
      );
      if (!links.some((link) => link.provider === 'github')) {
        throw new RequestError(404, 'OAUTH_NOT_LINKED', '当前账号尚未绑定 GitHub。');
      }
      const otherProviders = links.filter((link) => link.provider !== 'github').length;
      if (!account.password_hash && otherProviders === 0) {
        throw new RequestError(409, 'LAST_AUTH_METHOD', '当前账号未设置本地密码，至少需保留一种登录方式。');
      }
      if (account.password_hash) {
        if (!input.data.password || !(await verifyPassword(input.data.password, account.password_hash))) {
          throw new RequestError(401, 'INVALID_CREDENTIALS', '当前密码不正确。');
        }
      }
      await connection.query("DELETE FROM oauth_accounts WHERE user_id = $1 AND provider = 'github'", [user.id]);
      const sessionCookie = await issueSessionCookie(connection, webOrigin, user.id, user.sessionHash);
      await connection.query('COMMIT');
      return reply.code(204).header('Set-Cookie', sessionCookie).send();
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => { discard = true; });
      throw error;
    } finally {
      connection.release(discard);
    }
  });
}
