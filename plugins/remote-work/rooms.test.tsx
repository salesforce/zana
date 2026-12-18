// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { callPluginRpc, requestApproval } from '@zana-ai/zcc-plugin-sdk/app';
import { Rooms, TeamShortcut, ShareThreadAction } from './rooms.js';
import type { Room, RoomSnapshot, TeamLink } from './rooms-server.js';
const openPanel = vi.hoisted(() => vi.fn());
const navigate = vi.hoisted(() => vi.fn());
vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({
  callPluginRpc: vi.fn(),
  requestApproval: vi.fn(),
  useZccNavigate: () => ({ toProject: navigate, openThreadPanel: openPanel })
}));
const rpc = vi.mocked(callPluginRpc);
const approve = vi.mocked(requestApproval);
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const link: TeamLink = { projectId: 'app', name: 'Budget', targets: ['east', 'west'], hasDevice: false };
const display = () => render(<Rooms pluginId="remote-work" projectId="app" />);
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function setup() {
  const me = {
    userId: 'jay',
    name: 'Jay',
    scope: 'run' as const,
    grantId: 'jay1',
    self: true,
    canEditControls: false,
    canEditParallel: false,
    canClearControls: false,
    parallel: false,
    needsMachineAccess: false,
    controls: []
  };
  const sam = { ...me, userId: 'sam', name: 'Sam', self: false, grantId: 'sam1', canEditControls: true, canEditParallel: true };
  const room: Room = {
    id: 'one',
    title: 'Forecast',
    driver: 'jay',
    owner: 'jay',
    unread: false,
    phase: 'running',
    version: 1,
    run: 'run',
    machine: { state: 'ready', canDrive: true, retired: false },
    queue: ['pending'],
    queued: 'pending',
    members: [me, sam],
    viewing: ['jay'],
    nextBefore: 3,
    events: [{ seq: 3, at: 1, actor: 'sam', action: 'comment', text: 'First reply' }],
    previews: ['Analyzing']
  };
  const state: RoomSnapshot = {
    expires: Date.now() + 600000,
    account: 'account',
    canRun: true,
    userId: 'jay',
    grantId: 'jay1',
    execution: true,
    machineAccess: true,
    rooms: [room, { ...room, id: 'two', title: 'Charts', queued: undefined }],
    people: [me, sam, { ...sam, grantId: 'lee1', name: 'Lee', userId: 'lee' }]
  };
  const changes: Record<string, unknown>[] = [];
  const fail = { offline: false, read: false, review: false, execute: false };
  approve.mockResolvedValue({ approved: true, token: 'once', expiresAt: Date.now() + 10000 });
  rpc.mockImplementation(async (_, method, raw) => {
    const args = raw as { id?: string; before?: number; request: { command: Record<string, unknown> } };
    if (method === 'rooms.link') return link;
    if (method === 'rooms.review') {
      if (fail.review) throw Error();
      return {};
    }
    if (method === 'rooms.execute') {
      if (fail.execute) throw Error();
      changes.push(args.request.command);
      return { id: 'one' };
    }
    if (fail.read) throw Error();
    if (fail.offline) return { offline: true };
    if (args.before)
      return {
        events: [{ seq: 1, at: 1, actor: 'old', action: 'share', recipient: 'jay', summary: 'Original' }],
        nextBefore: null
      };
    return structuredClone({ ...state, room: state.rooms.find((r) => r.id === args.id) });
  });
  const open = async () => {
    display();
    fireEvent.click(await screen.findByRole('button', { name: /Forecast/ }));
    await screen.findByText('First reply');
  };
  const ready = async () => waitFor(() => expect((button('Refresh') as HTMLButtonElement).disabled).toBe(false));
  return { room, state, sam, fail, changes, open, ready };
}

it('navigates to the configured Project, isolates other Projects and hides and reopens a connected room', async () => {
  setup();
  const shortcut = render(<TeamShortcut link={link} />);
  click('Open shared threads');
  expect(navigate).toHaveBeenCalledWith('app', { tabId: 'rooms' });
  shortcut.rerender(<TeamShortcut link={null} />);
  expect(screen.getByText(/private team client/)).toBeTruthy();
  shortcut.unmount();
  const other = render(<Rooms pluginId="remote-work" projectId="other" />);
  await screen.findByText(/To open shared threads/);
  click('Check connection');
  expect(rpc.mock.calls.every((row) => row[1] === 'rooms.link')).toBe(true);
  other.unmount();
  display();
  await screen.findByLabelText('Search shared threads');
  click('Team destination');
  fireEvent.click(await screen.findByRole('option', { name: 'west' }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('remote-work', 'rooms.read', { projectId: 'app', target: 'west' }));
  click('Hide');
  expect(screen.queryByText('Forecast')).toBeNull();
  click('Reopen threads');
  await screen.findByText('Forecast');
});

it('filters the list, pages history, keeps drafts through stale revisions and clears on access loss', async () => {
  const { open, room, changes, fail, ready } = setup();
  await open();
  click('Queue · 1');
  expect(screen.queryByText('Charts')).toBeNull();
  fill('Search shared threads', 'NONE');
  expect(screen.getByText('No matching threads.')).toBeTruthy();
  fill('Search shared threads', '');
  click('All');
  click('Older activity');
  await screen.findByText('Original');
  expect(screen.queryByLabelText('Thread comment')).toBeNull();
  click('Latest');
  fill('Thread comment', 'Check totals');
  room.version++;
  click('Refresh');
  await screen.findByText(/The thread changed/);
  expect((button('Post') as HTMLButtonElement).disabled).toBe(true);
  click('Keep draft for this version');
  click('Post');
  await screen.findByText('Comment posted.');
  await ready();
  expect(changes[0]).toMatchObject({ version: 2, text: 'Check totals', action: 'comment' });
  fail.read = true;
  click('Refresh');
  await screen.findByRole('alert');
  expect(screen.queryByText('First reply')).toBeNull();
  fail.read = false;
  click('Refresh');
  await screen.findByText('Forecast');
});

it('prevents stale permission edits, and separates controls, parallel work and room membership', async () => {
  const { open, room, changes, ready } = setup();
  await open();
  click('Members · 2');
  fill('Find a person', 'absent');
  screen.getByText('No matching people.');
  fill('Find a person', '');
  click('Edit access for Sam');
  fireEvent.click(screen.getByLabelText('Answer questions'));
  room.version++;
  click('Refresh');
  await screen.findByRole('alert');
  expect((button('Save controls') as HTMLButtonElement).disabled).toBe(true);
  click('Back');
  click('Edit access for Sam');
  fireEvent.click(screen.getByLabelText('Steer the agent'));
  click('Clear');
  fireEvent.click(screen.getByLabelText('Decide approvals'));
  click('Save controls');
  await screen.findByText('Members');
  expect(changes[0]).toMatchObject({ action: 'set-controls', controls: ['approve'], userId: 'sam', run: 'run' });
  click('Edit access for Sam');
  click('Allow parallel thread');
  await screen.findByText('Members');
  click('Add Lee');
  await ready();
  click('Remove Sam');
  await ready();
  expect(changes.map((c) => c.action)).toEqual(['set-controls', 'invite-peer', 'share', 'unshare']);
  click('Close');
});

it('distinguishes member comments, queued agent work, cancellation and uncertain receipts', async () => {
  const { open, fail, changes, ready } = setup();
  await open();
  click('Send to');
  fireEvent.click(await screen.findByRole('option', { name: 'Ask agent' }));
  fill('Instructions for the agent', 'Validate figures');
  approve.mockResolvedValueOnce({ approved: false, reason: 'denied' });
  click('Queue');
  await screen.findByText(/Cancelled/);
  await ready();
  fail.review = true;
  click('Queue');
  await screen.findByText(/Unable to review/);
  await ready();
  fail.review = false;
  fail.execute = true;
  click('Queue');
  await screen.findByText(/Change unconfirmed/);
  await ready();
  expect(changes).toHaveLength(0);
  fail.execute = false;
  click('Queue');
  await ready();
  expect(changes[0]).toMatchObject({ action: 'queue-machine', text: 'Validate figures' });
  fireEvent.click(screen.getByText(/Run details/));
  click('Remove next follow-up');
  await ready();
  click('Stop run');
  await ready();
  expect(changes.map((c) => c.action)).toEqual(['queue-machine', 'dequeue', 'stop']);
});

it('opens new machine rooms, clears removed rooms and resets drafts on account change', async () => {
  const { room, state, changes } = setup();
  display();
  fireEvent.click(await screen.findByRole('button', { name: 'New thread' }));
  fill('Thread title', 'Forecast');
  fireEvent.click(screen.getByLabelText('Use a shared machine'));
  fireEvent.submit(button('Create thread').closest('form')!);
  await screen.findByText('First reply');
  expect(changes[0]).toMatchObject({ action: 'create-machine', title: 'Forecast' });
  fill('Thread comment', 'Old draft');
  state.grantId = 'new';
  click('Refresh');
  await screen.findByText('Choose a shared thread');
  fireEvent.click(await screen.findByRole('button', { name: /Forecast/ }));
  expect(((await screen.findByLabelText('Thread comment')) as HTMLTextAreaElement).value).toBe('');
  state.rooms = state.rooms.filter((r) => r.id !== room.id);
  click('Refresh');
  await screen.findByText('This thread is no longer available.');
  expect(screen.queryByText('First reply')).toBeNull();
});

it('opens Share only in the connected Project and routes the current thread into the dock', async () => {
  setup();
  const view = render(<ShareThreadAction pluginId="remote-work" projectId="app" threadId="private" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Share' }));
  expect(openPanel).toHaveBeenCalledWith({
    actionId: 'rooms',
    title: 'Shared threads',
    params: { share: true },
    threadId: 'private'
  });
  expect(navigate).toHaveBeenCalledWith('app', { tabId: 'rooms' });
  view.rerender(<ShareThreadAction pluginId="remote-work" projectId="different" threadId="private" />);
  expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
});

it('requires an explicit public title and named account, keeps denied drafts, and sends only the reviewed content', async () => {
  const { state, changes, ready } = setup();
  Object.assign(state, { source: { title: 'Personal topic' } });
  render(<Rooms pluginId="remote-work" projectId="app" threadId="private" params={{ share: true }} />);
  expect(((await screen.findByLabelText('Shared title')) as HTMLInputElement).value).toBe('');
  expect((button('Review sharing') as HTMLButtonElement).disabled).toBe(true);
  click('Use private thread title');
  expect((screen.getByLabelText('Shared title') as HTMLInputElement).value).toBe('Personal topic');
  fill('Shared title', 'Public summary');
  fill('Shared message', 'Please proofread');
  click('Project member');
  fireEvent.click(await screen.findByRole('option', { name: /Sam/ }));
  approve.mockResolvedValueOnce({ approved: false, reason: 'denied' });
  const send = () => fireEvent.submit(button('Review sharing').closest('form')!);
  send();
  await screen.findByText(/Cancelled/);
  await ready();
  expect(changes).toHaveLength(0);
  expect((screen.getByLabelText('Shared message') as HTMLTextAreaElement).value).toBe('Please proofread');
  send();
  await screen.findByText('First reply');
  expect(changes).toEqual([
    { action: 'create', title: 'Public summary', text: 'Please proofread', userId: 'sam', requestId: expect.any(String) }
  ]);
  expect(rpc).toHaveBeenCalledWith('remote-work', 'rooms.review', expect.objectContaining({ sourceId: 'private' }));
  expect(JSON.stringify(changes)).not.toContain('private');
});

it('does not read hidden panels, opens a known link and offers no implicit sharing from agent sessions', async () => {
  const { state } = setup();
  Object.assign(state, { source: { title: 'Source', sharedId: 'one' } });
  const props = { pluginId: 'remote-work', projectId: 'app', threadId: 'private', params: { share: true } };
  const view = render(<Rooms {...props} active={false} />);
  await screen.findByText('Loading shared threads…');
  expect(rpc.mock.calls.map((c) => c[1])).toEqual(['rooms.link']);
  view.rerender(<Rooms {...props} active />);
  await screen.findByText('First reply');
  expect(screen.queryByLabelText('Shared title')).toBeNull();
  view.unmount();
  rpc.mockClear();
  render(<Rooms {...props} surface="agent-session" />);
  await screen.findByText('Choose a shared thread');
  expect(rpc.mock.calls.filter((c) => c[1] === 'rooms.read').every((c) => !(c[2] as any).sourceId)).toBe(true);
});

it('explains missing participants and leaves the new share without a write', async () => {
  const { state, changes } = setup();
  Object.assign(state, { source: { title: '' } });
  state.people = state.people.slice(0, 1);
  render(<Rooms pluginId="remote-work" projectId="app" threadId="private" params={{ share: true }} />);
  await screen.findByText(/No other members/);
  click('Cancel');
  await screen.findByText('Choose a shared thread');
  click('Share from this thread');
  await screen.findByLabelText('Shared title');
  expect(changes).toHaveLength(0);
});

it('refocuses a mounted Share dock without losing a draft or opening a second conversation', async () => {
  const { state } = setup();
  Object.assign(state, { source: { title: 'Personal topic' } });
  openPanel.mockReturnValue(true);
  render(
    <>
      <ShareThreadAction pluginId="remote-work" projectId="app" threadId="private" />
      <Rooms pluginId="remote-work" projectId="app" threadId="private" params={{ share: true }} />
    </>
  );
  await screen.findByLabelText('Shared title');
  fill('Shared title', 'New title');
  click('Share');
  expect((screen.getByLabelText('Shared title') as HTMLInputElement).value).toBe('New title');
  click('Cancel');
  expect(screen.queryByLabelText('Shared title')).toBeNull();
  click('Share');
  await screen.findByLabelText('Shared title');
  click('Cancel');
  Object.assign(state, { source: { title: 'Personal topic', sharedId: 'one' } });
  click('Refresh');
  await screen.findByText('Open linked thread');
  click('Share');
  await screen.findByText('First reply');
  expect(navigate).not.toHaveBeenCalled();
});

it('hides activity offline, restores only the same session and keeps stale drafts blocked', async () => {
  const { open, room, fail, state, changes } = setup();
  await open();
  fill('Thread comment', 'Unsent note');
  fail.offline = true;
  click('Refresh');
  await screen.findByText('Connection interrupted');
  expect(screen.queryByText('First reply')).toBeNull();
  expect(screen.queryByLabelText('Thread comment')).toBeNull();
  fail.offline = false;
  room.version++;
  click('Refresh');
  expect(((await screen.findByLabelText('Thread comment')) as HTMLTextAreaElement).value).toBe('Unsent note');
  expect((button('Post') as HTMLButtonElement).disabled).toBe(true);
  fail.offline = true;
  click('Refresh');
  await screen.findByText('Connection interrupted');
  state.account = 'different destination';
  fail.offline = false;
  click('Refresh');
  await screen.findByText('Choose a shared thread');
  fireEvent.click(await screen.findByRole('button', { name: /Forecast/ }));
  expect(((await screen.findByLabelText('Thread comment')) as HTMLTextAreaElement).value).toBe('');
  expect(changes).toEqual([]);
});

it('restores a handoff after an outage and checks a lost creation receipt without a second send', async () => {
  const { state, fail, changes, ready } = setup();
  state.source = { title: 'Private title' };
  render(<Rooms pluginId="remote-work" projectId="app" threadId="private" params={{ share: true }} />);
  await screen.findByLabelText('Shared title');
  fill('Shared title', 'Handoff');
  fill('Shared message', 'Unsent');
  click('Project member');
  fireEvent.click(await screen.findByRole('option', { name: /Sam/ }));
  fail.offline = true;
  click('Refresh');
  await screen.findByText('Connection interrupted');
  fail.offline = false;
  click('Refresh');
  expect(((await screen.findByLabelText('Shared message')) as HTMLTextAreaElement).value).toBe('Unsent');
  expect((screen.getByLabelText('Shared title') as HTMLInputElement).value).toBe('Handoff');
  fail.execute = true;
  click('Review sharing');
  await screen.findByText(/Change unconfirmed/);
  await ready();
  const request = rpc.mock.calls.find((c) => c[1] === 'rooms.review')![2] as { command: { requestId: string } };
  const id = request.command.requestId;
  state.rooms.push({ ...state.rooms[0], id, title: 'Handoff' });
  state.confirmed = true;
  click('Refresh');
  await screen.findByRole('heading', { name: 'Handoff' });
  expect(screen.queryByLabelText('Shared message')).toBeNull();
  expect(changes).toEqual([]);
  expect(rpc.mock.calls.filter((c) => c[1] === 'rooms.execute')).toHaveLength(1);
});

it('keeps the original id on a reviewed retry and preserves newer drafts on a late confirmation', async () => {
  const { open, state, fail, ready } = setup();
  await open();
  fill('Thread comment', 'Note');
  fail.execute = true;
  click('Post');
  await screen.findByText(/Change unconfirmed/);
  await ready();
  click('Post');
  await ready();
  const sent = rpc.mock.calls.filter((c) => c[1] === 'rooms.execute');
  expect(sent).toHaveLength(2);
  expect(sent[0][2]).toEqual(sent[1][2]);
  expect(approve).toHaveBeenCalledTimes(2);
  fill('Thread comment', 'Later note');
  state.confirmed = true;
  click('Refresh');
  await screen.findByText(/Change confirmed/);
  expect((screen.getByLabelText('Thread comment') as HTMLTextAreaElement).value).toBe('Later note');
});

it('clears the panel and drafts at the last verified expiry even when the connection is down', async () => {
  const { state, open, fail } = setup();
  state.expires = Date.now() + 550;
  await open();
  fill('Thread comment', 'Do not restore');
  fail.offline = true;
  click('Refresh');
  await screen.findByText('Connection interrupted');
  await screen.findByText(/Team access unavailable/, {}, { timeout: 2000 });
  state.expires = Date.now() + 60000;
  fail.offline = false;
  click('Refresh');
  fireEvent.click(await screen.findByRole('button', { name: /Forecast/ }));
  expect(((await screen.findByLabelText('Thread comment')) as HTMLTextAreaElement).value).toBe('');
});
