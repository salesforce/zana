// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GitStatus, Project, TerminalSession } from '@zana-ai/zcc-domain/product';
import { scheduleGitRefresh, useData, useUi } from '../store.js';

const status = vi.hoisted(() => vi.fn<(path: string) => Promise<GitStatus | null>>());
vi.mock('../lib/product-client.js', () => ({
  product: { git: { status }, terminals: { close: async () => true }, projects: { touch: async () => {} }, config: { set: async () => {} } }
}));

const project = (id: string, path = '/' + id): Project => ({ id, path, name: id, createdAt: 0, lastActiveAt: 0 });
const clean: GitStatus = { branch: 'main', detached: false, ahead: 0, behind: 0, dirty: false };
const releases = new Set<() => void>();
function mount(projectId: string) {
  const stop = useData.getState().watchGitStatus(projectId);
  releases.add(stop);
  return () => { releases.delete(stop); stop(); };
}
const focus = () => useData.getState().refreshVisibleGitStatus();

beforeEach(() => {
  status.mockReset().mockResolvedValue(clean);
  useData.setState({ projects: [project('a'), project('b'), project('c')], gitStatus: {} });
});
afterEach(() => {
  for (const stop of releases) stop();
  releases.clear();
  vi.useRealTimers();
});

it('refreshes only distinct visible projects regardless of selection, direct links and concurrent focus', async () => {
  useUi.getState().selectProject('c');
  focus();
  expect(status).not.toHaveBeenCalled();
  const closeA = mount('a');
  mount('b');
  focus();
  expect(status.mock.calls).toEqual([['/a'], ['/b']]);
  await Promise.resolve();
  const closeDuplicate = mount('a');
  expect(status).toHaveBeenCalledTimes(2);
  closeA();
  focus();
  expect(status.mock.calls.slice(2)).toEqual([['/a'], ['/b']]);
  await Promise.resolve();
  closeDuplicate();
  focus();
  expect(status.mock.calls.slice(4)).toEqual([['/b']]);
  expect(useData.getState().gitStatus).toEqual({ a: clean, b: clean });
});

it('refreshes after a terminal closes only while its project is visible', async () => {
  const terminal = (projectId: string) => ({
    id: projectId, projectId, title: projectId, profile: 'shell', cwd: '/' + projectId,
    status: 'running', createdAt: 1
  } as TerminalSession);
  useData.setState({ terminals: { a: [terminal('a')], b: [terminal('b')] } });
  mount('a');
  await useData.getState().closeTerminal('a', 'a');
  await useData.getState().closeTerminal('b', 'b');
  await useData.getState().closeTerminal('missing', 'a');
  expect(status.mock.calls).toEqual([['/a'], ['/a']]);
});

it('coalesces terminal bursts, skips hidden projects and cancels scheduled reads on last unmount', async () => {
  vi.useFakeTimers();
  const first = mount('a');
  const last = mount('a');
  await Promise.resolve();
  scheduleGitRefresh('b');
  scheduleGitRefresh('a');
  await vi.advanceTimersByTimeAsync(1000);
  scheduleGitRefresh('a');
  first();
  await vi.advanceTimersByTimeAsync(1499);
  expect(status).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(status.mock.calls).toEqual([['/a'], ['/a']]);
  scheduleGitRefresh('a');
  last();
  await vi.advanceTimersByTimeAsync(1500);
  expect(status).toHaveBeenCalledTimes(2);
});

it('repeats a pending read once after overlapping writes and never publishes the pre-write status', async () => {
  const stale = Promise.withResolvers<GitStatus>();
  const fresh = Promise.withResolvers<GitStatus>();
  status.mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise);
  mount('a');
  const first = useData.getState().loadGitStatus('a');
  const second = useData.getState().loadGitStatus('a');
  expect(status).toHaveBeenCalledOnce();
  stale.resolve(clean);
  await Promise.resolve();
  expect(status).toHaveBeenCalledTimes(2);
  expect(useData.getState().gitStatus).toEqual({});
  fresh.resolve({ ...clean, dirty: true });
  await Promise.all([first, second]);
  expect(useData.getState().gitStatus.a?.dirty).toBe(true);
  expect(status).toHaveBeenCalledTimes(2);
});

it('rejects stale responses after a repoint or removal and accepts the new path even if the old read is slow', async () => {
  const stale = Promise.withResolvers<GitStatus>();
  status.mockReturnValueOnce(stale.promise);
  const closeOld = mount('a');
  useData.setState({ projects: [project('a', '/new')] });
  mount('a');
  closeOld();
  await Promise.resolve();
  expect(status.mock.calls).toEqual([['/a'], ['/new']]);
  stale.resolve({ ...clean, branch: 'stale' });
  await Promise.resolve();
  expect(useData.getState().gitStatus.a).toEqual(clean);
  const removed = useData.getState().loadGitStatus('a');
  useData.setState({ projects: [], gitStatus: {} });
  await removed;
  expect(useData.getState().gitStatus).toEqual({});
});

it('does not sample SSH placeholders or removed projects and retries errors on the next focus', async () => {
  useData.setState({ projects: [project('a'), { ...project('ssh'), remote: { host: 'example', remotePath: '/repo' } }] });
  mount('ssh');
  await useData.getState().loadGitStatus('missing');
  expect(status).not.toHaveBeenCalled();
  status.mockRejectedValueOnce(new Error('unavailable'));
  mount('a');
  await Promise.resolve();
  expect(useData.getState().gitStatus.a).toBeNull();
  focus();
  await Promise.resolve();
  expect(useData.getState().gitStatus.a).toEqual(clean);
});

it('does not reuse a pre-hide snapshot if the checkout changed before the pane reopened', async () => {
  const stale = Promise.withResolvers<GitStatus>();
  const dirty = { ...clean, dirty: true };
  status.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(dirty);
  const hide = mount('a');
  hide();
  scheduleGitRefresh('a');
  mount('a');
  await Promise.resolve();
  expect(status).toHaveBeenCalledTimes(2);
  expect(useData.getState().gitStatus.a).toEqual(dirty);
  stale.resolve(clean);
  await Promise.resolve();
  expect(useData.getState().gitStatus.a).toEqual(dirty);
});
