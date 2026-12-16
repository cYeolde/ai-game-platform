CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE INDEX sessions_user_id_idx ON sessions(user_id);

CREATE TABLE assets (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id),
    object_key text NOT NULL UNIQUE,
    media_type text NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'image/webp')),
    byte_size integer NOT NULL CHECK (byte_size > 0),
    width integer NOT NULL CHECK (width > 0),
    height integer NOT NULL CHECK (height > 0),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, id)
);

ALTER TABLE games ADD CONSTRAINT games_author_id_id_key UNIQUE (author_id, id);

CREATE TABLE generation_jobs (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id),
    game_id uuid NOT NULL,
    prompt text NOT NULL CHECK (char_length(prompt) BETWEEN 1 AND 4000),
    asset_id uuid,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'succeeded', 'failed')),
    step text NOT NULL DEFAULT 'queued',
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    claim_id uuid,
    lease_expires_at timestamptz,
    result_version_id uuid,
    error_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, asset_id) REFERENCES assets(user_id, id),
    FOREIGN KEY (user_id, game_id) REFERENCES games(author_id, id),
    FOREIGN KEY (game_id, result_version_id) REFERENCES game_versions(game_id, id),
    CHECK ((status = 'running' AND claim_id IS NOT NULL AND lease_expires_at IS NOT NULL)
        OR (status <> 'running' AND claim_id IS NULL AND lease_expires_at IS NULL)),
    CHECK ((status = 'succeeded') = (result_version_id IS NOT NULL)),
    CHECK ((status = 'failed') = (error_code IS NOT NULL))
);

CREATE INDEX generation_jobs_queue_idx ON generation_jobs (created_at, id) WHERE status IN ('pending', 'running');

CREATE TABLE agent_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job_id uuid NOT NULL REFERENCES generation_jobs(id) ON DELETE CASCADE,
    attempt integer NOT NULL CHECK (attempt > 0),
    agent text NOT NULL,
    step text NOT NULL,
    event_type text NOT NULL,
    summary text NOT NULL,
    duration_ms integer CHECK (duration_ms >= 0),
    input_tokens integer CHECK (input_tokens >= 0),
    output_tokens integer CHECK (output_tokens >= 0),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX agent_events_job_id_idx ON agent_events (job_id, id);
