import { assetKeyHash, createAssetKeys } from './project-agent-keys.mjs';
import { createOrganizations } from './organizations.mjs';
import { createProjectFiles, MAX_PROJECT_FILE_BYTES } from './project-files.mjs';
import { createWorkspaceLinks } from './workspace-links.mjs';
import { ConnectError } from './registry.mjs';
import { readJson, json } from './http.mjs';
import { workAccess } from './work-access.mjs';

function attachment({ fileName, bytes, stream, byteCount }) {
  const encoded = encodeURIComponent(fileName).replace(/['()*]/gu, char => '%' + char.charCodeAt(0).toString(16));
  return new Response(bytes ?? stream, { headers: {
    'content-length': String(byteCount ?? bytes.byteLength),
    'content-type': 'application/octet-stream',
    'content-disposition': "attachment; filename*=UTF-8''" + encoded,
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'referrer-policy': 'no-referrer',
  } });
}

const agentReads = new Set(['files', 'file', 'file-history', 'download']);
const agentWrites = new Set(['publish', 'upload-begin', 'upload-complete', 'upload-cancel', 'comment']);

export function createCollaborationHttp(deps) {
  const keys = createAssetKeys(deps);
  const orgs = createOrganizations(deps);
  const files = deps.projectFiles ?? createProjectFiles(deps);
  const workspaces = createWorkspaceLinks(deps);
  return async (request, url, path) => {
    const action = path.slice('/api/connect/collaboration/'.length);
    if (action.startsWith('work-') && request.method === 'POST') {
      if (request.headers.has('authorization')) throw new ConnectError('work_unavailable', 403);
      const account = action === 'work-check' ? null : await deps.account(request);
      if (account) deps.rate(`work:${account.id}`);
      return json(await workAccess(deps, action, account, await readJson(request)));
    }
    let user, agent;
    if (request.headers.has('authorization')) {
      const keyHash = assetKeyHash(request.headers.get('authorization'));
      if (request.method === 'GET' && action === 'agent-project') return json(await keys.identify(keyHash));
      agent = await keys.route(keyHash);
      const allowed = request.method === 'GET' ? agentReads : request.method === 'POST' && agent.scope === 'write' ? agentWrites : null;
      if (!allowed?.has(action)) throw new ConnectError('asset_key_permission_required', 403);
      user = { keyHash };
    } else {
      user = (await deps.account(request)).id;
    }
    const params = url.searchParams;
    if (request.method === 'GET') {
      const org = params.get('orgId'), project = params.get('projectId') ?? agent?.id, file = params.get('fileId');
      const version = params.has('version') ? Number(params.get('version')) : undefined;
      const server = params.get('serverId'), live = params.get('linkId'), relative = params.get('path') ?? '';
      switch (action) {
        case 'home': return json({ accountId: user, organizations: await orgs.organizations(user), invitations: await orgs.invitations(user) });
        case 'desktop-projects': return json({ accountId: user, organizations: await orgs.organizations(user), projects: await orgs.desktopProjects(user) });
        case 'members': return json({ members: await orgs.members(user, org) });
        case 'teams': return json({ teams: await orgs.teams(user, org) });
        case 'team': return json(await orgs.team(user, org, params.get('teamId')));
        case 'pending': return json({ invitations: await orgs.pendingInvitations(user, org) });
        case 'projects': return json({ projects: await orgs.projects(user, org) });
        case 'project': return json(await orgs.project(user, project));
        case 'agent-keys': return json({ keys: await keys.list(user, project) });
        case 'grants': return json({ grants: await orgs.grants(user, project) });
        case 'team-grants': return json({ grants: await orgs.teamGrants(user, project) });
        case 'files': return json({ ...await files.list(user, project, params.get('directory') ?? ''), uploadLimits: files.limits() });
        case 'file': return json(await files.details(user, project, file, version));
        case 'file-history': return json(await files.history(user, project, file));
        case 'download': return attachment(await files.download(user, project, file, version));
        case 'workspaces': return json({ links: await workspaces.list(user, project) });
        case 'servers': return json({ servers: await workspaces.servers(user, project) });
        case 'sources': return json({ projects: await workspaces.sources(user, project, server) });
        case 'folders': return json({ entries: await workspaces.folders(user, project, server, params.get('sourceId')) });
        case 'browse': return json(await workspaces.open(user, project, live, relative, false));
        case 'live-download': return attachment(await workspaces.open(user, project, live, relative, true));
      }
    } else if (request.method === 'POST') {
      deps.rate(`collaboration-write:${agent?.agentId ?? user}`);
      const body = await readJson(request, action === 'publish' ? 4 * Math.ceil(MAX_PROJECT_FILE_BYTES / 3) + 16_384 : 16_384);
      const { orgId, projectId = agent?.id, userId, fileId, teamId } = body;
      switch (action) {
        case 'org-create': return json(await orgs.createOrganization(user, body.name), 201);
        case 'invite': return json(await orgs.invite(user, orgId, body), 201);
        case 'respond': return json(await orgs.respond(user, body.invitationId, body.accept));
        case 'cancel-invite': return json(await orgs.cancelInvitation(user, orgId, body.invitationId));
        case 'role': return json(await orgs.setRole(user, orgId, body));
        case 'member-remove': return json(await orgs.removeMember(user, orgId, userId, body.successorId));
        case 'team-create': return json(await orgs.createTeam(user, orgId, body.name), 201);
        case 'team-assets-open': return json(await orgs.openTeamAssets(user, orgId, teamId));
        case 'team-rename': return json(await orgs.renameTeam(user, orgId, teamId, body.name));
        case 'team-delete': return json(await orgs.deleteTeam(user, orgId, teamId));
        case 'team-member-set': return json(await orgs.setTeamMember(user, orgId, teamId, body));
        case 'team-member-remove': return json(await orgs.removeTeamMember(user, orgId, teamId, userId));
        case 'project-link':
        case 'project-links':
        case 'project-unlink': return json(await orgs.participantLinks(user, action, body));
        case 'project-create': return json(await orgs.createProject(user, orgId, body), 201);
        case 'visibility': return json(await orgs.setVisibility(user, projectId, body.visibility));
        case 'agent-key-create': return json(await keys.issue(user, projectId, body), 201);
        case 'agent-key-revoke': return json(await keys.revoke(user, projectId, body.keyId));
        case 'grant': return json(await orgs.grantProject(user, projectId, userId));
        case 'revoke': return json(await orgs.revokeProject(user, projectId, userId));
        case 'team-grant': return json(await orgs.grantTeam(user, projectId, teamId, body.permission));
        case 'team-revoke': return json(await orgs.revokeTeam(user, projectId, teamId));
        case 'upload-begin': return json(await files.beginUpload(user, projectId, body), 201);
        case 'upload-complete': return json(await files.completeUpload(user, projectId, body), 201);
        case 'upload-cancel': return json(await files.cancelUpload(user, projectId, body));
        case 'publish': return json(await files.publish(user, projectId, body), 201);
        case 'comment': return json(await files.comment(user, projectId, fileId, body), 201);
        case 'remove': return json(await files.remove(user, projectId, fileId, body));
        case 'capture': {
          if (!(await orgs.project(user, projectId)).canWrite) throw new ConnectError('project_permission_required', 403);
          const { bytes } = await workspaces.open(user, projectId, body.linkId, body.path, true);
          return json(await files.publish(user, projectId, { path: body.destinationPath, contentBase64: bytes.toString('base64'), expectedVersion: body.expectedVersion, fileId }), 201);
        }
        case 'link-folder': return json(await workspaces.link(user, body), 201);
        case 'unlink-folder': return json(await workspaces.unlink(user, projectId, body.linkId));
      }
    }
    throw new ConnectError('not_found', 404);
  };
}
