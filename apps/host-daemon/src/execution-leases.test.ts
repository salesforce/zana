import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { HOST_RPC_PROTOCOL_VERSION, type HostRpcCommand } from '@zana-ai/zcc-contracts/host-rpc';
import { createCommandRuntime, dispatchHostCommand, type ThreadWorkInput } from './command-dispatch.js';
import { handleHostRpcRequest } from './command-router.js';
import { HostCommandError } from './host-command-error.js';

afterEach(() => vi.useRealTimers());

function fixture() {
  vi.useFakeTimers();
  const cwd = realpathSync(tmpdir());
  const threadId = randomUUID(), environmentId = randomUUID(), sessionId = randomUUID();
  const keyHash = 'b'.repeat(64), expiresAt = Date.now() + 60_000;
  const startWork = vi.fn(async (_input: ThreadWorkInput) => {}), stopWork = vi.fn(async () => {});
  const startTerminal = vi.fn(async () => {}), stopTerminal = vi.fn(async () => {});
  const emit = vi.fn(), writeTerminal = vi.fn(async () => {});
  const runtime = createCommandRuntime({ startWork, stopWork, startTerminal, stopTerminal, writeTerminal, emit,
    verifyProviders: async () => ({ providers: [] }) });
  runtime.environments.set(environmentId, { path: cwd, workspaceProvisionType: 'managed-worktree' });
  const call = (command: HostRpcCommand) => dispatchHostCommand(runtime, command);
  const start = { type: 'thread.start' as const, threadId, environmentId, projectId: 'project', providerId: 'shell', input: [],
    executionLease: { keyHash, expiresAt } };
  const renew = { type: 'thread.lease.renew' as const, threadId, environmentId, keyHash, expiresAt };
  const terminal = { type: 'terminal.start' as const, sessionId, root: cwd, leaseOwner: { threadId, keyHash } };
  const input = { type: 'terminal.input' as const, sessionId, data: 'pwd\r', leaseOwner: terminal.leaseOwner };
  const stop = { type: 'thread.stop' as const, threadId };
  return { startWork, stopWork, startTerminal, stopTerminal, writeTerminal, emit, runtime, call, start, renew, terminal, input, stop };
}

it('renews only the same live binding and expires its shell and provider without affecting the driver', async () => {
  const { startWork, stopWork, stopTerminal, emit, runtime, call, start, renew, terminal, input } = fixture();
  const driver = randomUUID();
  runtime.threads.set(driver, { environmentId: randomUUID(), providerId: 'codex' });
  await call(start);
  expect(startWork.mock.calls[0]?.[0]).not.toHaveProperty('executionLease');
  await call(terminal);
  await vi.advanceTimersByTimeAsync(30_000);
  const extended = { ...renew, expiresAt: Date.now() + 60_000 };
  const response = await handleHostRpcRequest(runtime, { type: 'host-rpc.request', protocolVersion: HOST_RPC_PROTOCOL_VERSION,
    requestId: randomUUID(), command: extended });
  expect(response).toMatchObject({ ok: true, result: { threadId: start.threadId, expiresAt: extended.expiresAt } });
  expect(JSON.stringify(response)).not.toContain(renew.keyHash);
  await expect(call(renew)).rejects.toThrow('lease');
  await call(extended);
  await vi.advanceTimersByTimeAsync(31_000);
  await call(input);
  expect(stopWork).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(29_000);
  expect(stopWork).toHaveBeenCalledExactlyOnceWith({ threadId: start.threadId });
  expect(stopTerminal).toHaveBeenCalledExactlyOnceWith({ sessionId: terminal.sessionId });
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'terminal.exited', terminalId: terminal.sessionId }));
  expect([...runtime.threads.keys()]).toEqual([driver]);
  expect(runtime.terminals.size).toBe(0);
  await expect(call({ ...terminal, root: process.cwd(), leaseOwner: undefined })).rejects.toThrow('lease');
  await expect(call({ ...extended, expiresAt: Date.now() + 10_000 })).rejects.toThrow('lease');
  await expect(call(input)).rejects.toThrow('lease');
  await expect(call(start)).rejects.toThrow('lease');
  expect(vi.getTimerCount()).toBe(0);
});

it('refuses unleased access, unrelated keys, extra shells and other checkouts before writes', async () => {
  const { runtime, call, start, renew, terminal, input, writeTerminal, startTerminal } = fixture();
  await expect(call(renew)).rejects.toThrow('lease');
  await expect(call(terminal)).rejects.toThrow('leased terminal');
  await expect(call(input)).rejects.toThrow('lease');
  await call(start);
  await expect(call({ ...start, threadId: randomUUID(), executionLease: undefined })).rejects.toThrow('lease');
  await expect(call({ type: 'thread.input', threadId: start.threadId, data: 'bad' })).rejects.toThrow('lease');
  await expect(call({ type: 'turn.submit', threadId: start.threadId, environmentId: start.environmentId, input: [] })).rejects.toThrow('lease');
  for (const patch of [{ environmentId: randomUUID() }, { keyHash: 'a'.repeat(64) }, { threadId: randomUUID() }, { expiresAt: Date.now() + 66_000 }]) {
    await expect(call({ ...renew, ...patch })).rejects.toThrow('lease');
  }
  for (const patch of [{ leaseOwner: undefined }, { root: process.cwd() }, { command: 'id' }, { leaseOwner: { ...terminal.leaseOwner, keyHash: 'a'.repeat(64) } }]) {
    await expect(call({ ...terminal, ...patch })).rejects.toThrow();
  }
  await call(terminal);
  await expect(call({ ...terminal, sessionId: randomUUID() })).rejects.toThrow('lease');
  expect(startTerminal).toHaveBeenCalledTimes(1);
  for (const patch of [{ leaseOwner: undefined }, { sessionId: randomUUID() }, { leaseOwner: { ...input.leaseOwner, keyHash: 'e'.repeat(64) } }]) {
    await expect(call({ ...input, ...patch })).rejects.toThrow('lease');
  }
  for (const data of ['pwd', '\r', 'id\r', 'pwd\rls\r', 'ls\npwd\r', 'echo text; id\r', `echo ${'a'.repeat(2044)}\r`]) {
    await expect(call({ ...input, data })).rejects.toThrow('lease');
  }
  expect(writeTerminal).not.toHaveBeenCalled();
  await call({ ...input, data: 'git status --short\r' });
  expect(writeTerminal).toHaveBeenCalledTimes(1);
  expect(() => runtime.executionLeases!.guardTerminal(randomUUID(), 'id\r')).not.toThrow();
  runtime.executionLeases!.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('fences writes immediately, retries failed stops and never reopens the lease', async () => {
  const { runtime, call, start, stop, renew, input, terminal, stopWork, stopTerminal } = fixture();
  await call(start);
  await call(terminal);
  stopTerminal.mockRejectedValueOnce(new Error('retry'));
  await expect(call(stop)).rejects.toThrow('not confirmed');
  await expect(call(renew)).rejects.toThrow('lease');
  await expect(call(input)).rejects.toThrow('lease');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(stopTerminal).toHaveBeenCalledTimes(2);
  expect(stopWork).toHaveBeenCalledTimes(1);
  await runtime.executionLeases!.releaseEnvironment(start.environmentId);
  runtime.executionLeases!.forget(start.environmentId);
  expect(vi.getTimerCount()).toBe(0);
  await expect(call(renew)).rejects.toThrow('lease');
});

it('does not let a delayed start restore a stopped thread', async () => {
  const { call, start, runtime, startWork, stopWork, stop } = fixture();
  let resolveStart!: () => void;
  startWork.mockImplementationOnce(() => new Promise<void>(resolve => { resolveStart = resolve; }));
  const pending = call(start);
  await vi.advanceTimersByTimeAsync(0);
  await Promise.all([call(stop), call(stop)]);
  resolveStart();
  await expect(pending).rejects.toThrow('lease');
  expect(stopWork).toHaveBeenCalledTimes(1);
  expect(runtime.threads.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('fails closed for invalid deadlines, unsupported targets and unknown provider sessions', async () => {
  const { call, start, runtime, stopWork, startWork, stop } = fixture();
  await expect(call({ ...start, executionLease: { ...start.executionLease, expiresAt: Date.now() } })).rejects.toThrow('lease');
  runtime.environments.get(start.environmentId)!.workspaceProvisionType = 'unmanaged';
  await expect(call(start)).rejects.toThrow('lease');
  expect(startWork).not.toHaveBeenCalled();
  runtime.environments.get(start.environmentId)!.workspaceProvisionType = 'managed-worktree';
  startWork.mockRejectedValueOnce(new Error('Provider failed'));
  stopWork.mockRejectedValueOnce(new HostCommandError('unknown_thread', 'Gone'));
  await expect(call(start)).rejects.toThrow('Provider failed');
  await call(stop);
  expect(stopWork).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
