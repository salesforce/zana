import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { LaunchProfileId, CreateTerminalRequest } from '@zana-ai/zcc-domain/product';
import { atomicDurableWrite, readRawFile } from '../harness-routing/storage.js';

export type { CreateTerminalRequest };

export interface RestoreCapability {
  id: string;
  request: CreateTerminalRequest;
  sessionId?: string;
  sessionProfile?: LaunchProfileId;
  sessionTitle?: string;
  remoteTmuxId?: string;
  /** Retained squad worktree owned by this terminal until PtyManager confirms exit. */
  followUpExecutionId?: string;
  createdAt: number;
  exitedAt?: number;
  /** Kept on purpose by CLI-friendly mode (#852): survives the global soft cap; trimmed per Project instead. */
  kept?: boolean;
  /** Epoch ms of the quit that found this agent open (#855). One-shot per quit; ignored after OPEN_AT_QUIT_TTL_MS. */
  openAtQuit?: number;
  /** Permission posture this agent launched under (#855). A relaunch is skipped when the current one is broader. */
  permissionIntent?: LaunchPermissionIntent;
}

/** Normalised permission/sandbox intent of one launch, compared before an unattended relaunch. */
export interface LaunchPermissionIntent {
  permissionMode: string;
  codexSandbox: string;
  codexApproval: string;
  /** Bypass-style flag, profile or value present (skip-permissions, full-access sandbox, never-ask approval). */
  dangerous: boolean;
}

/** An open-at-quit marker older than this is stale: ignored and cleared. */
export const OPEN_AT_QUIT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface ExitedSessionIdentity {
  projectId: string;
  profile: LaunchProfileId;
  sessionId: string;
}

interface RestoreCapabilityFile {
  version: 1;
  entries: RestoreCapability[];
}

export function createRestoreCapabilityStore(opts: { filePath: string; maxEntries?: number }) {
  const maxEntries = opts.maxEntries ?? 200;
  // Entries carrying a follow-up claim or a live session may exceed the soft cap
  // up to this bound; past it the oldest protected entries are dropped as a last resort.
  const hardMaxEntries = maxEntries * 2;
  const reservations = new Map<string, string>();
  // Per-process: ids whose open-at-quit marker is awaiting a relaunch decision (set by the lister).
  const pending = new Set<string>();

  // A marker written by the last quit protects its entry from trimming and eviction until the lister decides
  // (which happens after startup trims have already run) or the marker expires.
  const holdsMarker = (entry: RestoreCapability, now = Date.now()): boolean =>
    entry.openAtQuit != null && (pending.has(entry.id) || now - entry.openAtQuit <= OPEN_AT_QUIT_TTL_MS);
  const isPending = (entry: RestoreCapability): boolean => holdsMarker(entry);

  const isProtected = (entry: RestoreCapability): boolean =>
    !!entry.followUpExecutionId || entry.kept === true || isPending(entry) || (!!entry.sessionId && entry.exitedAt == null);

  /** Oldest-first eviction that prefers exited, then unprotected, entries; order is preserved. */
  function evict(entries: RestoreCapability[]): RestoreCapability[] {
    let excess = entries.length - maxEntries;
    if (excess <= 0) return entries;
    const dropped = new Set<RestoreCapability>();
    const take = (predicate: (entry: RestoreCapability) => boolean, limit: number) => {
      for (const entry of entries) {
        if (limit <= 0) return;
        if (dropped.has(entry) || !predicate(entry)) continue;
        dropped.add(entry);
        limit -= 1;
        excess -= 1;
      }
    };
    take((entry) => !isProtected(entry) && entry.exitedAt != null, excess);
    take((entry) => !isProtected(entry), excess);
    // Everything left is protected: tolerate overflow up to the hard bound.
    const overflow = entries.length - dropped.size - hardMaxEntries;
    if (overflow > 0) {
      take(() => true, overflow);
      console.warn(`[RestoreCapabilityStore] dropped ${overflow} protected restore capabilities beyond hard bound ${hardMaxEntries}`);
    } else if (entries.length - dropped.size > maxEntries) {
      console.warn(`[RestoreCapabilityStore] retaining ${entries.length - dropped.size} restore capabilities (cap ${maxEntries}); remaining entries hold live sessions or follow-up claims`);
    }
    return entries.filter((entry) => !dropped.has(entry));
  }

  function read(): RestoreCapabilityFile {
    const bytes = readRawFile(opts.filePath);
    if (!bytes) return { version: 1, entries: [] };
    try {
      const value = JSON.parse(bytes.toString('utf8')) as RestoreCapabilityFile;
      if (value.version !== 1 || !Array.isArray(value.entries)) throw new Error('invalid shape');
      return value;
    } catch (error) {
      throw new Error(`corrupt restore capability store: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function write(state: RestoreCapabilityFile): void {
    mkdirSync(dirname(opts.filePath), { recursive: true });
    state.entries = evict(state.entries);
    atomicDurableWrite(opts.filePath, Buffer.from(JSON.stringify(state)));
  }

  function put(entry: RestoreCapability): void {
    if (reservations.has(entry.id)) return;
    const state = read();
    state.entries = state.entries.filter((candidate) => candidate.id !== entry.id);
    state.entries.push(structuredClone(entry));
    write(state);
  }

  function reserve(id: string): { capability: RestoreCapability; reservationId: string } | undefined {
    if (!id) return undefined;
    if (reservations.has(id)) return undefined;
    const state = read();
    const entry = state.entries.find((candidate) => candidate.id === id);
    if (!entry) return undefined;
    const reservationId = randomUUID();
    reservations.set(id, reservationId);
    return { capability: structuredClone(entry), reservationId };
  }

  function consume(id: string, reservationId: string): boolean {
    if (reservations.get(id) !== reservationId) return false;
    const state = read();
    const entries = state.entries.filter((entry) => entry.id !== id);
    if (entries.length === state.entries.length) {
      reservations.delete(id);
      return false;
    }
    write({ ...state, entries });
    reservations.delete(id);
    return true;
  }

  function release(id: string, reservationId: string): boolean {
    if (reservations.get(id) !== reservationId) return false;
    reservations.delete(id);
    return true;
  }

  function remove(id: string): void {
    reservations.delete(id);
    const state = read();
    const entries = state.entries.filter((entry) => entry.id !== id);
    if (entries.length === state.entries.length) return;
    write({ ...state, entries });
  }

  function removeSession(sessionId: string): boolean {
    const state = read();
    const removedIds = state.entries
      .filter((entry) => entry.sessionId === sessionId)
      .map((entry) => entry.id);
    if (removedIds.length === 0) return false;
    for (const id of removedIds) reservations.delete(id);
    write({ ...state, entries: state.entries.filter((entry) => entry.sessionId !== sessionId) });
    return true;
  }

  function get(id: string): RestoreCapability | undefined {
    const entry = read().entries.find((candidate) => candidate.id === id);
    return entry ? structuredClone(entry) : undefined;
  }

  function list(): RestoreCapability[] {
    return structuredClone(read().entries);
  }

  function findSession(sessionId: string): RestoreCapability | undefined {
    const entry = read().entries.find((candidate) => candidate.sessionId === sessionId);
    return entry ? structuredClone(entry) : undefined;
  }

  /** Marker, kept flag and exit time land in one write, so trimming can never see a half-marked entry. */
  function markExited(sessionId: string, exitedAt: number, opts: { kept?: boolean; openAtQuit?: number } = {}): void {
    const state = read();
    const entry = state.entries.find((candidate) => candidate.sessionId === sessionId);
    if (!entry) return;
    entry.exitedAt = exitedAt;
    if (opts.kept) entry.kept = true;
    if (opts.openAtQuit != null) {
      entry.openAtQuit = opts.openAtQuit;
      pending.add(entry.id);
    }
    write(state);
  }

  /** Clears one marker; false when the entry is absent or unmarked. */
  function clearOpenAtQuit(id: string): boolean {
    pending.delete(id);
    const state = read();
    const entry = state.entries.find((candidate) => candidate.id === id);
    if (!entry || entry.openAtQuit == null) return false;
    delete entry.openAtQuit;
    write(state);
    return true;
  }

  /** A new quit clears every earlier marker (one-shot per quit). Returns how many were cleared. */
  function clearAllOpenAtQuit(): number {
    pending.clear();
    const state = read();
    let cleared = 0;
    for (const entry of state.entries) {
      if (entry.openAtQuit == null) continue;
      delete entry.openAtQuit;
      cleared += 1;
    }
    if (cleared > 0) write(state);
    return cleared;
  }

  /** Live markers, oldest quit first. Expired markers are dropped in the same single write. */
  function listOpenAtQuit(now: number = Date.now()): RestoreCapability[] {
    const state = read();
    let expired = 0;
    for (const entry of state.entries) {
      if (entry.openAtQuit == null || now - entry.openAtQuit <= OPEN_AT_QUIT_TTL_MS) continue;
      delete entry.openAtQuit;
      pending.delete(entry.id);
      expired += 1;
    }
    if (expired > 0) write(state);
    return structuredClone(state.entries.filter((entry) => entry.openAtQuit != null))
      .sort((a, b) => a.openAtQuit! - b.openAtQuit! || a.createdAt - b.createdAt);
  }

  /** Per-process pending set: entries exempt from retention trimming and soft-cap eviction while awaiting relaunch. */
  const pendingOpenAtQuit = {
    add: (id: string): void => { pending.add(id); },
    remove: (id: string): void => { pending.delete(id); },
    has: (id: string): boolean => pending.has(id)
  };

  function findExitedSession(identity: ExitedSessionIdentity): RestoreCapability | undefined {
    const entry = read().entries.find((candidate) =>
      candidate.sessionId === identity.sessionId &&
      candidate.request.projectId === identity.projectId &&
      candidate.sessionProfile === identity.profile &&
      candidate.exitedAt != null &&
      !!candidate.remoteTmuxId
    );
    return entry ? structuredClone(entry) : undefined;
  }

  /** True while the entry's open-at-quit marker is live (pending or unexpired): retention must not trim it. */
  const holdsOpenAtQuit = (id: string, now?: number): boolean => {
    const entry = read().entries.find((candidate) => candidate.id === id);
    return !!entry && holdsMarker(entry, now);
  };

  return { holdsOpenAtQuit, put, reserve, consume, release, remove, removeSession, get, list, findSession, markExited, findExitedSession, clearOpenAtQuit, clearAllOpenAtQuit, listOpenAtQuit, pendingOpenAtQuit };
}
