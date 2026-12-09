-- One-time pairing codes let a client obtain its ingest token without
-- copying a long-lived secret through chat or a script file.
-- db_schema_version: 3

CREATE TABLE pairing_codes (
  id TEXT NOT NULL PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE CHECK (length(code_hash) = 64),
  purpose TEXT NOT NULL CHECK (purpose IN ('ingest_token')),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'operator'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system'))
);
CREATE INDEX idx_pairing_codes_expires ON pairing_codes(expires_at) WHERE used_at IS NULL;

UPDATE db_meta
SET value = '3', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'system'
WHERE key = 'db_schema_version';
