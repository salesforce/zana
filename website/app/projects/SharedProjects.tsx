'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { OrganizationPeople, ProjectAccess, VisibilityChoice } from './SharingAccess';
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
    kind: query.get('kind') || undefined
  };
}

export function SharedProjects({ googleEnabled = false }: { googleEnabled?: boolean }) {
  const [selection, setSelection] = useState<Selection>({});
  const [epoch, setEpoch] = useState(0);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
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
    <div className={s.page}>
      <header className={s.header}>
        <h1>Shared Projects</h1>
        {home.data && !signIn && (
          <div className={s.row}>
            {home.data.organizations.length > 0 && (
              <label>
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
            <button onClick={refresh}>Refresh</button>
          </div>
        )}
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
          <>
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
            ) : (
              <>
                {organization ? (
                  <OrganizationPane
                    key={organization.id}
                    organization={organization}
                    accountId={home.data.accountId}
                    epoch={epoch}
                    refresh={refresh}
                    act={act}
                    busy={busy}
                    openProject={(id) => navigate({ org: organization.id, project: id })}
                  />
                ) : (
                  <p>
                    {selection.org
                      ? 'This organization is unavailable.'
                      : 'Create an organization or accept an invitation to share Projects.'}
                  </p>
                )}
                <details className={s.card} open={!home.data.organizations.length || undefined}>
                  <summary>New organization</summary>
                  <form
                    className={s.inline}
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
                    <button disabled={busy}>Create organization</button>
                  </form>
                </details>
                <p className={s.muted}>
                  Your Connect account ID · <code>{home.data.accountId}</code>
                </p>
              </>
            )}
          </>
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
  openProject
}: PaneProps & { accountId: string; openProject: (id: string) => void }) {
  const [people, setPeople] = useState(false);
  const projects = useResource<{ projects: Project[] }>(endpoint('projects', { orgId: organization.id }), epoch);
  return (
    <>
      <div className={s.row}>
        <h2>{organization.name}</h2>
        <span className={s.muted}>{label(organization.role)}</span>
      </div>
      <div className={s.tabs}>
        <button aria-pressed={!people} onClick={() => setPeople(false)}>
          Projects
        </button>
        <button aria-pressed={people} onClick={() => setPeople(true)}>
          People
        </button>
      </div>
      {people ? (
        <OrganizationPeople
          organization={organization}
          accountId={accountId}
          epoch={epoch}
          refresh={refresh}
          act={act}
          busy={busy}
        />
      ) : (
        <section className={s.card}>
          <h2>Projects</h2>
          {projects.error ? (
            <p role="alert">{errorMessage(projects.error)}</p>
          ) : !projects.data ? (
            <p role="status">Loading Projects…</p>
          ) : projects.data.projects.length ? (
            <ul className={s.rows}>
              {projects.data.projects.map((p) => (
                <li className={s.listRow} key={p.id}>
                  <button className={s.link} onClick={() => openProject(p.id)}>
                    {p.name}
                  </button>
                  <small>{label(p.visibility)}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p>No shared Projects yet.</p>
          )}
          {organization.role !== 'viewer' && (
            <details>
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
        </section>
      )}
    </>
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
  return (
    <>
      <div>
        <button className={s.link} onClick={() => navigate({ org: organization.id })}>
          ‹ {organization.name}
        </button>
        <h2>{project.name}</h2>
        <p className={s.muted}>{project.visibility === 'private' ? 'Private' : 'Organization-visible'} Project</p>
      </div>
      <div className={s.tabs}>
        <button aria-pressed={!access} onClick={() => setAccess(false)}>
          Files
        </button>
        {project.canManage && (
          <button aria-pressed={access} onClick={() => setAccess(true)}>
            Project access
          </button>
        )}
      </div>
      {access && project.canManage ? (
        <>
          <ProjectAccess accountId={accountId} project={project} epoch={epoch} refresh={refresh} act={act} busy={busy} />
          <ProjectAgentKeys projectId={project.id} act={act} busy={busy} />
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
    </>
  );
}
