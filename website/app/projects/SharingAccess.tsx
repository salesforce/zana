'use client';

import { useState } from 'react';
import {
  CollaborationError,
  endpoint,
  errorMessage,
  label,
  post,
  roles,
  submit,
  useResource,
  type Act,
  type Member,
  type Organization,
  type Project,
  type Role
} from './collaboration';
import s from './projects.module.css';

type Actions = { epoch: number; refresh: () => void; act: Act; busy: boolean };
type Pending = { id: string; userId: string; role: Role; expiresAt: number };

function RoleChoice({ initial, owner, name }: { initial: Role; owner: boolean; name: string }) {
  return (
    <label>
      {name}
      <select aria-label={name} name="role" defaultValue={initial}>
        {roles
          .filter((r) => owner || r !== 'owner')
          .map((r) => (
            <option value={r} key={r}>
              {label(r)}
            </option>
          ))}
      </select>
    </label>
  );
}

export function OrganizationPeople({
  organization,
  accountId,
  epoch,
  refresh,
  act,
  busy
}: Actions & { organization: Organization; accountId: string }) {
  const [needsSuccessor, setNeedsSuccessor] = useState('');
  const [successor, setSuccessor] = useState('');
  const orgId = organization.id;
  const owner = organization.role === 'owner';
  const manager = owner || organization.role === 'admin';
  const members = useResource<{ members: Member[] }>(endpoint('members', { orgId }), epoch);
  const pending = useResource<{ invitations: Pending[] }>(manager ? endpoint('pending', { orgId }) : null, epoch);
  const lastOwner = members.data?.members.filter((m) => m.role === 'owner').length === 1;
  const update = async (action: string, data: Record<string, unknown>) => {
    const handoff = (action === 'role' || action === 'member-remove') && data.userId === needsSuccessor && successor;
    try {
      await post(action, { orgId, ...data, ...(handoff ? { successorId: successor } : {}) });
      setNeedsSuccessor('');
      setSuccessor('');
      refresh();
    } catch (e) {
      if (e instanceof CollaborationError && e.code === 'project_successor_required' && data.userId === accountId) {
        setNeedsSuccessor(String(data.userId));
        setSuccessor('');
      }
      throw e;
    }
  };
  return (
    <div className={s.people}>
      <section className={s.members}>
        <h2>Organization members</h2>
        {members.error ? (
          <p role="alert">{errorMessage(members.error)}</p>
        ) : !members.data ? (
          <p role="status">Loading members…</p>
        ) : (
          <ul className={s.rows}>
            {members.data.members.map((m) => (
              <li className={`${s.listRow} ${s.memberRow}`} key={m.id}>
                <span className={s.memberIdentity}>
                  <span className={s.memberMark} aria-hidden="true">{Array.from(m.name)[0]?.toUpperCase()}</span>
                  <strong>{m.name}{m.id === accountId && ' (you)'}</strong>
                  <span className={s.badge}>{label(m.role)}</span>
                </span>
                {manager && (m.role !== 'owner' || (owner && !lastOwner)) && (
                  <details>
                    <summary aria-label={'Manage ' + m.name}>Manage</summary>
                    <div className={s.stack}>
                      {needsSuccessor === m.id && (
                        <label>
                          Private Project successor
                          <span>
                            The selected member will gain access to the files in this member’s otherwise unmanaged
                            private Projects.
                          </span>
                          <select
                            aria-label="Private Project successor"
                            value={successor}
                            onChange={(e) => setSuccessor(e.target.value)}
                          >
                            <option value="">Choose a successor</option>
                            {members.data?.members
                              .filter((other) => other.id !== m.id && other.role !== 'viewer')
                              .map((other) => (
                                <option key={other.id} value={other.id}>
                                  {other.name}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}
                      <form
                        key={m.role}
                        className={s.inline}
                        onSubmit={(e) =>
                          submit(e, act, (data) => update('role', { userId: m.id, role: data.get('role') }))
                        }
                      >
                        <RoleChoice owner={owner} initial={m.role} name={'Role for ' + m.name} />
                        <button disabled={busy}>Save role</button>
                      </form>
                      <button disabled={busy} onClick={() => void act(() => update('member-remove', { userId: m.id }))}>
                        Remove {m.name} from organization
                      </button>
                    </div>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {manager && (
        <section className={`${s.card} ${s.invitePanel}`}>
          <h2>Invite a teammate</h2>
          <p className={s.muted}>
            They can find their account ID on their Shared Projects page. Their invitation appears there when they sign
            in.
          </p>
          <form
            className={s.form}
            onSubmit={(e) =>
              submit(e, act, (data) => update('invite', { userId: data.get('userId'), role: data.get('role') }))
            }
          >
            <label>
              Connect account ID
              <input required name="userId" maxLength={128} />
            </label>
            <RoleChoice initial="viewer" owner={owner} name="Invitation role" />
            <button className={s.primary} disabled={busy}>
              Send invitation
            </button>
          </form>
          <details>
            <summary>What each role can do</summary>
            <ul>
              <li>Viewers read files in accessible Projects.</li>
              <li>Operators can also create Projects, publish versions, and leave review comments.</li>
              <li>Admins manage non-Owner memberships, teams, and access to organization-visible Projects. They can administer private Projects shared with them individually.</li>
              <li>Owners can also appoint or remove other owners.</li>
            </ul>
          </details>
          {pending.error && <p role="alert">{errorMessage(pending.error)}</p>}
          {Boolean(pending.data?.invitations.length) && (
            <>
              <h3>Pending invitations</h3>
              <ul className={s.rows}>
                {pending.data?.invitations.map((i) => (
                  <li className={s.listRow} key={i.id}>
                    <span>
                      {i.userId} · {label(i.role)} · Expires {new Date(i.expiresAt).toLocaleDateString()}
                    </span>
                    {(owner || i.role !== 'owner') && (
                      <button
                        disabled={busy}
                        onClick={() => void act(() => update('cancel-invite', { invitationId: i.id }))}
                      >
                        Cancel invitation
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </div>
  );
}

export function VisibilityChoice({ initial = 'private' }: { initial?: Project['visibility'] }) {
  return (
    <label>
      Visibility
      <select name="visibility" defaultValue={initial} aria-label="Visibility">
        <option value="private">Private · selected people and teams</option>
        <option value="organization">Organization · all members</option>
      </select>
    </label>
  );
}

export function ProjectAccess({
  project,
  accountId,
  epoch,
  refresh,
  act,
  busy
}: Actions & { project: Project; accountId: string }) {
  const grants = useResource<{ grants: { userId: string }[] }>(endpoint('grants', { projectId: project.id }), epoch);
  const people = useResource<{ members: Member[] }>(endpoint('members', { orgId: project.organizationId }), epoch);
  const available = people.data?.members.filter((m) => !grants.data?.grants.some((g) => g.userId === m.id));
  const update = async (action: string, body: Record<string, unknown>) => {
    await post(action, { projectId: project.id, ...body });
    refresh();
  };
  return (
    <section className={s.card}>
      <h2>Project access</h2>
      <form
        className={s.inline}
        key={project.visibility}
        onSubmit={(e) => submit(e, act, (data) => update('visibility', { visibility: data.get('visibility') }))}
      >
        <VisibilityChoice initial={project.visibility} />
        <button disabled={busy}>Save visibility</button>
      </form>
      <p className={s.muted}>
        {project.visibility === 'organization'
          ? 'Every organization member can open these files. Individual and team grants also apply if you make the Project private.'
          : 'Share with individual members, teams, or both. A person keeps access through any remaining grant. Their organization role determines whether they can publish changes.'}
      </p>
      {grants.error || people.error ? (
        <p role="alert">{errorMessage(grants.error ?? people.error)}</p>
      ) : !grants.data || !people.data ? (
        <p role="status">Loading Project access…</p>
      ) : (
        <>
          <h3>Named members</h3>
          {project.visibility === 'private' && (
            <p className={s.muted}>An individual grant also lets an organization Owner or Admin manage this private Project.</p>
          )}
          <ul className={s.rows}>
            {grants.data.grants.map((g) => {
              const name = people.data?.members.find((m) => m.id === g.userId)?.name ?? g.userId;
              return (
                <li className={s.listRow} key={g.userId}>
                  <span>
                    {name}
                    {g.userId === accountId && ' (you)'}
                  </span>
                  {g.userId !== accountId && (
                    <button disabled={busy} onClick={() => void act(() => update('revoke', { userId: g.userId }))}>
                      Revoke grant for {name}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {available?.length ? (
            <form
              className={s.inline}
              onSubmit={(e) => submit(e, act, (data) => update('grant', { userId: data.get('userId') }))}
            >
              <label>
                Organization member
                <select name="userId" aria-label="Organization member" required>
                  {available.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} · {label(m.role)}
                    </option>
                  ))}
                </select>
              </label>
              <button className={s.primary} disabled={busy}>
                Grant Project access
              </button>
            </form>
          ) : (
            <p className={s.muted}>Every current member has a named grant.</p>
          )}
        </>
      )}
    </section>
  );
}
