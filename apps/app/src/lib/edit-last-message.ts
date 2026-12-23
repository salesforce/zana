import { useSyncExternalStore } from 'react';

/**
 * Ctrl+Up (Cmd+Up on macOS) in an empty composer edits the newest queued message, or, with an
 * empty queue, the last message the user sent. The composer only raises the request; the queue
 * card and the thread view each register a handler for the thread they own.
 */
export type EditLastKind = 'queue' | 'message';

type EditLastHandler = () => boolean;

const EDIT_LAST_ORDER: readonly EditLastKind[] = ['queue', 'message'];
const handlers = new Map<string, EditLastHandler>();

function handlerKey(kind: EditLastKind, threadId: string): string {
  return `${kind}:${threadId}`;
}

/** A handler returns true when it claimed the request (even if it only showed why it cannot edit). */
export function registerEditLastHandler(kind: EditLastKind, threadId: string, handler: EditLastHandler): () => void {
  const key = handlerKey(kind, threadId);
  handlers.set(key, handler);
  return () => {
    if (handlers.get(key) === handler) handlers.delete(key);
  };
}

export function requestEditLast(threadId: string): boolean {
  return EDIT_LAST_ORDER.some((kind) => handlers.get(handlerKey(kind, threadId))?.() === true);
}

export function isEditLastShortcut(
  event: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean },
  text: string,
  mac: boolean
): boolean {
  if (event.key !== 'ArrowUp' || event.altKey || event.shiftKey) return false;
  const primary = mac ? event.metaKey === true : event.ctrlKey === true;
  const other = mac ? event.ctrlKey === true : event.metaKey === true;
  return primary && !other && text.trim().length === 0;
}

/** A request nobody picked up (row not mounted) is dropped after this long instead of opening an editor later. */
const MESSAGE_EDIT_REQUEST_TTL_MS = 5000;

interface MessageEditRequest { threadId: string; rowId: string; at: number }

let pendingMessageEdit: MessageEditRequest | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function requestMessageEdit(threadId: string, rowId: string): void {
  pendingMessageEdit = { threadId, rowId, at: Date.now() };
  emit();
}

export function clearMessageEditRequest(threadId: string): void {
  if (pendingMessageEdit?.threadId !== threadId) return;
  pendingMessageEdit = null;
  emit();
}

export function consumeMessageEditRequest(threadId: string, rowId: string): boolean {
  if (pendingMessageEdit?.threadId !== threadId || pendingMessageEdit.rowId !== rowId) return false;
  const fresh = Date.now() - pendingMessageEdit.at <= MESSAGE_EDIT_REQUEST_TTL_MS;
  pendingMessageEdit = null;
  emit();
  return fresh;
}

export function useMessageEditRequested(threadId: string | undefined, rowId: string): boolean {
  const snapshot = () => pendingMessageEdit !== null && pendingMessageEdit.threadId === threadId && pendingMessageEdit.rowId === rowId;
  return useSyncExternalStore(subscribe, snapshot, () => false);
}

type EditLastRow = { kind: string; id: string; role?: string; turnRequest?: { kind: string; status: string } | null; children?: readonly EditLastRow[] | null };

export type EditLastMessageTarget =
  | { ok: true; rowId: string }
  | { ok: false; reason: string };

export const EDIT_LAST_NO_MESSAGE = 'There is no message to edit yet.';
export const EDIT_LAST_BUSY = 'The last message can be edited when the agent is idle. Queue a message to edit it from the queue.';
export const EDIT_LAST_NOT_EDITABLE = 'The last message cannot be edited.';

function lastUserRow(rows: readonly EditLastRow[]): EditLastRow | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind === 'conversation' && row.role === 'user') return row;
    const nested = row.kind === 'turn' && row.children ? lastUserRow(row.children) : null;
    if (nested) return nested;
  }
  return null;
}

export function resolveEditLastMessage(rows: readonly EditLastRow[], threadIdle: boolean): EditLastMessageTarget {
  const row = lastUserRow(rows);
  if (!row) return { ok: false, reason: EDIT_LAST_NO_MESSAGE };
  if (!threadIdle) return { ok: false, reason: EDIT_LAST_BUSY };
  if (row.turnRequest?.kind !== 'message' || row.turnRequest.status !== 'accepted') {
    return { ok: false, reason: EDIT_LAST_NOT_EDITABLE };
  }
  return { ok: true, rowId: row.id };
}
