import type { Pool } from 'pg';
import type { GameCard } from '../../contracts/src/play.js';
import { versionPrefix } from '../../contracts/src/play.js';

export type PublishedGame = {
  id: string;
  version_id: string;
  slug: string;
  title: string;
  description: string;
  instructions: string;
  tags: string[];
  author: string;
  published_at: Date;
  cover_key: string;
  theme_color: string;
  manifest_key: string;
  create_sample: boolean;
};

export const publishedGameColumns = `g.id, v.id AS version_id, g.slug, v.title, v.description, v.instructions,
  v.tags, u.display_name AS author, g.published_at, v.cover_key, v.manifest_key, v.theme_color,
  v.archived_source_job_id IS NOT NULL AS create_sample`;
export const publishedGameJoins = `FROM games g
  JOIN game_versions v ON v.game_id = g.id AND v.id = g.published_version_id
  JOIN users u ON u.id = g.author_id`;
export const publicVersion = "v.status = 'ready' AND g.published_at IS NOT NULL";

export async function readPublishedGames(database: Pool, slug?: string) {
  const result = await database.query<PublishedGame>(
    `SELECT ${publishedGameColumns}
       ${publishedGameJoins}
      WHERE ${publicVersion}
        AND ($1::text IS NULL OR g.slug = $1)
      ORDER BY g.published_at DESC, g.id`,
    [slug ?? null],
  );
  return result.rows;
}

export function toGameCard(game: PublishedGame, runtimeOrigin: string): GameCard {
  return {
    id: game.id,
    versionId: game.version_id,
    slug: game.slug,
    title: game.title,
    description: game.description,
    tags: game.tags,
    author: game.author,
    publishedAt: game.published_at.toISOString(),
    themeColor: game.theme_color,
    coverUrl: new URL(game.cover_key, runtimeOrigin).href,
    ...(game.create_sample ? { createSample: true } : {}),
  };
}

export async function canServePublicVersion(database: Pool, gameId: string, versionId: string) {
  const result = await database.query(
    `SELECT 1
       FROM games g
       JOIN game_versions v ON v.game_id = g.id
      WHERE g.id = $1 AND v.id = $2 AND ${publicVersion} AND v.manifest_key = $3
        AND (v.id = g.published_version_id OR
             (v.superseded_at <= statement_timestamp()
              AND v.superseded_at > statement_timestamp() - interval '10 minutes'))`,
    [gameId, versionId, `${versionPrefix(gameId, versionId)}manifest.json`],
  );
  return result.rowCount === 1;
}
