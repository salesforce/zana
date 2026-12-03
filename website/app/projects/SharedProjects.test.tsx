// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SharedProjects } from './SharedProjects';
import { CollaborationError, endpoint, locationFor } from './collaboration';

vi.mock('./ServerFiles', () => ({
  default: ({ projectId }: { projectId: string }) => <p>Server files for {projectId}</p>
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState({}, '', '/');
});

const org = { id: 'studio', name: 'Northstar', role: 'owner' };
const project = {
  id: 'release',
  name: 'Release review',
  organizationId: 'studio',
  visibility: 'private',
  canManage: true,
  canWrite: true
};
const file = {
  id: 'notes',
  path: 'docs/release.md',
  version: 2,
  latestVersion: 2,
  versions: [2, 1],
  updatedAt: 1,
  byteCount: 10,
  comments: [],
  previewUrl: 'https://preview.example.org'
};

function setup(
  overrides: Record<string, (body: Record<string, any>, query: URLSearchParams) => unknown> = {},
  url = '/projects/'
) {
  const state = {
    home: { accountId: 'me', organizations: [org], invitations: [] },
    projects: { projects: [project] },
    project,
    files: { directory: '', folders: [{ name: 'docs', path: 'docs' }], files: [] },
    file,
    members: {
      members: [
        { id: 'me', name: 'Jamie', role: 'owner' },
        { id: 'friend', name: 'Alex', role: 'operator' }
      ]
    },
    grants: { grants: [{ userId: 'me' }] },
    teams: { teams: [] },
    'team-grants': { grants: [] },
    pending: { invitations: [] }
  };
  const requests: { action: string; body: Record<string, any>; query: URLSearchParams }[] = [];
  const fetcher = vi.fn(async (path: string, options: RequestInit) => {
    const u = new URL(path, 'https://example.org');
    const action = u.pathname.split('/').filter(Boolean).at(-1)!;
    const body = options.body ? JSON.parse(String(options.body)) : {};
    requests.push({ action, body, query: u.searchParams });
    const data = overrides[action]
      ? overrides[action](body, u.searchParams)
      : (state[action as keyof typeof state] ?? {});
    return data instanceof Response ? data : Response.json(data);
  });
  vi.stubGlobal('fetch', fetcher);
  window.history.replaceState({}, '', url);
  render(<SharedProjects googleEnabled />);
  return { requests, fetcher, state };
}
const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name, exact: true }));
const changed = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
const details = (name: string) => fireEvent.click(screen.getByText(name, { selector: 'summary' }));

it('creates a team, manages its roster and deletes it through the organization view', async () => {
  let teams: { id: string; name: string; memberCount: number }[] = [];
  let members: { id: string; name: string; role: string }[] = [];
  const { requests } = setup({
    teams: () => ({ teams }),
    team: () => ({ ...teams[0], members, projects: [] }),
    'team-create': body => {
      const team = { id: 'release-team', name: body.name, memberCount: 0 };
      teams = [team];
      return team;
    },
    'team-member-set': body => {
      members = [{ id: body.userId, name: 'Alex', role: body.role }];
      teams[0].memberCount = 1;
      return members[0];
    },
    'team-member-remove': () => { members = []; teams[0].memberCount = 0; return {}; },
    'team-rename': body => { teams[0].name = body.name; return teams[0]; },
    'team-delete': () => { teams = []; return { deleted: true }; }
  });
  await click('Teams');
  await screen.findByText('No teams yet.');
  details('New team');
  changed('Team name', 'Release');
  await click('Create team');
  const team = await screen.findByRole('region', { name: 'Release', exact: true });
  const memberToAdd = await within(team).findByRole('combobox', { name: 'Add an organization member' });
  fireEvent.change(memberToAdd, { target: { value: 'friend' } });
  await click('Add member');
  await click('Make Alex a team lead');
  await within(team).findByText('Lead');
  await click('Remove Alex from team');
  await within(team).findByText('No team members yet.');
  details('Team settings');
  fireEvent.change(within(team).getByLabelText('Team name'), { target: { value: 'Release engineering' } });
  await click('Save name');
  await screen.findByRole('region', { name: 'Release engineering', exact: true });
  details('Delete team');
  await click('Delete team and its assets');
  await screen.findByText('No teams yet.');
  expect(location.search).toBe('?org=studio&kind=teams');
  expect(requests.find(r => r.action === 'team-delete')?.body).toEqual({ orgId: 'studio', teamId: 'release-team' });
});

it.each([null, 'team-assets'])('opens team assets from the roster and returns to the same team (%s)', async assetProjectId => {
  const team = { id: 'release-team', name: 'Release', memberCount: 1 };
  const { requests } = setup({
    teams: () => ({ teams: [team] }),
    team: () => ({ ...team, members: [], projects: [], assets: { projectId: assetProjectId } }),
    'team-assets-open': () => ({ id: 'team-assets' }),
    project: () => ({
      ...project, id: 'team-assets', name: 'Release assets', canManage: false, assetTeam: { id: team.id, name: team.name }
    })
  }, '/projects/?org=studio&kind=teams&team=release-team');
  await click('Assets');
  await screen.findByRole('heading', { name: 'Release assets' });
  await screen.findByRole('heading', { name: 'Team files' });
  expect(screen.getByText('Team only')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Project access' })).toBeNull();
  expect(screen.queryByText(/Server files for/)).toBeNull();
  expect(requests.find(r => r.action === 'team-assets-open')?.body).toEqual(
    assetProjectId ? undefined : { orgId: 'studio', teamId: team.id }
  );
  await click('‹ Release');
  await screen.findByRole('region', { name: 'Release' });
  expect(location.search).toBe('?org=studio&kind=teams&team=release-team');
});

it.each(['private', 'organization'] as const)('lets a delegated team lead share basic access for a %s Project', async visibility => {
  type Grant = { teamId: string; name: string; permission: string };
  let grants: Grant[] = [{ teamId: 'lead', name: 'Release', permission: 'manage_sharing' }];
  const { requests } = setup({
    project: () => ({ ...project, visibility, canManage: false, canManageSharing: true }),
    teams: () => ({ teams: [{ id: 'lead', name: 'Release' }, { id: 'readers', name: 'Reviewers' }] }),
    'team-grants': () => ({ grants }),
    'team-grant': body => {
      grants = [...grants, { teamId: body.teamId, name: 'Reviewers', permission: body.permission }];
      return {};
    },
    'team-revoke': body => { grants = grants.filter(grant => grant.teamId !== body.teamId); return {}; }
  }, '/projects/?org=studio&project=release&kind=access');
  const sharing = await screen.findByRole('region', { name: 'Team sharing' });
  await within(sharing).findByRole('combobox', { name: 'Team', exact: true });
  expect(Boolean(within(sharing).queryByText(/Every organization member can still open/))).toBe(visibility === 'organization');
  expect(screen.queryByRole('button', { name: 'Save visibility' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Revoke team grant for Release' })).toBeNull();
  expect(screen.queryByLabelText('Team permission')).toBeNull();
  await click('Share with team');
  await click('Revoke team grant for Reviewers');
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Revoke team grant for Reviewers' })).toBeNull());
  expect(requests.find(r => r.action === 'team-grant')?.body).toEqual({ projectId: 'release', teamId: 'readers', permission: 'access' });
  expect(requests.some(r => r.action === 'agent-keys' || r.action === 'grants')).toBe(false);
});

it('lets a Project manager change an existing team grant and choose a permission for a new grant', async () => {
  let permission = 'manage_sharing';
  const { requests } = setup({
    teams: () => ({ teams: [{ id: 'lead', name: 'Release' }, { id: 'review', name: 'Reviewers' }] }),
    'team-grants': () => ({ grants: [{ teamId: 'lead', name: 'Release', permission }] }),
    'team-grant': body => { if (body.teamId === 'lead') permission = body.permission; return {}; }
  }, '/projects/?project=release&kind=access');
  await screen.findByText('An individual grant also lets an organization Owner or Admin manage this private Project.');
  await click('Limit to access');
  await click('Let leads manage sharing');
  await screen.findByRole('button', { name: 'Limit to access' });
  changed('Team permission', 'manage_sharing');
  await click('Share with team');
  await waitFor(() => expect(requests.filter(r => r.action === 'team-grant').map(r => r.body)).toEqual([
    { projectId: 'release', teamId: 'lead', permission: 'access' },
    { projectId: 'release', teamId: 'lead', permission: 'manage_sharing' },
    { projectId: 'release', teamId: 'review', permission: 'manage_sharing' }
  ]));
});

it('lets a manager issue a scoped key, hide its secret and revoke it', async () => {
  const key = { id: 'key1', name: 'Account analyst', scope: 'read', expiresAt: Date.now() + 86400_000 };
  let issued = false;
  const { requests } = setup({
    'agent-keys': () => ({ keys: issued ? [key] : [] }),
    'agent-key-create': () => { issued = true; return { ...key, token: 'once-only' }; },
    'agent-key-revoke': () => { issued = false; return { revoked: true }; }
  }, '/projects/?org=studio&project=release&kind=access');
  await screen.findByLabelText('Agent name');
  changed('Agent name', key.name);
  expect((screen.getByLabelText('File permissions') as HTMLSelectElement).value).toBe('read');
  await click('Create agent key');
  expect((await screen.findByLabelText('Key for Account analyst') as HTMLInputElement).value).toBe('once-only');
  expect(requests.find(r => r.action === 'agent-key-create')?.body).toEqual({ projectId: 'release', name: key.name, scope: 'read' });
  await click('Hide key');
  expect(screen.queryByDisplayValue('once-only')).toBeNull();
  await click('Revoke key for Account analyst');
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Revoke key for Account analyst' })).toBeNull());
  expect(requests.find(r => r.action === 'agent-key-revoke')?.body).toEqual({ projectId: 'release', keyId: 'key1' });
});

it('returns the visitor to a specific file after sign-in and surfaces temporary connection errors', async () => {
  const failure = vi
    .fn()
    .mockReturnValueOnce(new Response(null, { status: 503 }))
    .mockReturnValue(new Response(null, { status: 401 }));
  setup({ home: failure }, '/projects/?project=release&file=notes&version=1');
  await screen.findByRole('alert');
  await click('Try again');
  for (const name of ['Continue with Google', 'Sign in with GitHub'])
    expect((await screen.findByRole('link', { name })).getAttribute('href')).toContain(
      encodeURIComponent('/projects/?project=release&file=notes&version=1')
    );
});

it('answers named invitations and creates an organization when the account has none', async () => {
  let invitations = [
    { id: 'accept', organizationName: 'Acme', role: 'viewer' },
    { id: 'decline', organizationName: 'Lab', role: 'operator' }
  ];
  let organizations: (typeof org)[] = [];
  const { requests } = setup({
    home: () => ({ accountId: 'me', organizations, invitations }),
    respond: (body) => {
      invitations = invitations.filter((i) => i.id !== body.invitationId);
      return {};
    },
    'org-create': (body) => {
      organizations = [{ ...org, name: body.name }];
      return organizations[0];
    }
  });
  fireEvent.click(
    within((await screen.findByText('Lab · Operator')).closest('li')!).getByRole('button', { name: 'Decline' })
  );
  await waitFor(() => expect(screen.queryByText('Lab · Operator')).toBeNull());
  await click('Accept');
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Organization invitations' })).toBeNull());
  changed('Organization name', 'New studio');
  await click('Create organization');
  await screen.findByRole('heading', { name: 'New studio' });
  expect(requests.filter((r) => r.action === 'respond').map((r) => r.body)).toEqual([
    { invitationId: 'decline', accept: false },
    { invitationId: 'accept', accept: true }
  ]);
  expect(location.search).toContain('org=studio');
});

it('creates a private Project, switches organizations, and restores a previous selection', async () => {
  const second = { ...org, id: 'two', name: 'Research', role: 'viewer' };
  const { requests } = setup({
    home: () => ({ accountId: 'me', organizations: [org, second], invitations: [] }),
    'project-create': () => project,
    projects: (_b, q) => ({ projects: q.get('orgId') === 'two' ? [] : [project] })
  });
  await screen.findByText('Release review');
  details('New Project');
  changed('Project name', 'Release review');
  await click('Create Project');
  await screen.findByText('Server files for release');
  expect(requests.find((r) => r.action === 'project-create')?.body).toEqual({
    orgId: 'studio',
    name: 'Release review',
    visibility: 'private'
  });
  changed('Organization', 'two');
  await screen.findByText('No shared Projects yet.');
  expect(screen.queryByText('New Project')).toBeNull();
  window.history.replaceState({}, '', '/projects/?org=studio&project=release');
  fireEvent(window, new PopStateEvent('popstate'));
  await screen.findByText('Server files for release');
});

it('keeps invitations and role management tied to an organization and hands off private projects explicitly', async () => {
  let invited = false;
  let promoted = false;
  let removed = false;
  const { requests } = setup({
    home: () => ({ accountId: 'friend', organizations: [{ ...org, role: 'admin' }], invitations: [] }),
    pending: () => ({ invitations: invited ? [{ id: 'request', userId: 'pat', role: 'viewer', expiresAt: 500 }] : [] }),
    members: () => ({
      members: [
        { id: 'me', name: 'Jamie', role: 'owner' },
        ...(!removed ? [{ id: 'friend', name: 'Alex', role: promoted ? 'admin' : 'operator' }] : [])
      ]
    }),
    invite: () => {
      invited = true;
      return {};
    },
    'cancel-invite': () => {
      invited = false;
      return {};
    },
    role: () => {
      promoted = true;
      return {};
    },
    'member-remove': (b) => {
      if (!b.successorId) return Response.json({ error: 'project_successor_required' }, { status: 409 });
      removed = true;
      return {};
    }
  });
  await click('People');
  const jamie = (await screen.findByText('Jamie', { exact: true })).closest('li')!;
  expect(within(jamie).getByText('Owner')).toBeTruthy();
  changed('Connect account ID', 'pat');
  await click('Send invitation');
  await screen.findByText(/pat · Viewer · Expires/);
  await click('Cancel invitation');
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Pending invitations' })).toBeNull());
  const alex = screen.getByText('Alex (you)').closest('li')!;
  fireEvent.click(within(alex).getByLabelText('Manage Alex'));
  changed('Role for Alex', 'admin');
  await click('Save role');
  await within(alex).findByText('Admin');
  await click('Remove Alex from organization');
  await screen.findByRole('alert');
  changed('Private Project successor', 'me');
  await click('Remove Alex from organization');
  await waitFor(() => expect(screen.queryByText('Alex (you)')).toBeNull());
  expect(requests.filter((r) => r.action === 'member-remove').map((r) => r.body.successorId)).toEqual([
    undefined,
    'me'
  ]);
});

it('grants and revokes named access and changes visibility independently', async () => {
  let named = false;
  let visibility = 'private';
  const { requests } = setup(
    {
      project: () => ({ ...project, visibility }),
      grants: () => ({ grants: named ? [{ userId: 'me' }, { userId: 'friend' }] : [{ userId: 'me' }] }),
      grant: () => {
        named = true;
        return {};
      },
      revoke: () => {
        named = false;
        return {};
      },
      visibility: (b) => {
        visibility = b.visibility;
        return {};
      }
    },
    '/projects/?project=release'
  );
  await click('Project access');
  await screen.findByLabelText('Organization member');
  await click('Grant Project access');
  await click('Revoke grant for Alex');
  await screen.findByLabelText('Organization member');
  changed('Visibility', 'organization');
  await click('Save visibility');
  await screen.findByText('Organization-visible Project');
  expect(requests.filter((r) => ['grant', 'revoke', 'visibility'].includes(r.action)).map((r) => r.body)).toEqual([
    { projectId: 'release', userId: 'friend' },
    { projectId: 'release', userId: 'friend' },
    { projectId: 'release', visibility: 'organization' }
  ]);
});

it('browses a folder, pins a revision, reviews escaped source and copies a revision link', async () => {
  let comment = '';
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) }
  });
  const { requests } = setup(
    {
      files: (_b, q) =>
        q.get('directory') === 'docs'
          ? { directory: 'docs', folders: [], files: [file] }
          : { directory: '', folders: [{ name: 'docs', path: 'docs' }], files: [] },
      file: (_b, q) => ({
        ...file,
        version: Number(q.get('version') || 2),
        comments: comment ? [{ id: 'c', body: comment, authorId: 'me', createdAt: 1 }] : []
      }),
      download: () => new Response('<b>source</b>'),
      comment: (b) => {
        comment = b.body;
        return {};
      }
    },
    '/projects/?project=release'
  );
  await click('Open folder docs');
  await click('release.md');
  await screen.findByRole('heading', { name: 'docs/release.md' });
  changed('Version', '1');
  await screen.findByRole('heading', { name: 'Review comments · v1' });
  await click('Preview text');
  expect((await screen.findByText('<b>source</b>')).tagName).toBe('PRE');
  await click('Hide text');
  await click('Copy version link');
  await screen.findByRole('button', { name: 'Version link copied' });
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
    expect.stringContaining('/projects/?project=release&file=notes&version=1')
  );
  expect(screen.getByRole('link', { name: 'Download file' }).getAttribute('href')).toContain('version=1');
  expect(screen.getByRole('link', { name: /Open running preview/ }).getAttribute('href')).toBe(
    'https://preview.example.org'
  );
  changed('Comment on v1', 'Reviewed this revision');
  await click('Post comment');
  await screen.findByText('Reviewed this revision');
  expect(requests.find((r) => r.action === 'comment')?.body).toEqual({
    projectId: 'release',
    fileId: 'notes',
    version: 1,
    body: 'Reviewed this revision'
  });
  await click('Root');
  await screen.findByText('Choose a file to open its versions and review comments.');
});

it('publishes a binary file at a relative path, revises with optimistic concurrency, and removes its versions', async () => {
  let version = 0;
  const { requests } = setup(
    {
      files: () => ({ directory: '', folders: [], files: [] }),
      publish: (b) => {
        version++;
        return { ...file, path: b.path, version };
      },
      file: () => ({
        ...file,
        path: 'server.zip',
        version,
        latestVersion: version,
        versions: Array.from({ length: version }, (_, i) => i + 1)
      })
    },
    '/projects/?project=release'
  );
  await screen.findByText('No files have been published here.');
  details('Upload a file');
  const upload = (container: HTMLElement) => {
    const input = within(container).getByLabelText(/Local file/) as HTMLInputElement;
    const chosen = new File(['source'], 'server.zip');
    // JSDOM FormData tracks the input's internal file list, so set the submitted control at the FormData boundary.
    const read = FormData.prototype.get;
    const spy = vi.spyOn(FormData.prototype, 'get').mockImplementation(function (this: FormData, name: string) {
      return name === 'file' ? chosen : read.call(this, name);
    });
    fireEvent.change(input, { target: { files: [chosen] } });
    return spy;
  };
  const form = screen.getByText('Upload a file', { selector: 'summary' }).parentElement!;
  let spy = upload(form);
  fireEvent.submit(form.querySelector('form')!);
  await screen.findByRole('heading', { name: 'server.zip' });
  spy.mockRestore();
  details('Publish a new version');
  const revision = screen.getByText('Publish a new version', { selector: 'summary' }).parentElement!;
  spy = upload(revision);
  fireEvent.submit(revision.querySelector('form')!);
  await screen.findByRole('heading', { name: 'Review comments · v2' });
  spy.mockRestore();
  expect(requests.filter((r) => r.action === 'publish').map((r) => r.body)).toEqual([
    { projectId: 'release', path: 'server.zip', contentBase64: 'c291cmNl', expectedVersion: 0 },
    {
      projectId: 'release',
      path: 'server.zip',
      contentBase64: 'c291cmNl',
      expectedVersion: 1,
      fileId: 'notes',
      previewUrl: 'https://preview.example.org'
    }
  ]);
  details('Remove file');
  await click('Delete all versions');
  await screen.findByRole('heading', { name: 'File review' });
  expect(requests.find((r) => r.action === 'remove')?.body.expectedVersion).toBe(2);
});

it('uses server upload limits, shows transfer progress, and lets a writer cancel and retry', async () => {
  const uploads = await import('./project-file-upload');
  const send = vi.spyOn(uploads, 'publishLargeFile');
  send.mockImplementationOnce(async (_file, _publication, attempt, signal, progress) => {
    attempt.uploadId = 'pending';
    progress({ phase: 'uploading', percent: 38 });
    await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    throw new Error('unexpected transfer completion');
  });
  send.mockRejectedValueOnce(new Error('The transfer was interrupted. Check your connection and retry.'));
  send.mockResolvedValueOnce({ ...file, version: 1 });
  const { requests } = setup({
    files: () => ({ files: [], folders: [], directory: '',
      uploadLimits: { inlineBytes: 2, maxFileBytes: 64 * 1024 * 1024, maxProjectBytes: 1024 ** 3, directUpload: true }
    })
  }, '/projects/?project=release');
  const chosen = new File(['large file'], 'build.zip');
  const get = FormData.prototype.get;
  vi.spyOn(FormData.prototype, 'get').mockImplementation(function (this: FormData, name: string) {
    return name === 'file' ? chosen : get.call(this, name);
  });
  const input = await screen.findByLabelText('Local file · up to 64 MiB');
  details('Upload a file');
  const form = input.closest('form')!;
  fireEvent.submit(form);
  const bar = await screen.findByRole('progressbar', { name: 'Uploading file' });
  expect(bar.getAttribute('value')).toBe('38');
  await click('Cancel upload');
  await screen.findByText('Upload canceled.');
  expect(requests.find(r => r.action === 'upload-cancel')?.body).toEqual({ projectId: 'release', uploadId: 'pending' });
  fireEvent.submit(form);
  await screen.findByText(/transfer was interrupted/);
  expect(await screen.findByRole('button', { name: 'Retry upload' })).toBeDefined();
  fireEvent.submit(form);
  await screen.findByRole('heading', { name: 'docs/release.md' });
  expect(send.mock.calls[1][2].requestId).toBe(send.mock.calls[2][2].requestId);
  expect(send.mock.calls[0][2].requestId).not.toBe(send.mock.calls[1][2].requestId);
  expect(requests.find(r => r.action === 'publish')).toBeUndefined();
});

it('rejects a selection above the advertised cap before transfer and bounds small-file preview reads', async () => {
  const { requests } = setup({
    files: () => ({ directory: '', files: [], folders: [], uploadLimits: {
      inlineBytes: 4, maxFileBytes: 8, maxProjectBytes: 80, directUpload: true
    }}),
    download: () => new Response(new Uint8Array(256 * 1024 + 1))
  }, '/projects/?project=release&file=notes&version=2');
  await screen.findByRole('heading', { name: 'docs/release.md' });
  const destination = await screen.findByLabelText('Destination path in docs');
  expect(screen.getAllByLabelText('Local file · up to 8 B')).toHaveLength(2);
  const chosen = new File(['too large for this Project'], 'notes.txt');
  const get = FormData.prototype.get;
  vi.spyOn(FormData.prototype, 'get').mockImplementation(function (this: FormData, name: string) {
    return name === 'file' ? chosen : get.call(this, name);
  });
  fireEvent.submit(destination.closest('form')!);
  await screen.findByText('Choose a file up to 8 B.');
  expect(requests.find(r => r.action === 'upload-begin')).toBeUndefined();
  await click('Preview text');
  await screen.findByText('This version cannot be previewed as text. Use Download file.');
  expect(document.querySelector('pre')).toBeNull();
});

it('removes writing controls for viewers and clears a file when a project grant is revoked', async () => {
  let granted = true;
  setup(
    {
      home: () => ({ accountId: 'viewer', organizations: [{ ...org, role: 'viewer' }], invitations: [] }),
      project: () =>
        granted
          ? { ...project, canWrite: false, canManage: false }
          : Response.json({ error: 'project_unavailable' }, { status: 404 })
    },
    '/projects/?file=notes&project=release&version=2'
  );
  await screen.findByRole('heading', { name: 'docs/release.md' });
  expect(screen.queryByText('Upload a file')).toBeNull();
  expect(screen.queryByText('Project access')).toBeNull();
  expect(screen.queryByText('Post comment')).toBeNull();
  granted = false;
  await click('Refresh');
  await screen.findByRole('alert');
  expect(screen.queryByRole('heading', { name: 'docs/release.md' })).toBeNull();
  await click('Back to Projects');
  await screen.findByText('Your Connect account ID', { exact: false });
});

it('encodes link inputs and returns descriptive permission and validation errors', () => {
  expect(locationFor({ org: 'm', project: 'p', workspace: 'w', path: 'docs/a b&c', kind: 'file' })).toContain(
    'path=docs%2Fa+b%26c'
  );
  expect(endpoint('file', { fileId: 'x&y', version: 2 })).toEqual(
    '/api/connect/collaboration/file/?fileId=x%26y&version=2'
  );
  expect(new CollaborationError(409, 'last_owner').message).toContain('another owner');
  expect(new CollaborationError(400, 'invalid_file_path').message).toContain('relative Project path');
  expect(new CollaborationError(500, 'other').message).toContain('try again');
});
