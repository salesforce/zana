import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { RemoteTaskProvider } from '../../packages/plugin-sdk/src/remote-compute.js';
import { createSqliteDatabase } from '../../packages/db/src/sqlite.js';
import { standalone } from './agent.js';
import { Targets } from './contracts.js';
import { consoleServer } from './http.js';
import { manage } from './team-access.js';
import { teamCommand } from './team-contract.js';
import { RemoteWorker } from './worker.js';
import * as peerAdapter from './adapters/peer.js';

const origin = 'https://account.example';
const cleanups: Array<() => unknown> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

async function fixture(execution = true, machineUsers: string[] = [], peerLimit = 0, warmMinutes = 0, tenTeams = false, additional: string[] = []) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'team-work-')));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const connect = (file: string) => import(`../../website/connect/${file}.mjs`);
  const { openConnectDatabase } = await connect('database');
  const { createRegistry } = await connect('registry');
  const { createConnectApi } = await connect('http');
  const db = await openConnectDatabase(':memory:', { production: false });
  cleanups.push(() => db.close());
  await db.migrate();
  await db.query('CREATE TABLE users(id TEXT PRIMARY KEY,github_login TEXT)');
  await db.query('CREATE TABLE sessions(id TEXT PRIMARY KEY,user_id TEXT,created_at BIGINT,expires_at BIGINT)');
  const secret = randomBytes(32).toString('hex');
  const registry = createRegistry(db, { domain: 'relay.example', accountUrl: origin });
  const api = createConnectApi({ db, registry, sessionSecret: secret });
  const call = async (user: string, path: string, body: object) => {
    const cookie = 'zcc_session=' + user + '.' + createHmac('sha256', secret).update(user).digest('base64url');
    const response = await api.dispatch(new Request(origin + '/api/connect/' + path, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body)
    }));
    const result = await response.json();
    expect(response.ok, JSON.stringify(result)).toBe(true);
    return result;
  };
  const users = ['alice', 'bob', 'reader', ...(tenTeams ? ['helper'] : []), ...additional, 'outsider'];
  for (const user of users) {
    await db.query('INSERT INTO users VALUES($1,$1)', [user]);
    await db.query('INSERT INTO sessions VALUES($1,$1,$2,$3)', [user, Date.now(), Date.now() + 3600000]);
  }
  const orgId = (await call('alice', 'collaboration/org-create', { name: 'Team' })).id;
  const projectId = (await call('alice', 'collaboration/project-create', { name: 'Demo', orgId, visibility: tenTeams ? 'private' : 'organization' })).id;
  for (const userId of users.slice(1)) {
    const invitation = await call('alice', 'collaboration/invite', { orgId, userId, role: ['bob', 'helper', ...additional].includes(userId) ? 'operator' : 'viewer' });
    await call(userId, 'collaboration/respond', { invitationId: invitation.id, accept: true });
  }
  const teams: string[] = [];
  if (tenTeams) {
    for (let index = 0; index < 10; index++) {
      const { id } = await call('alice', 'collaboration/team-create', { orgId, name: `Team ${index + 1}` });
      teams.push(id);
    }
    for (const userId of users) await call('alice', 'collaboration/team-member-set', {
      orgId, teamId: teams[userId === 'outsider' ? 9 : 0], userId, role: 'member'
    });
    await call('alice', 'collaboration/team-grant', { projectId, teamId: teams[0], permission: 'access' });
  }
  let online = true;
  const transport: typeof fetch = async (url, init) => {
    if (!online) throw new Error('Offline');
    expect(new URL(String(url)).origin).toBe(origin);
    expect(init?.redirect).toBe('error');
    return api.dispatch(new Request(url, init));
  };
  const targets = new Targets();
  const paused = new Set<string>();
  const released = new Set<string>();
  const resume = vi.fn(async ({ resourceId }: { resourceId: string }) => { paused.delete(resourceId); });
  const release = vi.fn(async ({ resourceId }: { resourceId: string }) => { released.add(resourceId); });
  const expiry = { at: Date.now() + 3600000 };
  const finished = new Set<string>();
  const submit = vi.fn<RemoteTaskProvider['submit']>(async op => op.requestId);
  const stop = vi.fn<NonNullable<RemoteTaskProvider['stop']>>(async op => { finished.add(op.taskId); });
  const create = vi.fn(async ({ requestId }: { requestId: string }) => requestId);
  const previews = vi.fn(async () => ['working']);
  const control = vi.fn<() => Promise<unknown>>(async () => ({ turnId: 'live-turn', interactions: [] }));
  const peerBinding = () => ({ hostId: 'private-host', projectId: 'private-project', port: 1234, agent: 'codex' });
  const revision = targets.add({ id: 'build', project: 'app', provider: 'test', account: 'pool', settings: {} }, {
    ...{ control, peerBinding },
    identity: 'test', description: 'test', nativeThread: true, parallelism: 2, submit, stop,
    previews,
    observe: async op => finished.has(op.taskId) ? { state: 'succeeded', summary: 'done' } : { state: 'running' },
    machine: { leaseMinutes: 15, checkpointFork: true, persistentCheckout: true, create, reconcile: async () => undefined,
      describe: op => ({ hostId: 'private-host', projectId: 'private-project', leaseExpires: paused.has(op.resourceId) ? undefined : expiry.at, snapshotExpires: paused.has(op.resourceId) ? expiry.at : undefined }),
      inspect: async op => released.has(op.resourceId) ? 'released' : paused.has(op.resourceId) ? 'paused' : 'ready', suspend: async op => { paused.add(op.resourceId); },
      artifact: async op => Buffer.from('patch-' + op.requestId), resume, release }
  });
  const audience = randomUUID();
  const machineGrants: string[] = [];
  const config = { target: 'build', projectId, audience, revision, origin, dailyLimit: peerLimit ? 12 : 2, execution, machineGrants, peerLimit, warmMinutes };
  const open = () => new RemoteWorker(join(root, 'worker.db'), targets, 2, 10, undefined, [], config, transport);
  let worker = open();
  let server = consoleServer(worker, secret);
  const listen = async (port = 0) => {
    server.keepAliveTimeout = 0;
    server.prependListener('request', (_request, response) => response.setHeader('connection', 'close'));
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    return (server.address() as AddressInfo).port;
  };
  const close = async () => { server.close(); await once(server, 'close'); worker.close(); };
  cleanups.push(close);
  const port = await listen();
  const restart = async (beforeOpen?: (databasePath: string) => void) => {
    await close();
    beforeOpen?.(join(root, 'worker.db'));
    worker = open();
    server = consoleServer(worker, secret);
    await listen(port);
  };
  const access = async (user: string, action: string, ...args: string[]) => {
    let approval: Promise<unknown> | undefined;
    const scope = ['link', 'links', 'unlink'].includes(action) ? [projectId] : [projectId, audience, revision];
    return manage([action, origin, ...scope, ...args], async (url, init) => {
      await approval;
      return transport(url, init);
    }, url => { approval = call(user, 'desktop/approve', { code: new URL(url).searchParams.get('desktop'), approved: true }); });
  };
  const file = (user: string) => join(root, user + '.json');
  const login = (user: string) => access(user, 'login', `app-${user}`, 'build', file(user), String(port));
  for (const user of users.slice(0, -1)) {
    const grant = await access('alice', 'grant', user, user === 'reader' ? 'review' : 'run');
    if (machineUsers.includes(user) && 'id' in grant) machineGrants.push(grant.id);
    expect(JSON.stringify(await login(user))).not.toContain('zrw_');
    expect(statSync(file(user)).mode & 0o777).toBe(0o600);
  }
  if (machineUsers.length) await restart();
  const cli = async (user: string, ...args: string[]) => {
    const result = await standalone(['team', ...args, '--json'], file(user));
    expect(result.stdout).not.toContain('zrw_');
    return JSON.parse(result.stdout);
  };
  const run = async (user: string, ...args: string[]) => {
    const result = await cli(user, ...args);
    expect(result.ok, args[0] + ': ' + JSON.stringify(result.error)).toBe(true);
    return result.team;
  };
  const revoke = async (user: string) => {
    const result = await access('alice', 'grants');
    if (!('grants' in result)) throw new Error('No grants');
    await access('alice', 'revoke', result.grants.find(row => row.userId === user)!.id);
  };
  const removeMember = (userId: string) => call('alice', 'collaboration/team-member-remove', { orgId, teamId: teams[0], userId });
  const expireSession = (userId: string) => db.query('UPDATE sessions SET expires_at=0 WHERE user_id=$1', [userId]);
  return { config, cli, run, login, finished, submit, stop, create, previews, restart, revoke, revision, port, file, resume, release, expiry, machineGrants, control,
    expireSession, removeMember, access, offline() { online = false; }, get worker() { return worker; } };
}

it('creates a shared thread with just the public handoff in one replay-safe event', async () => {
  const lab = await fixture(false);
  const { run, cli, worker, revision } = lab;
  const id = randomUUID(), source = randomUUID();
  worker.accept({ target: 'build', revision, prompt: 'private transcript', requestId: source });
  const text = 'x'.repeat(200);
  const create = ['create', id, 'Review', 'reader', '  ' + text + '  '];
  expect(await run('alice', ...create)).toEqual({ id, requestId: id });
  await lab.restart();
  expect(await run('alice', ...create)).toEqual({ id, requestId: id });
  expect((await cli('alice', 'create', id, 'Review', 'bob', text)).ok).toBe(false);
  expect((await cli('alice', 'create', id, 'Review', 'reader', 'changed')).ok).toBe(false);
  const view = await run('reader', 'open', id);
  expect(view).toMatchObject({ version: 1, owner: 'alice', driver: 'alice', nextBefore: null,
    events: [{ seq: 1, actor: 'alice', action: 'create', recipient: 'reader', text, run: null }] });
  expect(view.members.map((member: { userId: string }) => member.userId)).toEqual(['alice', 'reader']);
  expect(JSON.stringify(view)).not.toContain(source);
  expect(JSON.stringify(view)).not.toContain('private transcript');
  expect((await run('bob', 'list')).threads).toEqual([]);
  expect(lab.submit).not.toHaveBeenCalled();
  await run('alice', 'unshare', id, '1', randomUUID(), 'reader');
  await run('alice', ...create);
  expect((await cli('reader', 'open', id)).ok).toBe(false);
  expect((await run('alice', 'open', id)).version).toBe(2);
});

it('rejects invalid handoffs without consuming the request or creating a private fallback', async () => {
  const { cli, run, revoke } = await fixture(true, ['alice']);
  const id = randomUUID();
  const create = { action: 'create', requestId: id, title: 'Plan' };
  for (const fields of [{ text: 'orphan' }, { userId: 'bob', text: '   ' }, { userId: 'bob', text: 'x'.repeat(201) },
    { userId: 'bob', source: randomUUID() }, { action: 'create-machine', userId: 'bob' }, { action: 'create-machine', text: 'note' }]) {
    expect(teamCommand.safeParse({ ...create, ...fields }).success).toBe(false);
  }
  expect((await cli('reader', 'create', id, 'Plan', 'bob')).ok).toBe(false);
  await revoke('reader');
  for (const user of ['alice', 'reader', 'outsider']) {
    expect((await cli('alice', 'create', id, 'Plan', user, 'public note')).ok).toBe(false);
  }
  expect((await run('alice', 'list')).threads).toEqual([]);
  await run('alice', 'create', id, 'Plan', 'bob');
  expect(await run('bob', 'watch', id)).toMatchObject({ version: 1, events: [{ action: 'create', recipient: 'bob', text: null }] });
});

it('isolates personal work, authenticates via Connect, paginates shared events and separates personal state', async () => {
  const { cli, run, login, worker, revision, file, port } = await fixture(false);
  await expect(login('outsider')).rejects.toThrow();
  await expect(login('alice')).rejects.toThrow();
  const id = randomUUID();
  const own = worker.pair({ target: 'build', revision, access: 'monitor', hours: 1, label: 'own' });
  worker.accept({ target: 'build', revision, prompt: 'private', requestId: randomUUID() });
  expect((await run('alice', 'people')).people).toHaveLength(3);
  expect((await run('alice', 'list')).threads).toEqual([]);
  expect((await cli('reader', 'create', id, 'no')).ok).toBe(false);
  await run('alice', 'create', id, 'Demo');
  expect((await cli('reader', 'open', id)).ok).toBe(false);
  const request = randomUUID();
  const share = ['share', id, '1', request, 'reader'];
  expect(await run('alice', ...share)).toEqual(await run('alice', ...share));
  expect((await cli('alice', 'share', id, '1', request, 'bob')).ok).toBe(false);
  expect((await cli('alice', 'send', id, '2', randomUUID(), 'no')).ok).toBe(false);
  expect((await cli('reader', 'send', id, '2', randomUUID(), 'no')).ok).toBe(false);
  expect((await cli('reader', 'share', id, '2', randomUUID(), 'bob')).ok).toBe(false);
  expect((await run('reader', 'pin', id)).pinned).toBe(true);
  expect((await run('reader', 'open', id)).unread).toBe(false);
  expect(await run('alice', 'open', id)).toMatchObject({ pinned: false, viewing: ['alice', 'reader'] });
  expect((await run('reader', 'unread', id)).unread).toBe(true);
  expect((await run('reader', 'unpin', id)).pinned).toBe(false);
  await run('reader', 'leave', id);
  await run('reader', 'comment', id, '2', randomUUID(), 'Looks good');
  expect((await run('alice', 'list')).threads[0].unread).toBe(true);
  expect((await run('alice', 'open', id)).events.at(-1)).toMatchObject({ actor: 'reader', text: 'Looks good' });
  await run('alice', 'comment', id, '3', randomUUID(), 'Not sent to the model');
  await run('alice', 'unshare', id, '4', randomUUID(), 'reader');
  const { nextBefore } = await run('alice', 'open', id);
  expect(await run('alice', 'history', id, String(nextBefore))).toMatchObject({ events: [{ seq: 1, action: 'create' }], nextBefore: null });
  expect((await cli('reader', 'history', id, '3')).ok).toBe(false);
  expect((await run('reader', 'list')).threads).toEqual([]);
  expect((await cli('reader', 'open', id)).ok).toBe(false);
  expect((await cli('alice', 'send', id, '4', randomUUID(), 'text', 'extra')).ok).toBe(false);
  const key = JSON.parse(readFileSync(file('alice'), 'utf8')).grants[0].secret;
  const forbidden = (path: string, token: string) => fetch(`http://127.0.0.1:${port}/device/${path}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}'
  });
  expect((await forbidden('command', key)).status).toBe(401);
  expect((await forbidden('team', own.secret)).status).toBe(401);
  expect((await forbidden('artifact', key)).status).toBe(401);
});

it('drops a revoked recipient from the offer and presence before the next edit', async () => {
  const { run, revoke } = await fixture();
  const id = randomUUID();
  await run('alice', 'create', id, 'Plan', 'bob');
  await run('alice', 'offer', id, '1', randomUUID(), 'bob');
  expect((await run('bob', 'open', id)).offer.to.userId).toBe('bob');
  await revoke('bob');
  const view = await run('alice', 'open', id);
  expect(view.viewing).toEqual(['alice']);
  expect(view.offer).toBeUndefined();
  await run('alice', 'send', id, '2', randomUUID(), 'continue');
});

it('fences handoff and applies only the verified shared patch in a new lease after restart', async () => {
  const lab = await fixture();
  const { run, cli, finished, submit } = lab;
  const id = randomUUID(), first = randomUUID(), next = randomUUID();
  await run('alice', 'create', id, 'Demo');
  await run('alice', 'share', id, '1', randomUUID(), 'bob');
  await run('alice', 'send', id, '2', first, 'first turn');
  await run('alice', 'send', id, '2', first, 'first turn');
  await lab.worker.tick();
  expect((await cli('alice', 'offer', id, '3', randomUUID(), 'bob')).ok).toBe(false);
  expect((await run('bob', 'follow', id)).previews).toEqual(['working']);
  expect((await cli('reader', 'follow', id)).ok).toBe(false);
  const monitor = lab.worker.pair({ target: 'build', revision: lab.revision, access: 'monitor', hours: 1, label: 'monitor' });
  expect(lab.worker.deviceRuns(lab.worker.device(monitor.secret))).toEqual([]);
  expect(JSON.stringify(lab.worker.status())).not.toContain('"hash"');
  finished.add(first);
  await lab.worker.tick();
  await run('alice', 'offer', id, '3', randomUUID(), 'bob');
  await run('alice', 'withdraw', id, '4', randomUUID());
  await run('alice', 'offer', id, '5', randomUUID(), 'bob');
  await lab.restart();
  expect((await cli('alice', 'send', id, '6', randomUUID(), 'blocked')).ok).toBe(false);
  expect((await cli('bob', 'accept', id, '4', randomUUID())).ok).toBe(false);
  await run('bob', 'accept', id, '6', randomUUID());
  expect((await cli('alice', 'send', id, '7', randomUUID(), 'old driver')).ok).toBe(false);
  await run('bob', 'send', id, '7', next, 'next turn');
  await lab.worker.tick();
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1][0]).toMatchObject({ requestId: next, resourceId: next, checkpoint: Buffer.from('patch-' + first) });
  expect((await run('bob', 'people')).used).toBe(1);
  await run('bob', 'stop', id, '8', randomUUID());
  await lab.worker.tick();
  expect(await run('alice', 'open', id)).toMatchObject({ phase: 'cancelled', driver: 'bob' });
});

it('requires explicit patch publication by the author and fences each read when the audience changes', async () => {
  const lab = await fixture();
  const { run, cli, finished } = lab;
  const room = randomUUID(), turn = randomUUID();
  await run('alice', 'create', room, 'Shared diff');
  await run('alice', 'share', room, '1', randomUUID(), 'reader');
  await run('alice', 'send', room, '2', turn, 'fix');
  await lab.worker.tick();
  expect((await cli('alice', 'publish-patch', room, '3', randomUUID(), turn)).ok).toBe(false);
  finished.add(turn);
  await lab.worker.tick();
  expect((await cli('reader', 'patch', room, turn, '0')).ok).toBe(false);
  expect((await cli('reader', 'publish-patch', room, '3', randomUUID(), turn)).ok).toBe(false);
  await run('alice', 'publish-patch', room, '3', randomUUID(), turn);
  expect((await run('reader', 'open', room)).publishedPatch).toBe(turn);
  expect((await cli('bob', 'patch', room, turn, '0')).ok).toBe(false);
  expect((await cli('reader', 'patch', room, randomUUID(), '0')).ok).toBe(false);
  expect((await cli('reader', 'patch', room, turn, '1000')).ok).toBe(false);
  const chunk = await run('reader', 'patch', room, turn, '6');
  expect(Buffer.from(chunk.base64, 'base64').toString()).toBe(turn);
  expect((await cli('reader', 'hide-patch', room, '4', randomUUID(), turn)).ok).toBe(false);
  await run('alice', 'hide-patch', room, '4', randomUUID(), turn);
  expect((await cli('reader', 'patch', room, turn, '0')).ok).toBe(false);
  await run('alice', 'publish-patch', room, '5', randomUUID(), turn);
  await run('alice', 'share', room, '6', randomUUID(), 'bob');
  expect((await cli('bob', 'patch', room, turn, '0')).ok).toBe(false);
  await run('alice', 'publish-patch', room, '7', randomUUID(), turn);
  await lab.revoke('alice');
  expect((await cli('reader', 'patch', room, turn, '0')).ok).toBe(false);
  expect((await run('reader', 'open', room)).publishedPatch).toBeUndefined();
});

async function savedMachine(users = ['alice', 'bob'], warmMinutes = 0) {
  const lab = await fixture(true, users, 0, warmMinutes);
  const room = randomUUID(), first = randomUUID();
  await lab.run('alice', 'create-machine', room, 'Team build');
  expect(lab.create).not.toHaveBeenCalled();
  expect((await lab.run('bob', 'machines')).machines).toEqual([]);
  await lab.run('alice', 'share', room, '1', randomUUID(), 'bob');
  await lab.run('alice', 'run-machine', room, '2', first, 'build');
  await lab.worker.tick();
  lab.finished.add(first);
  await lab.worker.tick();
  return { lab, room, first };
}

it('reuses the exact warm lease across restart, then suspends on timeout', async () => {
  const { lab, room, first } = await savedMachine(['alice', 'bob'], 5);
  const next = randomUUID();
  const open = () => lab.run('alice', 'open', room);
  expect((await open()).machine).toMatchObject({ state: 'ready', warmUntil: expect.any(Number) });
  expect((await lab.cli('alice', 'offer-machine', room, '3', randomUUID(), 'bob')).ok).toBe(false);
  await lab.restart();
  await lab.run('alice', 'run-machine', room, '3', next, 'continue');
  await lab.worker.tick();
  expect(lab.create).toHaveBeenCalledTimes(1);
  expect(lab.resume).not.toHaveBeenCalled();
  expect(lab.submit.mock.calls[1][0]).toMatchObject({ requestId: next, allocationId: first, resourceId: first, checkoutId: first });
  lab.finished.add(next);
  await lab.worker.tick();
  await lab.worker.tick((await open()).machine.warmUntil + 1);
  expect((await open()).machine).toMatchObject({ state: 'paused', resumable: true });
});

it.each(['stop', 'revoke', 'expire'])('cancels a warm assignment before dispatch on %s', async reason => {
  const { lab, room } = await savedMachine(['alice'], 5);
  await lab.run('alice', 'run-machine', room, '3', randomUUID(), 'continue');
  if (reason === 'stop') await lab.run('alice', 'stop', room, '4', randomUUID());
  if (reason === 'revoke') await lab.revoke('alice');
  await lab.worker.tick(Date.now() + (reason === 'expire' ? 310000 : 0));
  expect(lab.submit).toHaveBeenCalledTimes(1);
  expect(lab.worker.status().runs).toContainEqual(expect.objectContaining({ phase: 'cancelled', machine: 'paused' }));
});

it('requires explicit filesystem handoff, restores only the original allocation and retires it across restarts', async () => {
  const { lab, room, first } = await savedMachine();
  const { cli, run, restart, submit, finished, release, resume } = lab;
  const visible = await run('bob', 'machines');
  expect(visible.machines).toMatchObject([{ id: room, machine: { owner: 'alice', state: 'paused', canDrive: false, resumable: true, run: first } }]);
  expect(JSON.stringify(visible)).not.toContain('private-');
  for (const args of [['offer', 'bob'], ['send', 'fork'], ['queue', 'fork'], ['release-machine', randomUUID()]]) {
    expect((await cli('alice', args[0], room, '3', randomUUID(), args[1])).ok).toBe(false);
  }
  await run('alice', 'offer-machine', room, '3', randomUUID(), 'bob');
  await restart();
  expect((await cli('bob', 'accept', room, '4', randomUUID())).ok).toBe(false);
  expect((await cli('alice', 'release-machine', room, '4', randomUUID(), first)).ok).toBe(false);
  await run('bob', 'accept-machine', room, '4', randomUUID());
  expect((await cli('alice', 'run-machine', room, '5', randomUUID(), 'stale')).ok).toBe(false);
  expect((await cli('alice', 'release-machine', room, '5', randomUUID(), first)).ok).toBe(false);
  const next = randomUUID();
  const args = ['run-machine', room, '5', next, 'continue'];
  expect(await run('bob', ...args)).toEqual(await run('bob', ...args));
  await lab.worker.tick();
  expect(lab.create).toHaveBeenCalledTimes(1);
  expect(resume).toHaveBeenCalledTimes(1);
  expect(submit.mock.calls[1][0]).toMatchObject({ requestId: next, allocationId: first, resourceId: first, checkoutId: first, checkpoint: undefined });
  expect((await run('bob', 'people')).used).toBe(1);
  finished.add(next);
  await lab.worker.tick();
  const retire = ['release-machine', room, '6', randomUUID(), next];
  await run('bob', ...retire);
  expect((await run('bob', 'open', room)).machine).toMatchObject({ state: 'releasing', retired: true });
  expect((await cli('bob', 'run-machine', room, '7', randomUUID(), 'again')).ok).toBe(false);
  await restart();
  await run('bob', ...retire);
  release.mockRejectedValueOnce(new Error('provider offline'));
  await lab.worker.tick();
  await lab.worker.tick(Date.now() + 16000);
  expect(release).toHaveBeenCalledTimes(2);
  expect((await run('alice', 'machines')).machines[0].machine.state).toBe('released');
});

it('keeps snapshots opt-in, limits observers to status and blocks cross-mode upgrades', async () => {
  const { lab, room } = await savedMachine(['alice', 'reader']);
  const { run, cli } = lab;
  expect((await run('bob', 'people')).machineAccess).toBe(false);
  expect((await cli('bob', 'create-machine', randomUUID(), 'implicit')).ok).toBe(false);
  await run('alice', 'share', room, '3', randomUUID(), 'reader');
  expect((await run('reader', 'machines')).machines[0].machine.canDrive).toBe(false);
  for (const user of ['bob', 'reader']) {
    expect((await cli('alice', 'offer-machine', room, '4', randomUUID(), user)).ok).toBe(false);
    expect((await cli(user, 'run-machine', room, '4', randomUUID(), 'no')).ok).toBe(false);
  }
  await run('alice', 'unshare', room, '4', randomUUID(), 'reader');
  expect((await run('reader', 'machines')).machines).toEqual([]);
  const ordinary = randomUUID();
  await run('alice', 'create', ordinary, 'Patch only');
  expect((await cli('alice', 'run-machine', ordinary, '1', randomUUID(), 'upgrade')).ok).toBe(false);
  expect((await cli('alice', 'create-machine', ordinary, 'Patch only')).ok).toBe(false);
  lab.expiry.at = Date.now() - 1;
  expect((await run('alice', 'open', room)).machine.resumable).toBe(false);
  expect((await cli('alice', 'run-machine', room, '5', randomUUID(), 'expired')).ok).toBe(false);
  expect(lab.resume).not.toHaveBeenCalled();
});

it('refuses a stale handoff after the controller allowlist changes and cancels a revoked restore before submission', async () => {
  const { lab, room } = await savedMachine();
  const { run, cli, machineGrants, restart, resume, revoke } = lab;
  await run('alice', 'offer-machine', room, '3', randomUUID(), 'bob');
  machineGrants.pop();
  await restart();
  expect((await cli('bob', 'accept-machine', room, '4', randomUUID())).ok).toBe(false);
  await run('alice', 'withdraw', room, '4', randomUUID());
  await run('alice', 'run-machine', room, '5', randomUUID(), 'resume');
  const restore = resume.getMockImplementation()!;
  resume.mockImplementationOnce(async operation => { await restore(operation); await revoke('alice'); });
  await lab.worker.tick();
  expect(lab.submit).toHaveBeenCalledTimes(1);
  expect(await run('bob', 'open', room)).toMatchObject({ phase: 'cancelled', machine: { state: 'paused', resumable: false } });
});

it('never replaces an unavailable machine with a fresh checkout, including for a queued turn', async () => {
  const lab = await fixture(true, ['alice']);
  const { run, cli, finished } = lab;
  const room = randomUUID(), first = randomUUID(), second = randomUUID();
  await run('alice', 'create-machine', room, 'No fallback');
  await run('alice', 'run-machine', room, '1', first, 'first');
  await run('alice', 'queue-machine', room, '2', second, 'second');
  await lab.worker.tick();
  finished.add(first);
  await lab.worker.tick();
  expect(await run('alice', 'open', room)).toMatchObject({ run: second, phase: 'queued' });
  lab.expiry.at = 1;
  await lab.worker.tick();
  expect(await run('alice', 'open', room)).toMatchObject({ phase: 'failed', machine: { run: first, resumable: false } });
  expect(lab.create).toHaveBeenCalledTimes(1);
  expect(lab.resume).not.toHaveBeenCalled();
  expect((await cli('alice', 'run-machine', room, '4', randomUUID(), 'fallback')).ok).toBe(false);
  await run('alice', 'release-machine', room, '4', randomUUID(), first);
  await lab.worker.tick();
  expect(lab.release).toHaveBeenCalledTimes(1);
});

it('runs two independent leases and retries cancellation after revocation without killing the other job', async () => {
  const lab = await fixture();
  const { run, cli, stop, revoke, create } = lab;
  const alice = randomUUID(), bob = randomUUID(), first = randomUUID(), second = randomUUID();
  await run('alice', 'create', alice, 'A');
  await run('bob', 'create', bob, 'B');
  await run('alice', 'send', alice, '1', first, 'A');
  await run('bob', 'send', bob, '1', second, 'B');
  await lab.worker.tick();
  expect(create).toHaveBeenCalledTimes(2);
  await revoke('alice');
  expect((await cli('alice', 'open', alice)).ok).toBe(false);
  stop.mockRejectedValueOnce(new Error('offline'));
  await lab.worker.tick();
  await lab.restart();
  await lab.worker.tick();
  expect(stop.mock.calls.map(([op]) => op.taskId)).toEqual([first, first]);
  expect((await run('bob', 'open', bob)).phase).toBe('running');
  await run('bob', 'stop', bob, '2', randomUUID());
  await lab.worker.tick();
  await run('bob', 'send', bob, '3', randomUUID(), 'retry');
  lab.offline();
  await lab.worker.tick();
  expect(create).toHaveBeenCalledTimes(2);
  expect(lab.worker.status().runs.filter(row => row.phase === 'cancelled')).toHaveLength(3);
});

it('drains one approved follow-up, records a quota refusal, and never repeats the turn', async () => {
  const lab = await fixture();
  const { run, cli, finished, submit } = lab;
  const id = randomUUID(), first = randomUUID(), second = randomUUID();
  await run('alice', 'create', id, 'Queue');
  await run('alice', 'send', id, '1', first, 'first');
  await run('alice', 'queue', id, '2', randomUUID(), 'cancel this');
  await run('alice', 'dequeue', id, '3', randomUUID());
  await run('alice', 'queue', id, '4', second, 'next');
  expect((await cli('alice', 'send', id, '5', randomUUID(), 'bypass')).ok).toBe(false);
  await lab.worker.tick();
  await lab.restart();
  finished.add(first);
  await lab.worker.tick();
  expect(await run('alice', 'open', id)).toMatchObject({ phase: 'queued', run: second, version: 6 });
  await lab.worker.tick();
  await run('alice', 'queue', id, '6', randomUUID(), 'too many');
  finished.add(second);
  await lab.worker.tick();
  expect((await run('alice', 'open', id)).events.at(-1).action).toBe('dropped');
  expect((await cli('alice', 'send', id, '8', randomUUID(), 'retry')).ok).toBe(false);
  expect(submit.mock.calls.map(([op]) => op.prompt)).toEqual(['first', 'next']);
});

it('rejects concurrent edits at one version and cancels a queued run before provisioning', async () => {
  const lab = await fixture();
  const { run, cli } = lab;
  const id = randomUUID();
  await run('alice', 'create', id, 'Project');
  const race = await Promise.all(['a', 'b'].map(text => cli('alice', 'send', id, '1', randomUUID(), text)));
  expect(race.filter(result => result.ok)).toHaveLength(1);
  await run('alice', 'stop', id, '2', randomUUID());
  await lab.worker.tick();
  expect(lab.create).not.toHaveBeenCalled();
  expect((await run('alice', 'open', id)).phase).toBe('cancelled');
});

it('keeps an explicit leave in effect when a watch or follow completes late', async () => {
  const { run, worker, previews } = await fixture();
  const id = randomUUID();
  await run('alice', 'create', id, 'Build', 'bob');
  await run('alice', 'send', id, '1', randomUUID(), 'build');
  await worker.tick();
  for (const action of ['watch', 'follow']) {
    await run('bob', 'open', id);
    previews.mockImplementationOnce(async () => {
      await run('bob', 'leave', id);
      return ['done'];
    });
    await run('bob', action, id);
    expect((await run('alice', 'open', id)).viewing).toEqual(['alice']);
  }
  await run('bob', 'watch', id);
  expect((await run('alice', 'open', id)).viewing).toEqual(['alice', 'bob']);
});

it('checks access again after fetching live previews and after provisioning a machine', async () => {
  const lab = await fixture();
  const { run, cli, revoke, previews, create } = lab;
  const id = randomUUID();
  await run('alice', 'create', id, 'Live');
  await run('alice', 'share', id, '1', randomUUID(), 'reader');
  await run('alice', 'send', id, '2', randomUUID(), 'test');
  await lab.worker.tick();
  previews.mockImplementationOnce(async () => {
    await revoke('reader');
    return ['private report'];
  });
  const stale = await cli('reader', 'follow', id);
  expect(stale.ok).toBe(false);
  expect(JSON.stringify(stale)).not.toContain('private report');
  const other = randomUUID();
  await run('bob', 'create', other, 'Isolated');
  await run('bob', 'send', other, '1', randomUUID(), 'test');
  create.mockImplementationOnce(async ({ requestId }) => {
    await revoke('bob');
    return requestId;
  });
  await lab.worker.tick();
  expect(lab.submit).toHaveBeenCalledTimes(1);
  expect(lab.worker.status().runs.find(row => row.actor === 'bob')).toMatchObject({ phase: 'cancelled', machine: 'paused' });
});

it('rejects invalid account origins and role escalation before requesting a browser approval', async () => {
  const transport = vi.fn<typeof fetch>();
  for (const host of ['http://insecure.example', origin + '/other', origin]) {
    await expect(manage(['grant', host, randomUUID(), randomUUID(), 'a'.repeat(64), 'bob', 'admin'], transport)).rejects.toThrow();
  }
  await expect(manage(['unrecognized', origin, randomUUID(), randomUUID(), 'a'.repeat(64)], transport)).rejects.toThrow();
  expect(transport).not.toHaveBeenCalled();
});

it('distinguishes a full final watch batch from an actual backlog', async () => {
  const { run } = await fixture();
  const id = randomUUID();
  await run('alice', 'create', id, 'Planning');
  for (let i = 1; i <= 6; i++) {
    await run('alice', 'comment', id, String(i), randomUUID(), 'Note');
    if (i === 5) expect(await run('alice', 'watch', id)).toMatchObject({ cursor: 6, hasMore: false });
  }
  expect(await run('alice', 'watch', id)).toMatchObject({ cursor: 6, hasMore: true });
  expect(await run('alice', 'watch', id, '6')).toMatchObject({ cursor: 7, hasMore: false });
});

it('replays activity after restart, separates previews from comments and fences removed viewers', async () => {
  const lab = await fixture();
  const { run, cli, previews } = lab;
  const room = randomUUID(), job = randomUUID();
  await run('alice', 'create', room, 'Review');
  expect((await cli('bob', 'watch', room)).ok).toBe(false);
  await run('alice', 'share', room, '1', randomUUID(), 'bob');
  const page = await run('bob', 'watch', room);
  expect(page).toMatchObject({ cursor: 2, gap: false, events: [{ seq: 1, action: 'create' }, { seq: 2, action: 'share' }] });
  expect(page.hasMore).toBe(false);
  const waiting = run('bob', 'watch', room, '2');
  await run('alice', 'send', room, '2', job, 'build');
  expect((await waiting).events[0]).toMatchObject({ seq: 3, run: job });
  await lab.worker.tick();
  const next = await run('bob', 'watch', room, '3');
  expect(next.events.at(-1)).toMatchObject({ action: 'progress', previews: ['working'], phase: 'running' });
  await lab.restart();
  expect(await run('bob', 'watch', room, '3')).toEqual(next);
  expect((await cli('bob', 'watch', room, '99999')).ok).toBe(false);
  expect((await cli('bob', 'watch', room, '-1')).ok).toBe(false);
  previews.mockImplementationOnce(async () => { await lab.revoke('bob'); return ['private']; });
  expect((await cli('bob', 'watch', room)).ok).toBe(false);
});

it('limits steering and interaction decisions to an explicit per-run delegation and never replays unknown mutations', async () => {
  const lab = await fixture();
  const { run, cli, control } = lab;
  const id = randomUUID(), job = randomUUID(), interaction = `pint_${randomUUID()}`;
  await run('alice', 'create', id, 'Live');
  await run('alice', 'share', id, '1', randomUUID(), 'reader');
  await run('alice', 'share', id, '2', randomUUID(), 'bob');
  await run('alice', 'send', id, '3', job, 'build');
  await lab.worker.tick();
  expect((await cli('bob', 'pending', id, job)).ok).toBe(false);
  expect((await cli('alice', 'collaborate', id, '4', randomUUID(), job, 'reader')).ok).toBe(false);
  await run('alice', 'collaborate', id, '4', randomUUID(), job, 'bob');
  expect(await run('bob', 'pending', id, job)).toMatchObject({ state: { turnId: 'live-turn' } });
  expect((await cli('bob', 'pending', id, randomUUID())).ok).toBe(false);
  const steer = ['steer', id, '5', randomUUID(), job, 'live-turn', 'skip benchmark'];
  expect(await run('bob', ...steer)).toEqual(await run('bob', ...steer));
  expect(control).toHaveBeenCalledTimes(2);
  expect(control).toHaveBeenLastCalledWith(expect.objectContaining({ taskId: job, command: { kind: 'steer', requestId: steer[3], text: steer[6], turnId: 'live-turn' } }));
  expect((await cli('bob', 'steer', id, '5', randomUUID(), job, 'live-turn', 'stale')).ok).toBe(false);
  expect((await cli('bob', 'approve', id, '6', randomUUID(), job, interaction, 'always')).ok).toBe(false);
  expect((await cli('bob', 'approve', id, '6', randomUUID(), job, 'invalid', 'deny')).ok).toBe(false);
  await run('bob', 'approve', id, '6', randomUUID(), job, interaction, 'deny');
  await run('bob', 'answer', id, '7', randomUUID(), job, interaction, '{"q":["private answer"]}');
  expect(JSON.stringify(await run('alice', 'open', id))).not.toContain('private answer');
  control.mockRejectedValueOnce(new Error('stale'));
  const stale = ['steer', id, '8', randomUUID(), job, 'gone', 'late'];
  expect((await cli('bob', ...stale)).ok).toBe(false);
  expect((await cli('bob', ...stale)).ok).toBe(false);
  expect(control).toHaveBeenCalledTimes(5);
  expect((await run('alice', 'open', id)).events.map((event: { delivery: string }) => event.delivery))
    .toEqual(['confirmed', 'confirmed', 'confirmed', 'unconfirmed']);
  await run('alice', 'restrict', id, '9', randomUUID(), job, 'bob');
  expect((await cli('bob', 'pending', id, job)).ok).toBe(false);
  expect(lab.submit).toHaveBeenCalledTimes(1);
});

it('drains a bounded queue in FIFO order across restarts and clears the entire backlog on stop', async () => {
  const lab = await fixture(true, [], 1);
  const { run, cli, finished } = lab;
  const id = randomUUID(), first = randomUUID(), queue = Array.from({ length: 8 }, () => randomUUID());
  await run('alice', 'create', id, 'Backlog');
  await run('alice', 'send', id, '1', first, 'first');
  for (const [index, item] of queue.entries()) await run('alice', 'queue', id, String(index + 2), item, `item ${index}`);
  expect((await cli('alice', 'queue', id, '10', randomUUID(), 'overflow')).ok).toBe(false);
  expect((await run('alice', 'open', id)).queue).toEqual(queue);
  await lab.worker.tick();
  await lab.restart();
  finished.add(first);
  await lab.worker.tick();
  expect(await run('alice', 'open', id)).toMatchObject({ run: queue[0], queue: queue.slice(1) });
  await lab.worker.tick();
  finished.add(queue[0]);
  await lab.worker.tick();
  expect((await run('alice', 'open', id)).run).toBe(queue[1]);
  await run('alice', 'stop', id, '12', randomUUID());
  expect((await run('alice', 'open', id)).queue).toEqual([]);
});

async function livePeers(tenTeams = false, peerLimit = 1, additional: string[] = []) {
  const host = {
    start: vi.fn(async (id: string, _text: string, _agent: string, _signal: AbortSignal, _lease: peerAdapter.ExecutionLease) => ({ id, status: 'running' as const })),
    renew: vi.fn(async (_id: string, _lease: peerAdapter.ExecutionLease, _signal: AbortSignal) => {}),
    inspect: vi.fn(async (id: string) => ({ id, status: 'running' as const, terminalId: 'private-session' })),
    input: vi.fn(async () => {}), output: vi.fn(async () => 'peer shell'), read: vi.fn(async () => 'peer file'), stop: vi.fn(async () => {})
  };
  const factory = vi.spyOn(peerAdapter, 'peerHost').mockReturnValue(host);
  cleanups.push(() => factory.mockRestore());
  const lab = await fixture(true, ['alice', 'bob', 'helper', ...additional], peerLimit, 0, tenTeams, additional);
  const { run, cli } = lab;
  const room = randomUUID(), job = randomUUID(), peer = randomUUID();
  await run('alice', 'create-machine', room, 'Build');
  await run('alice', 'share', room, '1', randomUUID(), 'bob');
  await run('alice', 'run-machine', room, '2', job, 'build');
  await lab.worker.tick();
  expect((await cli('bob', 'start-peer', room, '3', peer, job, 'test')).ok).toBe(false);
  await run('alice', 'invite-peer', room, '3', randomUUID(), job, 'bob');
  const start = ['start-peer', room, '4', peer, job, 'test'];
  expect(await run('bob', ...start)).toEqual(await run('bob', ...start));
  expect(host.start).toHaveBeenCalledTimes(1);
  expect(host.start.mock.calls[0][0]).not.toBe(peer);
  return { lab, room, job, peer, host };
}

it('can narrow a full delegation saved by a previous controller without restoring it on restart', async () => {
  const lab = await fixture();
  const { run, cli } = lab;
  const id = randomUUID(), job = randomUUID();
  await run('alice', 'create', id, 'Shared writing');
  await run('alice', 'share', id, '1', randomUUID(), 'bob');
  await run('alice', 'send', id, '2', job, 'Write a tutorial');
  await lab.worker.tick();
  const { grantId } = await run('bob', 'people');
  await lab.restart(databasePath => {
    const db = createSqliteDatabase(databasePath);
    try {
      db.prepare("UPDATE work_rooms SET body=json_set(body,'$.collaborators',json_array(?)) WHERE id=?").run(grantId, id);
    } finally { db.close(); }
  });
  expect((await run('bob', 'open', id)).collaborators).toEqual(['bob']);
  await run('alice', 'set-controls', id, '3', randomUUID(), job, 'bob', 'steer');
  await lab.restart();
  expect((await run('bob', 'open', id)).collaborators).toEqual([]);
  expect((await cli('bob', 'approve', id, '4', randomUUID(), job, `pint_${randomUUID()}`, 'allow-once')).ok).toBe(false);
  await run('bob', 'steer', id, '4', randomUUID(), job, 'live-turn', 'Include a diagram');
});

it('replaces each live permission independently, filters pending details and persists the grant', async () => {
  const lab = await fixture();
  const { run, cli, control } = lab;
  const id = randomUUID(), job = randomUUID(), approval = `pint_${randomUUID()}`, question = `pint_${randomUUID()}`;
  await run('alice', 'create', id, 'Release translations');
  await run('alice', 'share', id, '1', randomUUID(), 'bob');
  await run('alice', 'share', id, '2', randomUUID(), 'reader');
  await run('alice', 'send', id, '3', job, 'Prepare a glossary.');
  await lab.worker.tick();
  const grant = (version: number, value: string, member = 'bob') =>
    ['set-controls', id, String(version), randomUUID(), job, member, value];
  for (const value of ['', 'approve,', 'approve,approve', 'all', 'parallel', 'owner']) {
    expect((await cli('alice', ...grant(4, value))).ok).toBe(false);
  }
  expect((await cli('bob', ...grant(4, 'approve'))).ok).toBe(false);
  expect((await cli('alice', ...grant(4, 'steer', 'reader'))).ok).toBe(false);
  expect((await run('alice', 'open', id)).members).toEqual(expect.arrayContaining([
    expect.objectContaining({ userId: 'alice', self: true, canEditControls: false }),
    expect.objectContaining({ userId: 'bob', self: false, canEditControls: true, canClearControls: false, canEditParallel: false }),
    expect.objectContaining({ userId: 'reader', canEditControls: false, canEditParallel: false })
  ]));
  const initial = grant(4, 'steer');
  expect(await run('alice', ...initial)).toEqual(await run('alice', ...initial));
  expect((await cli('alice', ...grant(4, 'approve'))).ok).toBe(false);
  await lab.restart();
  const view = await run('bob', 'open', id);
  expect(view.members).toContainEqual(expect.objectContaining({ userId: 'bob', controls: ['steer'], parallel: false, self: true, canEditControls: false, canClearControls: false }));
  expect(view.collaborators).toEqual([]);
  expect(view.events.at(-1)).toMatchObject({ action: 'set-controls', recipient: 'bob', text: 'steer' });
  const approvalItem = { interactionId: approval, kind: 'approval', subject: 'command', command: 'ls', cwd: '/work', decisions: ['deny'] };
  const questionItem = { interactionId: question, kind: 'user_question', questions: [
    { id: 'q', prompt: 'Which language?', multiSelect: false, allowFreeText: true, options: [] }
  ] };
  const snapshot = { turnId: 'live-turn', interactions: [approvalItem, questionItem], extra: 'private' };
  control.mockResolvedValue(snapshot);
  expect((await run('bob', 'pending', id, job)).state).toEqual({ turnId: 'live-turn', interactions: [] });
  const decide = (v: number) => ['approve', id, String(v), randomUUID(), job, approval, 'deny'];
  const answer = (v: number) => ['answer', id, String(v), randomUUID(), job, question, '{"q":["French"]}'];
  const steer = (v: number) => ['steer', id, String(v), randomUUID(), job, 'live-turn', 'Translate the glossary.'];
  expect((await cli('bob', ...decide(5))).ok).toBe(false);
  expect((await cli('bob', ...answer(5))).ok).toBe(false);
  expect(control).toHaveBeenCalledTimes(1);
  await run('bob', ...steer(5));
  await run('alice', ...grant(6, 'answer,approve'));
  expect((await cli('bob', ...steer(7))).ok).toBe(false);
  expect((await run('bob', 'pending', id, job)).state.interactions).toEqual(snapshot.interactions);
  await run('bob', ...answer(7));
  await run('bob', ...decide(8));
  // Replace the grant during a provider read. Only the remaining question can cross the boundary.
  control.mockImplementationOnce(async () => {
    await run('alice', ...grant(9, 'answer'));
    return snapshot;
  });
  expect((await run('bob', 'pending', id, job)).state.interactions).toEqual([questionItem]);
  expect((await cli('bob', ...decide(10))).ok).toBe(false);
  await run('alice', ...grant(10, 'approve'));
  expect((await run('bob', 'pending', id, job)).state.interactions).toEqual([approvalItem]);
  expect((await cli('bob', ...answer(11))).ok).toBe(false);
  await run('alice', 'restrict', id, '11', randomUUID(), job, 'bob');
  expect((await cli('bob', 'pending', id, job)).ok).toBe(false);
  await run('alice', 'collaborate', id, '12', randomUUID(), job, 'bob');
  expect((await run('alice', 'open', id)).collaborators).toEqual(['bob']);
  await run('alice', ...grant(13, 'steer'));
  expect((await cli('bob', ...decide(14))).ok).toBe(false);
  await run('alice', 'unshare', id, '14', randomUUID(), 'bob');
  await run('alice', 'share', id, '15', randomUUID(), 'bob');
  expect((await cli('bob', ...steer(16))).ok).toBe(false);
  await run('alice', ...grant(16, 'steer'));
  lab.finished.add(job);
  await lab.worker.tick();
  expect((await run('bob', 'open', id)).members.every((m: { controls: string[] }) => !m.controls.length)).toBe(true);
  const next = randomUUID();
  await run('alice', 'send', id, '17', next, 'Draft the release announcement.');
  await lab.worker.tick();
  expect((await cli('bob', 'pending', id, next)).ok).toBe(false);
});

it('keeps parallel work separate from live controls and accounts for more than three peers', async () => {
  const others = ['editor', 'translator', 'designer', 'writer'];
  const { lab, room, job, host } = await livePeers(false, 4, others);
  const { run, cli } = lab;
  await run('alice', 'set-controls', room, '5', randomUUID(), job, 'bob', 'answer');
  expect((await run('bob', 'open', room)).members).toContainEqual(
    expect.objectContaining({ userId: 'bob', parallel: true, controls: ['answer'] }));
  expect((await run('alice', 'open', room)).members).toContainEqual(
    expect.objectContaining({ userId: 'bob', canEditControls: true, canEditParallel: true, canClearControls: true }));
  await run('alice', 'restrict', room, '6', randomUUID(), job, 'bob');
  expect((await run('bob', 'open', room)).invitedPeers).toEqual(['bob']);
  let v = 7;
  const peers: string[] = [];
  for (const user of others) {
    await run('alice', 'share', room, String(v++), randomUUID(), user);
    await run('alice', 'invite-peer', room, String(v++), randomUUID(), job, user);
    const peer = randomUUID();
    const text = 'Draft a release guide for ' + user;
    const result = await cli(user, 'start-peer', room, String(v), peer, job, text);
    if (user === 'writer') {
      expect(result.ok).toBe(false);
    } else {
      expect(result.ok).toBe(true);
      expect(host.start.mock.calls.at(-1)?.[1]).toBe(text);
      peers.push(peer);
      v++;
    }
  }
  expect(host.start).toHaveBeenCalledTimes(4);
  expect((await run('alice', 'open', room)).peers).toHaveLength(4);
  lab.config.peerLimit = 1; // A lower admission limit must still renew and clean all existing leases.
  await lab.restart();
  await lab.worker.tick();
  expect(host.renew).toHaveBeenCalledTimes(4);
  expect((await run('designer', 'peer', room, peers[2])).status).toBe('running');
  await run('alice', 'remove-peer', room, String(v), randomUUID(), job, 'designer');
  await lab.worker.tick();
  expect(host.stop).toHaveBeenCalledTimes(1);
  expect((await run('alice', 'open', room)).peers).toHaveLength(3);
});

it('renews only a valid peer across restart and drains a failed renewal without re-dispatch', async () => {
  const { lab, room, job, host, peer } = await livePeers();
  const [native, , , , lease] = host.start.mock.calls[0];
  const view = await lab.run('bob', 'open', room);
  expect(view.peers[0].leaseUntil).toBe(lease.expiresAt);
  expect(JSON.stringify(view)).not.toContain(lease.key);
  await lab.restart();
  await lab.worker.tick();
  expect(host.renew).toHaveBeenCalledWith(native, expect.objectContaining({ key: lease.key }), expect.any(AbortSignal));
  host.renew.mockRejectedValueOnce(new Error('Lost renewal'));
  host.stop.mockRejectedValueOnce(new Error('Offline'));
  await lab.worker.tick();
  expect((await lab.run('alice', 'open', room)).peers[0].state).toBe('stopping');
  expect((await lab.cli('bob', 'peer-input', room, '5', randomUUID(), job, peer, 'pwd')).ok).toBe(false);
  await lab.restart();
  await lab.worker.tick();
  expect(host.renew).toHaveBeenCalledTimes(2);
  expect(host.stop).toHaveBeenCalledTimes(2);
  expect(host.start).toHaveBeenCalledTimes(1);
  expect(lab.stop).not.toHaveBeenCalled();
});

it('never renews or relaunches a peer whose deadline passed during an outage', async () => {
  const { lab, room, job, host, peer } = await livePeers();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(host.start.mock.calls[0][4].expiresAt + 1);
  try {
    expect((await lab.run('bob', 'open', room)).peers[0].state).toBe('stopping');
    expect((await lab.cli('bob', 'peer-output', room, peer)).ok).toBe(false);
    await lab.restart();
    await lab.worker.tick();
    expect(host.renew).not.toHaveBeenCalled();
    expect(host.start).toHaveBeenCalledTimes(1);
    expect(host.stop).toHaveBeenCalledTimes(1);
    expect(await lab.run('alice', 'open', room)).toMatchObject({ run: job, peers: [] });
    expect(lab.stop).not.toHaveBeenCalled();
  } finally { clock.mockRestore(); }
});

it('keeps a four-person build private in a ten-team organization and drains only the removed teammate', async () => {
  const { lab, room, job, peer, host } = await livePeers(true);
  const { run, cli } = lab;
  await expect(lab.access('alice', 'grant', 'outsider', 'review')).rejects.toThrow();
  await run('alice', 'share', room, '5', randomUUID(), 'reader');
  await run('alice', 'share', room, '6', randomUUID(), 'helper');
  await run('alice', 'collaborate', room, '7', randomUUID(), job, 'helper');
  const view = await run('reader', 'open', room);
  expect(view.members).toHaveLength(4);
  expect(view.peers).toEqual([]);
  expect((await cli('reader', 'pending', room, job)).ok).toBe(false);
  expect((await cli('helper', 'peer-output', room, peer)).ok).toBe(false);
  await run('helper', 'steer', room, '8', randomUUID(), job, 'live-turn', 'skip benchmarks');
  expect((await run('bob', 'peer', room, peer)).status).toBe('running');
  await lab.removeMember('bob');
  expect((await cli('bob', 'open', room)).ok).toBe(false);
  await lab.restart();
  await lab.worker.tick();
  expect(host.stop).toHaveBeenCalledTimes(1);
  expect(host.renew).not.toHaveBeenCalled();
  expect(lab.stop).not.toHaveBeenCalled();
  expect((await run('helper', 'pending', room, job)).state.turnId).toBe('live-turn');
  expect(await run('alice', 'open', room)).toMatchObject({ phase: 'running', peers: [] });
});

it.each(['pending', 'peer-read'])('withholds %s if the driver session expires during the read', async action => {
  const { lab, room, job, peer, host } = await livePeers();
  await lab.run('alice', 'set-controls', room, '5', randomUUID(), job, 'bob', 'steer');
  lab.control.mockImplementationOnce(async () => {
    await lab.expireSession('alice');
    return { turnId: 'sensitive', interactions: [] };
  });
  host.read.mockImplementationOnce(async () => {
    await lab.expireSession('alice');
    return 'sensitive';
  });
  const result = await lab.cli('bob', action, room, ...(action === 'pending' ? [job] : [peer, 'file']));
  expect(action === 'pending' ? lab.control : host.read).toHaveBeenCalledOnce();
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain('sensitive');
});

it('rejects delegated work immediately when the driver session is gone but its grant still exists', async () => {
  const { lab, room, job, peer, host } = await livePeers();
  await lab.run('alice', 'collaborate', room, '5', randomUUID(), job, 'bob');
  await lab.expireSession('alice');
  expect((await lab.cli('alice', 'open', room)).ok).toBe(false);
  expect((await lab.cli('bob', 'steer', room, '6', randomUUID(), job, 'live-turn', 'new work')).ok).toBe(false);
  expect((await lab.cli('bob', 'peer-input', room, '6', randomUUID(), job, peer, 'pwd')).ok).toBe(false);
  expect(lab.control).not.toHaveBeenCalled();
  expect(host.input).not.toHaveBeenCalled();
});

it('allows another active peer to inspect and stop but not issue new input during cleanup', async () => {
  const { lab, room, job, peer, host } = await livePeers(true, 2);
  const other = randomUUID();
  await lab.run('alice', 'share', room, '5', randomUUID(), 'helper');
  await lab.run('alice', 'invite-peer', room, '6', randomUUID(), job, 'helper');
  await lab.run('helper', 'start-peer', room, '7', other, job, 'check docs');
  await lab.run('bob', 'stop-peer', room, '8', randomUUID(), job, peer);
  host.stop.mockRejectedValueOnce(new peerAdapter.PeerWorkPreservedError());
  await lab.worker.tick();
  expect(host.renew).toHaveBeenCalledTimes(1);
  expect(host.renew.mock.invocationCallOrder[0]).toBeLessThan(host.stop.mock.invocationCallOrder[0]);
  expect((await lab.run('helper', 'peer-output', room, other)).output).toBe('peer shell');
  expect((await lab.cli('helper', 'peer-input', room, '9', randomUUID(), job, other, 'pwd')).ok).toBe(false);
  await lab.run('helper', 'stop-peer', room, '9', randomUUID(), job, other);
  await lab.worker.tick();
  expect((await lab.run('alice', 'open', room)).peers).toEqual([]);
  expect(lab.stop).not.toHaveBeenCalled();
});

it('binds peer reads and shell to the invited member, holds checkout until cleanup, and durably fences revoked work', async () => {
  const { lab, room, job, peer, host } = await livePeers();
  const { run, cli } = lab;
  expect((await cli('alice', 'peer-output', room, peer)).ok).toBe(false);
  expect((await cli('bob', 'pending', room, job)).ok).toBe(false);
  expect((await cli('bob', 'start-peer', room, '5', randomUUID(), job, 'duplicate')).ok).toBe(false);
  expect(await run('bob', 'peer', room, peer)).toEqual({ peer, status: 'running', terminal: true, untrusted: true });
  expect((await run('bob', 'peer-read', room, peer, 'src/app.ts')).content).toBe('peer file');
  expect((await run('bob', 'peer-output', room, peer)).output).toBe('peer shell');
  const input = ['peer-input', room, '5', randomUUID(), job, peer, 'pwd'];
  await run('bob', ...input);
  await run('bob', ...input);
  expect(host.input).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(await run('alice', 'open', room))).not.toContain('pwd');
  lab.finished.add(job);
  await lab.worker.tick();
  expect((await run('alice', 'open', room)).machine.state).toBe('ready');
  await run('alice', 'remove-peer', room, '6', randomUUID(), job, 'bob');
  expect((await cli('bob', 'peer', room, peer)).ok).toBe(false);
  host.stop.mockRejectedValueOnce(new Error('offline'));
  await lab.worker.tick();
  await lab.restart();
  expect((await cli('alice', 'invite-peer', room, '7', randomUUID(), job, 'bob')).ok).toBe(false);
  await lab.worker.tick();
  expect(host.stop).toHaveBeenCalledTimes(2);
  expect((await run('alice', 'open', room)).machine.state).toBe('paused');
});

it('surfaces preserved work without unlocking the checkout and resumes cleanup after restart', async () => {
  const { lab, room, job, peer, host } = await livePeers();
  await lab.run('bob', 'stop-peer', room, '5', randomUUID(), job, peer);
  host.stop.mockRejectedValueOnce(new peerAdapter.PeerWorkPreservedError());
  await lab.worker.tick();
  expect((await lab.run('alice', 'open', room)).peers[0].state).toBe('preserved');
  await lab.restart();
  await lab.worker.tick();
  expect((await lab.run('alice', 'open', room)).peers).toEqual([]);
});

it('does not restore presence, controls or peer details when a removed member is shared back in', async () => {
  const { lab, room, job, peer, host } = await livePeers();
  const { run, cli } = lab;
  await run('alice', 'set-controls', room, '5', randomUUID(), job, 'bob', 'answer');
  await run('bob', 'pin', room);
  await run('bob', 'open', room);
  await run('alice', 'unshare', room, '6', randomUUID(), 'bob');
  expect((await cli('bob', 'open', room)).ok).toBe(false);
  await run('alice', 'share', room, '7', randomUUID(), 'bob');
  await lab.restart();
  const driver = await run('alice', 'open', room);
  expect(driver).toMatchObject({ viewing: ['alice'], peers: [{ peer, state: 'stopping' }] });
  expect(driver.members).toContainEqual(expect.objectContaining({ userId: 'bob', canEditParallel: false }));
  const restored = await run('bob', 'open', room);
  expect(restored).toMatchObject({ pinned: false, invitedPeers: [], peers: [] });
  expect(restored.members).toContainEqual(expect.objectContaining({ userId: 'bob', controls: [], parallel: false }));
  expect((await cli('bob', 'pending', room, job)).ok).toBe(false);
  expect((await cli('bob', 'peer-output', room, peer)).ok).toBe(false);
  expect(host.output).not.toHaveBeenCalled();
  await lab.worker.tick();
  expect(host.stop).toHaveBeenCalledOnce();
  expect(lab.stop).not.toHaveBeenCalled();
});

it('honors an explicit peer stop and cleans up revoked grants without stopping the driver', async () => {
  const { lab, room, job, peer, host } = await livePeers();
  await lab.run('bob', 'stop-peer', room, '5', randomUUID(), job, peer);
  await lab.worker.tick();
  expect(host.stop).toHaveBeenCalledTimes(1);
  await lab.run('bob', 'start-peer', room, '6', randomUUID(), job, 'new task');
  await lab.revoke('bob');
  await lab.worker.tick();
  expect(host.stop).toHaveBeenCalledTimes(2);
  expect(lab.stop).not.toHaveBeenCalled();
  expect((await lab.run('alice', 'open', room)).peers).toEqual([]);
});

it.each([true, false])('fences only uncertain peer starts until cleanup and never dispatches twice: %s', async uncertain => {
  const { lab, room, job, peer, host } = await livePeers();
  await lab.run('bob', 'stop-peer', room, '5', randomUUID(), job, peer);
  await lab.worker.tick();
  host.start.mockRejectedValueOnce(new peerAdapter.PeerStartError(uncertain));
  const args = ['start-peer', room, '6', randomUUID(), job, 'again'];
  expect((await lab.cli('bob', ...args)).ok).toBe(false);
  await lab.restart();
  expect((await lab.cli('bob', ...args)).ok).toBe(false);
  expect(host.start).toHaveBeenCalledTimes(2);
  const status = await lab.run('alice', 'open', room);
  expect(status.peers).toHaveLength(uncertain ? 1 : 0);
  expect(status.events.at(-1).delivery).toBe('unconfirmed');
  await lab.worker.tick();
  expect(host.stop).toHaveBeenCalledTimes(uncertain ? 2 : 1);
  expect((await lab.run('alice', 'open', room)).peers).toEqual([]);
});

it('retains unresolved peer cleanup until the provider confirms the lease is gone', async () => {
  const { lab, job, host, room } = await livePeers();
  host.stop.mockRejectedValue(new Error('disconnected'));
  lab.expiry.at = Date.now() - 1;
  await lab.worker.tick();
  expect((await lab.run('alice', 'open', room)).peers[0].state).toBe('stopping');
  await lab.release({ resourceId: job });
  await lab.worker.tick();
  expect((await lab.run('alice', 'open', room)).peers).toEqual([]);
  expect(lab.worker.status().runs[0].phase).toBe('unknown');
});

it('keeps two linked installations independent until the teammate loses shared Project access', async () => {
  const lab = await fixture(false, [], 0, 0, true);
  const localId = randomUUID();
  const room = randomUUID();
  await lab.run('alice', 'create', room, 'Checkout review');
  await lab.run('alice', 'share', room, '1', randomUUID(), 'bob');
  const install = async (label: string) => {
    const link = await lab.access('bob', 'link', randomUUID(), localId);
    if (!('installationId' in link)) throw new Error('Expected a checkout link');
    await lab.access('bob', 'login-linked', link.id, localId, 'build', lab.file(label), String(lab.port));
    expect((await lab.run(label, 'open', room)).title).toBe('Checkout review');
    return link;
  };
  const laptop = await install('laptop');
  const build = await install('build');
  expect(laptop.id).not.toBe(build.id);
  expect(await lab.access('alice', 'links')).toEqual({ links: [] });
  await expect(lab.access('outsider', 'link', randomUUID(), localId)).rejects.toThrow();
  await lab.restart();
  await lab.access('bob', 'unlink', laptop.id);
  expect((await lab.cli('laptop', 'open', room)).ok).toBe(false);
  expect(await lab.access('bob', 'links')).toEqual({ links: [build] });
  await lab.run('build', 'comment', room, '2', randomUUID(), 'Reproduced on the second checkout');
  expect((await lab.run('alice', 'open', room)).events.at(-1)).toMatchObject({ actor: 'bob', action: 'comment' });
  await lab.removeMember('bob');
  expect((await lab.cli('build', 'open', room)).ok).toBe(false);
  expect((await lab.cli('bob', 'open', room)).ok).toBe(false);
  expect((await lab.cli('alice', 'open', room)).ok).toBe(true);
});

it('rejects a replaced recipient or sender grant at dispatch without consuming the reviewed request',async()=>{
  const {worker,run,file}=await fixture(false);
  const key=JSON.parse(readFileSync(file('alice'),'utf8')).grants[0].secret;
  const identity=await run('alice','people');
  const expectedGrants={actor:identity.grantId,recipient:identity.people.find((p:{userId:string})=>p.userId==='bob').grantId};
  const command={action:'create',requestId:randomUUID(),title:'Forecast',userId:'bob',text:'Review the totals'};
  const dispatch=(expectedGrants:object)=>worker.team!.request(key,{command,expectedGrants,target:'build',project:'app-alice'});
  for (const mismatch of [{actor:randomUUID()},{recipient:undefined},{recipient:randomUUID()}])
    await expect(dispatch({...expectedGrants,...mismatch})).rejects.toThrow();
  expect((await run('bob','list')).threads).toHaveLength(0);
  await expect(dispatch(expectedGrants)).resolves.toMatchObject({id:command.requestId});
  expect((await run('bob','open',command.requestId)).events[0].text).toBe(command.text);
});

it('can check a committed edit after restart without repeating it or exposing it to another grant', async () => {
  const lab = await fixture(false);
  const id = randomUUID(), operation = randomUUID();
  const receipt = (user: string, room: string, op: string) => lab.run(user, 'receipt', room, op);
  expect(await receipt('alice', id, id)).toEqual({ id, operation: id, confirmed: false });
  await lab.run('alice', 'create', id, 'Notes', 'reader');
  await lab.run('reader', 'comment', id, '1', operation, 'Review');
  await lab.restart();
  expect(await receipt('alice', id, id)).toEqual({ id, operation: id, confirmed: true });
  expect((await receipt('reader', id, operation)).confirmed).toBe(true);
  expect((await receipt('alice', id, operation)).confirmed).toBe(false);
  expect((await receipt('reader', randomUUID(), operation)).confirmed).toBe(false);
  expect((await receipt('bob', id, id)).confirmed).toBe(false);
  const rejected = randomUUID();
  expect((await lab.cli('reader', 'comment', id, '1', rejected, 'Stale')).ok).toBe(false);
  expect((await receipt('reader', id, rejected)).confirmed).toBe(false);
  expect((await lab.run('alice', 'open', id)).version).toBe(2);
  await lab.run('alice', 'unshare', id, '2', randomUUID(), 'reader');
  expect((await lab.cli('reader', 'receipt', id, operation)).ok).toBe(false);
  expect(lab.submit).not.toHaveBeenCalled();
});
