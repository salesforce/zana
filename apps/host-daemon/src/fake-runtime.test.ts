import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const captured: { factory?: (id: string, options: Record<string, unknown>) => { process: { command: string; args: string[]; env?: Record<string, string> }; capabilities: Record<string, unknown> } } = {};

vi.mock('@zana-ai/zcc-agent-runtime/test', () => ({
  fakeProviderScriptPath: '/fake/script.ts',
  createFakeAdapter: () => ({ process: { command: 'node', args: ['/fake/script.ts'] }, capabilities: { supportsServiceTier: false } }),
  createAgentRuntimeWithAdapters: (options: { adapterFactory: typeof captured.factory }) => {
    captured.factory = options.adapterFactory;
    return { updateThreadSettings: async () => ({ status: 'unsupported', reason: 'delegated' }) };
  }
}));

const { createFakeAgentRuntime, fakeProviderEnabled } = await import('./fake-runtime.js');

describe('fake agent runtime', () => {
  it('is enabled by either environment switch', () => {
    expect(fakeProviderEnabled({ ZCC_FAKE_PROVIDER: '1' })).toBe(true);
    expect(fakeProviderEnabled({ ZCC_AGENT_RUNTIME_ADAPTER: 'fake' })).toBe(true);
    expect(fakeProviderEnabled({})).toBe(false);
  });

  it('runs the fake script with the runtime node executable and env', () => {
    createFakeAgentRuntime({} as never);
    const adapter = captured.factory!('fake', {
      additionalWorkspaceWriteRoots: [],
      bridgeNodeExecutablePath: 'C:\\Zana\\Zana.exe',
      bridgeNodeEnv: { ELECTRON_RUN_AS_NODE: '1' }
    });
    expect(adapter.process).toEqual({
      command: 'C:\\Zana\\Zana.exe',
      args: ['/fake/script.ts'],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    });
    expect(adapter.capabilities.supportsServiceTier).toBe(true);
  });

  it('falls back to the adapter command without a runtime executable', () => {
    createFakeAgentRuntime({} as never);
    const adapter = captured.factory!('fake', { additionalWorkspaceWriteRoots: [] });
    expect(adapter.process).toEqual({ command: 'node', args: ['/fake/script.ts'] });
  });

  describe('thread settings scenarios', () => {
    const policy = { permissionMode: 'full', permissionScope: 'full', approvalReviewer: null, permissionEscalation: null, additionalWorkspaceWriteRoots: [], gitWritableRoots: [] };
    const args = { threadId: 't1', revision: 3, fromMode: 'accept-edits', options: policy } as never;
    let home: string;
    let priorHome: string | undefined;
    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), 'fake-runtime-test-'));
      mkdirSync(join(home, '.zcc'));
      priorHome = process.env.HOME;
      process.env.HOME = home;
    });
    afterEach(() => {
      if (priorHome === undefined) delete process.env.HOME; else process.env.HOME = priorHome;
      rmSync(home, { recursive: true, force: true });
    });
    const scenario = (value: unknown) => writeFileSync(join(home, '.zcc', 'fake-thread-settings.json'), JSON.stringify(value));
    const run = () => createFakeAgentRuntime({} as never).updateThreadSettings(args) as Promise<Record<string, unknown>>;

    it('delegates when no scenario file exists', async () => {
      expect(await run()).toEqual({ status: 'unsupported', reason: 'delegated' });
    });

    it('answers each scripted outcome', async () => {
      scenario({ outcome: 'applied', cancelledRequestIds: ['r1'], interrupted: true });
      expect(await run()).toMatchObject({ status: 'applied', revision: 3, interrupted: true, cancelledRequestIds: ['r1'] });
      scenario({ outcome: 'applied-next-turn' });
      expect(await run()).toMatchObject({ status: 'applied-next-turn' });
      scenario({ outcome: 'failed', reason: 'boom' });
      expect(await run()).toEqual({ status: 'failed', revision: 3, reason: 'boom' });
      scenario({ outcome: 'offline' });
      expect(await run()).toEqual({ status: 'offline', revision: 3 });
      scenario({ outcome: 'restart-required' });
      expect(await run()).toMatchObject({ status: 'restart-required' });
      scenario({ outcome: 'blocked-by-ceiling', ceiling: 'auto' });
      expect(await run()).toEqual({ status: 'blocked-by-ceiling', revision: 3, ceiling: 'auto' });
      scenario({ outcome: 'unsupported' });
      expect(await run()).toMatchObject({ status: 'unsupported' });
      scenario({ outcome: 'nonsense' });
      expect(await run()).toEqual({ status: 'unsupported', reason: 'delegated' });
    });

    it('rejects like an old host for unknown-command', async () => {
      scenario({ outcome: 'unknown-command' });
      await expect(run()).rejects.toMatchObject({ code: 'unknown_command' });
    });

    it('holds until the release file exists', async () => {
      const release = join(home, 'release');
      scenario({ outcome: 'applied', holdUntilFile: release });
      const pending = run();
      setTimeout(() => writeFileSync(release, ''), 80);
      expect(await pending).toMatchObject({ status: 'applied' });
    });

    it('runs a real child with the scripted cwd, HOME and full large stdout', async () => {
      scenario({ outcome: 'restart-child', child: { cwd: home, exitCode: 0, stdoutBytes: 20000 } });
      expect(await run()).toMatchObject({ status: 'applied', interrupted: true });
      const rows = readFileSync(join(home, '.zcc', 'fake-thread-settings.log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const child = rows.find((row) => row.event === 'restart-child');
      expect(child.bytes).toBeGreaterThan(20000);
      expect(child.exitCode).toBe(0);
      expect(child.childHome).toBe(home);
      expect(child.childMarker).toBe('t1');
    });

    it('reports a failing or unspawnable child as failed', async () => {
      scenario({ outcome: 'restart-child', child: { cwd: home, exitCode: 3, stdoutBytes: 10 } });
      expect(await run()).toMatchObject({ status: 'failed', reason: 'restart child exited 3' });
      scenario({ outcome: 'restart-child', child: { cwd: join(home, 'missing'), exitCode: 0, stdoutBytes: 10 } });
      expect(await run()).toMatchObject({ status: 'failed' });
    });
  });
});
