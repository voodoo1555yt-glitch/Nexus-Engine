-- Project-scoped API keys for server-to-server access (e.g. a game server).
-- Only the SHA-256 hash of a key is stored; the plaintext is shown once at creation.
CREATE TABLE project_api_keys (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id   UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    key_prefix   TEXT NOT NULL,
    key_hash     TEXT NOT NULL UNIQUE,
    created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ,
    revoked_at   TIMESTAMPTZ
);
CREATE INDEX project_api_keys_project_idx ON project_api_keys (project_id, created_at DESC);
