import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { loginInput, registerInput } from '../../../packages/contracts/src/create.js';
import type { SessionUser } from '../../../packages/contracts/src/create.js';
import { RequestError } from './request-errors.js';

const derive = promisify(scrypt);
const cookieName = 'game_session';
export const sessionSeconds = 7 * 24 * 60 * 60;
const dummyPasswordHash = '0'.repeat(32) + ':' + '0'.repeat(128);

export function sessionTokenHash(request: FastifyRequest) {
  const cookie = request.headers.cookie?.match(/(?:^|;\s*)game_session=([a-f0-9]{64})(?:;|$)/);
  return cookie?.[1] ? hashToken(cookie[1]) : null;
}

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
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

export function registerAuth(api: FastifyInstance, database: Pool, webOrigin: string) {
  const cookie = (token: string, maxAge: number) => formatSessionCookie(webOrigin, token, maxAge);

  api.post('/api/auth/register', { bodyLimit: 8192 }, async (request, reply) => {
    protectMutation(request, webOrigin);
    const input = registerInput.safeParse(request.body);
    if (!input.success) throw new RequestError(400, 'INVALID_REGISTRATION', '请输入有效邮箱、昵称和至少 8 个字符的密码。');

    const { email, password, displayName } = input.data;
    const token = randomBytes(32).toString('hex');
    const { rows } = await database.query<SessionUser>(`
      WITH account AS (
        INSERT INTO users (id, email, password_hash, display_name)
        VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING
        RETURNING id, email, display_name AS "displayName"
      ), revoked AS (
        DELETE FROM sessions WHERE token_hash = $7 AND EXISTS (SELECT 1 FROM account)
      ), stored AS (
        INSERT INTO sessions (token_hash, user_id, expires_at)
        SELECT $5, id, now() + $6 * interval '1 second' FROM account
      )
      SELECT * FROM account
    `, [randomUUID(), email, await passwordHash(password), displayName,
      hashToken(token), sessionSeconds, sessionTokenHash(request)]);
    const user = rows[0];
    if (!user) throw new RequestError(409, 'EMAIL_IN_USE', '此邮箱已注册，请登录。');
    return reply.code(201).header('Cache-Control', 'no-store')
      .header('Set-Cookie', cookie(token, sessionSeconds)).send({ user });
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
}
