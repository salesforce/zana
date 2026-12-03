import { createHash, randomUUID } from 'node:crypto';
import type { PluginDatabase } from '@zana-ai/zcc-plugin-sdk';
import { MAX_ARTIFACT_BYTES, type ArtifactContent, type ArtifactFormat, type ArtifactSummary } from './contract.js';

const MAX_VERSIONS = 50;
const MAX_ARTIFACTS = 1000;
const MAX_LIBRARY_BYTES = 128 * MAX_ARTIFACT_BYTES;

export function createArtifactStore(db: PluginDatabase) {
  db.migrate([
    `CREATE TABLE artifacts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      format TEXT NOT NULL CHECK (format IN ('html', 'md')),
      latest_version INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX artifacts_project ON artifacts(project_id, updated_at DESC, id);
    CREATE TABLE artifact_versions (
      artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      content TEXT NOT NULL,
      digest TEXT NOT NULL,
      byte_count INTEGER NOT NULL,
      PRIMARY KEY (artifact_id, version)
    );`
  ]);

  const summary = 'id, title, format, latest_version AS latestVersion, updated_at AS updatedAt';
  const byId = db.prepare(`SELECT ${summary} FROM artifacts WHERE project_id = ? AND id = ?`);
  const versionById = db.prepare('SELECT version, content, digest FROM artifact_versions WHERE artifact_id = ? AND version = ?');
  const listByProject = db.prepare(`SELECT ${summary} FROM artifacts WHERE project_id = ? ORDER BY updated_at DESC, id`);
  const insertArtifact = db.prepare('INSERT INTO artifacts VALUES (?, ?, ?, ?, 1, ?)');
  const insertVersion = db.prepare('INSERT INTO artifact_versions VALUES (?, ?, ?, ?, ?)');
  const updateArtifact = db.prepare('UPDATE artifacts SET latest_version = ?, updated_at = ? WHERE id = ?');
  const total = db.prepare('SELECT COALESCE(SUM(byte_count), 0) AS bytes FROM artifact_versions');
  const count = db.prepare('SELECT COUNT(*) AS count FROM artifacts');

  function getSummary(projectId: string, id: string): ArtifactSummary {
    const value = byId.get(projectId, id) as ArtifactSummary | undefined;
    if (!value) throw new Error('Artifact not found in this project');
    return value;
  }

  function read(projectId: string, id: string, version?: number): ArtifactContent {
    const item = getSummary(projectId, id);
    const selected = versionById.get(id, version ?? item.latestVersion) as Pick<ArtifactContent, 'version' | 'content'> | undefined;
    if (!selected) throw new Error('Artifact version not found');
    return { ...item, version: selected.version, content: selected.content };
  }

  function save(projectId: string, title: string, format: ArtifactFormat, content: string, revision?: { id: string; expectedVersion: number }): ArtifactSummary {
    const size = Buffer.byteLength(content);
    if (!size || size > MAX_ARTIFACT_BYTES || content.includes('\0')) throw new Error('Artifact must be nonempty UTF-8 text up to 1 MiB');
    const digest = createHash('sha256').update(content).digest('hex');
    return db.transaction(() => {
      const current = revision ? getSummary(projectId, revision.id) : null;
      if (current && revision) {
        if (current.format !== format) throw new Error('A revision must use the original format');
        const latest = versionById.get(current.id, current.latestVersion) as { digest: string };
        if (latest.digest === digest) return current;
        if (current.latestVersion !== revision.expectedVersion) throw new Error('A newer revision exists. Reload before saving');
        if (current.latestVersion >= MAX_VERSIONS) throw new Error('This artifact has reached its 50-version limit');
      } else if ((count.get() as { count: number }).count >= MAX_ARTIFACTS) {
        throw new Error('The artifact library has reached its item limit');
      }
      if ((total.get() as { bytes: number }).bytes + size > MAX_LIBRARY_BYTES) throw new Error('The artifact library has reached its storage limit');

      const id = current?.id ?? randomUUID();
      const next = (current?.latestVersion ?? 0) + 1;
      const updatedAt = Date.now();
      if (current) updateArtifact.run(next, updatedAt, id);
      else insertArtifact.run(id, projectId, title, format, updatedAt);
      insertVersion.run(id, next, content, digest, size);
      return { id, title: current?.title ?? title, format, updatedAt, latestVersion: next };
    });
  }

  return { list: (projectId: string) => listByProject.all(projectId) as ArtifactSummary[], read, save };
}
