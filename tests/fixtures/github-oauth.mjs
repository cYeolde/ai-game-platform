import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

const codes = new Map();
const tokens = new Map();
let nextBehavior = {
  mode: 'approve',
  user: { id: 900001, login: 'octo-creator', name: 'Octo Creator' },
  emails: [{ email: 'octo-creator@example.test', primary: true, verified: true }],
};

/** @param {import('node:http').IncomingMessage} req */
function readBody(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (/** @type {Buffer} */ chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} data
 */
function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1:8088');

  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { status: 'ok' });
  }

  if (req.method === 'POST' && url.pathname === '/__control/next') {
    const body = JSON.parse(await readBody(req) || '{}');
    nextBehavior = body;
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/authorize') {
    const redirectUri = url.searchParams.get('redirect_uri');
    const state = url.searchParams.get('state');
    const codeChallenge = url.searchParams.get('code_challenge');
    const method = url.searchParams.get('code_challenge_method');
    if (!redirectUri || !state || !codeChallenge || method !== 'S256') {
      return sendJson(res, 400, { error: 'invalid_authorize_request' });
    }
    const target = new URL(redirectUri);
    target.searchParams.set('state', state);
    if (nextBehavior.mode === 'deny') {
      target.searchParams.set('error', 'access_denied');
      res.writeHead(302, { Location: target.href, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    const code = randomBytes(16).toString('hex');
    codes.set(code, {
      codeChallenge,
      redirectUri,
      behavior: nextBehavior,
    });
    target.searchParams.set('code', code);
    res.writeHead(302, { Location: target.href, 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  if (req.method === 'POST' && url.pathname === '/access_token') {
    const params = new URLSearchParams(await readBody(req));
    const code = params.get('code');
    const verifier = params.get('code_verifier') ?? '';
    const clientId = params.get('client_id');
    const clientSecret = params.get('client_secret');
    const entry = code ? codes.get(code) : null;
    if (!entry || clientId !== 'test-github-client' || clientSecret !== 'test-github-secret') {
      return sendJson(res, 400, { error: 'bad_verification_code' });
    }
    codes.delete(code);
    const derived = createHash('sha256').update(verifier).digest('base64url');
    if (derived !== entry.codeChallenge) {
      return sendJson(res, 400, { error: 'pkce_mismatch' });
    }
    if (entry.behavior.mode === 'token_error') {
      return sendJson(res, 502, { error: 'upstream_failed' });
    }
    const accessToken = 'gho_stub_' + randomBytes(16).toString('hex');
    tokens.set(accessToken, entry.behavior);
    return sendJson(res, 200, { access_token: accessToken, token_type: 'bearer', scope: 'read:user,user:email' });
  }

  if (req.method === 'GET' && (url.pathname === '/user' || url.pathname === '/user/emails')) {
    const auth = req.headers.authorization ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const entry = tokens.get(token);
    if (!entry) return sendJson(res, 401, { message: 'Bad credentials' });
    if (url.pathname === '/user') return sendJson(res, 200, entry.user);
    return sendJson(res, 200, entry.emails);
  }

  sendJson(res, 404, { error: 'not_found' });
});

server.listen(8088, '0.0.0.0', () => {
  console.log('github-oauth-fixture listening on 8088');
});
