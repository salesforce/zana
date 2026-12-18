import { randomBytes, randomUUID } from 'node:crypto';
import { collaborationTransaction, requireProjectAccess } from './organizations.mjs';
import { ConnectError, digest } from './registry.mjs';

const denied = () => new ConnectError('work_unavailable', 403);
const valid = (value, pattern) => typeof value === 'string' && pattern.test(value);
const hex = /^[a-f0-9]{64}$/;

export function workAccess({ db, now }, action, account, input) {
  const { projectId, audience, revision, scope, userId, grantId } = input;
  if (!valid(audience, /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/) || !valid(revision, hex)) throw denied();
  return collaborationTransaction(db, async query => {
    const binding = [projectId, audience, revision];
    if (action === 'work-check') {
      if (!valid(input.hash, hex) || typeof projectId !== 'string') throw denied();
      const [row] = await query(`SELECT g.*,w.expires_at,w.client_project FROM connect_work_sessions w
        JOIN connect_work_grants g ON g.id=w.grant_id JOIN sessions s ON s.id=w.session_id AND s.user_id=g.user_id
        WHERE g.project_id=$1 AND g.audience=$2 AND g.revision=$3 AND w.hash=$4 AND w.expires_at>$5 AND s.expires_at>$5`,
      [...binding, input.hash, now()]);
      if (!row) throw denied();
      await requireProjectAccess(query, row.issuer_id, projectId, 'manage');
      await requireProjectAccess(query, row.user_id, projectId, row.scope === 'run' ? 'write' : 'read');
      const people = await query(`SELECT g.user_id AS "userId",g.id AS "grantId",g.scope,COALESCE(u.github_login,g.user_id) AS name
        FROM connect_work_grants g JOIN users u ON u.id=g.user_id WHERE g.project_id=$1 AND g.audience=$2 AND g.revision=$3 ORDER BY g.user_id LIMIT 100`, binding);
      return { projectId, audience, revision, clientProject: row.client_project, grantId: row.id, userId: row.user_id, scope: row.scope, expires: Number(row.expires_at), people };
    }
    const project = await requireProjectAccess(query, account.id, projectId, action === 'work-login' ? 'read' : 'manage');
    if (project.assetTeam) throw denied();
    if (action === 'work-login') {
      if (!valid(input.clientProject, /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/)) throw denied();
      if (input.linkId !== undefined) {
        if (!valid(input.linkId, /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)) throw denied();
        const [link] = await query(`SELECT id FROM connect_participant_links
          WHERE id=$1 AND project_id=$2 AND user_id=$3 AND local_id=$4`, [input.linkId, projectId, account.id, input.clientProject]);
        if (!link) throw denied();
      }
      const [grant] = await query('SELECT * FROM connect_work_grants WHERE project_id=$1 AND audience=$2 AND revision=$3 AND user_id=$4', [...binding, account.id]);
      if (!grant || (grant.scope === 'run' && !project.canWrite)) throw denied();
      await requireProjectAccess(query, grant.issuer_id, projectId, 'manage');
      const [session] = await query('SELECT expires_at FROM sessions WHERE id=$1 AND user_id=$2 AND expires_at>$3', [account.session_id, account.id, now()]);
      if (!session) throw denied();
      const expires = Math.min(Number(session.expires_at), now() + 8 * 3600000);
      const token = 'zrw_' + randomBytes(32).toString('hex');
      // Refresh one linked checkout without revoking other checkouts on the same account session.
      if (input.linkId) {
        await query(`DELETE FROM connect_work_sessions WHERE grant_id=$1 AND
          (expires_at<=$2 OR hash IN (SELECT hash FROM connect_linked_work_sessions WHERE link_id=$3))`,
        [grant.id, now(), input.linkId]);
      } else {
        await query(`DELETE FROM connect_work_sessions WHERE grant_id=$1 AND (expires_at<=$2 OR
          (session_id=$3 AND NOT EXISTS (SELECT 1 FROM connect_linked_work_sessions w WHERE w.hash=connect_work_sessions.hash)))`,
        [grant.id, now(), account.session_id]);
      }
      const [count] = await query('SELECT COUNT(*) AS n FROM connect_work_sessions WHERE grant_id=$1', [grant.id]);
      if (Number(count.n) >= 16) throw new ConnectError('work_session_limit', 409);
      await query('INSERT INTO connect_work_sessions(hash,grant_id,session_id,client_project,expires_at) VALUES($1,$2,$3,$4,$5)', [digest(token), grant.id, account.session_id, input.clientProject, expires]);
      if (input.linkId) await query('INSERT INTO connect_linked_work_sessions(hash,link_id) VALUES($1,$2)', [digest(token), input.linkId]);
      return { token, expires, scope: grant.scope, userId: account.id, ...(input.linkId ? { linkId: input.linkId } : {}) };
    }
    if (action === 'work-grants') return { grants: await query(`SELECT id,user_id AS "userId",scope,issuer_id AS "issuerId" FROM connect_work_grants
      WHERE project_id=$1 AND audience=$2 AND revision=$3 ORDER BY user_id LIMIT 100`, binding) };
    if (action === 'work-revoke') {
      if (typeof grantId !== 'string') throw denied();
      await query('DELETE FROM connect_work_grants WHERE project_id=$1 AND audience=$2 AND revision=$3 AND id=$4', [...binding, grantId]);
      return { revoked: true };
    }
    if (action !== 'work-grant' || !['review', 'run'].includes(scope) || typeof userId !== 'string') throw denied();
    await requireProjectAccess(query, userId, projectId, scope === 'run' ? 'write' : 'read');
    const [existing] = await query('SELECT id,scope FROM connect_work_grants WHERE project_id=$1 AND audience=$2 AND revision=$3 AND user_id=$4', [...binding, userId]);
    if (existing && existing.scope !== scope) throw new ConnectError('revoke_before_changing_scope', 409);
    if (existing) return existing;
    const [count] = await query('SELECT COUNT(*) AS n FROM connect_work_grants WHERE project_id=$1', [projectId]);
    if (Number(count.n) >= 500) throw new ConnectError('work_grant_limit', 409);
    const id = randomUUID();
    await query(`INSERT INTO connect_work_grants(id,organization_id,project_id,issuer_id,user_id,audience,revision,scope)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id, project.organizationId, projectId, account.id, userId, audience, revision, scope]);
    return { id, scope };
  });
}
