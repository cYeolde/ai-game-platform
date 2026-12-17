CREATE TABLE game_likes (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (user_id, game_id)
);

CREATE TABLE game_bookmarks (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (user_id, game_id)
);

CREATE INDEX game_bookmarks_user_created_idx ON game_bookmarks (user_id, created_at DESC, game_id DESC);
CREATE INDEX games_discover_published_idx ON games (published_at DESC, id DESC)
    WHERE published_version_id IS NOT NULL;
