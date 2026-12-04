import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createConversationThread, createEnvironment, getThreadPermissionPolicy, upsertHost } from '@zana-ai/zcc-db';
import { startProductServer, type ProductServer } from './product-server.js';
import { controlCredentialForSession } from '@zana-ai/zcc-host-daemon/control-credential';
import { registerThreadProvider } from '../services/threads/thread-provider-catalog.js';
import { signUiSettings } from './ui-send-proof.js';
import { scheduleConversationIdleFlush } from '../services/threads/conversation-lifecycle-outcome.js';

vi.mock('../services/threads/conversation-lifecycle-outcome.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/threads/conversation-lifecycle-outcome.js')>()),
  scheduleConversationIdleFlush: vi.fn()
}));

const secret = 'thread-settings-desktop-secret-with-32-bytes';
let dir: string, server: ProductServer, hostId: string, threadId: string, projectId: string;
let rpc: ReturnType<typeof vi.fn>;
let instance: string | null;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'zcc-thread-settings-'));
  server = await startProductServer({ dataDir: dir, uiSendSecret: secret, origins: { serverPort: 0, devAppPort: 5173 } });
  hostId = upsertHost(server.ctx.db, { name: 'host', hostKeyHash: 's'.repeat(64) }).id;
  const project = await server.ctx.projects.add(dir);
  projectId = project.id;
  const env = createEnvironment(server.ctx.db, { projectId, hostId, path: dir });
  threadId = createConversationThread(server.ctx.db, { projectId, hostId, environmentId: env.id, providerId: 'test', status: 'active' }).id;
  instance = 'instance-1';
  rpc = vi.fn(async ({ command }: { command: { revision: number; options: unknown } }) => ({
    status: 'applied', revision: command.revision, effective: command.options, interrupted: false, cancelledRequestIds: []
  }));
  vi.spyOn(server.ctx.hostHub, 'callHostOnlineRpc').mockImplementation(rpc as never);
  vi.spyOn(server.ctx.hostHub, 'getSession').mockImplementation((() => (instance ? { instanceId: instance } : undefined)) as never);
});
afterEach(async () => { vi.restoreAllMocks(); await server.close(); rmSync(dir, { recursive: true, force: true }); });

const post = (body: unknown, headers: Record<string, string> = {}, id = threadId, contentType = 'application/json') =>
  fetch(new URL(`api/v1/threads/${id}/settings`, server.url), {
    method: 'POST', headers: { 'content-type': contentType, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
const user = (mode: string, body: Record<string, unknown> = {}, id = threadId) =>
  post({ permissionMode: mode, ...body }, { 'x-zcc-ui-settings-proof': signUiSettings(secret, id, mode as never) }, id);

it('applies a signed user change and exposes the policy view', async () => {
  const res = await user('auto');
  expect(res.status).toBe(200);
  const json = await res.json() as any;
  expect(json).toMatchObject({ ok: true, result: { status: 'applied' }, permissionPolicy: { requested: 'auto', applied: 'auto', status: 'applied' } });
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(getThreadPermissionPolicy(server.ctx.db, threadId)?.appliedMode).toBe('auto');
  const event = server.ctx.db.sqlite.prepare("SELECT 1 FROM thread_events WHERE thread_id = ? AND type = 'system/operation'").get(threadId);
  expect(event).toBeTruthy();
  const view = await (await fetch(new URL(`api/v1/threads/${threadId}`, server.url))).json() as any;
  expect((view.thread ?? view).permissionPolicy).toMatchObject({ applied: 'auto' });
});

it('treats a repeat of the applied mode as a no-op and replays by revision', async () => {
  await user('auto');
  const again = await (await user('auto')).json() as any;
  expect(again.result.status).toBe('applied');
  expect(rpc).toHaveBeenCalledTimes(1);
});

it('rejects bad bodies, unsigned, wrong-thread and wrong-mode proofs', async () => {
  expect((await post({ permissionMode: 'workspace-write' }, { 'x-zcc-ui-settings-proof': signUiSettings(secret, threadId, 'full') })).status).toBe(400);
  expect((await post({ permissionMode: 'bogus' })).status).toBe(400);
  expect((await post({ permissionMode: 'auto', extra: 1 })).status).toBe(400);
  expect((await post('{not json')).status).toBe(400);
  expect((await post({ permissionMode: 'auto' })).status).toBe(403);
  expect((await post({ permissionMode: 'auto' }, { 'x-zcc-ui-settings-proof': signUiSettings(secret, 'other', 'auto') })).status).toBe(403);
  expect((await post({ permissionMode: 'auto' }, { 'x-zcc-ui-settings-proof': signUiSettings(secret, threadId, 'full') })).status).toBe(403);
  const proof = signUiSettings(secret, threadId, 'auto');
  expect((await post({ permissionMode: 'auto' }, { 'x-zcc-ui-settings-proof': proof })).status).toBe(200);
  expect((await post({ permissionMode: 'auto' }, { 'x-zcc-ui-settings-proof': proof })).status).toBe(403);
});

it('refuses cross-origin and non-JSON mutations, wrong methods and unknown threads', async () => {
  const headers = { 'x-zcc-ui-settings-proof': signUiSettings(secret, threadId, 'auto') };
  expect((await post({ permissionMode: 'auto' }, { ...headers, origin: 'https://evil.example' })).status).toBeGreaterThanOrEqual(400);
  expect((await post('permissionMode=auto', headers, threadId, 'text/plain')).status).toBeGreaterThanOrEqual(400);
  expect((await fetch(new URL(`api/v1/threads/${threadId}/settings`, server.url))).status).toBe(405);
  expect((await user('auto', {}, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
  expect(rpc).not.toHaveBeenCalled();
});

it('returns offline without a row when the host has no live session', async () => {
  instance = null;
  const json = await (await user('auto')).json() as any;
  expect(json.result.status).toBe('offline');
  expect(getThreadPermissionPolicy(server.ctx.db, threadId)).toBeNull();
});

it('reports blocked-by-ceiling without dispatching', async () => {
  server.ctx.db.sqlite.prepare('UPDATE hosts SET max_permission_mode = ? WHERE id = ?').run('accept-edits', hostId);
  const json = await (await user('full')).json() as any;
  expect(json.result.status).toBe('blocked-by-ceiling');
  expect(rpc).not.toHaveBeenCalled();
});

it('returns the G2 fallback for unknown_command and caches it per host instance', async () => {
  rpc.mockRejectedValue(Object.assign(new Error('unknown command'), { code: 'unknown_command' }));
  const first = await (await user('auto')).json() as any;
  expect(first.result.status).toBe('unsupported');
  expect(first.fallback).toBeDefined();
  expect(getThreadPermissionPolicy(server.ctx.db, threadId)).toBeNull();
  const second = await (await user('full')).json() as any;
  expect(second.result.status).toBe('unsupported');
  expect(rpc).toHaveBeenCalledTimes(1);
});

it('maps unknown outcomes to failed and rejects a second change while applying', async () => {
  let release!: (value: unknown) => void;
  rpc.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  const pending = user('auto');
  await vi.waitFor(() => expect(rpc).toHaveBeenCalled());
  const conflict = await user('full');
  expect(conflict.status).toBe(409);
  expect((await conflict.json() as any).error).toBe('settings_applying');
  release({ status: 'applied', revision: 1, effective: {}, interrupted: false, cancelledRequestIds: [] });
  expect((await pending).status).toBe(200);
});

it('fails closed when a narrowing times out with an unknown outcome', async () => {
  await user('full');
  rpc.mockRejectedValueOnce(new Error('timeout'));
  const json = await (await user('accept-edits')).json() as any;
  expect(json.result.status).toBe('failed');
  expect(getThreadPermissionPolicy(server.ctx.db, threadId)?.appliedMode).toBe('accept-edits');
});

it('detects stale revisions', async () => {
  await user('auto');
  const res = await user('full', { expectedRevision: 99 });
  expect(res.status).toBe(409);
  expect((await res.json() as any).error).toBe('revision_conflict');
});

it('refuses agent callers without a valid session credential or own-thread binding', async () => {
  await user('full');
  const agent = { authorization: 'Bearer nope', 'x-zcc-caller-session-id': 'sess-1' };
  expect((await post({ permissionMode: 'accept-edits' }, agent)).status).toBe(403);
  expect((await post({ permissionMode: 'accept-edits' }, { 'x-zcc-session-token': 'x' })).status).toBe(403);
  // A valid user proof cannot launder an agent marker.
  expect((await post({ permissionMode: 'accept-edits' }, { ...agent, 'x-zcc-ui-settings-proof': signUiSettings(secret, threadId, 'accept-edits') })).status).toBe(403);
  expect(getThreadPermissionPolicy(server.ctx.db, threadId)?.appliedMode).toBe('full');
});

it('lets the service track and release per-thread state', async () => {
  await user('auto');
  expect(server.ctx.threadPermissionPolicy.trackedThreadCount()).toBeGreaterThan(0);
  server.ctx.threadPermissionPolicy.release(threadId);
  expect(server.ctx.threadPermissionPolicy.trackedThreadCount()).toBe(0);
});

const agentHeaders = (sessionId: string) => ({ authorization: `Bearer ${controlCredentialForSession(sessionId)}`, 'x-zcc-caller-session-id': sessionId });
const bindSession = (sessionId: string, boundThread: string) => server.ctx.terminalSessions.set(sessionId, {
  id: sessionId, threadId: boundThread, projectId, hostId, daemonInstanceId: 'inst', title: 't', profile: 'claude', status: 'running', cwd: dir, createdAt: Date.now()
} as never);

it('lets an agent narrow its own thread from a known mode but never widen or touch a peer', async () => {
  await user('full');
  bindSession('sess-own', threadId);
  rpc.mockClear();
  const narrow = await post({ permissionMode: 'auto' }, agentHeaders('sess-own'));
  expect(narrow.status).toBe(200);
  expect(await narrow.json()).toMatchObject({ result: { status: 'applied-next-turn' }, permissionPolicy: { applied: 'auto' } });
  expect(rpc).not.toHaveBeenCalled();
  expect((await post({ permissionMode: 'full' }, agentHeaders('sess-own'))).status).toBe(403);
  expect((await post({ permissionMode: 'auto' }, agentHeaders('sess-own'))).status).toBe(403);
  bindSession('sess-peer', 'some-other-thread');
  expect((await post({ permissionMode: 'accept-edits' }, agentHeaders('sess-peer'))).status).toBe(403);
  expect((await post({ permissionMode: 'accept-edits' }, agentHeaders('sess-missing'))).status).toBe(403);
});

it('refuses an agent with no acknowledged applied mode', async () => {
  bindSession('sess-new', threadId);
  expect((await post({ permissionMode: 'accept-edits' }, agentHeaders('sess-new'))).status).toBe(403);
});

it('answers restart-required for a terminal CLI Agent id', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  server.ctx.terminalSessions.set(id, { id, projectId, hostId, daemonInstanceId: 'inst', title: 't', profile: 'claude', status: 'running', cwd: dir, createdAt: Date.now() } as never);
  const json = await (await user('auto', {}, id)).json() as any;
  expect(json).toMatchObject({ ok: true, result: { status: 'restart-required' }, permissionPolicy: null });
});

it('rejects modes the provider does not support and unregistered projects', async () => {
  const handle = registerThreadProvider('settings-test', {
    id: 'narrow-provider', displayName: 'Narrow',
    capabilities: { supportsServiceTier: false, fork: 'tip', supportsManualCompaction: false, supportsThreadArchive: false, supportsThreadRename: false, permissionModes: ['accept-edits'] },
    composerActions: []
  } as never);
  try {
    server.ctx.db.sqlite.prepare('UPDATE threads SET provider_id = ? WHERE id = ?').run('narrow-provider', threadId);
    expect((await user('full')).status).toBe(400);
  } finally { handle.unregister(); }
  server.ctx.db.sqlite.prepare('UPDATE threads SET project_id = ? WHERE id = ?').run('not-registered', threadId);
  expect((await user('auto')).status).toBe(404);
});

it('wakes the queue after a change settles so held messages are delivered (G8/D9)', async () => {
  vi.mocked(scheduleConversationIdleFlush).mockClear();
  expect((await user('auto')).status).toBe(200);
  expect(scheduleConversationIdleFlush).toHaveBeenCalledWith(expect.anything(), threadId);
  // A conflict changed nothing, so nothing to wake.
  vi.mocked(scheduleConversationIdleFlush).mockClear();
  expect((await user('full', { expectedRevision: 99 })).status).toBe(409);
  expect(scheduleConversationIdleFlush).not.toHaveBeenCalled();
});
