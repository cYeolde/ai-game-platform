CREATE TABLE game_drafts (
    game_id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    prompt text NOT NULL CHECK (char_length(prompt) <= 4000),
    asset_id uuid,
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (user_id, game_id) REFERENCES games(author_id, id),
    FOREIGN KEY (user_id, asset_id) REFERENCES assets(user_id, id)
);

ALTER TABLE generation_jobs
    ADD COLUMN draft_revision integer CHECK (draft_revision > 0);

CREATE INDEX game_drafts_user_updated_idx ON game_drafts (user_id, updated_at DESC, game_id DESC);
CREATE INDEX generation_jobs_game_created_idx ON generation_jobs (game_id, created_at DESC, id DESC);
CREATE INDEX games_author_published_idx ON games (author_id, published_at DESC, id DESC)
    WHERE published_version_id IS NOT NULL;

INSERT INTO game_drafts (game_id, user_id, prompt, asset_id, created_at, updated_at)
SELECT DISTINCT ON (g.id) g.id, j.user_id, j.prompt, j.asset_id, j.created_at, j.created_at
  FROM games g JOIN generation_jobs j ON j.game_id = g.id
 WHERE g.published_version_id IS NULL
 ORDER BY g.id, j.created_at DESC, j.id DESC;
