import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  archiveConversationThread, createConversationThread, createDeferredThreadMessage, createEnvironment,
  getDeferredThreadMessage, listDeferredThreadMessages, markDeferredThreadMessageDispatching,
  markDeferredThreadMessageFailed, openDatabase, setConversationProviderThreadId, upsertHost, updateConversationThreadStatus, type ZccDatabase
} from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import { ThreadCreateError } from '../../http/thread-create.js';
import {
  DeferredPermissionPolicyWait, flushDeferredConversationMessages, flushHeldConversationSteers, retryDueConversationSends,
  sendDeferredConversationMessage
} from './conversation-deferred-messages.js';

let db: ZccDatabase;
let dir: string;
let threadId: string;
let otherThreadId: string;
let context: ProductHttpContext;
const payload = {
  kind: 'send', mode: 'queue-if-active',
  input: [{ type: 'text', text: 'selected', mentions: [] }, { type: 'image', url: 'attachment.png' }],
  execution: { model: 'test-model', reasoningLevel: 'high', permissionMode: 'full' }
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zcc-send-queued-'));
  db = openDatabase(join(dir, 'test.sqlite'));
  const host = upsertHost(db, { name: 'test', hostKeyHash: 'h'.repeat(64) });
  const environment = createEnvironment(db, { projectId: 'p', hostId: host.id, path: dir });
  const create = () => createConversationThread(db, {
    projectId: 'p', hostId: host.id, environmentId: environment.id, providerId: 'codex', status: 'idle'
  });
  threadId = create().id;
  otherThreadId = create().id;
  context = {
    db,
    pendingInteractions: { hasPendingThreadInteraction: () => false },
    hostHub: { connectedHostIds: () => [host.id] }
  } as unknown as ProductHttpContext;
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function queue(extra: Partial<Parameters<typeof createDeferredThreadMessage>[1]> = {}) {
  return createDeferredThreadMessage(db, { threadId, kind: 'send', payload: JSON.stringify(payload), ...extra });
}

describe('send one queued message', () => {
  it.each([false, true])('sends only the selected row (paused=%s), preserving its input and execution', async (paused) => {
    const first = queue({ paused, groupBoundaryId: 'same-group' });
    const selected = queue({ paused, groupBoundaryId: 'same-group', sendAfter: Date.now() + 60_000 });
    const last = queue({ paused, groupBoundaryId: 'same-group' });
    const deliver = vi.fn(async () => undefined);
    await sendDeferredConversationMessage(context, threadId, selected.id, deliver);
    expect(deliver).toHaveBeenCalledExactlyOnceWith(payload);
    expect(listDeferredThreadMessages(db, threadId)).toEqual([first, last]);
  });

  it.each(['unknown-thread', 'thread-archived', 'pending-interaction', 'host-offline'])('retains the message when blocked by %s', async (reason) => {
    const row = queue({ paused: true });
    let target = threadId;
    if (reason === 'unknown-thread') target = 'missing';
    if (reason === 'thread-archived') archiveConversationThread(db, threadId);
    if (reason === 'pending-interaction') context.pendingInteractions.hasPendingThreadInteraction = () => true;
    if (reason === 'host-offline') context.hostHub.connectedHostIds = () => [];
    const deliver = vi.fn();
    await expect(sendDeferredConversationMessage(context, target, row.id, deliver)).rejects.toBeInstanceOf(ThreadCreateError);
    expect(deliver).not.toHaveBeenCalled();
    expect(getDeferredThreadMessage(db, { threadId, id: row.id })).toEqual(row);
  });

  it('rejects missing and cross-thread message ids without claiming a foreign row', async () => {
    const row = queue({ threadId: otherThreadId });
    const deliver = vi.fn();
    for (const id of [row.id, 'missing']) {
      await expect(sendDeferredConversationMessage(context, threadId, id, deliver))
        .rejects.toMatchObject({ status: 404, code: 'unknown-queued-send' });
      expect(markDeferredThreadMessageDispatching(db, { threadId, id, retryFailed: true })).toBe(false);
    }
    expect(deliver).not.toHaveBeenCalled();
    expect(listDeferredThreadMessages(db, otherThreadId)).toEqual([row]);
  });

  it('claims once across simultaneous clicks and auto-drain', async () => {
    const row = queue();
    let finish!: () => void;
    const deliver = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const first = sendDeferredConversationMessage(context, threadId, row.id, deliver);
    await expect(sendDeferredConversationMessage(context, threadId, row.id, deliver))
      .rejects.toMatchObject({ status: 409, code: 'queued-send-dispatching' });
    expect(markDeferredThreadMessageDispatching(db, { threadId, id: row.id })).toBe(false);
    expect(deliver).toHaveBeenCalledTimes(1);
    finish();
    await first;
    expect(getDeferredThreadMessage(db, { threadId, id: row.id })).toBeNull();
  });

  it.each([new Error('offline'), new ThreadCreateError(409, 'stopping', 'Thread is stopping'), 'failure'])('preserves a failed send for explicit retry (%s)', async (error) => {
    const neighbor = queue();
    const row = queue();
    await expect(sendDeferredConversationMessage(context, threadId, row.id, async () => { throw error; }))
      .rejects.toBeInstanceOf(ThreadCreateError);
    expect(getDeferredThreadMessage(db, { threadId, id: row.id })).toMatchObject({
      status: 'failed', failureReason: error instanceof Error ? error.message : 'dispatch-failed'
    });
    expect(markDeferredThreadMessageDispatching(db, { threadId, id: row.id })).toBe(false);
    const deliver = vi.fn(async () => undefined);
    await sendDeferredConversationMessage(context, threadId, row.id, deliver);
    expect(deliver).toHaveBeenCalledExactlyOnceWith(payload);
    expect(listDeferredThreadMessages(db, threadId)).toEqual([neighbor]);
  });

  it('leaves malformed payloads visible as failed', async () => {
    const row = queue({ payload: '{' });
    const deliver = vi.fn();
    await expect(sendDeferredConversationMessage(context, threadId, row.id, deliver))
      .rejects.toMatchObject({ code: 'dispatch-failed' });
    expect(deliver).not.toHaveBeenCalled();
    expect(getDeferredThreadMessage(db, { threadId, id: row.id })?.status).toBe('failed');
  });

  it('keeps the ordinary queued-row claim working', () => {
    const row = queue();
    expect(markDeferredThreadMessageDispatching(db, { threadId, id: row.id })).toBe(true);
    markDeferredThreadMessageFailed(db, { threadId, id: row.id, reason: 'failed' });
    expect(markDeferredThreadMessageDispatching(db, { threadId, id: row.id })).toBe(false);
  });
});


describe('automatic queue recovery', () => {
  it('revives only due safe failures and deletes them after successful delivery', async () => {
    const row = queue();
    markDeferredThreadMessageFailed(db, { ...row, reason: 'busy', retryable: true, now: 1 });
    const deliver = vi.fn(async () => undefined);
    const flush = vi.fn(async id => { await flushDeferredConversationMessages(context, id, deliver); });
    await retryDueConversationSends(context, flush, 15000);
    expect(flush).not.toHaveBeenCalled();
    await retryDueConversationSends(context, flush, 15001);
    expect(deliver).toHaveBeenCalledOnce();
    expect(listDeferredThreadMessages(db, threadId)).toEqual([]);
  });
  it('rechecks the global concurrency cap between threads instead of stranding revived messages', async () => {
    for (let i = 0; i < 7; i++) createConversationThread(db, { projectId: 'p', hostId: context.hostHub.connectedHostIds()[0], providerId: 'codex', status: 'active' });
    const first = queue();
    const second = queue({ threadId: otherThreadId });
    for (const row of [first, second]) markDeferredThreadMessageFailed(db, { ...row, reason: 'busy', retryable: true, now: 1 });
    const flush = vi.fn(async id => { updateConversationThreadStatus(db, id, 'active'); });
    await retryDueConversationSends(context, flush, 20000);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(getDeferredThreadMessage(db, second)).toMatchObject({ status: 'failed', retryAt: 25000, failureCount: 1 });
  });
  it.each(['paused', 'active', 'archived', 'offline', 'interaction', 'scheduled'])('does not revive a %s thread queue', async reason => {
    const row = queue({ paused: reason === 'paused', sendAfter: reason === 'scheduled' ? 999999 : null });
    markDeferredThreadMessageFailed(db, { ...row, reason: 'busy', retryable: true, now: 1 });
    if (reason === 'active') updateConversationThreadStatus(db, threadId, 'active');
    if (reason === 'archived') archiveConversationThread(db, threadId);
    if (reason === 'offline') context.hostHub.connectedHostIds = () => [];
    if (reason === 'interaction') context.pendingInteractions.hasPendingThreadInteraction = () => true;
    const flush = vi.fn();
    await retryDueConversationSends(context, flush, 20000);
    expect(flush).not.toHaveBeenCalled();
    expect(getDeferredThreadMessage(db, row)?.status).toBe('failed');
  });
});


describe('permission change applying at delivery (G8/D9)', () => {
  const waiting = async () => { throw new DeferredPermissionPolicyWait(); };

  it('flush keeps every claimed message queued with its payload untouched and reports the delay', async () => {
    const first = queue({ groupBoundaryId: 'g' });
    const second = queue({ groupBoundaryId: 'g' });
    const result = await flushDeferredConversationMessages(context, threadId, waiting);
    expect(result).toEqual({ flushed: 0, delayed: 'permission-applying' });
    for (const row of [first, second]) {
      expect(getDeferredThreadMessage(db, { threadId, id: row.id })).toMatchObject({ status: 'queued', payload: row.payload, failureReason: null });
    }
    // The next drain after the change settles delivers it.
    const deliver = vi.fn(async () => undefined);
    expect(await flushDeferredConversationMessages(context, threadId, deliver)).toEqual({ flushed: 2 });
    expect(listDeferredThreadMessages(db, threadId)).toEqual([]);
  });

  it('forced flush keeps the message queued and answers 409 settings_applying', async () => {
    const row = queue();
    await expect(flushDeferredConversationMessages(context, threadId, waiting, { force: true }))
      .rejects.toMatchObject({ status: 409, code: 'settings_applying' });
    expect(getDeferredThreadMessage(db, { threadId, id: row.id })).toMatchObject({ status: 'queued', payload: row.payload });
  });

  it('Send now keeps the message queued (not failed) and answers 409 settings_applying', async () => {
    const row = queue();
    await expect(sendDeferredConversationMessage(context, threadId, row.id, waiting))
      .rejects.toMatchObject({ status: 409, code: 'settings_applying' });
    expect(getDeferredThreadMessage(db, { threadId, id: row.id })).toMatchObject({ status: 'queued', payload: row.payload, failureReason: null });
  });

  it('held steers stay queued as steers while applying', async () => {
    updateConversationThreadStatus(db, threadId, 'active');
    setConversationProviderThreadId(db, threadId, 'prov-1');
    const row = queue({ payload: JSON.stringify({ ...payload, mode: 'steer' }) });
    expect(await flushHeldConversationSteers(context, threadId, waiting)).toBe(0);
    expect(getDeferredThreadMessage(db, { threadId, id: row.id })).toMatchObject({ status: 'queued', payload: row.payload });
    const deliver = vi.fn(async () => undefined);
    expect(await flushHeldConversationSteers(context, threadId, deliver)).toBe(1);
    expect(deliver).toHaveBeenCalledOnce();
  });
});
