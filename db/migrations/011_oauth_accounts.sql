CREATE TABLE oauth_accounts (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider text NOT NULL CHECK (provider IN ('github', 'google')),
    provider_user_id text NOT NULL CHECK (char_length(provider_user_id) BETWEEN 1 AND 128),
    provider_login text CHECK (provider_login IS NULL OR char_length(provider_login) BETWEEN 1 AND 128),
    provider_email text CHECK (provider_email IS NULL OR provider_email = lower(btrim(provider_email))),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (provider, provider_user_id),
    UNIQUE (user_id, provider)
);

CREATE INDEX oauth_accounts_user_id_idx ON oauth_accounts (user_id);

CREATE TABLE oauth_states (
    state_hash text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
    browser_binding_hash text NOT NULL CHECK (browser_binding_hash ~ '^[0-9a-f]{64}$'),
    provider text NOT NULL CHECK (provider IN ('github', 'google')),
    intent text NOT NULL CHECK (intent IN ('login', 'link')),
    code_verifier text NOT NULL CHECK (char_length(code_verifier) BETWEEN 43 AND 128),
    return_to text NOT NULL CHECK (char_length(return_to) BETWEEN 1 AND 256),
    user_id uuid REFERENCES users(id) ON DELETE CASCADE,
    session_hash text REFERENCES sessions(token_hash) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((intent = 'link') = (user_id IS NOT NULL AND session_hash IS NOT NULL))
);

CREATE INDEX oauth_states_expires_idx ON oauth_states (expires_at);
