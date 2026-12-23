import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostTerminalManager, type PtyHandle } from './terminal-manager.js';
import { TERMINAL_HOST_PROTOCOL_VERSION } from '@zana-ai/zcc-contracts/terminal-execution';

const binding = { hostId: randomUUID(), instanceId: randomUUID(), hostConnectionId: randomUUID() };

function command() {
  return {
    kind: 'start' as const, protocolVersion: TERMINAL_HOST_PROTOCOL_VERSION, binding, commandId: randomUUID(), sessionId: randomUUID(), projectId: randomUUID(), launchEpoch: 0,
    deadlineAt: new Date(Date.now() + 30_000).toISOString(),
    launch: { argv: ['zsh'], cwd: '/tmp', env: { PATH: '/usr/bin' }, cols: 120, rows: 40, mode: 'local-pty' as const }
  };
}

describe('HostTerminalManager', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('owns local terminal handles and orders output before exit', () => {
    let onData: ((data: string) => void) | undefined;
    let onExit: ((event: { exitCode: number }) => void) | undefined;
    const events: unknown[] = [];
    const handle: PtyHandle = {
      pid: 123, onData: (listener) => { onData = listener; }, onExit: (listener) => { onExit = listener; },
      write: () => {}, resize: () => {}, kill: () => {}
    };
    const manager = new HostTerminalManager({ spawn: () => handle, emit: (event) => events.push(event) });
    const start = command();
    expect(manager.handle(start)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'accepted', hostSessionId: binding.hostConnectionId }),
      expect.objectContaining({ kind: 'started', pid: 123 })
    ]));
    onData?.('one');
    onExit?.({ exitCode: 0 });
    expect(events).toMatchObject([
      { kind: 'accepted' }, { kind: 'started' }, { kind: 'output', sequence: 0, data: 'one' }, { kind: 'exited', sequence: 1, code: 0 }
    ]);
  });

  it('deduplicates repeated server command ids', () => {
    const events: unknown[] = [];
    const manager = new HostTerminalManager({
      spawn: () => ({ onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {} }),
      emit: (event) => events.push(event)
    });
    const start = command();
    const first = manager.handle(start);
    expect(manager.handle(start)).toEqual(first);
    expect(events).toHaveLength(2);
  });

  it('rejects a command bound to another server lease', () => {
    const manager = new HostTerminalManager({
      spawn: () => ({ onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {} }),
      emit: () => {}
    });
    const start = command();
    manager.handle(start);
    const { projectId: _projectId, launch: _launch, ...writeBase } = start;
    expect(manager.handle({
      ...writeBase,
      kind: 'write',
      commandId: randomUUID(),
      binding: { ...binding, hostConnectionId: randomUUID() },
      data: 'input'
    })).toEqual([expect.objectContaining({ kind: 'rejected' })]);
  });

  it('terminates every live terminal when its host shuts down', () => {
    let killed = 0;
    let exits = 0;
    const handles: Array<{ exit?: (event: { exitCode: number }) => void }> = [];
    const manager = new HostTerminalManager({
      spawn: () => ({
        onData: () => {},
        onExit: (listener) => { handles.push({ exit: listener }); },
        write: () => {},
        resize: () => {},
        kill: () => {
          killed += 1;
          handles.at(killed - 1)?.exit?.({ exitCode: 0 });
        }
      }),
      emit: (event) => { if (event.kind === 'exited') exits += 1; }
    });
    manager.handle(command());
    manager.handle(command());

    manager.close();

    expect(killed).toBe(2);
    expect(exits).toBe(2);
  });

  it('terminates terminals when their server lease is replaced', () => {
    let killed = 0;
    const manager = new HostTerminalManager({
      spawn: () => ({ onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => { killed += 1; } }),
      emit: () => {}
    });
    manager.handle(command());

    manager.revokeBinding(binding);

    expect(killed).toBe(1);
  });

  it('terminates the PTY process group and escalates stubborn descendants', () => {
    vi.useFakeTimers();
    const processKill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const handleSignals: string[] = [];
    const manager = new HostTerminalManager({
      spawn: () => ({
        pid: 123,
        onData: () => {},
        onExit: () => {},
        write: () => {},
        resize: () => {},
        kill: (signal?: string) => { handleSignals.push(signal ?? 'default'); }
      }),
      emit: () => {}
    });
    const start = command();
    manager.handle(start);
    const { projectId: _projectId, launch: _launch, ...base } = start;

    manager.handle({
      ...base,
      kind: 'terminate',
      commandId: randomUUID(),
      expected: false
    });

    expect(processKill).toHaveBeenCalledWith(-123, 'SIGTERM');
    expect(handleSignals).toEqual(['SIGTERM']);
    vi.advanceTimersByTime(2_000);
    expect(processKill).toHaveBeenCalledWith(-123, 'SIGKILL');
  });
});

function replayFixture() {
  let data!: (data: string) => void;
  let exit!: (event: { exitCode: number }) => void;
  const manager = new HostTerminalManager({
    spawn: () => ({
      onData: listener => { data = listener; },
      onExit: listener => { exit = listener; },
      write() {}, resize() {}, kill() {}
    }),
    emit() {}
  });
  function start() {
    const { projectId, launch, ...base } = command();
    manager.handle({ ...base, projectId, launch });
    return {
      data, exit, base,
      replay: (afterSequence?: number) => manager.handle({
        ...base, kind: 'get-backlog', commandId: randomUUID(), afterSequence
      })
    };
  }
  return { manager, start };
}

describe('HostTerminalManager replay', () => {
  const cap = 256 * 1024;

  it('accounts for each input once, even when an append evicts several old chunks', () => {
    const terminal = replayFixture().start();
    const byteLength = vi.spyOn(Buffer, 'byteLength');
    try {
      for (let i = 0; i < 128; i++) terminal.data('🙂' + i);
      terminal.data('x'.repeat(cap));
      expect(byteLength.mock.calls.length).toBe(129);
    } finally {
      byteLength.mockRestore();
    }
    expect(terminal.replay()).toMatchObject([{ sequence: 128, data: 'x'.repeat(cap) }]);
  });

  it('retains whole chunks up to the exact UTF-8 cap and the newest oversize chunk', () => {
    const terminal = replayFixture().start();
    expect(terminal.replay()).toEqual([]);
    const large = 'é'.repeat(cap / 2 - 2);
    terminal.data('🙂');
    terminal.data(large);
    expect(terminal.replay()).toMatchObject([{ sequence: 0, data: '🙂' }, { sequence: 1, data: large }]);
    terminal.data('!');
    expect(terminal.replay()).toMatchObject([{ sequence: 1, data: large }, { sequence: 2, data: '!' }]);
    const oversized = 'é'.repeat(cap / 2 + 1);
    terminal.data(oversized);
    expect(terminal.replay(1)).toMatchObject([{ sequence: 3, data: oversized }]);
    terminal.data('ok');
    expect(terminal.replay()).toMatchObject([{ sequence: 4, data: 'ok' }]);
  });

  it('does not advance the replay cursor on writes, resizes or rejected commands', () => {
    const { manager, start } = replayFixture();
    const terminal = start();
    terminal.data('before');
    expect(manager.handle({ ...terminal.base, kind: 'write', commandId: randomUUID(), data: 'typed' })).toEqual([]);
    expect(manager.handle({ ...terminal.base, kind: 'resize', commandId: randomUUID(), rows: 12, cols: 48 })).toEqual([]);
    expect(manager.handle({
      ...terminal.base, kind: 'get-backlog', commandId: randomUUID(), launchEpoch: 1
    })).toMatchObject([{ kind: 'rejected' }]);
    terminal.data('after');
    expect(terminal.replay(0)).toMatchObject([{ sequence: 1, data: 'after' }]);
  });

  it('bounds empty callbacks while preserving sequence numbers and later output', () => {
    const terminal = replayFixture().start();
    terminal.data('old');
    for (let i = 0; i < cap; i++) terminal.data('');
    const retained = terminal.replay();
    expect(retained).toHaveLength(cap);
    expect(retained[0]).toMatchObject({ sequence: 1, data: '' });
    // A cursor near the end should only materialize the requested suffix.
    expect(terminal.replay(cap - 1)).toMatchObject([{ sequence: cap, data: '' }]);
    terminal.data('x'.repeat(cap));
    terminal.data('current');
    expect(terminal.replay()).toMatchObject([{ sequence: cap + 2, data: 'current' }]);
  });

  it('keeps replay cursors per session through repeated eviction and rejects a closed session', () => {
    const { start } = replayFixture();
    const first = start();
    const second = start();
    second.data('untouched');
    const chunk = (n: number) => String(n).padStart(1024, '#');
    for (let i = 0; i < 4096; i++) first.data(chunk(i));
    const retained = first.replay(100);
    expect(retained).toHaveLength(256);
    expect(retained[0]).toMatchObject({ sequence: 3840, data: chunk(3840) });
    expect(first.replay(4093)).toMatchObject([
      { sequence: 4094, data: chunk(4094) }, { sequence: 4095, data: chunk(4095) }
    ]);
    expect(first.replay(4095)).toEqual([]);
    expect(first.replay(5000)).toEqual([]);
    first.exit({ exitCode: 0 });
    first.data('stale');
    expect(first.replay()).toMatchObject([{ kind: 'rejected', reason: 'unknown terminal session epoch' }]);
    expect(second.replay()).toMatchObject([{ sequence: 0, data: 'untouched' }]);
  });
});
