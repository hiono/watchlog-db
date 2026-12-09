-- Allow final-episode candidates to be queued before canonical identity matching.
-- db_schema_version: 2

PRAGMA foreign_keys = OFF;

CREATE TABLE final_assessments_new (
  id TEXT NOT NULL PRIMARY KEY,
  edition_id TEXT REFERENCES editions(id) ON DELETE RESTRICT,
  episode_id TEXT,
  provider_episode_id TEXT REFERENCES provider_episodes(id) ON DELETE RESTRICT,
  status TEXT NOT NULL
    CHECK (status IN ('explicit_final', 'max_completed', 'final_confirmed', 'not_final', 'needs_research', 'superseded')),
  evidence_json TEXT CHECK (evidence_json IS NULL OR json_valid(evidence_json)),
  checked_at TEXT,
  next_check_at TEXT,
  resolved_at TEXT,
  resolution_note TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (status NOT IN ('final_confirmed', 'not_final') OR resolved_at IS NOT NULL),
  CHECK (edition_id IS NOT NULL OR provider_episode_id IS NOT NULL),
  FOREIGN KEY (episode_id, edition_id) REFERENCES episodes(id, edition_id) ON DELETE RESTRICT
);

INSERT INTO final_assessments_new SELECT * FROM final_assessments;
DROP TABLE final_assessments;
ALTER TABLE final_assessments_new RENAME TO final_assessments;

CREATE INDEX idx_final_assessments_edition_status ON final_assessments(edition_id, status);
CREATE INDEX idx_final_assessments_status_next_check
  ON final_assessments(status, next_check_at) WHERE archived_at IS NULL;
CREATE INDEX idx_final_assessments_provider_episode ON final_assessments(provider_episode_id);
CREATE UNIQUE INDEX uq_final_assessments_open_provider_status
  ON final_assessments(provider_episode_id, status)
  WHERE provider_episode_id IS NOT NULL
    AND archived_at IS NULL
    AND resolved_at IS NULL
    AND status IN ('explicit_final', 'max_completed', 'needs_research');

UPDATE db_meta
SET value = '2', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'system'
WHERE key = 'db_schema_version';

PRAGMA foreign_keys = ON;
