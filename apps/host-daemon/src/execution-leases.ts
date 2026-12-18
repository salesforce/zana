import { HostCommandError } from './host-command-error.js';
import { isWithin } from '@zana-ai/zcc-path-confine';
import { leasedDiagnostic } from '@zana-ai/zcc-contracts/host-rpc';
import type { CommandRuntime } from './command-dispatch.js';

type Lease = {
  threadId: string;
  environmentId: string;
  keyHash: string;
  expiresAt: number;
  terminal?: string;
  timer?: ReturnType<typeof setTimeout>;
  stopping?: Promise<void>;
  released?: boolean;
};

function refuse(): never {
  throw new HostCommandError('execution_lease_invalid', 'Execution lease is absent, expired or mismatched');
}

export class ExecutionLeases {
  private readonly leases = new Map<string, Lease>();
  private closed = false;

  constructor(private readonly runtime: CommandRuntime) {}

  start(threadId: string, environmentId: string, input: { keyHash: string; expiresAt: number }) {
    const environment = this.runtime.environments.get(environmentId);
    if (this.closed || this.leases.size >= 128 || !this.runtime.stopWork || !this.runtime.startWork
      || this.runtime.threads.has(threadId) || this.leases.has(threadId) || environment?.workspaceProvisionType !== 'managed-worktree'
      || [...this.leases.values()].some(row => row.environmentId === environmentId)) refuse();
    const row = { threadId, environmentId, ...input };
    this.arm(row, input.expiresAt);
    this.leases.set(threadId, row);
    return () => this.live(threadId, input.keyHash);
  }

  private arm(row: Lease, expiresAt: number) {
    const delay = expiresAt - Date.now();
    if (delay <= 0 || delay > 65_000) refuse();
    clearTimeout(row.timer);
    row.expiresAt = expiresAt;
    row.timer = setTimeout(() => this.expire(row), Math.min(delay, 60_000));
    row.timer.unref();
  }

  private live(threadId: string, keyHash: string) {
    const row = this.leases.get(threadId);
    if (!row || this.closed || row.keyHash !== keyHash || row.expiresAt <= Date.now()) return refuse();
    return row;
  }

  renew(input: { threadId: string; environmentId: string; keyHash: string; expiresAt: number }) {
    const row = this.live(input.threadId, input.keyHash);
    if (row.environmentId !== input.environmentId || input.expiresAt < row.expiresAt) refuse();
    if (row.expiresAt !== input.expiresAt) this.arm(row, input.expiresAt);
    return { threadId: row.threadId, expiresAt: row.expiresAt };
  }

  attach(owner: { threadId: string; keyHash: string }, sessionId: string, cwd: string) {
    const row = this.live(owner.threadId, owner.keyHash);
    if (!this.runtime.stopTerminal || row.terminal || this.runtime.environments.get(row.environmentId)?.path !== cwd) refuse();
    row.terminal = sessionId;
    return () => this.live(owner.threadId, owner.keyHash);
  }

  guard(threadId: string, environmentId?: string) {
    if (this.leases.has(threadId) || (environmentId && [...this.leases.values()].some(row => row.environmentId === environmentId))) refuse();
  }

  guardPath(cwd: string) {
    for (const row of this.leases.values()) {
      const path = this.runtime.environments.get(row.environmentId)?.path;
      if (path && isWithin(cwd, path)) refuse();
    }
  }

  guardSessionId(sessionId: string) {
    if ([...this.leases.values()].some(row => row.terminal === sessionId)) refuse();
  }

  guardTerminal(sessionId: string, data: string, owner?: { threadId: string; keyHash: string }) {
    if (owner) {
      if (this.live(owner.threadId, owner.keyHash).terminal !== sessionId
        || !data.endsWith('\r') || !leasedDiagnostic.safeParse(data.slice(0, -1)).success) refuse();
    } else this.guardSessionId(sessionId);
  }

  private expire(row: Lease) {
    void this.stop(row.threadId)?.catch(() => {});
  }

  stop(threadId: string): Promise<void> | undefined {
    const row = this.leases.get(threadId);
    if (!row) return;
    if (row.stopping) return row.stopping;
    clearTimeout(row.timer);
    row.expiresAt = 0;
    const terminal = row.terminal;
    const releaseThread = async () => {
      if (row.released) return;
      try { await this.runtime.stopWork!({ threadId }); }
      catch (error) { if (!(error instanceof HostCommandError && error.code === 'unknown_thread')) throw error; }
      row.released = true;
      this.runtime.threads.delete(threadId);
    };
    const releaseShell = async () => {
      if (!terminal || !this.runtime.terminals.has(terminal)) return;
      await this.runtime.stopTerminal!({ sessionId: terminal });
      if (this.runtime.terminals.delete(terminal)) {
        this.runtime.emit({ terminalId: terminal, kind: 'terminal.exited', payload: { exitCode: -1, reason: 'Execution lease ended' } });
      }
    };
    row.stopping = Promise.allSettled([releaseThread(), releaseShell()]).then(results => {
      row.stopping = undefined;
      if (results.some(result => result.status === 'rejected')) {
        if (!this.closed && this.leases.get(threadId) === row) {
          row.timer = setTimeout(() => this.expire(row), 5_000);
          row.timer.unref();
        }
        throw new HostCommandError('execution_release_failed', 'Host release not confirmed');
      }
    });
    return row.stopping;
  }

  async releaseEnvironment(environmentId: string) {
    for (const row of this.leases.values()) if (row.environmentId === environmentId) await this.stop(row.threadId);
  }

  forget(environmentId: string) {
    for (const row of this.leases.values()) if (row.environmentId === environmentId) {
      clearTimeout(row.timer);
      this.leases.delete(row.threadId);
    }
  }

  close() {
    this.closed = true;
    for (const row of this.leases.values()) clearTimeout(row.timer);
    this.leases.clear();
  }
}
