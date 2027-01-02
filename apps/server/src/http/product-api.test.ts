import { InstallPolicyError } from '../plugins/install-policy.js';
import { createHash } from 'node:crypto';
import { desktopRpcDigest, signUiSend } from './ui-send-proof.js';
import { signPeerToolRequest, PEER_TOOL_PATH, PEER_TOOL_PROOF_HEADER } from './peer-tool-proof.js';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindRecordConversation, markRecordDispatchStarted, archiveConversationThread, createConversationThread, createEnvironment, insertThreadPluginMetadata, updateConversationThreadStatus, upsertHost, appendConversationThreadEvent } from '@zana-ai/zcc-db';
import { turnScope } from '@zana-ai/zcc-domain/thread-runtime';
import { EMPTY_THREAD_ACTIVITY } from '@zana-ai/zcc-thread-view';
import { startProductServer, type ProductServer } from './product-server.js';
import { AmbiguousHostError, HostUnavailableError } from './host-hub.js';
import { registerThreadProvider } from '../services/threads/thread-provider-catalog.js';
import { PLUGIN_GIT_FAILURE_MESSAGES } from '../plugins/plugin-git-command.js';

const reconcileMock = vi.hoisted(() => ({ failure: undefined as unknown, active: false, count: 0 }));
vi.mock('../services/hosts/host-bootstrap.js', async (importActual) => {
  const actual = await importActual<typeof import('../services/hosts/host-bootstrap.js')>();
  return {
    ...actual,
    reconcileRemoteProjectBindings: (ctx: never) =>
      (reconcileMock.count++, reconcileMock.active) ? Promise.reject(reconcileMock.failure) : actual.reconcileRemoteProjectBindings(ctx)
  };
});

const htmlPreviewMock = vi.hoisted(() => ({ calls: [] as string[], active: false }));
vi.mock('./html-preview.js', async (importActual) => {
  const actual = await importActual<typeof import('./html-preview.js')>();
  return {
    ...actual,
    sendHtmlPreview: (request: never, response: import('node:http').ServerResponse, ctx: never, params: URLSearchParams) => {
      if (!htmlPreviewMock.active) return actual.sendHtmlPreview(request, response, ctx, params);
      htmlPreviewMock.calls.push(`${(request as { method: string }).method} ${params.get('path')}`);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end((request as { method: string }).method === 'HEAD' ? undefined : '<h1>ok</h1>');
      return Promise.resolve();
    }
  };
});

let server: ProductServer | null = null;
const providerHandles: Array<{ unregister(): void }> = [];

function seedTestHostArtifact(product: ProductServer): ProductServer {
  product.ctx.pluginHostArtifacts.set('test', {
    path: '/tmp/host.js',
    digest: 'a'.repeat(64),
    byteLength: 12,
    generation: 'g1'
  });
  return product;
}

async function startTestProductServer(
  options: Parameters<typeof startProductServer>[0]
): Promise<ProductServer> {
  return seedTestHostArtifact(await startProductServer(options));
}

afterEach(async () => {
  await server?.close();
  server = null;
  for (const handle of providerHandles.splice(0)) handle.unregister();
  vi.unstubAllEnvs();
  reconcileMock.active = false;
  reconcileMock.failure = undefined;
  htmlPreviewMock.active = false;
  htmlPreviewMock.calls = [];
  vi.restoreAllMocks();
});

describe('product HTTP', () => {
  it('lists Views through the product HTTP router', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-view-inventory-route-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const response = await fetch(`${server.url}api/v1/views`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'list' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ views: [{ id: 'default', startup: true }] });
  });

  it('restricts personal page allocation to the enabled view editor', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-view-pages-route-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const url = `${server.url}api/v1/view-pages`;
    await server.ctx.config.setConfig({ customViewsEnabled: false });
    expect(await (await fetch(url)).json()).toEqual({ pages: [] });
    const agent = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-zcc-caller-session-id': 'agent' },
      body: JSON.stringify({ name: 'Desk' })
    });
    expect(agent.status).toBe(403);
    const buildUrl = url + '/unknown/build';
    expect((await fetch(buildUrl, {
      method:'POST',headers:{'content-type':'application/json','x-zcc-caller-credential':'unverified'},body:'{}'
    })).status).toBe(403);
    expect((await fetch(buildUrl, {
      method:'POST',headers:{'content-type':'application/json'},body:'{}'
    })).status).toBe(400);
    expect((await fetch(url + '/unregistered')).status).toBe(404);
  });

  it('serves host-owned onboarding metadata through the product API origin guard', async () => {
    const profile = { id: 'employees', organization: 'Example', question: 'Employee?', prerequisite: 'Connect first.', marketplaceSource: 'path:/fixture' };
    vi.stubEnv('ZCC_ONBOARDING_PROFILE', JSON.stringify(profile));
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-onboarding-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const url = `${server.url}api/v1/onboarding/profile`;

    const response = await fetch(url, { headers: { Origin: 'http://127.0.0.1:5173' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173');
    expect(await response.json()).toEqual({ profile });

    const blocked = await fetch(url, { headers: { Origin: 'https://evil.example' } });
    expect(blocked.status).toBe(403);
    expect(blocked.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('validates project moves and preserves status codes at the HTTP boundary', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-move-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [
      { id: 'p1', name: 'Source', path: dataDir, createdAt: 1, lastActiveAt: 1 },
      { id: 'p2', name: 'Destination', path: dataDir, createdAt: 1, lastActiveAt: 1 }
    ] }));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const host = upsertHost(server.ctx.db, { name: 'Move host', hostKeyHash: 'm'.repeat(64), isPrimary: true });
    const thread = createConversationThread(server.ctx.db, { projectId: 'p1', hostId: host.id, providerId: 'test', status: 'idle' });
    const move = (body: unknown, id = thread.id) => fetch(`${server!.url}api/v1/threads/${id}/move`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    const input = { projectId: 'p2', expectedProjectId: 'p1' };
    for (const invalid of [{ projectId: 'p2' }, { ...input, stop: 'yes' }, { ...input, cwd: '/arbitrary' }, { ...input, projectId: '' }]) {
      expect((await move(invalid)).status).toBe(400);
    }
    const absent = await move(input, 'missing');
    expect(absent.status).toBe(404);expect(await absent.json()).toMatchObject({ code: 'unknown-thread' });
    const stale = await move({ ...input, expectedProjectId: 'old-project' });
    expect(stale.status).toBe(409);expect(await stale.json()).toMatchObject({ code: 'project-changed' });
    const unknown = await move({ ...input, projectId: 'unregistered' });
    expect(unknown.status).toBe(404);expect(await unknown.json()).toMatchObject({ code: 'unknown-project' });
    updateConversationThreadStatus(server.ctx.db, thread.id, 'active');
    const running = await move(input);
    expect(running.status).toBe(409);expect(await running.json()).toMatchObject({ code: 'session-running' });
    updateConversationThreadStatus(server.ctx.db, thread.id, 'idle');
    const noop = await move({ ...input, projectId: 'p1' });
    expect(noop.status).toBe(200);expect(await noop.json()).toMatchObject({ thread: { id: thread.id, projectId: 'p1' } });
  });

  it('serves scoped file downloads and reports missing files through product HTTP', async () => {
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'zcc-product-file-download-')));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const host = upsertHost(server.ctx.db, { name: 'Download host', hostKeyHash: 'd'.repeat(64), isPrimary: true });
    const thread = createConversationThread(server.ctx.db, { projectId: 'p1', hostId: host.id, providerId: 'test' });
    const path = 'Build #1.dmg';
    const url = server.url + 'api/v1/file-preview/download?' + new URLSearchParams({
      threadId: thread.id, source: 'thread-storage', path
    });

    const missing = await fetch(url);
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({ code: 'path_not_found' });

    const storage = join(dataDir, 'thread-storage', thread.id);
    mkdirSync(storage, { recursive: true });
    const bytes = Buffer.from([0, 13, 128, 255]);
    writeFileSync(join(storage, path), bytes);
    const head = await fetch(url, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe(String(bytes.length));
    expect(await head.text()).toBe('');
    const download = await fetch(url);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''Build%20%231.dmg");
    expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
    expect((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' } })).status).toBe(404);
  });

  it('serves a fixed, opaque inline document without echoing request content', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-inline-document-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const url = server.url + 'api/v1/file-preview/inline-document?html=untrusted';
    const res = await fetch(url);
    const policy = res.headers.get('content-security-policy');
    expect(policy).toContain("sandbox allow-scripts allow-forms; frame-ancestors 'self'");
    expect(policy).not.toContain('allow-same-origin');
    const html = await res.text();
    expect(html).toContain('new MessageChannel()');
    expect(html).not.toContain('untrusted');
    expect(await (await fetch(url, { method: 'HEAD' })).text()).toBe('');
    expect((await fetch(url, { method: 'POST' })).status).not.toBe(200);
  });

  it('routes GET and HEAD /file-preview/html to the HTML preview sender and reports its failures', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-html-preview-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const url = `${server.url}api/v1/file-preview/html?path=page.html`;

    htmlPreviewMock.active = true;
    const got = await fetch(url);
    expect(got.status).toBe(200);
    await expect(got.text()).resolves.toBe('<h1>ok</h1>');
    const head = await fetch(url, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(htmlPreviewMock.calls).toEqual(['GET page.html', 'HEAD page.html']);

    // Not a GET/HEAD: the route does not claim it.
    expect((await fetch(url, { method: 'POST' })).status).not.toBe(200);
    expect(htmlPreviewMock.calls).toHaveLength(2);

    // The real sender rejects non-HTML paths; the route turns that into an HTTP failure.
    htmlPreviewMock.active = false;
    const rejected = await fetch(`${server.url}api/v1/file-preview/html?path=notes.txt`);
    expect(rejected.status).toBe(415);
  });

  it.each([
    ['Error', new Error('reconcile exploded'), 'reconcile exploded'],
    ['non-Error', 'tok_secret_session_123', 'unknown error']
  ])('POST /projects warns with the message only and still adds projects when reconcile rejects with %s', async (_label, failure, expected) => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-reconcile-warn-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    reconcileMock.failure = failure;
    reconcileMock.active = true;
    const response = await fetch(`${server.url}api/v1/projects`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: dataDir })
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ project: { name: expect.any(String) } });
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(`[zcc] remote project reconcile failed: ${expected}`);
    expect(String(warn.mock.calls[0]![0])).not.toContain('tok_secret');
  });

  it('GET /projects lists without triggering remote project reconciliation', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-get-no-reconcile-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const request = vi.spyOn(server.ctx.remoteProjectReconciler!, 'request');
    reconcileMock.failure = new Error('must not run');
    reconcileMock.active = true;
    const calls = reconcileMock.count;
    const response = await fetch(`${server.url}api/v1/projects`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ projects: [] });
    expect(request).not.toHaveBeenCalled();
    expect(reconcileMock.count).toBe(calls);
  });

  it('serves native catalogues from the authorized host and preserves discovery failures at the HTTP boundary', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-native-catalogue-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [{
      id: 'native-project', name: 'Native', path: join(dataDir, 'placeholder'), hostId: 'native-host',
      remote: { host: 'devbox', remotePath: '/srv/native-project' }, createdAt: 1, lastActiveAt: 1
    }] }));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    upsertHost(server.ctx.db, { id: 'native-host', name: 'Native host', hostKeyHash: 'n'.repeat(64), isPrimary: true });
    vi.stubEnv('ZCC_CLAUDE_HOME', dataDir);
    providerHandles.push(registerThreadProvider('native-fixture', {
      id: 'native-fixture', displayName: 'Native fixture',
      capabilities: { supportsServiceTier: false, fork: 'checkpoint', supportsThreadArchive: false,
        supportsThreadRename: false, permissionModes: ['full'] },
      experimental_nativeSkillRoots: { user: ['.fixture/skills'], project: ['.fixture/skills'] }
    }));
    const rpc = vi.fn(async () => ({ commands: [{ name: 'review', source: 'skill', origin: 'user',
      description: 'Review', argumentHint: null, filePath: '/host/.fixture/skills/review/SKILL.md',
      userInvocable: false }], diagnostics: ['An optional root is unavailable'] }));
    server.ctx.hostHub.resolveHostId = (id) => id ?? 'native-host';
    server.ctx.hostHub.ensureHostSessionReady = () => ({}) as never;
    server.ctx.hostHub.callHostOnlineRpc = rpc;
    const global = await fetch(`${server.url}api/v1/skills/native-capabilities?providerId=native-fixture`);
    expect(global.status).toBe(200);
    expect(await global.json()).toMatchObject({ skills: [{ name: 'review', userInvocable: false }],
      commands: [], diagnostics: ['Native fixture: An optional root is unavailable'] });
    expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: 'native-host',
      command: expect.objectContaining({ type: 'host.list_commands', providerId: 'native-fixture', cwd: null }) }));
    const scoped = await fetch(`${server.url}api/v1/projects/native-project/native-capabilities?providerId=native-fixture&hostId=native-host`);
    expect(scoped.status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: 'native-host',
      command: expect.objectContaining({ cwd: '/srv/native-project' }) }));
    const noScope = await fetch(`${server.url}api/v1/skills/native-capabilities?hostId=native-host&environmentId=foreign`);
    expect(noScope.status).toBe(400);
    const unknown = await fetch(`${server.url}api/v1/projects/missing/native-capabilities`);
    expect(unknown.status).toBe(404);
    const unknownEnvironment = await fetch(`${server.url}api/v1/projects/native-project/native-capabilities?environmentId=foreign`);
    expect(unknownEnvironment.status).toBeGreaterThanOrEqual(400);
    server.ctx.hostHub.ensureHostSessionReady = () => { throw new HostUnavailableError('Native host offline'); };
    const offline = await fetch(`${server.url}api/v1/projects/native-project/native-capabilities`);
    expect(offline.status).toBe(503);
    expect(await offline.json()).toMatchObject({ code: 'host-unavailable' });
  });
  it('bounds event HTTP reads and polls/searches without loading invisible oversized diffs', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-history-http-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const host = upsertHost(server.ctx.db, { name: 'test', hostKeyHash: 'h'.repeat(64) });
    const thread = createConversationThread(server.ctx.db, { projectId: 'p', hostId: host.id, providerId: 'codex' });
    appendConversationThreadEvent(server.ctx.db, {
      threadId: thread.id, type: 'turn/diff/updated', payload: { diff: 'x'.repeat(17 * 1024 * 1024) }
    });
    const completed = appendConversationThreadEvent(server.ctx.db, {
      threadId: thread.id, type: 'turn/completed', payload: { checkpoint: 'retained' }
    });
    const url = `${server.url}api/v1/threads/${thread.id}`;
    const wait = await fetch(`${url}/events/wait?type=turn%2Fcompleted&waitMs=0`);
    expect(wait.status).toBe(200);
    expect(await wait.json()).toEqual(completed);
    const page = await fetch(`${url}/events?limit=1`);
    expect(await page.json()).toEqual({ events: [completed], hasOlder: true, nextBeforeSeq: completed.sequence });
    const large = await fetch(`${url}/events?beforeSeq=${completed.sequence}`);
    expect(large.status).toBe(413);
    expect(await large.json()).toMatchObject({ code: 'history-read-too-large' });
    expect((await fetch(`${url}/events?limit=-1`)).status).toBe(400);
    expect((await fetch(`${url}/events?beforeSeq=NaN`)).status).toBe(400);
    for (const path of ['timeline', 'conversation-outline', 'timeline/turn-summary-details?turnId=test&sourceSeqStart=1&sourceSeqEnd=2']) {
      expect((await fetch(`${url}/${path}`)).status).toBe(200);
    }
    expect((await fetch(`${server.url}api/v1/health`)).status).toBe(200);
  });

  it('serves health, Origin-guards browsers, and hydrates Home reads', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-http-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-project-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: 'proj-1',
            name: 'Alpha',
            path: projectRoot,
            createdAt: 1,
            lastActiveAt: 1
          }
        ]
      })
    );
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({ version: 1, theme: 'dark', followUpsEnabled: true })
    );
    mkdirSync(join(dataDir, 'inbox'), { recursive: true });
    writeFileSync(
      join(dataDir, 'inbox', 'entries.jsonl'),
      `${JSON.stringify({
        id: 'inb-1',
        projectId: 'proj-1',
        comments: 'hello',
        ts: 2
      })}\n`
    );
    mkdirSync(join(dataDir, 'followups'), { recursive: true });
    writeFileSync(
      join(dataDir, 'followups', 'fu-1.json'),
      JSON.stringify({
        id: 'fu-1',
        projectId: 'proj-1',
        title: 'Decide',
        status: 'open',
        kind: 'question',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      })
    );

    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    for (const id of ['claude-code', 'codex', 'pi', 'acp-cursor', 'acp-opencode'] as const) {
      providerHandles.push(
        registerThreadProvider('test', {
          id,
          displayName: id,
          capabilities: {
            supportsServiceTier: false,
            fork: 'checkpoint',
            supportsThreadArchive: false,
            supportsThreadRename: false,
            permissionModes: ['full']
          },
          composerActions: id === 'codex' ? ['plan', 'goal'] : id === 'claude-code' ? ['plan'] : []
        })
      );
    }

    const health = await fetch(`${server.url}api/v1/health`);
    await expect(health.json()).resolves.toEqual({ ok: true });
    expect(health.headers.get('content-type')).toMatch(/application\/json/);

    await expect(
      fetch(`${server.url}api/v1/health`, { headers: { Origin: 'https://evil.example' } }).then(
        (response) => response.status
      )
    ).resolves.toBe(403);

    await expect(
      fetch(`${server.url}api/v1/health`).then((response) => response.status)
    ).resolves.toBe(200);

    const projects = await fetch(`${server.url}api/v1/projects`).then((response) => response.json());
    expect(projects.projects).toEqual([
      expect.objectContaining({ id: 'proj-1', name: 'Alpha' })
    ]);

    const config = await fetch(`${server.url}api/v1/config`).then((response) => response.json());
    expect(config.config.theme).toBe('dark');

    const inbox = await fetch(`${server.url}api/v1/inbox`).then((response) => response.json());
    expect(inbox.entries).toEqual([expect.objectContaining({ id: 'inb-1', comments: 'hello' })]);

    const followups = await fetch(`${server.url}api/v1/follow-ups`).then((response) =>
      response.json()
    );
    expect(followups.followups).toEqual([expect.objectContaining({ id: 'fu-1' })]);

    const patched = await fetch(`${server.url}api/v1/config`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ followUpsEnabled: false })
    }).then((response) => response.json());
    expect(patched.config.followUpsEnabled).toBe(false);

    // pluginSandbox is read-only over HTTP: a patch carrying it is applied without that field.
    const sandboxPatched = await fetch(`${server.url}api/v1/config`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pluginSandbox: 'off', followUpsEnabled: true })
    }).then((response) => response.json());
    expect(sandboxPatched.config.followUpsEnabled).toBe(true);
    expect(sandboxPatched.config).not.toHaveProperty('pluginSandbox', 'off');

    // The #861 kill switch is read-only over HTTP too.
    const killPatched = await fetch(`${server.url}api/v1/config`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pluginCliAgentWrites: 'off', followUpsEnabled: true })
    }).then((response) => response.json());
    expect(killPatched.config).not.toHaveProperty('pluginCliAgentWrites');

    const launch = await fetch(`${server.url}api/v1/terminals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'proj-1', profile: 'claude' })
    });
    expect(launch.status).toBe(502);
    await expect(launch.json()).resolves.toMatchObject({ ok: false, code: 'host_disconnected' });

    const escaped = await fetch(`${server.url}api/v1/terminals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'proj-1', profile: 'claude', cwd: tmpdir() })
    });
    expect(escaped.status).toBe(403);
    await expect(escaped.json()).resolves.toMatchObject({ ok: false, code: 'cwd-escape' });

    const listed = await fetch(`${server.url}api/v1/threads`).then((response) => response.json());
    expect(listed).toEqual({ threads: [] });

    // Discovery requires a connected host; test default projections with a healthy probe.
    const originalResolve = server.ctx.hostHub.resolveHostId;
    const originalRpc = server.ctx.hostHub.callHostOnlineRpc;
    server.ctx.hostHub.resolveHostId = () => 'test-host';
    server.ctx.hostHub.callHostOnlineRpc = async ({ command }) => command.type === 'provider.status'
      ? { providers: [] } : { models: [], selectedOnlyModels: [] };
    const execution = await fetch(`${server.url}api/v1/system/execution-options?providerId=claude-code`);
    expect(execution.status).toBe(200);
    const options = await execution.json() as {
      providers: Array<{ id: string; composerActions?: string[] }>;
      models: Array<{ displayName: string; model: string }>;
      selectedOnlyModels?: Array<{ displayName: string; model: string }>;
    };
    expect(options.providers.map((row) => row.id)).toEqual(
      expect.arrayContaining(['claude-code', 'codex', 'pi', 'acp-cursor'])
    );
    expect(options.providers.find((row) => row.id === 'claude-code')?.composerActions).toEqual(['plan']);
    expect(options.providers.find((row) => row.id === 'codex')?.composerActions).toEqual(['plan', 'goal']);
    expect(options.models).toEqual([]);
    expect(options.selectedOnlyModels).toEqual([]);

    server.ctx.hostHub.resolveHostId = originalResolve;
    server.ctx.hostHub.callHostOnlineRpc = originalRpc;

    const providers = await fetch(`${server.url}api/v1/threads/providers`).then((response) => response.json());
    expect(providers.providers.map((row: { id: string }) => row.id)).toEqual(
      expect.arrayContaining(['claude-code', 'codex', 'pi', 'acp-cursor', 'acp-opencode'])
    );

    const fromRenderer = await fetch(`${server.url}api/v1/threads`, {
      headers: { Origin: 'http://127.0.0.1:5173', 'x-zcc-app-surface': 'desktop' }
    });
    expect(fromRenderer.status).toBe(200);
    expect(fromRenderer.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173');

    const preflight = await fetch(`${server.url}api/v1/threads`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'x-zcc-app-surface'
      }
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173');
  });

  it('still offers OpenCode when the family CLI is installed even if ACP health says not_installed', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-health-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 1, theme: 'dark' }));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const capabilities = {
      supportsServiceTier: false,
      fork: 'checkpoint' as const,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      permissionModes: ['full' as const]
    };
    providerHandles.push(
      registerThreadProvider('test', {
        id: 'claude-code',
        displayName: 'Claude Code',
        capabilities
      }),
      registerThreadProvider('test', {
        id: 'acp-opencode',
        displayName: 'OpenCode',
        visibility: 'installed',
        capabilities
      })
    );
    server.ctx.hostHub.resolveHostId = (hostId?: string) => hostId ?? 'example-user';
    server.ctx.hostHub.callHostOnlineRpc = async (input: { command: { type: string } }) => {
      if (input.command.type === 'provider.status') {
        return {
          providers: [
            {
              family: 'claude',
              label: 'Claude Code',
              binary: 'claude',
              enabled: true,
              alwaysEnabled: true,
              installed: true,
              installHint: 'install claude'
            },
            {
              family: 'opencode',
              label: 'OpenCode',
              binary: 'opencode',
              enabled: true,
              alwaysEnabled: false,
              installed: true,
              installHint: 'install opencode'
            }
          ]
        };
      }
      if (input.command.type === 'provider.health') {
        return { supported: true, health: { status: 'not_installed' } };
      }
      if (input.command.type === 'provider.list_models') {
        return { models: [], selectedOnlyModels: [] };
      }
      throw new Error(`unexpected ${input.command.type}`);
    };

    const execution = await fetch(`${server.url}api/v1/system/execution-options?hostId=example-user`);
    expect(execution.status).toBe(200);
    const options = await execution.json() as { providers: Array<{ id: string }> };
    expect(options.providers.map((row) => row.id)).toContain('claude-code');
    expect(options.providers.map((row) => row.id)).toContain('acp-opencode');
  });

  it('reports unavailable hosts as a retryable discovery failure instead of an empty successful roster', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-options-offline-'));
    server = await startTestProductServer({ dataDir, port: 0, bindAddress: '127.0.0.1' });
    server.ctx.hostHub.resolveHostId = () => 'local';
    server.ctx.hostHub.callHostOnlineRpc = async () => { throw new HostUnavailableError(); };
    const offline = await fetch(`${server.url}api/v1/system/execution-options`);
    expect(offline.status).toBe(503);
    expect(await offline.json()).toMatchObject({ code: 'host-unavailable' });
    server.ctx.hostHub.callHostOnlineRpc = async () => ({ providers: [] });
    const online = await fetch(`${server.url}api/v1/system/execution-options`);
    expect(online.status).toBe(200);
  });

  it('resolves execution-option discovery cwd from the registered project', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-options-project-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-options-root-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({
      version: 1,
      projects: [{
        id: 'proj-options',
        name: 'Options project',
        path: projectRoot,
        createdAt: 1,
        lastActiveAt: 1
      }]
    }));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 1, theme: 'dark' }));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    server.ctx.pluginHostArtifacts.set('provider-acp', {
      path: '/tmp/provider-acp-host.js',
      digest: 'b'.repeat(64),
      byteLength: 12,
      generation: 'g1'
    });
    providerHandles.push(registerThreadProvider('provider-acp', {
      id: 'acp-opencode',
      displayName: 'OpenCode',
      capabilities: {
        supportsServiceTier: false,
        fork: 'checkpoint',
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ['full']
      }
    }));
    const rpc = vi.fn(async (input: { command: { type: string } }) => {
      if (input.command.type === 'provider.status') return { providers: [] };
      if (input.command.type === 'provider.list_models') return { models: [], selectedOnlyModels: [] };
      throw new Error(`unexpected ${input.command.type}`);
    });
    upsertHost(server.ctx.db, { id: 'host-1', name: 'Primary', hostKeyHash: 'a'.repeat(64), isPrimary: true });
    server.ctx.hostHub.resolveHostId = () => 'host-1';
    server.ctx.hostHub.callHostOnlineRpc = rpc;

    const response = await fetch(
      `${server.url}api/v1/system/execution-options?providerId=acp-opencode&projectId=proj-options`
    );
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
      hostId: 'host-1',
      command: expect.objectContaining({
        type: 'provider.list_models',
        providerId: 'acp-opencode',
        cwd: realpathSync(projectRoot)
      })
    }));

    const unknown = await fetch(
      `${server.url}api/v1/system/execution-options?providerId=acp-opencode&projectId=missing`
    );
    expect(unknown.status).toBe(404);
    await expect(unknown.json()).resolves.toMatchObject({ code: 'unknown-project' });

    rpc.mockClear();
    server.ctx.hostHub.resolveHostId = (id) => id ?? 'host-1';
    const foreignHost = await fetch(
      `${server.url}api/v1/system/execution-options?providerId=acp-opencode&projectId=proj-options&hostId=foreign`
    );
    expect(foreignHost.status).toBe(200);
    expect(rpc.mock.calls.every(([input]) => (input as { hostId?: string }).hostId === 'foreign')).toBe(true);
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(projectRoot);
  });

  it.each([
    [true, undefined], [true, '/home/remote-user'], [false, undefined], [false, '/home/remote-user']
  ])('discovers models on another machine without a checkout (quickAgent %s, home %s)', async (quickAgent, homeDir) => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-scratch-options-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-scratch-root-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [{
      id: 'scratch-options', name: quickAgent ? 'Default Project' : 'App', path: projectRoot,
      ...(quickAgent ? { quickAgent: true } : {}), createdAt: 1, lastActiveAt: 1
    }] }));
    server = await startTestProductServer({ dataDir, port: 0, bindAddress: '127.0.0.1' });
    upsertHost(server.ctx.db, { id: 'primary', name: 'Laptop', hostKeyHash: 'a'.repeat(64), isPrimary: true });
    upsertHost(server.ctx.db, { id: 'remote', name: 'Devbox', hostKeyHash: 'b'.repeat(64), isPrimary: false, homeDir });
    server.ctx.pluginHostArtifacts.set('provider-acp', {
      path: '/tmp/provider-acp-host.js', digest: 'b'.repeat(64), byteLength: 12, generation: 'g1'
    });
    providerHandles.push(registerThreadProvider('provider-acp', {
      id: 'acp-opencode', displayName: 'OpenCode', capabilities: {
        supportsServiceTier: false, fork: 'checkpoint', supportsThreadArchive: false,
        supportsThreadRename: false, permissionModes: ['full']
      }
    }));
    server.ctx.hostHub.resolveHostId = (id) => id ?? 'primary';
    const rpc = vi.fn(async (input: { command: { type: string } }) => {
      if (input.command.type === 'provider.status') return { providers: [] };
      if (input.command.type === 'provider.list_models') return { models: [], selectedOnlyModels: [] };
      throw new Error(`unexpected ${input.command.type}`);
    });
    server.ctx.hostHub.callHostOnlineRpc = rpc;
    const url = `${server.url}api/v1/system/execution-options?providerId=acp-opencode&projectId=scratch-options&hostId=remote`;
    const response = await fetch(url);
    expect(response.status).toBe(200);
    const listing = rpc.mock.calls.map(([input]) => input).find(input => input.command.type === 'provider.list_models');
    expect(listing).toMatchObject({ hostId: 'remote', command: { type: 'provider.list_models' } });
    expect((listing!.command as { cwd?: string }).cwd).toBe(homeDir);
    expect(rpc.mock.calls.every(([input]) => input.hostId === 'remote')).toBe(true);
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(projectRoot);
    server.ctx.hostHub.callHostOnlineRpc = async () => { throw new HostUnavailableError(); };
    const offline = await fetch(url);
    expect(offline.status).toBe(503);
    expect(await offline.json()).toMatchObject({ code: 'host-unavailable' });
  });

  it('uses the bound remote host and remote workspace for execution-option discovery', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-options-remote-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({
      version: 1,
      projects: [{
        id: 'remote-options',
        name: 'Remote options',
        path: join(dataDir, 'placeholder'),
        hostId: 'remote-host',
        remote: { host: 'devbox', remotePath: '/srv/project' },
        createdAt: 1,
        lastActiveAt: 1
      }]
    }));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 1, theme: 'dark' }));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    server.ctx.pluginHostArtifacts.set('provider-acp', {
      path: '/tmp/provider-acp-host.js',
      digest: 'c'.repeat(64),
      byteLength: 12,
      generation: 'g1'
    });
    providerHandles.push(registerThreadProvider('provider-acp', {
      id: 'acp-opencode',
      displayName: 'OpenCode',
      capabilities: {
        supportsServiceTier: false,
        fork: 'checkpoint',
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ['full']
      }
    }));
    const rpc = vi.fn(async (input: { command: { type: string } }) => {
      if (input.command.type === 'provider.status') return { providers: [] };
      if (input.command.type === 'provider.list_models') return { models: [], selectedOnlyModels: [] };
      throw new Error(`unexpected ${input.command.type}`);
    });
    server.ctx.hostHub.resolveHostId = (id?: string) => id ?? 'primary';
    server.ctx.hostHub.ensureHostSessionReady = () => ({}) as never;
    server.ctx.hostHub.callHostOnlineRpc = rpc;

    const response = await fetch(
      `${server.url}api/v1/system/execution-options?providerId=acp-opencode&projectId=remote-options&hostId=foreign`
    );
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
      hostId: 'remote-host',
      command: expect.objectContaining({ type: 'provider.list_models', cwd: '/srv/project' })
    }));
    expect(rpc.mock.calls.every(([input]) => input.hostId === 'remote-host')).toBe(true);

    rpc.mockClear();
    server.ctx.hostHub.resolveHostId = () => { throw new HostUnavailableError('Remote host is disconnected'); };
    const offline = await fetch(
      `${server.url}api/v1/system/execution-options?providerId=acp-opencode&projectId=remote-options`
    );
    expect(offline.status).toBe(503);
    await expect(offline.json()).resolves.toMatchObject({ code: 'host-unavailable', message: 'Remote host is disconnected' });
    expect(rpc).not.toHaveBeenCalled();

    server.ctx.hostHub.resolveHostId = () => 'remote-host';
    server.ctx.hostHub.ensureHostSessionReady = () => { throw new Error('bad remote path'); };
    const invalidPath = await fetch(
      `${server.url}api/v1/system/execution-options?providerId=acp-opencode&projectId=remote-options`
    );
    expect(invalidPath.status).toBe(409);
    await expect(invalidPath.json()).resolves.toMatchObject({ code: 'path-unavailable' });
  });

  it('still offers OpenCode when health is a noop and that host reports the CLI installed', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-health-noop-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 1, theme: 'dark' }));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const capabilities = {
      supportsServiceTier: false,
      fork: 'checkpoint' as const,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      permissionModes: ['full' as const]
    };
    providerHandles.push(
      registerThreadProvider('test', {
        id: 'claude-code',
        displayName: 'Claude Code',
        capabilities
      }),
      registerThreadProvider('test', {
        id: 'acp-opencode',
        displayName: 'OpenCode',
        visibility: 'installed',
        capabilities
      })
    );
    server.ctx.hostHub.resolveHostId = (hostId?: string) => hostId ?? 'example-user';
    server.ctx.hostHub.callHostOnlineRpc = async (input: { command: { type: string } }) => {
      if (input.command.type === 'provider.status') {
        return {
          providers: [
            {
              family: 'opencode',
              label: 'OpenCode',
              binary: 'opencode',
              enabled: true,
              alwaysEnabled: false,
              installed: true,
              installHint: 'install opencode'
            }
          ]
        };
      }
      if (input.command.type === 'provider.health') {
        return { supported: false };
      }
      if (input.command.type === 'provider.list_models') {
        return { models: [], selectedOnlyModels: [] };
      }
      throw new Error(`unexpected ${input.command.type}`);
    };

    const execution = await fetch(`${server.url}api/v1/system/execution-options?hostId=example-user`);
    expect(execution.status).toBe(200);
    const options = await execution.json() as { providers: Array<{ id: string }> };
    expect(options.providers.map((row) => row.id)).toContain('acp-opencode');
  });

  it('launches a terminal through a connected host and drives input/resize/close', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-term-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-term-proj-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: 'proj-1',
            name: 'Alpha',
            path: projectRoot,
            createdAt: 1,
            lastActiveAt: 1
          }
        ]
      })
    );
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 1, theme: 'dark' }));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });

    const rpc = vi.fn(async (input: { command: { type: string; sessionId?: string } }) => {
      if (input.command.type === 'terminal.start') {
        return { sessionId: input.command.sessionId, started: true, pid: 4242 };
      }
      return { accepted: true };
    });
    server.ctx.hostHub.connectedHostIds = () => ['host-1'];
    server.ctx.hostHub.resolveHostId = () => 'host-1';
    server.ctx.hostHub.callHostOnlineRpc = rpc;

    const launch = await fetch(`${server.url}api/v1/terminals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'proj-1', profile: 'shell', command: 'npm run dev' })
    });
    expect(launch.status).toBe(201);
    const created = await launch.json() as {
      ok: true;
      value: { id: string; status: string; pid?: number; title?: string; launchCommand?: string };
    };
    expect(created).toMatchObject({
      ok: true,
      value: {
        projectId: 'proj-1',
        profile: 'shell',
        status: 'running',
        pid: 4242,
        title: 'npm run dev',
        launchCommand: 'npm run dev'
      }
    });
    expect(created.value).toHaveProperty('hostId', 'host-1');
    expect(created.value).not.toHaveProperty('outputText');
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
      hostId: 'host-1',
      command: expect.objectContaining({
        type: 'terminal.start',
        root: realpathSync(projectRoot),
        cwd: realpathSync(projectRoot),
        command: 'npm run dev'
      })
    }));

    const shown = await fetch(`${server.url}api/v1/terminals/${created.value.id}`).then((response) => response.json());
    expect(shown.session.id).toBe(created.value.id);
    expect(shown.session.launchCommand).toBe('npm run dev');

    const record = server.ctx.terminalSessions.get(created.value.id);
    if (record) {
      record.outputText = 'Local: http://localhost:5173\n';
      record.outputTruncated = false;
    }
    const output = await fetch(`${server.url}api/v1/terminals/${created.value.id}/output`).then((response) => response.json());
    expect(output).toEqual({ text: 'Local: http://localhost:5173\n', truncated: false, startOffset: 0, endOffset: 'Local: http://localhost:5173\n'.length });
    if (record) record.outputEndOffset = 100;
    const tail = await fetch(`${server.url}api/v1/terminals/${created.value.id}/output?tailBytes=4`).then(response => response.json());
    expect(tail).toEqual({ text: '173\n', truncated: true, startOffset: 96, endOffset: 100 });

    const listed = await fetch(`${server.url}api/v1/terminals`).then((response) => response.json());
    expect(listed.sessions).toHaveLength(1);
    expect(listed.sessions[0].id).toBe(created.value.id);

    const input = await fetch(`${server.url}api/v1/terminals/${created.value.id}/input`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ data: 'ls\n' })
    });
    expect(input.status).toBe(200);
    const resize = await fetch(`${server.url}api/v1/terminals/${created.value.id}/resize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cols: 120, rows: 40 })
    });
    expect(resize.status).toBe(200);
    const closed = await fetch(`${server.url}api/v1/terminals/${created.value.id}/close`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(closed.status).toBe(200);
    expect(rpc.mock.calls.map((call) => call[0].command.type)).toEqual([
      'terminal.start',
      'terminal.input',
      'terminal.resize',
      'terminal.stop'
    ]);

    const missing = await fetch(`${server.url}api/v1/terminals/missing-session/input`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ data: 'x' })
    });
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({ ok: false, code: 'unknown-session' });

    const badInput = await fetch(`${server.url}api/v1/terminals/${created.value.id}/input`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(badInput.status).toBe(400);
    await expect(badInput.json()).resolves.toMatchObject({ ok: false, code: 'invalid-input' });
  });

  it('launches and controls teams through injected host closures', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-team-'));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 1, theme: 'dark' }));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });

    const launch = vi.fn(async (input: { teamId: string; projectId: string; goal: string; mode: string }) => {
      if (input.mode === 'structured' && input.teamId === 'off') {
        return { ok: false as const, code: 'DISABLED', message: 'Team jobs are disabled' };
      }
      if (input.teamId === 'missing') {
        return { ok: false as const, code: 'NOT_FOUND', message: 'team not found' };
      }
      return { ok: true as const, value: { kind: 'job' as const, id: input.mode === 'structured' ? 'ex-1' : 'ex-2', state: 'RUNNING' } };
    });
    const status = vi.fn(async (id: string) => {
      if (id === 'missing') return { ok: false as const, code: 'NOT_FOUND', message: 'not found' };
      return { ok: true as const, value: { kind: 'job' as const, id, state: 'RUNNING', stateVersion: 2 } };
    });
    const answer = vi.fn(async () => ({
      ok: true as const,
      value: { kind: 'job' as const, id: 'ex-1', state: 'RUNNING', stateVersion: 3 }
    }));
    const stop = vi.fn(async () => ({
      ok: true as const,
      value: { kind: 'job' as const, id: 'ex-1', state: 'STOPPED', stateVersion: 4 }
    }));
    server.ctx.teamOps = { launch, status, answer, stop };

    const missingFields = await fetch(`${server.url}api/v1/teams/launch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ teamId: 't1' })
    });
    expect(missingFields.status).toBe(400);
    await expect(missingFields.json()).resolves.toMatchObject({ ok: false, code: 'INVALID' });

    const nullBody = await fetch(`${server.url}api/v1/teams/launch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'null'
    });
    expect(nullBody.status).toBe(400);
    await expect(nullBody.json()).resolves.toMatchObject({ ok: false, code: 'INVALID' });

    const disabled = await fetch(`${server.url}api/v1/teams/launch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        teamId: 'off',
        projectId: 'p1',
        goal: 'ship it',
        mode: 'structured'
      })
    });
    expect(disabled.status).toBe(409);
    await expect(disabled.json()).resolves.toMatchObject({ ok: false, code: 'DISABLED' });

    const unknown = await fetch(`${server.url}api/v1/teams/launch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        teamId: 'missing',
        projectId: 'p1',
        goal: 'ship it',
        mode: 'structured'
      })
    });
    expect(unknown.status).toBe(404);

    const started = await fetch(`${server.url}api/v1/teams/launch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        teamId: 't1',
        projectId: 'p1',
        goal: 'ship it',
        mode: 'structured',
        title: 'Ship'
      })
    });
    expect(started.status).toBe(201);
    await expect(started.json()).resolves.toMatchObject({
      ok: true,
      value: { kind: 'job', id: 'ex-1', state: 'RUNNING' }
    });
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: 't1',
        projectId: 'p1',
        goal: 'ship it',
        mode: 'structured',
        title: 'Ship'
      }),
      undefined
    );

    const shown = await fetch(`${server.url}api/v1/executions/ex-1`);
    expect(shown.status).toBe(200);
    await expect(shown.json()).resolves.toMatchObject({
      ok: true,
      value: { id: 'ex-1', state: 'RUNNING' }
    });

    const missingStatus = await fetch(`${server.url}api/v1/executions/missing`);
    expect(missingStatus.status).toBe(404);

    const answered = await fetch(`${server.url}api/v1/executions/ex-1/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'yes' })
    });
    expect(answered.status).toBe(200);
    expect(answer).toHaveBeenCalledWith(
      { id: 'ex-1', message: 'yes' },
      undefined
    );

    const badAnswer = await fetch(`${server.url}api/v1/executions/ex-1/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(badAnswer.status).toBe(400);

    const stopped = await fetch(`${server.url}api/v1/executions/ex-1/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(stopped.status).toBe(200);
    expect(stop).toHaveBeenCalledWith('ex-1', undefined, undefined, undefined);

    const forced = await fetch(`${server.url}api/v1/executions/ex-1/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ force: true })
    });
    expect(forced.status).toBe(200);
    expect(stop).toHaveBeenLastCalledWith('ex-1', undefined, undefined, { force: true });
    const badForce = await fetch(`${server.url}api/v1/executions/ex-1/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ force: 'yes' })
    });
    expect(badForce.status).toBe(400);

    // A Stop whose STOPPED write never landed is a retryable state conflict, not a server error.
    stop.mockResolvedValueOnce({ ok: false, code: 'STOP_INCOMPLETE', message: 'not stopped yet' });
    const incomplete = await fetch(`${server.url}api/v1/executions/ex-1/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(incomplete.status).toBe(409);

    const oversized = await fetch(`${server.url}api/v1/teams/launch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ teamId: 't1', projectId: 'p1', goal: 'x'.repeat(4_001), mode: 'structured' })
    });
    expect(oversized.status).toBe(400);

    const invalidVersion = await fetch(`${server.url}api/v1/executions/ex-1/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedStateVersion: -1 })
    });
    expect(invalidVersion.status).toBe(400);
  });

  it('forwards caller attestation and maps execution conflicts to 409', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-team-caller-'));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 1 }));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const launch = vi.fn(async () => ({ ok: false as const, code: 'CONFLICT', message: 'stale version' }));
    server.ctx.teamOps = {
      launch,
      status: vi.fn(),
      answer: vi.fn(),
      stop: vi.fn()
    };

    const response = await fetch(`${server.url}api/v1/teams/launch`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-zcc-caller-session-id': 'session-1',
        'x-zcc-caller-credential': 'credential-1'
      },
      body: JSON.stringify({ teamId: 't1', projectId: 'p1', goal: 'ship', mode: 'structured' })
    });

    expect(response.status).toBe(409);
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: 't1' }),
      { callerSessionId: 'session-1', callerCredential: 'credential-1' }
    );
  });

  it('returns 502 when team ops are not injected', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-team-off-'));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 1 }));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const launch = await fetch(`${server.url}api/v1/teams/launch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        teamId: 't1',
        projectId: 'p1',
        goal: 'ship it',
        mode: 'structured'
      })
    });
    expect(launch.status).toBe(502);
    await expect(launch.json()).resolves.toMatchObject({ ok: false, code: 'host_disconnected' });
  });

  it('returns 410 for PTY I/O on the Thread API', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-output-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: '/tmp/proj'
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code'
    });
    const output = await fetch(`${server.url}api/v1/threads/${thread.id}/output`);
    expect(output.status).toBe(410);
    const resize = await fetch(`${server.url}api/v1/threads/${thread.id}/resize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cols: 80, rows: 24 })
    });
    expect(resize.status).toBe(410);
    const input = await fetch(`${server.url}api/v1/threads/${thread.id}/input`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ data: 'x' })
    });
    expect(input.status).toBe(410);
    const timelineResponse = await fetch(`${server.url}api/v1/threads/${thread.id}/timeline`);
    expect(timelineResponse.status).toBe(200);
    const timeline = await timelineResponse.json();
    expect(timeline.threadId).toBe(thread.id);
    expect(timeline.rows).toEqual([]);
    expect(timeline).not.toHaveProperty('events');
    const outlineResponse = await fetch(`${server.url}api/v1/threads/${thread.id}/conversation-outline`);
    expect(outlineResponse.status).toBe(200);
    await expect(outlineResponse.json()).resolves.toMatchObject({ items: [], maxSeq: 0 });
    const searchResponse = await fetch(`${server.url}api/v1/threads/${thread.id}/conversation-outline?q=${encodeURIComponent('needle')}`);
    expect(searchResponse.status).toBe(200);
    await expect(searchResponse.json()).resolves.toEqual({ items: [], maxSeq: 0, matches: [] });
    const longSearch = await fetch(`${server.url}api/v1/threads/${thread.id}/conversation-outline?q=${'x'.repeat(1001)}`);
    expect(longSearch.status).toBe(400);
    await expect(longSearch.json()).resolves.toEqual({ error: 'invalid-input', message: 'q must be at most 1000 characters' });
    expect(timeline).toMatchObject({
      activeThinking: null,
      pendingTodos: null,
      goal: null,
      activePromptMode: null,
      activeWorkflows: []
    });
  });

  it('includes idle conversation threads in the unscoped list', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-threads-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: '/tmp/proj'
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code',
      title: 'Idle work'
    });
    updateConversationThreadStatus(server.ctx.db, thread.id, 'idle');
    const body = await fetch(`${server.url}api/v1/threads`).then((response) => response.json()) as {
      threads: Array<{ id: string; status: string; lastReadSeq: number | null; maxSeq: number }>;
    };
    expect(body.threads).toEqual([
      expect.objectContaining({
        id: thread.id,
        status: 'idle',
        lastReadSeq: null,
        maxSeq: 0,
        activity: EMPTY_THREAD_ACTIVITY
      })
    ]);
  });

  it('projects visible launch parents on thread detail and roster without changing child ownership', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-thread-launch-parent-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const { db } = server.ctx;
    const host = upsertHost(db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(db, { projectId: 'proj-1', hostId: host.id, path: '/tmp/proj' });
    const make = (options: Partial<Parameters<typeof createConversationThread>[1]> = {}) =>
      createConversationThread(db, { projectId: 'proj-1', hostId: host.id, environmentId: environment.id, providerId: 'codex', ...options });
    const parent = make({ title: 'Original planner' });
    const other = make({ title: 'Different planner' });
    const hidden = make({ visibility: 'hidden' });
    const explicit = make({ parentThreadId: parent.id });
    const attributed = make();
    const fork = make({ parentThreadId: attributed.id, originKind: 'fork' });
    const told = make();
    const missingParent = make();
    const hiddenParent = make({ parentThreadId: hidden.id });
    const request = (threadId: string, source: 'spawn' | 'tell', from?: string) => appendConversationThreadEvent(db, {
      threadId, type: 'client/turn/requested',
      payload: { source, target: { kind: source === 'spawn' ? 'thread-start' : 'new-turn' },
        ...(from ? { messageSource: { kind: 'thread', pluginId: 'sdk', threadId: from } } : {}) }
    });
    request(explicit.id, 'spawn', other.id);
    request(attributed.id, 'spawn', parent.id);
    request(attributed.id, 'tell', other.id);
    request(fork.id, 'spawn', parent.id);
    request(told.id, 'spawn');
    request(told.id, 'tell', parent.id);
    request(missingParent.id, 'spawn', 'missing');
    archiveConversationThread(db, parent.id);
    const parentSummary = { id: parent.id, projectId: parent.projectId, title: parent.title };
    const endpoint = `${server.url}api/v1/threads`;
    const list = await fetch(endpoint).then(response => response.json());
    expect(list.threads).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: explicit.id, parentThreadId: parent.id, launchParent: parentSummary }),
      expect.objectContaining({ id: attributed.id, parentThreadId: null, launchParent: parentSummary }),
      ...[other, fork, told, missingParent, hiddenParent].map(({ id }) => expect.objectContaining({ id, launchParent: null }))
    ]));
    const detail = await fetch(`${endpoint}/${attributed.id}`);
    expect(detail.status).toBe(200);
    await expect(detail.json()).resolves.toMatchObject({ thread: { parentThreadId: null, launchParent: parentSummary } });
  });

  it('serves and authorizes menubar threads for the dev Electron client', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-menubar-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-project-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({
      version: 1,
      projects: [{ id: 'proj-1', name: 'Alpha', path: projectRoot, createdAt: 1, lastActiveAt: 1 }]
    }));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: projectRoot
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code',
      title: 'Dev popover agent'
    });
    updateConversationThreadStatus(server.ctx.db, thread.id, 'active');

    const list = await fetch(`${server.url}api/v1/menubar/threads`).then((response) => response.json()) as {
      agents: Array<{ agentId: string; projectName: string }>;
      working: number;
    };
    expect(list).toMatchObject({ working: 1 });
    expect(list.agents).toEqual([
      expect.objectContaining({ agentId: thread.id, projectName: 'Alpha' })
    ]);
    const invalidLimit = await fetch(`${server.url}api/v1/menubar/threads?limit=1.5`);
    expect(invalidLimit.status).toBe(400);
    await expect(invalidLimit.json()).resolves.toEqual({ error: 'limit must be an integer' });

    const opened: unknown[] = [];
    const dispose = server.ctx.hub.subscribe('threads:open', (payload) => opened.push(payload));
    const forged = await fetch(`${server.url}api/v1/menubar/threads/${thread.id}/open`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 'wrong' })
    });
    expect(forged.status).toBe(404);
    const valid = await fetch(`${server.url}api/v1/menubar/threads/${thread.id}/open`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 'proj-1' })
    });
    expect(valid.status).toBe(200);
    expect(opened).toEqual([expect.objectContaining({ threadId: thread.id, projectId: 'proj-1' })]);
    dispose();
  });

  it('reports Modern/ACP owner-session liveness via /threads/:id/live', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-thread-live-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: '/tmp/proj'
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'acp-opencode',
      title: 'Owner'
    });
    updateConversationThreadStatus(server.ctx.db, thread.id, 'idle');
    const live = (id: string, projectId: string) =>
      fetch(`${server!.url}api/v1/threads/${id}/live?projectId=${projectId}`).then((r) => r.json());

    // A live thread in its own project authorizes the loopback owner-auth gate.
    expect(await live(thread.id, 'proj-1')).toEqual({ live: true });
    // A mismatched project must NOT authorize (Rule 1: owner identity is exact).
    expect(await live(thread.id, 'proj-2')).toEqual({ live: false });
    // An unknown thread id is a miss, not a 404 — the gate reads a plain boolean.
    expect(await live('11111111-1111-1111-1111-111111111111', 'proj-1')).toEqual({ live: false });
    // An archived (dead) owner thread never authorizes.
    archiveConversationThread(server.ctx.db, thread.id);
    expect(await live(thread.id, 'proj-1')).toEqual({ live: false });
  });

  it('projects running background bash onto thread list activity', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-thread-activity-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: '/tmp/proj'
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code',
      title: 'Dev server'
    });
    updateConversationThreadStatus(server.ctx.db, thread.id, 'idle');
    appendConversationThreadEvent(server.ctx.db, {
      threadId: thread.id,
      type: 'item/started',
      payload: {
        type: 'item/started',
        threadId: thread.id,
        providerThreadId: 'provider-1',
        scope: turnScope('turn-1'),
        item: {
          type: 'backgroundTask',
          id: 'task:bash-1',
          taskType: 'local_bash',
          description: 'npm run dev',
          status: 'pending',
          taskStatus: 'running',
          skipTranscript: false
        }
      }
    });
    const body = await fetch(`${server.url}api/v1/threads`).then((response) => response.json()) as {
      threads: Array<{ id: string; activity: { activeBackgroundCommandCount: number } }>;
    };
    expect(body.threads).toEqual([
      expect.objectContaining({
        id: thread.id,
        activity: expect.objectContaining({ activeBackgroundCommandCount: 1 })
      })
    ]);
    const shown = await fetch(`${server.url}api/v1/threads/${thread.id}`).then((response) => response.json()) as {
      thread: { activity: { activeBackgroundCommandCount: number } };
    };
    expect(shown.thread.activity.activeBackgroundCommandCount).toBe(1);
  });

  it('lists lastReadSeq and maxSeq and emits threads:updated on read', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-thread-reads-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: '/tmp/proj'
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code',
      title: 'Reads'
    });
    appendConversationThreadEvent(server.ctx.db, { threadId: thread.id, type: 'turn/started' });
    appendConversationThreadEvent(server.ctx.db, { threadId: thread.id, type: 'turn/completed' });

    const listed = await fetch(`${server.url}api/v1/threads`).then((response) => response.json()) as {
      threads: Array<{ id: string; lastReadSeq: number | null; maxSeq: number }>;
    };
    expect(listed.threads).toEqual([
      expect.objectContaining({ id: thread.id, lastReadSeq: null, maxSeq: 2 })
    ]);

    const emit = vi.spyOn(server.ctx.hub, 'emit');
    const read = await fetch(`${server.url}api/v1/threads/${thread.id}/read`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(read.status).toBe(200);
    await expect(read.json()).resolves.toMatchObject({ thread: { id: thread.id, lastReadSeq: 2, maxSeq: 2 } });
    expect(emit).toHaveBeenCalledWith('threads:updated', expect.objectContaining({
      id: thread.id,
      lastReadSeq: 2,
      maxSeq: 2
    }));

    const afterRead = await fetch(`${server.url}api/v1/threads`).then((response) => response.json()) as {
      threads: Array<{ id: string; lastReadSeq: number | null; maxSeq: number }>;
    };
    expect(afterRead.threads).toEqual([
      expect.objectContaining({ id: thread.id, lastReadSeq: 2, maxSeq: 2 })
    ]);
  });

  it('renames a thread and marks it unread', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-thread-header-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: '/tmp/proj'
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code',
      title: 'Hello'
    });

    const reserve = vi.spyOn(server.ctx.threadTitleNamer, 'reserve');
    const renamed = await fetch(`${server.url}api/v1/threads/${thread.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '  Hello 2  ' })
    });
    expect(renamed.status).toBe(200);
    await expect(renamed.json()).resolves.toMatchObject({ thread: { id: thread.id, title: 'Hello 2' } });
    expect(reserve).toHaveBeenCalledWith(thread.id);

    const blank = await fetch(`${server.url}api/v1/threads/${thread.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '   ' })
    });
    expect(blank.status).toBe(400);

    const emit = vi.spyOn(server.ctx.hub, 'emit');
    const unread = await fetch(`${server.url}api/v1/threads/${thread.id}/unread`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(unread.status).toBe(200);
    await expect(unread.json()).resolves.toMatchObject({ thread: { id: thread.id, lastReadSeq: -1 } });
    expect(emit).toHaveBeenCalledWith('threads:updated', expect.objectContaining({
      id: thread.id,
      lastReadSeq: -1
    }));

    const missingRename = await fetch(`${server.url}api/v1/threads/missing/`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Nope' })
    });
    expect(missingRename.status).toBe(404);

    const missingUnread = await fetch(`${server.url}api/v1/threads/missing/unread`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(missingUnread.status).toBe(404);
  });

  it('rejects explorer list-dir outside a registered project', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-fs-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-fs-proj-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [{
          id: 'proj-1',
          name: 'Alpha',
          path: projectRoot,
          createdAt: 1,
          lastActiveAt: 1
        }]
      })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const escaped = await fetch(`${server.url}api/v1/fs/list-dir`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/etc' })
    });
    expect(escaped.status).toBe(403);
    await expect(escaped.json()).resolves.toMatchObject({ code: 'path-escape' });

    const unknownPaths = await fetch(`${server.url}api/v1/projects/missing/paths`);
    expect(unknownPaths.status).toBe(404);
    await expect(unknownPaths.json()).resolves.toMatchObject({ code: 'unknown-project' });
  });

  it('forwards host file mutations through Host-RPC with defaults', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-files-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const rpc = vi.fn(async (input: { command: { type: string } }) => {
      if (input.command.type === 'host.write_file') {
        return { outcome: 'conflict', currentSha256: 'b'.repeat(64) };
      }
      if (input.command.type === 'host.read_path') {
        return {
          path: '/tmp/note.md',
          content: 'hello',
          contentEncoding: 'utf8',
          sizeBytes: 5,
          sha256: 'a'.repeat(64)
        };
      }
      if (input.command.type === 'host.list_paths') {
        return { paths: [], truncated: false };
      }
      return { ok: true };
    });
    server.ctx.hostHub.resolveHostId = () => 'host-1';
    server.ctx.hostHub.callHostOnlineRpc = rpc;

    const written = await fetch(`${server.url}api/v1/files/write`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/tmp/note.md', content: 'hello' })
    });
    expect(written.status).toBe(200);
    await expect(written.json()).resolves.toEqual({
      outcome: 'conflict',
      currentSha256: 'b'.repeat(64)
    });

    const mkdir = await fetch(`${server.url}api/v1/files/mkdir`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/tmp/dir' })
    });
    expect(mkdir.status).toBe(200);

    const listed = await fetch(`${server.url}api/v1/files/list`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/tmp' })
    });
    expect(listed.status).toBe(200);

    const paths = await fetch(`${server.url}api/v1/files/paths`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/tmp', includeFiles: true, includeDirectories: true })
    });
    expect(paths.status).toBe(200);

    const read = await fetch(`${server.url}api/v1/files/read`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/tmp/note.md' })
    });
    expect(read.status).toBe(200);

    const invalid = await fetch(`${server.url}api/v1/files/write`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'missing path' })
    });
    expect(invalid.status).toBe(400);

    expect(rpc.mock.calls.map((call) => call[0].command.type)).toEqual([
      'host.write_file',
      'host.mkdir',
      'host.list_paths',
      'host.list_paths',
      'host.read_path'
    ]);
    expect(rpc.mock.calls[0]?.[0].command).toMatchObject({
      contentEncoding: 'utf8',
      createParents: false
    });
  });

  it('renames a Codex thread on the live host after the product title write', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-codex-rename-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    providerHandles.push(
      registerThreadProvider('test', {
        id: 'codex',
        displayName: 'Codex',
        capabilities: {
          supportsServiceTier: false,
          fork: 'checkpoint',
          supportsThreadArchive: true,
          supportsThreadRename: true,
          permissionModes: ['full']
        }
      })
    );
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: '/tmp/proj'
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'codex',
      title: 'Hello'
    });
    const rpc = vi.fn(async () => ({ threadId: thread.id, renamed: true }));
    server.ctx.hostHub.callHostOnlineRpc = rpc;

    const renamed = await fetch(`${server.url}api/v1/threads/${thread.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Hello 2' })
    });
    expect(renamed.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith({
      hostId: host.id,
      command: {
        type: 'thread.rename',
        threadId: thread.id,
        environmentId: environment.id,
        title: 'Hello 2'
      }
    });
  });

  it('persists workspace order from POST /api/v1/projects/reorder', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-reorder-'));
    const projectA = mkdtempSync(join(tmpdir(), 'zcc-product-reorder-a-'));
    const projectB = mkdtempSync(join(tmpdir(), 'zcc-product-reorder-b-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [
          { id: 'proj-a', name: 'Alpha', path: projectA, createdAt: 1, lastActiveAt: 1 },
          { id: 'proj-b', name: 'Beta', path: projectB, createdAt: 2, lastActiveAt: 2 }
        ]
      })
    );
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({ version: 1, theme: 'dark', followUpsEnabled: true })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });

    const listed = await fetch(`${server.url}api/v1/projects`).then((response) => response.json());
    expect(listed.projects.map((project: { id: string }) => project.id)).toEqual(['proj-a', 'proj-b']);

    const reordered = await fetch(`${server.url}api/v1/projects/reorder`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderedIds: ['proj-b', 'proj-a'] })
    });
    expect(reordered.status).toBe(200);
    const body = await reordered.json() as { projects: Array<{ id: string; sortIndex?: number }> };
    expect(body.projects.map((project) => project.id)).toEqual(['proj-b', 'proj-a']);
    expect(body.projects.map((project) => project.sortIndex)).toEqual([0, 1]);

    const again = await fetch(`${server.url}api/v1/projects`).then((response) => response.json());
    expect(again.projects.map((project: { id: string }) => project.id)).toEqual(['proj-b', 'proj-a']);
  });

  it('stores and serves composer image attachments', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-attach-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-attach-proj-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [{ id: 'proj-1', name: 'Alpha', path: projectRoot, createdAt: 1, lastActiveAt: 1 }]
      })
    );
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 1, theme: 'dark' }));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });

    const form = new FormData();
    form.set('file', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), 'shot.png');
    const uploaded = await fetch(`${server.url}api/v1/projects/proj-1/attachments`, {
      method: 'POST',
      body: form
    });
    expect(uploaded.status).toBe(201);
    const body = await uploaded.json() as { type: string; path: string; name: string };
    expect(body).toMatchObject({ type: 'localImage', name: 'shot.png' });

    const content = await fetch(
      `${server.url}api/v1/projects/proj-1/attachments/content?path=${encodeURIComponent(body.path)}`
    );
    expect(content.status).toBe(200);
    expect(content.headers.get('content-type')).toBe('image/png');
    const bytes = new Uint8Array(await content.arrayBuffer());
    expect([...bytes]).toEqual([137, 80, 78, 71]);

    const escaped = await fetch(
      `${server.url}api/v1/projects/proj-1/attachments/content?path=${encodeURIComponent('../secret.png')}`
    );
    expect(escaped.status).toBe(400);

    const missingPath = await fetch(`${server.url}api/v1/projects/proj-1/attachments/content`);
    expect(missingPath.status).toBe(400);

    const unknownGet = await fetch(`${server.url}api/v1/projects/missing/attachments/content?path=shot.png`);
    expect(unknownGet.status).toBe(404);

    const unknownForm = new FormData();
    unknownForm.set('file', new Blob([new Uint8Array([1])], { type: 'image/png' }), 'shot.png');
    const unknownProject = await fetch(`${server.url}api/v1/projects/missing/attachments`, {
      method: 'POST',
      body: unknownForm
    });
    expect(unknownProject.status).toBe(404);

    const jsonRejected = await fetch(`${server.url}api/v1/projects/proj-1/attachments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(jsonRejected.status).toBe(415);

    const missingFile = new FormData();
    missingFile.set('prompt', 'hello');
    const missing = await fetch(`${server.url}api/v1/projects/proj-1/attachments`, {
      method: 'POST',
      body: missingFile
    });
    expect(missing.status).toBe(400);
  });

  it('transcribes voice over multipart when a host is connected', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-voice-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 1, theme: 'dark', voiceInputEnabled: true }));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });

    const disabled = await fetch(`${server.url}api/v1/system/voice-status`).then((response) => response.json());
    expect(disabled).toEqual({ enabled: false, reason: 'no_host' });

    const rpc = vi.fn(async () => ({ model: 'gpt-transcribe', text: 'hello from voice' }));
    server.ctx.hostHub.connectedHostIds = () => ['host-1'];
    server.ctx.hostHub.resolveHostId = () => 'host-1';
    server.ctx.hostHub.callHostOnlineRpc = rpc;

    const enabled = await fetch(`${server.url}api/v1/system/voice-status`).then((response) => response.json());
    expect(enabled).toEqual({ enabled: true, reason: null });

    const form = new FormData();
    form.set('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }), 'recording.webm');
    const transcribed = await fetch(`${server.url}api/v1/system/voice-transcription`, {
      method: 'POST',
      body: form
    });
    expect(transcribed.status).toBe(200);
    await expect(transcribed.json()).resolves.toEqual({ text: 'hello from voice' });
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({ type: 'codex.voice.transcribe' })
    }));

    const jsonRejected = await fetch(`${server.url}api/v1/system/voice-transcription`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(jsonRejected.status).toBe(415);

    const missingFile = new FormData();
    missingFile.set('prompt', 'hello');
    const missing = await fetch(`${server.url}api/v1/system/voice-transcription`, {
      method: 'POST',
      body: missingFile
    });
    expect(missing.status).toBe(400);

    server.ctx.hostHub.callHostOnlineRpc = vi.fn(async () => {
      throw Object.assign(new Error('missing'), { code: 'codex_auth_missing' });
    });
    const formAuth = new FormData();
    formAuth.set('file', new Blob([new Uint8Array([1])], { type: 'audio/webm' }), 'recording.webm');
    const authMissing = await fetch(`${server.url}api/v1/system/voice-transcription`, {
      method: 'POST',
      body: formAuth
    });
    expect(authMissing.status).toBe(501);

    server.ctx.hostHub.connectedHostIds = () => [];
    server.ctx.hostHub.resolveHostId = () => {
      throw new HostUnavailableError();
    };
    const formDown = new FormData();
    formDown.set('file', new Blob([new Uint8Array([1])], { type: 'audio/webm' }), 'recording.webm');
    const down = await fetch(`${server.url}api/v1/system/voice-transcription`, {
      method: 'POST',
      body: formDown
    });
    expect(down.status).toBe(503);

    // Server-side enforcement: the Experimental toggle off refuses both routes.
    server.ctx.config.getConfig = () => ({ voiceInputEnabled: false }) as ReturnType<typeof server.ctx.config.getConfig>;
    server.ctx.hostHub.connectedHostIds = () => ['host-1'];
    server.ctx.hostHub.resolveHostId = () => 'host-1';
    const offStatus = await fetch(`${server.url}api/v1/system/voice-status`).then((response) => response.json());
    expect(offStatus).toEqual({ enabled: false, reason: 'disabled' });
    const formOff = new FormData();
    formOff.set('file', new Blob([new Uint8Array([1])], { type: 'audio/webm' }), 'recording.webm');
    const off = await fetch(`${server.url}api/v1/system/voice-transcription`, { method: 'POST', body: formOff });
    expect(off.status).toBe(403);
    await expect(off.json()).resolves.toMatchObject({ error: 'voice_disabled' });

    const originForm = new FormData();
    originForm.set('file', new Blob([new Uint8Array([1])], { type: 'audio/webm' }), 'recording.webm');
    const originDenied = await fetch(`${server.url}api/v1/system/voice-transcription`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
      body: originForm
    });
    expect(originDenied.status).toBe(403);

    const oversized = await fetch(`${server.url}api/v1/system/voice-transcription`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: Buffer.alloc(26 * 1024 * 1024, 1)
    });
    expect(oversized.status).toBe(403);
    await expect(oversized.json()).resolves.toMatchObject({ error: 'voice_disabled' });
  });

  it('serves environment diff file TOC and per-file patches', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-diff-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: '/tmp/proj',
      status: 'ready'
    });
    const rpc = vi.fn(async (input: { command: { type: string; paths?: string[] } }) => {
      if (input.command.type === 'workspace.diffFiles') {
        return {
          files: [{
            path: 'src/a.ts',
            previousPath: null,
            statusLetter: 'M',
            additions: 2,
            deletions: 1,
            binary: false,
            origin: 'tracked'
          }],
          shortstat: '1 file changed, 2 insertions(+), 1 deletion(-)',
          mergeBaseRef: null,
          truncated: false
        };
      }
      if (input.command.type === 'workspace.diffPatch') {
        return {
          patches: (input.command.paths ?? ['src/a.ts']).map((path) => ({
            path,
            patch: `diff --git a/${path} b/${path}\n+ok\n`,
            truncated: false
          }))
        };
      }
      throw new Error(`unexpected command ${input.command.type}`);
    });
    server.ctx.hostHub.connectedHostIds = () => [host.id];
    server.ctx.hostHub.resolveHostId = () => host.id;
    server.ctx.hostHub.callHostOnlineRpc = rpc;

    const files = await fetch(`${server.url}api/v1/environments/${environment.id}/diff/files`);
    expect(files.status).toBe(200);
    const filesBody = await files.json() as {
      outcome: string;
      files: Array<{ path: string; changeKind: string; loadMode: string }>;
      initialPatches: Array<{ path: string }>;
    };
    expect(filesBody.outcome).toBe('available');
    expect(filesBody.files[0]).toMatchObject({ path: 'src/a.ts', changeKind: 'modified', loadMode: 'auto' });
    expect(filesBody.initialPatches[0]?.path).toBe('src/a.ts');
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({ type: 'workspace.diffFiles' })
    }));

    const patch = await fetch(`${server.url}api/v1/environments/${environment.id}/diff/patch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: ['src/a.ts'] })
    });
    expect(patch.status).toBe(200);
    await expect(patch.json()).resolves.toMatchObject({
      outcome: 'available',
      patches: [{ path: 'src/a.ts', truncated: false }]
    });
  });

  it('lists and kills confined workspace processes', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-procs-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-proc-root-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [{ id: 'proj-1', name: 'Alpha', path: projectRoot, createdAt: 1, lastActiveAt: 1 }]
      })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: projectRoot,
      status: 'ready',
      workspaceProvisionType: 'unmanaged'
    });
    const rpc = vi.fn(async (input: { command: { type: string; pids?: number[]; workspacePath?: string } }) => {
      if (input.command.type === 'workspace.processes.list') {
        return {
          processes: [{ pid: 4242, cwd: projectRoot, command: 'vite' }],
          truncated: false,
          supported: true
        };
      }
      if (input.command.type === 'workspace.processes.kill') {
        return {
          killed: (input.command.pids ?? []).map((pid) => ({ pid, cwd: projectRoot, command: 'vite' }))
        };
      }
      throw new Error(`unexpected command ${input.command.type}`);
    });
    server.ctx.hostHub.connectedHostIds = () => [host.id];
    server.ctx.hostHub.resolveHostId = () => host.id;
    server.ctx.hostHub.callHostOnlineRpc = rpc;

    const missing = await fetch(`${server.url}api/v1/projects/missing/processes`);
    expect(missing.status).toBe(404);

    const listed = await fetch(`${server.url}api/v1/projects/proj-1/processes`);
    expect(listed.status).toBe(200);
    await expect(listed.json()).resolves.toMatchObject({
      processes: [{ pid: 4242, command: 'vite' }],
      supported: true
    });

    const implicit = await fetch(`${server.url}api/v1/projects/proj-1/processes/kill`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(implicit.status).toBe(400);

    const killed = await fetch(`${server.url}api/v1/environments/${environment.id}/processes/kill`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pids: [4242] })
    });
    expect(killed.status).toBe(200);
    await expect(killed.json()).resolves.toMatchObject({
      killed: [{ pid: 4242, command: 'vite' }]
    });
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'workspace.processes.kill',
        pids: [4242],
        workspacePath: projectRoot
      })
    }));

    const unknownEnv = await fetch(`${server.url}api/v1/environments/missing/processes`);
    expect(unknownEnv.status).toBe(404);
  });

  it('provisions a project environment without creating a thread', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-env-provision-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-env-project-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({
      version: 1,
      projects: [{
        id: 'proj-1',
        name: 'Alpha',
        path: projectRoot,
        createdAt: 1,
        lastActiveAt: 1
      }]
    }));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const invalid = await fetch(`${server.url}api/v1/projects/proj-1/environments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace: { kind: 'nope' } })
    });
    expect(invalid.status).toBe(400);

    const unknown = await fetch(`${server.url}api/v1/projects/missing/environments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace: { kind: 'worktree' } })
    });
    expect(unknown.status).toBe(404);

    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const targetPath = join(dataDir, 'worktrees', 'env-cli', 'repo');
    server.ctx.hostHub.connectedHostIds = () => [host.id];
    server.ctx.hostHub.resolveHostId = () => host.id;
    server.ctx.hostHub.ensureHostSessionReady = () => ({}) as never;
    server.ctx.hostHub.callHostOnlineRpc = vi.fn(async (input: { command: { type: string; targetPath?: string } }) => {
      if (input.command.type === 'host.browse_directory') {
        return { directory: projectRoot };
      }
      if (input.command.type === 'environment.provision') {
        return {
          path: input.command.targetPath ?? targetPath,
          isGitRepo: true,
          isWorktree: true,
          branchName: 'zcc/env',
          defaultBranch: 'main'
        };
      }
      throw new Error(`unexpected command ${input.command.type}`);
    });

    const created = await fetch(`${server.url}api/v1/projects/proj-1/environments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace: { kind: 'worktree' }, hostId: host.id })
    });
    expect(created.status).toBe(201);
    const body = await created.json() as {
      environment: { id: string; path: string; workspaceProvisionType: string; projectId: string };
    };
    expect(body.environment.projectId).toBe('proj-1');
    expect(body.environment.workspaceProvisionType).toBe('managed-worktree');
    expect(body.environment.path).toContain('/worktrees/');
    const threads = await fetch(`${server.url}api/v1/threads`);
    const threadBody = await threads.json() as { threads?: unknown[] };
    expect(threadBody.threads ?? []).toEqual([]);
  });
});

describe('product HTTP project clone hostId', () => {
  it.each([false, true])('clones onto the primary host with another machine connected: %s', async (withSecondary) => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-clone-primary-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({ version: 1, theme: 'dark', followUpsEnabled: true })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, {
      name: 'laptop',
      hostKeyHash: 'p'.repeat(64),
      isPrimary: true
    });
    expect(host.isPrimary).toBe(true);
    const clonedPath = mkdtempSync(join(tmpdir(), 'zcc-clone-primary-repo-'));
    const secondary = withSecondary ? upsertHost(server.ctx.db, {
      name: 'buildbox', hostKeyHash: 'r'.repeat(64), isPrimary: false
    }) : undefined;
    server.ctx.hostHub.connectedHostIds = () => secondary ? [secondary.id, host.id] : [host.id];
    const resolve = vi.fn((id?: string) => {
      if (!id && secondary) throw new AmbiguousHostError();
      return id ?? host.id;
    });
    server.ctx.hostHub.resolveHostId = resolve;
    server.ctx.hostHub.callHostOnlineRpc = vi.fn(async () => ({
      path: clonedPath,
      gitRemoteUrl: 'https://github.com/example/demo.git'
    }));

    const response = await fetch(`${server.url}api/v1/projects/clone`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/example/demo.git' })
    });
    expect(response.status).toBe(201);
    const body = await response.json() as { project: { path: string; hostId?: string } };
    expect(body.project.path).toBe(realpathSync(clonedPath));
    expect(body.project.hostId).toBeUndefined();
    expect(resolve).toHaveBeenCalledWith(host.id);
    expect(server.ctx.hostHub.callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({ hostId: host.id }));
  });

  it.each([false, true])('does not clone on a secondary when the primary is unavailable (registered: %s)', async (registered) => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-clone-primary-offline-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    if (registered) upsertHost(server.ctx.db, {
      id: 'primary', name: 'laptop', hostKeyHash: 'p'.repeat(64), isPrimary: true
    });
    upsertHost(server.ctx.db, { id: 'secondary', name: 'buildbox', hostKeyHash: 'r'.repeat(64), isPrimary: false });
    const resolve = vi.fn((id?: string) => {
      if (id === 'primary') throw new HostUnavailableError('Primary offline');
      return id ?? 'secondary';
    });
    server.ctx.hostHub.resolveHostId = resolve;
    const rpc = vi.fn();
    server.ctx.hostHub.callHostOnlineRpc = rpc;
    const response = await fetch(`${server.url}api/v1/projects/clone`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/example/demo.git' })
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'host-unavailable' });
    if (registered) expect(resolve).toHaveBeenCalledWith('primary');
    else expect(resolve).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(server.ctx.projects.list()).toEqual([]);
  });

  it('persists hostId when cloning onto a non-primary host', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-clone-remote-'));
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({ version: 1, theme: 'dark', followUpsEnabled: true })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    upsertHost(server.ctx.db, {
      name: 'laptop',
      hostKeyHash: 'p'.repeat(64),
      isPrimary: true
    });
    const remote = upsertHost(server.ctx.db, {
      name: 'buildbox',
      hostKeyHash: 'r'.repeat(64),
      isPrimary: false
    });
    expect(remote.isPrimary).toBe(false);
    const clonedPath = join(dataDir, 'remote-checkout', 'demo');
    mkdirSync(clonedPath, { recursive: true });
    server.ctx.hostHub.connectedHostIds = () => [remote.id];
    const resolve = vi.fn((id?: string) => id ?? remote.id);
    server.ctx.hostHub.resolveHostId = resolve;
    server.ctx.hostHub.callHostOnlineRpc = vi.fn(async () => ({
      path: clonedPath,
      gitRemoteUrl: 'https://github.com/example/demo.git'
    }));

    const response = await fetch(`${server.url}api/v1/projects/clone`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/example/demo.git', hostId: remote.id })
    });
    expect(response.status).toBe(201);
    const body = await response.json() as { project: { path: string; hostId?: string } };
    expect(body.project.path).toBe(clonedPath);
    expect(body.project.hostId).toBe(remote.id);
    expect(resolve).toHaveBeenCalledWith(remote.id);
  });
});

describe('product HTTP thread reasoning', () => {
  it('imports reasoningLevelSchema so create/send can parse the picker value', () => {
    const source = readFileSync(new URL('./product-api.ts', import.meta.url), 'utf8');
    expect(source).toContain("from '@zana-ai/zcc-domain/thread-runtime'");
    expect(source).toContain('reasoningLevelSchema');
    expect(source).toContain('parseReasoningLevel(body.reasoningLevel)');
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/plan/cancel')");
    expect(source).toContain('cancelConversationPlan');
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/plan')");
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/plan/tasks')");
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/next-turn/flush')");
    expect(source).toContain('flushHeldConversationSends');
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/next-turn/:itemId')");
    expect(source).toContain('dropDeferredConversationMessage');
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/next-turn/:itemId/edit-hold')");
    expect(source).toContain('holdDeferredConversationMessageForEdit');
    expect(source).toContain('releaseDeferredConversationMessageEditHold');
    expect(source).toContain('saveDeferredConversationMessageEdit');
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/compact')");
    expect(source).toContain('compactConversation');
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/background/stop')");
    expect(source).toContain('stopConversationBackgroundTasks');
    expect(source).toContain("path === '/api/v1/threads/search'");
    expect(source).toContain("path === '/api/v1/threads/resolve-mentions'");
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/prompt-history')");
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/pin')");
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/child-summary')");
    expect(source).toContain("routeParams(path, '/api/v1/threads/:id/plugin-metadata')");
  });
});

describe('product HTTP plugin thread metadata', () => {
  it('gets and patches per-plugin namespaces without leaking them onto thread GET', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-plugin-meta-http-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: '/tmp/proj'
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code'
    });
    const missing = await fetch(
      `${server.url}api/v1/threads/${thread.id}/plugin-metadata?pluginId=notes`
    );
    expect(missing.status).toBe(200);
    await expect(missing.json()).resolves.toEqual({});
    const patched = await fetch(`${server.url}api/v1/threads/${thread.id}/plugin-metadata`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pluginId: 'notes', set: { ticket: 'W-1' }, remove: ['stale'] })
    });
    expect(patched.status).toBe(200);
    await expect(patched.json()).resolves.toEqual({ ticket: 'W-1' });
    const stored = await fetch(
      `${server.url}api/v1/threads/${thread.id}/plugin-metadata?pluginId=notes`
    );
    await expect(stored.json()).resolves.toEqual({ ticket: 'W-1' });
    const threadGet = await fetch(`${server.url}api/v1/threads/${thread.id}`);
    const threadBody = await threadGet.json() as { thread: Record<string, unknown> };
    expect(threadBody.thread).not.toHaveProperty('pluginMetadata');
    expect(threadBody.thread.id).toBe(thread.id);
    const badQuery = await fetch(`${server.url}api/v1/threads/${thread.id}/plugin-metadata`);
    expect(badQuery.status).toBe(400);
    const overlap = await fetch(`${server.url}api/v1/threads/${thread.id}/plugin-metadata`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pluginId: 'notes', set: { ticket: 'W-2' }, remove: ['ticket'] })
    });
    expect(overlap.status).toBe(400);
    const seed = await fetch(`${server.url}api/v1/threads/${thread.id}/plugin-metadata`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pluginId: 'notes', set: { keep: 'x'.repeat(200_000) } })
    });
    expect(seed.status).toBe(200);
    const tooLarge = await fetch(`${server.url}api/v1/threads/${thread.id}/plugin-metadata`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pluginId: 'notes', set: { extra: 'y'.repeat(80_000) } })
    });
    expect(tooLarge.status).toBe(413);
    const stillThere = await fetch(
      `${server.url}api/v1/threads/${thread.id}/plugin-metadata?pluginId=notes`
    );
    await expect(stillThere.json()).resolves.toEqual({
      ticket: 'W-1',
      keep: 'x'.repeat(200_000)
    });
    const child = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code',
      parentThreadId: thread.id,
      originKind: 'fork'
    });
    const inherited = await fetch(
      `${server.url}api/v1/threads/${child.id}/plugin-metadata?pluginId=notes`
    );
    await expect(inherited.json()).resolves.toEqual({});
  });
});

describe('product HTTP plugin side-panel conversations', () => {
  it('rechecks record access when listing, opening or sending to a record-bound conversation', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-record-http-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0 } });
    const project = await server.ctx.projects.add(dataDir);
    const host = upsertHost(server.ctx.db, { name: 'Local', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: project.id,
      hostId: host.id,
      path: dataDir
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: project.id,
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'codex',
      title: 'Prepare account review',
      originPluginId: 'assistant'
    });
    const mention = { providerId: 'records', itemId: 'sample-org/account-1' };
    const page = {
      pluginId: 'crm',
      panel: 'sales',
      projectId: project.id,
      page: { title: 'Account', mention }
    };
    const resourceKey = createHash('sha256')
      .update(JSON.stringify([page.pluginId, mention.providerId, mention.itemId]))
      .digest('hex');
    bindRecordConversation(server.ctx.db, thread.id, {
      page,
      key: 'default',
      resourceKey,
      firstRequestId: 'request-1'
    });
    markRecordDispatchStarted(server.ctx.db, thread.id);
    const resolveMention = vi.fn().mockResolvedValue({ ok: true, context: 'Allowed account' });
    server.ctx.plugins = { status: () => 'running', resolveMention, get: () => ({ name: 'CRM' }) } as never;
    const threadUrl = server.url + 'api/v1/threads/' + thread.id;
    const post = (url: string, body: unknown) =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
    const related = () => post(server!.url + 'api/v1/record-conversations', { page });
    expect(await (await fetch(threadUrl + '/record-context')).json()).toEqual({ ok: true, page });
    expect(await (await related()).json()).toMatchObject({
      ok: true,
      threads: [{ id: thread.id, title: 'Prepare account review' }]
    });
    expect(await (await post(threadUrl + '/open-as-thread', {})).json()).toMatchObject({
      thread: { id: thread.id }
    });
    resolveMention.mockResolvedValue({ ok: false, error: 'Access revoked' });
    expect((await fetch(threadUrl + '/record-context')).status).toBe(403);
    expect((await related()).status).toBe(403);
    expect((await post(threadUrl + '/open-as-thread', {})).status).toBe(403);
    expect((await post(threadUrl + '/send', { input: 'Another question', pageContext: page })).status).toBe(
      403
    );
    expect(resolveMention).toHaveBeenCalledWith({ pluginId: 'crm', itemId: 'records:sample-org/account-1' });
    resolveMention.mockRejectedValue(Error('Source temporarily unavailable'));
    expect((await related()).ok).toBe(false);
    expect((await post(threadUrl + '/open-as-thread', {})).ok).toBe(false);
  });

  it('lists a panel\'s conversations and opens one as a thread', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-panel-threads-http-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    server.ctx.plugins = { get: (id: string) => (id === 'notes' ? { id } : undefined) } as never;
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, { projectId: 'proj-1', hostId: host.id, path: '/tmp/proj' });
    const make = (originPluginId: string | null) => createConversationThread(server!.ctx.db, {
      projectId: 'proj-1', hostId: host.id, environmentId: environment.id, providerId: 'claude-code',
      originPluginId, visibility: 'hidden'
    });
    const panelThread = make('notes');
    insertThreadPluginMetadata(server.ctx.db, { threadId: panelThread.id, pluginId: 'notes', metadata: { panelAgent: { panel: 'board' } } });
    const plain = make(null);

    const listed = await fetch(`${server.url}api/v1/plugins/notes/panel-threads?panel=board`);
    expect(listed.status).toBe(200);
    const body = await listed.json() as { threads: Array<{ id: string; visibility: string }> };
    expect(body.threads.map((row) => [row.id, row.visibility])).toEqual([[panelThread.id, 'hidden']]);
    expect((await fetch(`${server.url}api/v1/plugins/ghost/panel-threads`)).status).toBe(404);
    expect((await fetch(`${server.url}api/v1/plugins/notes/panel-threads?limit=0`)).status).toBe(400);

    const scoped = make('notes');
    insertThreadPluginMetadata(server.ctx.db, { threadId: scoped.id, pluginId: 'notes', metadata: { panelAgent: { panel: 'board', view: 'force-app/Support.agent' } } });
    const otherScript = make('notes');
    insertThreadPluginMetadata(server.ctx.db, { threadId: otherScript.id, pluginId: 'notes', metadata: { panelAgent: { panel: 'board', view: 'force-app/Quote.agent' } } });
    const otherProject = make('notes');
    server.ctx.db.sqlite.prepare('UPDATE threads SET project_id = ? WHERE id = ?').run('proj-2', otherProject.id);
    insertThreadPluginMetadata(server.ctx.db, { threadId: otherProject.id, pluginId: 'notes', metadata: { panelAgent: { panel: 'board', view: 'force-app/Support.agent' } } });
    const filtered = await fetch(`${server.url}api/v1/plugins/notes/panel-threads?panel=board&projectId=proj-1&view=force-app%2FSupport.agent&limit=1`);
    expect(filtered.status).toBe(200);
    expect(((await filtered.json()) as { threads: Array<{ id: string }> }).threads.map(row => row.id)).toEqual([scoped.id]);
    expect((await fetch(`${server.url}api/v1/plugins/notes/panel-threads?projectId=`)).status).toBe(400);
    expect((await fetch(`${server.url}api/v1/plugins/notes/panel-threads?view=%0A`)).status).toBe(400);

    const updated: unknown[] = [];
    const dispose = server.ctx.hub.subscribe('threads:updated', (payload) => updated.push(payload));
    const post = (id: string) => fetch(`${server!.url}api/v1/threads/${id}/open-as-thread`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
    });
    expect((await post('missing')).status).toBe(404);
    expect((await post(plain.id)).status).toBe(409);
    const opened = await post(panelThread.id);
    dispose();
    expect(opened.status).toBe(200);
    await expect(opened.json()).resolves.toMatchObject({ thread: { id: panelThread.id, visibility: 'visible' } });
    expect(updated).toEqual([expect.objectContaining({ id: panelThread.id, visibility: 'visible' })]);
  });
});

describe('product HTTP plugins', () => {
  it('routes plugin packs through the shared Origin and mutation content-type guards', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugin-packs-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const identity = { marketplaceSource: 'path:/catalog', packId: 'starter' };
    const list = vi.fn(() => [{ identity }]);
    const plan = vi.fn(async () => ({ identity, planId: 'review' }));
    server.ctx.plugins = { pluginPacks: { list, plan } } as never;
    const url = `${server.url}api/v1/plugin-packs`;
    const listed = await fetch(url);
    expect(listed.status).toBe(200);
    await expect(listed.json()).resolves.toEqual([{ identity }]);
    expect(list).toHaveBeenCalledOnce();

    const hostile = await fetch(`${url}/plan`, {
      method: 'POST', headers: { Origin: 'https://evil.example', 'content-type': 'application/json' }, body: JSON.stringify(identity)
    });
    expect(hostile.status).toBe(403);
    const nonJson = await fetch(`${url}/plan`, {
      method: 'POST', headers: { Origin: 'http://127.0.0.1:5173', 'content-type': 'text/plain' }, body: JSON.stringify(identity)
    });
    expect(nonJson.status).toBe(415);
    expect(plan).not.toHaveBeenCalled();

    const reviewed = await fetch(`${url}/plan`, {
      method: 'POST', headers: { Origin: 'http://127.0.0.1:5173', 'content-type': 'application/json' }, body: JSON.stringify(identity)
    });
    expect(reviewed.status).toBe(200);
    await expect(reviewed.json()).resolves.toEqual({ identity, planId: 'review' });
    expect(plan).toHaveBeenCalledWith(identity);

    server.ctx.plugins = undefined as never;
    expect((await fetch(url)).status).toBe(503);
  });

  it('keeps contributions usable before plugin metadata and optional themes are ready', async () => {
    server = await startTestProductServer({
      dataDir: mkdtempSync(join(tmpdir(), 'zcc-product-partial-catalogue-')),
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const snapshot = vi.fn().mockReturnValueOnce(undefined).mockReturnValueOnce([
      { id: 'tools', name: 'Tools', enabled: true, skillNames: ['inspect'] },
      { id: 'pending', name: 'Pending', enabled: true, themes: undefined }
    ]);
    server.ctx.plugins = { snapshot } as never;
    const url = `${server.url}api/v1/plugins/contributions`;
    const empty = { cliCommands: [], mentionProviders: [], themes: [], pluginSkills: [] };
    await expect((await fetch(url)).json()).resolves.toEqual(empty);
    await expect((await fetch(url)).json()).resolves.toEqual({
      ...empty,
      pluginSkills: [{ pluginId: 'tools', name: 'Tools', skillNames: ['inspect'] }]
    });
    expect(snapshot).toHaveBeenCalledTimes(2);
  });

  it('lists contributions and dispatches plugin CLI and HTTP', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugins-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const theme = { id: 'light', name: 'Light', pluginId: 'hello', cssUrl: '/hello/light.css' };
    const snapshot = vi.fn(() => [{ id: 'hello', name: 'Hello', enabled: true, themes: [theme], skillNames: ['hello'] }]);
    server.ctx.plugins = {
      list: () => [{ id: 'hello' }],
      cliContributions: () => [{ pluginId: 'hello', name: 'hello', summary: 'Say hello', commands: [] }],
      runCliCommand: async (_id: string, argv: string[]) => ({
        exitCode: 0,
        stdout: `hello ${argv.join(' ')}\n`,
        stderr: ''
      }),
      dispatchHttp: async (_id: string, request: { path: string }) => ({
        json: { path: request.path }
      }),
      mentionProviders: () => [],
      snapshot
    } as never;

    const listed = await fetch(`${server.url}api/v1/plugins`);
    await expect(listed.json()).resolves.toEqual({ plugins: [{ id: 'hello' }] });

    const contributions = await fetch(`${server.url}api/v1/plugins/contributions`);
    await expect(contributions.json()).resolves.toEqual({
      cliCommands: [{ pluginId: 'hello', name: 'hello', summary: 'Say hello', commands: [] }],
      mentionProviders: [],
      themes: [theme],
      pluginSkills: [{ pluginId: 'hello', name: 'Hello', skillNames: ['hello'] }]
    });
    expect(snapshot).toHaveBeenCalledOnce();
    snapshot.mockReturnValueOnce([]);
    const refreshed = await fetch(`${server.url}api/v1/plugins/contributions`);
    await expect(refreshed.json()).resolves.toMatchObject({ themes: [], pluginSkills: [] });
    expect(snapshot).toHaveBeenCalledTimes(2);

    const cli = await fetch(`${server.url}api/v1/plugins/hello/cli`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ argv: ['world'] })
    });
    await expect(cli.json()).resolves.toMatchObject({ exitCode: 0, stdout: 'hello world\n' });

    const http = await fetch(`${server.url}api/v1/plugins/hello/http/ping`);
    await expect(http.json()).resolves.toEqual({ path: '/ping' });
  });

  it('lists conversation starters and passes only a registered project id to plugins', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-starters-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const project = await server.ctx.projects.add(dataDir);
    const row = { key: 'github:reviews', pluginId: 'github', id: 'reviews', title: 'Catch up on my reviews', prompt: 'p', sources: ['GitHub'], order: 10, signal: { value: '3', label: 'waiting on you' } };
    const conversationStarters = vi.fn(async () => [row]);
    server.ctx.plugins = { conversationStarters } as never;

    const listed = await fetch(`${server.url}api/v1/starters?projectId=${encodeURIComponent(project.id)}&refresh=1`);
    const body = await listed.json() as { starters: unknown[]; updatedAt: number };
    expect(body.starters).toEqual([row]);
    expect(typeof body.updatedAt).toBe('number');
    expect(conversationStarters).toHaveBeenLastCalledWith({ projectId: project.id, refresh: true });

    await fetch(`${server.url}api/v1/starters?projectId=not-a-project`);
    expect(conversationStarters).toHaveBeenLastCalledWith({ projectId: null, refresh: false });

    server.ctx.plugins = undefined as never;
    const none = await fetch(`${server.url}api/v1/starters`);
    await expect(none.json()).resolves.toMatchObject({ starters: [] });
  });

  it('evaluates project-tab availability through the real HTTP route (OBL-006)', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugin-tab-availability-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const evaluateProjectTabAvailability = vi.fn(async (args: { pluginId: string; tabId: string; projectId: string }) =>
      args.projectId === 'enabled-project' ? { available: true } : { available: false, reason: 'not enabled for this project' }
    );
    server.ctx.plugins = { evaluateProjectTabAvailability } as never;

    const available = await fetch(`${server.url}api/v1/plugins/hello/project-tab-availability`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tabId: 'main', projectId: 'enabled-project' })
    });
    await expect(available.json()).resolves.toEqual({ available: true });
    expect(evaluateProjectTabAvailability).toHaveBeenCalledWith({ pluginId: 'hello', tabId: 'main', projectId: 'enabled-project' });

    const unavailable = await fetch(`${server.url}api/v1/plugins/hello/project-tab-availability`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tabId: 'main', projectId: 'other-project' })
    });
    await expect(unavailable.json()).resolves.toEqual({ available: false, reason: 'not enabled for this project' });

    const missingField = await fetch(`${server.url}api/v1/plugins/hello/project-tab-availability`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tabId: 'main' })
    });
    expect(missingField.status).toBe(400);
    await expect(missingField.json()).resolves.toMatchObject({ ok: false, code: 'invalid-request' });

    server.ctx.plugins = undefined as never;
    const noPluginHost = await fetch(`${server.url}api/v1/plugins/hello/project-tab-availability`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tabId: 'main', projectId: 'enabled-project' })
    });
    expect(noPluginHost.status).toBe(503);
    await expect(noPluginHost.json()).resolves.toMatchObject({ ok: false, code: 'plugin-host-unavailable' });
  });

  it('lists enabled plugin skills on contributions and the project command catalog', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugin-skills-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    server.ctx.plugins = {
      snapshot: () => [
        {
          id: 'salesforce',
          name: 'Salesforce',
          enabled: true,
          skillNames: ['salesforce-dx', 'salesforce-constitution'],
          themes: []
        },
        {
          id: 'off',
          name: 'Off',
          enabled: false,
          skillNames: ['hidden'],
          themes: []
        }
      ]
    } as never;

    const contributions = await fetch(`${server.url}api/v1/plugins/contributions`);
    await expect(contributions.json()).resolves.toMatchObject({
      pluginSkills: [{
        pluginId: 'salesforce',
        name: 'Salesforce',
        skillNames: ['salesforce-dx', 'salesforce-constitution']
      }]
    });

    const commands = await fetch(`${server.url}api/v1/projects/proj-1/commands`);
    const body = await commands.json() as { commands: Array<{ name: string; pluginId?: string; description?: string }> };
    expect(body.commands).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: '/salesforce-dx',
        pluginId: 'salesforce',
        description: 'Salesforce'
      }),
      expect.objectContaining({
        name: '/salesforce-constitution',
        pluginId: 'salesforce',
        description: 'Salesforce'
      })
    ]));
    expect(body.commands.some((row) => row.name === '/hidden')).toBe(false);
  });

  it('lists redacted plugin-app snapshots and toggles enable/disable', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugin-apps-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const enabled = new Map<string, boolean>([['docs', true]]);
    const snapshotRow = {
      id: 'docs',
      name: 'Docs',
      description: 'library',
      icon: 'Library',
      enabled: true,
      provenance: 'builtin' as const,
      status: 'running' as const,
      appEntry: './app.js',
      appUrl: '/plugins/docs/app.js',
      npmResolvedVersion: null,
      gitResolvedCommit: null,
      source: 'builtin:docs',
      projectTab: { label: 'Library', global: true },
      skillNames: [],
      mcpServers: [],
      extra: {},
      themes: []
    };
    server.ctx.plugins = {
      list: () => [{ id: 'docs', rootDir: '/secret/plugins/docs' }],
      snapshot: () => [{ ...snapshotRow, enabled: enabled.get('docs') === true }],
      enable: async (id: string) => {
        if (!enabled.has(id)) throw new Error(`plugin not installed: ${id}`);
        enabled.set(id, true);
        return { id };
      },
      disable: async (id: string) => {
        if (!enabled.has(id)) throw new Error(`plugin not installed: ${id}`);
        enabled.set(id, false);
        return { id };
      }
    } as never;

    const listed = await fetch(`${server.url}api/v1/plugin-apps`);
    const body = await listed.json() as { apps: Array<{ id: string; source?: string; rootDir?: string }> };
    expect(body.apps).toEqual([
      {
        id: 'docs',
        name: 'Docs',
        description: 'library',
        icon: 'Library',
        enabled: true,
        provenance: 'builtin',
        status: 'running',
        appUrl: '/plugins/docs/app.js',
        projectTab: { label: 'Library', global: true },
        skillNames: [],
        mcpServers: []
      }
    ]);
    expect(body.apps[0]).not.toHaveProperty('rootDir');
    expect(body.apps[0]).not.toHaveProperty('source');

    const missingType = await fetch(`${server.url}api/v1/plugin-apps/docs/disable`, {
      method: 'POST'
    });
    expect(missingType.status).toBe(415);

    const disable = await fetch(`${server.url}api/v1/plugin-apps/docs/disable`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' }
    });
    await expect(disable.json()).resolves.toEqual({ ok: true, value: true });
    const after = await fetch(`${server.url}api/v1/plugin-apps`);
    await expect(after.json()).resolves.toMatchObject({ apps: [{ id: 'docs', enabled: false }] });

    const missing = await fetch(`${server.url}api/v1/plugin-apps/missing/enable`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' }
    });
    expect(missing.status).toBe(404);
  });

  it('removes a plugin app through POST /plugin-apps/:id/remove', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugin-remove-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const apps = new Map([['docs', true]]);
    server.ctx.plugins = {
      snapshot: () =>
        [...apps.keys()].map((id) => ({
          id,
          name: 'Docs',
          description: 'library',
          icon: 'Library',
          enabled: true,
          provenance: 'builtin',
          status: 'running',
          appUrl: '/plugins/docs/app.js'
        })),
      remove: async (id: string) => {
        if (!apps.has(id)) throw new Error(`plugin not installed: ${id}`);
        apps.delete(id);
      }
    } as never;

    const removed = await fetch(`${server.url}api/v1/plugin-apps/docs/remove`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    await expect(removed.json()).resolves.toEqual({ ok: true, value: true });
    const after = await fetch(`${server.url}api/v1/plugin-apps`);
    await expect(after.json()).resolves.toEqual({ apps: [] });
  });

  it('omits secret plugin setting values and defaults when asked (?secrets=omit)', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugin-secrets-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const settings = {
      descriptors: {
        apiKey: { type: 'string' as const, label: 'API key', secret: true, default: 'fixture-default-should-not-leave' },
        region: { type: 'string' as const, label: 'Region' }
      },
      values: { apiKey: 'sk-live-should-not-leave', region: 'eu' } as Record<string, string | boolean | undefined>
    };
    server.ctx.plugins = {
      snapshot: () => [],
      callRpc: async () => undefined,
      getSettings: () => settings,
      setSettings: async () => {}
    } as never;

    const redacted = await fetch(`${server.url}api/v1/plugin-apps/demo/settings?secrets=omit`);
    const body = await redacted.json();
    expect(body.descriptors).toEqual({ ...settings.descriptors, apiKey: { type: 'string', label: 'API key', secret: true } });
    expect(body.values).toEqual({ region: 'eu' });
    expect(JSON.stringify(body)).not.toContain('sk-live-should-not-leave');
    expect(JSON.stringify(body)).not.toContain('fixture-default-should-not-leave');

    // Without the flag the Configure page keeps its existing contract.
    const full = await fetch(`${server.url}api/v1/plugin-apps/demo/settings`);
    await expect(full.json()).resolves.toEqual(settings);
  });

  it('admits desktop-only RPC through a one-time proof scoped to the plugin, method and inputs', async () => {
    const secret = 'fixture desktop signing key of sufficient length';
    const args = { count: 1 };
    const method = 'desktop.edit';
    server = await startTestProductServer({ dataDir: mkdtempSync(join(tmpdir(), 'zcc-owner-rpc-')), uiSendSecret: secret,
      origins: { serverPort: 0, devAppPort: 5173 } });
    const handler = vi.fn(async () => 'ok');
    server.ctx.plugins = {callRpc:handler} as never;
    const call = async (proof: string, input = args, id = 'test') => (await fetch(server!.url + 'api/v1/plugin-apps/' + id + '/rpc', {
      method:'POST', headers:{'content-type':'application/json','x-zcc-desktop-rpc':proof}, body: JSON.stringify({method,args:input})
    })).status;
    const digest = desktopRpcDigest(method,args);
    const proof = signUiSend(secret,'test',digest,Date.now(),'plugin-desktop');
    expect(await call('')).toBe(403);
    expect(await call(signUiSend(secret,'test',digest))).toBe(403);
    expect(await call(proof,{count:2})).toBe(403);
    expect(await call(proof,args,'other')).toBe(403);
    expect(await call(proof)).toBe(200);
    expect(await call(proof)).toBe(403);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('scopes device storage keys to their plugin and requires the protected host key', async () => {
    let available = true;
    const root = Buffer.alloc(32, 42);
    server = await startTestProductServer({dataDir:mkdtempSync(join(tmpdir(), 'zcc-device-store-')),
      origins:{serverPort:0, devAppPort:5173}, peerKeyProvider:{getKey:async () => available ? Buffer.from(root) : null}});
    const derive = server.ctx.pluginDeviceKey!;
    const key = await derive('test');
    expect(key).toEqual(await derive('test'));
    expect(key).not.toEqual(root);
    expect(key).not.toEqual(await derive('other'));
    available = false;
    await expect(derive('test')).rejects.toThrow('secure storage');
  });

  it('maps expected plugin RPC domain errors to 4xx with a code and leaves other failures legacy', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugin-rpc-errors-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const domain = (code: string) => Object.assign(new Error(`domain ${code}`), { code });
    server.ctx.plugins = {
      snapshot: () => [],
      callRpc: async (_id: string, method: string) => {
        if (method === 'statusOnly') throw Object.assign(new Error('too fancy'), { status: 422 });
        if (method === 'boom') throw new Error('database exploded');
        if (method === 'unknown') throw new Error('unknown rpc demo.unknown');
        if (method === 'nonError') throw 'plain string';
        throw domain(method);
      }
    } as never;
    const call = async (method: string) => {
      const response = await fetch(`${server.url}api/v1/plugin-apps/demo/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method })
      });
      return { status: response.status, body: await response.json() };
    };
    await expect(call('invalid')).resolves.toEqual({ status: 400, body: { error: 'domain invalid', code: 'invalid' } });
    await expect(call('forbidden')).resolves.toEqual({ status: 403, body: { error: 'domain forbidden', code: 'forbidden' } });
    await expect(call('not_found')).resolves.toEqual({ status: 404, body: { error: 'domain not_found', code: 'not_found' } });
    await expect(call('conflict')).resolves.toEqual({ status: 409, body: { error: 'domain conflict', code: 'conflict' } });
    await expect(call('limit')).resolves.toEqual({ status: 413, body: { error: 'domain limit', code: 'limit' } });
    await expect(call('statusOnly')).resolves.toEqual({ status: 422, body: { error: 'too fancy', code: 'invalid' } });
    // Unexpected failures keep the legacy mapping and expose no code.
    await expect(call('boom')).resolves.toEqual({ status: 400, body: { error: 'database exploded' } });
    await expect(call('unknown')).resolves.toEqual({ status: 404, body: { error: 'unknown rpc demo.unknown' } });
    await expect(call('nonError')).resolves.toEqual({ status: 400, body: { error: 'plain string' } });
  });

  it('calls plugin RPC and reads or writes settings', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugin-rpc-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const settings = {
      descriptors: { token: { type: 'string' as const, label: 'Token' } },
      values: { token: 'secret' as string | number | boolean | undefined }
    };
    server.ctx.plugins = {
      snapshot: () => [],
      callRpc: async (pluginId: string, method: string) => {
        if (pluginId !== 'pr-monitor') throw new Error(`unknown rpc ${pluginId}.${method}`);
        if (method === 'badge') return { count: 3 };
        throw new Error(`unknown rpc ${pluginId}.${method}`);
      },
      getSettings: (pluginId: string) => {
        if (pluginId !== 'pr-monitor') return { descriptors: {}, values: {} };
        return settings;
      },
      setSettings: async (pluginId: string, values: Record<string, string | number | boolean | undefined>) => {
        if (pluginId !== 'pr-monitor') throw new Error(`plugin not running: ${pluginId}`);
        settings.values = { ...settings.values, ...values };
      }
    } as never;

    const rpc = await fetch(`${server.url}api/v1/plugin-apps/pr-monitor/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'badge' })
    });
    await expect(rpc.json()).resolves.toEqual({ value: { count: 3 } });

    const missingMethod = await fetch(`${server.url}api/v1/plugin-apps/pr-monitor/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(missingMethod.status).toBe(400);

    const unknown = await fetch(`${server.url}api/v1/plugin-apps/missing/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'badge' })
    });
    expect(unknown.status).toBe(404);

    const listed = await fetch(`${server.url}api/v1/plugin-apps/pr-monitor/settings`);
    await expect(listed.json()).resolves.toEqual(settings);

    const written = await fetch(`${server.url}api/v1/plugin-apps/pr-monitor/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values: { token: 'next', retryBudget: 7 } })
    });
    await expect(written.json()).resolves.toMatchObject({ values: { token: 'next', retryBudget: 7 } });

    const invalid = await fetch(`${server.url}api/v1/plugin-apps/pr-monitor/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values: { token: { invalid: true } } })
    });
    expect(invalid.status).toBe(400);

    const missingValues = await fetch(`${server.url}api/v1/plugin-apps/pr-monitor/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(missingValues.status).toBe(400);

    const notRunning = await fetch(`${server.url}api/v1/plugin-apps/missing/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values: { token: 'x' } })
    });
    expect(notRunning.status).toBe(404);

    server.ctx.plugins = undefined;
    const unavailable = await fetch(`${server.url}api/v1/plugin-apps/pr-monitor/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'badge' })
    });
    expect(unavailable.status).toBe(503);
    expect((await fetch(`${server.url}api/v1/plugin-apps/pr-monitor/settings`)).status).toBe(503);
    expect(
      (
        await fetch(`${server.url}api/v1/plugin-apps/pr-monitor/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ values: {} })
        })
      ).status
    ).toBe(503);
  });

  it('checks catalog plugin updates and applies them', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugin-updates-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const updates = [
      { id: 'docs', current: '1.0.0', available: '1.1.0', marketplace: 'official' }
    ];
    const applied: string[] = [];
    server.ctx.plugins = {
      snapshot: () => [],
      checkUpdates: async () => updates,
      applyUpdate: async (id: string) => {
        if (id !== 'docs') throw new Error(`plugin not installed: ${id}`);
        applied.push(id);
        return { id };
      }
    } as never;

    const listed = await fetch(`${server.url}api/v1/plugin-apps/updates`);
    await expect(listed.json()).resolves.toEqual({ updates });

    const apply = await fetch(`${server.url}api/v1/plugin-apps/docs/update`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' }
    });
    await expect(apply.json()).resolves.toEqual({ ok: true, value: true });
    expect(applied).toEqual(['docs']);

    const missing = await fetch(`${server.url}api/v1/plugin-apps/missing/update`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' }
    });
    expect(missing.status).toBe(404);
  });

  it('runs update-all through the authoritative plugin service', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugin-bulk-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const request = () => fetch(`${server.url}api/v1/plugin-apps/update-all`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    server.ctx.plugins = undefined;
    expect((await request()).status).toBe(503);
    const value = { updated: ['sample'], failed: [{ id: 'other', message: 'source unavailable' }] };
    server.ctx.plugins = { applyAllUpdates: async () => value } as never;
    await expect((await request()).json()).resolves.toEqual({ ok: true, value });
  });

  it('runs core recovery without plugin RPC and exposes progress', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-plugin-recovery-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const start = () => fetch(`${server.url}api/v1/plugin-apps/hard-reload`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const status = () => fetch(`${server.url}api/v1/plugin-apps/recovery`);
    server.ctx.plugins = undefined;
    expect((await start()).status).toBe(503);
    expect((await status()).status).toBe(503);
    const value = { phase: 'running', total: 1, current: 'provider-codex', restored: [], failed: [], skipped: [] };
    const hardReload = vi.fn(async () => value);
    server.ctx.plugins = { hardReload, recoveryStatus: () => value } as never;
    const response = await start();
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual(value);
    expect(hardReload).toHaveBeenCalledExactlyOnceWith();
    await expect((await status()).json()).resolves.toEqual(value);
  });

  it('adds, lists, refreshes, and removes marketplace catalogs', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-mp-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const catalogs: Array<{
      source: string;
      sourceKind: 'https' | 'git' | 'path';
      name: string;
      displayName: string;
      addedAt: number;
      entryCount: number;
      lastRefreshAt: number | null;
      lastAttemptAt: number | null;
      lastError: string | null;
      official: boolean;
    }> = [];
    server.ctx.plugins = {
      listMarketplaces: () => catalogs,
      addMarketplace: async (source: string) => {
        const row = {
          source,
          sourceKind: 'https' as const,
          name: 'community',
          displayName: 'Community',
          addedAt: 1,
          entryCount: 2,
          lastRefreshAt: 1,
          lastAttemptAt: 1,
          lastError: null,
          official: false
        };
        catalogs.splice(0, catalogs.length, row);
        return row;
      },
      refreshMarketplace: async (source: string) => {
        const row = catalogs.find((item) => item.source === source);
        if (!row) throw new Error('missing');
        return { ...row, lastRefreshAt: 2, lastAttemptAt: 2 };
      },
      removeMarketplace: async (source: string) => {
        const index = catalogs.findIndex((item) => item.source === source);
        if (index < 0) return false;
        catalogs.splice(index, 1);
        return true;
      }
    } as never;

    const created = await fetch(`${server.url}api/v1/marketplaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'https://example.test/mp.json' })
    });
    expect(created.status).toBe(201);
    await expect(created.json()).resolves.toMatchObject({
      source: 'https://example.test/mp.json',
      entryCount: 2
    });

    const listed = await fetch(`${server.url}api/v1/marketplaces`);
    await expect(listed.json()).resolves.toEqual({
      catalogs: [expect.objectContaining({ source: 'https://example.test/mp.json' })]
    });

    const refreshed = await fetch(`${server.url}api/v1/marketplaces/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'https://example.test/mp.json' })
    });
    expect(refreshed.status).toBe(200);
    await expect(refreshed.json()).resolves.toMatchObject({ lastRefreshAt: 2 });

    const removed = await fetch(`${server.url}api/v1/marketplaces/remove`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'https://example.test/mp.json' })
    });
    expect(removed.status).toBe(200);
    await expect(fetch(`${server.url}api/v1/marketplaces`).then((r) => r.json())).resolves.toEqual({
      catalogs: []
    });
  });

  it('lists empty catalogs when listMarketplaces is not a sync array', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-mp-async-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    server.ctx.plugins = {
      listMarketplaces: () => Promise.resolve([{ source: 'https://example.test/mp.json' }])
    } as never;
    const listed = await fetch(`${server.url}api/v1/marketplaces`);
    expect(listed.status).toBe(200);
    await expect(listed.json()).resolves.toEqual({ catalogs: [] });
  });

  it.each([...Object.values(PLUGIN_GIT_FAILURE_MESSAGES), 'Plugin source command timed out'])('projects the fixed Git failure message: %s', async message => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-mp-git-error-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    server.ctx.plugins = { addMarketplace: async () => { throw new Error(message); } } as never;
    const response = await fetch(`${server.url}api/v1/marketplaces`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'git:https://example.test/catalog' })
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: message === 'Plugin source command timed out' ? 'git clone timed out' : message });
  });

  it('does not expose diagnostics appended to an otherwise safe Git failure', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-mp-git-secret-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    server.ctx.plugins = { addMarketplace: async () => { throw new Error(`${PLUGIN_GIT_FAILURE_MESSAGES.auth} private-token`); } } as never;
    const response = await fetch(`${server.url}api/v1/marketplaces`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'git:https://example.test/catalog' })
    });
    expect(await response.json()).toEqual({ error: 'marketplace operation failed; check source and try again' });
  });

  it('surfaces install-policy refusals for marketplace add verbatim with 403', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-mp-policy-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const message = 'Installing a plugin from a custom plugin catalog is disabled by policy. Zana installs plugins only from built-in plugins and approved catalogs.';
    server.ctx.plugins = { addMarketplace: async () => { throw new InstallPolicyError(message); } } as never;
    const response = await fetch(`${server.url}api/v1/marketplaces`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'https://evil.example/m.json' })
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: message });
  });

  it('projects marketplace errors without credentials or command output', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-mp-errors-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const secret = 'super-secret-token';
    const rawStderr = `fatal: authentication failed for https://user:${secret}@example.test/private.git\ntrace`;
    server.ctx.plugins = {
      addMarketplace: async () => {
        throw new Error('invalid marketplace URL: credentials, query strings, and fragments are refused');
      },
      refreshMarketplace: async () => {
        throw new Error('git clone timed out after 30000ms');
      },
      removeMarketplace: async () => {
        throw new Error(rawStderr);
      }
    } as never;

    for (const [path, expected] of [
      ['/api/v1/marketplaces', 'invalid marketplace source'],
      ['/api/v1/marketplaces/refresh', 'git clone timed out'],
      ['/api/v1/marketplaces/remove', 'marketplace operation failed; check source and try again']
    ] as const) {
      const response = await fetch(`${server.url.slice(0, -1)}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: 'git:https://example.test/community.git' })
      });
      expect(response.status).toBe(400);
      const body = await response.text();
      expect(body).toContain(expected);
      expect(body).not.toContain(secret);
      expect(body).not.toContain('authentication failed');
      expect(body).not.toContain('example.test/private.git');
      expect(body).not.toContain('trace');
    }
  });
});

describe('product HTTP CLI skills', () => {
  it('lists empty status and requires hostIds on install', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-cli-skills-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const listed = await fetch(`${server.url}api/v1/system/cli-skills`);
    expect(listed.status).toBe(200);
    await expect(listed.json()).resolves.toEqual({ machines: [] });

    const missing = await fetch(`${server.url}api/v1/system/cli-skills/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(missing.status).toBe(400);
  });
});

describe('product HTTP pending interactions', () => {
  it('returns 404 for interactions on an unknown thread', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-pint-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    await expect(
      fetch(`${server.url}api/v1/threads/missing-thread/interactions`).then((response) => response.status)
    ).resolves.toBe(404);
  });
});

describe('product HTTP thread file preview', () => {
  it('confines a workspace file, rejects escapes, and opens a PTY panel owner', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-preview-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-preview-proj-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: 'proj-1',
            name: 'Alpha',
            path: projectRoot,
            createdAt: 1,
            lastActiveAt: 1
          }
        ]
      })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: projectRoot
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code'
    });

    const emitted: unknown[] = [];
    const orig = server.ctx.hub.emit.bind(server.ctx.hub);
    vi.spyOn(server.ctx.hub, 'emit').mockImplementation((type, payload) => {
      if (type === 'threads:open') emitted.push(payload);
      orig(type, payload);
    });

    const opened = await fetch(`${server.url}api/v1/threads/${thread.id}/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        file: { source: 'workspace', path: 'src/a.ts', lineNumber: 4 }
      })
    });
    expect(opened.status).toBe(200);
    await expect(opened.json()).resolves.toMatchObject({
      path: 'src/a.ts',
      source: 'workspace'
    });
    expect(emitted[0]).toMatchObject({
      type: 'thread-open',
      threadId: thread.id,
      projectId: 'proj-1',
      split: 'right',
      file: { source: 'workspace', path: 'src/a.ts', lineNumber: 4 }
    });

    const escaped = await fetch(`${server.url}api/v1/threads/${thread.id}/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        file: { source: 'workspace', path: '../secret.txt' }
      })
    });
    expect(escaped.status).toBe(403);
    await expect(escaped.json()).resolves.toMatchObject({ ok: false, code: 'path-escape' });

    const missing = await fetch(`${server.url}api/v1/threads/missing/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        file: { source: 'workspace', path: 'src/a.ts' }
      })
    });
    expect(missing.status).toBe(404);

    const pty = await fetch(`${server.url}api/v1/threads/sess-pty/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'proj-1',
        file: { source: 'workspace', path: 'README.md' }
      })
    });
    expect(pty.status).toBe(200);
    await expect(pty.json()).resolves.toMatchObject({
      path: 'README.md',
      source: 'workspace'
    });
    expect(emitted.at(-1)).toMatchObject({
      type: 'thread-open',
      threadId: 'sess-pty',
      projectId: 'proj-1',
      file: { source: 'workspace', path: 'README.md', lineNumber: null }
    });

    vi.spyOn(server.ctx.hostHub, 'resolveHostId').mockReturnValue(host.id);
    const read = vi.spyOn(server.ctx.hostHub, 'callHostOnlineRpc').mockResolvedValue({
      content: '# CLI preview', encoding: 'utf8'
    });
    const content = await fetch(`${server.url}api/v1/threads/sess-pty/host-files/content?path=README.md&projectId=proj-1`);
    expect(content.status).toBe(200);
    await expect(content.json()).resolves.toMatchObject({ content: '# CLI preview', relPath: 'README.md' });
    expect(read).toHaveBeenCalledWith({
      hostId: host.id, command: { type: 'host.read_file', root: projectRoot, relPath: 'README.md' }
    });
    read.mockClear();
    for (const [query, status] of [
      ['path=README.md', 404],
      ['path=README.md&projectId=missing', 404],
      ['path=../secret&projectId=proj-1', 403]
    ] as const) {
      const denied = await fetch(`${server.url}api/v1/threads/sess-pty/host-files/content?${query}`);
      expect(denied.status).toBe(status);
    }
    expect(read).not.toHaveBeenCalled();
  });
});

describe('product HTTP thread preview path resolution', () => {
  it('resolves thread preview paths, validates inputs, and maps errors', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-preview-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-preview-proj-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [{ id: 'proj-1', name: 'Alpha', path: projectRoot, createdAt: 1, lastActiveAt: 1 }]
      })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: projectRoot
    });
    createConversationThread(server.ctx.db, {
      id: 'sess-preview',
      providerId: 'test',
      projectId: 'proj-1',
      environmentId: environment.id,
      hostId: host.id,
      title: 'Preview test'
    });

    vi.spyOn(server.ctx.hostHub, 'resolveHostId').mockReturnValue(host.id);
    const rpc = vi.spyOn(server.ctx.hostHub, 'callHostOnlineRpc').mockImplementation(async (req: any) => {
      if (req.command.type === 'host.file_metadata') {
        if (req.command.path.endsWith('guide.md')) {
          return { sizeBytes: 10, modifiedAtMs: 1 };
        }
        throw { code: 'path_not_found' };
      }
      return { paths: [], truncated: false };
    });

    const ok = await fetch(`${server.url}api/v1/threads/sess-preview/preview-path/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'guide.md' })
    });
    expect(ok.status).toBe(200);
    await expect(ok.json()).resolves.toMatchObject({ kind: 'resolved', path: 'guide.md' });

    const withParentHints = await fetch(`${server.url}api/v1/threads/sess-preview/preview-path/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'guide.md', hints: ['../secret/guide.md', 'guide.md'] })
    });
    expect(withParentHints.status).toBe(200);
    await expect(withParentHints.json()).resolves.toMatchObject({ kind: 'resolved', path: 'guide.md' });

    const invalid = await fetch(`${server.url}api/v1/threads/sess-preview/preview-path/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '../escape.txt' })
    });
    expect(invalid.status).toBe(400);
    await expect(invalid.json()).resolves.toMatchObject({ error: 'invalid-request' });

    const scopeMismatch = await fetch(`${server.url}api/v1/threads/sess-preview/preview-path/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'guide.md', projectId: 'other-proj' })
    });
    expect(scopeMismatch.status).toBe(403);
    await expect(scopeMismatch.json()).resolves.toMatchObject({ error: 'scope-mismatch' });

    rpc.mockRejectedValueOnce(new Error('Connection dropped'));
    const hostErr = await fetch(`${server.url}api/v1/threads/sess-preview/preview-path/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'missing.md' })
    });
    expect(hostErr.status).toBe(500);
  });
});

describe('product HTTP thread terminal open', () => {
  it('fail-closes when the experiment is off and emits a terminal intent when on', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-term-open-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-term-open-proj-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: 'proj-1',
            name: 'Alpha',
            path: projectRoot,
            createdAt: 1,
            lastActiveAt: 1
          }
        ]
      })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: projectRoot
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code'
    });

    const off = await fetch(`${server.url}api/v1/threads/${thread.id}/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ terminal: { command: 'npm test' } })
    });
    expect(off.status).toBe(403);
    await expect(off.json()).resolves.toMatchObject({ code: 'experiment-disabled' });

    server.ctx.config.setConfig({ inAppAgentTerminalsEnabled: true });
    const emitted: unknown[] = [];
    const orig = server.ctx.hub.emit.bind(server.ctx.hub);
    vi.spyOn(server.ctx.hub, 'emit').mockImplementation((type, payload) => {
      if (type === 'threads:open') emitted.push(payload);
      orig(type, payload);
    });

    const opened = await fetch(`${server.url}api/v1/threads/${thread.id}/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ terminal: { command: 'npm test', title: 'Tests' } })
    });
    expect(opened.status).toBe(200);
    await expect(opened.json()).resolves.toMatchObject({
      command: 'npm test',
      title: 'Tests'
    });
    expect(emitted[0]).toMatchObject({
      type: 'thread-open',
      threadId: thread.id,
      projectId: 'proj-1',
      file: null,
      terminal: { command: 'npm test', title: 'Tests' }
    });
  });
});

describe('product HTTP thread tabs', () => {
  it('gets empty tabs then puts and conflicts on a stale revision', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-tabs-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-tabs-proj-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: 'proj-1',
            name: 'Alpha',
            path: projectRoot,
            createdAt: 1,
            lastActiveAt: 1
          }
        ]
      })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: projectRoot
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code'
    });

    const empty = await fetch(`${server.url}api/v1/threads/${thread.id}/tabs`);
    expect(empty.status).toBe(200);
    await expect(empty.json()).resolves.toEqual({ revision: 0, tabs: [] });

    const tab = {
      id: 'file-preview:1',
      kind: 'workspace-file-preview',
      environmentId: null,
      projectId: null,
      path: 'src/a.ts',
      source: { kind: 'working-tree' },
      statusLabel: null,
      lineRange: { startLineNumber: 3, endLineNumber: 3 }
    };
    const put = await fetch(`${server.url}api/v1/threads/${thread.id}/tabs`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 0, tabs: [tab] })
    });
    expect(put.status).toBe(200);
    await expect(put.json()).resolves.toMatchObject({ revision: 1, tabs: [tab] });

    const stale = await fetch(`${server.url}api/v1/threads/${thread.id}/tabs`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 0, tabs: [] })
    });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ error: 'revision_conflict' });

    const missing = await fetch(`${server.url}api/v1/threads/missing/tabs`);
    expect(missing.status).toBe(404);
  });

  it('hydrates, marks, prunes, and migrates inbox read state', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-inbox-read-'));
    mkdirSync(join(dataDir, 'inbox'), { recursive: true });
    writeFileSync(
      join(dataDir, 'inbox', 'entries.jsonl'),
      `${JSON.stringify({ id: 'inb-1', projectId: 'proj-1', comments: 'hello', ts: 2 })}\n${JSON.stringify({ id: 'inb-2', projectId: 'proj-1', comments: 'later', ts: 3 })}\n`
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });

    const empty = await fetch(`${server.url}api/v1/inbox/read-state`).then((r) => r.json());
    expect(empty).toEqual({ readIds: {}, migratedFromLocalStorage: false });

    const marked = await fetch(`${server.url}api/v1/inbox/read-state/inb-1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' }
    }).then((r) => r.json());
    expect(marked.readIds['inb-1']).toBe(true);

    const ghost = await fetch(`${server.url}api/v1/inbox/read-state`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: ['inb-2', 'ghost'] })
    }).then((r) => r.json());
    expect(ghost.readIds['inb-2']).toBe(true);
    expect(ghost.readIds.ghost).toBeUndefined();

    const unread = await fetch(`${server.url}api/v1/inbox/read-state/inb-1`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' }
    }).then((r) => r.json());
    expect(unread.readIds['inb-1']).toBeUndefined();
    expect(unread.readIds['inb-2']).toBe(true);

    const pruned = await fetch(`${server.url}api/v1/inbox/read-state`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: ['inb-2'] })
    }).then((r) => r.json());
    expect(pruned.readIds).toEqual({});

    const migrated = await fetch(`${server.url}api/v1/inbox/read-state/migrate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: ['inb-1', 'ghost'] })
    }).then((r) => r.json());
    expect(migrated.migratedFromLocalStorage).toBe(true);
    expect(migrated.readIds['inb-1']).toBe(true);
    expect(migrated.readIds.ghost).toBeUndefined();

    const again = await fetch(`${server.url}api/v1/inbox/read-state/migrate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: ['inb-2'] })
    }).then((r) => r.json());
    expect(again.migratedFromLocalStorage).toBe(true);
    expect(again.readIds['inb-2']).toBeUndefined();
    expect(again.readIds['inb-1']).toBe(true);
  });

  it('waits for a matching thread event', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-event-wait-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: '/tmp/proj'
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code'
    });
    appendConversationThreadEvent(server.ctx.db, { threadId: thread.id, type: 'turn/completed' });
    const found = await fetch(
      `${server.url}api/v1/threads/${thread.id}/events/wait?type=${encodeURIComponent('turn/completed')}&waitMs=200`
    );
    expect(found.status).toBe(200);
    await expect(found.json()).resolves.toMatchObject({ type: 'turn/completed', threadId: thread.id });
    const missing = await fetch(
      `${server.url}api/v1/threads/${thread.id}/events/wait?type=never-happens&waitMs=50`
    );
    expect(missing.status).toBe(200);
    expect(await missing.json()).toBeNull();
  });

  it('launches and lists CLI agents through the product-server ops', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-cli-agent-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-cli-agent-proj-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [{ id: 'proj-1', name: 'Alpha', path: projectRoot, createdAt: 1, lastActiveAt: 1 }]
      })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const session = {
      id: 's1',
      projectId: 'proj-1',
      profile: 'claude' as const,
      title: '[zcc-live:run1] hi',
      cwd: projectRoot,
      status: 'running' as const,
      createdAt: 1
    };
    const create = vi.fn(async () => ({ ok: true as const, value: session }));
    const status = vi.fn(async () => ({ ok: true as const, value: { sessionId: 's1', state: 'idle' } }));
    const list = vi.fn(async () => ({ ok: true as const, value: [session] }));
    const get = vi.fn(async () => ({ ok: true as const, value: session }));
    const reply = vi.fn(async () => ({ ok: true as const, value: true }));
    const close = vi.fn(async () => ({ ok: true as const, value: true }));
    server.ctx.cliAgentOps = { create, status, list, get, reply, close };

    const created = await fetch(`${server.url}api/v1/cli-agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'proj-1', profile: 'claude', prompt: 'hi', title: '[zcc-live:run1] hi' })
    });
    expect(created.status).toBe(201);
    await expect(created.json()).resolves.toMatchObject({
      ok: true,
      session: { id: 's1', status: 'idle', projectId: 'proj-1' }
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'proj-1', profile: 'claude' }));
    for (const hostId of ['other-machine', '', 42]) {
      const denied = await fetch(`${server.url}api/v1/cli-agents`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: 'proj-1', profile: 'claude', hostId })
      });
      expect(denied.status).toBe(409);
    }
    expect(create).toHaveBeenCalledOnce();

    upsertHost(server.ctx.db, { id: 'selected-primary', name: 'Primary', hostKeyHash: 'a'.repeat(64), isPrimary: true });
    const onPrimary = await fetch(`${server.url}api/v1/cli-agents`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'proj-1', profile: 'claude', hostId: 'selected-primary' })
    });
    expect(onPrimary.status).toBe(201);
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: 'selected-primary' }));

    const listed = await fetch(`${server.url}api/v1/cli-agents?tag=run1`).then((r) => r.json());
    expect(listed.sessions[0].id).toBe('s1');

    const shown = await fetch(`${server.url}api/v1/cli-agents/s1`).then((r) => r.json());
    expect(shown.session.status).toBe('idle');
    expect(get).toHaveBeenCalledWith('s1');

    const replied = await fetch(`${server.url}api/v1/cli-agents/s1/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'again' })
    });
    expect(replied.status).toBe(200);
    expect(reply).toHaveBeenCalledWith('s1', 'again');

    const stopped = await fetch(`${server.url}api/v1/cli-agents/s1/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(stopped.status).toBe(200);
    expect(close).toHaveBeenCalledWith('s1');
  });

  it('looks up a live CLI agent by id without scanning term.list', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-cli-agent-get-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-cli-agent-get-proj-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [{ id: 'proj-1', name: 'Alpha', path: projectRoot, createdAt: 1, lastActiveAt: 1 }]
      })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const session = {
      id: 's-live',
      projectId: 'proj-1',
      profile: 'claude' as const,
      title: 'live',
      cwd: projectRoot,
      status: 'running' as const,
      createdAt: 1
    };
    const list = vi.fn(async () => ({ ok: true as const, value: [] }));
    const get = vi.fn(async () => ({ ok: true as const, value: session }));
    const status = vi.fn(async () => ({ ok: true as const, value: { sessionId: 's-live', state: 'working' } }));
    server.ctx.cliAgentOps = {
      create: vi.fn(),
      status,
      list,
      get,
      reply: vi.fn(),
      close: vi.fn()
    };
    const shown = await fetch(`${server.url}api/v1/cli-agents/s-live`);
    expect(shown.status).toBe(200);
    await expect(shown.json()).resolves.toMatchObject({
      session: { id: 's-live', status: 'working', projectId: 'proj-1' }
    });
    expect(get).toHaveBeenCalledWith('s-live');
    expect(list).not.toHaveBeenCalled();

    get.mockResolvedValueOnce({ ok: false as const, code: 'NOT_FOUND', message: 'no live session: gone' });
    const missing = await fetch(`${server.url}api/v1/cli-agents/gone`);
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('reports a remembered exited CLI agent as exited when agent-status is already gone', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-cli-agent-exited-'));
    const projectRoot = mkdtempSync(join(tmpdir(), 'zcc-product-cli-agent-exited-proj-'));
    writeFileSync(
      join(dataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [{ id: 'proj-1', name: 'Alpha', path: projectRoot, createdAt: 1, lastActiveAt: 1 }]
      })
    );
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const session = {
      id: 's-exited',
      projectId: 'proj-1',
      profile: 'claude' as const,
      title: 'gone',
      cwd: projectRoot,
      status: 'exited' as const,
      createdAt: 1,
      exitCode: 1
    };
    server.ctx.cliAgentOps = {
      create: vi.fn(),
      status: vi.fn(async () => ({ ok: true as const, value: { sessionId: 's-exited', state: 'unknown' } })),
      list: vi.fn(),
      get: vi.fn(async () => ({ ok: true as const, value: session })),
      reply: vi.fn(),
      close: vi.fn(async () => ({ ok: true as const, value: true }))
    };
    const shown = await fetch(`${server.url}api/v1/cli-agents/s-exited`);
    expect(shown.status).toBe(200);
    await expect(shown.json()).resolves.toMatchObject({
      session: { id: 's-exited', status: 'exited' }
    });
    const stopped = await fetch(`${server.url}api/v1/cli-agents/s-exited/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(stopped.status).toBe(200);
  });
});

describe('async history and queue HTTP responsiveness', () => {
  it('serves asynchronous history filters and queue reads and rejects a missing queued send', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'async-queue-http-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    for (const query of ['', '?projectId=p&q=needle&archived=active&offset=0', '?archived=archived']) {
      const read = await fetch(`${server.url}api/v1/threads/history${query}`);
      expect(read.status).toBe(200); expect(await read.json()).toHaveProperty('rows');
    }
    const host = upsertHost(server.ctx.db, { name: 'queue host', hostKeyHash: 'q'.repeat(64) });
    const thread = createConversationThread(server.ctx.db, { projectId: 'p', hostId: host.id, providerId: 'codex' });
    const queue = `${server.url}api/v1/threads/${thread.id}/queued-messages`;
    expect(await (await fetch(queue)).json()).toEqual([]);
    const created = await fetch(queue, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'queued' }) });
    expect(created.status).toBe(201);
    const message = await created.json();
    expect(await (await fetch(queue)).json()).toHaveLength(1);
    const edited = await fetch(`${queue}/${message.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: [{ type: 'text', text: 'Edited queue' }], expectedUpdatedAt: message.updatedAt }) });
    expect(edited.status).toBe(200);
    const editedMessage = await edited.json();
    expect(editedMessage.content).toEqual([{ type: 'text', text: 'Edited queue' }]);
    const foreign = await fetch(`${queue}/${message.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: [{ type: 'localImage', path: '/tmp/foreign.png', hostId: 'another-host' }], expectedUpdatedAt: editedMessage.updatedAt }) });
    expect(foreign.status).toBe(400);
    expect(await foreign.json()).toMatchObject({ error: 'attachment-host-mismatch' });
    const stale = await fetch(`${queue}/${message.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: null }) });
    expect(stale.status).toBe(409);
    for (const method of ['POST', 'PATCH']) {
      const path = `${server.url}api/v1/threads/unregistered/queued-messages${method === 'PATCH' ? '/item' : ''}`;
      const absent = await fetch(path, { method, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ input: [{ type: 'text', text: 'Must not persist' }] }) });
      expect(absent.status).toBe(404);
      expect(await absent.json()).toMatchObject({ error: 'unknown-thread' });
    }
    const missing = await fetch(`${queue}/missing/send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(missing.status).toBe(404);
  });
  it('returns a retryable HTTP status for SQLite contention', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sqlite-busy-http-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const read = vi.spyOn(server.ctx.config, 'getConfig').mockImplementation(() => { throw Object.assign(Error('database locked'), { code: 'SQLITE_BUSY' }); });
    try {
      const response = await fetch(`${server.url}api/v1/config`);
      expect(response.status).toBe(503); expect(response.headers.get('Retry-After')).toBe('1');
      expect(await response.json()).toMatchObject({ error: 'database-busy' });
    } finally { read.mockRestore(); }
  });
  it('uses an isolated environment data directory when no explicit directory is supplied', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'default-data-http-'));
    vi.stubEnv('ZCC_DATA_DIR', dataDir);
    try {
      server = await startTestProductServer({ origins: { serverPort: 0, devAppPort: 5173 } });
      expect(server.ctx.dataDir).toBe(dataDir);
      expect((await fetch(`${server.url}api/v1/health`)).status).toBe(200);
    } finally { vi.unstubAllEnvs(); }
  });

  it('serves bounded prompt history scopes and rejects invalid scopes, cursors and missing threads', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'prompt-history-http-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const url = `${server.url}api/v1/prompts/history`;
    const all = await fetch(url);
    expect(all.status).toBe(200);
    expect(await all.json()).toEqual({ entries: [], nextCursor: null });
    const project = await fetch(`${url}?scope=project&projectId=p&cursor=&q=needle`);
    expect(project.status).toBe(200);
    expect(await project.json()).toEqual({ entries: [], nextCursor: null });
    for (const [query, status, error] of [
      ['scope=invalid', 400, 'invalid_scope'],
      ['scope=thread', 400, 'invalid_scope'],
      ['scope=project', 400, 'invalid_scope'],
      ['scope=thread&threadId=missing', 404, 'unknown-thread'],
      ['cursor=invalid', 400, 'invalid_cursor']
    ] as const) {
      const response = await fetch(`${url}?${query}`);
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ error });
    }
  });

  it.each(['pluginSafeMode', 'pluginDevelopmentEnabled', 'pluginLegacyEnv'] as const)('refreshes plugin policy only when %s changes', async key => {
    const dataDir = mkdtempSync(join(tmpdir(), 'safe-mode-config-http-'));
    server = await startTestProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
    const refreshSafeMode = vi.fn(async () => undefined);
    const refreshDevelopmentMode = vi.fn(async () => undefined);
    const refreshLegacyEnv = vi.fn(async () => undefined);
    const refreshFor = { pluginSafeMode: refreshSafeMode, pluginDevelopmentEnabled: refreshDevelopmentMode, pluginLegacyEnv: refreshLegacyEnv } as const;
    const original = server.ctx.plugins;
    server.ctx.plugins = { refreshSafeMode, refreshDevelopmentMode, refreshLegacyEnv } as never;
    try {
      for (const [flag, expectedCalls] of [[true, 1], [true, 1], [false, 2]] as const) {
        const response = await fetch(`${server.url}api/v1/config`, { method: 'PATCH',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [key]: flag }) });
        expect(response.status).toBe(200);
        expect((await response.json()).config[key]).toBe(flag);
        expect(refreshFor[key]).toHaveBeenCalledTimes(expectedCalls);
        for (const [other, fn] of Object.entries(refreshFor)) if (other !== key) expect(fn).not.toHaveBeenCalled();
      }
    } finally { server.ctx.plugins = original; }
  });
});

describe('product HTTP thread background stop', () => {
  it('requires an explicit full stop to release a server thread with background jobs', async () => {
    const { ensureServerPlacementHost, SERVER_PLACEMENT_HOST_ID, setConversationProviderThreadId, setServerThreadOpenWork } = await import('@zana-ai/zcc-db');
    const { serverThreads } = await import('../services/providers/server-threads.js');
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-server-bg-stop-'));
    server = await startTestProductServer({dataDir,origins:{serverPort:0,devAppPort:5173}});
    const {db} = server.ctx;
    ensureServerPlacementHost(db);
    const thread = createConversationThread(db, {
      projectId: 'proj-1', hostId: SERVER_PLACEMENT_HOST_ID, environmentId: null, providerId: 'test', status: 'idle'
    });
    setConversationProviderThreadId(db,thread.id,'provider-thread');
    setServerThreadOpenWork(db,thread.id,true);
    const runtime=serverThreads(server.ctx);
    const stopJobs=vi.spyOn(runtime,'stopAllBackgroundTasks').mockResolvedValue(undefined);
    const close=vi.spyOn(runtime,'close').mockResolvedValue(undefined);
    const stop=(query:string)=>fetch(`${server!.url}api/v1/threads/${thread.id}/stop${query}`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
    expect((await stop('')).status).toBe(200);
    expect((await stop('?includeBackground=0')).status).toBe(200);
    expect((await stop('?includeBackground=yes')).status).toBe(400);
    expect((await stop('?includeBackground=1&includeBackground=0')).status).toBe(400);
    expect(stopJobs).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect((await stop('?includeBackground=1')).status).toBe(200);
    expect(stopJobs).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it('validates the body and maps service errors to HTTP statuses', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-bgstop-'));
    server = await startTestProductServer({
      dataDir,
      origins: { serverPort: 0, devAppPort: 5173 }
    });
    const host = upsertHost(server.ctx.db, { name: 'laptop', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      path: dataDir
    });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'proj-1',
      hostId: host.id,
      environmentId: environment.id,
      providerId: 'claude-code'
    });
    const post = (id: string, body: unknown) =>
      fetch(`${server!.url}api/v1/threads/${id}/background/stop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });

    for (const body of [{ itemIds: [] }, { itemIds: [''] }, { extra: true }]) {
      const res = await post(thread.id, body);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toMatchObject({ error: 'invalid-input' });
    }

    const missing = await post('missing-thread', {});
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({ error: 'unknown-thread' });

    for (const body of [{}, { itemIds: ['bg-1'] }]) {
      const idle = await post(thread.id, body);
      expect(idle.status).toBe(409);
      await expect(idle.json()).resolves.toMatchObject({ error: 'not-running' });
    }
  });
});

it('routes signed main peer requests and rejects unsigned renderer requests', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'zcc-product-peer-'));
  const secret = 'product-peer-test-secret-at-least-32-bytes';
  server = await startTestProductServer({ dataDir, origins: { serverPort: 0 }, uiSendSecret: secret });
  const body = JSON.stringify({ caller: { sessionId: 'cli', projectId: 'p', kind: 'cli-agent', displayName: 'Reviewer' }, name: 'list_agents', input: {} });
  const url = new URL(PEER_TOOL_PATH, server.url);
  const unsigned = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  expect(unsigned.status).toBe(403);
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json',
    [PEER_TOOL_PROOF_HEADER]: signPeerToolRequest(secret, body) }, body });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, value: [] });
});
