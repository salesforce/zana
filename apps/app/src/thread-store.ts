import { create } from 'zustand';
import { shallow } from 'zustand/vanilla/shallow';
import { subscribeProductReconnect } from './lib/product-ws.js';
import { product } from './lib/product-client.js';
import type { ThreadActivityState } from '@zana-ai/zcc-domain/thread-runtime';
import type { ThreadPermissionPolicyView } from '@zana-ai/zcc-server-contract';
import { mergePermissionPolicy } from './lib/thread-permission-policy.js';
import { getRemovalStamp, markThreadsLive, markThreadsRemoved } from './lib/removed-routes.js';

export interface ThreadLaunchParent {
  id: string;
  projectId: string;
  title: string | null;
}

export interface ThreadListItem {
  id: string;
  projectId: string;
  hostId: string;
  environmentId: string | null;
  providerId: string;
  status: string;
  title: string | null;
  createdAt: number;
  cwd: string | null;
  branchName: string | null;
  isWorktree: boolean;
  archivedAt?: number | null;
  /** Hidden threads (side-panel assistants, side-chat forks) never join the roster. */
  visibility?: 'visible' | 'hidden';
  parentThreadId?: string | null;
  launchParent?: ThreadLaunchParent | null;
  /** Creating plugin/host origin; Modern squad members carry the host-reserved squad origin. */
  originPluginId?: string | null;
  hasPendingInteraction?: boolean;
  hasPendingPeerReview?: boolean;
  lastReadSeq?: number | null;
  maxSeq?: number;
  updatedAt?: number;
  pinnedAt?: number | null;
  pinOrder?: number | null;
  activity?: ThreadActivityState;
  runtime?: { displayStatus: string; hostReconnectGraceExpiresAt: number | null };
  /** Requested vs applied permission policy; null/absent until acknowledged (zana#772). Merged by revision. */
  permissionPolicy?: ThreadPermissionPolicyView | null;
}

interface ThreadStore {
  threads: ThreadListItem[];
  loading: boolean;
  /** A successful snapshot seeds every consumer in this window, including an empty roster. */
  hydrated: boolean;
  load(intent?: 'initial' | 'refresh'): Promise<void>;
  upsert(thread: ThreadListItem): void;
  /** Apply a policy view from a settings response; an older revision is ignored. */
  applyPermissionPolicy(threadId: string, view: ThreadPermissionPolicyView | null): void;
  remove(id: string): void;
}

function isThreadListItem(value: unknown): value is ThreadListItem {
  return Boolean(value && typeof value === 'object' && 'id' in value && typeof (value as { id: unknown }).id === 'string');
}

type ThreadArchivedListener = (threadId: string) => void;
const archivedListeners = new Set<ThreadArchivedListener>();

/**
 * Fires when a roster thread turns archived (here or from another client).
 * Opening an already-archived thread never fires: it was not in the roster.
 */
export function onThreadArchived(listener: ThreadArchivedListener): () => void {
  archivedListeners.add(listener);
  return () => {
    archivedListeners.delete(listener);
  };
}

let subscribed = false;
let loadGeneration = 0;
// A new or archived thread may move another thread across the server's
// visible-roster boundary. The next mount must refill that window.
let membershipRevision = 0;
const pendingSequences = new Map<string, number>();
let sequenceTimer: ReturnType<typeof setTimeout> | undefined;

function ensureThreadUpdates(): void {
  if (subscribed) return;
  subscribed = true;
  subscribeProductReconnect(() => useThreads.getState().load());
  product.threads.onUpdated((payload) => {
    if (isThreadListItem(payload)) {
      useThreads.getState().upsert(payload);
      return;
    }
    void useThreads.getState().load();
  });
  product.threads.onEvent((payload) => {
    if (!payload || typeof payload !== 'object') return;
    const threadId = 'threadId' in payload && typeof payload.threadId === 'string'
      ? payload.threadId
      : null;
    const sequence = 'sequence' in payload && typeof payload.sequence === 'number'
      ? payload.sequence
      : null;
    if (!threadId || sequence == null || !Number.isSafeInteger(sequence) || sequence <= 0) return;
    pendingSequences.set(threadId, Math.max(sequence, pendingSequences.get(threadId) ?? 0));
    sequenceTimer ??= setTimeout(() => {
      sequenceTimer = undefined;
      const state = useThreads.getState();
      const threads = applyThreadEventSequences(state.threads, pendingSequences);
      pendingSequences.clear();
      if (threads !== state.threads) useThreads.setState({ threads });
    }, 100);
  });
}

function withoutArchived(threads: ThreadListItem[]): ThreadListItem[] {
  return threads.filter((row) => !row.archivedAt);
}

/** An older-revision view never replaces a newer one, wherever it arrives from. */
function policyField(thread: ThreadListItem, previous?: ThreadListItem): Pick<ThreadListItem, 'permissionPolicy'> | Record<string, never> {
  if (thread.permissionPolicy === undefined && previous?.permissionPolicy === undefined) return {};
  return { permissionPolicy: mergePermissionPolicy(previous?.permissionPolicy, thread.permissionPolicy) };
}

function withUnreadFields(thread: ThreadListItem, previous?: ThreadListItem): ThreadListItem {
  return {
    ...previous,
    ...thread,
    ...policyField(thread, previous),
    lastReadSeq: thread.lastReadSeq !== undefined ? thread.lastReadSeq : previous?.lastReadSeq ?? null,
    maxSeq: typeof thread.maxSeq === 'number' ? thread.maxSeq : previous?.maxSeq ?? 0,
    updatedAt: thread.updatedAt ?? previous?.updatedAt ?? thread.createdAt
  };
}

/** Patch an existing row in place so opening a thread does not reshuffle the rail. */
export function mergeThreadRoster(
  threads: ThreadListItem[],
  thread: ThreadListItem
): ThreadListItem[] {
  // `threads:updated` is broadcast for every thread, so an update is the only
  // place a hidden thread could slip into the list the initial load excludes.
  // Hidden children (side-chat forks) stay: their parent shows their pending
  // questions as banners.
  if (thread.archivedAt || (thread.visibility === 'hidden' && !thread.parentThreadId)) {
    return threads.some(row => row.id === thread.id) ? threads.filter((row) => row.id !== thread.id) : threads;
  }
  const index = threads.findIndex((row) => row.id === thread.id);
  if (index < 0) return [withUnreadFields(thread), ...threads];
  const previous = threads[index]!;
  const merged = withUnreadFields(thread, previous);
  if (shallow({ ...previous, activity: undefined, runtime: undefined, launchParent: undefined },
    { ...merged, activity: undefined, runtime: undefined, launchParent: undefined })
    && shallow(previous.activity, merged.activity) && shallow(previous.runtime, merged.runtime)
    && shallow(previous.launchParent, merged.launchParent)) return threads;
  const next = threads.slice();
  next[index] = merged;
  return next;
}

/** Apply one event burst against the latest metadata with one roster scan/write. */
export function applyThreadEventSequences(
  threads: ThreadListItem[], sequences: ReadonlyMap<string, number>, now = Date.now()
): ThreadListItem[] {
  let changed = false;
  const next = threads.map(row => {
    const sequence = sequences.get(row.id);
    if (sequence === undefined || (row.maxSeq ?? 0) >= sequence) return row;
    changed = true;
    return { ...row, maxSeq: sequence, updatedAt: now };
  });
  return changed ? next : threads;
}

export function applyThreadEventSequence(
  threads: ThreadListItem[],
  threadId: string,
  sequence: number,
  now = Date.now()
): ThreadListItem[] {
  const current = threads.find((row) => row.id === threadId);
  if (!current || (current.maxSeq ?? 0) >= sequence) return threads;
  return mergeThreadRoster(threads, { ...current, maxSeq: sequence, updatedAt: now });
}

export function pendingChildThreads(
  threads: readonly ThreadListItem[],
  parentThreadId: string
): ThreadListItem[] {
  return threads.filter((row) => row.parentThreadId === parentThreadId && row.hasPendingInteraction);
}

/** Keep changes observed while a list request was in flight over its snapshot. */
function reconcileLoadedRoster(listed: ThreadListItem[], before: ThreadListItem[], current: ThreadListItem[]): ThreadListItem[] {
  if (current === before) return listed;
  const initial = new Map(before.map(thread => [thread.id, thread]));
  const latest = new Map(current.map(thread => [thread.id, thread]));
  const listedIds = new Set(listed.map(thread => thread.id));
  const added = current.filter(thread => !initial.has(thread.id) && !listedIds.has(thread.id));
  return [...added, ...listed.flatMap(thread => {
    const previous = initial.get(thread.id);
    const live = latest.get(thread.id);
    if (previous && !live) return [];
    if (!live || live === previous) return [thread];
    const changes = Object.fromEntries(Object.entries(live).filter(([key, value]) =>
      value !== previous?.[key as keyof ThreadListItem]));
    const merged = { ...thread, ...changes };
    if (merged.permissionPolicy !== undefined || thread.permissionPolicy !== undefined) {
      merged.permissionPolicy = mergePermissionPolicy(thread.permissionPolicy, live.permissionPolicy);
    }
    return [merged];
  })];
}

export const useThreads = create<ThreadStore>((set, get) => ({
  threads: [],
  loading: false,
  hydrated: false,
  async load(intent = 'refresh') {
    // Mounts share the live store. Reconnects and explicit mutations still need
    // a fresh snapshot, even if an earlier request is outstanding.
    if (intent === 'initial' && (get().hydrated || get().loading)) return;
    ensureThreadUpdates();
    const generation = ++loadGeneration;
    const revision = membershipRevision;
    const before = get().threads;
    const listedSince = getRemovalStamp();
    set({ loading: true });
    try {
      const listed = withoutArchived(await product.threads.list());
      if (generation !== loadGeneration) return;
      // `remove` doesn't invalidate this request: a thread archived while it
      // was in flight must stay removed even if the stale response lists it.
      markThreadsLive(listed.map((row) => row.id), listedSince);
      set({ threads: reconcileLoadedRoster(listed, before, get().threads), loading: false, hydrated: membershipRevision === revision });
    } catch {
      if (generation === loadGeneration) set({ loading: false, hydrated: false });
    }
  },
  upsert(thread) {
    ensureThreadUpdates();
    const current = get().threads;
    const threads = mergeThreadRoster(current, thread);
    if (threads.length !== current.length) {
      membershipRevision++;
      set({ threads, hydrated: false });
    } else if (threads !== current) set({ threads });
    // Archived: its route is dead for every remembered return path. A hidden
    // thread still opens by route (plugin panels), so it stays live.
    if (thread.archivedAt) markThreadsRemoved([thread.id]);
    else markThreadsLive([thread.id]);
    if (thread.archivedAt && current.some((row) => row.id === thread.id && !row.archivedAt)) {
      for (const listener of [...archivedListeners]) listener(thread.id);
    }
  },
  applyPermissionPolicy(threadId, view) {
    const current = get().threads;
    const index = current.findIndex((row) => row.id === threadId);
    if (index < 0) return;
    const row = current[index]!;
    // mergePermissionPolicy lets a settled response (or explicit null) clear a held `applying` view,
    // even at a lower revision, and ignores stale older views otherwise.
    if (!view && row.permissionPolicy?.status !== 'applying') return;
    const next = mergePermissionPolicy(row.permissionPolicy, view);
    if (next === row.permissionPolicy) return;
    const threads = current.slice();
    threads[index] = { ...row, permissionPolicy: next };
    set({ threads });
  },
  remove(id) {
    markThreadsRemoved([id]);
    membershipRevision++;
    set({ threads: get().threads.filter((row) => row.id !== id), hydrated: false });
  }
}));
