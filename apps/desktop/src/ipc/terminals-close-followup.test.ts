import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, { handler: (...args: any[]) => any; fallback?: (...args: any[]) => any }>();
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() }, app: { getPath: () => '/tmp' } }));
vi.mock('./shared-product-registration.js', () => ({
  productHandle: (channel: string, handler: (...args: any[]) => any) => { handlers.set(channel, { handler }); },
  safeProductHandle: (channel: string, handler: (...args: any[]) => any, fallback?: (...args: any[]) => any) => {
    handlers.set(channel, { handler, fallback });
  }
}));
const config: { closeWrapUpEnabled?: boolean; cliFriendlyModeEnabled?: boolean } = {};
vi.mock('@zana-ai/zcc-server/services/projects/store', () => ({ store: { listProjects: () => [], getConfig: () => config } }));
vi.mock('@zana-ai/zcc-host-daemon/tmux', () => ({ listLocalTmuxSessionIds: vi.fn(), verifyTmux: vi.fn() }));
vi.mock('@zana-ai/zcc-host-daemon/remembered-sessions', () => ({ listRememberedTombstones: vi.fn(), listKeptTombstones: vi.fn(() => [{ id: 'kept-1' }]) }));
vi.mock('@zana-ai/zcc-host-daemon/harness/cli-plan-watch', () => ({ CliPlanWatcher: class { onSessionExit() {} } }));

import { IPC } from '@zana-ai/zcc-desktop-contract';
import { bindIpcCtx } from './ctx.js';
import { registerTerminalsIpc } from './terminals.js';
import { listLocalTmuxSessionIds } from '@zana-ai/zcc-host-daemon/tmux';
import { listKeptTombstones } from '@zana-ai/zcc-host-daemon/remembered-sessions';

const closeSummary = { summarizeAndFollowUp: vi.fn(async () => ({ summarized: 1, followedUp: 1 })) };
const wrapUpClose = { run: vi.fn(async () => ({ summarized: 2, followedUp: 0, keptOpen: [{ sessionId: 'a', reason: 'asks-you' }] })) };

describe('terminals closeFollowup handler', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    delete config.closeWrapUpEnabled;
    bindIpcCtx({ ptys: { on: vi.fn() }, safeSend: vi.fn(), closeSummary, wrapUpClose } as never);
    registerTerminalsIpc();
  });

  it('uses today\'s summary when the wrap-up experiment is off or absent', async () => {
    const { handler } = handlers.get(IPC.terminals.closeFollowup)!;
    expect(await handler('p', ['a'])).toEqual({ summarized: 1, followedUp: 1 });
    config.closeWrapUpEnabled = false;
    await handler('p', ['a']);
    expect(closeSummary.summarizeAndFollowUp).toHaveBeenCalledTimes(2);
    expect(closeSummary.summarizeAndFollowUp).toHaveBeenCalledWith('p', ['a']);
    expect(wrapUpClose.run).not.toHaveBeenCalled();
  });

  it('runs the wrap-up and returns its result as is when the experiment is on', async () => {
    config.closeWrapUpEnabled = true;
    const { handler } = handlers.get(IPC.terminals.closeFollowup)!;
    expect(await handler('p', ['a', 'b'])).toEqual({ summarized: 2, followedUp: 0, keptOpen: [{ sessionId: 'a', reason: 'asks-you' }] });
    expect(wrapUpClose.run).toHaveBeenCalledWith('p', ['a', 'b']);
    expect(closeSummary.summarizeAndFollowUp).not.toHaveBeenCalled();
  });

  it('falls back to closing everything, with no keptOpen, when the handler throws', () => {
    const { fallback } = handlers.get(IPC.terminals.closeFollowup)!;
    expect(fallback!()).toEqual({ summarized: 0, followedUp: 0 });
  });
});

describe('terminals close handler keepResumable', () => {
  const terminateSession = vi.fn(async () => true);
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    config.cliFriendlyModeEnabled = true;
    bindIpcCtx({ ptys: { on: vi.fn() }, safeSend: vi.fn(), terminateSession } as never);
    registerTerminalsIpc();
  });

  it('enables keepResumable only for the boolean true', async () => {
    const { handler } = handlers.get(IPC.terminals.close)!;
    await handler('s1', { keepResumable: true });
    expect(terminateSession).toHaveBeenLastCalledWith('s1', true, { keepResumable: true });
    for (const bad of ['true', 1, {}, null, undefined]) {
      await handler('s2', { keepResumable: bad });
      expect(terminateSession).toHaveBeenLastCalledWith('s2', true, { keepResumable: false });
    }
  });

  it('ignores keepResumable from the renderer while CLI-friendly mode is off (main authorizes)', async () => {
    config.cliFriendlyModeEnabled = false;
    const { handler } = handlers.get(IPC.terminals.close)!;
    await handler('s5', { keepResumable: true });
    expect(terminateSession).toHaveBeenLastCalledWith('s5', true, { keepResumable: false });
  });

  it('closes normally with no options and falls back to false on error', async () => {
    const { handler, fallback } = handlers.get(IPC.terminals.close)!;
    await handler('s3');
    expect(terminateSession).toHaveBeenLastCalledWith('s3', true, { keepResumable: false });
    await handler('s4', { other: true });
    expect(terminateSession).toHaveBeenLastCalledWith('s4', true, { keepResumable: false });
    expect(fallback!()).toBe(false);
  });
});

describe('terminals listKeptFinishedSessions handler (#853)', () => {
  const restoreCapabilities = { list: vi.fn(() => [{ id: 'c1' }]) };
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    vi.mocked(listLocalTmuxSessionIds).mockResolvedValue(['tmux-1'] as never);
    bindIpcCtx({ ptys: { on: vi.fn(), listAll: () => [{ id: 'live-1' }] }, safeSend: vi.fn(), restoreCapabilities } as never);
    registerTerminalsIpc();
  });

  it('lists kept tombstones whatever the CLI-friendly setting is, with live ids excluded', async () => {
    for (const on of [true, false]) {
      config.cliFriendlyModeEnabled = on;
      const { handler } = handlers.get(IPC.terminals.listKeptFinishedSessions)!;
      expect(await handler()).toEqual([{ id: 'kept-1' }]);
    }
    const ctx = vi.mocked(listKeptTombstones).mock.calls[0][1];
    expect([...ctx.liveTmuxIds]).toEqual(['tmux-1']);
    expect([...ctx.livePtyIds]).toEqual(['live-1']);
  });

  it('falls back to an empty list when the read fails', () => {
    expect(handlers.get(IPC.terminals.listKeptFinishedSessions)!.fallback!()).toEqual([]);
  });
});
