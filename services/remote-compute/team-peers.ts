import { createHmac, randomUUID } from 'node:crypto';
import type { createSqliteDatabase } from '../../packages/db/src/sqlite.js';
import { PeerStartError, PeerWorkPreservedError, type PeerHost } from './adapters/peer.js';
import { AdmissionRefused } from './contracts.js';
import { maxParallelPeers } from './team-contract.js';
import type { TeamJob } from './team.js';

type Database = ReturnType<typeof createSqliteDatabase>;
export type PeerBinding = { host: PeerHost; agent: string };
type RecordRow = { id: string; run: string; native: string; actor: string; grant_id: string; auth: string; state: string; lease_until: number };
const refuse = (): never => { throw new AdmissionRefused(); };

function leaseKey(row: RecordRow) {
  const auth: TeamJob = JSON.parse(row.auth);
  return createHmac('sha256', auth.hash).update(JSON.stringify(['peer-lease-v1', row.run, row.native, row.grant_id])).digest('hex');
}

function leaseFor(row: RecordRow) {
  const auth: TeamJob = JSON.parse(row.auth);
  return { key: leaseKey(row), expiresAt: Math.min(Date.now() + 60_000, auth.expires) };
}

export class TeamPeers {
  private readonly using = new Set<string>();

  constructor(private readonly db: Database, private readonly binding: (run: string) => PeerBinding) {
    db.exec(`CREATE TABLE IF NOT EXISTS work_peers(id TEXT PRIMARY KEY, run TEXT, native TEXT UNIQUE, actor TEXT UNIQUE,
      grant_id TEXT, auth TEXT, state TEXT, lease_until INTEGER NOT NULL DEFAULT 0);
      UPDATE work_peers SET state='stopping' WHERE state='starting'`);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('work_peers') WHERE name='lease_until'").get()) {
      db.exec('ALTER TABLE work_peers ADD COLUMN lease_until INTEGER NOT NULL DEFAULT 0');
    }
    db.prepare("UPDATE work_peers SET state='stopping' WHERE state='active' AND lease_until<=?").run(Date.now());
  }

  list(run: string) {
    // Lowering the admission limit must never hide existing leases from cleanup.
    return this.db.prepare('SELECT * FROM work_peers WHERE run=? LIMIT ?').all(run, maxParallelPeers) as RecordRow[];
  }

  occupied(actor: string) {
    return !!this.db.prepare('SELECT 1 FROM work_peers WHERE actor=?').get(actor);
  }

  draining(run: string) {
    return this.list(run).some(row => row.state !== 'active' || row.lease_until <= Date.now());
  }

  revoke(run: string, grant?: string) {
    this.db.prepare("UPDATE work_peers SET state='stopping' WHERE run=? AND (? IS NULL OR grant_id=?)").run(run, grant ?? null, grant ?? null);
  }

  expire(run: string) {
    this.db.prepare('DELETE FROM work_peers WHERE run=?').run(run);
  }

  reserve(run: string, id: string, auth: TeamJob, limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > maxParallelPeers || this.using.has(run) || this.list(run).length >= limit || this.draining(run) || this.occupied(auth.actor)) refuse();
    this.binding(run);
    this.db.prepare("INSERT INTO work_peers(id,run,native,actor,grant_id,auth,state) VALUES(?,?,?,?,?,?,'starting')")
      .run(id, run, randomUUID(), auth.actor, auth.grant, JSON.stringify(auth));
  }

  own(run: string, peer: string, grant: string) {
    const row = this.list(run).find(item => item.id === peer && item.grant_id === grant);
    if (!row || row.state !== 'active' || row.lease_until <= Date.now()) return refuse();
    return row;
  }

  input(row: RecordRow, text: string) {
    return this.use(row.run, ({ host }, signal) => host.input(row.native, text, signal, leaseKey(row)));
  }

  async use<Result>(run: string, task: (binding: PeerBinding, signal: AbortSignal) => Promise<Result>) {
    if (this.using.has(run)) return refuse();
    this.using.add(run);
    try { return await task(this.binding(run), AbortSignal.timeout(20000)); }
    finally { this.using.delete(run); }
  }

  async launch(run: string, id: string, text: string, allowed: () => Promise<boolean>) {
    const row = this.list(run).find(item => item.id === id && item.state === 'starting');
    if (!row) return refuse();
    try {
      await this.use(run, async ({ host, agent }, signal) => {
        const lease = leaseFor(row);
        await host.start(row.native, text, agent, signal, lease);
        if (!await allowed() || lease.expiresAt <= Date.now() || !this.db.prepare("UPDATE work_peers SET state='active', lease_until=? WHERE id=? AND state='starting'").run(lease.expiresAt, id).changes) refuse();
      });
    } catch (error) {
      if (error instanceof PeerStartError && !error.cleanupRequired) this.db.prepare('DELETE FROM work_peers WHERE id=?').run(id);
      else this.revoke(run, row.grant_id);
      throw error;
    }
  }

  private async renew(row: RecordRow, valid: (auth: TeamJob) => Promise<boolean>) {
    try {
      if (row.state !== 'active' || row.lease_until <= Date.now() || !await valid(JSON.parse(row.auth))) return false;
      this.own(row.run, row.id, row.grant_id);
      const lease = leaseFor(row);
      await this.binding(row.run).host.renew(row.native, lease, AbortSignal.timeout(8_000));
      return lease.expiresAt > Date.now() && !!this.db.prepare("UPDATE work_peers SET lease_until=? WHERE id=? AND state='active'")
        .run(lease.expiresAt, row.id).changes;
    } catch { return false; }
  }

  async maintain(run: string, stopAll: boolean, valid: (auth: TeamJob) => Promise<boolean>) {
    if (stopAll) this.revoke(run);
    if (this.using.has(run)) return true;
    const rows = this.list(run);
    this.using.add(run);
    try {
      await Promise.all(rows.map(async row => {
        if (!await this.renew(row, valid)) this.revoke(run, row.grant_id);
      }));
    } finally { this.using.delete(run); }
    for (const row of this.list(run)) {
      if (row.state === 'active' && row.lease_until > Date.now()) continue;
      this.revoke(run, row.grant_id);
      try {
        await this.use(run, ({ host }, signal) => host.stop(row.native, signal));
        this.db.prepare('DELETE FROM work_peers WHERE id=?').run(row.id);
      } catch (error) {
        if (error instanceof PeerWorkPreservedError) this.db.prepare("UPDATE work_peers SET state='preserved' WHERE id=?").run(row.id);
      }
    }
    return this.list(run).length > 0;
  }
}
