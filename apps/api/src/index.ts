import Fastify from 'fastify';
import type { FastifyError } from 'fastify';
import { slugSchema } from '../../../packages/contracts/src/play.js';
import { connectDatabase, getOrigins } from '../../../packages/platform/src/config.js';
import { readPublishedGames, toGameCard } from '../../../packages/platform/src/published.js';

const api = Fastify({ logger: true, disableRequestLogging: true });
const database = connectDatabase();
const { runtime } = getOrigins();

api.setErrorHandler<FastifyError>((error, request, reply) => {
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

api.addHook('onClose', async () => database.end());
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void api.close());
await api.listen({ host: '0.0.0.0', port: 3000 });
