'use client';

import {
  endpoint, errorMessage, post, submit, useResource,
  type Act, type Member, type Organization, type Project
} from './collaboration';
import s from './projects.module.css';

type Team = { id: string; name: string; memberCount: number };
type TeamRole = 'member' | 'lead';
type TeamPermission = 'access' | 'manage_sharing';
type TeamProject = Project & { permission: TeamPermission };
type TeamDetail = Pick<Team, 'id' | 'name'> & {
  members: (Pick<Member, 'id' | 'name'> & { role: TeamRole })[];
  projects: TeamProject[];
  assets?: { projectId: string | null };
};
type TeamGrant = { teamId: string; name: string; permission: TeamPermission };
type Actions = { epoch: number; refresh: () => void; act: Act; busy: boolean };

const permissionLabel = (permission: TeamPermission) => permission === 'manage_sharing' ? 'Access and manage sharing' : 'Access';

export function OrganizationTeams({
  organization, teamId, selectTeam, openProject, openAssets, epoch, refresh, act, busy
}: Actions & {
  organization: Organization;
  teamId?: string;
  selectTeam: (id?: string) => void;
  openProject: (project: Project) => void;
  openAssets: (id: string) => void;
}) {
  const orgId = organization.id;
  const canManage = organization.role === 'owner' || organization.role === 'admin';
  const teams = useResource<{ teams: Team[] }>(endpoint('teams', { orgId }), epoch);
  const detail = useResource<TeamDetail>(teamId ? endpoint('team', { orgId, teamId }) : null, epoch);
  return (
    <section className={s.projectIndex} aria-label="Teams">
      {canManage && (
        <details className={s.newProject}>
          <summary>New team</summary>
          <form className={s.inline} onSubmit={(event) => submit(event, act, async (form) => {
            const team = await post<Pick<Team, 'id'>>('team-create', { orgId, name: form.get('name') });
            refresh();
            selectTeam(team.id);
          })}>
            <label>Team name<input name="name" maxLength={80} required /></label>
            <button className={s.primary} disabled={busy}>Create team</button>
          </form>
        </details>
      )}
      <div className={s.teamPanels}>
        <section className={s.card} aria-labelledby="connect-team-list">
          <h3 id="connect-team-list">Organization teams</h3>
          {teams.error ? <p role="alert">{errorMessage(teams.error)}</p>
            : !teams.data ? <p role="status">Loading teams…</p>
            : teams.data.teams.length ? (
              <ul className={s.rows}>
                {teams.data.teams.map(team => (
                  <li key={team.id} className={s.listRow}>
                    <button className={s.teamChoice} aria-pressed={teamId === team.id} onClick={() => selectTeam(team.id)}>
                      <span>{team.name}</span>
                      <span className={s.badge}>{team.memberCount} {team.memberCount === 1 ? 'member' : 'members'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className={s.muted}>No teams yet.</p>}
        </section>
        {teamId && (detail.error ? <p role="alert">{errorMessage(detail.error)}</p>
          : !detail.data ? <p role="status">Loading team…</p>
          : <TeamDetails
            key={detail.data.id}
            team={detail.data}
            orgId={orgId}
            canManage={canManage}
            close={() => selectTeam()}
            openProject={openProject}
            openAssets={openAssets}
            {...{ epoch, refresh, act, busy }}
          />)}
      </div>
    </section>
  );
}

function TeamDetails({
  team, orgId, canManage, close, openProject, openAssets, epoch, refresh, act, busy
}: Actions & {
  team: TeamDetail;
  orgId: string;
  canManage: boolean;
  close: () => void;
  openProject: (project: Project) => void;
  openAssets: (id: string) => void;
}) {
  const people = useResource<{ members: Member[] }>(canManage ? endpoint('members', { orgId }) : null, epoch);
  const available = people.data?.members.filter(person => !team.members.some(member => member.id === person.id));
  const assets = team.assets;
  const update = async (action: string, body: Record<string, unknown>) => {
    await post(action, { orgId, teamId: team.id, ...body });
    refresh();
  };
  return (
    <section className={s.card} aria-labelledby="connect-team-name">
      <div className={`${s.row} ${s.teamDetailHeading}`}>
        <h3 id="connect-team-name">{team.name}</h3>
        {assets && (
          <button className={s.primary} disabled={busy} onClick={() => void act(async () => {
            const id = assets.projectId ?? (await post<{ id: string }>('team-assets-open', { orgId, teamId: team.id })).id;
            openAssets(id);
          })}>Assets</button>
        )}
      </div>
      <h4>Members</h4>
      {team.members.length ? (
        <ul className={s.rows}>
          {team.members.map(member => {
            const orgRole = people.data?.members.find(person => person.id === member.id)?.role;
            return (
              <li key={member.id} className={s.listRow}>
                <span className={s.memberIdentity}><strong>{member.name}</strong><span className={s.badge}>{member.role === 'lead' ? 'Lead' : 'Member'}</span></span>
                {canManage && (
                  <div className={s.row}>
                    {(member.role === 'lead' || (orgRole && orgRole !== 'viewer')) && (
                      <button disabled={busy} aria-label={member.role === 'lead' ? 'Make ' + member.name + ' a team member' : 'Make ' + member.name + ' a team lead'}
                        onClick={() => void act(() => update('team-member-set', { userId: member.id, role: member.role === 'lead' ? 'member' : 'lead' }))}>
                        {member.role === 'lead' ? 'Make member' : 'Make lead'}
                      </button>
                    )}
                    <button disabled={busy} aria-label={'Remove ' + member.name + ' from team'}
                      onClick={() => void act(() => update('team-member-remove', { userId: member.id }))}>Remove</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : <p className={s.muted}>No team members yet.</p>}
      {people.error && <p role="alert">{errorMessage(people.error)}</p>}
      {Boolean(available?.length) && (
        <form className={s.inline} onSubmit={(event) => submit(event, act, (form) =>
          update('team-member-set', { userId: form.get('userId'), role: 'member' }))}>
          <label>Add an organization member
            <select name="userId" required>
              {available?.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
          </label>
          <button className={s.primary} disabled={busy}>Add member</button>
        </form>
      )}
      <h4>Shared Projects</h4>
      {team.projects.length ? (
        <ul className={s.rows}>
          {team.projects.map(project => (
            <li key={project.id} className={s.listRow}>
              <button className={s.link} onClick={() => openProject(project)}>{project.name}</button>
              <span className={s.badge}>{permissionLabel(project.permission)}</span>
            </li>
          ))}
        </ul>
      ) : <p className={s.muted}>No Projects shared with this team that you can open.</p>}
      {canManage && (
        <details className={s.teamSettings}>
          <summary>Team settings</summary>
          <form key={team.name} className={s.inline} onSubmit={(event) => submit(event, act, (form) =>
            update('team-rename', { name: form.get('name') }))}>
            <label>Team name<input name="name" defaultValue={team.name} maxLength={80} required /></label>
            <button disabled={busy}>Save name</button>
          </form>
          <details>
            <summary>Delete team</summary>
            <p className={s.muted}>Deleting this team permanently deletes its Assets and removes its grants from other Projects. The files in those Projects are kept.</p>
            <button disabled={busy} onClick={() => void act(async () => {
              await update('team-delete', {});
              close();
            })}>Delete team and its assets</button>
          </details>
        </details>
      )}
    </section>
  );
}

export function ProjectTeamAccess({ project, epoch, refresh, act, busy }: Actions & { project: Project }) {
  const teams = useResource<{ teams: Team[] }>(endpoint('teams', { orgId: project.organizationId }), epoch);
  const grants = useResource<{ grants: TeamGrant[] }>(endpoint('team-grants', { projectId: project.id }), epoch);
  const available = teams.data?.teams.filter(team => !grants.data?.grants.some(grant => grant.teamId === team.id));
  const update = async (action: 'team-grant' | 'team-revoke', body: Record<string, unknown>) => {
    await post(action, { projectId: project.id, ...body });
    refresh();
  };
  return (
    <section className={s.card} aria-labelledby="connect-team-sharing">
      <h2 id="connect-team-sharing">Team sharing</h2>
      <p className={s.muted}>{project.canManage
        ? 'Give a team access, or let its leads manage access for other teams.'
        : 'Your team can grant and revoke access for other teams on this Project.'}</p>
      <p className={s.muted}>
        Team grants follow the roster managed by organization Owners and Admins.
        {' '}Revoking a team grant leaves other access in place.
      </p>
      {!project.canManage && project.visibility === 'organization' && (
        <p className={s.muted}>Every organization member can still open this Project while visibility is Organization.</p>
      )}
      {teams.error || grants.error ? <p role="alert">{errorMessage(teams.error ?? grants.error)}</p>
        : !teams.data || !grants.data ? <p role="status">Loading team access…</p>
        : <>
          {grants.data.grants.length ? (
            <ul className={s.rows}>
              {grants.data.grants.map(grant => (
                <li className={s.listRow} key={grant.teamId}>
                  <span className={s.memberIdentity}><strong>{grant.name}</strong><span className={s.badge}>{permissionLabel(grant.permission)}</span></span>
                  <div className={s.row}>
                    {project.canManage && (
                      <button disabled={busy} onClick={() => void act(() => update('team-grant', {
                        teamId: grant.teamId, permission: grant.permission === 'manage_sharing' ? 'access' : 'manage_sharing'
                      }))}>{grant.permission === 'manage_sharing' ? 'Limit to access' : 'Let leads manage sharing'}</button>
                    )}
                    {(project.canManage || grant.permission === 'access') && (
                      <button disabled={busy} aria-label={'Revoke team grant for ' + grant.name}
                        onClick={() => void act(() => update('team-revoke', { teamId: grant.teamId }))}>Revoke grant</button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className={s.muted}>No team grants yet.</p>}
          {Boolean(available?.length) ? (
            <form className={s.inline} onSubmit={(event) => submit(event, act, (form) => update('team-grant', {
              teamId: form.get('teamId'), permission: project.canManage ? form.get('permission') : 'access'
            }))}>
              <label>Team
                <select name="teamId" required>
                  {available?.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
                </select>
              </label>
              {project.canManage && (
                <label>Team permission
                  <select name="permission">
                    <option value="access">Access</option>
                    <option value="manage_sharing">Access and manage sharing</option>
                  </select>
                </label>
              )}
              <button className={s.primary} disabled={busy}>Share with team</button>
            </form>
          ) : teams.data.teams.length === 0 && <p className={s.muted}>Create a team in the organization’s Teams view to share with it.</p>}
        </>}
    </section>
  );
}
