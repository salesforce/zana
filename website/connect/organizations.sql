-- Organization membership grants access to shared Projects. Legacy artifact
-- publication groups and paired computers keep their own permission scopes.
CREATE TABLE IF NOT EXISTS connect_organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS connect_organizations_creator ON connect_organizations(created_by);

CREATE TABLE IF NOT EXISTS connect_organization_members (
  organization_id TEXT NOT NULL REFERENCES connect_organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','operator','viewer')),
  PRIMARY KEY (organization_id,user_id)
);
CREATE INDEX IF NOT EXISTS connect_organization_members_user ON connect_organization_members(user_id,organization_id);

CREATE TABLE IF NOT EXISTS connect_teams (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES connect_organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  UNIQUE (organization_id,id),
  UNIQUE (organization_id,name)
);

CREATE TABLE IF NOT EXISTS connect_team_members (
  organization_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('member','lead')),
  PRIMARY KEY (team_id,user_id),
  FOREIGN KEY (organization_id,team_id) REFERENCES connect_teams(organization_id,id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id,user_id) REFERENCES connect_organization_members(organization_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS connect_team_members_org_member ON connect_team_members(organization_id,user_id);

CREATE TABLE IF NOT EXISTS connect_organization_invitations (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES connect_organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','operator','viewer')),
  invited_by TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  UNIQUE (organization_id,user_id),
  FOREIGN KEY (organization_id,invited_by) REFERENCES connect_organization_members(organization_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS connect_organization_invitations_user ON connect_organization_invitations(user_id,expires_at);
CREATE INDEX IF NOT EXISTS connect_organization_invitations_expiry ON connect_organization_invitations(expires_at);

CREATE TABLE IF NOT EXISTS connect_shared_projects (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES connect_organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('private','organization')),
  UNIQUE (organization_id,id)
);

-- Team collections reuse Project file storage with a separate, roster-only ACL.
CREATE TABLE IF NOT EXISTS connect_team_asset_projects (
  organization_id TEXT NOT NULL,
  team_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE,
  FOREIGN KEY (organization_id,team_id) REFERENCES connect_teams(organization_id,id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id,project_id) REFERENCES connect_shared_projects(organization_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS connect_project_grants (
  organization_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  project_manager INTEGER NOT NULL DEFAULT 0 CHECK (project_manager IN (0,1)),
  PRIMARY KEY (project_id,user_id),
  FOREIGN KEY (organization_id,project_id) REFERENCES connect_shared_projects(organization_id,id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id,user_id) REFERENCES connect_organization_members(organization_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS connect_project_grants_member ON connect_project_grants(organization_id,user_id);

CREATE TABLE IF NOT EXISTS connect_project_team_grants (
  organization_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('access','manage_sharing')),
  PRIMARY KEY (project_id,team_id),
  FOREIGN KEY (organization_id,project_id) REFERENCES connect_shared_projects(organization_id,id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id,team_id) REFERENCES connect_teams(organization_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS connect_project_team_grants_team ON connect_project_team_grants(team_id);

CREATE TABLE IF NOT EXISTS connect_project_agent_keys (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  issuer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read','write')),
  expires_at BIGINT NOT NULL,
  FOREIGN KEY (organization_id,project_id) REFERENCES connect_shared_projects(organization_id,id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id,issuer_id) REFERENCES connect_organization_members(organization_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS connect_project_agent_keys_project ON connect_project_agent_keys(project_id);

CREATE TABLE IF NOT EXISTS connect_work_grants (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  issuer_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  audience TEXT NOT NULL,
  revision TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('review','run')),
  UNIQUE(project_id,audience,revision,user_id),
  FOREIGN KEY (organization_id,project_id) REFERENCES connect_shared_projects(organization_id,id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id,user_id) REFERENCES connect_organization_members(organization_id,user_id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id,issuer_id) REFERENCES connect_organization_members(organization_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS connect_work_grants_org ON connect_work_grants(organization_id);
CREATE TABLE IF NOT EXISTS connect_work_sessions (
  hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES connect_work_grants(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  client_project TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS connect_work_sessions_grant ON connect_work_sessions(grant_id);

-- The publishing account alone can correlate a registered checkout with its shared assets.
CREATE TABLE IF NOT EXISTS connect_project_bindings (
  user_id TEXT NOT NULL,
  local_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES connect_shared_projects(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id,local_id),
  UNIQUE (project_id)
);

-- Private checkout references, separate from publisher creation receipts.
CREATE TABLE IF NOT EXISTS connect_participant_links (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  local_id TEXT NOT NULL,
  UNIQUE (user_id,installation_id,local_id),
  FOREIGN KEY (organization_id,project_id) REFERENCES connect_shared_projects(organization_id,id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id,user_id) REFERENCES connect_organization_members(organization_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS connect_participant_links_project ON connect_participant_links(project_id,user_id);
CREATE TABLE IF NOT EXISTS connect_linked_work_sessions (
  hash TEXT PRIMARY KEY REFERENCES connect_work_sessions(hash) ON DELETE CASCADE,
  link_id TEXT NOT NULL REFERENCES connect_participant_links(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS connect_linked_work_sessions_link ON connect_linked_work_sessions(link_id);
