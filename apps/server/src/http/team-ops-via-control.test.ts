import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTeamOpsViaControl } from './team-ops-via-control.js';

describe('createTeamOpsViaControl', () => {
  const dirs: string[] = [];
  let server: Server | null = null;

  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  async function boot(stall = false) {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-team-control-'));
    dirs.push(dataDir);
    chmodSync(dataDir, 0o700);
    const socket = join(dataDir, 'control.sock');
    const seen: Array<Record<string, unknown>> = [];
    server = createServer((client) => {
      let body = '';
      client.on('data', (chunk) => {
        body += chunk.toString('utf8');
        if (!body.includes('\n')) return;
        const request = JSON.parse(body.trim()) as Record<string, unknown>;
        seen.push(request);
        if (stall) return;
        client.end(JSON.stringify({ ok: true, value: { id: 'ex-1', state: 'RUNNING' } }) + '\n');
      });
    });
    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject);
      server!.listen(socket, resolve);
    });
    writeFileSync(join(dataDir, 'control.token'), JSON.stringify({ token: 'secret', nonce: 'boot', socket }), { mode: 0o600 });
    return { dataDir, seen };
  }

  it('allows team.launch a longer control deadline than other verbs', async () => {
    const { dataDir } = await boot();
    const delays: number[] = [];
    const native = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...args: Parameters<typeof setTimeout>) => {
      if (typeof args[1] === 'number' && args[1] >= 20_000) delays.push(args[1]);
      return native(...args);
    }) as typeof setTimeout);
    try {
      const ops = createTeamOpsViaControl(dataDir);
      await ops.launch({ teamId: 't1', projectId: 'p1', goal: 'ship', mode: 'structured' });
      await ops.status('ex-1');
      expect(delays).toEqual([95_000, 20_000]);
    } finally { spy.mockRestore(); }
  });

  it('forwards all Team verbs over the authenticated control socket', async () => {
    const { dataDir, seen } = await boot();
    const ops = createTeamOpsViaControl(dataDir);
    await ops.launch(
      { teamId: 't1', projectId: 'p1', goal: 'ship', mode: 'structured' },
      { callerSessionId: 'session-1', callerCredential: 'credential-1' }
    );
    await ops.status('ex-1');
    await ops.answer({ id: 'ex-1', message: 'yes', expectedStateVersion: 2 });
    await ops.stop('ex-1', 3);
    await ops.preview!({ teamId: 't1', projectId: 'p1', goal: 'ship', mode: 'freeform', push: false });
    await ops.stop('ex-1', undefined, undefined, { force: true });
    expect(seen.map((request) => request.op)).toEqual([
      'team.launch', 'team.status', 'team.answer', 'team.stop', 'team.preview', 'team.stop'
    ]);
    expect(seen[3]?.args).toEqual({ id: 'ex-1', expectedStateVersion: 3 });
    expect(seen[5]?.args).toEqual({ id: 'ex-1', force: true });
    expect(seen[0]).toMatchObject({
      token: 'secret',
      nonce: 'boot',
      callerSessionId: 'session-1',
      callerCredential: 'credential-1',
      args: { goal: 'ship' }
    });
  });

  it('waits for the desktop launch deadline while status keeps its shorter timeout', async () => {
    const { dataDir, seen } = await boot(true);
    const ops = createTeamOpsViaControl(dataDir);
    vi.useFakeTimers();
    try {
      const received = vi.fn();
      const launch = ops.launch({ teamId: 't1', projectId: 'p1', goal: 'ship', mode: 'structured' }).then(received);
      const status = ops.status('ex-1');
      await vi.waitFor(() => expect(seen).toHaveLength(2));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await status).toMatchObject({ ok: false, message: 'Team operation timed out' });
      await vi.advanceTimersByTimeAsync(70_000);
      expect(received).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5_000);
      await launch;
      expect(received).toHaveBeenCalledWith(expect.objectContaining({ ok: false, message: expect.stringContaining('Check Agents') }));
    } finally { vi.useRealTimers(); }
  });

  it('fails closed when Electron main is unavailable', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-team-control-off-'));
    dirs.push(dataDir);
    mkdirSync(dataDir, { recursive: true });
    await expect(createTeamOpsViaControl(dataDir).status('ex-1')).resolves.toMatchObject({
      ok: false,
      code: 'host_disconnected'
    });
  });
});
