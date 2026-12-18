import Fastify from 'fastify';
import type { FastifyError } from 'fastify';
import { slugSchema } from '../../../packages/contracts/src/play.js';
import { connectDatabase, connectStorage, getOrigins } from '../../../packages/platform/src/config.js';
import { readPublishedGames, toGameCard } from '../../../packages/platform/src/published.js';

import { registerAssets } from './assets.js';
import { registerAuth } from './auth.js';
import { registerOAuth } from './oauth.js';
import { registerGameMutations } from './games.js';
import { registerJobs } from './jobs.js';
import { registerPlayEvents } from './play-events.js';
import { registerStudio } from './studio.js';
import { registerHistory } from './version-history.js';

import { registerDiscovery } from './discovery.js';
import { RequestError } from './request-errors.js';

const api = Fastify({ logger: true, disableRequestLogging: true, trustProxy: (_address, hop) => hop === 0 });
const database = connectDatabase();
const { runtime, web } = getOrigins();
const storage = connectStorage();
database.on('error', () => api.log.error('API lost an idle database connection'));

api.setErrorHandler<FastifyError>((error, request, reply) => {
  if (error instanceof RequestError) {
    return reply.code(error.statusCode).send({ code: error.code, message: error.message, requestId: request.id });
  }
  if (error.code === 'FST_REQ_FILE_TOO_LARGE' || error.statusCode === 413) {
    return reply.code(413).send({
      code: 'PAYLOAD_TOO_LARGE', message: '提交内容超过大小上限。', requestId: request.id,
    });
  }
  const status = error.statusCode && error.statusCode < 500 ? error.statusCode : 500;
  if (status === 500) request.log.error({ code: error.code }, 'API request failed');
  return reply.code(status).send({
    code: status === 500 ? 'INTERNAL_ERROR' : 'INVALID_REQUEST',
    message: status === 500 ? '暂时无法加载，请稍后重试。' : '请求无效。',
    requestId: request.id,
  });
});

api.setNotFoundHandler((request, reply) => reply.code(404).send({
  code: 'NOT_FOUND', message: '找不到这个页面或游戏。', requestId: request.id,
}));

api.get('/api/health', async () => {
  await database.query('SELECT 1');
  return { status: 'ok' };
});

api.get('/api/games', async () => {
  const games = await readPublishedGames(database);
  return games.map((game) => toGameCard(game, runtime));
});

api.get<{ Params: { slug: string } }>('/api/games/:slug', async (request, reply) => {
  const slug = slugSchema.safeParse(request.params.slug);
  if (!slug.success) return reply.callNotFound();
  const [game] = await readPublishedGames(database, slug.data);
  if (!game) return reply.callNotFound();
  return {
    ...toGameCard(game, runtime),
    instructions: game.instructions,
    manifestUrl: new URL(game.manifest_key, runtime).href,
  };
});

const { emailVerificationEnabled } = registerAuth(api, database, web);
registerOAuth(api, database, web, emailVerificationEnabled);
registerJobs(api, database, web);
registerStudio(api, database, web, runtime);
registerHistory(api, database);

registerDiscovery(api, database, web, runtime);
registerGameMutations(api, database, web, runtime);
registerPlayEvents(api, database, web);
await registerAssets(api, database, storage, web);

api.addHook('onClose', async () => {
  storage.client.destroy();
  await database.end();
});
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void api.close());
await api.listen({ host: '0.0.0.0', port: 3000 });
