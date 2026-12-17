import { GetObjectCommand } from '@aws-sdk/client-s3';
import Fastify from 'fastify';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { gameIdSchema, isPackageFile, objectContentType, previewPrefix, versionPrefix } from '../../../packages/contracts/src/play.js';
import { connectDatabase, connectStorage, getOrigins } from '../../../packages/platform/src/config.js';
import { previewTokenHash, readPreviewKey, verifyPreview } from '../../../packages/platform/src/preview.js';
import { canServePublicVersion } from '../../../packages/platform/src/published.js';

const server = Fastify({ logger: true, disableRequestLogging: true });
const database = connectDatabase();
const { client, bucket } = connectStorage();
const { web, runtime } = getOrigins();
const previewKey = readPreviewKey();

server.addHook('onRequest', async (_request, reply) => {
  reply.headers({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  });
});
server.setNotFoundHandler((_request, reply) => reply.code(404).send({ code: 'OBJECT_NOT_FOUND' }));
server.setErrorHandler<FastifyError>((error, request, reply) => {
  request.log.error({ code: error.code, name: error.name }, 'Runtime request failed');
  return reply.code(500).send({ code: 'RUNTIME_ERROR' });
});

server.get('/health', async () => {
  await database.query('SELECT 1');
  return { status: 'ok' };
});

type ObjectParams = { gameId: string; versionId: string; '*': string; token?: string };
const publicRoute = '/games/:gameId/versions/:versionId/*';
for (const route of [publicRoute, '/preview/:token' + publicRoute]) {
  server.get<{ Params: ObjectParams }>(route, serveObject);
}

async function serveObject(request: FastifyRequest<{ Params: ObjectParams }>, reply: FastifyReply) {
  const { gameId, versionId, '*': path, token } = request.params;
  if (!gameIdSchema.safeParse(gameId).success || !gameIdSchema.safeParse(versionId).success ||
      !isPackageFile(path)) return reply.callNotFound();

  const prefix = versionPrefix(gameId, versionId);
  const routePrefix = token ? previewPrefix(token, gameId, versionId) : prefix;
  if (request.raw.url !== '/' + routePrefix + path) return reply.callNotFound();
  if (path === 'manifest.json') {
    reply.header('Vary', 'Origin');
    if (request.headers.origin === web) reply.header('Access-Control-Allow-Origin', web);
  }
  const grant = token && previewKey && verifyPreview(previewKey, token, gameId, versionId) ? previewTokenHash(token) : null;
  const allowed = token
    ? grant && await checkPreview(grant, gameId, versionId, prefix)
    : await canServePublicVersion(database, gameId, versionId);
  if (!allowed) return reply.callNotFound();

  const contentType = objectContentType(path);
  if (!contentType) return reply.callNotFound();
  const objectKey = prefix + path;
  if (path === 'index.html') {
    const packageSource = `${runtime}/${routePrefix}`;
    reply.header('Content-Security-Policy', [
      "default-src 'none'",
      `script-src ${packageSource}runtime-shell.js ${packageSource}game.js`,
      `img-src ${packageSource}`,
      `style-src ${packageSource}runtime.css`,
      "connect-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      `frame-ancestors ${web}`,
      'sandbox allow-scripts',
    ].join('; '));
  }

  try {
    let body: Buffer | string = await readObject(objectKey);
    if (path === 'index.html') {
      const template = body.toString('utf8');
      const marker = '<!-- GAME_WEB_ORIGIN -->';
      if (!template.includes(marker)) throw new Error('Runtime entry configuration marker missing');
      const escapedOrigin = web.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
      body = template.replace(marker, () => `<meta name="game-web-origin" content="${escapedOrigin}">`);
      if (grant && request.method === 'GET') {
        const { rowCount } = await database.query(`
          UPDATE preview_grants SET entry_served_at = clock_timestamp()
           WHERE token_hash = $1 AND expires_at > clock_timestamp()
        `, [grant]);
        if (!rowCount) return reply.callNotFound();
      }
    }
    request.log.info({ objectKey, status: 200 }, 'object served from S3');
    return reply.type(contentType).send(body);
  } catch (error) {
    if (error instanceof Error && ['NoSuchKey', 'NotFound'].includes(error.name)) {
      request.log.info({ objectKey, status: 404 }, 'object missing from S3');
      return reply.callNotFound();
    }
    request.log.error({ objectKey, name: error instanceof Error ? error.name : 'Unknown' }, 'S3 read failed');
    return reply.code(502).send({ code: 'STORAGE_UNAVAILABLE' });
  }
}

async function checkPreview(grant: string, gameId: string, versionId: string, prefix: string) {
  const { rowCount } = await database.query(`
    SELECT 1 FROM preview_grants p
      JOIN sessions s ON s.token_hash = p.session_hash
      JOIN game_versions v ON v.game_id = p.game_id AND v.id = p.version_id
     WHERE p.token_hash = $1 AND p.game_id = $2 AND p.version_id = $3 AND v.manifest_key = $4
       AND p.expires_at > clock_timestamp() AND s.expires_at > clock_timestamp() AND v.status = 'ready'
  `, [grant, gameId, versionId, prefix + 'manifest.json']);
  return rowCount === 1;
}

async function readObject(key: string) {
  const signal = AbortSignal.timeout(8_000);
  const { Body, ContentLength } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal });
  const limit = 6 * 1024 * 1024;
  if (!Body || !('destroy' in Body)) throw new Error('Object body missing');
  const cancel = () => Body.destroy(new Error('Object read timed out'));
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    if (ContentLength === undefined || ContentLength > limit) throw new Error('Invalid object size');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of Body) {
      size += chunk.length;
      if (size > limit) throw new Error('Object exceeded size limit');
      chunks.push(chunk);
    }
    if (size !== ContentLength) throw new Error('Incomplete object');
    return Buffer.concat(chunks, size);
  } finally {
    signal.removeEventListener('abort', cancel);
    Body.destroy();
  }
}

server.addHook('onClose', async () => {
  client.destroy();
  await database.end();
});
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void server.close());
await server.listen({ host: '0.0.0.0', port: 8081 });
