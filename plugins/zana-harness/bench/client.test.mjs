import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { session } from './fixture.mjs';

vi.mock('./fixture.mjs', () => ({ session: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:readline', () => ({ createInterface: vi.fn() }));

const originalArgv = process.argv;
const dynamicTools = [{ name: 'library_list', type: 'function', inputSchema: { type: 'object' } }];
let dir, output, child, send, call, close, sent;
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  dir = mkdtempSync(join(tmpdir(), 'zh-client-'));
  output = vi.spyOn(console, 'log').mockImplementation(() => {});
  call = vi.fn(async ({ tool }) => ({ success: tool === 'library_list', contentItems: [{ text: 'reply' }] }));
  close = vi.fn();
  session.mockResolvedValue({ dynamicTools, resource: { instructions: 'Test instructions', close }, call });
  sent = [];
  child = Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), {
      write: (value) => sent.push(JSON.parse(value)),
      end: vi.fn(),
    }),
    stdout: new EventEmitter(),
    kill: vi.fn(),
  });
  spawn.mockReturnValue(child);
  createInterface.mockReturnValue({
    on: (event, callback) => {
      expect(event).toBe('line');
      send = (message) => callback(JSON.stringify(message));
    },
  });
});

afterEach(() => {
  process.argv = originalArgv;
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

async function start(driver) {
  const log = join(dir, 'metrics.jsonl');
  process.argv = ['node', 'client.mjs', driver, 'direct', '3', log, 'count'];
  await import('./client.mjs');
  expect(session).toHaveBeenCalledWith(dir, 'direct', 3, expect.any(Function));
  expect(JSON.parse(readFileSync(log, 'utf8'))).toMatchObject({
    toolCount: 1,
    schemaBytes: Buffer.byteLength(JSON.stringify(dynamicTools)),
  });
}

it('negotiates read-only Codex, dispatches only tool requests and records one final answer', async () => {
  vi.useFakeTimers();
  await start('codex');
  expect(spawn).toHaveBeenCalledWith(
    'codex',
    expect.arrayContaining(['features.shell_tool=false']),
    expect.any(Object),
  );
  expect(sent[0]).toMatchObject({ id: 1, method: 'initialize', jsonrpc: '2.0' });
  await send({ id: 1, result: {} });
  expect(sent[1].method).toBe('initialized');
  expect(sent[2]).toMatchObject({
    method: 'thread/start',
    params: { sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true, dynamicTools },
  });
  await send({ id: 2, result: { model: 'model', thread: { id: 't' } } });
  expect(sent[3]).toMatchObject({
    method: 'turn/start',
    params: { threadId: 't', input: [{ text: 'count' }] },
  });
  await send({ id: 4, method: 'item/unsupported' });
  expect(sent[4]).toMatchObject({ id: 4, error: { code: -32601 } });
  await send({ id: 5, method: 'item/tool/call', params: { tool: 'library_list' } });
  expect(call).toHaveBeenCalledTimes(1);
  expect(sent[5]).toMatchObject({ id: 5, result: { success: true } });
  await send({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: 6 } } } });
  await send({ method: 'item/completed', params: { item: { type: 'agentMessage', text: '7' } } });
  await send({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
  child.emit('exit');
  expect(output).toHaveBeenCalledTimes(1);
  expect(JSON.parse(output.mock.calls[0][0])).toEqual({
    model: 'model',
    answer: '7',
    usage: { inputTokens: 6 },
    status: 'completed',
  });
  expect(close).toHaveBeenCalledTimes(1);
  expect(child.stdin.end).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1200);
  expect(child.kill).toHaveBeenLastCalledWith('SIGKILL');
});

it('tears down once on an RPC error followed by a broken input stream', async () => {
  vi.useFakeTimers();
  await start('codex');
  await send({ error: { message: 'private error data' } });
  child.stdin.emit('error', Error('closed'));
  expect(JSON.parse(output.mock.calls[0][0])).toEqual({ model: '', answer: '', status: 'rpc_error' });
  expect(close).toHaveBeenCalledTimes(1);
});

it('serves MCP without starting Codex and converts tool results and errors', async () => {
  await start('mcp');
  expect(spawn).not.toHaveBeenCalled();
  await send({ method: 'notifications/initialized' });
  expect(output).not.toHaveBeenCalled();
  await send({ id: 0, method: 'initialize', params: { protocolVersion: 'test' } });
  await send({ id: 1, method: 'tools/list' });
  await send({ id: 2, method: 'tools/call', params: { name: 'library_list' } });
  await send({ id: 3, method: 'tools/call', params: { name: 'unknown', arguments: { unsafe: true } } });
  await send({ id: 4, method: 'ping' });
  expect(call.mock.calls.map(([args]) => args)).toEqual([
    { callId: 'case-2', tool: 'library_list', arguments: {} },
    { callId: 'case-3', tool: 'unknown', arguments: { unsafe: true } },
  ]);
  const messages = output.mock.calls.map(([line]) => JSON.parse(line));
  expect(messages[0]).toMatchObject({
    id: 0,
    result: { protocolVersion: 'test', instructions: 'Test instructions' },
  });
  expect(messages[1].result.tools).toEqual([{ name: 'library_list', inputSchema: { type: 'object' } }]);
  expect(messages[2].result).toEqual({ isError: false, content: [{ type: 'text', text: 'reply' }] });
  expect(messages[3].result.isError).toBe(true);
  expect(messages[4]).toEqual({ jsonrpc: '2.0', id: 4, result: {} });
});
