import { createHash, randomUUID } from 'node:crypto';
import { workAccess } from './work-access.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createOrganizations, collaborationTransaction, requireProjectAccess } from './organizations.mjs';
import { openConnectDatabase } from './database.mjs';

let db: Awaited<ReturnType<typeof openConnectDatabase>>;
let service: ReturnType<typeof createOrganizations>;
let time: number;
const accounts = ['owner', 'second-owner', 'admin', 'operator', 'viewer', 'outsider'];

async function seed(database: typeof db) {
  await database.migrate();
  await database.query('CREATE TABLE users(id TEXT PRIMARY KEY,github_login TEXT)');
  for (const account of accounts) await database.query('INSERT INTO users VALUES($1,$2)', [account, account === 'viewer' ? null : account.toUpperCase()]);
}
async function joinOrg(orgId: string, target: string, role: string, actor = 'owner') {
  const invite = await service.invite(actor, orgId, { userId: target, role });
  return service.respond(target, invite.id, true);
}

beforeEach(async () => {
  time = 1_900_000_000_000;
  db = await openConnectDatabase(':memory:', { production: false });
  await seed(db);
  service = createOrganizations({ db, now: () => time });
});
afterEach(async () => { await db.close(); });

it('keeps team administration and access inside the organization and revokes group access on removal', async () => {
  const org = await service.createOrganization('owner', 'Product');
  const other = await service.createOrganization('outsider', 'Other');
  await joinOrg(org.id, 'admin', 'admin');
  await joinOrg(org.id, 'operator', 'operator');
  await joinOrg(org.id, 'viewer', 'viewer');
  const team = await service.createTeam('admin', org.id, '  Release  ');
  const otherTeam = await service.createTeam('outsider', other.id, 'Release');
  const project = await service.createProject('owner', org.id, { name: 'Brief', memberId: 'operator' });
  await expect(service.createTeam('operator', org.id, 'Another')).rejects.toThrow('organization_management_required');
  await expect(service.createTeam('owner', org.id, 'release')).rejects.toThrow('team_name_conflict');
  await expect(service.createTeam('owner', org.id, ' ')).rejects.toThrow('invalid_team_name');
  await expect(service.teams('outsider', org.id)).rejects.toThrow('organization_unavailable');
  await expect(service.team('owner', org.id, otherTeam.id)).rejects.toThrow('team_unavailable');
  await expect(service.grantTeam('owner', project.id, otherTeam.id, 'access')).rejects.toThrow('team_unavailable');
  await expect(service.setTeamMember('owner', org.id, team.id, { userId: 'outsider', role: 'member' })).rejects.toThrow('organization_unavailable');
  await expect(service.setTeamMember('owner', org.id, team.id, { userId: 'viewer', role: 'lead' })).rejects.toThrow('team_lead_requires_operator');
  await expect(service.setTeamMember('owner', org.id, team.id, { userId: 'viewer', role: 'invalid' })).rejects.toThrow('invalid_team_role');
  await expect(service.grantTeam('owner', project.id, team.id, 'write')).rejects.toThrow('invalid_team_permission');

  for (const userId of ['operator', 'viewer', 'admin']) {
    await service.setTeamMember('owner', org.id, team.id, { userId, role: 'member' });
  }
  expect(await service.teams('viewer', org.id)).toEqual([{ ...team, memberCount: 3 }]);
  await service.grantTeam('owner', project.id, team.id, 'access');
  expect(await service.project('viewer', project.id)).toMatchObject({ canWrite: false, canManage: false });
  expect(await service.project('admin', project.id)).toMatchObject({ canWrite: true, canManage: false });
  expect(await service.desktopProjects('operator')).toEqual([expect.objectContaining({ id: project.id })]);
  expect((await service.team('viewer', org.id, team.id)).projects).toEqual([expect.objectContaining({ id: project.id, permission: 'access' })]);
  await service.participantLinks('viewer', 'project-link', { projectId: project.id, installationId: randomUUID(), localId: randomUUID() });
  await service.removeTeamMember('owner', org.id, team.id, 'viewer');
  expect(await db.query('SELECT id FROM connect_participant_links WHERE user_id=$1', ['viewer'])).toEqual([]);
  await expect(service.project('viewer', project.id)).rejects.toThrow('project_unavailable');
  expect((await service.team('viewer', org.id, team.id)).projects).toEqual([]);
  expect(await service.renameTeam('admin', org.id, team.id, 'Release Engineering')).toEqual({ id: team.id, name: 'Release Engineering' });
  expect(await service.teamGrants('owner', project.id)).toEqual([{ teamId: team.id, name: 'Release Engineering', permission: 'access' }]);
  await service.deleteTeam('admin', org.id, team.id);
  expect(await service.teamGrants('owner', project.id)).toEqual([]);
  expect(await service.projects('operator', org.id)).toHaveLength(1);
  await expect(service.project('admin', project.id)).rejects.toThrow('project_unavailable');
});

it('delegates sharing only to eligible leads and keeps full management and delegation changes scoped', async () => {
  const org = await service.createOrganization('owner', 'Engineering');
  await joinOrg(org.id, 'operator', 'operator');
  await joinOrg(org.id, 'viewer', 'viewer');
  const leads = await service.createTeam('owner', org.id, 'Release');
  const readers = await service.createTeam('owner', org.id, 'Review');
  await service.setTeamMember('owner', org.id, leads.id, { userId: 'operator', role: 'lead' });
  await service.setTeamMember('owner', org.id, readers.id, { userId: 'viewer', role: 'member' });
  const project = await service.createProject('owner', org.id, { name: 'Private' });
  await service.grantTeam('owner', project.id, leads.id, 'access');
  await expect(service.teamGrants('operator', project.id)).rejects.toThrow('project_permission_required');
  await service.grantTeam('owner', project.id, leads.id, 'manage_sharing');
  expect(await service.project('operator', project.id)).toMatchObject({ canManage: false, canManageSharing: true });
  await expect(service.grantTeam('operator', project.id, readers.id, 'manage_sharing')).rejects.toThrow('project_permission_required');
  await expect(service.grantTeam('operator', project.id, leads.id, 'access')).rejects.toThrow('project_permission_required');
  await expect(service.revokeTeam('operator', project.id, leads.id)).rejects.toThrow('project_permission_required');
  await expect(service.setVisibility('operator', project.id, 'organization')).rejects.toThrow('project_permission_required');
  await expect(service.grantProject('operator', project.id, 'viewer')).rejects.toThrow('project_permission_required');
  await expect(service.setTeamMember('operator', org.id, leads.id, { userId: 'viewer', role: 'member' })).rejects.toThrow('organization_management_required');
  await service.grantTeam('operator', project.id, readers.id, 'access');
  expect(await service.project('viewer', project.id)).toMatchObject({ canWrite: false });
  await service.revokeTeam('operator', project.id, readers.id);
  await expect(service.project('viewer', project.id)).rejects.toThrow('project_unavailable');
  await service.setRole('owner', org.id, { userId: 'operator', role: 'viewer' });
  expect((await service.team('operator', org.id, leads.id)).members[0]).toMatchObject({ role: 'member' });
  await service.setRole('owner', org.id, { userId: 'operator', role: 'operator' });
  await expect(service.teamGrants('operator', project.id)).rejects.toThrow('project_permission_required');
  await service.removeMember('owner', org.id, 'operator');
  await joinOrg(org.id, 'operator', 'operator');
  expect((await service.team('owner', org.id, leads.id)).members).toEqual([]);
  await expect(service.project('operator', project.id)).rejects.toThrow('project_unavailable');
});

it('binds a local project once and exposes only the published project to its named teammate', async () => {
  const org = await service.createOrganization('owner', 'Sales');
  await joinOrg(org.id, 'viewer', 'viewer');
  const localId = randomUUID();
  const input = { localId, name: 'Northstar', memberId: 'viewer' };
  const [first, retry] = await Promise.all([service.createProject('owner', org.id, input), service.createProject('owner', org.id, input)]);
  expect(first.id).toBe(retry.id);
  expect(await service.desktopProjects('owner')).toEqual([expect.objectContaining({ id: first.id, localId, canWrite: true })]);
  expect(await service.desktopProjects('viewer')).toEqual([expect.objectContaining({ id: first.id, localId: null, canWrite: false })]);
  expect(await service.desktopProjects('outsider')).toEqual([]);
  await service.revokeProject('owner', first.id, 'viewer');
  expect(await service.desktopProjects('viewer')).toEqual([]);
  const other = await service.createOrganization('owner', 'Other');
  await expect(service.createProject('owner', other.id, input)).rejects.toThrow('project_already_shared');
  await expect(service.createProject('owner', org.id, { ...input, localId: 'invalid' })).rejects.toThrow('invalid_local_project');
  await expect(service.createProject('owner', org.id, { ...input, localId: randomUUID(), memberId: 'outsider' })).rejects.toThrow('organization_unavailable');
  expect(await service.projects('owner', org.id)).toHaveLength(1);
  const cloud = { name: 'Retail', creationId: randomUUID() };
  const created = await service.createProject('owner', org.id, cloud);
  expect((await service.createProject('owner', org.id, cloud)).id).toBe(created.id);
  expect(await service.desktopProjects('owner')).toContainEqual(expect.objectContaining({ id: created.id, localId: null }));
});

it('isolates artifact-publication membership, Connect registration and organization membership', async () => {
  const legacy = randomUUID();
  await db.query("INSERT INTO artifact_organizations VALUES($1,'Reports','owner',1)", [legacy]);
  await db.query("INSERT INTO artifact_members(organization_id,user_id,role) VALUES($1,'viewer','admin')", [legacy]);
  expect(await service.organizations('viewer')).toEqual([]);
  await expect(service.members('viewer', legacy)).rejects.toThrow('organization_unavailable');
  const org = await service.createOrganization('owner', '  Product  ');
  expect(org).toMatchObject({ name: 'Product', role: 'owner' });
  const privateProject = await service.createProject('owner', org.id, { name: 'Private' });
  const otherOrg = await service.createOrganization('outsider', 'Product');
  await joinOrg(otherOrg.id, 'viewer', 'owner', 'outsider');
  expect(await service.organizations('viewer')).toEqual([{ ...otherOrg, role: 'owner' }]);
  expect(await service.projects('viewer', otherOrg.id)).toEqual([]);
  await expect(service.projects('viewer', org.id)).rejects.toThrow('organization_unavailable');
  await expect(service.project('viewer', privateProject.id)).rejects.toThrow('project_unavailable');
  await expect(service.grantProject('owner', privateProject.id, 'viewer')).rejects.toThrow('organization_unavailable');
  expect(await db.query('SELECT * FROM connect_devices')).toEqual([]);
  expect(await db.query('SELECT * FROM connect_sessions')).toEqual([]);
});

it('binds expiring, revocable invitations to their account and consumes each exactly once', async () => {
  const org = await service.createOrganization('owner', 'Support');
  const invite = await service.invite('owner', org.id, { userId: 'viewer', role: 'viewer' });
  expect(await service.invite('owner', org.id, { userId: 'viewer', role: 'viewer' })).toEqual(invite);
  await expect(service.invite('owner', org.id, { userId: 'viewer', role: 'admin' })).rejects.toThrow('invitation_conflict');
  expect(await service.invitations('viewer')).toEqual([{ id: invite.id, organizationId: org.id, organizationName: 'Support', expiresAt: invite.expiresAt, role: 'viewer' }]);
  expect(await service.pendingInvitations('owner', org.id)).toEqual([invite]);
  expect(await service.invitations('outsider')).toEqual([]);
  await expect(service.respond('outsider', invite.id, true)).rejects.toThrow('invitation_unavailable');
  await expect(service.cancelInvitation('owner', org.id, 'invalid')).rejects.toThrow('invitation_unavailable');
  await service.cancelInvitation('owner', org.id, invite.id);
  await expect(service.respond('viewer', invite.id, true)).rejects.toThrow('invitation_unavailable');
  const soon = await service.invite('owner', org.id, { userId: 'viewer', role: 'viewer' });
  time = soon.expiresAt;
  expect(await service.invitations('viewer')).toEqual([]);
  await expect(service.respond('viewer', soon.id, true)).rejects.toThrow('invitation_unavailable');
  const next = await service.invite('owner', org.id, { userId: 'viewer', role: 'viewer' });
  await service.respond('viewer', next.id, false);
  expect(await service.organizations('viewer')).toEqual([]);
  await expect(service.respond('viewer', next.id, true)).rejects.toThrow('invitation_unavailable');
  await joinOrg(org.id, 'viewer', 'viewer');
  expect(await service.members('viewer', org.id)).toEqual([
    { id: 'owner', name: 'OWNER', role: 'owner' }, { id: 'viewer', name: 'viewer', role: 'viewer' }
  ]);
  await expect(service.invite('owner', org.id, { userId: 'viewer', role: 'viewer' })).rejects.toThrow('already_a_member');
});

it('preserves an owner under concurrent changes and cancels invitations when the issuer loses authority', async () => {
  const org = await service.createOrganization('owner', 'Engineering');
  await joinOrg(org.id, 'admin', 'admin');
  await expect(service.invite('admin', org.id, { userId: 'viewer', role: 'owner' })).rejects.toThrow('owner_required');
  await expect(service.removeMember('admin', org.id, 'owner')).rejects.toThrow('owner_required');
  await expect(service.setRole('admin', org.id, { userId: 'admin', role: 'owner' })).rejects.toThrow('owner_required');
  await expect(service.setRole('owner', org.id, { userId: 'owner', role: 'admin' })).rejects.toThrow('last_owner');
  const pendingOwner = await service.invite('owner', org.id, { userId: 'viewer', role: 'owner' });
  await expect(service.cancelInvitation('admin', org.id, pendingOwner.id)).rejects.toThrow('owner_required');
  const pendingMember = await service.invite('admin', org.id, { userId: 'operator', role: 'operator' });
  await service.setRole('owner', org.id, { userId: 'admin', role: 'operator' });
  await expect(service.respond('operator', pendingMember.id, true)).rejects.toThrow('invitation_unavailable');
  await joinOrg(org.id, 'second-owner', 'owner');
  const leave = await Promise.allSettled([
    service.removeMember('owner', org.id, 'owner'),
    service.removeMember('second-owner', org.id, 'second-owner')
  ]);
  expect(leave.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  const [remaining] = (await service.members('admin', org.id)).filter(member => member.role === 'owner');
  expect(remaining.id).toBe('second-owner');
  await expect(service.respond('viewer', pendingOwner.id, true)).rejects.toThrow('invitation_unavailable');
  await expect(service.pendingInvitations('admin', org.id)).rejects.toThrow('organization_management_required');
});

it('checks the role and Project scope on reads, file writes, management and direct links', async () => {
  const org = await service.createOrganization('owner', 'Team');
  await joinOrg(org.id, 'operator', 'operator');
  await joinOrg(org.id, 'admin', 'admin');
  await joinOrg(org.id, 'viewer', 'viewer');
  await expect(service.createProject('viewer', org.id, { name: 'X' })).rejects.toThrow('project_permission_required');
  const privateProject = await service.createProject('operator', org.id, { name: 'Prototype' });
  const openProject = await service.createProject('owner', org.id, { name: 'Guide', visibility: 'organization' });
  const access = (actor: string, id: string, action: string) => collaborationTransaction(db, q => requireProjectAccess(q, actor, id, action));
  expect(await service.projects('owner', org.id)).toEqual([openProject]);
  expect(await service.projects('viewer', org.id)).toEqual([{ ...openProject, canWrite: false, canManage: false }]);
  expect(await access('operator', openProject.id, 'write')).toMatchObject({ canManage: false });
  await expect(access('operator', openProject.id, 'manage')).rejects.toThrow('project_permission_required');
  await expect(access('owner', privateProject.id, 'manage')).rejects.toThrow('project_unavailable');
  await expect(access('admin', privateProject.id, 'read')).rejects.toThrow('project_unavailable');
  await service.grantProject('operator', privateProject.id, 'viewer');
  expect(await access('viewer', privateProject.id, 'read')).toMatchObject({ name: 'Prototype' });
  await expect(access('viewer', privateProject.id, 'write')).rejects.toThrow('project_permission_required');
  await expect(service.grants('viewer', privateProject.id)).rejects.toThrow('project_permission_required');
  expect(await service.grants('operator', privateProject.id)).toEqual([{ userId: 'operator' }, { userId: 'viewer' }]);
  await expect(access('operator', privateProject.id, 'unsupported')).rejects.toThrow('project_permission_required');
  await service.setVisibility('operator', privateProject.id, 'organization');
  expect(await service.project('admin', privateProject.id)).toMatchObject({ canManage: true });
  await service.setVisibility('admin', privateProject.id, 'private');
  expect(await service.project('admin', privateProject.id)).toMatchObject({ canManage: true });
  await expect(service.project('owner', privateProject.id)).rejects.toThrow('project_unavailable');
  await expect(service.revokeProject('operator', privateProject.id, 'operator')).rejects.toThrow('cannot_revoke_own_project_grant');
  await service.revokeProject('admin', privateProject.id, 'viewer');
  await expect(service.project('viewer', privateProject.id)).rejects.toThrow('project_unavailable');
  await service.grantProject('admin', privateProject.id, 'operator');
  await service.removeMember('admin', org.id, 'operator');
  await joinOrg(org.id, 'operator', 'operator');
  await expect(service.project('operator', privateProject.id)).rejects.toThrow('project_unavailable');
  expect(await service.project('operator', openProject.id)).toMatchObject({ canWrite: true, canManage: false });
});

it('validates names, authority requests and target accounts', async () => {
  await expect(service.createOrganization('owner', '   ')).rejects.toThrow('invalid_organization_name');
  const org = await service.createOrganization('owner', 'Engineering');
  await expect(service.members('owner', 'invalid')).rejects.toThrow('organization_unavailable');
  await expect(service.invite('owner', org.id, { userId: 'does-not-exist', role: 'viewer' })).rejects.toThrow('account_unavailable');
  await expect(service.invite('owner', org.id, { userId: 'viewer', role: 'member' })).rejects.toThrow('invalid_role');
  await expect(service.setRole('owner', org.id, { userId: 'viewer', role: 'admin' })).rejects.toThrow('member_unavailable');
  await expect(service.removeMember('owner', org.id, '')).rejects.toThrow('invalid_account');
  await expect(service.respond('viewer', randomUUID(), null)).rejects.toThrow('invalid_response');
  await expect(service.respond('viewer', 'invalid', true)).rejects.toThrow('invitation_unavailable');
  await expect(service.createProject('owner', org.id, { name: 'ok', visibility: 'everyone' })).rejects.toThrow('invalid_visibility');
  await expect(service.createProject('owner', org.id, { name: '' })).rejects.toThrow('invalid_project_name');
  await expect(service.project('owner', 'invalid')).rejects.toThrow('project_unavailable');
  for (let i = 1; i < 10; i++) await service.createOrganization('owner', 'Team');
  await expect(service.createOrganization('owner', 'One more')).rejects.toThrow('organization_limit');
});

it('persists accepted membership and private grants across database reopen and migration', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zana-project-access-'));
  const url = join(dir, 'connect.sqlite');
  const writer = await openConnectDatabase(url, { production: false });
  try {
    await seed(writer);
    const access = createOrganizations({ db: writer });
    const org = await access.createOrganization('owner', 'Design');
    const project = await access.createProject('owner', org.id, { name: 'Files' });
    const invite = await access.invite('owner', org.id, { userId: 'viewer', role: 'viewer' });
    await access.respond('viewer', invite.id, true);
    await access.grantProject('owner', project.id, 'viewer');
    const reader = await openConnectDatabase(url, { production: false });
    try {
      await reader.migrate();
      expect(await createOrganizations({ db: reader }).project('viewer', project.id)).toMatchObject({ canWrite: false });
      await access.revokeProject('owner', project.id, 'viewer');
      await expect(createOrganizations({ db: reader }).project('viewer', project.id)).rejects.toThrow('project_unavailable');
    } finally { await reader.close(); }
  } finally {
    await writer.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('hands off private Project custody and removes a departing or demoted publisher’s live folder link', async () => {
  const org = await service.createOrganization('owner', 'Ops');
  await joinOrg(org.id, 'operator', 'admin');
  await joinOrg(org.id, 'admin', 'admin');
  await joinOrg(org.id, 'viewer', 'viewer');
  const project = await service.createProject('operator', org.id, { name: 'Service' });
  const host = randomUUID(), link = randomUUID();
  await db.query("INSERT INTO connect_servers(id,user_id,label,name,created_at) VALUES($1,'operator',$2,'Work',1)", [host, host]);
  await db.query("INSERT INTO connect_workspace_links VALUES($1,$2,'operator',$3,'source','docs')", [link, project.id, host]);
  await expect(service.removeMember('operator', org.id, 'operator')).rejects.toThrow('project_successor_required');
  await expect(service.removeMember('operator', org.id, 'operator', 'viewer')).rejects.toThrow('invalid_project_successor');
  await expect(service.setRole('operator', org.id, { userId: 'operator', role: 'viewer', successorId: 'outsider' })).rejects.toThrow('invalid_project_successor');
  expect(await service.project('operator', project.id)).toMatchObject({ canManage: true });
  expect(await db.query('SELECT id FROM connect_workspace_links')).toHaveLength(1);
  await service.setRole('operator', org.id, { userId: 'operator', role: 'viewer', successorId: 'admin' });
  expect(await service.project('admin', project.id)).toMatchObject({ canManage: true });
  expect(await service.project('operator', project.id)).toMatchObject({ canWrite: false });
  expect(await db.query('SELECT id FROM connect_workspace_links')).toHaveLength(0);
  await service.setRole('owner', org.id, { userId: 'operator', role: 'operator' });
  expect(await db.query('SELECT id FROM connect_workspace_links')).toHaveLength(0);
  await service.removeMember('admin', org.id, 'operator');
  await joinOrg(org.id, 'operator', 'operator');
  await expect(service.project('operator', project.id)).rejects.toThrow('project_unavailable');
  // Already-granted Operator can take over with no disclosure to new readers.
  await service.grantProject('admin', project.id, 'operator');
  await service.removeMember('owner', org.id, 'admin');
  expect(await service.project('operator', project.id)).toMatchObject({ canManage: true });
  await expect(service.project('owner', project.id)).rejects.toThrow('project_unavailable');
});

it('offboards a manager without letting another admin take or assign their private Projects', async () => {
  const org = await service.createOrganization('owner', 'Operations');
  await joinOrg(org.id, 'admin', 'admin');
  await joinOrg(org.id, 'operator', 'operator');
  await joinOrg(org.id, 'viewer', 'viewer');
  const privateProject = await service.createProject('operator', org.id, { name: 'Internal pilot' });
  const closedProject = await service.createProject('operator', org.id, { name: 'Draft' });
  await service.grantProject('operator', privateProject.id, 'viewer');
  await expect(service.removeMember('admin', org.id, 'operator', 'admin')).rejects.toThrow('private_project_handoff_required');
  await expect(service.setRole('owner', org.id, { userId: 'operator', role: 'viewer', successorId: 'admin' })).rejects.toThrow('private_project_handoff_required');
  expect(await service.project('operator', privateProject.id)).toMatchObject({ canManage: true });
  await service.removeMember('admin', org.id, 'operator');
  expect(await service.projects('admin', org.id)).toEqual([]);
  expect(await service.projects('owner', org.id)).toEqual([]);
  expect(await service.project('viewer', privateProject.id)).toMatchObject({ canManage: false });
  await service.setRole('owner', org.id, { userId: 'viewer', role: 'operator' });
  expect(await service.project('viewer', privateProject.id)).toMatchObject({ canManage: true });
  await joinOrg(org.id, 'operator', 'admin');
  await expect(service.project('operator', closedProject.id)).rejects.toThrow('project_unavailable');
  await expect(service.project('operator', privateProject.id)).rejects.toThrow('project_unavailable');
});

it('unlinks a host on visibility restriction or named-grant revocation, even after re-grant', async () => {
  const org = await service.createOrganization('owner', 'Office');
  await joinOrg(org.id, 'admin', 'admin');
  const project = await service.createProject('owner', org.id, { name: 'Handbook', visibility: 'organization' });
  const serverId = randomUUID();
  await db.query("INSERT INTO connect_servers(id,user_id,label,name,created_at) VALUES($1,'admin',$2,'PC',1)", [serverId, serverId]);
  const link = () => db.query("INSERT INTO connect_workspace_links VALUES($1,$2,'admin',$3,'source','docs')", [randomUUID(), project.id, serverId]);
  await link();
  await service.setVisibility('owner', project.id, 'private');
  expect(await db.query('SELECT id FROM connect_workspace_links')).toEqual([]);
  await service.grantProject('owner', project.id, 'admin');
  await link();
  await service.revokeProject('owner', project.id, 'admin');
  await service.grantProject('owner', project.id, 'admin');
  expect(await db.query('SELECT id FROM connect_workspace_links')).toEqual([]);
  await link();
  await service.removeMember('owner', org.id, 'admin');
  expect(await db.query('SELECT id FROM connect_workspace_links')).toEqual([]);
});

it.skipIf(!process.env.ZCC_CONNECT_TEST_DATABASE_URL)('serializes role changes, rechecks ACLs, and persists across separate Postgres connections', async () => {
  const owner = randomUUID(), editor = randomUUID(), member = randomUUID();
  const writer = await openConnectDatabase(process.env.ZCC_CONNECT_TEST_DATABASE_URL, { production: true });
  const reader = await openConnectDatabase(process.env.ZCC_CONNECT_TEST_DATABASE_URL, { production: true });
  let orgId: string | undefined;
  try {
    await writer.migrate();
    for (const user of [owner, editor, member]) await writer.query('INSERT INTO users(id,created_at) VALUES($1,$2)', [user, time]);
    const first = createOrganizations({ db: writer }), second = createOrganizations({ db: reader });
    orgId = (await first.createOrganization(owner, 'Database team')).id;
    const invitation = await first.invite(owner, orgId, { userId: editor, role: 'owner' });
    const accepted = await Promise.allSettled([first.respond(editor, invitation.id, true), second.respond(editor, invitation.id, true)]);
    expect(accepted.filter(entry => entry.status === 'fulfilled')).toHaveLength(1);
    await second.respond(member, (await first.invite(editor, orgId, { userId: member, role: 'operator' })).id, true);
    const localId = randomUUID(), share = { name: 'Release', localId, memberId: owner };
    const [project, retry] = await Promise.all([first.createProject(member, orgId, share), second.createProject(member, orgId, share)]);
    expect(retry.id).toBe(project.id);
    const link = { projectId: project.id, installationId: randomUUID(), localId: randomUUID() };
    const results = await Promise.all([first.participantLinks(owner, 'project-link', link), second.participantLinks(owner, 'project-link', link)]);
    expect(results[0]).toEqual(results[1]);
    expect(await second.participantLinks(member, 'project-links', { projectId: project.id })).toEqual({ links: [] });
    expect(await first.participantLinks(owner, 'project-links', { projectId: project.id })).toEqual({ links: [results[0]] });
    const actor = { id: owner, session_id: randomUUID() };
    await writer.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES($1,$2,$3,$4)',
      [actor.session_id, owner, Date.now(), Date.now() + 60000]);
    const binding = { projectId: project.id, audience: randomUUID(), revision: 'b'.repeat(64) };
    const deps = { db: writer, now: Date.now };
    await workAccess(deps, 'work-grant', actor, { ...binding, userId: owner, scope: 'review' });
    const login = await workAccess(deps, 'work-login', actor, { ...binding, clientProject: link.localId, linkId: results[0].id });
    const proof = { ...binding, hash: createHash('sha256').update(login.token).digest('hex') };
    expect(await workAccess({ ...deps, db: reader }, 'work-check', null, proof)).toMatchObject({ userId: owner, scope: 'review' });
    await second.participantLinks(owner, 'project-unlink', { projectId: project.id, linkId: results[0].id });
    await expect(workAccess(deps, 'work-check', null, proof)).rejects.toThrow('work_unavailable');
    expect(await first.participantLinks(owner, 'project-links', { projectId: project.id })).toEqual({ links: [] });
    expect(await second.desktopProjects(member)).toContainEqual(expect.objectContaining({ id: project.id, localId }));
    expect(await second.desktopProjects(owner)).toContainEqual(expect.objectContaining({ id: project.id, localId: null }));
    expect(await second.project(owner, project.id)).toMatchObject({ canManage: true });
    const teamProject = await first.createProject(owner, orgId, { name: 'Team review' });
    const concurrentTeams = await Promise.allSettled([
      first.createTeam(owner, orgId, 'Review'), second.createTeam(editor, orgId, 'review')
    ]);
    expect(concurrentTeams.filter(entry => entry.status === 'fulfilled')).toHaveLength(1);
    const [team] = await second.teams(member, orgId);
    await first.setTeamMember(owner, orgId, team.id, { userId: member, role: 'lead' });
    await first.grantTeam(owner, teamProject.id, team.id, 'manage_sharing');
    expect(await second.project(member, teamProject.id)).toMatchObject({ canManageSharing: true, canManage: false });
    const [assets, reopened] = await Promise.all([
      first.openTeamAssets(member, orgId, team.id), second.openTeamAssets(member, orgId, team.id)
    ]);
    expect(reopened).toEqual(assets);
    expect((await second.project(member, assets.id)).assetTeam?.id).toBe(team.id);
    await second.removeTeamMember(editor, orgId, team.id, member);
    await expect(first.project(member, teamProject.id)).rejects.toThrow('project_unavailable');
    await expect(first.project(member, assets.id)).rejects.toThrow('project_unavailable');
    await second.setRole(editor, orgId, { userId: member, role: 'viewer' });
    expect(await first.project(member, project.id)).toMatchObject({ canWrite: false });
    const competing = await Promise.allSettled([first.removeMember(editor, orgId, editor), second.removeMember(owner, orgId, owner, editor)]);
    expect(competing.filter(entry => entry.status === 'fulfilled')).toHaveLength(1);
    expect((await second.members(member, orgId)).filter(actor => actor.role === 'owner')).toHaveLength(1);
  } finally {
    if (orgId) await writer.query('DELETE FROM connect_organizations WHERE id=$1', [orgId]);
    await writer.query('DELETE FROM sessions WHERE user_id=$1', [owner]);
    await writer.query('DELETE FROM users WHERE id IN ($1,$2,$3)', [owner, editor, member]);
    await Promise.all([writer.close(), reader.close()]);
  }
});

it('keeps legacy publisher receipts and bounds new checkout links across migration and retries', async () => {
  const org = await service.createOrganization('owner', 'North');
  const localId = randomUUID();
  const input = { localId, name: 'Original' };
  const { id: projectId } = await service.createProject('owner', org.id, input);
  const other = await service.createProject('owner', org.id, { name: 'Other' });
  await db.migrate();
  const link = (body: object) => service.participantLinks('owner', 'project-link', body);
  const first = { projectId, localId, installationId: randomUUID() };
  const original = await link(first);
  await expect(link({ ...first, projectId: other.id })).rejects.toThrow('project_already_linked');
  for (let i = 1; i < 32; i++) await link({ ...first, localId: randomUUID() });
  await expect(link({ ...first, localId: randomUUID() })).rejects.toThrow('project_link_limit');
  expect(await link(first)).toEqual(original);
  await db.migrate();
  expect(await service.desktopProjects('owner')).toContainEqual(expect.objectContaining({ id: projectId, localId }));
  expect((await service.createProject('owner', org.id, input)).id).toBe(projectId);
  const team = await service.createTeam('owner', org.id, 'Payments');
  await service.setTeamMember('owner', org.id, team.id, { userId: 'owner', role: 'lead' });
  const collection = await service.openTeamAssets('owner', org.id, team.id);
  await expect(link({ ...first, projectId: collection.id })).rejects.toThrow('project_unavailable');
});
