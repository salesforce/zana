CREATE TABLE IF NOT EXISTS connect_project_files (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES connect_shared_projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  latest_version INTEGER NOT NULL CHECK (latest_version > 0),
  UNIQUE (project_id, path)
);

CREATE TABLE IF NOT EXISTS connect_project_file_versions (
  file_id TEXT NOT NULL REFERENCES connect_project_files(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  author_id TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  byte_count INTEGER NOT NULL CHECK (byte_count >= 0),
  sha256 TEXT NOT NULL,
  preview_url TEXT,
  content BYTEA NOT NULL,
  PRIMARY KEY (file_id, version)
);

CREATE TABLE IF NOT EXISTS connect_project_file_comments (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  FOREIGN KEY (file_id, version) REFERENCES connect_project_file_versions(file_id, version) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS connect_project_file_comments_revision
  ON connect_project_file_comments(file_id, version, created_at, id);

-- A reservation becomes the object locator for its committed version. Keep
-- this row across file/Project deletion so deletion of the private object can
-- be retried after an outage or crash. Inline versions have no reservation.
CREATE TABLE IF NOT EXISTS connect_project_file_uploads (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  path TEXT NOT NULL,
  expected_file_id TEXT,
  expected_version INTEGER NOT NULL,
  byte_count BIGINT NOT NULL CHECK (byte_count >= 0),
  sha256 TEXT NOT NULL,
  preview_url TEXT,
  -- Finalization deadline and end of the quota reservation, shortened on cancel.
  expires_at BIGINT NOT NULL,
  cleanup_after BIGINT NOT NULL,
  cancelled INTEGER NOT NULL DEFAULT 0,
  committed_file_id TEXT REFERENCES connect_project_files(id) ON DELETE SET NULL,
  committed_version INTEGER,
  UNIQUE (project_id, author_id, request_id),
  UNIQUE (committed_file_id, committed_version)
);
CREATE INDEX IF NOT EXISTS connect_project_file_uploads_unresolved
  ON connect_project_file_uploads(project_id) WHERE committed_file_id IS NULL;
CREATE INDEX IF NOT EXISTS connect_project_file_uploads_cleanup
  ON connect_project_file_uploads(cleanup_after, id) WHERE committed_file_id IS NULL;
