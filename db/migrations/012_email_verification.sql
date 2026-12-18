ALTER TABLE users
    ADD COLUMN email_verified_at timestamptz;

CREATE TABLE email_verification_codes (
    id uuid PRIMARY KEY,
    email text NOT NULL CHECK (email = lower(btrim(email))),
    purpose text NOT NULL CHECK (purpose = 'register'),
    code_hash text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
    salt text NOT NULL CHECK (salt ~ '^[0-9a-f]{32}$'),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
    request_ip text,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX email_verification_codes_email_purpose_created_idx
    ON email_verification_codes (email, purpose, created_at DESC);

CREATE INDEX email_verification_codes_ip_created_idx
    ON email_verification_codes (request_ip, created_at DESC)
    WHERE request_ip IS NOT NULL;

CREATE INDEX email_verification_codes_expires_idx
    ON email_verification_codes (expires_at);
