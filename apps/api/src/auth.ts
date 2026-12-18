import { createHash, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import {
  emailCodeRequestInput,
  loginInput,
  registerInput,
} from '../../../packages/contracts/src/create.js';
import type { SessionUser } from '../../../packages/contracts/src/create.js';
import {
  buildRegistrationCodeEmail,
  readMxOverrideMap,
  readSmtpConfig,
  sendSmtpMail,
  verifyEmailDomainMx,
} from './email.js';
import { RequestError } from './request-errors.js';

const derive = promisify(scrypt);
const cookieName = 'game_session';
export const sessionSeconds = 7 * 24 * 60 * 60;
export const emailCodeTtlSeconds = 10 * 60;
export const emailCodeCooldownSeconds = 60;
const emailCodeHourlyLimitPerEmail = 5;
const emailCodeDefaultIpHourlyLimit = 20;
const dummyPasswordHash = '0'.repeat(32) + ':' + '0'.repeat(128);

export function sessionTokenHash(request: FastifyRequest) {
  const cookie = request.headers.cookie?.match(/(?:^|;\s*)game_session=([a-f0-9]{64})(?:;|$)/);
  return cookie?.[1] ? hashToken(cookie[1]) : null;
}

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function hashVerificationCode(salt: string, code: string) {
  return createHash('sha256').update(`${salt}:${code}`).digest('hex');
}

export function verifyVerificationCodeHash(salt: string, code: string, storedHash: string) {
  const derived = hashVerificationCode(salt, code);
  return derived.length === storedHash.length
    && timingSafeEqual(Buffer.from(derived), Buffer.from(storedHash));
}

function readIpHourlyLimit(env: NodeJS.ProcessEnv = process.env) {
  const raw = env.EMAIL_CODE_IP_HOURLY_LIMIT?.trim() ?? '';
  if (!raw) return emailCodeDefaultIpHourlyLimit;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10_000) {
    throw new Error('EMAIL_CODE_IP_HOURLY_LIMIT must be an integer between 1 and 10000');
  }
  return parsed;
}

async function passwordHash(password: string, salt = randomBytes(16).toString('hex')) {
  const key = await derive(password, salt, 64) as Buffer;
  return salt + ':' + key.toString('hex');
}

export async function verifyPassword(password: string, storedHash: string | null) {
  const stored = storedHash ?? dummyPasswordHash;
  const salt = stored.split(':')[0];
  const derived = await passwordHash(password, salt);
  return Boolean(storedHash) && derived.length === stored.length
    && timingSafeEqual(Buffer.from(derived), Buffer.from(stored));
}

export function formatSessionCookie(webOrigin: string, token: string, maxAge: number) {
  const secure = webOrigin.startsWith('https:') ? '; Secure' : '';
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

export async function issueSessionCookie(
  queryable: Pool | PoolClient,
  webOrigin: string,
  userId: string,
  previousHash: string | null,
) {
  const token = randomBytes(32).toString('hex');
  await queryable.query(`
    WITH revoked AS (DELETE FROM sessions WHERE token_hash = $4)
    INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES ($1, $2, now() + $3 * interval '1 second')
  `, [hashToken(token), userId, sessionSeconds, previousHash]);
  return formatSessionCookie(webOrigin, token, sessionSeconds);
}

async function readSession(database: Pool, tokenHash: string | null) {
  if (!tokenHash) return null;
  const { rows } = await database.query<SessionUser>(`
    SELECT u.id, u.email, u.display_name AS "displayName"
      FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()
  `, [tokenHash]);
  return rows[0] ?? null;
}

export async function requireUser(database: Pool, request: FastifyRequest) {
  const sessionHash = sessionTokenHash(request);
  if (!sessionHash) throw new RequestError(401, 'AUTH_REQUIRED', '请先登录。');
  const user = await readSession(database, sessionHash);
  if (!user) throw new RequestError(401, 'AUTH_REQUIRED', '请先登录。');
  return { ...user, sessionHash };
}

export function protectMutation(request: FastifyRequest, webOrigin: string) {
  const { origin, 'sec-fetch-site': site } = request.headers;
  if ((origin !== undefined && origin !== webOrigin) || (site !== undefined && site !== 'same-origin' && site !== 'none')) {
    throw new RequestError(403, 'ORIGIN_FORBIDDEN', '请求来源无效。');
  }
}

function recordAttemptWindow(store: Map<string, number[]>, key: string, windowMs: number, limit: number) {
  const now = Date.now();
  const cutoff = now - windowMs;
  const recent = (store.get(key) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= limit) {
    store.set(key, recent);
    return false;
  }
  recent.push(now);
  store.set(key, recent);
  if (store.size > 2000) {
    for (const [entryKey, timestamps] of store) {
      if (timestamps.every((ts) => ts <= cutoff)) store.delete(entryKey);
    }
  }
  return true;
}

export function registerAuth(api: FastifyInstance, database: Pool, webOrigin: string) {
  const smtpConfig = readSmtpConfig();
  const mxOverrides = readMxOverrideMap();
  const ipHourlyLimit = readIpHourlyLimit();
  const ipAttemptStore = new Map<string, number[]>();
  const cookie = (token: string, maxAge: number) => formatSessionCookie(webOrigin, token, maxAge);

  function requireSmtp() {
    if (!smtpConfig) {
      throw new RequestError(
        503,
        'EMAIL_NOT_CONFIGURED',
        '当前环境尚未配置发信服务（SMTP），暂时无法发送注册验证码。',
      );
    }
    return smtpConfig;
  }

  api.post('/api/auth/email-codes', { bodyLimit: 4096 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    protectMutation(request, webOrigin);
    const smtp = requireSmtp();

    const input = emailCodeRequestInput.safeParse(request.body);
    if (!input.success) throw new RequestError(400, 'INVALID_EMAIL', '请输入有效的邮箱地址。');

    const { email } = input.data;
    const clientIp = (request.ip || '').slice(0, 64) || null;
    if (clientIp && !recordAttemptWindow(ipAttemptStore, clientIp, 60 * 60 * 1000, ipHourlyLimit * 2)) {
      throw new RequestError(429, 'EMAIL_CODE_RATE_LIMITED', '获取验证码过于频繁，请稍后再试。');
    }

    const { rowCount: existingUser } = await database.query('SELECT 1 FROM users WHERE email = $1', [email]);
    if (existingUser) throw new RequestError(409, 'EMAIL_IN_USE', '此邮箱已注册，请直接登录。');

    const { rows: [stats] } = await database.query<{
      hourly_email_count: number;
      seconds_since_last: number | null;
      hourly_ip_count: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM email_verification_codes
          WHERE email = $1 AND purpose = 'register' AND created_at > now() - interval '1 hour') AS hourly_email_count,
        (SELECT extract(epoch FROM (now() - max(created_at))) FROM email_verification_codes
          WHERE email = $1 AND purpose = 'register') AS seconds_since_last,
        (SELECT count(*)::int FROM email_verification_codes
          WHERE $2::text IS NOT NULL AND request_ip = $2 AND created_at > now() - interval '1 hour') AS hourly_ip_count
    `, [email, clientIp]);

    if (stats?.seconds_since_last !== null && stats?.seconds_since_last !== undefined && stats.seconds_since_last < emailCodeCooldownSeconds) {
      const retryAfter = Math.max(1, Math.ceil(emailCodeCooldownSeconds - stats.seconds_since_last));
      reply.header('Retry-After', String(retryAfter));
      throw new RequestError(429, 'EMAIL_CODE_COOLDOWN', `请等待 ${retryAfter} 秒后再重新获取验证码。`);
    }
    if ((stats?.hourly_email_count ?? 0) >= emailCodeHourlyLimitPerEmail || (stats?.hourly_ip_count ?? 0) >= ipHourlyLimit) {
      throw new RequestError(429, 'EMAIL_CODE_RATE_LIMITED', '获取验证码过于频繁，请稍后再试。');
    }

    await verifyEmailDomainMx(email, { overrides: mxOverrides });

    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const salt = randomBytes(16).toString('hex');
    const codeHash = hashVerificationCode(salt, code);
    const mail = buildRegistrationCodeEmail(code, Math.round(emailCodeTtlSeconds / 60));

    try {
      await sendSmtpMail(smtp, { to: email, ...mail });
    } catch (error) {
      if (error instanceof RequestError) {
        request.log.warn({ code: error.code }, 'Registration email delivery failed');
        throw error;
      }
      request.log.error('Unexpected error while sending registration email');
      throw new RequestError(502, 'EMAIL_DELIVERY_FAILED', '验证码发送失败，请稍后重试。');
    }

    const connection = await database.connect();
    let discard = false;
    try {
      await connection.query('BEGIN');
      await connection.query('DELETE FROM email_verification_codes WHERE expires_at <= now() - interval \'1 day\'');
      await connection.query(`
        UPDATE email_verification_codes
           SET consumed_at = now()
         WHERE email = $1 AND purpose = 'register' AND consumed_at IS NULL
      `, [email]);
      await connection.query(`
        INSERT INTO email_verification_codes (id, email, purpose, code_hash, salt, request_ip, expires_at)
        VALUES ($1, $2, 'register', $3, $4, $5, now() + $6 * interval '1 second')
      `, [randomUUID(), email, codeHash, salt, clientIp, emailCodeTtlSeconds]);
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => { discard = true; });
      throw error;
    } finally {
      connection.release(discard);
    }

    return {
      email,
      expiresInSeconds: emailCodeTtlSeconds,
      cooldownSeconds: emailCodeCooldownSeconds,
    };
  });

  api.post('/api/auth/register', { bodyLimit: 8192 }, async (request, reply) => {
    protectMutation(request, webOrigin);
    requireSmtp();

    const input = registerInput.safeParse(request.body);
    if (!input.success) {
      throw new RequestError(400, 'INVALID_REGISTRATION', '请输入有效邮箱、昵称、至少 8 位密码和 6 位邮箱验证码。');
    }

    const { email, password, displayName, verificationCode } = input.data;
    const hashedPassword = await passwordHash(password);
    const previousSessionHash = sessionTokenHash(request);

    const connection = await database.connect();
    let discard = false;
    let inTransaction = false;
    try {
      await connection.query('BEGIN');
      inTransaction = true;

      const { rowCount: existingEmail } = await connection.query(
        'SELECT 1 FROM users WHERE email = $1 FOR SHARE',
        [email],
      );
      if (existingEmail) {
        await connection.query('ROLLBACK');
        inTransaction = false;
        throw new RequestError(409, 'EMAIL_IN_USE', '此邮箱已注册，请登录。');
      }

      const { rows: [codeRow] } = await connection.query<{
        id: string;
        code_hash: string;
        salt: string;
        attempts: number;
        max_attempts: number;
        expired: boolean;
      }>(`
        SELECT id, code_hash, salt, attempts, max_attempts, (expires_at <= now()) AS expired
          FROM email_verification_codes
         WHERE email = $1 AND purpose = 'register' AND consumed_at IS NULL
         ORDER BY created_at DESC
         LIMIT 1
         FOR UPDATE
      `, [email]);

      if (!codeRow) {
        await connection.query('ROLLBACK');
        inTransaction = false;
        throw new RequestError(400, 'EMAIL_CODE_INVALID', '请先获取邮箱验证码。');
      }
      if (codeRow.expired) {
        await connection.query('UPDATE email_verification_codes SET consumed_at = now() WHERE id = $1', [codeRow.id]);
        await connection.query('COMMIT');
        inTransaction = false;
        throw new RequestError(400, 'EMAIL_CODE_EXPIRED', '验证码已过期，请重新获取。');
      }
      if (codeRow.attempts >= codeRow.max_attempts) {
        await connection.query('ROLLBACK');
        inTransaction = false;
        throw new RequestError(400, 'EMAIL_CODE_LOCKED', '验证码错误次数过多，请重新获取。');
      }
      if (!verifyVerificationCodeHash(codeRow.salt, verificationCode, codeRow.code_hash)) {
        await connection.query('UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = $1', [codeRow.id]);
        await connection.query('COMMIT');
        inTransaction = false;
        throw new RequestError(400, 'EMAIL_CODE_INVALID', '邮箱验证码不正确，请核对后重试。');
      }

      await connection.query('UPDATE email_verification_codes SET consumed_at = now() WHERE id = $1', [codeRow.id]);

      const { rows } = await connection.query<SessionUser>(`
        INSERT INTO users (id, email, password_hash, display_name, email_verified_at)
        VALUES ($1, $2, $3, $4, now())
        ON CONFLICT (email) DO NOTHING
        RETURNING id, email, display_name AS "displayName"
      `, [randomUUID(), email, hashedPassword, displayName]);
      const user = rows[0];
      if (!user) {
        await connection.query('ROLLBACK');
        inTransaction = false;
        throw new RequestError(409, 'EMAIL_IN_USE', '此邮箱已注册，请登录。');
      }

      const sessionCookie = await issueSessionCookie(connection, webOrigin, user.id, previousSessionHash);
      await connection.query('COMMIT');
      inTransaction = false;
      return reply.code(201).header('Cache-Control', 'no-store')
        .header('Set-Cookie', sessionCookie).send({ user });
    } catch (error) {
      if (inTransaction) {
        await connection.query('ROLLBACK').catch(() => { discard = true; });
      }
      throw error;
    } finally {
      connection.release(discard);
    }
  });

  api.post('/api/auth/login', { bodyLimit: 8192 }, async (request, reply) => {
    protectMutation(request, webOrigin);
    const input = loginInput.safeParse(request.body);
    if (!input.success) throw new RequestError(400, 'INVALID_LOGIN', '请输入有效邮箱和密码。');
    const { rows } = await database.query<SessionUser & { password_hash: string | null }>(`
      SELECT id, email, display_name AS "displayName", password_hash FROM users WHERE email = $1
    `, [input.data.email]);
    const account = rows[0];
    if (!(await verifyPassword(input.data.password, account?.password_hash ?? null)) || !account) {
      throw new RequestError(401, 'INVALID_CREDENTIALS', '邮箱或密码不正确。');
    }
    const user = { id: account.id, email: account.email, displayName: account.displayName };
    return reply.header('Cache-Control', 'no-store')
      .header('Set-Cookie', await issueSessionCookie(database, webOrigin, user.id, sessionTokenHash(request))).send({ user });
  });

  api.get('/api/auth/session', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { user: await readSession(database, sessionTokenHash(request)) };
  });

  api.post('/api/auth/logout', async (request, reply) => {
    protectMutation(request, webOrigin);
    const tokenHash = sessionTokenHash(request);
    if (tokenHash) await database.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
    return reply.code(204).header('Cache-Control', 'no-store').header('Set-Cookie', cookie('', 0)).send();
  });

  return { emailVerificationEnabled: Boolean(smtpConfig) };
}
