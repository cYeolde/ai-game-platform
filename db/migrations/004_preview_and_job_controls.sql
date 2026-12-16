CREATE TABLE preview_grants (
    token_hash text PRIMARY KEY,
    session_hash text NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    game_id uuid NOT NULL,
    version_id uuid NOT NULL,
    expires_at timestamptz NOT NULL,
    entry_served_at timestamptz,
    confirmed_at timestamptz,
    FOREIGN KEY (game_id, version_id) REFERENCES game_versions(game_id, id) ON DELETE CASCADE
);

CREATE INDEX preview_grants_session_version_idx ON preview_grants (session_hash, game_id, version_id);

ALTER TABLE generation_jobs ADD COLUMN submission_id uuid;
ALTER TABLE generation_jobs ADD COLUMN last_retry_error_code text;
CREATE UNIQUE INDEX generation_jobs_submission_idx ON generation_jobs (user_id, submission_id)
    WHERE submission_id IS NOT NULL;
CREATE INDEX generation_jobs_user_created_idx ON generation_jobs (user_id, created_at DESC);
CREATE INDEX generation_jobs_user_active_idx ON generation_jobs (user_id)
    WHERE status IN ('pending', 'running');
