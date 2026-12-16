CREATE TABLE users (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE CHECK (email = lower(btrim(email))),
    password_hash text,
    display_name text NOT NULL
);

CREATE TABLE games (
    id uuid PRIMARY KEY,
    author_id uuid NOT NULL REFERENCES users(id),
    slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    published_version_id uuid,
    published_at timestamptz,
    CHECK ((published_version_id IS NULL) = (published_at IS NULL))
);

CREATE TABLE game_versions (
    id uuid PRIMARY KEY,
    game_id uuid NOT NULL REFERENCES games(id),
    source text NOT NULL CHECK (source = 'seed'),
    status text NOT NULL CHECK (status = 'ready'),
    title text NOT NULL,
    description text NOT NULL,
    instructions text NOT NULL,
    tags text[] NOT NULL,
    cover_key text NOT NULL,
    manifest_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (game_id, id)
);

ALTER TABLE games ADD CONSTRAINT games_published_version_fk
    FOREIGN KEY (id, published_version_id) REFERENCES game_versions(game_id, id);
