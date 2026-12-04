'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { OrganizationPeople, ProjectAccess, VisibilityChoice } from './SharingAccess';
import { OrganizationTeams, ProjectTeamAccess } from './Teams';
import { ProjectAgentKeys } from './ProjectAgentKeys';
import { ProjectFiles } from './ProjectFiles';
import {
  CollaborationError,
  endpoint,
  errorMessage,
  label,
  locationFor,
  post,
  submit,
  useResource,
  type Act,
  type Invitation,
  type Organization,
  type Project,
  type Selection
} from './collaboration';
import s from './projects.module.css';

type Home = { accountId: string; organizations: Organization[]; invitations: Invitation[] };

function currentSelection(): Selection {
  const query = new URLSearchParams(window.location.search);
  return {
    org: query.get('org') || undefined,
    project: query.get('project') || undefined,
    file: query.get('file') || undefined,
    version: query.get('version') || undefined,
    workspace: query.get('workspace') || undefined,
    path: query.get('path') || undefined,
    kind: query.get('kind') || undefined,
    team: query.get('team') || undefined
  };
}

export function SharedProjects({ googleEnabled = false }: { googleEnabled?: boolean }) {
  const [selection, setSelection] = useState<Selection>({});
  const [epoch, setEpoch] = useState(0);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const page = useRef<HTMLDivElement>(null);
  const refresh = useCallback(() => setEpoch((n) => n + 1), []);
  useEffect(() => {
    const read = () => {
      setError('');
      setSelection(currentSelection());
    };
    const signIn = () => setSignedOut(true);
    read();
    window.addEventListener('popstate', read);
    window.addEventListener('focus', refresh);
    window.addEventListener('collaboration-sign-in', signIn);
    return () => {
      window.removeEventListener('popstate', read);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('collaboration-sign-in', signIn);
    };
  }, [refresh]);
  const navigate = (next: Selection) => {
    window.history.pushState(null, '', locationFor(next));
    setSelection(next);
    setError('');
    if (next.project !== selection.project || next.org !== selection.org) {
      page.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    }
  };
  const home = useResource<Home>(signedOut ? null : endpoint('home'), epoch);
  const picked = useResource<Project>(
    home.data && selection.project ? endpoint('project', { projectId: selection.project }) : null,
    epoch
  );
  // The authorized Project determines its organization even when a deep link omits it.
  const orgId = selection.project ? picked.data?.organizationId : (selection.org ?? home.data?.organizations[0]?.id);
  const organization = home.data?.organizations.find((o) => o.id === orgId);
  const act: Act = async (job) => {
    if (lock.current) return;
    setBusy(true);
    lock.current = true;
    setError('');
    try {
      await job();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof CollaborationError && [403, 404, 409].includes(e.status)) refresh();
    } finally {
      setBusy(false);
      lock.current = false;
    }
  };
  const signIn = signedOut || (home.error instanceof CollaborationError && home.error.status === 401);
  const returnTo = encodeURIComponent(
    typeof window === 'undefined' ? '/projects/' : '/projects/' + window.location.search
  );
  return (
    <div className={s.page} ref={page}>
      <header className={s.header}>
        <div>
          <a className={s.backLink} href="/connect/">‹ Your Zana</a>
          <h1>Shared Projects</h1>
        </div>
        {home.data && !signIn && <button className={s.refresh} onClick={refresh}>Refresh</button>}
      </header>
      <div className={s.stack}>
        {error && !signIn && (
          <p className={s.notice} role="alert">
            {error}
          </p>
        )}
        {signIn ? (
          <section className={s.card}>
            <h2>Sign in to your Connect account</h2>
            <p>Your organization invitations and shared Projects are linked to this account.</p>
            <div className={s.row}>
              {googleEnabled && (
                <a className="zcc-btn" href={'/api/auth/google/login/?returnTo=' + returnTo}>
                  Continue with Google
                </a>
              )}
              <a className="zcc-btn" href={'/api/auth/github/login/?returnTo=' + returnTo}>
                Sign in with GitHub
              </a>
            </div>
          </section>
        ) : home.error ? (
          <div role="alert">
            {errorMessage(home.error)} <button onClick={refresh}>Try again</button>
          </div>
        ) : !home.data ? (
          <p role="status">Loading shared Projects…</p>
        ) : (
          <div className={s.workspace}>
            <section className={s.organizationRail} aria-label="Organizations">
              {home.data.organizations.length > 0 && (
                <label className={s.organizationSelect}>
                  Organization
                  <select
                    aria-label="Organization"
                    disabled={busy}
                    value={organization?.id ?? ''}
                    onChange={(e) => navigate({ org: e.target.value })}
                  >
                    {!organization && <option value="">Select an organization</option>}
                    {home.data.organizations.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <details className={s.newOrganization} open={!home.data.organizations.length || undefined}>
                <summary>New organization</summary>
                <form
                  className={s.form}
                  onSubmit={(event) =>
                    submit(event, act, async (data) => {
                      const created = await post<Organization>('org-create', { name: data.get('name') });
                      refresh();
                      navigate({ org: created.id });
                    })
                  }
                >
                  <label>
                    Organization name
                    <input name="name" maxLength={80} required />
                  </label>
                  <button className={s.primary} disabled={busy}>Create organization</button>
                </form>
              </details>
            </section>
            <div className={s.workspaceMain}>
              {home.data.invitations.length > 0 && (
                <section className={s.card}>
                  <h2>Organization invitations</h2>
                  <ul className={s.rows}>
                    {home.data.invitations.map((i) => (
                      <li className={s.listRow} key={i.id}>
                        <span>
                          {i.organizationName} · {label(i.role)}
                        </span>
                        <div className={s.row}>
                          {[true, false].map((accept) => (
                            <button
                              disabled={busy}
                              key={String(accept)}
                              onClick={() =>
                                void act(async () => {
                                  await post('respond', { invitationId: i.id, accept });
                                  refresh();
                                })
                              }
                            >
                              {accept ? 'Accept' : 'Decline'}
                            </button>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {selection.project ? (
                picked.error ? (
                  <section className={s.card} role="alert">
                    <p>{errorMessage(picked.error)}</p>
                    <button onClick={() => navigate({ org: organization?.id })}>Back to Projects</button>
                  </section>
                ) : picked.data && organization ? (
                  <ProjectPane
                    accountId={home.data.accountId}
                    key={picked.data.id}
                    project={picked.data}
                    organization={organization}
                    selection={selection}
                    navigate={navigate}
                    epoch={epoch}
                    refresh={refresh}
                    act={act}
                    busy={busy}
                  />
                ) : (
                  <p role="status">Loading Project…</p>
                )
              ) : organization ? (
                <OrganizationPane
                  key={organization.id}
                  organization={organization}
                  accountId={home.data.accountId}
                  epoch={epoch}
                  refresh={refresh}
                  act={act}
                  busy={busy}
                  selection={selection}
                  navigate={navigate}
                  openProject={(id) => navigate({ org: organization.id, project: id })}
                />
              ) : (
                <section className={s.card}>
                  <h2>{selection.org ? 'This organization is unavailable.' : 'Join or create an organization'}</h2>
                  {!selection.org && <p className={s.muted}>Create an organization or accept an invitation to share Projects.</p>}
                </section>
              )}
            </div>
            <section className={s.accountRail}>
              <h2>Your Connect account ID</h2>
              <code>{home.data.accountId}</code>
              <p className={s.muted}>Share it to receive invitations.</p>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

type PaneProps = { epoch: number; refresh: () => void; act: Act; busy: boolean; organization: Organization };

function OrganizationPane({
  organization,
  accountId,
  epoch,
  act,
  busy,
  refresh,
  selection,
  navigate,
  openProject
}: PaneProps & { accountId: string; selection: Selection; navigate: (selection: Selection) => void; openProject: (id: string) => void }) {
  const org = organization.id;
  const view = selection.kind === 'people' || selection.kind === 'teams' ? selection.kind : 'projects';
  const projects = useResource<{ projects: Project[] }>(view === 'projects' ? endpoint('projects', { orgId: org }) : null, epoch);
  return (
    <div className={s.workspaceView}>
      <div className={s.viewHeader}>
        <div className={s.viewTitle}>
          <span className={s.organizationMark} aria-hidden="true">{Array.from(organization.name)[0]?.toUpperCase()}</span>
          <h2>{organization.name}</h2>
          <span className={s.badge}>{label(organization.role)}</span>
        </div>
        <div className={s.viewTabs} role="group" aria-label="Organization views">
          {(['projects', 'people', 'teams'] as const).map(tab => (
            <button key={tab} aria-pressed={view === tab} onClick={() => {
              if (tab !== view) navigate({ org, kind: tab === 'projects' ? undefined : tab });
            }}>
              {label(tab)}
            </button>
          ))}
        </div>
      </div>
      {view === 'teams' ? (
        <OrganizationTeams
          organization={organization}
          teamId={selection.team}
          selectTeam={team => navigate({ org, kind: 'teams', team })}
          openProject={project => navigate({
            org, project: project.id,
            kind: project.canManage || project.canManageSharing ? 'access' : undefined,
            team: selection.team
          })}
          openAssets={id => navigate({ org, project: id, team: selection.team })}
          {...{ epoch, refresh, act, busy }}
        />
      ) : view === 'people' ? (
        <OrganizationPeople
          organization={organization}
          accountId={accountId}
          epoch={epoch}
          refresh={refresh}
          act={act}
          busy={busy}
        />
      ) : (
        <section className={s.projectIndex} aria-label="Projects">
          {organization.role !== 'viewer' && (
            <details className={s.newProject}>
              <summary>New Project</summary>
              <form
                className={s.inline}
                onSubmit={(e) =>
                  submit(e, act, async (data) => {
                    const p = await post<Project>('project-create', {
                      orgId: organization.id,
                      name: data.get('name'),
                      visibility: data.get('visibility')
                    });
                    refresh();
                    openProject(p.id);
                  })
                }
              >
                <label>
                  Project name
                  <input maxLength={80} name="name" required />
                </label>
                <VisibilityChoice />
                <button className={s.primary} disabled={busy}>
                  Create Project
                </button>
              </form>
            </details>
          )}
          {projects.error ? (
            <p role="alert">{errorMessage(projects.error)}</p>
          ) : !projects.data ? (
            <p role="status">Loading Projects…</p>
          ) : projects.data.projects.length ? (
            <>
              <div className={s.projectColumns} aria-hidden="true">
                <span>Project</span>
                <span>Visibility</span>
              </div>
              <ul className={s.rows}>
                {projects.data.projects.map((p) => (
                  <li className={s.projectRow} key={p.id}>
                    <button className={s.projectLink} onClick={() => openProject(p.id)}>
                      <span className={s.folderMark} aria-hidden="true" />
                      <span>{p.name}</span>
                    </button>
                    <small className={s.badge}>{label(p.visibility)}</small>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className={s.muted}>No shared Projects yet.</p>
          )}
        </section>
      )}
    </div>
  );
}

function ProjectPane({
  accountId,
  project,
  organization,
  selection,
  navigate,
  epoch,
  refresh,
  act,
  busy
}: PaneProps & {
  accountId: string;
  project: Project;
  selection: Selection;
  navigate: (selection: Selection) => void;
}) {
  const [access, setAccess] = useState(selection.kind === 'access');
  const canShare = project.canManage || project.canManageSharing === true;
  const showingAccess = access && canShare;
  const originTeam = project.assetTeam?.id ?? selection.team;
  return (
    <div className={s.workspaceView}>
      <div className={s.viewHeader}>
        <button className={`${s.link} ${s.viewBack}`} onClick={() => navigate({
          org: organization.id, ...(originTeam ? { kind: 'teams', team: originTeam } : {})
        })}>
          ‹ {project.assetTeam?.name ?? organization.name}
        </button>
        <div className={s.viewTitle}>
          <h2>{project.name}</h2>
          <span className={s.badge}>{project.assetTeam ? 'Team only' : project.visibility === 'private' ? 'Private Project' : 'Organization-visible Project'}</span>
        </div>
        <div className={s.viewTabs} role="group" aria-label="Project views">
          <button aria-pressed={!showingAccess} onClick={() => setAccess(false)}>
            Files
          </button>
          {canShare && (
            <button aria-pressed={showingAccess} onClick={() => setAccess(true)}>
              Project access
            </button>
          )}
        </div>
      </div>
      {showingAccess ? (
        <>
          {project.canManage && <ProjectAccess accountId={accountId} project={project} epoch={epoch} refresh={refresh} act={act} busy={busy} />}
          <ProjectTeamAccess project={project} {...{ epoch, refresh, act, busy }} />
          {project.canManage && <ProjectAgentKeys projectId={project.id} act={act} busy={busy} />}
        </>
      ) : (
        <ProjectFiles
          project={project}
          selection={selection}
          navigate={navigate}
          epoch={epoch}
          refresh={refresh}
          act={act}
          busy={busy}
        />
      )}
    </div>
  );
}
