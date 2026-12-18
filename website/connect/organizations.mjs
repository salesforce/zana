import { randomUUID } from 'node:crypto';
import { ConnectError } from './registry.mjs';

const ROLES = new Set(['owner', 'admin', 'operator', 'viewer']);
const INVITATION_TTL = 7 * 24 * 60 * 60_000;
const MAX_CREATED_ORGANIZATIONS = 10;
const MAX_MEMBERSHIPS = 100;
const MAX_MEMBERS = 100;
const MAX_PROJECTS = 100;
const MAX_TEAMS = 100;

const uuid = value => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const isManager = role => role === 'owner' || role === 'admin';
const canAssign = (actorRole, targetRole) => isManager(actorRole) && (targetRole !== 'owner' || actorRole === 'owner');
const missingProject = () => new ConnectError('project_unavailable', 404);
const missingInvitation = () => new ConnectError('invitation_unavailable', 404);

function boundedText(value, max, error) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ConnectError(error);
  }
  return value.trim();
}

function validRole(role) {
  if (!ROLES.has(role)) throw new ConnectError('invalid_role');
  return role;
}

function validVisibility(visibility) {
  if (visibility !== 'private' && visibility !== 'organization') throw new ConnectError('invalid_visibility');
  return visibility;
}

// Hold the same transaction lock while changing authority or consuming it. In
// particular, a remove-and-reinvite must never leave an earlier Project grant.
export const collaborationTransaction = (db, work) => db.transaction('connect-collaboration', work);

async function requireMembership(query, organizationId, user, manage = false) {
  const [member] = uuid(organizationId) ? await query(
    'SELECT role FROM connect_organization_members WHERE organization_id=$1 AND user_id=$2',
    [organizationId, user]
  ) : [];
  if (!member) throw new ConnectError('organization_unavailable', 404);
  if (manage && !isManager(member.role)) throw new ConnectError('organization_management_required', 403);
  return member.role;
}

const hasTeamGrant = (leadsOnly = false) => `EXISTS (
    SELECT 1 FROM connect_project_team_grants tg JOIN connect_team_members tm
      ON tm.organization_id=tg.organization_id AND tm.team_id=tg.team_id
    WHERE tg.project_id=p.id AND tm.user_id=m.user_id
      ${leadsOnly ? "AND tg.permission='manage_sharing' AND tm.role='lead'" : ''}
  )`;

const accessibleProjects = `SELECT p.id,p.organization_id,p.name,p.visibility,m.role,g.project_manager,
    g.user_id AS direct_grantee,${hasTeamGrant(true)} AS team_sharing,
    a.team_id AS asset_team_id,t.name AS asset_team_name
  FROM connect_shared_projects p
  JOIN connect_organization_members m ON m.organization_id=p.organization_id AND m.user_id=$1
  LEFT JOIN connect_project_grants g ON g.project_id=p.id AND g.user_id=m.user_id
  LEFT JOIN connect_team_asset_projects a ON a.project_id=p.id
  LEFT JOIN connect_teams t ON t.id=a.team_id
  WHERE (
    (a.team_id IS NULL AND (p.visibility='organization' OR g.user_id IS NOT NULL OR ${hasTeamGrant()}))
    OR (a.team_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM connect_team_members tm WHERE tm.team_id=a.team_id AND tm.user_id=m.user_id
    ))
  )`;

function projectSummary(row) {
  const canWrite = row.role !== 'viewer';
  if (row.asset_team_id) {
    return {
      id: row.id, organizationId: row.organization_id, name: row.asset_team_name + ' assets', visibility: 'private',
      canWrite, canManage: false, assetTeam: { id: row.asset_team_id, name: row.asset_team_name }
    };
  }
  // A group grant opens the content. Private Project administration still
  // requires a direct grant, even for an organization administrator.
  const canManage = canWrite && (row.project_manager === 1 ||
    (isManager(row.role) && (row.visibility === 'organization' || row.direct_grantee !== null)));
  return {
    id: row.id, organizationId: row.organization_id, name: row.name, visibility: row.visibility,
    canWrite, canManage,
    ...(!canManage && canWrite && row.team_sharing ? { canManageSharing: true } : {})
  };
}

/** Authorize inside the same transaction as the file or grant operation. */
export async function requireProjectAccess(query, user, projectId, action = 'read') {
  const [row] = uuid(projectId) ? await query(`${accessibleProjects} AND p.id=$2`, [user, projectId]) : [];
  if (!row) throw missingProject();
  const project = projectSummary(row);
  if (action === 'read' || (action === 'write' && project.canWrite) || (action === 'manage' && project.canManage) ||
    (action === 'share' && (project.canManage || project.canManageSharing))) return project;
  throw new ConnectError('project_permission_required', 403);
}

const memberAccount = user => boundedText(user, 128, 'invalid_account');

async function requireTeam(query, orgId, teamId) {
  const [team] = uuid(teamId)
    ? await query('SELECT id,name FROM connect_teams WHERE organization_id=$1 AND id=$2', [orgId, teamId])
    : [];
  if (!team) throw new ConnectError('team_unavailable', 404);
  return team;
}

async function checkTeamName(query, orgId, name, exceptId = '') {
  const [existing] = await query('SELECT id FROM connect_teams WHERE organization_id=$1 AND LOWER(name)=LOWER($2) AND id<>$3', [orgId, name, exceptId]);
  if (existing) throw new ConnectError('team_name_conflict', 409);
}

async function requireTeamSharingChange(query, user, projectId, teamId, permission) {
  const project = await requireProjectAccess(query, user, projectId, 'share');
  await requireTeam(query, project.organizationId, teamId);
  if (!project.canManage) {
    const [grant] = await query('SELECT permission FROM connect_project_team_grants WHERE project_id=$1 AND team_id=$2', [projectId, teamId]);
    if (permission === 'manage_sharing' || grant?.permission === 'manage_sharing') {
      throw new ConnectError('project_permission_required', 403);
    }
  }
  return project;
}

async function ensureEnrollmentCapacity(query, user) {
  const [count] = await query('SELECT COUNT(*) AS n FROM connect_organization_members WHERE user_id=$1', [user]);
  if (Number(count.n) >= MAX_MEMBERSHIPS) throw new ConnectError('membership_limit', 409);
}

async function ensureMemberMayChange(query, orgId, actorRole, target, nextRole) {
  const [member] = await query('SELECT role FROM connect_organization_members WHERE organization_id=$1 AND user_id=$2', [orgId, target]);
  if (!member) throw new ConnectError('member_unavailable', 404);
  if (!canAssign(actorRole, member.role) || (nextRole && !canAssign(actorRole, nextRole))) {
    throw new ConnectError('owner_required', 403);
  }
  if (member.role === 'owner' && nextRole !== 'owner') {
    const others = await query("SELECT user_id FROM connect_organization_members WHERE organization_id=$1 AND role='owner' AND user_id<>$2 LIMIT 1", [orgId, target]);
    if (!others.length) throw new ConnectError('last_owner', 409);
  }
}

function incomingInvitation(row) {
  return { id: row.id, organizationId: row.organization_id, organizationName: row.name, role: row.role, expiresAt: Number(row.expires_at) };
}

async function managedPrivateProjects(query, orgId, user) {
  const rows = await query(`${accessibleProjects} AND p.organization_id=$2 AND p.visibility='private'
    AND g.user_id IS NOT NULL AND (m.role IN ('owner','admin') OR (m.role='operator' AND g.project_manager=1))`, [user, orgId]);
  return new Set(rows.map(row => row.id));
}

async function preservePrivateManagers(query, orgId, actor, departing, successorId, previouslyManaged) {
  if (!previouslyManaged.size) return;
  // Prefer someone who already has permission to read this Project. Only an
  // explicit handoff can give the private files to a new reader.
  const rows = await query(`SELECT p.id,(
      SELECT g.user_id FROM connect_project_grants g JOIN connect_organization_members m
        ON m.organization_id=g.organization_id AND m.user_id=g.user_id
      WHERE g.project_id=p.id AND m.role='operator' AND m.user_id<>$2 ORDER BY g.user_id LIMIT 1
    ) AS candidate
    FROM connect_shared_projects p WHERE p.organization_id=$1 AND p.visibility='private' AND NOT EXISTS (
      SELECT 1 FROM connect_project_grants g JOIN connect_organization_members m
        ON m.organization_id=g.organization_id AND m.user_id=g.user_id
      WHERE g.project_id=p.id AND (m.role IN ('owner','admin') OR (m.role='operator' AND g.project_manager=1))
    )`, [orgId, departing]);
  const orphans = rows.filter(project => previouslyManaged.has(project.id));
  if (orphans.some(project => !project.candidate)) {
    // An actor who managed the private Project and kept their membership would
    // still be a manager. Only the departing manager can name a new reader here.
    if (actor === departing) {
      if (!successorId) throw new ConnectError('project_successor_required', 409);
      const [successor] = await query('SELECT role FROM connect_organization_members WHERE organization_id=$1 AND user_id=$2', [orgId, memberAccount(successorId)]);
      if (!successor || successorId === departing || successor.role === 'viewer') throw new ConnectError('invalid_project_successor');
    } else if (successorId) {
      throw new ConnectError('private_project_handoff_required', 403);
    }
  }
  for (const project of orphans) {
    if (!project.candidate && !successorId) {
      // Offboarding always works. Existing readers retain their files and can
      // manage if later promoted to an organization role that permits writes.
      // A Project with no remaining named reader stays closed.
      await query('UPDATE connect_project_grants SET project_manager=1 WHERE project_id=$1 AND user_id<>$2', [project.id, departing]);
      continue;
    }
    await query(`INSERT INTO connect_project_grants(organization_id,project_id,user_id,project_manager) VALUES($1,$2,$3,1)
      ON CONFLICT(project_id,user_id) DO UPDATE SET project_manager=1`, [orgId, project.id, project.candidate ?? successorId]);
  }
}

// Restoring a membership or Project grant requires a fresh delegation.
async function revokeInvalidDelegations(query, orgId) {
  for (const [table, issuer] of [['connect_workspace_links', 'publisher_id'], ['connect_project_agent_keys', 'issuer_id'], ['connect_work_grants', 'issuer_id']]) {
    await query(`DELETE FROM ${table} WHERE project_id IN (
      SELECT id FROM connect_shared_projects WHERE organization_id=$1
    ) AND NOT EXISTS (
      SELECT 1 FROM connect_shared_projects p
      JOIN connect_organization_members m ON m.organization_id=p.organization_id AND m.user_id=${table}.${issuer}
      LEFT JOIN connect_project_grants g ON g.project_id=p.id AND g.user_id=m.user_id
      WHERE p.id=${table}.project_id AND (p.visibility='organization' OR g.user_id IS NOT NULL)
        AND (m.role IN ('owner','admin') OR (m.role='operator' AND g.project_manager=1))
    )`, [orgId]);
  }
  await revokeLostWorkAccess(query, orgId);
}

async function revokeLostWorkAccess(query, orgId) {
  // A later invitation must not resurrect previously linked checkouts.
  await query(`DELETE FROM connect_participant_links WHERE organization_id=$1 AND NOT EXISTS (
    SELECT 1 FROM connect_shared_projects p JOIN connect_organization_members m ON m.organization_id=p.organization_id
    LEFT JOIN connect_project_grants g ON g.project_id=p.id AND g.user_id=m.user_id
    WHERE p.id=connect_participant_links.project_id AND m.user_id=connect_participant_links.user_id
    AND (p.visibility='organization' OR g.user_id IS NOT NULL OR ${hasTeamGrant()})
  )`, [orgId]);
  await query(`DELETE FROM connect_work_grants WHERE organization_id=$1 AND NOT EXISTS (
    SELECT 1 FROM connect_shared_projects p JOIN connect_organization_members m ON m.organization_id=p.organization_id
    LEFT JOIN connect_project_grants g ON g.project_id=p.id AND g.user_id=m.user_id
    WHERE p.id=connect_work_grants.project_id AND m.user_id=connect_work_grants.user_id
    AND (connect_work_grants.scope='review' OR m.role<>'viewer')
    AND (p.visibility='organization' OR g.user_id IS NOT NULL OR ${hasTeamGrant()})
  )`, [orgId]);
}

export function createOrganizations({ db, now = Date.now }) {
  const transaction = work => collaborationTransaction(db, work);

  return {
    async organizations(user) {
      return db.query(`SELECT o.id,o.name,m.role FROM connect_organizations o JOIN connect_organization_members m ON m.organization_id=o.id
        WHERE m.user_id=$1 ORDER BY o.name,o.id LIMIT 100`, [user]);
    },

    async createOrganization(user, value) {
      const name = boundedText(value, 80, 'invalid_organization_name');
      return transaction(async query => {
        await ensureEnrollmentCapacity(query, user);
        const [count] = await query('SELECT COUNT(*) AS n FROM connect_organizations WHERE created_by=$1', [user]);
        if (Number(count.n) >= MAX_CREATED_ORGANIZATIONS) throw new ConnectError('organization_limit', 409);
        const id = randomUUID();
        await query('INSERT INTO connect_organizations(id,name,created_by,created_at) VALUES($1,$2,$3,$4)', [id, name, user, now()]);
        await query("INSERT INTO connect_organization_members(organization_id,user_id,role) VALUES($1,$2,'owner')", [id, user]);
        return { id, name, role: 'owner' };
      });
    },

    async members(user, orgId) {
      return transaction(async query => {
        await requireMembership(query, orgId, user);
        return query(`SELECT m.user_id AS id,COALESCE(u.github_login,m.user_id) AS name,m.role FROM connect_organization_members m
          JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 ORDER BY m.user_id LIMIT 100`, [orgId]);
      });
    },

    async teams(user, orgId) {
      return transaction(async query => {
        await requireMembership(query, orgId, user);
        const rows = await query(`SELECT t.id,t.name,
          (SELECT COUNT(*) FROM connect_team_members tm WHERE tm.team_id=t.id) AS member_count
          FROM connect_teams t WHERE t.organization_id=$1 ORDER BY t.name,t.id LIMIT $2`, [orgId, MAX_TEAMS]);
        return rows.map(row => ({ id: row.id, name: row.name, memberCount: Number(row.member_count) }));
      });
    },

    async team(user, orgId, teamId) {
      return transaction(async query => {
        await requireMembership(query, orgId, user);
        const team = await requireTeam(query, orgId, teamId);
        const members = await query(`SELECT tm.user_id AS id,COALESCE(u.github_login,tm.user_id) AS name,tm.role
          FROM connect_team_members tm JOIN users u ON u.id=tm.user_id WHERE tm.team_id=$1
          ORDER BY LOWER(COALESCE(u.github_login,tm.user_id)),tm.user_id`, [team.id]);
        const projects = await query(`SELECT visible.*,tg.permission FROM (${accessibleProjects}) visible
          JOIN connect_project_team_grants tg ON tg.project_id=visible.id WHERE tg.team_id=$2
          AND visible.asset_team_id IS NULL ORDER BY visible.name,visible.id`, [user, team.id]);
        const isMember = members.some(member => member.id === user);
        const [asset] = isMember
          ? await query('SELECT project_id FROM connect_team_asset_projects WHERE team_id=$1', [team.id])
          : [];
        return {
          ...team, members, projects: projects.map(row => ({ ...projectSummary(row), permission: row.permission })),
          ...(isMember ? { assets: { projectId: asset?.project_id ?? null } } : {})
        };
      });
    },

    async openTeamAssets(user, orgId, teamId) {
      return transaction(async query => {
        await requireMembership(query, orgId, user);
        const team = await requireTeam(query, orgId, teamId);
        const [member] = await query('SELECT user_id FROM connect_team_members WHERE team_id=$1 AND user_id=$2', [team.id, user]);
        if (!member) throw new ConnectError('team_assets_unavailable', 404);
        const [existing] = await query('SELECT project_id FROM connect_team_asset_projects WHERE team_id=$1', [team.id]);
        if (existing) return { id: existing.project_id };
        const id = randomUUID();
        await query("INSERT INTO connect_shared_projects(id,organization_id,name,visibility) VALUES($1,$2,'Team assets','private')", [id, orgId]);
        await query('INSERT INTO connect_team_asset_projects(organization_id,team_id,project_id) VALUES($1,$2,$3)', [orgId, team.id, id]);
        return { id };
      });
    },

    async createTeam(user, orgId, value) {
      const name = boundedText(value, 80, 'invalid_team_name');
      return transaction(async query => {
        await requireMembership(query, orgId, user, true);
        await checkTeamName(query, orgId, name);
        const [count] = await query('SELECT COUNT(*) AS n FROM connect_teams WHERE organization_id=$1', [orgId]);
        if (Number(count.n) >= MAX_TEAMS) throw new ConnectError('team_limit', 409);
        const id = randomUUID();
        await query('INSERT INTO connect_teams(id,organization_id,name) VALUES($1,$2,$3)', [id, orgId, name]);
        return { id, name };
      });
    },

    async renameTeam(user, orgId, teamId, value) {
      const name = boundedText(value, 80, 'invalid_team_name');
      return transaction(async query => {
        await requireMembership(query, orgId, user, true);
        await requireTeam(query, orgId, teamId);
        await checkTeamName(query, orgId, name, teamId);
        await query('UPDATE connect_teams SET name=$1 WHERE organization_id=$2 AND id=$3', [name, orgId, teamId]);
        return { id: teamId, name };
      });
    },

    async deleteTeam(user, orgId, teamId) {
      return transaction(async query => {
        await requireMembership(query, orgId, user, true);
        await requireTeam(query, orgId, teamId);
        await query(`DELETE FROM connect_shared_projects WHERE id IN (
          SELECT project_id FROM connect_team_asset_projects WHERE organization_id=$1 AND team_id=$2
        )`, [orgId, teamId]);
        await query('DELETE FROM connect_teams WHERE organization_id=$1 AND id=$2', [orgId, teamId]);
        await revokeLostWorkAccess(query, orgId);
        return { deleted: true };
      });
    },

    async setTeamMember(user, orgId, teamId, { userId, role }) {
      const target = memberAccount(userId);
      if (role !== 'member' && role !== 'lead') throw new ConnectError('invalid_team_role');
      return transaction(async query => {
        await requireMembership(query, orgId, user, true);
        await requireTeam(query, orgId, teamId);
        const orgRole = await requireMembership(query, orgId, target);
        if (role === 'lead' && orgRole === 'viewer') throw new ConnectError('team_lead_requires_operator', 409);
        await query(`INSERT INTO connect_team_members(organization_id,team_id,user_id,role) VALUES($1,$2,$3,$4)
          ON CONFLICT(team_id,user_id) DO UPDATE SET role=EXCLUDED.role`, [orgId, teamId, target, role]);
        return { id: target, role };
      });
    },

    async removeTeamMember(user, orgId, teamId, userId) {
      const target = memberAccount(userId);
      return transaction(async query => {
        await requireMembership(query, orgId, user, true);
        await requireTeam(query, orgId, teamId);
        await query('DELETE FROM connect_team_members WHERE organization_id=$1 AND team_id=$2 AND user_id=$3', [orgId, teamId, target]);
        await revokeLostWorkAccess(query, orgId);
        return { removed: true };
      });
    },

    async invitations(user) {
      const rows = await db.query(`SELECT i.id,i.organization_id,o.name,i.role,i.expires_at FROM connect_organization_invitations i
        JOIN connect_organizations o ON o.id=i.organization_id WHERE i.user_id=$1 AND i.expires_at>$2
        ORDER BY i.expires_at,i.id LIMIT 100`, [user, now()]);
      return rows.map(incomingInvitation);
    },

    async pendingInvitations(user, orgId) {
      return transaction(async query => {
        await requireMembership(query, orgId, user, true);
        const rows = await query(`SELECT id,user_id,role,expires_at FROM connect_organization_invitations
          WHERE organization_id=$1 AND expires_at>$2 ORDER BY expires_at,id LIMIT 100`, [orgId, now()]);
        return rows.map(row => ({ id: row.id, userId: row.user_id, role: row.role, expiresAt: Number(row.expires_at) }));
      });
    },

    async invite(user, orgId, { userId, role }) {
      const target = memberAccount(userId);
      validRole(role);
      return transaction(async query => {
        const actor = await requireMembership(query, orgId, user, true);
        if (!canAssign(actor, role)) throw new ConnectError('owner_required', 403);
        if (!(await query('SELECT id FROM users WHERE id=$1', [target])).length) throw new ConnectError('account_unavailable', 404);
        if ((await query('SELECT user_id FROM connect_organization_members WHERE organization_id=$1 AND user_id=$2', [orgId, target])).length) {
          throw new ConnectError('already_a_member', 409);
        }
        const time = now();
        await query('DELETE FROM connect_organization_invitations WHERE organization_id=$1 AND expires_at<=$2', [orgId, time]);
        const [pending] = await query('SELECT id,role,expires_at FROM connect_organization_invitations WHERE organization_id=$1 AND user_id=$2', [orgId, target]);
        if (pending) {
          if (pending.role !== role) throw new ConnectError('invitation_conflict', 409);
          return { id: pending.id, userId: target, role, expiresAt: Number(pending.expires_at) };
        }
        // Reserve a seat until this invitation is used, declined or expires.
        const [capacity] = await query(`SELECT
          (SELECT COUNT(*) FROM connect_organization_members WHERE organization_id=$1) +
          (SELECT COUNT(*) FROM connect_organization_invitations WHERE organization_id=$1) AS n`, [orgId]);
        if (Number(capacity.n) >= MAX_MEMBERS) throw new ConnectError('member_limit', 409);
        const [inbox] = await query('SELECT COUNT(*) AS n FROM connect_organization_invitations WHERE user_id=$1 AND expires_at>$2', [target, time]);
        if (Number(inbox.n) >= MAX_MEMBERSHIPS) throw new ConnectError('invitation_limit', 409);
        const id = randomUUID();
        const expiresAt = time + INVITATION_TTL;
        await query('INSERT INTO connect_organization_invitations(id,organization_id,user_id,role,invited_by,expires_at) VALUES($1,$2,$3,$4,$5,$6)',
          [id, orgId, target, role, user, expiresAt]);
        return { id, userId: target, role, expiresAt };
      });
    },

    async respond(user, invitationId, accept) {
      if (typeof accept !== 'boolean') throw new ConnectError('invalid_response');
      if (!uuid(invitationId)) throw missingInvitation();
      return transaction(async query => {
        const [row] = await query(`SELECT i.organization_id,i.role,o.name FROM connect_organization_invitations i
          JOIN connect_organizations o ON o.id=i.organization_id WHERE i.id=$1 AND i.user_id=$2 AND i.expires_at>$3`,
        [invitationId, user, now()]);
        if (!row) throw missingInvitation();
        if (accept) {
          await ensureEnrollmentCapacity(query, user);
          await query('INSERT INTO connect_organization_members(organization_id,user_id,role) VALUES($1,$2,$3)', [row.organization_id, user, row.role]);
        }
        await query('DELETE FROM connect_organization_invitations WHERE id=$1', [invitationId]);
        return { accepted: accept, organizationId: row.organization_id };
      });
    },

    async cancelInvitation(user, orgId, invitationId) {
      return transaction(async query => {
        const role = await requireMembership(query, orgId, user, true);
        const [row] = uuid(invitationId) ? await query('SELECT role FROM connect_organization_invitations WHERE organization_id=$1 AND id=$2', [orgId, invitationId]) : [];
        if (!row) throw missingInvitation();
        if (!canAssign(role, row.role)) throw new ConnectError('owner_required', 403);
        await query('DELETE FROM connect_organization_invitations WHERE organization_id=$1 AND id=$2', [orgId, invitationId]);
        return { revoked: true };
      });
    },

    async setRole(user, orgId, { userId, role, successorId }) {
      const target = memberAccount(userId);
      validRole(role);
      return transaction(async query => {
        const actor = await requireMembership(query, orgId, user, true);
        await ensureMemberMayChange(query, orgId, actor, target, role);
        const previous = await managedPrivateProjects(query, orgId, target);
        // Outstanding invitations retain only authority the issuer still holds.
        if (role !== 'owner') {
          await query(`DELETE FROM connect_organization_invitations WHERE organization_id=$1 AND invited_by=$2
            AND (role='owner' OR $3<>'admin')`, [orgId, target, role]);
        }
        await query('UPDATE connect_organization_members SET role=$1 WHERE organization_id=$2 AND user_id=$3', [role, orgId, target]);
        if (role === 'viewer') {
          await query("UPDATE connect_team_members SET role='member' WHERE organization_id=$1 AND user_id=$2 AND role='lead'", [orgId, target]);
        }
        await preservePrivateManagers(query, orgId, user, target, successorId, previous);
        await revokeInvalidDelegations(query, orgId);
        return { id: target, role };
      });
    },

    async removeMember(user, orgId, userId, successorId) {
      const target = memberAccount(userId);
      return transaction(async query => {
        const actor = await requireMembership(query, orgId, user, true);
        await ensureMemberMayChange(query, orgId, actor, target, null);
        const previous = await managedPrivateProjects(query, orgId, target);
        // Foreign keys remove direct Project grants and invitations issued by
        // the departing account before it can ever accept a fresh invitation.
        await query('DELETE FROM connect_organization_members WHERE organization_id=$1 AND user_id=$2', [orgId, target]);
        await preservePrivateManagers(query, orgId, user, target, successorId, previous);
        await revokeInvalidDelegations(query, orgId);
        return { revoked: true };
      });
    },

    async projects(user, orgId) {
      return transaction(async query => {
        await requireMembership(query, orgId, user);
        const rows = await query(`${accessibleProjects} AND p.organization_id=$2 AND a.team_id IS NULL ORDER BY p.name,p.id LIMIT 100`, [user, orgId]);
        return rows.map(projectSummary);
      });
    },

    async desktopProjects(user) {
      return transaction(async query => {
        const rows = await query(`SELECT visible.*,b.local_id FROM (${accessibleProjects}) visible
          LEFT JOIN connect_project_bindings b ON b.project_id=visible.id AND b.user_id=$1
          WHERE visible.asset_team_id IS NULL
          ORDER BY visible.organization_id,visible.name,visible.id LIMIT $2`, [user, MAX_MEMBERSHIPS * MAX_PROJECTS]);
        return rows.map(row => ({ ...projectSummary(row), localId: uuid(row.local_id) ? row.local_id : null }));
      });
    },

    project(user, projectId) { return transaction(query => requireProjectAccess(query, user, projectId)); },

    async participantLinks(user, action, input) {
      const { projectId, installationId, localId, linkId } = input;
      return transaction(async query => {
        const project = await requireProjectAccess(query, user, projectId);
        if (project.assetTeam) throw missingProject();
        const keys = action === 'project-links' ? ['projectId']
          : action === 'project-unlink' ? ['projectId', 'linkId'] : ['projectId', 'installationId', 'localId'];
        if (Object.keys(input).length !== keys.length || keys.some(key => !uuid(input[key]))) {
          throw new ConnectError('invalid_project_link');
        }
        if (action === 'project-links') {
          const links = await query(`SELECT id,installation_id AS "installationId",local_id AS "localId"
            FROM connect_participant_links WHERE project_id=$1 AND user_id=$2 ORDER BY id LIMIT 32`, [projectId, user]);
          return { links };
        }
        if (action === 'project-unlink') {
          const args = [projectId, user, linkId];
          await query(`DELETE FROM connect_work_sessions WHERE hash IN (
            SELECT w.hash FROM connect_linked_work_sessions w JOIN connect_participant_links l ON l.id=w.link_id
            WHERE l.project_id=$1 AND l.user_id=$2 AND l.id=$3)`, args);
          await query('DELETE FROM connect_participant_links WHERE project_id=$1 AND user_id=$2 AND id=$3', args);
          return { unlinked: true };
        }
        if (action !== 'project-link') throw new ConnectError('invalid_project_link');
        const local = localId.toLowerCase(), installation = installationId.toLowerCase();
        const [prior] = await query(`SELECT id,project_id FROM connect_participant_links
          WHERE user_id=$1 AND installation_id=$2 AND local_id=$3`, [user, installation, local]);
        if (prior) {
          if (prior.project_id !== projectId) throw new ConnectError('project_already_linked', 409);
          return { id: prior.id, installationId: installation, localId: local };
        }
        const [count] = await query('SELECT COUNT(*) AS n FROM connect_participant_links WHERE project_id=$1 AND user_id=$2', [projectId, user]);
        if (Number(count.n) >= 32) throw new ConnectError('project_link_limit', 409);
        const id = randomUUID();
        await query(`INSERT INTO connect_participant_links(id,organization_id,project_id,user_id,installation_id,local_id)
          VALUES($1,$2,$3,$4,$5,$6)`, [id, project.organizationId, projectId, user, installation, local]);
        return { id, installationId: installation, localId: local };
      });
    },

    async createProject(user, orgId, input) {
      const name = boundedText(input.name, 120, 'invalid_project_name');
      const visibility = validVisibility(input.visibility === undefined ? 'private' : input.visibility);
      return transaction(async query => {
        const role = await requireMembership(query, orgId, user);
        if (role === 'viewer') throw new ConnectError('project_permission_required', 403);
        const { localId, memberId } = input;
        if (localId !== undefined && !uuid(localId)) throw new ConnectError('invalid_local_project');
        if (input.creationId !== undefined && !uuid(input.creationId)) throw new ConnectError('invalid_creation_id');
        const binding = localId ?? (input.creationId && 'new/' + input.creationId);
        if (binding) {
          const [prior] = await query('SELECT project_id FROM connect_project_bindings WHERE user_id=$1 AND local_id=$2', [user, binding]);
          if (prior) {
            const project = await requireProjectAccess(query, user, prior.project_id, 'manage');
            if (project.organizationId !== orgId) throw new ConnectError('project_already_shared', 409);
            return project;
          }
        }
        if (memberId !== undefined) await requireMembership(query, orgId, memberAccount(memberId));
        const [count] = await query(`SELECT COUNT(*) AS n FROM connect_shared_projects p
          LEFT JOIN connect_team_asset_projects a ON a.project_id=p.id WHERE p.organization_id=$1 AND a.team_id IS NULL`, [orgId]);
        if (Number(count.n) >= MAX_PROJECTS) throw new ConnectError('project_limit', 409);
        const id = randomUUID();
        await query('INSERT INTO connect_shared_projects(id,organization_id,name,visibility) VALUES($1,$2,$3,$4)', [id, orgId, name, visibility]);
        await query('INSERT INTO connect_project_grants(organization_id,project_id,user_id,project_manager) VALUES($1,$2,$3,1)', [orgId, id, user]);
        if (binding) await query('INSERT INTO connect_project_bindings(user_id,local_id,project_id) VALUES($1,$2,$3)', [user, binding, id]);
        if (memberId && memberId !== user) await query('INSERT INTO connect_project_grants(organization_id,project_id,user_id) VALUES($1,$2,$3)', [orgId, id, memberId]);
        return requireProjectAccess(query, user, id);
      });
    },

    async setVisibility(user, projectId, value) {
      const visibility = validVisibility(value);
      return transaction(async query => {
        const project = await requireProjectAccess(query, user, projectId, 'manage');
        if (visibility === 'private') {
          // The manager making a Project private retains explicit access.
          await query(`INSERT INTO connect_project_grants(organization_id,project_id,user_id) VALUES($1,$2,$3)
            ON CONFLICT(project_id,user_id) DO NOTHING`, [project.organizationId, projectId, user]);
        }
        await query('UPDATE connect_shared_projects SET visibility=$1 WHERE id=$2', [visibility, projectId]);
        await revokeInvalidDelegations(query, project.organizationId);
        return { ...project, visibility };
      });
    },

    async grants(user, projectId) {
      return transaction(async query => {
        await requireProjectAccess(query, user, projectId, 'manage');
        const rows = await query('SELECT user_id FROM connect_project_grants WHERE project_id=$1 ORDER BY user_id LIMIT 100', [projectId]);
        return rows.map(row => ({ userId: row.user_id }));
      });
    },

    async teamGrants(user, projectId) {
      return transaction(async query => {
        await requireProjectAccess(query, user, projectId, 'share');
        const rows = await query(`SELECT t.id,t.name,g.permission FROM connect_project_team_grants g
          JOIN connect_teams t ON t.id=g.team_id WHERE g.project_id=$1 ORDER BY t.name,t.id`, [projectId]);
        return rows.map(row => ({ teamId: row.id, name: row.name, permission: row.permission }));
      });
    },

    async grantTeam(user, projectId, teamId, permission) {
      if (permission !== 'access' && permission !== 'manage_sharing') throw new ConnectError('invalid_team_permission');
      return transaction(async query => {
        const project = await requireTeamSharingChange(query, user, projectId, teamId, permission);
        await query(`INSERT INTO connect_project_team_grants(organization_id,project_id,team_id,permission) VALUES($1,$2,$3,$4)
          ON CONFLICT(project_id,team_id) DO UPDATE SET permission=EXCLUDED.permission`, [project.organizationId, projectId, teamId, permission]);
        return { teamId, permission };
      });
    },

    async revokeTeam(user, projectId, teamId) {
      return transaction(async query => {
        const project = await requireTeamSharingChange(query, user, projectId, teamId);
        await query('DELETE FROM connect_project_team_grants WHERE project_id=$1 AND team_id=$2', [projectId, teamId]);
        await revokeLostWorkAccess(query, project.organizationId);
        return { revoked: true };
      });
    },

    async grantProject(user, projectId, userId) {
      const target = memberAccount(userId);
      return transaction(async query => {
        const project = await requireProjectAccess(query, user, projectId, 'manage');
        await requireMembership(query, project.organizationId, target);
        await query(`INSERT INTO connect_project_grants(organization_id,project_id,user_id) VALUES($1,$2,$3)
          ON CONFLICT(project_id,user_id) DO NOTHING`, [project.organizationId, projectId, target]);
        return { userId: target };
      });
    },

    async revokeProject(user, projectId, userId) {
      const target = memberAccount(userId);
      return transaction(async query => {
        const project = await requireProjectAccess(query, user, projectId, 'manage');
        if (target === user) throw new ConnectError('cannot_revoke_own_project_grant', 409);
        await query('DELETE FROM connect_project_grants WHERE project_id=$1 AND user_id=$2', [projectId, target]);
        await revokeInvalidDelegations(query, project.organizationId);
        return { revoked: true };
      });
    }
  };
}
