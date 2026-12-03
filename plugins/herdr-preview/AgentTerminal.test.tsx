// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { AgentTerminal } from './AgentTerminal';
import { createAgentTransport } from './agent-transport';
import type { ProjectShell, TerminalHandlers } from './transport';

const mock = vi.hoisted(() => ({ rpc: vi.fn(), focus: vi.fn(), write: undefined as ((s: string) => Promise<void>) | undefined, handlers: { onData: vi.fn(), onReset: vi.fn(), onIncompleteHistory: vi.fn(), onExit: vi.fn() } }));
vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({ callPluginRpc: mock.rpc }));
vi.mock('./TerminalThemePicker', () => ({ TerminalThemePicker: () => <button>Theme</button> }));
vi.mock('./ProjectTerminal', () => ({
  TerminalScreen({ transport, shell, emulator, onUnavailable }: any) {
    useEffect(() => {
      emulator.current = { focus: mock.focus };
      const conn = transport.connect(shell, { ...mock.handlers, onExit: onUnavailable }, { cols: 91, rows: 25 });
      mock.write = conn.write;
      conn.ready.catch(onUnavailable);
      return () => conn.dispose();
    }, [emulator, onUnavailable, shell, transport]);
    return <div>Screen</div>;
  },
}));
const identity = { pluginId: 'test', projectId: 'project', sessionId: 'session', attachmentId: 'lease' };
const shell: ProjectShell = { title: 'Agent', id: 'session', source: 'desktop' };
const grid = { cols: 91, rows: 25 };
const onUnavailable = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  mock.rpc.mockImplementation(async (_plugin, method) => {
    if (method.endsWith('start')) return { viewId: 'handle' };
    if (method.endsWith('read')) return { text: '', cursor: 0 };
    return { ok: true };
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
it('mounts the selected session and sends native pane commands without replacing the connection', async () => {
  const ui = render(<AgentTerminal {...identity} profile="copilot" title="Agent" active onUnavailable={onUnavailable} />);
  const right = screen.getByRole('button', { name: 'Split right' });
  await waitFor(() => expect(right).toHaveProperty('disabled', false));
  expect(mock.rpc).toHaveBeenCalledWith('test','desktop.agent.start',{ projectId:'project',sessionId:'session',attachmentId:'lease',...grid });
  for (const [label, action] of [['Split right','splitRight'], ['Split below','splitBelow'],['Toggle pane zoom','toggleZoom']]) {
    fireEvent.click(screen.getByRole('button',{ name: label }));
    await waitFor(() => expect(mock.rpc).toHaveBeenCalledWith('test','desktop.agent.action',{viewId:'handle', action}));
  }
  mock.rpc.mockImplementationOnce(async () => { throw Error('Split unavailable'); });
  fireEvent.click(right);
  expect((await screen.findByRole('alert')).textContent).toContain('Split unavailable');
  ui.rerender(<AgentTerminal {...identity} profile="copilot" title="Renamed" active={false} onUnavailable={onUnavailable} />);
  expect(mock.rpc.mock.calls.filter(args => args[1] === 'desktop.agent.start')).toHaveLength(1);
  ui.unmount();
  expect(mock.rpc).toHaveBeenCalledWith('test','desktop.agent.close',{ viewId:'handle' });
});
it('handles failure and unmount while starting without leaving a client', async () => {
  mock.rpc.mockRejectedValueOnce(Error('runtime unavailable'));
  const ui = render(<AgentTerminal {...identity} profile="pi" title="Pi" active onUnavailable={onUnavailable} />);
  await waitFor(() => expect(onUnavailable).toHaveBeenCalledOnce());
  ui.unmount();
  const transport = createAgentTransport(identity, () => true, vi.fn());
  const skip = transport.connect(shell, mock.handlers, grid); skip.dispose(); await skip.ready;
  let finish!: (value: unknown) => void;
  mock.rpc.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
  const conn = transport.connect(shell, mock.handlers, grid);
  await Promise.resolve();
  conn.dispose(); finish({viewId:'late'}); await conn.ready;
  expect(mock.rpc).toHaveBeenCalledWith('test','desktop.agent.close',{viewId:'late'});
});
it('drains output, responds to lost history and sends ordered UTF-8 input and resizes', async () => {
  vi.useFakeTimers();
  const change = vi.fn();
  const transport = createAgentTransport(identity, () => false,change);
  const conn = transport.connect(shell, mock.handlers as TerminalHandlers,grid);
  await conn.ready;
  mock.rpc.mockResolvedValueOnce({ text:'PTY data', cursor:10, reset:true });
  await vi.advanceTimersByTimeAsync(1);
  expect(mock.handlers.onReset).toHaveBeenCalled(); expect(mock.handlers.onIncompleteHistory).toHaveBeenCalled();
  expect(mock.handlers.onData).toHaveBeenCalledWith('PTY data');
  let unblock!: (value: unknown) => void;
  mock.rpc.mockImplementationOnce(() => new Promise(resolve => {unblock = resolve;}));
  const paste = conn.write('x'.repeat(4095) + '🫶' + 'z');
  await Promise.resolve();
  const enter = conn.write('\r');
  unblock({});
  await Promise.all([paste,enter]);
  await conn.resize(114,48);
  const sends = mock.rpc.mock.calls.filter(args => args[1] === 'desktop.agent.send').map(args => args[2]);
  expect(sends).toEqual([{ viewId:'handle',data:'x'.repeat(4095)+'🫶' },{ viewId:'handle',data:'z' }, {viewId:'handle',data:'\r'},{ viewId:'handle',cols:114,rows:48 }]);
  mock.rpc.mockRejectedValueOnce(Error('Disconnected'));
  await vi.advanceTimersByTimeAsync(1);
  expect(mock.handlers.onExit).toHaveBeenCalledWith('Herdr read failed. Disconnected');
  await expect(conn.resize(91,25)).rejects.toThrow();
  expect(change.mock.calls.at(-1)).toEqual([]);
  conn.dispose();
});

it('coalesces all 256 palette replies while the initial resize RPC is pending', async () => {
  const conn = createAgentTransport(identity, () => true, vi.fn()).connect(shell, mock.handlers, grid);
  await conn.ready;
  let release!: (value: unknown) => void;
  mock.rpc.mockImplementationOnce(() => new Promise(resolve => {release = resolve;}));
  const sizing = conn.resize(95,32);
  await Promise.resolve();
  const replies = Array.from({length:256}, (_, i) => '\x1b]4;' + i + ';rgb:aaaa/bbbb/cccc\x1b\\');
  const writes = replies.map(reply => conn.write(reply));
  const enter = conn.write('\r');
  release({});
  await Promise.all([sizing, ...writes, enter]);
  const frames = mock.rpc.mock.calls.filter(args => args[1].endsWith('send') && args[2].data).map(args => args[2].data);
  expect(frames.join('')).toBe(replies.join('') + '\r');
  expect(frames.length).toBeLessThan(4);
  expect(mock.handlers.onExit).not.toHaveBeenCalled();
  conn.dispose();
});

it('holds typing across a split click until Herdr confirms the new pane has focus', async () => {
  const ui = render(<AgentTerminal {...identity} profile="pi" title="Pi" active onUnavailable={onUnavailable} />);
  const right = screen.getByRole('button', { name:'Split right' });
  await waitFor(() => expect(right).toHaveProperty('disabled',false));
  let oldRead!: (value: unknown) => void, focused!: () => void;
  const received = { agent: '', shell: '' };
  let destination: keyof typeof received = 'agent';
  mock.rpc.mockImplementation(async (_plugin, method, args) => {
    if (method.endsWith('read')) return {text:'',cursor:0};
    if (method.endsWith('action')) return new Promise(resolve => {
      focused = () => { destination = 'shell'; resolve({ok:true}); };
    });
    if (method.endsWith('send')) {
      received[destination] += args.data;
      if (args.data === 'old draft') await new Promise(resolve => {oldRead = resolve;});
    }
    return {ok:true};
  });
  const pending = mock.write!('old draft');
  await waitFor(() => expect(oldRead).toBeDefined());
  fireEvent.click(right);
  expect(mock.focus).toHaveBeenCalled();
  const typing = [...'printf READY\r'].map(key => mock.write!(key));
  expect(received).toEqual({ agent:'old draft', shell:'' });
  expect(focused).toBeUndefined();
  oldRead({});
  await pending;
  await waitFor(() => expect(focused).toBeDefined());
  expect(received).toEqual({ agent:'old draft', shell:'' });
  focused();
  await Promise.all(typing);
  expect(received).toEqual({ agent:'old draft', shell:'printf READY\r' });
  ui.unmount();
});

it('restores focus when returning to the agent and respects focus elsewhere in Zana', async () => {
  const props = { ...identity, profile: 'pi', title: 'Review', showTitle: true, onUnavailable };
  const node = (active: boolean) => <><button>Project search</button><AgentTerminal {...props} active={active} /></>;
  const view = render(node(false));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Split right' })).toHaveProperty('disabled', false));
  expect(screen.getByTitle('Review').textContent).toBe('Review');
  view.rerender(node(true));
  expect(mock.focus).toHaveBeenCalledOnce();

  view.rerender(node(false));
  screen.getByRole('button', { name: 'Project search' }).focus();
  view.rerender(node(true));
  expect(mock.focus).toHaveBeenCalledOnce();
  expect(document.activeElement?.textContent).toBe('Project search');

  view.rerender(node(false));
  screen.getByRole('button', { name: 'Theme' }).focus();
  view.rerender(node(true));
  expect(mock.focus).toHaveBeenCalledTimes(2);
});

it('logs only an actionable diagnostic when the original CLI attachment is gone', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    mock.rpc.mockRejectedValueOnce(Error('/private/example/agent: attachment has ended'));
    render(<AgentTerminal {...identity} profile="pi" title="Review" active onUnavailable={onUnavailable} />);
    await waitFor(() => expect(onUnavailable).toHaveBeenCalledOnce());
    expect(warning).toHaveBeenCalledWith('[Herdr] Restoring the Zana terminal', 'start', 'attachment has ended');
  } finally {
    warning.mockRestore();
  }
});

it('ignores a repeated split while the first one is waiting for its pane', async () => {
  const props = { ...identity, profile: 'pi', title: 'Pi', active: true, onUnavailable };
  render(<AgentTerminal {...props} />);
  const split = screen.getByRole('button', { name: 'Split right' });
  await waitFor(() => expect(split).toHaveProperty('disabled', false));
  const pending = Promise.withResolvers<{ ok: boolean }>();
  mock.rpc.mockImplementation(async (_plugin, method) => method.endsWith('action') ? pending.promise : { text: '', cursor: 0 });
  fireEvent.click(split);
  fireEvent.click(split);
  await waitFor(() => expect(mock.rpc.mock.calls.filter(call => call[1].endsWith('action'))).toHaveLength(1));
  pending.resolve({ ok: true });
  expect(mock.focus).toHaveBeenCalledOnce();
});

it('rejects stale handles and bounded input, then accepts new input after the queue drains', async () => {
  vi.useFakeTimers();
  const transport = createAgentTransport(identity, () => true, vi.fn());
  await expect(transport.action('old', 'splitRight')).rejects.toThrow('closed');
  const conn = transport.connect(shell, mock.handlers, grid);
  await conn.ready;
  await expect(transport.action('old', 'splitRight')).rejects.toThrow('closed');
  await expect(conn.write('a'.repeat(256 * 1024 + 1))).rejects.toThrow('input buffer exceeded');
  await conn.write('');
  const pending = Array.from({ length: 256 }, (_, i) => conn.resize(30 + i, 20));
  await expect(conn.resize(33, 22)).rejects.toThrow('operation queue exceeded');
  await Promise.all(pending);
  await conn.write('continue');
  expect(mock.rpc).toHaveBeenCalledWith('test', 'desktop.agent.send', { viewId: 'handle', data: 'continue' });
  conn.dispose();
  conn.dispose();
  await expect(conn.write('stale')).rejects.toThrow('closed');
});

it('drains large frames without the idle delay and ignores a read returned after disposal', async () => {
  vi.useFakeTimers();
  const transport = createAgentTransport(identity, () => true, vi.fn());
  const conn = transport.connect(shell, mock.handlers, grid);
  await conn.ready;
  const late = Promise.withResolvers<{ text: string; cursor: number }>();
  const full = 'x'.repeat(32768);
  mock.rpc.mockResolvedValueOnce({ text: full, cursor: 32768 }).mockImplementationOnce(() => late.promise);
  await vi.advanceTimersByTimeAsync(2);
  expect(mock.handlers.onData).toHaveBeenCalledWith(full);
  expect(mock.rpc).toHaveBeenCalledWith('test', 'desktop.agent.read', { viewId: 'handle', cursor: 32768 });
  conn.dispose();
  late.resolve({ text: 'late output', cursor: 32779 });
  await vi.advanceTimersByTimeAsync(1000);
  expect(mock.handlers.onData).toHaveBeenCalledTimes(1);
});

it('reports an actionable startup failure when the host omits its view handle', async () => {
  const transport = createAgentTransport(identity, () => true, vi.fn());
  mock.rpc.mockResolvedValueOnce({});
  const conn = transport.connect(shell, mock.handlers, grid);
  await expect(conn.ready).rejects.toThrow('Missing view handle');
  conn.dispose();
  expect(mock.rpc.mock.calls.some(call => call[1].endsWith('close'))).toBe(false);
});
