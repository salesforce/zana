/**
 * Throwaway user-space sshd on 127.0.0.1 so remote-project e2e specs need no host, no Remote Login and no
 * edits to the real ~/.ssh. Everything (host key, client key, known_hosts, config, pid file) lives in one
 * temp dir that `stop()` removes. Logs in as the current user with a freshly generated key.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface LoopbackSshd {
  /** Host alias defined in {@link sshConfig}. */
  alias: string;
  /** ssh_config that resolves {@link alias}; pass to `ssh -F`. */
  sshConfig: string;
  stop(): void;
}

const SSHD = '/usr/sbin/sshd';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

/** Returns the running sshd, or a string explaining why it could not start (callers skip with it). */
export async function startLoopbackSshd(): Promise<LoopbackSshd | string> {
  const dir = mkdtempSync(join(tmpdir(), 'zcc-sshd-'));
  let child: ChildProcess | undefined;
  const stop = () => {
    try { child?.kill('SIGTERM'); } catch { /* already gone */ }
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const user = execFileSync('id', ['-un'], { encoding: 'utf8' }).trim();
    const hostKey = join(dir, 'host_key');
    const clientKey = join(dir, 'client_key');
    for (const key of [hostKey, clientKey]) {
      execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { stdio: 'ignore' });
    }
    const authorized = join(dir, 'authorized_keys');
    writeFileSync(authorized, readFileSync(`${clientKey}.pub`));
    chmodSync(authorized, 0o600);
    const port = await freePort();
    const wrapper = join(dir, 'run-command.sh');
    writeFileSync(wrapper, `#!/bin/sh\nPATH=${JSON.stringify(process.env.PATH ?? '')}\nexport PATH\nif [ -n "$SSH_ORIGINAL_COMMAND" ]; then exec "\${SHELL:-/bin/sh}" -c "$SSH_ORIGINAL_COMMAND"; fi\nexec "\${SHELL:-/bin/sh}" -l\n`);
    chmodSync(wrapper, 0o700);
    const sshdConfig = join(dir, 'sshd_config');
    writeFileSync(sshdConfig, [
      `Port ${port}`,
      'ListenAddress 127.0.0.1',
      `HostKey ${hostKey}`,
      `PidFile ${join(dir, 'sshd.pid')}`,
      `AuthorizedKeysFile ${authorized}`,
      `AllowUsers ${user}`,
      'PasswordAuthentication no',
      'KbdInteractiveAuthentication no',
      'PubkeyAuthentication yes',
      'UsePAM no',
      'StrictModes no',
      'AllowTcpForwarding yes',
      // sshd resets PATH for the session, so non-interactive commands cannot find tmux or claude.
      // Run every command through a wrapper that restores this process's PATH.
      `ForceCommand ${wrapper}`,
      ''
    ].join('\n'));
    child = spawn(SSHD, ['-D', '-e', '-f', sshdConfig], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let spawnError = '';
    // A missing sshd binary emits 'error' (ENOENT) rather than exiting; without a listener it would crash the worker.
    child.once('error', (error) => { spawnError = error.message; });
    child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
    const alias = 'zcc-e2e-loopback';
    const sshConfig = join(dir, 'ssh_config');
    mkdirSync(dir, { recursive: true });
    writeFileSync(sshConfig, [
      `Host ${alias}`,
      '  HostName 127.0.0.1',
      `  Port ${port}`,
      `  User ${user}`,
      `  IdentityFile ${clientKey}`,
      '  IdentitiesOnly yes',
      '  StrictHostKeyChecking no',
      `  UserKnownHostsFile ${join(dir, 'known_hosts')}`,
      '  BatchMode yes',
      ''
    ].join('\n'));
    // Wait until a real login works; an early exit means sshd could not start.
    const deadline = Date.now() + 10_000;
    for (;;) {
      if (spawnError) { stop(); return `sshd failed to start: ${spawnError}`; }
      if (child.exitCode !== null) { stop(); return `sshd exited: ${stderr.trim().slice(-300) || child.exitCode}`; }
      try {
        execFileSync('ssh', ['-F', sshConfig, alias, 'true'], { stdio: 'ignore', timeout: 5_000 });
        break;
      } catch (error) {
        if (Date.now() > deadline) { stop(); return `loopback ssh login failed: ${stderr.trim().slice(-300) || String(error).slice(0, 200)}`; }
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    return { alias, sshConfig, stop };
  } catch (error) {
    stop();
    return `loopback sshd setup failed: ${String(error).slice(0, 300)}`;
  }
}
