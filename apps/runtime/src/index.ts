import { GetObjectCommand } from '@aws-sdk/client-s3';
import Fastify from 'fastify';
import type { FastifyError } from 'fastify';
import { gameIdSchema, objectContentType, packagePathSchema, versionPrefix } from '../../../packages/contracts/src/play.js';
import { connectDatabase, connectStorage, getOrigins } from '../../../packages/platform/src/config.js';
import { isPublishedVersion } from '../../../packages/platform/src/published.js';

const server = Fastify({ logger: true, disableRequestLogging: true });
const database = connectDatabase();
const { client, bucket } = connectStorage();
const { web, runtime } = getOrigins();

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

type ObjectParams = { gameId: string; versionId: string; '*': string };

server.get<{ Params: ObjectParams }>('/games/:gameId/versions/:versionId/*', async (request, reply) => {
  const { gameId, versionId, '*': path } = request.params;
  if (!gameIdSchema.safeParse(gameId).success || !gameIdSchema.safeParse(versionId).success ||
      !packagePathSchema.safeParse(path).success) return reply.callNotFound();

  const contentType = objectContentType(path);
  if (!contentType || (contentType.startsWith('text/html') && path !== 'index.html') ||
      !(await isPublishedVersion(database, gameId, versionId))) return reply.callNotFound();

  const prefix = versionPrefix(gameId, versionId);
  const objectKey = prefix + path;
  if (path === 'manifest.json') {
    reply.header('Vary', 'Origin');
    if (request.headers.origin === web) reply.header('Access-Control-Allow-Origin', web);
  }
  if (path === 'index.html') {
    const packageSource = `${runtime}/${prefix}`;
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
    const { Body } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey }), {
      abortSignal: AbortSignal.timeout(8_000),
    });
    if (!Body) throw new Error('Object body missing');
    const bytes = await Body.transformToByteArray();
    let body: Buffer | string = Buffer.from(bytes);
    if (path === 'index.html') {
      const template = body.toString('utf8');
      const marker = '<!-- GAME_WEB_ORIGIN -->';
      if (!template.includes(marker)) throw new Error('Runtime entry configuration marker missing');
      const escapedOrigin = web.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
      body = template.replace(marker, () => `<meta name="game-web-origin" content="${escapedOrigin}">`);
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
});

server.addHook('onClose', async () => {
  client.destroy();
  await database.end();
});
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void server.close());
await server.listen({ host: '0.0.0.0', port: 8081 });
