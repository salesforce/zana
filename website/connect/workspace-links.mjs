import { randomUUID } from 'node:crypto';
import { ConnectError } from './registry.mjs';
import { collaborationTransaction, requireProjectAccess } from './organizations.mjs';

const unavailable = () => new ConnectError('workspace_unavailable', 404);
const id = value => typeof value === 'string' && /^[a-f\d-]{36}$/u.test(value);
const sourceKey = value => typeof value === 'string' && /^[a-f\d]{64}$/u.test(value);
const name = value => typeof value === 'string' && value.length > 0 && value.length <= 255 &&
  !value.startsWith('.') && !/[\\/:\x00-\x1f\x7f]/u.test(value) && !/[ .]$/u.test(value) &&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(value);
const relPath = value => typeof value === 'string' && value.length <= 1024 && (!value || value.split('/').every(name));
const summaries = entries => {
  if (!Array.isArray(entries) || entries.length > 2000) throw new ConnectError('invalid_workspace_response', 502);
  return entries.filter(row => name(row?.name) && ['dir', 'file'].includes(row.kind)).map(({ name, kind }) => ({ name, kind }));
};

const confirmedLinks = `FROM connect_workspace_links l LEFT JOIN connect_workspace_link_probes pending ON pending.link_id=l.id
  WHERE pending.link_id IS NULL`;
const PROBE_TTL_MS = 30_000;

export function createWorkspaceLinks({ db, workspaceRequest, registry, now = Date.now }) {
  const transaction = fn => collaborationTransaction(db, fn);
  const access = (user, projectId, action) => transaction(query => requireProjectAccess(query, user, projectId, action));
  // Keep capacity for the owner's interactive traffic on the same 64-stream tunnel.
  const active = new Set();
  const localProbes = new Map();

  async function requireServer(query, account, serverId) {
    if (!id(serverId)) throw unavailable();
    const [server] = await query('SELECT id FROM connect_servers WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND credential_hash IS NOT NULL', [serverId, account]);
    if (!server) throw unavailable();
  }
  async function host(caller, publisher, serverId, args) {
    if (!workspaceRequest) throw new ConnectError('workspace_tunnel_unavailable', 503);
    let onServer = 0, forCaller = 0;
    for (const request of active) {
      if (request.serverId === serverId) onServer++;
      if (request.caller === caller) forCaller++;
    }
    if (active.size >= 24 || onServer >= 6 || forCaller >= 2) throw new ConnectError('workspace_busy', 429);
    const slot = { caller, serverId };
    active.add(slot);
    try {
      const response = await workspaceRequest(publisher, serverId, args);
      if (response.status === 200) return response.body;
      if (response.status === 400) throw new ConnectError('invalid_workspace_path', 400);
      if (response.status === 413) throw new ConnectError('workspace_file_too_large', 413);
      if (response.status === 404) throw unavailable();
      throw new ConnectError('workspace_host_unavailable', 503);
    } finally {
      active.delete(slot);
    }
  }
  async function sourceRequest(user, projectId, serverId, args) {
    const authorize = () => transaction(async query => {
      await requireProjectAccess(query, user, projectId, 'manage');
      await requireServer(query, user, serverId);
    });
    await authorize();
    const result = await host(user, user, serverId, args);
    await authorize();
    return result;
  }
  async function binding(user, projectId, linkId) {
    return transaction(async query => {
      await requireProjectAccess(query, user, projectId, 'read');
      if (!id(linkId)) throw unavailable();
      const [row] = await query(`SELECT l.* ${confirmedLinks} AND l.project_id=$1 AND l.id=$2`, [projectId, linkId]);
      if (!row) throw unavailable();
      await requireServer(query, row.publisher_id, row.server_id);
      await requireProjectAccess(query, row.publisher_id, projectId, 'manage');
      return row;
    });
  }

  async function confirmFolder(linkId, user, projectId, serverId, sourceId, folder) {
    try {
      const result = await host(user, user, serverId, { sourceId, folder, path: '', action: 'list' });
      summaries(result?.entries);
      return await transaction(async query => {
        await requireProjectAccess(query, user, projectId, 'manage');
        await requireServer(query, user, serverId);
        // A newer request gets its own ID. A previous read can only activate
        // its exact surviving reservation, even after revocation and re-grant.
        const confirmed = await query('DELETE FROM connect_workspace_link_probes WHERE link_id=$1 AND expires_at>$2 RETURNING link_id', [linkId, now()]);
        if (!confirmed.length) throw unavailable();
        return { id: linkId };
      });
    } catch (error) {
      await transaction(query => query(`DELETE FROM connect_workspace_links WHERE id=$1
        AND EXISTS (SELECT 1 FROM connect_workspace_link_probes WHERE link_id=$1)`, [linkId]));
      throw error;
    }
  }
  return {
    async servers(user, projectId) {
      await access(user, projectId, 'manage');
      return (await registry.listServers(user)).filter(s => s.paired && !s.revoked).map(({ id, name, live }) => ({ id, name, live }));
    },
    async sources(user, projectId, serverId) {
      const projects = (await sourceRequest(user, projectId, serverId, { action: 'projects' }))?.projects;
      if (!Array.isArray(projects) || projects.length > 500) throw new ConnectError('invalid_workspace_response', 502);
      return projects.filter(row => sourceKey(row?.id) && typeof row.name === 'string').map(({ id, name }) => ({ id, name: name.slice(0, 256) }));
    },
    async folders(user, projectId, serverId, sourceId) {
      if (!sourceKey(sourceId)) throw unavailable();
      const result = await sourceRequest(user, projectId, serverId, { sourceId, action: 'folders' });
      return summaries(result?.entries).filter(entry => entry.kind === 'dir');
    },
    async list(user, projectId) {
      return transaction(async query => {
        const project = await requireProjectAccess(query, user, projectId, 'read');
        const rows = await query(`SELECT l.id,l.folder ${confirmedLinks} AND l.project_id=$1 ORDER BY l.folder,l.id LIMIT 32`, [projectId]);
        return rows.map(row => ({ ...row, canRemove: project.canManage }));
      });
    },
    async link(user, { projectId, serverId, sourceId, folder }) {
      if (!sourceKey(sourceId) || !name(folder)) throw new ConnectError('invalid_folder');
      const staged = await transaction(async query => {
        await requireProjectAccess(query, user, projectId, 'manage');
        await requireServer(query, user, serverId);
        // Reap abandoned probes after a process restart. The per-Project
        // cleanup also makes that Project's 32 slots available immediately.
        const time = now();
        await query(`DELETE FROM connect_workspace_links WHERE id IN (
          SELECT link_id FROM (SELECT link_id FROM connect_workspace_link_probes WHERE expires_at<=$1 ORDER BY expires_at LIMIT 32) expired
          UNION ALL SELECT p.link_id FROM connect_workspace_links l JOIN connect_workspace_link_probes p ON p.link_id=l.id
            WHERE l.project_id=$2 AND p.expires_at<=$1
        )`, [time, projectId]);
        const [existing] = await query(`SELECT l.id,p.link_id FROM connect_workspace_links l
          LEFT JOIN connect_workspace_link_probes p ON p.link_id=l.id
          WHERE l.project_id=$1 AND l.server_id=$2 AND l.source_id=$3 AND l.folder=$4`, [projectId, serverId, sourceId, folder]);
        if (existing) return { id: existing.id, state: existing.link_id ? 'pending' : 'confirmed' };
        const [count] = await query('SELECT count(*) AS n FROM connect_workspace_links WHERE project_id=$1', [projectId]);
        if (Number(count.n) >= 32) throw new ConnectError('workspace_limit', 409);
        const id = randomUUID();
        await query('INSERT INTO connect_workspace_links(id,project_id,publisher_id,server_id,source_id,folder) VALUES($1,$2,$3,$4,$5,$6)', [id, projectId, user, serverId, sourceId, folder]);
        await query('INSERT INTO connect_workspace_link_probes(link_id,expires_at) VALUES($1,$2)', [id, time + PROBE_TTL_MS]);
        return { id, state: 'new' };
      });
      if (staged.state === 'confirmed') return { id: staged.id };
      if (staged.state === 'pending') {
        const running = localProbes.get(staged.id);
        if (running) return running;
        throw new ConnectError('workspace_check_pending', 409);
      }
      const checking = confirmFolder(staged.id, user, projectId, serverId, sourceId, folder);
      localProbes.set(staged.id, checking);
      try { return await checking; }
      finally { localProbes.delete(staged.id); }
    },
    async unlink(user, projectId, linkId) {
      return transaction(async query => {
        await requireProjectAccess(query, user, projectId, 'manage');
        if (!id(linkId)) throw unavailable();
        const rows = await query('DELETE FROM connect_workspace_links WHERE id=$1 AND project_id=$2 RETURNING id', [linkId, projectId]);
        if (!rows.length) throw unavailable();
        return { removed: true };
      });
    },
    async open(user, projectId, linkId, path, readFile) {
      if (!relPath(path) || (readFile && !path)) throw new ConnectError('invalid_workspace_path');
      const row = await binding(user, projectId, linkId);
      if (!readFile && row.folder.length + (path ? path.length + 1 : 0) > 1024) throw new ConnectError('invalid_workspace_path', 400);
      const result = await host(user, row.publisher_id, row.server_id, { action: readFile ? 'read' : 'list', sourceId: row.source_id, folder: row.folder, path });
      // A disconnect, role change or revocation while the host was reading wins.
      await binding(user, projectId, linkId);
      if (!readFile) return { entries: summaries(result?.entries) };
      if (typeof result?.contentBase64 !== 'string' || result.contentBase64.length > 4 * Math.ceil(4 * 1024 * 1024 / 3)) throw new ConnectError('invalid_workspace_response', 502);
      const bytes = Buffer.from(result.contentBase64, 'base64');
      if (bytes.length > 4 * 1024 * 1024 || bytes.toString('base64') !== result.contentBase64) throw new ConnectError('invalid_workspace_response', 502);
      return { fileName: path.split('/').at(-1), bytes };
    },
  };
}
