import { createHash } from 'node:crypto';
import type { createSqliteDatabase } from '../../packages/db/src/sqlite.js';
import { AdmissionRefused, boundedJson, digest, type Targets } from './contracts.js';
import { liveControls, type LiveControl, principal, teamRequest, workKey, type Principal, type TeamConfig, type TeamCommand } from './team-contract.js';
import { TeamStream } from './team-stream.js';
import { TeamPeers, type PeerBinding } from './team-peers.js';
import { threadControl, visiblePending, type ThreadControl } from './adapters/thread-control.js';

type Database = ReturnType<typeof createSqliteDatabase>;
type Member = Principal['people'][number];
interface Room {
  id: string; title: string; owner: Member; driver: Member; members: Member[]; version: number;
  machine?: boolean; retired?: boolean;
  offer?: { to: Member; expires: number }; last?: string; base?: string; published?: string;
  queued?: FollowUp;
  backlog?: FollowUp[];
  // Older room records store full access in collaborators. Never put a
  // partial grant there, even when downgrading an existing full grant.
  collaborators?: string[];
  controls?: Record<string, LiveControl[]>;
  invited?: string[];
}
interface FollowUp { id: string; auth: TeamJob; text: string }
export interface TeamJob { room: string; scope: string; actor: string; grant: string; hash: string; expires: number; machine?: boolean }
interface Job { id: string; phase: string; team?: TeamJob; result?: { summary?: string }; patchSha256?: string; machine?: string; managed?: boolean; stopRequested?: boolean }
interface MachineStatus { state: string; run?: string; leaseExpires?: number; snapshotExpires?: number; warmUntil?: number; resumable: boolean }
interface Operations {
  machine(id: string, room: string, scope: string): MachineStatus;
  release(id: string, room: string, scope: string): void;
  patch(id: string, room: string, scope: string, offset: number): unknown;
  follow(id: string): Promise<string[]>;
  control(id: string, command: ThreadControl): Promise<unknown>;
  peerBinding(id: string): PeerBinding;
  reservePeer(id: string, actor: string): void;
  available(id: string): boolean;
  start(id: string, prompt: string, auth: TeamJob, base?: string): void;
  stop(id: string): void;
  receipt(id: string, hash: string): boolean;
}
const terminal = (job?: Job) => !job || ['succeeded', 'failed', 'skipped', 'cancelled'].includes(job.phase);
const deny = (): never => { throw new AdmissionRefused('Team operation unavailable'); };
const matches = (room: Room, actor: Principal) => room.members.some(member => member.grantId === actor.grantId);
function permissions(room: Room, grant: string): readonly LiveControl[] {
  if (room.driver.grantId === grant) return liveControls;
  return room.controls?.[grant] ?? (room.collaborators?.includes(grant) ? liveControls : []);
}

function clearControls(room: Room, grant: string) {
  room.collaborators = room.collaborators?.filter(id => id !== grant);
  delete room.controls?.[grant];
}

const day = () => Math.floor(Date.now() / 86400000);

export class TeamConnectionLost extends Error {}

export class TeamWork {
  private readonly scope;
  private readonly project;
  private readonly stream: TeamStream;
  private readonly pendingViews = new Map<string, { count: number }>();
  readonly peers: TeamPeers;
  get warmMinutes() { return this.config.warmMinutes ?? 0; }
  constructor(private readonly db: Database, private readonly config: TeamConfig, targets: Targets,
    private readonly operations: Operations, private readonly transport = fetch) {
    const { origin, audience, projectId, revision, target, execution } = config;
    const provider = targets.resolve(target, revision);
    if (execution && (!provider.nativeThread || !provider.machine?.leaseMinutes || !provider.machine.checkpointFork || !provider.machine.artifact || !provider.stop)) deny();
    if (config.machineGrants?.length && (!provider.machine?.persistentCheckout || !provider.machine.describe)) deny();
    this.project = targets.list().find(row => row.id === target)!.project;
    this.scope = digest([origin, audience, projectId, target, revision]);
    this.stream = new TeamStream(db);
    this.peers = new TeamPeers(db, operations.peerBinding);
    db.exec(`CREATE TABLE IF NOT EXISTS work_rooms(id TEXT PRIMARY KEY,scope TEXT NOT NULL,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_edit_receipts(id TEXT PRIMARY KEY,room TEXT NOT NULL,grant_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_events(room TEXT,seq INTEGER,actor TEXT,action TEXT,at INTEGER,text TEXT,recipient TEXT,run TEXT,PRIMARY KEY(room,seq));
      CREATE TABLE IF NOT EXISTS work_views(room TEXT,member TEXT,seen TEXT,pinned INTEGER DEFAULT 0,heartbeat INTEGER DEFAULT 0,PRIMARY KEY(room,member));
      CREATE TABLE IF NOT EXISTS work_usage(scope TEXT,actor TEXT,day INTEGER,used INTEGER,PRIMARY KEY(scope,actor,day));
      CREATE TABLE IF NOT EXISTS work_controls(id TEXT PRIMARY KEY,room TEXT,status TEXT,version INTEGER);`);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('work_controls') WHERE name='version'").get()) {
      db.exec('ALTER TABLE work_controls ADD COLUMN version INTEGER');
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS work_control_event ON work_controls(room,version)');
  }

  private machineAccess(member: Pick<Member, 'scope' | 'grantId'>) {
    return member.scope === 'run' && !!this.config.machineGrants?.includes(member.grantId);
  }

  private machine(room: Room): MachineStatus {
    const last = this.job(room.last);
    if (last?.phase === 'expired' || (!last?.managed && room.base && this.job(room.base)?.phase === 'expired')) return { state: 'expired', resumable: false };
    const run = last?.machine || last?.managed || !terminal(last) ? room.last : room.base;
    if (run) return this.operations.machine(run, room.id, this.scope);
    return { state: 'empty', resumable: false };
  }

  private async identify(hash: string) {
    const { origin, projectId, audience, revision } = this.config;
    let response: Response;
    try {
      response = await this.transport(`${origin}/api/connect/collaboration/work-check/`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000), headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, audience, revision, hash })
      });
    } catch {
      throw new TeamConnectionLost();
    }
    if ([502, 503, 504].includes(response.status)) {
      await response.body?.cancel();
      throw new TeamConnectionLost();
    }
    const actor = principal.parse(await boundedJson(response, 65536));
    if (actor.projectId !== projectId || actor.audience !== audience || actor.revision !== revision || actor.expires <= Date.now()
      || !actor.people.some(row => row.grantId === actor.grantId && row.userId === actor.userId && row.scope === actor.scope)) deny();
    return actor;
  }

  async valid(job: TeamJob) {
    if (job.scope !== this.scope || !this.config.execution || job.expires <= Date.now()) return false;
    try {
      const actor = await this.identify(job.hash);
      const room = this.room(job.room, actor);
      return actor.scope === 'run' && actor.grantId === job.grant && actor.userId === job.actor && room.driver.grantId === actor.grantId
        && !!job.machine === !!room.machine && (!room.machine || (this.machineAccess(actor) && !room.retired));
    } catch { return false; }
  }

  private room(id: string, actor: Principal): Room {
    const raw = this.db.prepare('SELECT body FROM work_rooms WHERE id=? AND scope=?').pluck().get(id, this.scope);
    if (typeof raw !== 'string') return deny();
    const room: Room = JSON.parse(raw);
    return matches(room, actor) ? room : deny();
  }

  private job(id?: string): Job | undefined {
    const raw = id && this.db.prepare('SELECT body FROM runs WHERE id=?').pluck().get(id);
    if (id && typeof raw !== 'string') return { id, phase: 'expired' };
    return typeof raw === 'string' ? JSON.parse(raw) : undefined;
  }

  private history(room: Room, before = room.version + 1) {
    const rows = this.db.prepare(`SELECT seq,actor,action,at,text,recipient,run,work_controls.status AS delivery FROM work_events
      LEFT JOIN work_controls ON work_controls.room=work_events.room AND work_controls.version=work_events.seq
      WHERE work_events.room=? AND seq<? ORDER BY seq DESC LIMIT 5`).all(room.id, before) as { seq: number; run?: string }[];
    const events = rows.slice(0, 4).reverse().map(event => {
      const job = event.run ? this.job(event.run) : undefined;
      return { ...event, phase: job?.phase, summary: job?.result?.summary };
    });
    return { events, nextBefore: rows.length > 4 ? events[0].seq : null };
  }

  // A leave invalidates outstanding reads for this member, including overlapping tabs.
  private async trackView<T>(id: string, actor: Principal, read: (active: () => boolean) => Promise<T>) {
    const key = `${id}:${actor.grantId}`;
    const pending = this.pendingViews.get(key) ?? { count: 0 };
    pending.count++;
    this.pendingViews.set(key, pending);
    const active = () => this.pendingViews.get(key) === pending;
    try { return await read(active); }
    finally { if (--pending.count === 0 && active()) this.pendingViews.delete(key); }
  }

  private view(room: Room, actor: Principal, action?: string, update = true) {
    const last = this.job(room.last);
    const machine = room.machine ? this.machine(room) : undefined;
    const stamp = `${room.version}:${last?.phase ?? ''}${machine ? ':' + machine.state : ''}`;
    const keys = [room.id, actor.grantId];
    if (action && update) {
      this.db.prepare('INSERT OR IGNORE INTO work_views(room,member) VALUES(?,?)').run(...keys);
      if (action === 'open') this.db.prepare('UPDATE work_views SET seen=?,heartbeat=? WHERE room=? AND member=?').run(stamp, Date.now(), ...keys);
      if (action === 'unread') this.db.prepare('UPDATE work_views SET seen=NULL WHERE room=? AND member=?').run(...keys);
      if (action === 'leave') {
        this.pendingViews.delete(keys.join(':'));
        this.db.prepare('UPDATE work_views SET heartbeat=0 WHERE room=? AND member=?').run(...keys);
      }
      if (action === 'pin' || action === 'unpin') this.db.prepare('UPDATE work_views SET pinned=? WHERE room=? AND member=?').run(Number(action === 'pin'), ...keys);
    }
    const view = this.db.prepare('SELECT seen,pinned FROM work_views WHERE room=? AND member=?').get(...keys) as { seen: string; pinned: number } | undefined;
    const meta = { id: room.id, title: room.title, version: room.version, driver: room.driver.userId, pinned: !!view?.pinned,
      machine: machine && { ...machine, owner: room.owner.userId, retired: !!room.retired, canDrive: this.machineAccess(actor) && !room.retired && this.config.execution && room.driver.grantId === actor.grantId },
      unread: view?.seen !== stamp, run: last?.id, phase: last?.phase, queued: room.queued?.id };
    if (action !== 'open') return meta;
    const present = new Set(this.db.prepare('SELECT member FROM work_views WHERE room=? AND heartbeat>? LIMIT 100').pluck().all(room.id, Date.now() - 45000));
    const members = actor.people.filter(person => room.members.some(member => member.grantId === person.grantId));
    const live = this.config.execution && last?.team?.grant === room.driver.grantId && last.team.expires > Date.now()
      && last.team.scope === this.scope && last.team.room === room.id
      && !last.stopRequested && ['running', 'waiting'].includes(last.phase)
      && members.some(member => member.grantId === room.driver.grantId && member.scope === 'run')
      && (!room.machine || (!room.retired && this.machineAccess(room.driver)));
    // These hints describe this snapshot only. Each edit rechecks the principal, room and run.
    const driver = actor.grantId === room.driver.grantId && actor.scope === 'run';
    const canInvite = !!(driver && live && room.machine && this.config.peerLimit && room.version < 999
      && room.last && !this.peers.draining(room.last));
    const access = members.map(member => {
      const self = member.grantId === actor.grantId;
      const machineAllowed = !room.machine || this.machineAccess(member);
      const eligible = live && member.scope === 'run' && machineAllowed;
      const controls = eligible ? permissions(room, member.grantId) : [];
      const parallel = !!(eligible && room.machine && this.config.peerLimit && room.invited?.includes(member.grantId));
      const editable = !!(driver && !self && eligible);
      return {
        ...member, self, controls, parallel,
        canEditControls: editable && room.version < 999,
        canClearControls: editable && controls.length > 0,
        canEditParallel: editable && (parallel || canInvite),
        needsMachineAccess: !!(driver && live && member.scope === 'run' && !machineAllowed)
      };
    });
    const hasMember = (grant?: string) => members.some(member => member.grantId === grant);
    const publishedPatch = room.published === room.last && hasMember(last?.team?.grant) ? room.published : undefined;
    const ownPeer = access.some(member => member.self && member.parallel);
    return { ...meta, owner: room.owner.userId, members: access, publishedPatch, viewing: members.filter(member => present.has(member.grantId)).map(member => member.userId),
      collaborators: access.filter(member => member.grantId !== room.driver.grantId && member.controls.length === liveControls.length).map(member => member.userId),
      invitedPeers: access.filter(member => member.parallel).map(member => member.userId),
      peers: room.last ? this.peers.list(room.last).filter(row => driver || (ownPeer && row.grant_id === actor.grantId))
        .map(row => ({ peer: row.id, actor: row.actor, state: row.state === 'active' && row.lease_until <= Date.now() ? 'stopping' : row.state,
          leaseUntil: row.lease_until || undefined })) : [],
      queue: room.queued ? [room.queued, ...room.backlog ?? []].map(item => item.id) : [],
      offer: room.offer && room.offer.expires > Date.now() && hasMember(room.driver.grantId) && hasMember(room.offer.to.grantId)
        ? room.offer : undefined,
      ...this.history(room) };
  }

  async request(token: string, input: unknown, signal?: AbortSignal) {
    const { command, target, project, expectedGrants } = teamRequest.parse(input);
    if (target !== this.config.target) deny();
    const hash = createHash('sha256').update(workKey.parse(token)).digest('hex');
    const actor = await this.identify(hash);
    if (project !== actor.clientProject) deny();
    if (expectedGrants) {
      if (actor.grantId !== expectedGrants.actor) deny();
      const recipient = 'userId' in command ? command.userId : undefined;
      if (recipient === undefined ? expectedGrants.recipient !== undefined
        : actor.people.find(member => member.userId === recipient)?.grantId !== expectedGrants.recipient || !expectedGrants.recipient) deny();
    }
    if (command.action === 'people') {
      const used = this.db.prepare('SELECT used FROM work_usage WHERE scope=? AND actor=? AND day=?').pluck().get(this.scope, actor.userId, day()) ?? 0;
      return { ...actor, target, project: this.project, execution: this.config.execution, machineAccess: this.machineAccess(actor), dailyLimit: this.config.dailyLimit, used };
    }
    if (command.action === 'list' || command.action === 'machines') {
      const rooms = this.db.prepare('SELECT body FROM work_rooms WHERE scope=? ORDER BY rowid DESC LIMIT 100').pluck().all(this.scope) as string[];
      const visible = rooms.map((body): Room => JSON.parse(body)).filter(room => matches(room, actor));
      if (command.action === 'machines') return { machines: visible.filter(room => room.machine).map(room => this.view(room, actor)) };
      return { threads: visible.map(room => this.view(room, actor)) };
    }
    if (command.action === 'receipt') {
      // A miss reveals nothing about another account, room or destination. A hit
      // still requires current membership. Never run the original command here.
      const found = this.db.prepare(`SELECT 1 FROM work_edit_receipts e JOIN work_rooms r ON r.id=e.room
        WHERE e.id=? AND e.room=? AND e.grant_id=? AND r.scope=?`).get(command.operation, command.id, actor.grantId, this.scope);
      if (found) this.room(command.id, actor);
      return { id: command.id, operation: command.operation, confirmed: !!found };
    }
    if (command.action === 'history') return this.history(this.room(command.id, actor), command.before);
    if (command.action === 'peer' || command.action === 'peer-read' || command.action === 'peer-output'
      || command.action === 'start-peer' || command.action === 'peer-input' || command.action === 'stop-peer') {
      const current = command.action === 'stop-peer' ? actor : await this.authorizeLiveAccess(command.id, actor, hash);
      return this.peerCommand(command, current, hash);
    }
    if (command.action === 'watch') return this.trackView(command.id, actor, async active => {
      this.room(command.id, actor); // Confirm membership before reporting watcher availability.
      const result = await this.stream.watch(command.id, actor.grantId, command.cursor, async () => {
        const room = this.room(command.id, actor);
        const job = this.job(room.last);
        const previews = job && ['running', 'waiting'].includes(job.phase) ? await this.operations.follow(job.id) : undefined;
        const current = this.room(command.id, actor);
        if (current.last !== room.last) deny();
        return { version: current.version, run: job?.id, phase: job?.phase, summary: job?.result?.summary, previews };
      }, signal);
      const refreshed = await this.identify(hash);
      if (refreshed.grantId !== actor.grantId || refreshed.clientProject !== project) deny();
      const room = this.room(command.id, refreshed);
      if (active() && !signal?.aborted) this.db.prepare(`INSERT INTO work_views(room,member,heartbeat) VALUES(?,?,?)
        ON CONFLICT(room,member) DO UPDATE SET heartbeat=excluded.heartbeat`).run(room.id, actor.grantId, Date.now());
      return result;
    });
    if (command.action === 'pending' || command.action === 'steer' || command.action === 'approve' || command.action === 'answer') {
      return this.control(command, await this.authorizeLiveAccess(command.id, actor, hash), hash);
    }
    if (command.action === 'patch') {
      const room = this.room(command.id, actor);
      if (room.published !== command.run || room.last !== command.run) deny();
      const author = this.job(command.run)?.team?.grant;
      if (!actor.people.some(member => member.grantId === author)) deny();
      return this.operations.patch(command.run, room.id, this.scope, command.offset);
    }
    if (command.action === 'follow') return this.trackView(command.id, actor, async active => {
      const room = this.room(command.id, actor);
      const job = this.job(room.last);
      const previews = job && ['running', 'waiting'].includes(job.phase) ? await this.operations.follow(job.id) : [];
      const refreshed = await this.identify(hash);
      const current = this.room(command.id, refreshed);
      if (refreshed.grantId !== actor.grantId || refreshed.clientProject !== project || room.version !== current.version) deny();
      return { ...this.view(current, refreshed, 'open', active() && !signal?.aborted), previews };
    });
    if (!('requestId' in command)) {
      if (!('id' in command)) return deny();
      return this.view(this.room(command.id, actor), actor, command.action);
    }
    return this.db.transaction(() => this.edit(actor, hash, command))();
  }

  private async authorizeLiveAccess(id: string, actor: Principal, hash: string, refresh = false) {
    const room = this.room(id, actor);
    const driver = this.job(room.last)?.team;
    if (!driver || actor.scope !== 'run') return deny();
    if (driver.hash === hash) {
      if (!refresh) return actor;
    } else if (!await this.valid(driver)) return deny();
    const current = await this.identify(hash);
    if (current.grantId !== actor.grantId || current.clientProject !== actor.clientProject || this.room(id, current).last !== room.last) return deny();
    return current;
  }

  private liveRoom(id: string, run: string, actor: Principal, peer = false) {
    const room = this.room(id, actor);
    const job = this.job(room.last);
    if (!this.config.execution || actor.scope !== 'run' || room.last !== run || !job || job.stopRequested || !['running', 'waiting'].includes(job.phase)
      || job.team?.scope !== this.scope || job.team.expires <= Date.now() || job.team.room !== id || job.team.grant !== room.driver.grantId
      || !actor.people.some(row => row.grantId === room.driver.grantId && row.scope === 'run')
      || (room.machine && (room.retired || !this.machineAccess(actor) || !this.machineAccess(room.driver)))
      || (peer ? !room.machine || !this.config.peerLimit || !room.invited?.includes(actor.grantId)
        : !permissions(room, actor.grantId).length)) return deny();
    return room;
  }

  private async peerValid(run: string, auth: TeamJob) {
    if (auth.scope !== this.scope || auth.expires <= Date.now()) return false;
    try {
      const actor = await this.identify(auth.hash);
      this.liveRoom(auth.room, run, actor, true);
      return actor.grantId === auth.grant && auth.actor === actor.userId;
    } catch { return false; }
  }

  maintainPeers(run: string, stopAll: boolean) {
    return this.peers.maintain(run, stopAll, auth => this.peerValid(run, auth));
  }

  private async peerCommand(command: Extract<TeamCommand, { action: 'peer' | 'peer-read' | 'peer-output' | 'start-peer' | 'peer-input' | 'stop-peer' }>, actor: Principal, hash: string) {
    const { id, action } = command;
    const run = this.room(id, actor).last;
    if (!run || ('run' in command && command.run !== run)) return deny();
    const room = this.liveRoom(id, run, actor, true);
    const auth = { room: id, scope: this.scope, actor: actor.userId, grant: actor.grantId, hash,
      expires: Math.min(actor.expires, this.job(run)?.team?.expires ?? 0), machine: true };
    const allowed = async () => {
      const current = await this.authorizeLiveAccess(id, actor, hash, true);
      this.liveRoom(id, run, current, true);
      return current.userId === auth.actor && auth.expires > Date.now();
    };
    if (!('requestId' in command)) {
      if (!this.operations.available(run)) deny();
      const row = this.peers.own(run, command.peer, actor.grantId);
      const data = await this.peers.use(run, async ({ host }, signal) => {
        if (command.action === 'peer-read') return { content: await host.read(row.native, command.path, signal) };
        if (action === 'peer-output') return { output: await host.output(row.native, signal) };
        const state = await host.inspect(row.native, signal);
        return { status: state.status, summary: state.summary, terminal: !!state.terminalId };
      });
      if (!await allowed()) deny();
      this.peers.own(run, command.peer, actor.grantId);
      return { peer: row.id, untrusted: true, ...data };
    }
    const { requestId } = command;
    const peer = command.action === 'start-peer' ? requestId : command.peer;
    const fresh = this.db.transaction(() => {
      if (!this.operations.receipt(requestId, digest([this.scope, actor.grantId, command]))) return false;
      if (command.version !== room.version || (action !== 'stop-peer' && (room.version >= 999 || !this.operations.available(run)))) deny();
      if (action === 'start-peer') {
        this.charge(actor.userId);
        this.operations.reservePeer(run, actor.userId);
        this.peers.reserve(run, peer, auth, this.config.peerLimit ?? 0);
      } else {
        this.peers.own(run, peer, actor.grantId);
        if (action === 'peer-input' && this.peers.draining(run)) deny();
        if (action === 'stop-peer') this.peers.revoke(run, actor.grantId);
      }
      this.db.prepare('INSERT INTO work_controls VALUES(?,?,?,?)').run(requestId, id, 'unconfirmed', room.version + 1);
      room.version++;
      this.db.prepare('UPDATE work_rooms SET body=? WHERE id=?').run(JSON.stringify(room), id);
      this.db.prepare('INSERT INTO work_events VALUES(?,?,?,?,?,?,?,?)').run(id, room.version, actor.userId, action, Date.now(), null, null, run);
      return true;
    })();
    if (fresh) {
      if (command.action === 'start-peer') await this.peers.launch(run, peer, command.text, allowed);
      if (command.action === 'peer-input') {
        const row = this.peers.own(run, peer, actor.grantId);
        await this.peers.input(row, command.text);
      }
      this.db.prepare("UPDATE work_controls SET status='confirmed' WHERE id=?").run(requestId);
    }
    if (this.db.prepare('SELECT status FROM work_controls WHERE id=?').pluck().get(requestId) !== 'confirmed') throw new Error('Peer operation unconfirmed');
    return { id, run, peer, requestId, stopRequested: action === 'stop-peer' };
  }

  private async control(command: Extract<TeamCommand, { action: 'pending' | 'steer' | 'approve' | 'answer' }>, actor: Principal, hash: string) {
    const { id, run, action } = command;
    const room = this.liveRoom(id, run, actor);
    if (this.peers.draining(run)) deny();
    if (action === 'pending') {
      const state = await this.operations.control(run, { kind: 'pending' });
      const refreshed = await this.authorizeLiveAccess(id, actor, hash, true);
      const current = this.liveRoom(id, run, refreshed);
      if (this.peers.draining(run)) deny();
      // Only disclose details permitted both before and after the provider read.
      const granted = permissions(room, actor.grantId).filter(control => permissions(current, refreshed.grantId).includes(control));
      return { id, run, state: visiblePending(state, granted) };
    }
    const { requestId } = command;
    if (!permissions(room, actor.grantId).includes(action)) deny();
    const input = threadControl.parse(action === 'steer' ? { kind: action, turnId: command.turnId, text: command.text, requestId }
      : action === 'approve' ? { kind: action, decision: command.decision, interactionId: command.interactionId }
      : { kind: action, answers: command.answers, interactionId: command.interactionId });
    const fresh = this.db.transaction(() => {
      if (!this.operations.receipt(requestId, digest([this.scope, actor.grantId, command]))) return false;
      if (room.version !== command.version || room.version >= 999) deny();
      this.db.prepare('INSERT INTO work_controls VALUES(?,?,?,?)').run(requestId, id, 'unconfirmed', room.version + 1);
      room.version++;
      this.db.prepare('UPDATE work_rooms SET body=? WHERE id=?').run(JSON.stringify(room), id);
      this.db.prepare('INSERT INTO work_events VALUES(?,?,?,?,?,?,?,?)').run(id, room.version, actor.userId, action, Date.now(),
        action === 'steer' ? command.text : action === 'approve' ? command.decision : null, null, run);
      return true;
    })();
    if (fresh) {
      await this.operations.control(run, input);
      this.db.prepare("UPDATE work_controls SET status='confirmed' WHERE id=?").run(requestId);
    }
    const status = this.db.prepare('SELECT status FROM work_controls WHERE room=? AND id=?').pluck().get(id, requestId);
    if (status !== 'confirmed') throw new Error('Control unconfirmed');
    return { id, run, requestId, status };
  }

  private edit(actor: Principal, hash: string, command: Extract<TeamCommand, { requestId: string }>) {
    const { action, requestId } = command;
    const me = actor.people.find(row => row.grantId === actor.grantId)!;
    const creating = action === 'create' || action === 'create-machine';
    const id = creating ? requestId : command.id;
    const receipt = { id, requestId };
    const prior = this.db.prepare('SELECT 1 FROM work_rooms WHERE id=?').get(id);
    if (prior) this.room(id, actor);
    if (!this.operations.receipt(requestId, digest([this.scope, me.grantId, command]))) return receipt;
    const room: Room = creating ? { id, title: command.title, owner: me, driver: me, members: [me], version: 0,
      machine: action === 'create-machine' || undefined } : this.room(id, actor);
    if (creating && (prior || me.scope !== 'run' || Number(this.db.prepare('SELECT COUNT(*) FROM work_rooms').pluck().get()) >= 100)) deny();
    if (action === 'create-machine' && (!this.machineAccess(me) || !this.config.execution)) deny();
    if (!creating && command.version !== room.version) deny();
    if (room.version >= 999 && !['stop', 'dequeue', 'unshare', 'restrict', 'remove-peer', 'hide-patch', 'release-machine'].includes(action)) deny();
    const job = this.job(room.last);
    const driver = me.grantId === room.driver.grantId;
    const owner = me.grantId === room.owner.grantId;
    const recipient = 'userId' in command ? actor.people.find(row => row.userId === command.userId) : undefined;
    const currentGrants = new Set(actor.people.map(member => member.grantId));
    for (const member of room.members) {
      if (currentGrants.has(member.grantId)) continue;
      clearControls(room, member.grantId);
      if (room.last) this.peers.revoke(room.last, member.grantId);
    }
    room.members = room.members.filter(member => currentGrants.has(member.grantId));
    room.invited = room.invited?.filter(grant => currentGrants.has(grant));
    if (room.offer && !room.members.some(member => member.grantId === room.offer?.to.grantId)) delete room.offer;
    this.db.prepare('DELETE FROM work_views WHERE room=? AND member NOT IN (SELECT value FROM json_each(?))')
      .run(id, JSON.stringify(room.members.map(member => member.grantId)));
    if (action === 'set-controls' || action === 'collaborate' || action === 'restrict' || action === 'invite-peer' || action === 'remove-peer') {
      if (!driver || !recipient || recipient.grantId === me.grantId || !room.members.some(row => row.grantId === recipient.grantId)
        || command.run !== room.last) return deny();
      const other = recipient.grantId;
      if (action === 'remove-peer') {
        if (!room.invited?.includes(other)) deny();
        room.invited = room.invited?.filter(grant => grant !== other);
        this.peers.revoke(command.run, other);
      } else if (action === 'restrict') {
        if (!permissions(room, other).length) deny();
        clearControls(room, other);
      } else {
        this.liveRoom(id, command.run, actor);
        if (recipient.scope !== 'run' || (room.machine && !this.machineAccess(recipient))) deny();
        if (action === 'invite-peer') {
          if (!room.machine || !this.config.peerLimit || this.peers.draining(command.run) || room.invited?.includes(other)) deny();
          (room.invited ??= []).push(other);
        } else {
          if (action === 'collaborate' && permissions(room, other).length) deny();
          clearControls(room, other);
          (room.controls ??= {})[other] = command.action === 'set-controls' ? command.controls : [...liveControls];
        }
      }
    } else if (action === 'publish-patch' || action === 'hide-patch') {
      if (command.run !== room.last) deny();
      const author = job?.team?.grant === me.grantId;
      if (action === 'publish-patch') {
        if (!author || room.published || job?.phase !== 'succeeded' || !job.patchSha256) deny();
        this.operations.patch(command.run, room.id, this.scope, 0);
        room.published = command.run;
      } else {
        if ((!owner && !author) || room.published !== command.run) deny();
        delete room.published;
      }
    } else if (action === 'share' || action === 'unshare' || (action === 'create' && command.userId !== undefined)) {
      if (!owner || !recipient || recipient.userId === me.userId || recipient.grantId === me.grantId) return deny();
      const included = room.members.some(row => row.grantId === recipient.grantId);
      delete room.published;
      if (action !== 'unshare') {
        if (included) deny();
        room.members.push(recipient);
      } else {
        if (!included || room.driver.grantId === recipient.grantId) deny();
        room.members = room.members.filter(row => row.grantId !== recipient.grantId);
        clearControls(room, recipient.grantId);
        room.invited = room.invited?.filter(grant => grant !== recipient.grantId);
        if (room.last) this.peers.revoke(room.last, recipient.grantId);
        this.pendingViews.delete(`${id}:${recipient.grantId}`);
        this.db.prepare('DELETE FROM work_views WHERE room=? AND member=?').run(id, recipient.grantId);
        if (room.offer?.to.grantId === recipient.grantId) delete room.offer;
      }
    } else if (action === 'release-machine') {
      if (!room.machine || room.retired || !driver || !this.machineAccess(me) || room.queued || !terminal(job)
        || (room.offer && room.offer.expires > Date.now()) || this.machine(room).run !== command.run) deny();
      this.operations.release(command.run, id, this.scope);
      room.retired = true;
    } else if (action === 'offer' || action === 'offer-machine') {
      if (!driver || room.queued || !terminal(job) || !recipient || recipient.scope !== 'run' || recipient.grantId === me.grantId
        || !room.members.some(row => row.grantId === recipient.grantId)) return deny();
      if (!!room.machine !== (action === 'offer-machine') || (room.machine && (!this.machineAccess(me) || !this.machineAccess(recipient)
        || room.retired || !this.config.execution || !this.machine(room).resumable))) deny();
      room.offer = { to: recipient, expires: Date.now() + 300000 };
    } else if (action === 'accept' || action === 'accept-machine') {
      if (!room.offer || room.offer.to.grantId !== me.grantId || room.offer.expires <= Date.now() || !terminal(job)
        || !actor.people.some(row => row.grantId === room.driver.grantId)) deny();
      if (!!room.machine !== (action === 'accept-machine') || (room.machine && (!this.machineAccess(me) || !this.machineAccess(room.driver)
        || room.retired || !this.config.execution || !this.machine(room).resumable))) deny();
      room.driver = me;
      delete room.offer;
    } else if (action === 'withdraw') {
      if (!driver || !room.offer) deny();
      delete room.offer;
    } else if (action === 'send' || action === 'queue' || action === 'run-machine' || action === 'queue-machine') {
      if (!driver || !this.config.execution || (room.offer && room.offer.expires > Date.now())) deny();
      if (!!room.machine !== (action === 'run-machine' || action === 'queue-machine') || room.retired || (room.machine && !this.machineAccess(me))) deny();
      const auth = { room: id, scope: this.scope, actor: me.userId, grant: me.grantId, hash, expires: actor.expires, machine: room.machine };
      if (action === 'queue' || action === 'queue-machine') {
        if (!job || !['queued', 'assigned', 'running', 'waiting'].includes(job.phase)) deny();
        const next = { id: requestId, text: command.text, auth };
        if (room.queued) {
          if ((room.backlog?.length ?? 0) >= 7) deny();
          (room.backlog ??= []).push(next);
        } else room.queued = next;
      } else {
        if (room.queued) deny();
        this.start(room, requestId, command.text, auth);
      }
      delete room.offer;
    } else if (action === 'dequeue') {
      if (!driver || !room.queued) deny();
      room.queued = room.backlog?.shift();
    } else if (action === 'stop') {
      if (!driver || !job || !['queued', 'assigned', 'running', 'waiting'].includes(job.phase)) return deny();
      this.operations.stop(job.id);
      this.peers.revoke(job.id);
      delete room.queued;
      delete room.backlog;
    }
    room.version++;
    this.db.prepare('INSERT INTO work_rooms VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(id, this.scope, JSON.stringify(room));
    this.db.prepare('INSERT INTO work_events VALUES(?,?,?,?,?,?,?,?)').run(id, room.version, me.userId, action, Date.now(),
      command.action === 'set-controls' ? command.controls.join(',') : 'text' in command ? command.text ?? null : null, recipient?.userId ?? null, action === 'send' || action === 'run-machine' ? requestId : 'run' in command ? command.run : null);
    // One index row per accepted edit, in the same transaction and under
    // the existing 100,000-receipt ceiling. No message content is retained here.
    this.db.prepare('INSERT INTO work_edit_receipts VALUES(?,?,?)').run(requestId, id, me.grantId);
    return receipt;
  }

  private start(room: Room, requestId: string, text: string, auth: TeamJob) {
    const job = this.job(room.last);
    if (!terminal(job)) deny();
    if (room.machine) {
      const machine = this.machine(room);
      if (room.retired || (machine.state !== 'empty' && !machine.resumable && !(machine.warmUntil && machine.warmUntil > Date.now()))) deny();
      room.base = machine.run;
    } else if (job?.phase === 'succeeded') {
      if (!job.patchSha256) deny();
      room.base = job.id;
    }
    this.charge(auth.actor);
    this.operations.start(requestId, text, auth, room.base);
    delete room.published;
    delete room.collaborators;
    delete room.controls;
    delete room.invited;
    room.last = requestId;
  }

  private charge(actor: string) {
    this.db.prepare('DELETE FROM work_usage WHERE day<?').run(day());
    if (!this.db.prepare(`INSERT INTO work_usage VALUES(?,?,?,1) ON CONFLICT(scope,actor,day) DO UPDATE SET used=used+1 WHERE used<?`)
      .run(this.scope, actor, day(), this.config.dailyLimit).changes) deny();
  }

  async drain() {
    const pending = this.db.prepare(`SELECT body FROM work_rooms WHERE scope=? AND json_extract(body,'$.queued') IS NOT NULL LIMIT 100`)
      .pluck().all(this.scope) as string[];
    for (const body of pending) {
      const room: Room = JSON.parse(body);
      const job = this.job(room.last);
      if (!terminal(job) && job?.phase !== 'expired') continue;
      const queued = room.queued!;
      const allowed = job?.phase === 'succeeded' && await this.valid(queued.auth);
      this.db.transaction(() => {
        if (!this.db.prepare('SELECT 1 FROM work_rooms WHERE id=? AND body=?').get(room.id, body)) return;
        let started = false;
        if (allowed) {
          try {
            this.db.transaction(() => this.start(room, queued.id, queued.text, queued.auth))();
            started = true;
          } catch (error) { if (!(error instanceof AdmissionRefused)) throw error; }
        }
        room.queued = started ? room.backlog?.shift() : undefined;
        if (!started) delete room.backlog;
        room.version++;
        this.db.prepare('UPDATE work_rooms SET body=? WHERE id=?').run(JSON.stringify(room), room.id);
        this.db.prepare('INSERT INTO work_events VALUES(?,?,?,?,?,?,?,?)').run(room.id, room.version, queued.auth.actor,
          started ? 'dispatched' : 'dropped', Date.now(), null, null, started ? queued.id : null);
      })();
    }
  }
}
