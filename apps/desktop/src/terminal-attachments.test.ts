import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync, chmodSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalSession } from '@zana-ai/zcc-domain/product';
import { TerminalAttachments } from './terminal-attachments.js';

describe.skipIf(!process.getuid)('desktop native terminal attachments', () => {
  let dir: string, root: string, project: string, agent: TerminalSession;
  let backend: EventEmitter & {
    getBacklog: () => string; getSession: (id: string) => TerminalSession | null;
    write: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn>;
  };
  let attachments: TerminalAttachments;
  let signal: AbortSignal;
  const sockets: Socket[] = [];

  function setup(idleMs = 10_000) {
    return new TerminalAttachments({
      ptys: backend, localProjects: () => [{ id: 'project', path: project }],
      localHostId: () => 'desktop', root, idleMs
    });
  }
  function open(owner = 1, projectId = 'project', sessionId = 'agent') {
    return attachments.open(owner, projectId, sessionId, signal);
  }
  function location(id: string) {
    return join(root, createHash('sha256').update(id).digest('hex').slice(0, 32));
  }
  function peer(id: string, credential: string | null = id) {
    const client = createConnection(join(location(id), 'pty.sock'));
    if (credential !== null) client.once('connect', () => client.write(JSON.stringify({ attach: credential }) + '\n'));
    client.on('error', () => {});
    sockets.push(client);
    return client;
  }
  beforeEach(() => {
    dir = mkdtempSync('/tmp/zcc-term-');
    root = join(dir, 'relay');
    project = join(dir, 'project');
    mkdirSync(project);
    agent = { id: 'agent', projectId: 'project', cwd: project, title: 'Agent', status: 'running', profile: 'pi', createdAt: 0 };
    backend = Object.assign(new EventEmitter(), {
      getSession: (id: string) => id === agent.id ? agent : null,
      getBacklog: () => '\x1b[32mReady', write: vi.fn(), resize: vi.fn()
    });
    signal = new AbortController().signal;
    attachments = setup();
  });
  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.destroy();
    attachments.dispose();
    rmSync(dir, { recursive: true, force: true });
  });

  it('replays and streams VT, accepts fragmented UTF-8 keyboard and resize frames and reconnects to the same PTY', async () => {
    const { id } = await open();
    const leaseDir = location(id);
    expect(lstatSync(root).mode & 0o777).toBe(0o700);
    expect(lstatSync(leaseDir).mode & 0o777).toBe(0o700);
    for (const filename of ['binding.json', 'pty.sock']) expect(lstatSync(join(leaseDir, filename)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(leaseDir, 'binding.json'), 'utf8'))).toEqual({
      projectId: 'project', sessionId: 'agent', cwd: realpathSync(project), title: 'Agent'
    });
    const first = peer(id);
    expect(String((await once(first, 'data'))[0])).toBe('\x1b[32mReady');
    const live = once(first, 'data');
    backend.emit('data', 'other', 'ignored');
    backend.emit('data', 'agent', ' → prompt');
    expect(String((await live)[0])).toBe(' → prompt');

    const frame = Buffer.from(JSON.stringify({ input: '☃\x1b[B' }) + '\n{"size":[125,37]}\n');
    const split = frame.indexOf('☃') + 1;
    first.write(frame.subarray(0, split));
    first.write(frame.subarray(split));
    await vi.waitFor(() => expect(backend.resize).toHaveBeenCalledWith('agent', 125, 37));
    expect(backend.write).toHaveBeenCalledWith('agent', '☃\x1b[B');
    await once(peer(id, null), 'close');
    const ended = once(first, 'close');
    first.end();
    await ended;
    const second = peer(id);
    expect(String((await once(second, 'data'))[0])).toContain('Ready');
    const closed = once(second, 'close');
    backend.emit('exit', 'agent', 0);
    await closed;
    expect(existsSync(leaseDir)).toBe(false);
  });

  it.each([
    ['unknown session', {}, 'project', 'other'], ['wrong project', {}, 'other', 'agent'],
    ['shell', { profile: 'shell' }], ['remote', { remoteTunnel: { ok: true } }],
    ['machine owned elsewhere', { hostId: 'peer' }], ['runtime host', { environment: 'runtime-host' }],
    ['scheduler', { scheduled: true }], ['background', { headless: true }],
    ['sign-in', { providerSignIn: { providerId: 'x' } }], ['exited', { status: 'exited' }]
  ] as const)('rejects %s before creating a lease', async (_case, change, projectId = 'project', sessionId = 'agent') => {
    Object.assign(agent, change);
    await expect(open(1, projectId, sessionId)).rejects.toThrow();
    expect(existsSync(root)).toBe(false);
  });

  it('requires the undiscoverable lease credential before replay, input and resize', async () => {
    const { id } = await open();
    expect(readFileSync(join(location(id), 'binding.json'), 'utf8')).not.toContain(id);
    const unauthenticated = peer(id, null);
    await once(unauthenticated, 'connect');
    const spy = vi.fn();
    unauthenticated.on('data', spy);
    backend.emit('data', 'agent', 'private');
    const closed = once(unauthenticated, 'close');
    unauthenticated.write('{"input":"typed without a lease"}\n');
    await closed;
    expect(spy).not.toHaveBeenCalled();
    expect(backend.write).not.toHaveBeenCalled();
    await once(peer(id, randomUUID()), 'close');
    const unfinished = peer(id, null);
    await once(unfinished, 'connect');
    const complete = peer(id);
    expect(String((await once(complete, 'data'))[0])).toContain('Ready');
    const gone = once(unfinished, 'close');
    attachments.closeWindow(1);
    await gone;
  });

  it('confines symlinks and supports main-stamped worktrees, including subdirectories', async () => {
    const outside = join(dir, 'worktree');
    mkdirSync(outside);
    agent.cwd = join(outside, 'nested');
    mkdirSync(agent.cwd);
    symlinkSync(agent.cwd, join(project, 'escape'));
    agent.cwd = join(project, 'escape');
    await expect(open()).rejects.toThrow('outside');
    agent.worktree = { path: outside, branch: 'feature' };
    const { id } = await open();
    expect(JSON.parse(readFileSync(join(location(id), 'binding.json'), 'utf8')).cwd).toBe(realpathSync(agent.cwd));
  });

  it('rejects loose permissions and symlinks at the fixed parent', async () => {
    mkdirSync(root, { mode: 0o700 });
    chmodSync(root, 0o755);
    await expect(open()).rejects.toThrow('directory');
    rmSync(root, { recursive: true });
    symlinkSync(project, root);
    await expect(open()).rejects.toThrow('directory');
  });

  it('settles superseded opens, protects window ownership and clears idle, window and shutdown leases', async () => {
    attachments.dispose();
    attachments = setup(120);
    const earlier = open();
    const latest = open();
    await expect(earlier).rejects.toThrow('expired');
    const { id } = await latest;
    await expect(open(2)).rejects.toThrow('another window');
    attachments.close(2, id);
    expect(existsSync(location(id))).toBe(true);
    const newer = await open();
    expect(existsSync(location(id))).toBe(false);
    await vi.waitFor(() => expect(existsSync(location(newer.id))).toBe(false));
    const next = await open(2);
    attachments.closeWindow(2);
    expect(existsSync(location(next.id))).toBe(false);
    const last = await open();
    attachments.dispose();
    expect(existsSync(location(last.id))).toBe(false);
    expect(backend.listenerCount('data')).toBe(0);
    await expect(open()).rejects.toThrow('unavailable');
  });

  it.each([
    '{oops}\n', '{"size":[1,-1]}\n', '{"size":[100,10],"sessionId":"other"}\n',
    '{"sessionId":"other"}\n', 'x'.repeat(256 * 1024 + 1), 'x'.repeat(256 * 1024 + 1) + '\n'
  ])('disconnects a peer that sends invalid input (%#)', async (bad) => {
    const { id } = await open();
    const client = peer(id);
    await once(client, 'data');
    const closed = once(client, 'close');
    client.write(bad);
    await closed;
    expect(backend.write).not.toHaveBeenCalled();
    expect(backend.resize).not.toHaveBeenCalled();
    attachments.close(1, id);
    expect(existsSync(location(id))).toBe(false);
  });

  it('drops output to a slow reader and refuses further input to an unavailable session', async () => {
    const { id } = await open();
    const client = peer(id);
    await once(client, 'data');
    const closed = once(client, 'close');
    backend.emit('data', 'agent', 'x'.repeat(1024 * 1024 + 1));
    await closed;
    const again = peer(id);
    await once(again, 'data');
    agent.status = 'exited';
    const lost = once(again, 'close');
    again.write('{"input":"hello"}\n');
    await lost;
    expect(backend.write).not.toHaveBeenCalled();
  });
});
