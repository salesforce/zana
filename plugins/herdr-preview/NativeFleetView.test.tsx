// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useEffect, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PluginAgentsViewProps } from '@zana-ai/zcc-plugin-sdk/app';
import app from './app.tsx';
import type { FleetScope } from './fleet-transport';
import type { DesktopCliRecord } from './transport';

const focus = vi.fn();
vi.mock('./ProjectTerminal', () => ({
  ProjectTerminal: () => null,
  TerminalScreen: ({ shell, transport, emulator, onRetry }: any) => {
    useEffect(() => {
      emulator.current = { focus };
      const conn = transport.connect(shell, { onData: vi.fn(), onExit: vi.fn(), onReset: vi.fn() }, { cols: 128, rows: 40 });
      void conn.ready.catch(() => {});
      return () => { conn.dispose(); emulator.current = null; };
    }, [shell, transport, emulator]);
    return <div data-testid="single-native-screen"><button onClick={onRetry}>Reconnect screen</button></div>;
  },
}));
vi.mock('./TerminalThemePicker', () => ({ TerminalThemePicker: () => <button>Terminal theme</button> }));

let Surface: ComponentType<PluginAgentsViewProps>;
const project = { id: 'studio', name: 'Design Studio' };
const second = { id: 'store', name: 'Storefront' };
const list = vi.fn<(id: string) => Promise<DesktopCliRecord[]>>();
const rpc = vi.fn();
const off = vi.fn();
const updated = vi.fn();
const title = vi.fn();
const ended = vi.fn();
const row = (id: string, projectId = project.id, changes: Partial<DesktopCliRecord> = {}): DesktopCliRecord =>
  ({ id, projectId, profile: 'pi', title: id, status: 'running', ...changes });
const props = { projectId: null, projects: [project, second], members: [], schedules: [], executions: [], includeScheduled: true, searchQuery: '', onInspect: vi.fn() };
const called = (method: string) => rpc.mock.calls.filter(c => c[1] === 'desktop.fleet.' + method).map(c => c[2]);
const start = () => called('start').at(-1) as FleetScope & {cols:number;rows:number};
const waitReady = () => waitFor(() => expect((screen.getByRole('button', { name: 'Split right' }) as HTMLButtonElement).disabled).toBe(false));
let serial = 0;
function answer(_plugin: string, name: string, fields: any) {
  if (name === 'desktop.fleet.start') return { viewId: 'view-' + (++serial) };
  if (name === 'desktop.fleet.read') return { cursor: fields.cursor, text: '' };
  if (name.startsWith('desktop.fleet.')) return { ok: true };
  throw Error(name);
}
beforeEach(() => {
  vi.clearAllMocks();
  serial = 0;
  list.mockReset().mockResolvedValue([]);
  rpc.mockReset().mockImplementation(answer);
  [updated, title, ended].forEach(hook => hook.mockReturnValue(off));
  vi.stubGlobal('cc', { terminals: { list, onUpdated: updated, onTitle: title, onExit: ended } });
  vi.stubGlobal('__ZCC_PLUGIN_HOST__', { callRpc: rpc });
  const register = vi.fn();
  app.setup({ slots: { experimental_agentsView: register, navPanel: vi.fn(), projectTab: vi.fn(), threadPanelAction: vi.fn(), commandPaletteAction: vi.fn() } } as any);
  expect(register.mock.calls[0][0]).toMatchObject({ id: 'workbench', title: 'Herdr', icon: 'PanelsTopLeft' });
  Surface = register.mock.calls[0][0].component;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('opens exactly one native display with existing CLI identities and leaves all project navigation inside it', async () => {
  list.mockImplementation(async id => id === project.id ? [
    row('studio-pi'), row('shell', id, { profile: 'shell' }), row('thread', id, {capabilitySurface: {surface: 'chat'}}),
    row('outside', second.id), row('finished', id, { status:'exited' }), row('sign-in', id, { providerSignIn: {} }),
  ] : [row('stock', id, {scheduled:true})]);
  render(<Surface {...props} />);
  await waitReady();
  const area = screen.getByRole('region', {name:'Herdr project spaces'});
  expect(within(area).getAllByTestId('single-native-screen')).toHaveLength(1);
  expect(within(area).queryByRole('navigation')).toBeNull();
  expect(within(area).queryByText('Spaces')).toBeNull();
  expect(start().desktop).toEqual([
    {projectId: second.id, sessionId:'stock', title:'stock', profile:'pi', scheduled:true},
    {projectId: project.id, sessionId:'studio-pi', title:'studio-pi', profile:'pi'},
  ]);
  expect(start()).toMatchObject({cols:128,rows:40,includeScheduled:true,searchQuery:'',incomplete:false});
  expect(called('start')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button',{name:'Split below'}));
  await waitFor(() => expect(called('action')).toEqual([{viewId:'view-1',action:'splitBelow'}]));
  expect(focus).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Toggle pane zoom'}));
  await waitFor(() => expect(called('action').at(-1)?.action).toBe('toggleZoom'));
});

it('filters the mounted native agent list and synchronizes metadata and lifecycle events without creating a new display', async () => {
  list.mockImplementation(async id => id === project.id ? [row('a')] : []);
  const view = render(<Surface {...props} />);
  await waitReady();
  view.rerender(<Surface {...props} searchQuery="store" includeScheduled={false}/>);
  await waitFor(() => expect(called('sync').at(-1)).toMatchObject({viewId:'view-1',searchQuery:'store',includeScheduled:false}));
  list.mockClear().mockImplementation(async id => id === project.id ? [row('a', id, { title:'Renamed' })] : []);
  act(() => { title.mock.calls[0][0]('a'); updated.mock.calls[0][0](row('a')); });
  await waitFor(() => expect(called('sync').at(-1)?.desktop[0]?.title).toBe('Renamed'));
  expect(list.mock.calls).toEqual([[project.id]]);
  list.mockResolvedValue([]); act(() => ended.mock.calls[0][0]('a'));
  await waitFor(() => expect(called('sync').at(-1)?.desktop).toEqual([]));
  expect(called('start')).toHaveLength(1);
  view.unmount();
  expect(off).toHaveBeenCalledTimes(3);
  expect(called('close')).toEqual([{viewId:'view-1'}]);
});

it('isolates global and project pages and never starts a workspace for an unknown or empty project list', async () => {
  const view=render(<Surface {...props} projects={[]} />);
  expect(screen.getByText('Add a project in Zana to open Herdr.')).toBeTruthy();
  expect(list).not.toHaveBeenCalled(); expect(called('start')).toEqual([]);
  view.rerender(<Surface {...props} projectId="unknown"/>);
  expect(screen.getByText('This project is unavailable.')).toBeTruthy();
  view.rerender(<Surface {...props} projectId={second.id}/>);
  await waitReady();
  expect(list.mock.calls).toEqual([[second.id]]);
  expect(start().projectId).toBe(second.id);
  view.rerender(<Surface {...props}/>);
  await waitReady();
  expect(start().projectId).toBeUndefined();
  expect(called('close')).toEqual([{viewId:'view-1'}]);
});

it('keeps available agents on partial discovery and retries through the desktop inventory', async () => {
  list.mockImplementation(async id => { if (id === second.id) throw Error('offline'); return [row('a')]; });
  render(<Surface {...props} />);
  await waitReady();
  expect(start().incomplete).toBe(true);
  expect(start().desktop).toHaveLength(1);
  expect(screen.getByText('Some CLI agents are unavailable.')).toBeTruthy();
  list.mockResolvedValue([]);
  fireEvent.click(screen.getByRole('button',{name:'Retry'}));
  await waitFor(() => expect(called('sync').at(-1)?.incomplete).toBe(false));
  expect(screen.queryByText('Some CLI agents are unavailable.')).toBeNull();
  expect(called('start')).toHaveLength(1);
});

it('supports native-only hosts, shows control errors, and reconnects only the display', async () => {
  vi.stubGlobal('cc', {});
  rpc.mockImplementation((p,n,f) => {if(n==='desktop.fleet.action') throw Error('Pane no longer exists');return answer(p,n,f);});
  render(<Surface {...props} />);
  await waitReady();
  expect(start().desktop).toEqual([]);
  expect(list).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Split right'}));
  await screen.findByText('Pane no longer exists');
  fireEvent.click(screen.getByRole('button',{name:'Reconnect screen'}));
  await waitFor(() => expect(called('start')).toHaveLength(2));
  expect(called('close')).toEqual([{viewId:'view-1'}]);
});

it('retries partial native discovery on the same display when desktop inventory is unavailable', async () => {
  vi.stubGlobal('cc', {});
  let incomplete = true;
  rpc.mockImplementation((plugin, method, fields) => {
    const result = answer(plugin, method, fields);
    return ['desktop.fleet.start', 'desktop.fleet.sync'].includes(method) ? { ...result, incomplete } : result;
  });
  render(<Surface {...props} />);
  await waitReady();
  await screen.findByText('Some CLI agents are unavailable.');
  incomplete = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByText('Some CLI agents are unavailable.')).toBeNull());
  expect(called('sync').at(-1)).toMatchObject({ viewId: 'view-1' });
  expect(called('start')).toHaveLength(1);
});

it('bounds the desktop reads across a large catalogue and rediscovers new agents after a hidden window becomes visible', async () => {
  vi.useFakeTimers();
  let concurrent=0, peak=0;
  const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
  try {
    const projects=Array.from({length:98}, (_,i)=>({id:'p'+i,name:'Project '+i}));
    list.mockImplementation(async id=>{ peak=Math.max(peak,++concurrent); await Promise.resolve(); concurrent--; return id==='p97'?[row('pi',id)]:[]; });
    render(<Surface {...props} projects={projects}/>);
    await act(async()=>{});
    expect(peak).toBeLessThanOrEqual(4); expect(list).toHaveBeenCalledTimes(98); expect(start().desktop).toHaveLength(1);
    hidden.mockReturnValue(true); act(()=>document.dispatchEvent(new Event('visibilitychange')));
    await act(async()=>{await vi.advanceTimersByTimeAsync(8200);});
    expect(list).toHaveBeenCalledTimes(98);
    hidden.mockReturnValue(false); act(()=>document.dispatchEvent(new Event('visibilitychange')));
    await act(async()=>{await vi.advanceTimersByTimeAsync(300);});
    expect(list).toHaveBeenCalledTimes(196); expect(called('start')).toHaveLength(1);
  } finally {hidden.mockRestore();}
});
