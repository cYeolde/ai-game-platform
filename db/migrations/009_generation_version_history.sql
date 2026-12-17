ALTER TABLE games
    ADD COLUMN publication_revision integer NOT NULL DEFAULT 0 CHECK (publication_revision >= 0),
    ADD COLUMN publication_updated_at timestamptz;
UPDATE games SET publication_revision = 1, publication_updated_at = published_at
 WHERE published_version_id IS NOT NULL;

ALTER TABLE game_versions
    ADD COLUMN version_number integer,
    ADD COLUMN parent_version_id uuid REFERENCES game_versions(id),
    ADD COLUMN design_json jsonb CHECK (jsonb_typeof(design_json) = 'object'),
    ADD COLUMN change_summary text CHECK (char_length(change_summary) BETWEEN 1 AND 1000),
    ADD COLUMN source_sha256 text CHECK (source_sha256 ~ '^[0-9a-f]{64}$');

WITH numbered AS (
    SELECT id, row_number() OVER (PARTITION BY game_id ORDER BY created_at, id) AS number
      FROM game_versions
)
UPDATE game_versions v SET version_number = n.number FROM numbered n WHERE n.id = v.id;

UPDATE game_versions v SET design_json = c.design, source_sha256 = c.validated_sha256
  FROM generation_checkpoints c WHERE c.job_id = v.source_job_id;

ALTER TABLE game_versions
    ALTER COLUMN version_number SET NOT NULL,
    ADD UNIQUE (game_id, version_number),
    ADD CHECK (version_number > 0),
    ADD CHECK (parent_version_id <> id);

CREATE FUNCTION assign_game_version_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.version_number IS NULL THEN
        PERFORM 1 FROM games WHERE id = NEW.game_id FOR NO KEY UPDATE;
        SELECT COALESCE(max(version_number), 0) + 1 INTO NEW.version_number
          FROM game_versions WHERE game_id = NEW.game_id;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER assign_game_version_number BEFORE INSERT ON game_versions
FOR EACH ROW EXECUTE FUNCTION assign_game_version_number();

ALTER TABLE generation_jobs
    ADD COLUMN mode text NOT NULL DEFAULT 'create' CHECK (mode IN ('create', 'iterate', 'remix')),
    ADD COLUMN base_version_id uuid REFERENCES game_versions(id),
    ADD COLUMN instruction text,
    ADD COLUMN retry_of_job_id uuid,
    ADD COLUMN asset_policy text NOT NULL DEFAULT 'replace' CHECK (asset_policy IN ('inherit', 'remove', 'replace')),
    ADD COLUMN request_fingerprint text CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
    ADD CHECK ((mode = 'create') = (base_version_id IS NULL)),
    ADD CHECK (asset_policy = 'replace' OR asset_id IS NULL),
    ADD FOREIGN KEY (game_id, retry_of_job_id) REFERENCES generation_jobs(game_id, id);
UPDATE generation_jobs SET instruction = prompt;
ALTER TABLE generation_jobs
    ALTER COLUMN instruction SET NOT NULL,
    ADD CHECK (char_length(instruction) BETWEEN 1 AND 4000);
CREATE FUNCTION default_job_instruction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.instruction := COALESCE(NEW.instruction, NEW.prompt);
    RETURN NEW;
END;
$$;
CREATE TRIGGER default_job_instruction BEFORE INSERT ON generation_jobs
FOR EACH ROW EXECUTE FUNCTION default_job_instruction();
CREATE INDEX generation_jobs_game_active_idx ON generation_jobs (game_id)
 WHERE status IN ('pending', 'running');

ALTER TABLE generation_checkpoints
    ALTER COLUMN design DROP NOT NULL,
    ADD COLUMN graph_version integer CHECK (graph_version > 0),
    ADD COLUMN planning jsonb CHECK (jsonb_typeof(planning) = 'object'),
    ADD COLUMN next_node text,
    ADD COLUMN guard_decision text CHECK (guard_decision IN ('rules_passed', 'allow', 'block')),
    ADD COLUMN base_sha256 text CHECK (base_sha256 ~ '^[0-9a-f]{64}$'),
    ADD COLUMN change_summary text CHECK (char_length(change_summary) BETWEEN 1 AND 1000),
    ADD COLUMN smoke_sha256 text CHECK (smoke_sha256 ~ '^[0-9a-f]{64}$'),
    ADD COLUMN smoke_version integer CHECK (smoke_version > 0),
    ADD CHECK ((smoke_sha256 IS NULL) = (smoke_version IS NULL));

ALTER TABLE agent_events
    ADD COLUMN model_name text,
    ADD COLUMN repair_number integer CHECK (repair_number BETWEEN 1 AND 2),
    ADD COLUMN diagnostic_codes text[],
    ADD COLUMN estimated_cost_microusd bigint CHECK (estimated_cost_microusd >= 0),
    ADD COLUMN pricing_version text;
