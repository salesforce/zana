import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { z } from 'zod';
import { createSqliteDatabase } from '../../packages/db/src/sqlite.js';
import type { RemoteObservation, RemoteTaskProvider } from '../../packages/plugin-sdk/src/remote-compute.js';
import { scheduleMutation, type ScheduleMutation } from './device.js';
import { MachineStore } from './machine-store.js';
import { TeamWork, type TeamJob } from './team.js';
import { teamConfig, type TeamConfig } from './team-contract.js';
import type { ThreadControl } from './adapters/thread-control.js';
import { peerHost } from './adapters/peer.js';
import { accountLimits, actions, AdmissionRefused, AssignmentConflict, agentAccess, directSubmission, chunkSize, digest, EnrollmentCleanupRequired, handle, nextTime, observation, PreparationFailed, type AccountLimit, type Action, type Notify, type Submission, type Targets } from './contracts.js';

type Phase = RemoteObservation['state'] | 'queued' | 'preparing' | 'dispatching' | 'unknown' | 'stopping' | 'skipped' | 'available' | 'assigned';
type Machine = 'ready' | 'paused' | 'released' | 'unknown';
interface Run {
  id: string;
  team?: TeamJob;
  assignment?: Submission['assignment'];
  stopRequested?: boolean;
  agentGrant?: string;
  reservation?: boolean;
  reserveUntil?: number;
  warmUntil?: number;
  attachedRun?: string;
  continuedFrom?: string;
  forkedFrom?: string;
  patchSha256?: string;
  recoveryPatchAt?: number;
  pendingRetirementHost?: string;
  checkoutId?: string;
  target: string;
  revision: string;
  due: number;
  schedule?: string;
  prompt?: string;
  phase: Phase;
  resourceId?: string;
  allocationId?: string;
  machine?: Machine;
  cleanup?: { action: 'suspend' | 'release'; attempts: number; next: number | null };
  taskId?: string;
  result?: RemoteObservation;
  note?: string;
  artifacts?: string[];
  managed?: boolean;
  notification?: 'pending' | 'sent' | 'unconfirmed';
}
interface Schedule extends Submission { next: number | null; paused: boolean; agentGrant?: string }
interface Device {
  id: string;
  label: string;
  target: string;
  revision: string;
  access: 'monitor' | 'operate' | 'agent' | 'compute';
  expires: number;
}
const active = (run: Run) => !['succeeded', 'failed', 'cancelled', 'skipped'].includes(run.phase);
const retained = (run: Run) => active(run) || (!!run.machine && run.machine !== 'released');
const occupiesSlot = (run: Run) => active(run) ? run.phase !== 'queued' : run.machine === 'ready' || run.machine === 'unknown';
const decode = <Value>(row: unknown): Value => JSON.parse((row as { body: string }).body);
const threadId = z.uuid();
const bootstrapTimeout = 180_000;
const operation = (run: Run, timeout = 45_000) => ({ requestId: run.id, allocationId: run.allocationId, checkoutId: run.checkoutId, signal: AbortSignal.timeout(timeout) });
const resource = (run: Run, timeout?: number) => ({ ...operation(run, timeout), resourceId: handle.parse(run.resourceId ?? run.taskId) });

export class RemoteWorker {
  readonly team?: TeamWork;
  private readonly db;
  private readonly busy = new Set<string>();
  private readonly probes = new Map<string, Promise<boolean>>();
  private readonly limits = new Map<string, AccountLimit>();
  private ticking = false;

  constructor(file: string, readonly targets: Targets, private readonly capacity = 4, private readonly dailyLimit = 24, private readonly notify?: Notify, limits: AccountLimit[] = [], team?: TeamConfig, transport?: typeof fetch) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 32) throw new Error('Invalid capacity');
    if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 1000) throw new Error('Invalid daily limit');
    const accounts = new Set(targets.list().map(row => targets.account(row.id, row.revision)));
    for (const limit of accountLimits.parse(limits)) {
      if (!accounts.has(limit.account) || this.limits.has(limit.account)) throw new Error('Unknown or duplicate account limit');
      this.limits.set(limit.account, limit);
    }
    this.db = createSqliteDatabase(file, { timeout: 300 });
    try {
      if (file !== ':memory:') chmodSync(file, 0o600);
      this.db.pragma('locking_mode = EXCLUSIVE');
      this.db.exec(`BEGIN EXCLUSIVE;
        CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, hash TEXT NOT NULL);
        -- At most one row per claimed Project assignment. Every insert
        -- consumes a permanent request receipt with the same 100k ceiling.
        CREATE TABLE IF NOT EXISTS assignment_heads(
          project TEXT NOT NULL, assignment TEXT NOT NULL, generation INTEGER NOT NULL,
          run_id TEXT NOT NULL UNIQUE, PRIMARY KEY(project,assignment));
        CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS machine_checkpoints(id TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, body TEXT NOT NULL, retained INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS artifacts(id TEXT, kind TEXT, bytes BLOB NOT NULL, PRIMARY KEY(id,kind));
        CREATE TABLE IF NOT EXISTS control(id INTEGER PRIMARY KEY, frozen INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS budget(id INTEGER PRIMARY KEY, day INTEGER NOT NULL, used INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS account_usage(account TEXT PRIMARY KEY, day INTEGER NOT NULL, attempts INTEGER NOT NULL, minutes INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, label TEXT NOT NULL,
          target TEXT NOT NULL, revision TEXT NOT NULL, access TEXT NOT NULL, expires INTEGER NOT NULL);
        INSERT OR IGNORE INTO budget VALUES(1,0,0);
        INSERT OR IGNORE INTO control VALUES(1,0);
        COMMIT;`);
      if (team) this.team = new TeamWork(this.db, teamConfig.parse(team), targets, {
        available: id => !this.frozen && !this.busy.has(id),
        peerBinding: id => {
          const run = this.read(id);
          const provider = targets.resolve(run.target, run.revision) as RemoteTaskProvider & {
            peerBinding?(input: ReturnType<typeof resource>): (Parameters<typeof peerHost>[0] & { agent: string }) | undefined;
          };
          const lease = this.binding(run);
          const binding = provider.peerBinding?.(resource(run));
          if (!binding || !lease || !run.team?.machine || run.machine !== 'ready' || binding.hostId !== lease.hostId
            || binding.projectId !== lease.projectId || !lease.leaseExpires || lease.leaseExpires <= Date.now()) throw new AdmissionRefused();
          const { agent, ...target } = binding;
          return { host: peerHost(target), agent };
        },
        reservePeer: (id, actor) => {
          const run = this.read(id);
          if ((this.binding(run)?.leaseExpires ?? 0) - Date.now() <= 120_000 || this.live().some(row => row.team?.actor === actor && occupiesSlot(row))
            || this.reserve(run, targets.resolve(run.target, run.revision), Date.now(), true)) throw new AdmissionRefused();
        },
        machine: (id, room, scope) => {
          const run = this.teamMachine(id, room, scope);
          const state = run.cleanup?.action === 'release' ? run.cleanup.next ? 'releasing' : 'unknown' : run.machine ?? run.phase;
          const binding = state === 'paused' || state === 'ready' ? this.binding(run) : undefined;
          return { run: id, state, leaseExpires: binding?.leaseExpires, snapshotExpires: binding?.snapshotExpires, warmUntil: run.warmUntil,
            resumable: state === 'paused' && run.phase === 'succeeded' && !this.busy.has(id) && (binding?.snapshotExpires ?? 0) > Date.now() };
        },
        release: (id, room, scope) => {
          const run = this.teamMachine(id, room, scope);
          if (this.busy.has(id) || active(run) || run.machine !== 'paused' || !run.resourceId || run.cleanup) throw new AdmissionRefused();
          this.save({ ...run, cleanup: { action: 'release', attempts: 0, next: Date.now() } });
        },
        patch: (id, room, scope, offset) => {
          const { target, revision } = team;
          const bytes = this.checkpoint(id, { target, revision, team: { room, scope } });
          if (!bytes || offset > bytes.length) throw new AdmissionRefused();
          return this.exportChunk(id, 'patch', offset, bytes);
        },
        follow: async id => {
          const run = this.read(id);
          const provider = targets.resolve(run.target, run.revision);
          if (!run.team || !run.taskId || run.machine !== 'ready' || !provider.previews) return [];
          return z.array(z.string().max(1024)).max(8).parse(await provider.previews({ ...resource(run, 8000), taskId: run.taskId }));
        },
        control: async (id, command) => {
          const run = this.read(id);
          const provider = targets.resolve(run.target, run.revision) as RemoteTaskProvider & {
            control?(input: ReturnType<typeof resource> & { taskId: string; command: ThreadControl }): Promise<unknown>;
          };
          if (this.frozen || this.busy.has(id) || !provider.control || !run.team || run.stopRequested || !run.taskId
            || run.machine !== 'ready' || !['running', 'waiting'].includes(run.phase)) throw new AdmissionRefused();
          this.busy.add(id);
          try { return await provider.control({ ...resource(run, 10000), taskId: run.taskId, command }); }
          finally { this.busy.delete(id); }
        },
        receipt: (id, hash) => this.receipt(id, hash, true),
        start: (requestId, prompt, auth, base) => {
          const { target, revision } = team;
          if (this.frozen || this.team?.peers.occupied(auth.actor) || this.live().some(row => row.id !== base && row.team?.actor === auth.actor && (active(row) || occupiesSlot(row)))) throw new AdmissionRefused();
          const job = { requestId, prompt, target, revision, team: auth, continuedFrom: auth.machine ? base : undefined, forkedFrom: auth.machine ? undefined : base };
          if (auth.machine && base) {
            const previous = this.teamMachine(base, auth.room, auth.scope);
            if (previous.warmUntil) {
              if (previous.team?.grant !== auth.grant || previous.phase !== 'succeeded' || previous.machine !== 'ready' || !previous.resourceId
                || previous.warmUntil <= Date.now() || previous.cleanup || this.busy.has(base) || this.team?.peers.list(base).length
                || this.reserve(previous, targets.resolve(target, revision), Date.now(), true)) throw new AdmissionRefused();
              this.save({ ...previous, warmUntil: undefined, machine: undefined, resourceId: undefined, attachedRun: requestId });
              this.save({ id: requestId, prompt, target, revision, team: auth, phase: 'assigned', due: Date.now(), continuedFrom: base,
                managed: true, machine: 'ready', resourceId: previous.resourceId, allocationId: previous.allocationId ?? base,
                checkoutId: previous.checkoutId ?? base, reserveUntil: previous.warmUntil });
              return;
            }
          }
          if (job.forkedFrom && !this.checkpoint(job.forkedFrom, job)) throw new AdmissionRefused();
          const now = Date.now();
          this.enqueue(job, now, now);
          if (this.read(requestId).phase !== 'queued') throw new AdmissionRefused();
        },
        stop: id => {
          if (this.busy.has(id)) throw new AdmissionRefused();
          const run = this.read(id);
          if (run.phase === 'queued') this.save({ ...run, phase: 'cancelled' });
          else this.save({ ...run, stopRequested: true });
        }
      }, transport);
      if (!team && this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_peers'").get()
        && this.db.prepare('SELECT 1 FROM work_peers LIMIT 1').get()) throw new Error('Drain peer work before disabling team access');
      for (const run of this.live()) {
        if (run.phase === 'preparing' || run.phase === 'dispatching') this.uncertain(run);
      }
    } catch (error) { this.db.close(); throw error; }
  }

  machineStore() { return new MachineStore(this.db); }

  close() {
    if (this.busy.size || this.ticking || this.probes.size) throw new Error('Worker busy');
    if (!this.db.open) return;
    this.db.close();
    this.targets.close();
  }

  get frozen() { return !!this.db.prepare('SELECT frozen FROM control').pluck().get(); }
  freeze(value: boolean) { this.db.prepare('UPDATE control SET frozen=?').run(Number(value)); }

  devices() {
    return this.db.prepare('SELECT id,label,target,revision,access,expires FROM devices ORDER BY expires LIMIT 32').all() as Device[];
  }

  pair(input: Pick<Device, 'target' | 'revision' | 'label' | 'access'> & { hours: number }) {
    this.targets.resolve(input.target, input.revision);
    const now = Date.now();
    this.db.prepare('DELETE FROM devices WHERE expires<=?').run(now);
    if (this.devices().length >= 32) throw new Error('Device limit');
    const id = randomUUID();
    const secret = `rw1.${randomBytes(32).toString('hex')}`;
    const expires = now + input.hours * 3600000;
    this.db.prepare('INSERT INTO devices VALUES(?,?,?,?,?,?,?)').run(id, digest(secret), input.label, input.target, input.revision, input.access, expires);
    return { id, secret, expires };
  }

  revoke(id: string) {
    this.db.prepare('DELETE FROM devices WHERE id=?').run(id);
  }

  device(secret: string) {
    const grant = this.db.prepare(`SELECT id,label,target,revision,access,expires FROM devices
      WHERE hash=? AND expires>?`).get(digest(secret), Date.now()) as Device | undefined;
    if (!grant) throw new Error('Device unavailable');
    this.targets.resolve(grant.target, grant.revision);
    return grant;
  }

  private threadReference(run: Run): { nativeThread?: string } {
    if (run.taskId && threadId.safeParse(run.taskId).success && this.targets.account(run.target, run.revision)
      && this.targets.resolve(run.target, run.revision).nativeThread === true) return { nativeThread: run.taskId };
    return {};
  }

  private binding(run: Run) {
    if (!run.resourceId || !this.targets.account(run.target, run.revision)) return;
    const machine = this.targets.resolve(run.target, run.revision).machine;
    return machine?.describe?.(resource(run));
  }

  private teamMachine(id: string, room: string, scope: string) {
    const run = this.read(id);
    if (!run.team?.machine || run.team.room !== room || run.team.scope !== scope) throw new AdmissionRefused();
    return run;
  }

  deviceRuns(grant: Device, scheduleId?: string) {
    const owner = agentAccess(grant.access) ? grant.id : null;
    const scheduleFilter = scheduleId ?? null;
    return this.db.prepare(`SELECT body FROM runs WHERE json_extract(body,'$.target')=?
      AND json_extract(body,'$.team') IS NULL AND json_extract(body,'$.revision')=? AND (? IS NULL OR json_extract(body,'$.agentGrant')=?)
      AND (? IS NULL OR json_extract(body,'$.schedule')=?)
      ORDER BY ${scheduleId ? '' : 'retained DESC,'} rowid DESC LIMIT ?`)
      .all(grant.target, grant.revision, owner, owner, scheduleFilter, scheduleFilter, scheduleId ? 100 : 356)
      .map(decode<Run>).map(run => {
        const { id, phase, machine, due, schedule, note, artifacts, reservation, reserveUntil, attachedRun, cleanup, continuedFrom, forkedFrom, checkoutId } = run;
        return { id, phase, machine, due, schedule, note, cleanup, continuedFrom, forkedFrom, checkoutId,
          ...(owner && run.assignment ? { assignment: run.assignment } : {}),
          ...(grant.access === 'compute' && run.recoveryPatchAt ? { recoveryPatchAt: run.recoveryPatchAt } : {}),
          reservation, reserveUntil, attachedRun, ...(owner ? this.threadReference(run) : {}),
          ...(grant.access === 'compute' ? { binding: this.binding(run) } : {}),
          artifacts: grant.access === 'compute' ? artifacts?.filter(kind => kind !== 'preview') : undefined };
      });
  }

  deviceStatus(grant: Device) {
    const target = this.targets.list().find(item => item.id === grant.target && item.revision === grant.revision);
    if (!target) throw new Error('Destination unavailable');
    const owner = agentAccess(grant.access) ? grant.id : null;
    return {
      device: grant.id, access: grant.access, expires: grant.expires, frozen: this.frozen, target,
      runs: this.deviceRuns(grant),
      schedules: this.schedules().filter(row => row.target === grant.target && row.revision === grant.revision && (!owner || row.agentGrant === owner))
        .map(({ requestId, timing, next, paused }) => ({ requestId, timing, next, paused }))
    };
  }

  private ownedRun(grant: Device, id: string) {
    const run = this.read(id);
    if (!agentAccess(grant.access) || run.agentGrant !== grant.id || run.target !== grant.target || run.revision !== grant.revision) throw new Error('Run unavailable');
    return run;
  }

  agentResult(grant: Device, id: string) {
    const run = this.ownedRun(grant, id);
    if (active(run) && run.phase !== 'waiting') throw new Error('Result unavailable');
    return { id, ...this.threadReference(run), result: run.result?.state === run.phase ? run.result : null };
  }

  agentArtifact(grant: Device, id: string, kind: 'log' | 'patch', offset: number) {
    const run = this.ownedRun(grant, id);
    const recovery = kind === 'patch' && !!run.recoveryPatchAt;
    if (grant.access !== 'compute' || (active(run) && !recovery) || !run.artifacts?.includes(kind)) throw new Error('Export unavailable');
    const bytes = this.db.prepare('SELECT bytes FROM artifacts WHERE id=? AND kind=?').pluck().get(id, kind);
    if (!Buffer.isBuffer(bytes) || offset > bytes.length) throw new Error('Invalid export');
    return this.exportChunk(id, kind, offset, bytes);
  }

  private exportChunk(id: string, kind: 'log' | 'patch', offset: number, bytes: Buffer) {
    const end = Math.min(offset + chunkSize, bytes.length);
    return { id, kind, offset, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      base64: bytes.subarray(offset, end).toString('base64'), next: end < bytes.length ? end : null };
  }

  async preflight(secret: string) {
    const grant = this.device(secret);
    if (!agentAccess(grant.access)) throw new Error('Probe not delegated');
    const { target, revision } = grant;
    const provider = this.targets.resolve(target, revision);
    const blocked = () => {
      const rows = this.live();
      if (this.frozen) return 'frozen';
      if (rows.length >= 256) return 'retention-limit';
      if (this.targetBusy(rows, target, revision)) return 'target-busy';
      if (rows.filter(occupiesSlot).length >= this.capacity) return 'capacity';
      const account = this.targets.account(target, revision)!;
      const usage = this.usage();
      const limit = usage.accounts.find(row => row.account === account);
      if (limit && limit.attempts >= limit.dailyLimit) return 'account-daily-limit';
      if (limit && limit.occupied >= limit.capacity) return 'account-busy';
      if (limit?.dailyLeaseMinutes !== undefined && provider.machine && limit.minutes + (provider.machine.leaseMinutes ?? Infinity) > limit.dailyLeaseMinutes) return 'account-lease-limit';
      return usage.attempts >= this.dailyLimit ? 'daily-limit' : null;
    };
    let reason = blocked();
    if (!reason && !provider.preflight) reason = 'probe-unsupported';
    if (!reason && provider.preflight) {
      let probe = this.probes.get(target);
      if (!probe) {
        probe = provider.preflight({ requestId: randomUUID(), signal: AbortSignal.timeout(8000) })
          .then(() => true, () => false).finally(() => this.probes.delete(target));
        this.probes.set(target, probe);
      }
      const passed = await probe;
      this.device(secret);
      reason = passed ? blocked() : 'provider-unavailable';
    }
    return { ready: !reason, checkedAt: Date.now(), reason };
  }

  removeSchedule(id: string) {
    this.db.transaction(() => {
      const row = this.schedules().find(item => item.requestId === id);
      if (!row || (!row.paused && row.next)) throw new AdmissionRefused('Pause first');
      this.cancelQueued(id);
      this.db.prepare('DELETE FROM schedules WHERE id=?').run(id);
    })();
  }

  private cancelQueued(id: string) {
    for (const run of this.live()) {
      if (run.schedule === id && run.phase === 'queued') this.save({ ...run, phase: 'cancelled' });
    }
  }

  private live() {
    return this.db.prepare('SELECT body FROM runs WHERE retained=1 ORDER BY rowid LIMIT 256').all().map(decode<Run>);
  }

  private save(run: Run) {
    if (run.phase !== 'queued' && run.phase !== 'assigned') delete run.prompt;
    this.db.prepare(`INSERT INTO runs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET
      body=excluded.body,retained=excluded.retained`).run(run.id, JSON.stringify(run), Number(retained(run)));
  }

  private schedule(row: Schedule) {
    this.db.prepare('INSERT OR REPLACE INTO schedules VALUES(?,?)').run(row.requestId, JSON.stringify(row));
  }

  private schedules() {
    return this.db.prepare('SELECT body FROM schedules LIMIT 128').all().map(decode<Schedule>);
  }

  private usesAccount(row: Run, account: string) {
    return occupiesSlot(row) && (this.targets.account(row.target, row.revision) ?? account) === account;
  }

  usage(now = Date.now()) {
    const day = Math.floor(now / 86400000);
    const global = this.db.prepare('SELECT day,used FROM budget WHERE id=1').get() as { day: number; used: number };
    const rows = this.live();
    const accounts = [...this.limits.values()].map(limit => {
      const usage = this.db.prepare('SELECT attempts,minutes FROM account_usage WHERE account=? AND day>=?').get(limit.account, day) as { attempts: number; minutes: number } | undefined;
      const occupied = rows.filter(row => this.usesAccount(row, limit.account)).length;
      return { ...limit, occupied, attempts: usage?.attempts ?? 0, minutes: usage?.minutes ?? 0 };
    });
    return { attempts: global.day >= day ? global.used : 0, accounts };
  }

  status() {
    const finished = this.db.prepare('SELECT body FROM runs WHERE retained=0 ORDER BY rowid DESC LIMIT 100').all().map(decode<Run>);
    const runs = [...this.live(), ...finished].sort((left, right) => right.due - left.due);
    return { frozen: this.frozen, targets: this.targets.list(), schedules: this.schedules(), dailyLimit: this.dailyLimit, usage: this.usage(), notifications: !!this.notify,
      runs: runs.map(run => {
        const { prompt: _prompt, taskId: _task, resourceId: _resource, allocationId: _allocation, team, ...row } = run;
        return { ...row, ...(team ? { actor: team.actor, room: team.room } : {}), ...(run.pendingRetirementHost ? { note: `${run.note} Host: ${run.pendingRetirementHost}` } : {}),
          binding: this.binding(run), ...this.threadReference(run) };
      }) };
  }

  private targetBusy(rows: Run[], target: string, revision: string, schedule?: string) {
    const occupied = rows.filter(row => row.target === target && (active(row) || occupiesSlot(row)));
    return occupied.length >= this.targets.parallelism(target, revision) || occupied.some(row =>
      row.revision !== revision || row.phase === 'unknown' || row.machine === 'unknown' || (schedule && row.schedule === schedule));
  }

  private enqueue(spec: Submission & { agentGrant?: string; continuedFrom?: string; forkedFrom?: string; team?: TeamJob }, due: number, now: number, options: { reservation?: boolean; occurrenceId?: string } = {}) {
    const run: Run = { id: spec.timing ? options.occurrenceId ?? randomUUID() : spec.requestId, target: spec.target,
      assignment: spec.assignment, agentGrant: spec.agentGrant, team: spec.team, continuedFrom: spec.continuedFrom, forkedFrom: spec.forkedFrom, notification: spec.notify ? 'pending' : undefined,
      revision: spec.revision, due, schedule: spec.timing ? spec.requestId : undefined, prompt: spec.prompt, phase: 'queued' };
    const rows = this.live();
    if (options.reservation) { run.reservation = true; delete run.prompt; }
    if (now - due > 300_000) run.note = 'missed';
    else if (rows.length >= 256) run.note = 'retention-limit';
    else if (this.targetBusy(rows, run.target, run.revision, run.schedule)) run.note = 'target-busy';
    // A rejected admission must leave the key and generation available.
    if (run.note && spec.assignment) throw new AdmissionRefused(run.note);
    if (run.note) run.phase = 'skipped';
    this.save(run);
    this.db.exec(`DELETE FROM runs WHERE retained=0 AND rowid NOT IN (SELECT rowid FROM runs WHERE retained=0 ORDER BY rowid DESC LIMIT 500)
      AND id NOT IN (SELECT json_extract(body,'$.forkedFrom') FROM runs WHERE retained=1 AND json_extract(body,'$.phase')='queued'
        AND json_extract(body,'$.forkedFrom') IS NOT NULL)`);
    this.db.exec('DELETE FROM artifacts WHERE id NOT IN (SELECT id FROM runs)');
  }

  private receipt(id: string, hash: string, allowFrozen = false) {
    const previous = this.db.prepare('SELECT hash FROM receipts WHERE id=?').pluck().get(id);
    if (previous === hash) return false;
    if (previous || (!allowFrozen && this.frozen) || this.db.prepare('SELECT 1 FROM runs WHERE id=?').get(id)) throw new AdmissionRefused('Admission refused');
    if (Number(this.db.prepare('SELECT count(*) FROM receipts').pluck().get()) >= 100000) throw new AdmissionRefused('Receipt limit');
    this.db.prepare('INSERT INTO receipts VALUES(?,?)').run(id, hash);
    return true;
  }

  // Run inside the transaction which inserts the receipt and queues the run.
  // Preserve the generation even after completed run history is pruned.
  private claimAssignment(spec: Submission) {
    if (!spec.assignment) return;
    const { id, generation } = spec.assignment;
    const project = this.targets.project(spec.target, spec.revision);
    const prior = this.db.prepare(`SELECT h.generation, h.run_id, r.body
      FROM assignment_heads h LEFT JOIN runs r ON r.id=h.run_id
      WHERE h.project=? AND h.assignment=?`).get(project, id) as
      { generation: number; run_id: string; body: string | null } | undefined;
    if (generation !== (prior?.generation ?? 0) + 1) throw new AssignmentConflict();
    // Only finished, non-retained runs can be pruned. Never supersede a
    // waiting, stopping or uncertain worker, even after a long disconnect.
    if (prior?.body) {
      const run = decode<Run>(prior);
      if (active(run) || occupiesSlot(run) || run.cleanup || this.busy.has(prior.run_id)) throw new AssignmentConflict();
    }
    this.db.prepare(`INSERT INTO assignment_heads(project,assignment,generation,run_id) VALUES(?,?,?,?)
      ON CONFLICT(project,assignment) DO UPDATE SET generation=excluded.generation, run_id=excluded.run_id`)
      .run(project, id, generation, spec.requestId);
  }

  reserveMachine(grant: Device, id: string, now = Date.now()) {
    const { target, revision } = grant;
    const machine = this.targets.resolve(target, revision).machine;
    if (grant.access !== 'compute' || !machine?.leaseMinutes || !Number.isSafeInteger(machine.leaseMinutes) || machine.leaseMinutes < 1) throw new AdmissionRefused('No bounded machine');
    return this.db.transaction(() => {
      if (this.receipt(id, digest(['reserve', grant.id, id, target, revision]))) {
        this.enqueue({ requestId: id, target, revision, agentGrant: grant.id, prompt: '' }, now, now, { reservation: true });
      }
      return id;
    })();
  }

  attachMachine(grant: Device, allocation: string, input: Submission, now = Date.now()) {
    const spec = directSubmission.parse(input);
    if (grant.access !== 'compute' || spec.target !== grant.target || spec.revision !== grant.revision || spec.timing || spec.notify) throw new AdmissionRefused('Invalid assignment');
    return this.db.transaction(() => {
      if (!this.receipt(spec.requestId, digest(['assign', grant.id, allocation, spec]))) return spec.requestId;
      this.claimAssignment(spec);
      const source = this.ownedRun(grant, allocation);
      if (!source.reservation || source.phase !== 'available' || source.machine !== 'ready' || !source.resourceId
        || !source.reserveUntil || source.reserveUntil <= now || this.busy.has(allocation)) throw new AdmissionRefused('Reservation unavailable');
      this.save({ id: spec.requestId, assignment: spec.assignment, target: spec.target, revision: spec.revision, due: now, phase: 'assigned',
        agentGrant: grant.id, machine: 'ready', managed: true, allocationId: allocation, resourceId: source.resourceId,
        prompt: spec.prompt, reserveUntil: source.reserveUntil });
      this.save({ ...source, phase: 'succeeded', resourceId: undefined, machine: undefined, attachedRun: spec.requestId, note: 'Lease transferred to task' });
      return spec.requestId;
    })();
  }

  private previousCheckout(id: string, owner: Pick<Run, 'agentGrant' | 'team' | 'target' | 'revision'>) {
    const previous = this.live().find(row => row.id === id);
    if (!previous || previous.cleanup || previous.target !== owner.target || previous.revision !== owner.revision || previous.schedule
      || previous.reservation || previous.phase !== 'succeeded' || previous.machine !== 'paused' || !previous.resourceId || this.busy.has(id)
      || (this.binding(previous)?.snapshotExpires ?? (owner.team ? 0 : Infinity)) <= Date.now()) return;
    if (owner.team) {
      if (!owner.team.machine || !previous.team?.machine || previous.team.room !== owner.team.room || previous.team.scope !== owner.team.scope) return;
    } else if (!owner.agentGrant || previous.team || previous.agentGrant !== owner.agentGrant) return;
    return previous;
  }

  continueMachine(grant: Device, previous: string, input: Submission, now = Date.now()) {
    const spec = directSubmission.parse(input);
    const { target, revision } = grant;
    const machine = this.targets.resolve(target, revision).machine;
    if (grant.access !== 'compute' || !machine?.persistentCheckout || !machine.leaseMinutes || spec.target !== target || spec.revision !== revision
      || spec.timing || spec.notify) throw new AdmissionRefused('Invalid continuation');
    return this.db.transaction(() => {
      if (!this.receipt(spec.requestId, digest(['continue', grant.id, previous, spec]))) return spec.requestId;
      this.claimAssignment(spec);
      if (!this.previousCheckout(previous, { agentGrant: grant.id, target, revision }) || this.live().some(row => row.continuedFrom === previous && active(row))) {
        throw new AdmissionRefused('Checkout unavailable');
      }
      this.enqueue({ ...spec, agentGrant: grant.id, continuedFrom: previous }, now, now);
      return spec.requestId;
    })();
  }

  private checkpoint(previous: string, owner: Pick<Run, 'agentGrant' | 'target' | 'revision'> & { team?: Pick<TeamJob, 'room' | 'scope'> }) {
    const row = this.db.prepare('SELECT body FROM runs WHERE id=?').get(previous);
    const source = row ? decode<Run>(row) : undefined;
    const authorized = owner.team ? source?.team?.scope === owner.team.scope && source.team.room === owner.team.room
      : owner.agentGrant && source?.agentGrant === owner.agentGrant;
    if (!source || !authorized || source.target !== owner.target || source.revision !== owner.revision
      || source.phase !== 'succeeded' || source.reservation || source.recoveryPatchAt || !source.patchSha256) return;
    const bytes = this.db.prepare("SELECT bytes FROM artifacts WHERE id=? AND kind='patch' AND length(bytes)<=2000000").pluck().get(previous);
    if (Buffer.isBuffer(bytes) && createHash('sha256').update(bytes).digest('hex') === source.patchSha256) return bytes;
  }

  forkMachine(grant: Device, previous: string, input: Submission, now = Date.now()) {
    const spec = directSubmission.parse(input);
    const machine = this.targets.resolve(grant.target, grant.revision).machine;
    if (grant.access !== 'compute' || !machine?.checkpointFork || !machine.leaseMinutes || spec.target !== grant.target
      || spec.revision !== grant.revision || spec.timing || spec.notify) throw new AdmissionRefused('Invalid fork');
    return this.db.transaction(() => {
      if (!this.receipt(spec.requestId, digest(['fork', grant.id, previous, spec]))) return spec.requestId;
      this.claimAssignment(spec);
      const job = { ...spec, agentGrant: grant.id, forkedFrom: previous };
      if (!this.checkpoint(previous, job)) throw new AdmissionRefused('Checkpoint unavailable');
      this.enqueue(job, now, now);
      return spec.requestId;
    })();
  }

  accept(input: unknown, now = Date.now(), agentGrant?: string) {
    const spec = directSubmission.parse(input);
    return this.db.transaction(() => {
      const hash = digest(agentGrant ? [spec, agentGrant] : spec);
      if (!this.receipt(spec.requestId, hash)) return spec.requestId;
      if (spec.assignment) {
        if (spec.timing || !agentGrant) throw new AdmissionRefused('Assignments require a direct delegated run');
        this.claimAssignment(spec);
      }
      if (spec.notify && !this.notify) throw new AdmissionRefused('Admission refused');
      this.targets.resolve(spec.target, spec.revision);
      if (spec.timing) {
        const next = nextTime(spec.timing, now);
        if (!next || this.schedules().length >= 128) throw new AdmissionRefused('Invalid schedule or limit reached');
        this.schedule({ ...spec, agentGrant, next, paused: false });
      } else this.enqueue({ ...spec, agentGrant }, now, now);
      return spec.requestId;
    })();
  }

  mutateSchedule(input: ScheduleMutation, grant?: Device, now = Date.now()) {
    const request = scheduleMutation.parse(input);
    const { action, id, requestId } = request;
    if (grant && !agentAccess(grant.access)) throw new AdmissionRefused('Agent grant required');
    return this.db.transaction(() => {
      const result = { id, requestId, ...(action === 'run-now' ? { runId: requestId } : {}) };
      const hash = digest(['schedule', grant?.id, request]);
      if (!this.receipt(requestId, hash, action === 'delete')) return result;
      const row = this.schedules().find(item => item.requestId === id);
      if (!row || row.agentGrant !== grant?.id || (grant && (row.target !== grant.target || row.revision !== grant.revision))) {
        throw new AdmissionRefused('Schedule unavailable');
      }
      if (action === 'delete') {
        this.removeSchedule(id);
        return result;
      }
      if (request.revision !== row.revision || (row.notify && !this.notify)) throw new AdmissionRefused('Schedule changed');
      this.targets.resolve(row.target, row.revision);
      if (action === 'run-now') {
        if (row.paused) throw new AdmissionRefused('Schedule paused');
        this.enqueue(row, now, now, { occurrenceId: requestId });
      } else {
        const next = request.timing ? nextTime(request.timing, now) : row.next;
        if (request.timing && !next) throw new AdmissionRefused('Invalid schedule');
        this.schedule({ ...row, prompt: request.prompt ?? row.prompt, timing: request.timing ?? row.timing, next });
      }
      return result;
    })();
  }

  setSchedule(id: string, paused: boolean, now = Date.now()) {
    const row = this.schedules().find(item => item.requestId === id);
    if (!row?.next) throw new Error('No upcoming run');
    if (row.paused === paused) return;
    if (!paused) {
      this.targets.resolve(row.target, row.revision);
      row.next = nextTime(row.timing, now);
      if (!row.next || this.frozen) throw new Error('Cannot resume');
    }
    this.db.transaction(() => {
      this.schedule({ ...row, paused });
      if (paused) this.cancelQueued(id);
    })();
  }

  private uncertain(run: Run) {
    run.phase = 'unknown';
    run.note = 'Reconcile with provider; never resubmit automatically';
    this.save(run);
  }

  private reserve(run: Run, provider: RemoteTaskProvider, now: number, peer = false) {
    const day = Math.floor(now / 86400000);
    const account = this.targets.account(run.target, run.revision);
    if (!account) throw new Error('Unknown destination');
    const limit = this.limits.get(account);
    const minutes = !peer && provider.machine ? provider.machine.leaseMinutes : 0;
    return this.db.transaction(() => {
      if (limit) {
        const usage = this.db.prepare('SELECT attempts,minutes FROM account_usage WHERE account=? AND day=?').get(account, day) as { attempts: number; minutes: number } | undefined;
        if ((usage?.attempts ?? 0) >= limit.dailyLimit) return 'account-daily-limit';
        if (limit.dailyLeaseMinutes !== undefined && (minutes === undefined || !Number.isSafeInteger(minutes) || minutes < 0 ||
          (usage?.minutes ?? 0) + minutes > limit.dailyLeaseMinutes)) return 'account-lease-limit';
        const occupied = this.live().filter(row => row.id !== run.id && this.usesAccount(row, account));
        if (occupied.length >= limit.capacity) return 'account-busy';
      }
      const result = this.db.prepare(`UPDATE budget SET used=CASE WHEN day < ? THEN 1 ELSE used+1 END, day=?
        WHERE day < ? OR (day=? AND used < ?)`).run(day, day, day, day, this.dailyLimit);
      if (!result.changes) return 'daily-limit';
      this.db.prepare('DELETE FROM account_usage WHERE day<?').run(day);
      this.db.prepare(`INSERT INTO account_usage VALUES(?,?,1,?) ON CONFLICT(account) DO UPDATE SET
        attempts=attempts+1,minutes=minutes+excluded.minutes`).run(account, day, minutes ?? 0);
      return undefined;
    })();
  }

  private async launch(run: Run, provider: RemoteTaskProvider, now: number) {
    const prompt = run.prompt;
    if (run.reservation ? !provider.machine?.leaseMinutes : !prompt) throw new Error('Invalid queued work');
    const account = this.targets.account(run.target, run.revision);
    if (account && this.limits.get(account)?.dailyLimit === 0) {
      this.save({ ...run, phase: 'skipped', note: 'account-daily-limit' });
      return;
    }
    try { await provider.preflight?.(operation(run)); }
    catch { this.save({ ...run, phase: 'failed', note: 'Destination not ready' }); return; }
    const current = this.read(run.id);
    if (this.frozen || current.phase !== 'queued') return;
    if (run.team && (!await this.team?.valid(run.team) || this.frozen)) {
      this.save({ ...run, phase: 'cancelled', note: 'Team grant unavailable' });
      return;
    }
    const computeOnly = !run.team && !!(run.reservation || run.continuedFrom || run.forkedFrom);
    const delegatedMachine = computeOnly || ((provider.machine || run.assignment) && run.agentGrant && !run.schedule);
    const grantValid = () => this.validMachineGrant(run, Math.max(now, Date.now()), computeOnly);
    if (delegatedMachine && !grantValid()) {
      this.save({ ...run, phase: 'cancelled', note: 'Machine grant expired or revoked' });
      return;
    }
    if (run.continuedFrom) {
      const previous = this.previousCheckout(run.continuedFrom, run);
      const machine = provider.machine;
      if (!previous || !machine?.persistentCheckout) {
        this.save({ ...run, phase: 'failed', note: 'Previous checkout unavailable' });
        return;
      }
      const refusal = this.db.transaction(() => {
        const blocked = this.reserve(run, provider, now);
        if (blocked) return blocked;
        run.managed = true;
        run.phase = 'preparing';
        run.resourceId = previous.resourceId;
        run.allocationId = previous.allocationId ?? previous.id;
        run.checkoutId = previous.checkoutId ?? previous.id;
        run.machine = 'unknown';
        this.save({ ...previous, resourceId: undefined, machine: undefined, attachedRun: run.id });
        this.save(run);
      })();
      if (refusal) { this.save({ ...run, phase: 'skipped', note: refusal }); return; }
      await machine.resume(resource(run, bootstrapTimeout));
      if (await machine.inspect(resource(run)) !== 'ready') throw new Error('Resume failed');
      run.machine = 'ready';
      if ((run.team ? !await this.team?.valid(run.team) : !grantValid()) || this.frozen) {
        run.phase = 'cancelled';
        run.note = 'Continuation frozen or revoked';
        await this.cleanup(run, provider, 'suspend', now);
        return;
      }
      await this.dispatch(run, provider, prompt!);
      return;
    }
    const checkpoint = run.forkedFrom ? this.checkpoint(run.forkedFrom, run) : undefined;
    if (run.forkedFrom && (!provider.machine?.checkpointFork || !checkpoint)) {
      this.save({ ...run, phase: 'failed', note: 'Saved patch unavailable' });
      return;
    }
    const previous = provider.machine?.reusePerSchedule && run.schedule ? this.live().find(row =>
      row.schedule === run.schedule && row.revision === run.revision && row.machine === 'paused' && !active(row)) : undefined;
    if (previous && (this.binding(previous)?.snapshotExpires ?? Infinity) <= now) {
      this.save({ ...run, phase: 'skipped', note: 'Saved checkout expired; review before starting fresh' });
      return;
    }
    const refusal = this.reserve(run, provider, now);
    if (refusal) { this.save({ ...run, phase: 'skipped', note: refusal }); return; }
    if (provider.machine) {
      run.managed = true;
      run.phase = 'preparing';
      if (previous) {
        if (this.busy.has(previous.id)) { this.save({ ...run, phase: 'skipped', note: 'machine-busy' }); return; }
        run.resourceId = previous.resourceId;
        run.allocationId = previous.allocationId ?? previous.id;
        run.machine = 'unknown';
        this.db.transaction(() => {
          this.save({ ...previous, resourceId: undefined, machine: undefined, note: `Lease transferred to ${run.id}` });
          this.save(run);
        })();
        await provider.machine.resume(resource(run, bootstrapTimeout));
        if (await provider.machine.inspect(resource(run)) !== 'ready') throw new Error('Resume failed');
      } else {
        if (run.reservation) run.reserveUntil = now + Math.min(300_000, provider.machine.leaseMinutes! * 60_000 - 15_000);
        this.save(run);
        try { run.resourceId = handle.parse(await provider.machine.create(operation(run, bootstrapTimeout))); }
        catch (error) {
          if (!(error instanceof PreparationFailed)) throw error;
          run.phase = 'failed';
          run.note = 'Machine preparation failed; no allocation remains';
          if (error instanceof EnrollmentCleanupRequired) {
            run.pendingRetirementHost = error.hostId;
            run.note = 'Machine terminated; operator must verify Connect revocation.';
          }
          delete run.managed;
          delete run.reserveUntil;
          this.save(run);
          return;
        }
      }
      run.machine = 'ready';
      this.save(run);
      if (run.reservation) {
        run.phase = 'available';
        this.save(run);
        await this.serviceReservation(run, provider, now);
        return;
      }
      if ((run.team && !await this.team?.valid(run.team)) || this.frozen || (delegatedMachine && !grantValid())) {
        run.phase = 'cancelled';
        run.note = 'Machine launch frozen or grant expired or revoked';
        await this.cleanup(run, provider, 'suspend', now);
        return;
      }
    }
    await this.dispatch(run, provider, prompt!, checkpoint);
  }

  private validMachineGrant(run: Run, now: number, computeOnly = true) {
    const access = this.db.prepare('SELECT access FROM devices WHERE id=? AND target=? AND revision=? AND expires>?')
      .pluck().get(run.agentGrant, run.target, run.revision, now);
    return access === 'compute' || (!computeOnly && access === 'agent');
  }

  private async serviceReservation(run: Run, provider: RemoteTaskProvider, now: number) {
    if (!provider.machine || !run.reserveUntil) throw new Error('Missing reserved resource');
    const expired = () => {
      const current = Math.max(now, Date.now());
      return this.frozen || current >= run.reserveUntil! || !this.validMachineGrant(run, current);
    };
    if (!expired() && run.phase === 'available') return;
    if (!expired() && run.phase === 'assigned' && run.prompt) {
      const state = await provider.machine.inspect(resource(run));
      if (state !== 'ready') {
        this.save({ ...run, machine: state, phase: 'failed', note: 'Reserved machine not ready' });
        return;
      }
      if (!expired()) { await this.dispatch(run, provider, run.prompt); return; }
    }
    run.phase = 'cancelled';
    run.note = 'Reservation expired, frozen or revoked';
    await this.cleanup(run, provider, 'suspend', now);
  }

  private async dispatch(run: Run, provider: RemoteTaskProvider, prompt: string, checkpoint?: Uint8Array) {
    delete run.reserveUntil;
    run.phase = 'dispatching';
    this.save(run);
    try { run.taskId = handle.parse(await provider.submit({ ...operation(run), resourceId: run.resourceId, prompt, checkpoint })); }
    catch (error) {
      if (!(error instanceof PreparationFailed) || !provider.machine) throw error;
      run.phase = 'failed';
      run.note = 'Sandbox preparation failed before dispatch';
      await this.cleanup(run, provider, 'suspend', Date.now());
      return;
    }
    run.phase = 'running';
    this.save(run);
  }

  private async exportArtifact(run: Run, machine: NonNullable<RemoteTaskProvider['machine']>, kind: 'patch' | 'log' | 'preview', recoveryAt?: number) {
    const bytes = await machine.artifact!(resource(run), kind);
    if (bytes.length > 2_000_000) throw new Error('Oversized artifact');
    this.db.transaction(() => {
      this.db.prepare('INSERT OR REPLACE INTO artifacts VALUES(?,?,?)').run(run.id, kind, Buffer.from(bytes));
      if (kind === 'patch') {
        run.recoveryPatchAt = recoveryAt;
        run.patchSha256 = createHash('sha256').update(bytes).digest('hex');
      }
      run.artifacts = [...new Set([...(run.artifacts ?? []), kind])];
      if (recoveryAt) this.save(run);
    })();
  }

  private async poll(run: Run, provider: RemoteTaskProvider, now: number) {
    if (run.machine === 'paused' || run.machine === 'unknown' || run.phase === 'unknown') return;
    if (!run.taskId || !active(run)) return;
    let recoveryWarning: string | undefined;
    if (provider.machine) {
      const expires = this.binding(run)?.leaseExpires;
      if (provider.machine.artifact && expires && expires > now && expires - now <= 120_000 && !run.recoveryPatchAt) {
        try { await this.exportArtifact(run, provider.machine, 'patch', now); }
        catch { recoveryWarning = 'Recovery patch unavailable; check lease expiry'; }
      }
      run.machine = await provider.machine.inspect(resource(run));
      if (run.machine !== 'ready') {
        if (run.machine === 'released') this.uncertain(run);
        else this.save(run);
        return;
      }
    }
    const result = observation.parse(await provider.observe({ ...resource(run), taskId: run.taskId }));
    run.result = result;
    run.note = undefined;
    if ((run.phase === 'stopping' || run.stopRequested) && (!provider.machine || provider.nativeThread === true) && result.state === 'succeeded') {
      run.phase = 'cancelled';
      run.note = 'Thread idle after stop request; review the final turn';
    } else if (run.phase !== 'stopping' || !['running', 'waiting'].includes(result.state)) run.phase = result.state;
    if (active(run)) run.note = run.recoveryPatchAt ? 'Lease ending; recovery patch may be incomplete' : recoveryWarning;
    if (!active(run) && provider.machine?.artifact) {
      for (const kind of ['patch', 'log', 'preview'] as const) {
        try { await this.exportArtifact(run, provider.machine, kind); }
        catch { if (kind !== 'preview') run.note = 'Incomplete export; inspect before releasing'; }
      }
    }
    const warm = run.team?.machine && run.phase === 'succeeded' && !this.frozen && !run.stopRequested ? this.team?.warmMinutes : 0;
    const until = warm ? Math.min(now + warm * 60_000, (this.binding(run)?.leaseExpires ?? 0) - 120_000) : 0;
    if (until > now) this.save({ ...run, warmUntil: until });
    else if (!active(run) && provider.machine) await this.cleanup(run, provider, 'suspend', now);
    else this.save(run);
  }

  private async cleanup(run: Run, provider: RemoteTaskProvider, action: 'suspend' | 'release', now: number) {
    const machine = provider.machine;
    if (!machine || !run.resourceId || active(run)) throw new Error('Invalid cleanup');
    delete run.warmUntil;
    const attempts = (run.cleanup?.attempts ?? 0) + 1;
    const delay = [15000, 60000, 300000][attempts - 1];
    run.cleanup = { action, attempts, next: delay ? now + delay : null };
    run.machine = 'unknown';
    this.save(run);
    try {
      let state = await machine.inspect(resource(run));
      if (state === (action === 'release' ? 'paused' : 'ready')) {
        await machine[action](resource(run));
        state = await machine.inspect(resource(run));
      }
      if (state === 'released' || (action === 'suspend' && state === 'paused')) {
        run.machine = state;
        delete run.cleanup;
        this.save(run);
        return true;
      }
    } catch { return false; }
    return false;
  }

  private async process(candidate: Run, now: number) {
    const run = this.read(candidate.id);
    if (!active(run) && !run.warmUntil && (!run.cleanup?.next || run.cleanup.next > now)) return;
    if (this.busy.has(run.id)) return;
    this.busy.add(run.id);
    try {
      const provider = this.targets.resolve(run.target, run.revision);
      if (run.cleanup) await this.cleanup(run, provider, run.cleanup.action, now);
      else if (run.warmUntil && run.team) {
        if (this.frozen || !this.team?.warmMinutes || now >= run.warmUntil || !await this.team.valid(run.team)) {
          await this.cleanup(run, provider, 'suspend', now);
        }
      } else if (run.phase === 'assigned' && run.team) {
        if (!provider.machine || !run.prompt || !run.reserveUntil) throw new Error('Missing warm machine');
        if (!run.stopRequested && !this.frozen && now < run.reserveUntil && await provider.machine.inspect(resource(run)) === 'ready'
          && await this.team?.valid(run.team) && !this.frozen && Date.now() < run.reserveUntil) {
          await this.dispatch(run, provider, run.prompt);
        } else {
          run.phase = 'cancelled';
          run.note = 'Warm lease expired or access changed';
          await this.cleanup(run, provider, 'suspend', now);
        }
      } else if (run.phase === 'available' || run.phase === 'assigned') await this.serviceReservation(run, provider, now);
      else if (run.phase === 'queued') await this.launch(run, provider, now);
      else {
        if (run.team && run.taskId && ['running', 'waiting'].includes(run.phase) && (run.stopRequested || !await this.team?.valid(run.team))) {
          run.stopRequested = true;
          this.save(run);
          try {
            if (!provider.stop) throw new Error('No stop');
            await provider.stop({ ...resource(run), taskId: run.taskId });
            run.phase = 'stopping';
            this.save(run);
          } catch { run.note = 'Stop not confirmed'; this.save(run); }
        }
        if (run.team?.machine && this.team?.peers.list(run.id).length) {
          const expires = this.binding(run)?.leaseExpires ?? 0;
          const drain = this.frozen || !!run.stopRequested || run.phase === 'stopping' || expires - now <= 120_000;
          if (await this.team.maintainPeers(run.id, drain)) {
            if (expires <= now && provider.machine && await provider.machine.inspect(resource(run)) === 'released') {
              this.team.peers.expire(run.id);
              run.machine = 'released';
              this.uncertain(run);
            } else {
              run.note = this.team.peers.draining(run.id) ? 'Peer cleanup pending; no new work' : 'Holding shared checkout for peers';
              this.save(run);
            }
            return;
          }
        }
        await this.poll(run, provider, now);
      }
    } catch {
      if (run.cleanup) {
        run.cleanup.next = null;
        run.note = 'Cleanup blocked; check the original binding and reconcile manually';
        this.save(run);
      } else if (run.phase === 'preparing' || run.phase === 'dispatching') this.uncertain(run);
      else if (run.phase === 'queued') this.save({ ...run, phase: 'failed', note: 'Binding changed' });
      else this.save({ ...run, note: 'Observation unavailable; check binding or provider' });
    } finally { this.busy.delete(run.id); }
  }

  async tick(now = Date.now()) {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (!this.frozen) this.db.transaction(() => {
        for (const row of this.schedules()) {
          if (row.paused || !row.next || row.next > now) continue;
          this.enqueue(row, row.next, now);
          this.schedule({ ...row, next: nextTime(row.timing, now) });
        }
      })();
      const rows = this.live();
      const working = rows.filter(row => active(row) && row.phase !== 'queued');
      const waiting = rows.filter(row => row.phase === 'queued');
      for (const run of waiting) if (now - run.due > 300_000) this.save({ ...run, phase: 'skipped', note: 'queue-expired' });
      const available = this.frozen ? 0 : Math.max(0, this.capacity - working.length - rows.filter(row => !active(row) && row.machine !== 'paused').length);
      const cleanup = rows.filter(row => row.warmUntil || (row.cleanup?.next && row.cleanup.next <= now));
      const jobs = [...cleanup, ...working, ...waiting.filter(row => now - row.due <= 300_000).slice(0, available)];
      for (let index = 0; index < jobs.length; index += this.capacity) {
        await Promise.all(jobs.slice(index, index + this.capacity).map(run => this.process(run, now)));
      }
      if (!this.frozen) await this.team?.drain();
      if (this.notify) {
        const notice = this.db.prepare(`SELECT body FROM runs WHERE json_extract(body,'$.notification')='pending'
          AND json_extract(body,'$.phase') IN ('succeeded','failed','skipped','cancelled','unknown') ORDER BY rowid LIMIT 1`).get();
        if (notice) {
          const run = decode<Run>(notice);
          this.save({ ...run, notification: 'unconfirmed' });
          try {
            await this.notify(run.id, run.phase);
            this.save({ ...this.read(run.id), notification: 'sent' });
          } catch { return; }
        }
      }
    } finally { this.ticking = false; }
  }

  private read(id: string) {
    const row = this.db.prepare('SELECT body FROM runs WHERE id=?').get(id);
    if (!row) throw new Error('Unknown execution');
    return decode<Run>(row);
  }

  private async changeMachine(run: Run, provider: RemoteTaskProvider, action: 'suspend' | 'resume' | 'release') {
    if (run.team && action === 'resume') throw new Error('Team leases cannot be resumed directly');
    if (!provider.machine || !run.resourceId || run.machine === 'released') throw new Error('No machine');
    if (action === 'suspend' && provider.nativeThread === true && active(run) && !run.reservation) {
      throw new Error('Stop the native thread before suspending');
    }
    const renew = action === 'resume' && run.reservation && run.phase === 'cancelled' && provider.nativeThread && !run.attachedRun;
    if (action === 'resume' && (this.frozen || run.machine !== 'paused' || (!active(run) && !renew) || run.phase === 'unknown')) throw new Error('Not resumable');
    if (action === 'resume') {
      const now = Date.now();
      if (renew) {
        const others = this.live().filter(row => row.id !== run.id);
        if (!this.validMachineGrant(run, now) || !provider.machine.leaseMinutes || others.filter(occupiesSlot).length >= this.capacity
          || this.targetBusy(others, run.target, run.revision) || (this.binding(run)?.snapshotExpires ?? 0) <= now) throw new Error('Reservation unavailable');
      }
      const refusal = this.reserve(run, provider, now);
      if (refusal) throw new Error(refusal);
      if (renew) {
        run.phase = 'preparing';
        run.reserveUntil = now + Math.min(300_000, provider.machine.leaseMinutes! * 60_000 - 15_000);
        delete run.note;
      }
    }
    if (action === 'release' && (active(run) || run.machine !== 'paused')) throw new Error('Not releasable');
    if (action === 'suspend' && run.machine !== 'ready') throw new Error('Not ready');
    if (action === 'suspend' && (run.phase === 'available' || run.phase === 'assigned')) {
      run.phase = 'cancelled';
      run.note = 'Reservation ended before dispatch';
    }
    if (action !== 'resume' && !active(run)) {
      if (!await this.cleanup(run, provider, action, Date.now())) throw new Error('Cleanup pending; inspect status');
      return;
    }
    run.machine = 'unknown';
    this.save(run);
    try {
      await provider.machine[action](resource(run, action === 'resume' ? bootstrapTimeout : undefined));
      run.machine = await provider.machine.inspect(resource(run));
      if (renew) {
        if (run.machine !== 'ready') throw new Error('Resume failed');
        run.phase = 'available';
        this.save(run);
        await this.serviceReservation(run, provider, Date.now());
        return;
      }
    } catch (error) {
      if (renew) this.uncertain(run);
      throw error;
    }
    this.save(run);
  }

  async act(id: string, action: Action) {
    actions.parse(action);
    if (action !== 'stop' && this.team?.peers.list(id).length) throw new Error('Drain peer work first');
    if (this.busy.has(id)) throw new Error('Operation in progress');
    const run = this.read(id);
    if (action === 'stop' && run.phase === 'queued') { this.save({ ...run, phase: 'cancelled' }); return; }
    const provider = this.targets.resolve(run.target, run.revision);
    this.busy.add(id);
    try {
      if (action === 'stop') {
        if (!provider.stop || !run.taskId || !['running', 'waiting'].includes(run.phase) || (provider.machine && run.machine !== 'ready')) throw new Error('Stop unavailable');
        run.phase = 'stopping';
        this.save(run);
        try { await provider.stop({ ...resource(run), taskId: run.taskId }); }
        catch { run.note = 'Stop acknowledgement missing; check provider'; this.save(run); throw new Error('Uncertain stop'); }
      } else if (action === 'reconcile') {
        if (run.cleanup?.next) throw new Error('Cleanup pending');
        if (run.phase !== 'unknown' && run.machine !== 'unknown') throw new Error('Already reconciled');
        if (provider.machine) {
          run.resourceId ??= await provider.machine.reconcile(operation(run));
          if (run.resourceId) {
            run.machine = await provider.machine.inspect(resource(run));
            delete run.cleanup;
            if (run.machine === 'released' && active(run) && !run.reservation) { this.uncertain(run); return; }
          }
        }
        if (run.phase === 'unknown' && run.reservation) {
          if (run.machine === 'ready') run.phase = 'available';
          if (run.machine === 'paused' || run.machine === 'released') run.phase = 'cancelled';
          if (run.phase !== 'unknown') run.note = undefined;
        } else if (run.phase === 'unknown') {
          let task = run.taskId;
          if (!task && run.machine !== 'paused' && provider.recover) {
            const recovery = operation(run);
            if (provider.machine && provider.nativeThread === true) recovery.allocationId = run.resourceId ?? run.allocationId ?? run.id;
            task = await provider.recover(recovery);
          }
          if (task && (!provider.machine || (run.resourceId && run.machine !== 'released'))) {
            run.taskId = handle.parse(task);
            run.phase = 'running';
            run.note = undefined;
          }
        }
        this.save(run);
      } else await this.changeMachine(run, provider, action);
    } finally { this.busy.delete(id); }
  }

  resolveUnknown(id: string, evidence: string) {
    const run = this.read(id);
    if (this.busy.has(id) || run.phase !== 'unknown' || evidence !== `verified stopped ${id}`) throw new Error('Unverified outcome');
    if (run.managed && run.machine && !['paused', 'released'].includes(run.machine)) throw new Error('Check machine first');
    this.save({ ...run, phase: 'failed', note: 'Owner verified no active task. No automatic retry.' });
  }

  async artifact(id: string, kind: 'log' | 'patch' | 'preview') {
    const run = this.read(id);
    const stored = this.db.prepare('SELECT bytes FROM artifacts WHERE id=? AND kind=?').pluck().get(id, kind);
    if (Buffer.isBuffer(stored)) return stored;
    const machine = this.targets.resolve(run.target, run.revision).machine;
    if (!machine?.artifact || run.machine !== 'ready' || this.busy.has(id)) throw new Error('Artifact unavailable');
    this.busy.add(id);
    try { return await machine.artifact(resource(run), kind); }
    finally { this.busy.delete(id); }
  }
}
