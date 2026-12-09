-- watchlog-db initial schema
-- schema_name: watchlog-db
-- db_schema_version: 1
-- api_version: v1
-- payload_version: 1
--
-- SQLite / Cloudflare D1 compatible.
-- Timestamps are UTC ISO 8601 text. Date-only values are YYYY-MM-DD.
-- The migration runner records this file in schema_migrations with its checksum.

PRAGMA foreign_keys = ON;

CREATE TABLE db_meta (
  key TEXT NOT NULL PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0)
);

CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY CHECK (version > 0),
  name TEXT NOT NULL UNIQUE,
  checksum_sha256 TEXT NOT NULL CHECK (length(checksum_sha256) = 64),
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  applied_by TEXT NOT NULL DEFAULT 'system'
    CHECK (applied_by IN ('operator', 'ingest_client', 'import', 'system'))
);

CREATE TABLE works (
  id TEXT NOT NULL PRIMARY KEY,
  media_type TEXT NOT NULL CHECK (media_type IN ('series', 'movie', 'special', 'other')),
  canonical_title TEXT NOT NULL CHECK (length(trim(canonical_title)) > 0),
  normalized_title TEXT NOT NULL CHECK (length(trim(normalized_title)) > 0),
  original_title TEXT,
  first_release_year INTEGER CHECK (first_release_year IS NULL OR first_release_year BETWEEN 1800 AND 2200),
  notes TEXT,
  merged_into_work_id TEXT REFERENCES works(id) ON DELETE RESTRICT,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (merged_into_work_id IS NULL OR merged_into_work_id <> id)
);
CREATE INDEX idx_works_normalized_title ON works(normalized_title);
CREATE INDEX idx_works_media_type ON works(media_type) WHERE archived_at IS NULL;

CREATE TABLE seasons (
  id TEXT NOT NULL PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE RESTRICT,
  season_no INTEGER CHECK (season_no IS NULL OR season_no >= 0),
  label TEXT,
  release_year INTEGER CHECK (release_year IS NULL OR release_year BETWEEN 1800 AND 2200),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  UNIQUE (id, work_id)
);
CREATE UNIQUE INDEX uq_seasons_work_season_no
  ON seasons(work_id, season_no) WHERE season_no IS NOT NULL AND archived_at IS NULL;
CREATE INDEX idx_seasons_work_id ON seasons(work_id);

CREATE TABLE editions (
  id TEXT NOT NULL PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE RESTRICT,
  season_id TEXT,
  label TEXT NOT NULL CHECK (length(trim(label)) > 0),
  edition_kind TEXT NOT NULL CHECK (edition_kind IN ('original', 'broadcast', 'streaming', 'theatrical', 'other')),
  total_episodes INTEGER CHECK (total_episodes IS NULL OR total_episodes > 0),
  total_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (total_status IN ('unknown', 'planned', 'confirmed')),
  official_url TEXT,
  total_source_url TEXT,
  total_verified_at TEXT,
  total_note TEXT,
  merged_into_edition_id TEXT REFERENCES editions(id) ON DELETE RESTRICT,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (total_status = 'unknown' OR total_episodes IS NOT NULL),
  CHECK (merged_into_edition_id IS NULL OR merged_into_edition_id <> id),
  UNIQUE (id, work_id),
  UNIQUE (id, season_id),
  FOREIGN KEY (season_id, work_id) REFERENCES seasons(id, work_id) ON DELETE RESTRICT
);
CREATE INDEX idx_editions_work_id ON editions(work_id);
CREATE INDEX idx_editions_season_id ON editions(season_id);
CREATE INDEX idx_editions_total_status ON editions(total_status) WHERE archived_at IS NULL;

CREATE TABLE episodes (
  id TEXT NOT NULL PRIMARY KEY,
  edition_id TEXT NOT NULL REFERENCES editions(id) ON DELETE RESTRICT,
  episode_no INTEGER CHECK (episode_no IS NULL OR episode_no >= 0),
  episode_label TEXT,
  title TEXT,
  air_date TEXT CHECK (air_date IS NULL OR air_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  runtime_seconds INTEGER CHECK (runtime_seconds IS NULL OR runtime_seconds >= 0),
  is_final INTEGER CHECK (is_final IS NULL OR is_final IN (0, 1)),
  final_evidence_json TEXT CHECK (final_evidence_json IS NULL OR json_valid(final_evidence_json)),
  merged_into_episode_id TEXT REFERENCES episodes(id) ON DELETE RESTRICT,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (merged_into_episode_id IS NULL OR merged_into_episode_id <> id),
  UNIQUE (id, edition_id)
);
CREATE UNIQUE INDEX uq_episodes_edition_episode_no
  ON episodes(edition_id, episode_no) WHERE episode_no IS NOT NULL AND archived_at IS NULL;
CREATE INDEX idx_episodes_edition_id ON episodes(edition_id);
CREATE INDEX idx_episodes_is_final ON episodes(is_final) WHERE archived_at IS NULL;

CREATE TABLE work_aliases (
  id TEXT NOT NULL PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE RESTRICT,
  alias TEXT NOT NULL CHECK (length(trim(alias)) > 0),
  normalized_alias TEXT NOT NULL CHECK (length(trim(normalized_alias)) > 0),
  language TEXT,
  source TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0)
);
CREATE UNIQUE INDEX uq_work_aliases_work_normalized_language
  ON work_aliases(work_id, normalized_alias, coalesce(language, ''))
  WHERE archived_at IS NULL;
CREATE INDEX idx_work_aliases_normalized_alias ON work_aliases(normalized_alias);

CREATE TABLE providers (
  code TEXT NOT NULL PRIMARY KEY CHECK (length(trim(code)) > 0),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  provider_kind TEXT NOT NULL
    CHECK (provider_kind IN ('streaming', 'broadcast', 'recorder', 'import', 'manual')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0)
);

CREATE TABLE provider_titles (
  id TEXT NOT NULL PRIMARY KEY,
  provider_code TEXT NOT NULL REFERENCES providers(code) ON DELETE RESTRICT,
  external_id TEXT NOT NULL CHECK (length(trim(external_id)) > 0),
  external_url TEXT,
  display_title TEXT NOT NULL CHECK (length(trim(display_title)) > 0),
  work_id TEXT REFERENCES works(id) ON DELETE RESTRICT,
  season_id TEXT,
  edition_id TEXT,
  match_status TEXT NOT NULL DEFAULT 'unmatched'
    CHECK (match_status IN ('unmatched', 'candidate', 'matched', 'rejected')),
  availability_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (availability_status IN ('available', 'unavailable', 'unknown')),
  access_kind TEXT NOT NULL DEFAULT 'unknown'
    CHECK (access_kind IN ('free', 'subscription', 'rental', 'purchase', 'broadcast', 'unknown')),
  available_from TEXT,
  available_until TEXT,
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  disappeared_at TEXT,
  provider_metadata_json TEXT CHECK (provider_metadata_json IS NULL OR json_valid(provider_metadata_json)),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (season_id IS NULL OR work_id IS NOT NULL),
  CHECK (edition_id IS NULL OR work_id IS NOT NULL),
  CHECK (available_from IS NULL OR available_until IS NULL OR available_from <= available_until),
  CHECK (first_seen_at <= last_seen_at),
  UNIQUE (provider_code, external_id),
  UNIQUE (id, provider_code),
  FOREIGN KEY (season_id, work_id) REFERENCES seasons(id, work_id) ON DELETE RESTRICT,
  FOREIGN KEY (edition_id, work_id) REFERENCES editions(id, work_id) ON DELETE RESTRICT,
  FOREIGN KEY (edition_id, season_id) REFERENCES editions(id, season_id) ON DELETE RESTRICT
);
CREATE INDEX idx_provider_titles_work_id ON provider_titles(work_id);
CREATE INDEX idx_provider_titles_edition_id ON provider_titles(edition_id);
CREATE INDEX idx_provider_titles_match_status ON provider_titles(match_status) WHERE archived_at IS NULL;
CREATE INDEX idx_provider_titles_availability ON provider_titles(provider_code, availability_status);

CREATE TABLE provider_episodes (
  id TEXT NOT NULL PRIMARY KEY,
  provider_title_id TEXT NOT NULL REFERENCES provider_titles(id) ON DELETE RESTRICT,
  external_id TEXT NOT NULL CHECK (length(trim(external_id)) > 0),
  external_url TEXT,
  display_title TEXT NOT NULL CHECK (length(trim(display_title)) > 0),
  provider_episode_no INTEGER CHECK (provider_episode_no IS NULL OR provider_episode_no >= 0),
  provider_index INTEGER,
  content_kind TEXT NOT NULL DEFAULT 'other'
    CHECK (content_kind IN ('main', 'special', 'clip', 'trailer', 'digest', 'other')),
  episode_id TEXT REFERENCES episodes(id) ON DELETE RESTRICT,
  match_status TEXT NOT NULL DEFAULT 'unmatched'
    CHECK (match_status IN ('unmatched', 'candidate', 'matched', 'rejected')),
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  available_from TEXT,
  available_until TEXT,
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  disappeared_at TEXT,
  description_hash TEXT,
  provider_metadata_json TEXT CHECK (provider_metadata_json IS NULL OR json_valid(provider_metadata_json)),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (available_from IS NULL OR available_until IS NULL OR available_from <= available_until),
  CHECK (first_seen_at <= last_seen_at),
  UNIQUE (provider_title_id, external_id)
);
CREATE INDEX idx_provider_episodes_episode_id ON provider_episodes(episode_id);
CREATE INDEX idx_provider_episodes_external_id ON provider_episodes(external_id);
CREATE INDEX idx_provider_episodes_match_status ON provider_episodes(match_status) WHERE archived_at IS NULL;
CREATE INDEX idx_provider_episodes_available_until ON provider_episodes(available_until);

CREATE TABLE clients (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (name IN ('operator', 'ingest_client')),
  role TEXT NOT NULL CHECK (role IN ('operator', 'ingest_only')),
  last_seen_version TEXT,
  last_seen_at TEXT,
  revoked_at TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0)
);

CREATE TABLE ingest_runs (
  id TEXT NOT NULL PRIMARY KEY,
  provider_code TEXT NOT NULL REFERENCES providers(code) ON DELETE RESTRICT,
  client_id TEXT REFERENCES clients(id) ON DELETE RESTRICT,
  run_kind TEXT NOT NULL
    CHECK (run_kind IN ('favorites', 'watchlist', 'history', 'final_candidates', 'import')),
  completeness TEXT NOT NULL CHECK (completeness IN ('full_snapshot', 'partial')),
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at TEXT,
  received_count INTEGER NOT NULL DEFAULT 0 CHECK (received_count >= 0),
  changed_count INTEGER NOT NULL DEFAULT 0 CHECK (changed_count >= 0),
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error')),
  error_summary TEXT,
  db_schema_version INTEGER NOT NULL DEFAULT 1 CHECK (db_schema_version > 0),
  payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version > 0),
  client_name TEXT NOT NULL
    CHECK (client_name IN ('operator', 'ingest_client', 'import', 'system')),
  client_version TEXT,
  idempotency_key TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (finished_at IS NULL OR started_at <= finished_at),
  CHECK (status = 'ok' OR error_summary IS NOT NULL)
);
CREATE UNIQUE INDEX uq_ingest_runs_idempotency_key
  ON ingest_runs(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_ingest_runs_provider_started ON ingest_runs(provider_code, started_at);
CREATE INDEX idx_ingest_runs_status ON ingest_runs(status, started_at);

CREATE TABLE provider_observations (
  id TEXT NOT NULL PRIMARY KEY,
  ingest_run_id TEXT NOT NULL REFERENCES ingest_runs(id) ON DELETE RESTRICT,
  provider_title_id TEXT REFERENCES provider_titles(id) ON DELETE RESTRICT,
  provider_episode_id TEXT REFERENCES provider_episodes(id) ON DELETE RESTRICT,
  is_favorite INTEGER CHECK (is_favorite IS NULL OR is_favorite IN (0, 1)),
  is_watchlisted INTEGER CHECK (is_watchlisted IS NULL OR is_watchlisted IN (0, 1)),
  position_seconds INTEGER CHECK (position_seconds IS NULL OR position_seconds >= 0),
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  progress_ratio REAL CHECK (progress_ratio IS NULL OR (progress_ratio >= 0 AND progress_ratio <= 1)),
  is_completed INTEGER CHECK (is_completed IS NULL OR is_completed IN (0, 1)),
  last_watched_at TEXT,
  observed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  provider_metadata_json TEXT CHECK (provider_metadata_json IS NULL OR json_valid(provider_metadata_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  CHECK (provider_title_id IS NOT NULL OR provider_episode_id IS NOT NULL),
  CHECK (position_seconds IS NULL OR duration_seconds IS NULL OR position_seconds <= duration_seconds)
);
CREATE INDEX idx_provider_observations_title_observed
  ON provider_observations(provider_title_id, observed_at);
CREATE INDEX idx_provider_observations_episode_observed
  ON provider_observations(provider_episode_id, observed_at);
CREATE INDEX idx_provider_observations_ingest_run ON provider_observations(ingest_run_id);

CREATE TABLE viewing_cycles (
  id TEXT NOT NULL PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE RESTRICT,
  season_id TEXT,
  edition_id TEXT,
  cycle_no INTEGER NOT NULL DEFAULT 1 CHECK (cycle_no > 0),
  status TEXT NOT NULL DEFAULT 'want'
    CHECK (status IN ('want', 'watching', 'completed', 'paused', 'dropped')),
  current_episode_no INTEGER CHECK (current_episode_no IS NULL OR current_episode_no >= 0),
  started_on TEXT CHECK (started_on IS NULL OR started_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  completed_on TEXT CHECK (completed_on IS NULL OR completed_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  rating REAL CHECK (rating IS NULL OR (rating >= 0 AND rating <= 10)),
  notes TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (started_on IS NULL OR completed_on IS NULL OR started_on <= completed_on),
  CHECK (status <> 'completed' OR completed_on IS NOT NULL),
  UNIQUE (id, work_id),
  FOREIGN KEY (season_id, work_id) REFERENCES seasons(id, work_id) ON DELETE RESTRICT,
  FOREIGN KEY (edition_id, work_id) REFERENCES editions(id, work_id) ON DELETE RESTRICT,
  FOREIGN KEY (edition_id, season_id) REFERENCES editions(id, season_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_viewing_cycles_scope_cycle
  ON viewing_cycles(work_id, coalesce(season_id, ''), coalesce(edition_id, ''), cycle_no)
  WHERE archived_at IS NULL;
CREATE INDEX idx_viewing_cycles_status ON viewing_cycles(status) WHERE archived_at IS NULL;
CREATE INDEX idx_viewing_cycles_edition_id ON viewing_cycles(edition_id);

CREATE TABLE viewing_events (
  id TEXT NOT NULL PRIMARY KEY,
  viewing_cycle_id TEXT NOT NULL REFERENCES viewing_cycles(id) ON DELETE RESTRICT,
  episode_id TEXT REFERENCES episodes(id) ON DELETE RESTRICT,
  provider_episode_id TEXT REFERENCES provider_episodes(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('started', 'progress', 'completed', 'manual_completed', 'note')),
  position_seconds INTEGER CHECK (position_seconds IS NULL OR position_seconds >= 0),
  progress_ratio REAL CHECK (progress_ratio IS NULL OR (progress_ratio >= 0 AND progress_ratio <= 1)),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  source_provider_code TEXT REFERENCES providers(code) ON DELETE RESTRICT,
  dedupe_key TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system'))
);
CREATE UNIQUE INDEX uq_viewing_events_dedupe_key
  ON viewing_events(dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX idx_viewing_events_cycle_occurred ON viewing_events(viewing_cycle_id, occurred_at);
CREATE INDEX idx_viewing_events_episode_id ON viewing_events(episode_id);

CREATE TABLE final_assessments (
  id TEXT NOT NULL PRIMARY KEY,
  edition_id TEXT NOT NULL REFERENCES editions(id) ON DELETE RESTRICT,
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
  FOREIGN KEY (episode_id, edition_id) REFERENCES episodes(id, edition_id) ON DELETE RESTRICT
);
CREATE INDEX idx_final_assessments_edition_status ON final_assessments(edition_id, status);
CREATE INDEX idx_final_assessments_status_next_check
  ON final_assessments(status, next_check_at) WHERE archived_at IS NULL;
CREATE INDEX idx_final_assessments_provider_episode ON final_assessments(provider_episode_id);

CREATE TABLE match_candidates (
  id TEXT NOT NULL PRIMARY KEY,
  provider_title_id TEXT REFERENCES provider_titles(id) ON DELETE RESTRICT,
  provider_episode_id TEXT REFERENCES provider_episodes(id) ON DELETE RESTRICT,
  candidate_work_id TEXT REFERENCES works(id) ON DELETE RESTRICT,
  candidate_season_id TEXT,
  candidate_edition_id TEXT,
  candidate_episode_id TEXT REFERENCES episodes(id) ON DELETE RESTRICT,
  score REAL CHECK (score IS NULL OR (score >= 0 AND score <= 1)),
  evidence_json TEXT CHECK (evidence_json IS NULL OR json_valid(evidence_json)),
  status TEXT NOT NULL DEFAULT 'candidate'
    CHECK (status IN ('candidate', 'accepted', 'rejected', 'superseded')),
  decided_at TEXT,
  decided_by TEXT CHECK (decided_by IS NULL OR decided_by IN ('operator', 'ingest_client', 'import', 'system')),
  decision_note TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (provider_title_id IS NOT NULL OR provider_episode_id IS NOT NULL),
  CHECK (
    candidate_work_id IS NOT NULL OR candidate_season_id IS NOT NULL OR
    candidate_edition_id IS NOT NULL OR candidate_episode_id IS NOT NULL
  ),
  CHECK (candidate_season_id IS NULL OR candidate_work_id IS NOT NULL),
  CHECK (candidate_edition_id IS NULL OR candidate_work_id IS NOT NULL),
  CHECK (status = 'candidate' OR decided_at IS NOT NULL),
  FOREIGN KEY (candidate_season_id, candidate_work_id)
    REFERENCES seasons(id, work_id) ON DELETE RESTRICT,
  FOREIGN KEY (candidate_edition_id, candidate_work_id)
    REFERENCES editions(id, work_id) ON DELETE RESTRICT,
  FOREIGN KEY (candidate_edition_id, candidate_season_id)
    REFERENCES editions(id, season_id) ON DELETE RESTRICT
);
CREATE INDEX idx_match_candidates_provider_title ON match_candidates(provider_title_id, status);
CREATE INDEX idx_match_candidates_provider_episode ON match_candidates(provider_episode_id, status);
CREATE INDEX idx_match_candidates_status_score ON match_candidates(status, score);

CREATE TABLE source_records (
  id TEXT NOT NULL PRIMARY KEY,
  provider_code TEXT NOT NULL REFERENCES providers(code) ON DELETE RESTRICT,
  external_id TEXT NOT NULL CHECK (length(trim(external_id)) > 0),
  record_kind TEXT NOT NULL CHECK (record_kind IN ('title', 'episode', 'observation')),
  payload_hash TEXT NOT NULL CHECK (length(trim(payload_hash)) > 0),
  normalized_payload_json TEXT NOT NULL CHECK (json_valid(normalized_payload_json)),
  fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ingest_run_id TEXT NOT NULL REFERENCES ingest_runs(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  UNIQUE (provider_code, external_id, record_kind, payload_hash)
);
CREATE INDEX idx_source_records_ingest_run ON source_records(ingest_run_id);
CREATE INDEX idx_source_records_provider_external ON source_records(provider_code, external_id);

CREATE TABLE registrations (
  id TEXT NOT NULL PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE RESTRICT,
  season_id TEXT,
  edition_id TEXT,
  destination TEXT NOT NULL
    CHECK (destination IN ('viewer', 'drama_list', 'movie_list')),
  external_page_id TEXT,
  section TEXT CHECK (section IS NULL OR section IN ('want', 'watching', 'watched')),
  registered_on TEXT CHECK (registered_on IS NULL OR registered_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  sync_status TEXT NOT NULL DEFAULT 'missing'
    CHECK (sync_status IN ('registered', 'missing', 'stale', 'ambiguous')),
  last_checked_at TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (sync_status <> 'registered' OR external_page_id IS NOT NULL),
  FOREIGN KEY (season_id, work_id) REFERENCES seasons(id, work_id) ON DELETE RESTRICT,
  FOREIGN KEY (edition_id, work_id) REFERENCES editions(id, work_id) ON DELETE RESTRICT,
  FOREIGN KEY (edition_id, season_id) REFERENCES editions(id, season_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_registrations_destination_external_page
  ON registrations(destination, external_page_id)
  WHERE external_page_id IS NOT NULL AND archived_at IS NULL;
CREATE UNIQUE INDEX uq_registrations_destination_scope
  ON registrations(destination, work_id, coalesce(season_id, ''), coalesce(edition_id, ''))
  WHERE archived_at IS NULL;
CREATE INDEX idx_registrations_sync_status ON registrations(destination, sync_status);

CREATE TABLE projection_state (
  id TEXT NOT NULL PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('work', 'season', 'edition', 'viewing_cycle')),
  entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
  external_page_id TEXT,
  projected_hash TEXT,
  sync_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (sync_status IN ('pending', 'synced', 'error', 'deleted')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_synced_at TEXT,
  last_error TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (sync_status <> 'synced' OR (external_page_id IS NOT NULL AND last_synced_at IS NOT NULL))
);
CREATE UNIQUE INDEX uq_projection_state_entity
  ON projection_state(entity_type, entity_id) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX uq_projection_state_page
  ON projection_state(external_page_id)
  WHERE external_page_id IS NOT NULL AND archived_at IS NULL;
CREATE INDEX idx_projection_state_status ON projection_state(sync_status);

CREATE TABLE outbox_events (
  id TEXT NOT NULL PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (length(trim(event_type)) > 0),
  entity_type TEXT NOT NULL CHECK (length(trim(entity_type)) > 0),
  entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  dedupe_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'synced', 'error', 'dead')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  locked_at TEXT,
  processed_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by TEXT NOT NULL DEFAULT 'system'
    CHECK (created_by IN ('operator', 'ingest_client', 'import', 'system')),
  updated_by TEXT NOT NULL DEFAULT 'system'
    CHECK (updated_by IN ('operator', 'ingest_client', 'import', 'system')),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  CHECK (status <> 'synced' OR processed_at IS NOT NULL)
);
CREATE UNIQUE INDEX uq_outbox_events_dedupe_key
  ON outbox_events(dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX idx_outbox_events_status_available ON outbox_events(status, available_at);
CREATE INDEX idx_outbox_events_entity ON outbox_events(entity_type, entity_id);

CREATE TABLE audit_log (
  id TEXT NOT NULL PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (length(trim(entity_type)) > 0),
  entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
  action TEXT NOT NULL CHECK (length(trim(action)) > 0),
  actor TEXT NOT NULL CHECK (actor IN ('operator', 'ingest_client', 'import', 'system')),
  reason TEXT,
  before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
  after_json TEXT CHECK (after_json IS NULL OR json_valid(after_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_audit_log_entity_created ON audit_log(entity_type, entity_id, created_at);
CREATE INDEX idx_audit_log_action_created ON audit_log(action, created_at);

INSERT INTO db_meta (key, value, created_by, updated_by) VALUES
  ('schema_name', 'watchlog-db', 'system', 'system'),
  ('db_schema_version', '1', 'system', 'system'),
  ('api_version', 'v1', 'system', 'system'),
  ('payload_version', '1', 'system', 'system'),
  ('environment', 'unconfigured', 'system', 'system');

INSERT INTO providers (code, name, provider_kind, is_active, created_by, updated_by) VALUES
  ('streaming', 'Streaming', 'streaming', 1, 'system', 'system'),
  ('recorder', 'Recorder', 'recorder', 1, 'system', 'system'),
  ('import', 'Import', 'import', 1, 'system', 'system'),
  ('manual', 'Manual', 'manual', 1, 'system', 'system');

INSERT INTO clients (id, name, role, created_by, updated_by) VALUES
  ('client_operator', 'operator', 'operator', 'system', 'system'),
  ('client_ingest', 'ingest_client', 'ingest_only', 'system', 'system');
