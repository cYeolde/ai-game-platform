ALTER TABLE game_versions
    ADD COLUMN archived_source_job_id uuid UNIQUE,
    ADD CHECK (archived_source_job_id IS NULL OR source = 'seed' OR archived_source_job_id = source_job_id);

CREATE TABLE play_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    play_session_id uuid NOT NULL,
    game_id uuid NOT NULL,
    version_id uuid NOT NULL,
    event_type text NOT NULL CHECK (event_type IN ('load_start', 'load_ready', 'load_error', 'game_over')),
    created_at timestamptz NOT NULL DEFAULT now(),
    duration_ms integer,
    error_code text,
    FOREIGN KEY (game_id, version_id) REFERENCES game_versions(game_id, id),
    UNIQUE (play_session_id, event_type),
    CHECK ((event_type = 'load_ready' AND duration_ms IS NOT NULL AND duration_ms BETWEEN 0 AND 120000)
        OR (event_type <> 'load_ready' AND duration_ms IS NULL)),
    CHECK ((event_type = 'load_error' AND error_code IS NOT NULL AND error_code IN
            ('MANIFEST_NOT_FOUND', 'MANIFEST_UNAVAILABLE', 'MANIFEST_INVALID', 'START_TIMEOUT', 'RUNTIME_ERROR'))
        OR (event_type <> 'load_error' AND error_code IS NULL))
);
