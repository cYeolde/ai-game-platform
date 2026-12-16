ALTER TABLE generation_jobs ADD UNIQUE (game_id, id);

ALTER TABLE game_versions
    DROP CONSTRAINT game_versions_source_check,
    DROP CONSTRAINT game_versions_status_check,
    ADD COLUMN source_job_id uuid UNIQUE,
    ADD COLUMN theme_color text NOT NULL DEFAULT '#352850' CHECK (theme_color ~ '^#[0-9a-fA-F]{6}$'),
    ADD COLUMN revoked_at timestamptz,
    ADD COLUMN revocation_reason text,
    ADD CHECK ((source = 'seed' AND source_job_id IS NULL) OR (source = 'generation' AND source_job_id IS NOT NULL)),
    ADD CHECK ((status = 'ready' AND revoked_at IS NULL AND revocation_reason IS NULL)
        OR (status = 'revoked' AND revoked_at IS NOT NULL AND revocation_reason IS NOT NULL)),
    ADD FOREIGN KEY (game_id, source_job_id) REFERENCES generation_jobs(game_id, id),
    ADD UNIQUE (source_job_id, id);

ALTER TABLE generation_jobs ADD FOREIGN KEY (id, result_version_id) REFERENCES game_versions(source_job_id, id);

CREATE TABLE generation_checkpoints (
    job_id uuid PRIMARY KEY REFERENCES generation_jobs(id) ON DELETE CASCADE,
    design jsonb NOT NULL,
    candidate text CHECK (octet_length(candidate) <= 65536),
    diagnostics jsonb,
    validated_sha256 text CHECK (validated_sha256 ~ '^[0-9a-f]{64}$'),
    validator_version integer CHECK (validator_version > 0),
    repairs_reserved integer NOT NULL DEFAULT 0 CHECK (repairs_reserved BETWEEN 0 AND 2),
    candidate_revision integer CHECK (candidate_revision BETWEEN 0 AND 2),
    CHECK ((candidate IS NULL) = (candidate_revision IS NULL)),
    CHECK (candidate_revision <= repairs_reserved),
    CHECK ((validated_sha256 IS NULL) = (validator_version IS NULL)),
    CHECK (validated_sha256 IS NULL OR (candidate IS NOT NULL AND diagnostics IS NULL))
);

CREATE TABLE generation_package_attempts (
    job_id uuid NOT NULL REFERENCES generation_jobs(id),
    attempt integer NOT NULL CHECK (attempt > 0),
    version_id uuid NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (job_id, attempt)
);
