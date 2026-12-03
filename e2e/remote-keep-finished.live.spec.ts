/**
 * Issues #852 / #853, remote close path and relaunch. Needs tmux and a `claude` on PATH. With no setup it
 * starts a throwaway loopback sshd (e2e/fixtures/loopback-sshd.ts); set `ZCC_LIVE_SSH_HOST=<alias>` to use a
 * real host from ~/.ssh/config instead. The isolated app HOME hides ~/.ssh, so a wrapper `ssh` restores
 * the config and HOME.
 */
import { test, expect, launchApp, dismissConsentOverlays } from './fixtures/app.js';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { startLoopbackSshd, type LoopbackSshd } from './fixtures/loopback-sshd.js';

let HOST = process.env.ZCC_LIVE_SSH_HOST;
let SSH_CONFIG = join(homedir(), '.ssh', 'config');
let loopback: LoopbackSshd | undefined;
test.setTimeout(240_000);

test.beforeAll(async () => {
  for (const tool of ['tmux', 'claude']) {
    try { execFileSync('which', [tool], { stdio: 'ignore' }); } catch { test.skip(true, `${tool} not on PATH`); }
  }
  if (HOST) return;
  const started = await startLoopbackSshd();
  if (typeof started === 'string') test.skip(true, started);
  else {
    loopback = started;
    HOST = started.alias;
    SSH_CONFIG = started.sshConfig;
  }
});
test.afterAll(() => loopback?.stop());

const remote = (cmd: string) =>
  execFileSync('ssh', ['-F', SSH_CONFIG, '-o', 'BatchMode=yes', HOST!, cmd], { encoding: 'utf8', timeout: 30_000 });

for (const keep of [true, false]) {
  test(`remote tmux session closed with keepResumable=${keep}`, async ({ home }) => {
    const bin = join(home, 'bin');
    mkdirSync(bin, { recursive: true });
    const realHome = homedir();
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nHOME=${JSON.stringify(realHome)} exec /usr/bin/ssh -F ${JSON.stringify(SSH_CONFIG)} "$@"\n`);
    chmodSync(join(bin, 'ssh'), 0o755);
    const remoteHome = remote('echo $HOME').trim();
    const app = await launchApp(home, {
      allowLiveClaude: true,
      env: { PATH: `${bin}:${process.env.PATH}` },
      initialConfig: { sponsorPromptDismissed: true, tmuxScope: 'remote', remoteMcpEnabled: false, defaultHarness: 'claude' }
    });
    const win = app.window;
    win.setDefaultTimeout(60_000);
    try {
      await dismissConsentOverlays(win);
      await win.evaluate(() => window.cc.config.set({ cliFriendlyModeEnabled: true } as never));
      const projectId = await win.evaluate(async ({ host, path }) => {
        const r = await (window.cc.projects as any).addRemote?.({ host, remotePath: path, name: 'remote-keep' });
        if (r?.ok) return r.value.id as string;
        throw new Error(`addRemote unavailable: ${JSON.stringify(r)}`);
      }, { host: HOST!, path: remoteHome });
      const created = await win.evaluate(async (projectId) => {
        const r = await window.cc.terminals.create({ projectId, profile: 'claude', cols: 100, rows: 32, title: 'REMOTE-KEEP' });
        return r.ok ? { id: r.value.id as string } : { error: r.message };
      }, projectId);
      expect(created, JSON.stringify(created)).toHaveProperty('id');
      const id = (created as { id: string }).id;
      await expect.poll(() => remote('tmux ls 2>&1 || true')).toContain('cc-');
      const ledger = () => {
        try { return JSON.parse(readFileSync(join(home, 'electron-user-data', 'restore-capabilities.json'), 'utf8')).entries ?? []; } catch { return []; }
      };
      expect(ledger().find((e: { sessionId?: string }) => e.sessionId === id)?.remoteTmuxId).toBeTruthy();
      const ok = await win.evaluate(
        ({ id, keep }) => window.cc.terminals.close(id, keep ? { keepResumable: true } : undefined),
        { id, keep }
      );
      expect(ok).toBe(true);
      await expect.poll(() => remote('tmux ls 2>&1 || true')).not.toContain('cc-');
      const entry = ledger().find((e: { sessionId?: string }) => e.sessionId === id);
      if (keep) {
        expect(entry, 'ledger entry kept').toBeTruthy();
        expect(typeof entry.exitedAt).toBe('number');
      } else {
        expect(entry).toBeUndefined();
      }
      // No reattach loop revives the closed session.
      await win.waitForTimeout(8000);
      expect(await win.evaluate(() => window.cc.terminals.list())).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id })])
      );
      if (keep) {
        // #853: the kept remote card survives a relaunch and lists as a Done, resumable session.
        await app.electron.close().catch(() => undefined);
        const second = await launchApp(home, {
          allowLiveClaude: true,
          env: { PATH: `${bin}:${process.env.PATH}` },
          initialConfig: { sponsorPromptDismissed: true, tmuxScope: 'remote', remoteMcpEnabled: false, defaultHarness: 'claude' }
        });
        try {
          const kept = await second.window.evaluate(() => window.cc.terminals.listKeptFinishedSessions());
          expect(kept.map((row) => row.title)).toContain('REMOTE-KEEP');
          expect(kept.find((row) => row.title === 'REMOTE-KEEP')).toMatchObject({ status: 'exited', projectId });
        } finally {
          await second.electron.close().catch(() => undefined);
        }
      }
    } finally {
      await app.electron.close().catch(() => undefined);
    }
  });
}
