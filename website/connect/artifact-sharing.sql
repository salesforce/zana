CREATE TABLE IF NOT EXISTS artifact_organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS artifact_organizations_creator ON artifact_organizations(created_by);
CREATE TABLE IF NOT EXISTS artifact_members (
  organization_id TEXT NOT NULL REFERENCES artifact_organizations(id),
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','member')),
  mailbox TEXT,
  revoked_at BIGINT,
  PRIMARY KEY (organization_id,user_id),
  UNIQUE (organization_id,mailbox)
);
CREATE INDEX IF NOT EXISTS artifact_members_user ON artifact_members(user_id,organization_id);
CREATE TABLE IF NOT EXISTS artifact_publications (
  id TEXT PRIMARY KEY,
  publisher_id TEXT NOT NULL,
  organization_id TEXT REFERENCES artifact_organizations(id),
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  digest TEXT NOT NULL,
  title TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('html','md')),
  byte_count INTEGER NOT NULL,
  created_at BIGINT NOT NULL,
  activated_at BIGINT,
  revoked_at BIGINT,
  UNIQUE (publisher_id,request_id)
);
CREATE INDEX IF NOT EXISTS artifact_publications_org ON artifact_publications(organization_id,created_at);
CREATE INDEX IF NOT EXISTS artifact_publications_pending ON artifact_publications(activated_at,created_at);
CREATE TABLE IF NOT EXISTS artifact_grants (
  id TEXT PRIMARY KEY,
  publication_id TEXT NOT NULL REFERENCES artifact_publications(id) ON DELETE CASCADE,
  member_id TEXT,
  mailbox TEXT,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS artifact_grants_publication ON artifact_grants(publication_id);
CREATE TABLE IF NOT EXISTS artifact_guest_challenges (
  id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL UNIQUE REFERENCES artifact_grants(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  expires_at BIGINT NOT NULL,
  sent_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS artifact_guest_sessions (
  hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES artifact_grants(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS artifact_guest_sessions_expiry ON artifact_guest_sessions(expires_at);
CREATE INDEX IF NOT EXISTS artifact_guest_sessions_grant ON artifact_guest_sessions(grant_id);
