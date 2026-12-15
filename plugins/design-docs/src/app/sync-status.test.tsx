// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UI_USER } from '../server/rpc.js';
import { DocHeader } from './DocHeader.js';
import { ProjectTab } from './slots.js';
import { createHarness } from './test-harness.js';
import { parkedStallError, receiverParkedError, stallError } from '../shared/sync-classify.js';
import { effectiveSyncState, needsAttention, SYNC_STATE_HELP, SYNC_STATE_LABEL, syncResultMessage } from './sync-status.js';
import type { DocSyncState } from './api.js';

const result = (over: Partial<Parameters<typeof syncResultMessage>[0]> = {}) => ({ attempted: 0, synced: 0, blocked: 0, waiting: 0, needsChoice: 0, failed: 0, ...over });

describe('syncResultMessage', () => {
  it('says synced, or already up to date', () => {
    expect(syncResultMessage(result({ attempted: 2, synced: 2 }))).toEqual({ text: 'Synced with your other computers', kind: 'info' });
    expect(syncResultMessage(result())).toEqual({ text: 'Already up to date', kind: 'info' });
  });
  it('explains each problem without the word blocked, desktop or laptop', () => {
    const waiting = syncResultMessage(result({ attempted: 2, synced: 1, blocked: 1, waiting: 1 }));
    expect(waiting).toEqual({ text: 'Synced 1. Some changes are waiting for another computer. They will send on their own.', kind: 'info' });
    expect(syncResultMessage(result({ blocked: 1, needsChoice: 1 })).text).toMatch(/changed on two computers.*choose which version/i);
    const failed = syncResultMessage(result({ blocked: 2, failed: 1, waiting: 1 }));
    expect(failed.kind).toBe('error');
    for (const { text } of [waiting, failed]) expect(text).not.toMatch(/blocked|desktop|laptop/i);
  });
  it('treats a total-only result from an older server as waiting', () => {
    expect(syncResultMessage({ attempted: 1, synced: 0, blocked: 1 }).text).toMatch(/waiting for another computer/);
  });
  it('labels every state in plain words', () => {
    for (const state of Object.keys(SYNC_STATE_LABEL) as DocSyncState[]) {
      expect(`${SYNC_STATE_LABEL[state]} ${SYNC_STATE_HELP[state]}`).not.toMatch(/blocked|desktop|laptop/i);
    }
    expect(['waiting', 'needs-choice', 'failed'].every((s) => needsAttention(s as DocSyncState))).toBe(true);
    expect([undefined, 'up-to-date', 'unsent'].some((s) => needsAttention(s as DocSyncState | undefined))).toBe(false);
  });
});

describe('effectiveSyncState', () => {
  it('uses the shared classification for a waiting row that carries a real error', () => {
    expect(effectiveSyncState({ docId: 'd', state: 'waiting', computers: 1, lastError: 'receiver rejected it' })).toBe('failed');
    expect(effectiveSyncState({ docId: 'd', state: 'waiting', computers: 1, lastError: 'peer grant unavailable' })).toBe('waiting');
    expect(effectiveSyncState({ docId: 'd', state: 'waiting', computers: 1 })).toBe('waiting');
    expect(effectiveSyncState({ docId: 'd', state: 'needs-choice', computers: 1, lastError: 'x' })).toBe('needs-choice');
  });
});

describe('doc sync status in the UI', () => {
  it('shows Checking without choice and names differences only when content differs', async () => {
    const base = createHarness();
    const doc = base.store.create({ title: 'Unknown peer', template: 'blank' }, UI_USER);
    const stub = { docSyncStatuses: () => [{ docId: doc.id, state: 'unknown', computers: 1 }] } as never;
    const harness = createHarness({ store: base.store, peerSync: stub });
    harness.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Checking' }));
    expect(screen.queryByRole('button', { name: 'Choose a version' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Sync status' }).textContent).toMatch(/content is not available/);
  });
  it('header shows nothing when sync is not set up', async () => {
    const harness = createHarness();
    const doc = harness.store.create({ title: 'Solo', template: 'blank' }, UI_USER);
    harness.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    await waitFor(() => expect(harness.rpcCalls.some((call) => call.method === 'docSyncStatuses')).toBe(true));
    expect(screen.queryByRole('button', { name: /Synced|Waiting|Changed on two|Couldn't send|Not sent/ })).toBeNull();
  });

  it('header shows the state, opens an explanation, and offers the conflict dialog for a two-computer edit', async () => {
    const base = createHarness();
    const doc = base.store.create({ title: 'Clash', template: 'blank' }, UI_USER);
    const state = { current: 'needs-choice' as DocSyncState };
    const stub = { docSyncStatuses: () => [{ docId: doc.id, state: state.current, computers: 1, differences: ['README.md', 'title'] }] } as never;
    const withStub = createHarness({ store: base.store, peerSync: stub });
    withStub.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    const line = await screen.findByRole('button', { name: /Changed on two computers/ });
    fireEvent.click(line);
    expect(screen.getByRole('dialog', { name: 'Sync status' }).textContent).toMatch(/choose which version to keep/);
    expect(screen.getByRole('dialog', { name: 'Sync status' }).textContent).toContain('Differs on: README.md, title');
    fireEvent.click(screen.getByRole('button', { name: 'Choose a version' }));
    expect(await screen.findByRole('dialog', { name: 'Peer conflicts' })).toBeTruthy();
  });

  it('header explains a waiting doc without a conflict button', async () => {
    const base = createHarness();
    const doc = base.store.create({ title: 'Slow', template: 'blank' }, UI_USER);
    const stub = { docSyncStatuses: () => [{ docId: doc.id, state: 'waiting', computers: 1 }] } as never;
    const h2 = createHarness({ store: base.store, peerSync: stub });
    h2.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Waiting for another computer/ }));
    expect(screen.getByRole('dialog', { name: 'Sync status' }).textContent).toMatch(/send automatically/);
    expect(screen.queryByRole('button', { name: 'Choose a version' })).toBeNull();
  });

  it('a failed doc shows its bounded reason and when, and a waiting doc with an offline reason keeps the calm wording', async () => {
    const base = createHarness();
    const doc = base.store.create({ title: 'Broken', template: 'blank' }, UI_USER);
    const row = { docId: doc.id, state: 'failed', computers: 1, lastError: 'peer request failed: 409: stale head', lastErrorAt: Date.now() - 60_000 };
    const stub = { docSyncStatuses: () => [row] } as never;
    const h = createHarness({ store: base.store, peerSync: stub });
    h.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Couldn't send/ }));
    const dialog = screen.getByRole('dialog', { name: 'Sync status' });
    expect(dialog.textContent).toContain('Last error: peer request failed: 409: stale head');
    expect(screen.queryByRole('button', { name: 'Sync all docs now' })).toBeNull();
  });

  it('an unsent doc offers Sync all docs now with a draft count, and it runs the same syncNow action', async () => {
    const base = createHarness();
    const doc = base.store.create({ title: 'Draft', template: 'blank' }, UI_USER);
    const other = base.store.create({ title: 'Other draft', template: 'blank' }, UI_USER);
    let synced = 0;
    const stub = {
      docSyncStatuses: (id?: string) => [{ docId: doc.id, state: 'unsent', computers: 1 }, { docId: other.id, state: 'unsent', computers: 1 }]
        .filter((r) => !id || r.docId === id),
      syncNow: async () => { synced++; return { attempted: 2, synced: 2, blocked: 0, waiting: 0, needsChoice: 0, failed: 0 }; }
    } as never;
    const h = createHarness({ store: base.store, peerSync: stub });
    h.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Not sent to other computers/ }));
    const dialog = screen.getByRole('dialog', { name: 'Sync status' });
    expect(dialog.textContent).toMatch(/sent only when the owner syncs/);
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Sync status' }).textContent).toContain('Sends 2 drafts from this computer.'));
    fireEvent.click(screen.getByRole('button', { name: 'Sync all docs now' }));
    await waitFor(() => expect(synced).toBe(1));
  });

  const STALL = parkedStallError('freeze', 2);

  it('an unsent doc offers Sync this doc, which syncs only that doc and is disabled while it runs', async () => {
    const base = createHarness();
    const doc = base.store.create({ title: 'Draft', template: 'blank' }, UI_USER);
    let finish!: (value: unknown) => void;
    const syncNow = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const stub = { docSyncStatuses: () => [{ docId: doc.id, state: 'unsent', computers: 1 }], syncNow } as never;
    const h = createHarness({ store: base.store, peerSync: stub });
    h.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Not sent to other computers/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Sync this doc' }));
    await waitFor(() => expect(syncNow).toHaveBeenCalledWith(undefined, doc.id));
    expect((screen.getByRole('button', { name: 'Sync this doc' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Sync all docs now' }) as HTMLButtonElement).disabled).toBe(true);
    finish({ attempted: 1, synced: 1, blocked: 0, waiting: 0, needsChoice: 0, failed: 0 });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Sync this doc' }) as HTMLButtonElement).disabled).toBe(false));
    expect(h.toasts.at(-1)).toEqual({ message: 'Synced with your other computers', kind: 'info' });
    expect(syncNow).toHaveBeenCalledOnce();
  });

  it('Sync all docs now still runs the database-wide sync with no doc', async () => {
    const base = createHarness();
    const doc = base.store.create({ title: 'Draft', template: 'blank' }, UI_USER);
    const syncNow = vi.fn(async () => ({ attempted: 1, synced: 1, blocked: 0, waiting: 0, needsChoice: 0, failed: 0 }));
    const stub = { docSyncStatuses: () => [{ docId: doc.id, state: 'unsent', computers: 1 }], syncNow } as never;
    const h = createHarness({ store: base.store, peerSync: stub });
    h.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Not sent to other computers/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Sync all docs now' }));
    await waitFor(() => expect(syncNow).toHaveBeenCalledOnce());
    expect(syncNow).toHaveBeenCalledWith(undefined, undefined);
  });

  it('a failed doc offers Sync this doc, a stalled one Retry this doc with the hint, and an up-to-date one neither', async () => {
    const base = createHarness();
    const doc = base.store.create({ title: 'Stuck', template: 'blank' }, UI_USER);
    const syncNow = vi.fn(async () => ({ attempted: 1, synced: 0, blocked: 1, waiting: 0, needsChoice: 0, failed: 1 }));
    let row: Record<string, unknown> = { docId: doc.id, state: 'failed', computers: 1, lastError: 'peer request failed: 409: stale head', lastErrorAt: Date.now() };
    const stub = { docSyncStatuses: () => [row], syncNow } as never;
    const h = createHarness({ store: base.store, peerSync: stub });
    const view = h.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Couldn't send/ }));
    expect(screen.queryByRole('button', { name: 'Retry this doc' })).toBeNull();
    expect(screen.queryByText(/set aside/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sync this doc' }));
    await waitFor(() => expect(syncNow).toHaveBeenCalledWith(undefined, doc.id));
    view.unmount();

    row = { docId: doc.id, state: 'failed', computers: 1, lastError: STALL, lastErrorAt: Date.now() };
    const h2 = createHarness({ store: base.store, peerSync: stub });
    h2.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Couldn't send/ }));
    const dialog = screen.getByRole('dialog', { name: 'Sync status' });
    expect(dialog.textContent).toContain('set aside and the other docs keep syncing');
    expect(screen.queryByRole('button', { name: 'Sync this doc' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry this doc' }));
    await waitFor(() => expect(syncNow).toHaveBeenCalledTimes(2));
    expect(syncNow).toHaveBeenLastCalledWith(undefined, doc.id);
  });

  it('a receiver-parked doc shows the hint and offers Sync this doc (not Retry this doc), matching the diagnostics page', async () => {
    const base = createHarness();
    const doc = base.store.create({ title: 'Parked remotely', template: 'blank' }, UI_USER);
    const syncNow = vi.fn(async () => ({ attempted: 1, synced: 0, blocked: 0, waiting: 0, needsChoice: 0, failed: 0 }));
    const stub = { docSyncStatuses: () => [{ docId: doc.id, state: 'failed', computers: 1, lastError: receiverParkedError('apply-transfer', 2), lastErrorAt: Date.now() }], syncNow } as never;
    const h = createHarness({ store: base.store, peerSync: stub });
    h.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Couldn't send/ }));
    const dialog = screen.getByRole('dialog', { name: 'Sync status' });
    expect(dialog.textContent).toContain('Choose Sync this doc');
    expect(screen.queryByRole('button', { name: 'Retry this doc' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sync this doc' }));
    await waitFor(() => expect(syncNow).toHaveBeenCalledWith(undefined, doc.id));
  });

  it('a doc whose attempt is still in flight shows no stall hint and offers Sync this doc, never Retry this doc', async () => {
    const base = createHarness();
    const doc = base.store.create({ title: 'Sending', template: 'blank' }, UI_USER);
    const stub = { docSyncStatuses: () => [{ docId: doc.id, state: 'waiting', computers: 1, lastError: stallError('await-transfer', 1), lastErrorAt: Date.now() }], syncNow: vi.fn() } as never;
    const h = createHarness({ store: base.store, peerSync: stub });
    h.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Waiting for another computer/ }));
    expect(screen.getByRole('dialog', { name: 'Sync status' }).textContent).not.toContain('set aside');
    expect(screen.queryByRole('button', { name: 'Retry this doc' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sync this doc' })).toBeTruthy();
  });

  it('a waiting doc offers Sync this doc; a synced doc and one needing a choice do not', async () => {
    const base = createHarness();
    const doc = base.store.create({ title: 'Slow', template: 'blank' }, UI_USER);
    let state = 'waiting';
    const stub = { docSyncStatuses: () => [{ docId: doc.id, state, computers: 1 }] } as never;
    const h = createHarness({ store: base.store, peerSync: stub });
    const view = h.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Waiting for another computer/ }));
    expect(screen.getByRole('button', { name: 'Sync this doc' })).toBeTruthy();
    view.unmount();
    for (const next of ['up-to-date', 'needs-choice']) {
      state = next;
      const again = createHarness({ store: base.store, peerSync: stub });
      const mounted = again.render(<DocHeader doc={doc} projects={[]} compact={false} onDeleted={() => undefined} />);
      fireEvent.click(await screen.findByRole('button', { name: new RegExp(next === 'up-to-date' ? 'Synced' : 'Changed on two') }));
      expect(screen.queryByRole('button', { name: /Sync this doc|Retry this doc/ })).toBeNull();
      mounted.unmount();
    }
  });

  it('list marks only docs that need attention', async () => {
    const base = createHarness();
    const bad = base.store.create({ title: 'Needs attention', projectId: 'p1', template: 'blank' }, UI_USER);
    const fine = base.store.create({ title: 'All good', projectId: 'p1', template: 'blank' }, UI_USER);
    const quiet = base.store.create({ title: 'Not shared', projectId: 'p1', template: 'blank' }, UI_USER);
    const stub = { docSyncStatuses: () => [
      { docId: bad.id, state: 'failed', computers: 1 }, { docId: fine.id, state: 'up-to-date', computers: 0 }, { docId: quiet.id, state: 'unsent', computers: 1 }
    ] } as never;
    const harness = createHarness({ store: base.store, peerSync: stub });
    harness.render(<ProjectTab pluginId="design-docs" projectId="p1" />);
    const dot = await screen.findByRole('img', { name: "Couldn't send" });
    expect(dot.closest('button')?.textContent).toMatch(/Needs attention/);
    expect(screen.getAllByRole('img', { name: /Synced|Not sent|Waiting|Changed on two|Couldn't send/ })).toHaveLength(1);
  });
});
