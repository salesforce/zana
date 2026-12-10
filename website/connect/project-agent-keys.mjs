import { randomBytes, randomUUID } from 'node:crypto';
import { collaborationTransaction, requireProjectAccess } from './organizations.mjs';
import { ConnectError, digest } from './registry.mjs';

const lifetime = 30 * 86400_000;
const unavailable = () => new ConnectError('invalid_asset_key', 401);
const summary = row => ({
  id: row.id, name: row.name, scope: row.scope, expiresAt: Number(row.expires_at), issuerId: row.issuer_id
});

export function assetKeyHash(authorization) {
  if (!/^Bearer zpa_[A-Za-z0-9_-]{43}$/.test(authorization)) throw unavailable();
  return digest(authorization.slice(7));
}

async function lookup(query, hash, now) {
  const [key] = await query('SELECT * FROM connect_project_agent_keys WHERE key_hash=$1 AND expires_at>$2', [hash, now]);
  if (!key) throw unavailable();
  return key;
}

// Check the key under the same lock as the operation, including after object-storage I/O.
export async function authorizeAssetKey(query, hash, projectId, permission, now) {
  const key = await lookup(query, hash, now);
  if (projectId !== undefined && projectId !== key.project_id) throw new ConnectError('project_unavailable', 404);
  if (permission !== 'read' && !(permission === 'write' && key.scope === 'write')) {
    throw new ConnectError('asset_key_permission_required', 403);
  }
  const project = await requireProjectAccess(query, key.issuer_id, key.project_id, 'manage');
  return { key, project, authorId: 'agent:' + key.id };
}

export function createAssetKeys({ db, now = Date.now }) {
  const transaction = work => collaborationTransaction(db, work);
  return {
    async route(hash) {
      const key = await lookup(db.query, hash, now());
      return { id: key.project_id, scope: key.scope, agentId: 'agent:' + key.id };
    },
    identify(hash) {
      return transaction(async query => {
        const { key, project, authorId } = await authorizeAssetKey(query, hash, undefined, 'read', now());
        const [org] = await query('SELECT name FROM connect_organizations WHERE id=$1', [project.organizationId]);
        return { id: project.id, name: project.name, organizationId: project.organizationId, organizationName: org.name,
          scope: key.scope, agentId: authorId, agentName: key.name, expiresAt: Number(key.expires_at) };
      });
    },
    list(user, projectId) {
      return transaction(async query => {
        await requireProjectAccess(query, user, projectId, 'manage');
        const rows = await query('SELECT id,name,scope,issuer_id,expires_at FROM connect_project_agent_keys WHERE project_id=$1 AND expires_at>$2 ORDER BY name,id', [projectId, now()]);
        return rows.map(summary);
      });
    },
    issue(user, projectId, { name, scope }) {
      return transaction(async query => {
        const project = await requireProjectAccess(query, user, projectId, 'manage');
        if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[\x00-\x1f\x7f]/u.test(name) || !['read', 'write'].includes(scope)) {
          throw new ConnectError('invalid_asset_key_settings');
        }
        const time = now();
        await query('DELETE FROM connect_project_agent_keys WHERE project_id=$1 AND expires_at<=$2', [projectId, time]);
        const [count] = await query('SELECT COUNT(*) AS n FROM connect_project_agent_keys WHERE project_id=$1', [projectId]);
        if (Number(count.n) >= 32) throw new ConnectError('asset_key_limit', 409);
        const token = 'zpa_' + randomBytes(32).toString('base64url');
        const [key] = await query(`INSERT INTO connect_project_agent_keys(id,key_hash,organization_id,project_id,issuer_id,name,scope,expires_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,name,scope,issuer_id,expires_at`,
          [randomUUID(), digest(token), project.organizationId, projectId, user, name.trim(), scope, time + lifetime]);
        return { ...summary(key), token };
      });
    },
    revoke(user, projectId, keyId) {
      return transaction(async query => {
        await requireProjectAccess(query, user, projectId, 'manage');
        const removed = await query('DELETE FROM connect_project_agent_keys WHERE project_id=$1 AND id=$2 RETURNING id', [projectId, keyId]);
        if (!removed.length) throw new ConnectError('asset_key_unavailable', 404);
        return { revoked: true };
      });
    }
  };
}
