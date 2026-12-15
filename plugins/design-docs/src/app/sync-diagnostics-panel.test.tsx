// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SyncDiagnostics } from './api.js';
import { formatDiagnostics, SyncDiagnosticsPanel } from './SyncDiagnosticsPanel.js';
import { copyText } from './clipboard.js';
import { parkedStallError, receiverParkedError, stallError } from '../shared/sync-classify.js';

const data: SyncDiagnostics = {
  counts: { total: 147, byStatus: { draft: 100, approved: 47 }, byProject: {}, unmapped: 38 },
  queue: [],
  peers: [{ replicaId: 'r2', peerId: 'app-2', queueDepth: 2, queuedDocs: 2, failed: 1, waiting: 1, oldestQueuedAt: 1000,
    recentErrors: [{ docId: 'dd_1', error: 'peer request failed: 409 token=SECRET123', at: 2000, attempts: 3 }] }]
};
const api = vi.hoisted(() => ({ syncDiagnostics: vi.fn() }));
vi.mock('./api.js', async (original) => ({ ...(await original<typeof import('./api.js')>()), useApi: () => api, toast: vi.fn() }));
vi.mock('./clipboard.js', () => ({ copyText: vi.fn(async () => true) }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('formatDiagnostics', () => {
  it('prints counts, queue and redacted errors', () => {
    const text = formatDiagnostics(data, (id) => `Computer ${id}`, 5000);
    expect(text).toContain('147 docs, 38 unmapped');
    expect(text).toContain('queued 2 (2 docs): 1 failed, 1 waiting');
    expect(text).toContain('dd_1 x3');
    expect(text).not.toContain('SECRET123');
  });
  it('prints consent state so a refused private draft is explained without database access', () => {
    const consent = { knownHeads: 0, outbound: { waiting: 0, accepted: 0 }, inbound: { waiting: 1, accepted: 2 }, refused: { count: 3, lastDocId: 'dd_9', lastAt: 4000 },
      queued: { total: 2, namedByOutbound: 1 }, oldestWaitingOutAt: 1000, lastAnswer: { at: 4500, outcome: 'not-accepted' as const } };
    const text = formatDiagnostics({ ...data, peers: [{ ...data.peers[0]!, consent }] }, undefined, 5000);
    expect(text).toContain('consent: 0 known heads from it; sessions out waiting 0/accepted 0, in waiting 1/accepted 2; refused drafts 3 (last dd_9');
    expect(text).toContain('queued heads named by an outbound session 1/2, oldest waiting session');
    expect(text).toContain('it last answered not-accepted');
    expect(formatDiagnostics({ ...data, peers: [{ ...data.peers[0]!, consent: { ...consent, refused: { count: 0, lastDocId: null, lastAt: null }, oldestWaitingOutAt: null, lastAnswer: null } }] })).toContain('no answer from it since startup');
  });
  it('handles an empty queue and the default name', () => {
    expect(formatDiagnostics({ ...data, peers: [{ ...data.peers[0]!, queueDepth: 0, oldestQueuedAt: null, recentErrors: [] }] })).toContain('queued 0');
  });
});

describe('SyncDiagnosticsPanel', () => {
  it('shows per-computer queue and errors, and copies', async () => {
    api.syncDiagnostics.mockResolvedValue(data);
    render(<SyncDiagnosticsPanel nameOf={(id) => `Name ${id}`} />);
    expect(await screen.findByText('This computer: 147 docs, 38 unmapped')).toBeTruthy();
    expect(screen.getByText(/2 queued for 2 docs \(1 failed, 1 waiting\)/)).toBeTruthy();
    expect(screen.getByText(/dd_1: peer request failed: 409/).textContent).not.toContain('SECRET123');
    fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(expect.stringContaining('Name app-2')));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(api.syncDiagnostics).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('diagnostics-status').textContent).toBe('Diagnostics up to date'));
    expect(screen.getByTestId('diagnostics-status').getAttribute('role')).toBe('status');
  });
  it('offers a per-doc retry only when the parent supplies one, labelled Retry this doc only for a parked stall', async () => {
    api.syncDiagnostics.mockResolvedValue({ ...data, peers: [{ ...data.peers[0]!, recentErrors: [
      { docId: 'dd_1', error: 'peer request failed: 409', at: 2000, attempts: 3 }, { docId: 'dd_2', error: parkedStallError('handshake', 2), at: 3000, attempts: 2 },
      { docId: 'dd_3', error: stallError('await-transfer', 1), at: 4000, attempts: 1 }] }] });
    const { unmount } = render(<SyncDiagnosticsPanel nameOf={(id) => id} />);
    await screen.findByText(/dd_2: worker stalled/);
    expect(screen.queryByRole('button', { name: /Sync this doc|Retry this doc/ })).toBeNull();
    unmount();
    const onSyncDoc = vi.fn();
    const view = render(<SyncDiagnosticsPanel nameOf={(id) => id} onSyncDoc={onSyncDoc} />);
    await screen.findByText(/dd_2: worker stalled/);
    // An ordinary failure and an in-flight marker both say Sync this doc; only the parked marker says Retry this doc.
    const syncButtons = screen.getAllByRole('button', { name: 'Sync this doc' });
    expect(syncButtons).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Retry this doc' })).toHaveLength(1);
    fireEvent.click(syncButtons[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Retry this doc' }));
    fireEvent.click(syncButtons[1]!);
    expect(onSyncDoc.mock.calls).toEqual([['dd_1'], ['dd_2'], ['dd_3']]);
    view.rerender(<SyncDiagnosticsPanel nameOf={(id) => id} onSyncDoc={onSyncDoc} busy />);
    expect((screen.getByRole('button', { name: 'Retry this doc' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('labels a receiver-parked error Sync this doc and a local park Retry this doc, the same names the doc header uses', async () => {
    api.syncDiagnostics.mockResolvedValue({ ...data, peers: [{ ...data.peers[0]!, recentErrors: [
      { docId: 'dd_1', error: receiverParkedError('apply-transfer', 2), at: 2000, attempts: 1 }, { docId: 'dd_2', error: parkedStallError('handshake', 2), at: 3000, attempts: 2 }] }] });
    const onSyncDoc = vi.fn();
    render(<SyncDiagnosticsPanel nameOf={(id) => id} onSyncDoc={onSyncDoc} />);
    await screen.findByText(/dd_1: receiver stalled/);
    fireEvent.click(screen.getByRole('button', { name: 'Sync this doc' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry this doc' }));
    expect(onSyncDoc.mock.calls).toEqual([['dd_1'], ['dd_2']]);
  });
  it('lists the docs this computer set aside, in the panel and in the copied text, with a Sync this doc action when the doc is known', async () => {
    const receiverParked = [{ docId: 'dd_7', step: 'apply-transfer', strikes: 2 }, { docId: null, step: 'stage-transfer', strikes: 2 }];
    api.syncDiagnostics.mockResolvedValue({ ...data, peers: [{ ...data.peers[0]!, recentErrors: [], receiverParked }] });
    const onSyncDoc = vi.fn();
    const { unmount } = render(<SyncDiagnosticsPanel nameOf={(id) => id} onSyncDoc={onSyncDoc} />);
    const list = await screen.findByTestId('receiver-parked');
    expect(list.textContent).toContain('dd_7: set aside on this computer after 2 stalls in apply-transfer');
    expect(list.textContent).toContain('A doc: set aside on this computer after 2 stalls in stage-transfer');
    const buttons = screen.getAllByRole('button', { name: 'Sync this doc' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    expect(onSyncDoc).toHaveBeenCalledWith('dd_7');
    const text = formatDiagnostics({ ...data, peers: [{ ...data.peers[0]!, receiverParked }] }, undefined, 5000);
    expect(text).toContain('set aside on this computer: dd_7 (step apply-transfer, 2 strikes)');
    expect(text).toContain('set aside on this computer: a doc (step stage-transfer, 2 strikes)');
    unmount();
    render(<SyncDiagnosticsPanel nameOf={(id) => id} />);
    await screen.findByText(/2 queued for 2 docs/);
    expect(screen.queryByRole('button', { name: 'Sync this doc' })).toBeNull();
  });
  it('shows the likely cause, in the panel and in the copied text, and nothing for an older server', async () => {
    const fault = { code: 'enrollment' as const, hint: 'Pairing with this computer was changed or revoked.' };
    api.syncDiagnostics.mockResolvedValue({ ...data, peers: [{ ...data.peers[0]!, fault }] });
    const { unmount } = render(<SyncDiagnosticsPanel nameOf={(id) => id} />);
    const note = await screen.findByTestId('peer-fault');
    expect(note.textContent).toBe(fault.hint);
    expect(note.getAttribute('data-fault')).toBe('enrollment');
    expect(formatDiagnostics({ ...data, peers: [{ ...data.peers[0]!, fault }] })).toContain('Likely cause (enrollment): Pairing');
    unmount();
    api.syncDiagnostics.mockResolvedValue(data);
    render(<SyncDiagnosticsPanel nameOf={(id) => id} />);
    await screen.findByText(/2 queued for 2 docs/);
    expect(screen.queryByTestId('peer-fault')).toBeNull();
  });
  it('says so quietly when the read fails, and shows nothing queued', async () => {
    api.syncDiagnostics.mockRejectedValueOnce(new Error('boom'));
    const { unmount } = render(<SyncDiagnosticsPanel nameOf={(id) => id} />);
    expect((await screen.findByTestId('diagnostics-unavailable')).textContent).toContain('boom');
    unmount();
    api.syncDiagnostics.mockResolvedValue({ ...data, counts: { ...data.counts, unmapped: 0 }, peers: [{ ...data.peers[0]!, queueDepth: 0, oldestQueuedAt: null, recentErrors: [] }] });
    render(<SyncDiagnosticsPanel nameOf={(id) => id} />);
    expect(await screen.findByText('Nothing queued')).toBeTruthy();
    expect(screen.getByText('This computer: 147 docs')).toBeTruthy();
  });
  it('recovers after a failed first read via Refresh, and keeps old data on a failed refresh', async () => {
    api.syncDiagnostics.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(data).mockRejectedValueOnce(new Error('later'));
    render(<SyncDiagnosticsPanel nameOf={(id) => id} />);
    await screen.findByTestId('diagnostics-unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText(/2 queued for 2 docs/);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect((await screen.findByTestId('diagnostics-unavailable')).textContent).toContain('later');
    expect(screen.getByText(/2 queued for 2 docs/)).toBeTruthy();
    expect(screen.getByTestId('diagnostics-status').textContent).toBe('Refresh failed');
  });
});
