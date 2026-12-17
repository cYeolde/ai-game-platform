CREATE INDEX play_events_game_ready_idx
    ON play_events (game_id)
    WHERE event_type = 'load_ready';

CREATE INDEX game_likes_game_id_idx
    ON game_likes (game_id);

ALTER TABLE games
    ADD COLUMN remixed_from_version_id uuid REFERENCES game_versions(id);

CREATE INDEX games_remixed_from_idx
    ON games (remixed_from_version_id)
    WHERE remixed_from_version_id IS NOT NULL;

WITH first_remix AS (
    SELECT DISTINCT ON (game_id) game_id, base_version_id
      FROM generation_jobs
     WHERE mode = 'remix' AND base_version_id IS NOT NULL
     ORDER BY game_id, created_at ASC, id ASC
)
UPDATE games g
   SET remixed_from_version_id = r.base_version_id
  FROM first_remix r
 WHERE g.id = r.game_id
   AND g.remixed_from_version_id IS NULL;
