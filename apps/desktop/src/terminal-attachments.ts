import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { lstatSync, mkdirSync, rmdirSync, writeFileSync, chmodSync, unlinkSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { join, relative, isAbsolute, sep } from 'node:path';
import { isAgentProfile } from '@zana-ai/zcc-domain/launch-provider';
import type { Project, TerminalSession } from '@zana-ai/zcc-domain/product';
import type { PtyManager } from '@zana-ai/zcc-host-daemon/pty';

type TerminalBackend = Pick<PtyManager, 'getSession' | 'getBacklog' | 'write' | 'resize' | 'on' | 'off'>;

interface AttachmentOptions {
  ptys: TerminalBackend;
  localProjects(): Pick<Project, 'id' | 'path' | 'remote'>[];
  localHostId(): string | undefined;
  /** Tests use a fresh, owner-only root per run. */
  root?: string;
  idleMs?: number;
}

interface Lease {
  id: string;
  ownerId: number;
  projectId: string;
  sessionId: string;
  session: TerminalSession;
  dir: string;
  server: Server;
  handshaking: Set<Socket>;
  peer?: Socket;
  timer?: NodeJS.Timeout;
}

const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_FRAME_BYTES = 256 * 1024;
const MAX_ATTACHMENTS = 64;

function under(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 160;
}

function privateDirectory(path: string, uid: number): void {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o777) !== 0o700) {
    throw new Error('Native terminal attachment directory is unavailable');
  }
}

function parseFrame(line: string, ptys: TerminalBackend, sessionId: string): void {
  if (Buffer.byteLength(line) > MAX_FRAME_BYTES) throw new Error('Oversized terminal frame');
  const frame: unknown = JSON.parse(line);
  if (!frame || typeof frame !== 'object' || Object.keys(frame).length !== 1) throw new Error('Invalid terminal frame');
  if ('input' in frame && typeof frame.input === 'string') {
    ptys.write(sessionId, frame.input);
    return;
  }
  if ('size' in frame && Array.isArray(frame.size) && frame.size.length === 2) {
    const [cols, rows] = frame.size;
    if (Number.isInteger(cols) && cols >= 1 && cols <= 2000 && Number.isInteger(rows) && rows >= 1 && rows <= 1000) {
      ptys.resize(sessionId, cols, rows);
      return;
    }
  }
  throw new Error('Invalid terminal frame');
}

/** A display lease never owns the target process. Its native peer knows only this session's socket. */
export class TerminalAttachments {
  private readonly leases = new Map<string, Lease>();
  private readonly opening = new Map<string, { ownerId: number }>();
  private disposed = false;
  private readonly bySession = new Map<string, Lease>();

  constructor(private readonly options: AttachmentOptions) {
    options.ptys.on('data', this.onData);
    options.ptys.on('exit', this.onExit);
  }

  private liveAgent(projectId: string, sessionId: string): TerminalSession | null {
    const session = this.options.ptys.getSession(sessionId);
    if (!session || session.id !== sessionId || session.projectId !== projectId || session.status !== 'running'
      || !isAgentProfile(session.profile) || session.headless || session.scheduled || session.providerSignIn
      || session.remembered || session.remotePid || session.remoteTunnel || session.environment === 'runtime-host'
      || (session.hostId && session.hostId !== this.options.localHostId())) return null;
    return session;
  }

  async open(ownerId: number, projectId: unknown, sessionId: unknown, signal: AbortSignal): Promise<{ id: string }> {
    if (!process.getuid || !validId(projectId) || !validId(sessionId) || this.disposed) {
      throw new Error('Local terminal attachment is unavailable');
    }
    const project = this.options.localProjects().find(row => row.id === projectId && !row.remote);
    const session = this.liveAgent(projectId, sessionId);
    if (!project || !session) throw new Error('A running CLI Agent in this local project is required');

    const owner = this.opening.get(sessionId) ?? this.bySession.get(sessionId);
    if (owner && owner.ownerId !== ownerId) throw new Error('This agent is displayed in another window');
    if (!owner && this.leases.size + this.opening.size >= MAX_ATTACHMENTS) throw new Error('Too many open terminal attachments');
    const request = { ownerId };
    this.opening.set(sessionId, request);
    try {
      return await this.create(request, project, session, signal);
    } finally {
      if (this.opening.get(sessionId) === request) this.opening.delete(sessionId);
    }
  }

  private async create(request: { ownerId: number }, project: Pick<Project, 'id' | 'path'>, session: TerminalSession, signal: AbortSignal) {
    const { ownerId } = request;
    const projectId = project.id, sessionId = session.id;
    // Paths are exclusively from the registered project and its main-owned PTY/launch records.
    const [root, cwd, worktree] = await Promise.all([
      realpath(project.path), realpath(session.cwd), session.worktree ? realpath(session.worktree.path) : undefined
    ]);
    if (!under(root, cwd) && !(worktree && under(worktree, cwd))) throw new Error('Agent working directory is outside this project');
    if (this.disposed || signal.aborted || this.opening.get(sessionId) !== request || this.liveAgent(projectId, sessionId) !== session
      || !this.options.localProjects().some(row => row.id === projectId && row.path === project.path && !row.remote)) {
      throw new Error('Terminal attachment expired');
    }

    const existing = this.bySession.get(sessionId);
    if (existing) this.release(existing);

    const uid = process.getuid!();
    const base = this.options.root ?? '/tmp/zcc-pty-' + uid;
    privateDirectory(base, uid);
    const id = randomUUID();
    // Directory entries are discoverable by processes running as the owner. Never put
    // the bearer secret in their names or in the binding a plugin reads from disk.
    const dir = join(base, createHash('sha256').update(id).digest('hex').slice(0, 32));
    mkdirSync(dir, { mode: 0o700 });
    const server = createServer(peer => this.connect(lease, peer));
    const lease: Lease = { id, ownerId, sessionId, projectId, session, dir, server, handshaking: new Set() };
    this.leases.set(id, lease);
    this.bySession.set(sessionId, lease);
    try {
      writeFileSync(join(dir, 'binding.json'), JSON.stringify({ projectId, sessionId, cwd, title: session.title.slice(0, 256) }), { mode: 0o600, flag: 'wx' });
      const socketPath = join(dir, 'pty.sock');
      await new Promise<void>((resolve, reject) => {
        // Closing a lease while listen is pending must also settle the opening IPC request.
        server.once('close', () => reject(new Error('Terminal attachment expired')));
        server.once('error', reject);
        server.listen(socketPath, resolve);
      });
      if (!this.leases.has(id) || signal.aborted) throw new Error('Terminal attachment expired');
      chmodSync(socketPath, 0o600);
      server.on('error', () => this.release(lease));
      this.expireUnused(lease);
      return { id };
    } catch (err) {
      this.release(lease);
      throw err;
    }
  }

  private connect(lease: Lease, peer: Socket): void {
    peer.on('error', () => peer.destroy());
    if (lease.peer || lease.handshaking.size >= 4 || !this.leases.has(lease.id) || this.liveAgent(lease.projectId, lease.sessionId) !== lease.session) {
      peer.destroy();
      return;
    }
    lease.handshaking.add(peer);
    peer.setTimeout(3000, () => peer.destroy());
    peer.setEncoding('utf8');
    let pending = '';
    peer.on('data', chunk => {
      try {
        if (!this.leases.has(lease.id) || this.liveAgent(lease.projectId, lease.sessionId) !== lease.session) throw new Error('Agent has exited');
        pending += chunk;
        let end: number;
        while ((end = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          if (lease.peer === peer) parseFrame(line, this.options.ptys, lease.sessionId);
          else if (!this.authenticate(lease, peer, line)) throw new Error('Terminal attachment denied');
        }
        if (Buffer.byteLength(pending) > (lease.peer === peer ? MAX_FRAME_BYTES : 128)) throw new Error('Oversized terminal frame');
      } catch {
        peer.destroy();
      }
    });
    peer.once('close', () => {
      lease.handshaking.delete(peer);
      if (lease.peer !== peer) return;
      lease.peer = undefined;
      if (this.leases.has(lease.id)) this.expireUnused(lease);
    });
  }

  private authenticate(lease: Lease, peer: Socket, line: string): boolean {
    if (lease.peer || line.length > 128 || !this.leases.has(lease.id)) return false;
    const frame = JSON.parse(line);
    if (typeof frame?.attach !== 'string' || Object.keys(frame).length !== 1) return false;
    const supplied = Buffer.from(frame.attach);
    if (supplied.length !== lease.id.length || !timingSafeEqual(supplied, Buffer.from(lease.id))) return false;
    lease.handshaking.delete(peer);
    lease.peer = peer;
    peer.setTimeout(0);
    clearTimeout(lease.timer);
    this.onData(lease.sessionId, this.options.ptys.getBacklog(lease.sessionId));
    return true;
  }

  private expireUnused(lease: Lease): void {
    lease.timer = setTimeout(() => this.release(lease), this.options.idleMs ?? 60_000);
    lease.timer.unref();
  }

  private onData = (id: string, chunk: string): void => {
    const lease = this.bySession.get(id);
    const peer = lease?.peer;
    if (!peer || !chunk) return;
    if (this.liveAgent(lease.projectId, id) !== lease.session) { this.release(lease); return; }
    if (peer.writableLength + Buffer.byteLength(chunk) > MAX_OUTPUT_BYTES) peer.destroy();
    else peer.write(chunk);
  };

  private onExit = (id: string): void => {
    const lease = this.bySession.get(id);
    if (lease) this.release(lease);
  };

  close(ownerId: number, id: unknown): void {
    const lease = validId(id) ? this.leases.get(id) : undefined;
    if (lease?.ownerId === ownerId) this.release(lease);
  }

  closeWindow(ownerId: number): void {
    for (const [id, request] of this.opening) if (request.ownerId === ownerId) this.opening.delete(id);
    for (const lease of this.leases.values()) if (lease.ownerId === ownerId) this.release(lease);
  }

  private release(lease: Lease): void {
    if (!this.leases.delete(lease.id)) return;
    this.bySession.delete(lease.sessionId);
    clearTimeout(lease.timer);
    for (const pending of lease.handshaking) pending.destroy();
    lease.peer?.destroy();
    lease.server.close(); // Node removes its own Unix socket.
    try { unlinkSync(join(lease.dir, 'binding.json')); } catch { /* already absent */ }
    try { rmdirSync(lease.dir); } catch { /* never remove unexpected files */ }
  }

  dispose(): void {
    this.disposed = true;
    this.options.ptys.off('data', this.onData);
    this.options.ptys.off('exit', this.onExit);
    for (const lease of this.leases.values()) this.release(lease);
  }
}
