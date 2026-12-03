CREATE TABLE IF NOT EXISTS connect_workspace_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES connect_shared_projects(id) ON DELETE CASCADE,
  publisher_id TEXT NOT NULL,
  server_id TEXT NOT NULL REFERENCES connect_servers(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  folder TEXT NOT NULL,
  UNIQUE (project_id,server_id,source_id,folder)
);
CREATE INDEX IF NOT EXISTS connect_workspace_links_project ON connect_workspace_links(project_id);
CREATE INDEX IF NOT EXISTS connect_workspace_links_publisher ON connect_workspace_links(publisher_id);

-- A link stays invisible while its creator confirms the directory on the host.
-- Removing the link also invalidates its probe across all Connect processes.
CREATE TABLE IF NOT EXISTS connect_workspace_link_probes (
  link_id TEXT PRIMARY KEY REFERENCES connect_workspace_links(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS connect_workspace_link_probes_expiry ON connect_workspace_link_probes(expires_at);
