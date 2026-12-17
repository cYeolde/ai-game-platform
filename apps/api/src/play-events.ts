import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { playEventSchema, versionPrefix } from '../../../packages/contracts/src/play.js';
import { protectMutation } from './auth.js';
import { RequestError } from './request-errors.js';

const windowMs = 60_000;
const requestsPerClient = 120;
const requestsPerProcess = 6_000;

export function registerPlayEvents(api: FastifyInstance, database: Pool, webOrigin: string) {
  const counts = new Map<string, number>();
  let requestCount = 0;
  let resetAt = 0;

  api.post('/api/play-events', {
    bodyLimit: 1024,
    onRequest: async (request, reply) => {
      protectMutation(request, webOrigin);
      const now = Date.now();
      if (now >= resetAt) {
        counts.clear();
        requestCount = 0;
        resetAt = now + windowMs;
      }
      const count = counts.get(request.ip) ?? 0;
      if (count >= requestsPerClient || requestCount >= requestsPerProcess) {
        reply.header('Retry-After', Math.ceil((resetAt - now) / 1000));
        throw new RequestError(429, 'PLAY_EVENT_RATE_LIMITED', '游玩事件提交过于频繁。');
      }
      counts.set(request.ip, count + 1);
      requestCount++;
    },
  }, async (request, reply) => {
    const parsed = playEventSchema.safeParse(request.body);
    if (!parsed.success) throw new RequestError(400, 'INVALID_PLAY_EVENT', '游玩事件无效。');
    const event = parsed.data;
    const result = await database.query(`
      WITH published AS (
        SELECT g.id AS game_id, v.id AS version_id
          FROM games g JOIN game_versions v
            ON v.game_id = g.id
         WHERE g.id = $2 AND v.id = $3 AND v.status = 'ready'
           AND g.published_at IS NOT NULL AND v.manifest_key = $7
           AND (v.id = g.published_version_id OR ($4 <> 'load_start'
             AND v.superseded_at > statement_timestamp() - interval '10 minutes'
             AND v.superseded_at <= statement_timestamp()
             AND EXISTS (SELECT 1 FROM play_events p WHERE p.play_session_id = $1 AND p.game_id = $2
               AND p.version_id = $3 AND p.event_type = 'load_start' AND p.created_at <= v.superseded_at)))
      ), stored AS (
        INSERT INTO play_events (play_session_id, game_id, version_id, event_type, duration_ms, error_code)
        SELECT $1, game_id, version_id, $4, $5, $6 FROM published
        ON CONFLICT (play_session_id, event_type) DO NOTHING
      )
      SELECT 1 FROM published
    `, [event.playSessionId, event.gameId, event.versionId, event.eventType,
      event.eventType === 'load_ready' ? event.durationMs : null,
      event.eventType === 'load_error' ? event.errorCode : null,
      versionPrefix(event.gameId, event.versionId) + 'manifest.json']);
    if (!result.rowCount) throw new RequestError(404, 'GAME_VERSION_NOT_FOUND', '找不到已发布的游戏版本。');
    return reply.code(204).send();
  });
}
