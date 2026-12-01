// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type PageBuilder, useViewPageBuild } from './use-view-page-build.js';
import type { AuthoredViewPage } from '../../lib/view-page-authoring.js';

const seed: AuthoredViewPage = {name:'Renewals',pluginId:'renewals-local',projectId:'p1',starterRevision:'initial',revision:'initial'};
function setup() {
  const api = {
    create:vi.fn<PageBuilder['create']>().mockResolvedValue(seed),
    get:vi.fn<PageBuilder['get']>().mockResolvedValue(seed),
    launch:vi.fn<PageBuilder['launch']>().mockResolvedValue({threadId:'t1'}),
    list:vi.fn<PageBuilder['list']>().mockResolvedValue([]),
  };
  const hook = renderHook(({open}) => useViewPageBuild(api, 'sales', open), { initialProps:{open:true} });
  return {api,hook,view:()=>hook.result.current};
}
const create = {kind:'create',name:'Renewals'} as const;
const edit = {kind:'edit',name:'Renewals',id:seed.pluginId} as const;
beforeEach(()=>sessionStorage.clear());
afterEach(cleanup);

it('retains the creation id across allocation failure and retries a failed launch against the same project',async()=>{
  const {api,view}=setup();
  api.create.mockRejectedValueOnce(Error('Disconnected'));
  api.launch.mockRejectedValueOnce(Error('Provider offline'));
  await act(async()=>view().start(create,'Build renewals','Sales'));
  expect(view().launchError).toBe('Disconnected');
  await act(async()=>view().start(create,'Build renewals','Sales'));
  expect(api.create.mock.calls[1]).toEqual(api.create.mock.calls[0]);
  expect(view().launchError).toBe('Provider offline');
  expect(view().ticket?.retryRequest).toBe('Build renewals');
  await act(async()=>view().start(create,'Build renewals','Sales',true));
  expect(api.create).toHaveBeenCalledTimes(2);
  expect(api.launch).toHaveBeenLastCalledWith(seed,'Build renewals','create','Sales',expect.any(String));
  expect(api.launch.mock.calls[1]?.[4]).toBe(api.launch.mock.calls[0]?.[4]);
  expect(view().ticket?.threadId).toBe('t1');
  expect(view().ticket?.retryRequest).toBeUndefined();
  expect(view().ready).toBe(false);
  api.get.mockResolvedValue({...seed,revision:'published'});
  act(()=>view().retry());await waitFor(()=>expect(view().ready).toBe(true));
});

it('previews selected pages, waits for an actual new edit, and restores the pending build on re-open',async()=>{
  const saved = {...seed,revision:'published'};
  const {api,view,hook}=setup();
  api.list.mockResolvedValue([saved]);api.get.mockResolvedValue(saved);
  act(()=>{view().select(seed.pluginId);view().retry();});
  await waitFor(()=>expect(view().ready).toBe(true));
  await act(async()=>view().start(edit,'Group by account','Sales'));
  expect(api.create).not.toHaveBeenCalled();expect(view().ready).toBe(false);
  hook.unmount();
  const restored=renderHook(()=>useViewPageBuild(api,'sales',true));
  await waitFor(()=>expect(restored.result.current.page?.pluginId).toBe(seed.pluginId));
  expect(restored.result.current.ticket?.threadId).toBe('t1');
  expect(restored.result.current.ready).toBe(false);
  api.get.mockResolvedValue({...seed,revision:'edited'});
  act(()=>restored.result.current.retry());
  await waitFor(()=>expect(restored.result.current.ready).toBe(true));
  act(()=>restored.result.current.select(''));expect(restored.result.current.page).toBeUndefined();
});

it('rejects damaged receipts, reports inventory failures and skips hidden editor reads',async()=>{
  sessionStorage.setItem('zcc.view-page-build.v1/sales','{"pluginId":"../wrong"}');
  const {api,view,hook}=setup();
  expect(view().ticket).toBeUndefined();
  hook.rerender({open:false});api.list.mockRejectedValueOnce(Error('offline'));hook.rerender({open:true});
  await waitFor(()=>expect(view().inventoryError).toMatch(/load/));
  api.list.mockResolvedValue([seed]);api.get.mockRejectedValueOnce(Error('reload failed'));
  act(()=>{view().retry();view().select(seed.pluginId);});
  await waitFor(()=>expect(view().inventoryError).toMatch(/latest/));
  await act(async()=>view().start(create,'   ','Sales'));expect(api.create).not.toHaveBeenCalled();
});

it('surfaces a stopped build and ignores stale thread reads when selecting another page',async()=>{
  const status = vi.fn().mockResolvedValue('error');
  const api:PageBuilder = { list:vi.fn().mockResolvedValue([seed]),get:vi.fn().mockResolvedValue(seed),
    launch:vi.fn().mockResolvedValue({threadId:'failed'}),create:vi.fn().mockResolvedValue(seed),threadStatus:status };
  const hook = renderHook(()=>useViewPageBuild(api,'sales',true));
  await act(async()=>hook.result.current.start(create,'Build renewals','Sales'));
  await waitFor(()=>expect(hook.result.current.status).toBe('error'));
  expect(status).toHaveBeenCalledWith('failed',seed.projectId);
  act(()=>hook.result.current.select(''));
  expect(hook.result.current.status).toBeUndefined();
});

it('focuses the open authored page across views and preserves an explicit picker choice', async () => {
  const renewals = { ...seed, revision: 'published' };
  const agenda = { ...renewals, name: 'Agenda', pluginId: 'agenda-local', projectId: 'p2' };
  const key = 'zcc.view-page-build.v1/support';
  const receipt = JSON.stringify({ pluginId: agenda.pluginId, baseline: 'previous', mode: 'edit', threadId: 'agenda-thread' });
  sessionStorage.setItem(key, receipt);
  const api = { list: vi.fn().mockResolvedValue([renewals, agenda]), get: vi.fn(), create: vi.fn(), launch: vi.fn() };
  const hook = renderHook(({ route }) => useViewPageBuild(api, 'support', true, route), { initialProps: { route: renewals.pluginId } });
  expect(hook.result.current.resolvingRoute).toBe(true);
  expect(hook.result.current.ticket).toBeUndefined();
  await waitFor(() => expect(hook.result.current.page).toBe(renewals));
  expect(hook.result.current.ready).toBe(true);
  expect(sessionStorage.getItem(key)).toBe(receipt);
  hook.rerender({ route: agenda.pluginId });
  expect(hook.result.current.ticket?.threadId).toBe('agenda-thread');
  hook.rerender({ route: 'marketplace-panel' });
  expect(hook.result.current.ticket).toBeUndefined();
  expect(api.get).not.toHaveBeenCalled();
  act(() => hook.result.current.select(agenda.pluginId));
  hook.rerender({ route: renewals.pluginId });
  expect(hook.result.current.page).toBe(agenda);
  act(() => hook.result.current.select(''));
  act(() => hook.result.current.retry());
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  expect(hook.result.current.ticket).toBeUndefined();
});

it('restores the host build thread and its actual revision baseline in a new editor', async () => {
  const receipt = { threadId: 'persisted', baseline: 'first-publication' };
  const page = { ...seed, revision: 'first-publication', lastBuild: receipt };
  const api: PageBuilder = { list: async () => [page], get: async () => page,
    create: vi.fn(), launch: vi.fn(), threadStatus: vi.fn().mockResolvedValue('active') };
  const hook = renderHook(() => useViewPageBuild(api, 'new-window', true, page.pluginId));
  await waitFor(() => expect(hook.result.current.ticket?.threadId).toBe('persisted'));
  expect(hook.result.current.ready).toBe(false);
  page.revision = 'second-publication';
  act(() => hook.result.current.retry());
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
});

it('follows the active host build when another view is already editing the same page', async () => {
  const {api, view} = setup();
  const lastBuild = { threadId: 'other-view', baseline: 'published' };
  api.get.mockResolvedValue({ ...seed, revision: 'published', lastBuild });
  api.launch.mockRejectedValue(Object.assign(Error('A build is running'), {status: 409}));
  await act(async () => view().start(edit, 'Add a date', 'Sales'));
  expect(view().ticket?.threadId).toBe('other-view');
  expect(view().ticket?.retryRequest).toBeUndefined();
  expect(view().ready).toBe(false);
  expect(view().launchError).toBe('A build is running');
});
