// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { COMPOSER_COMMANDS_RELOAD_EVENT } from '../../lib/composer-commands-reload.js';
import { useComposerCatalog } from './use-composer-catalog.js';

const io = vi.hoisted(() => ({
  contributions: vi.fn(), native: vi.fn(), commands: vi.fn(), desktop: true,
  onApps: vi.fn(), onSkills: vi.fn(), onSocket: vi.fn(), off: vi.fn()
}));
vi.mock('../../lib/fetch-with-app-surface.js', () => ({ apiJson: io.contributions }));
vi.mock('../../lib/product-ws.js', () => ({ subscribeProductWs: io.onSocket }));
vi.mock('../../lib/app-surface.js', () => ({ hasDesktopBridge: () => io.desktop }));
vi.mock('../../lib/native-capabilities.js', () => ({ nativeCapabilities: io.native }));
vi.mock('../../lib/product-client.js', () => ({ product: {
  pluginApps: { onChanged: io.onApps }, skills: { onChanged: io.onSkills }, threads: { commands: io.commands }
} }));

const context = { projectId: 'p1', projectRoot: '/root', hostId: 'a', environmentId: 'e', hostConnected: true };
const props = { providerId: 'one', context, action: 'compact', commandsOpen: false };
const error = { current: vi.fn() };
const plugin = { pluginId: 'sample', id: 'source' };
const command = (name: string) => ({ name, description: name });
function useCatalog({ providerId, context, action, commandsOpen }: typeof props) {
  return useComposerCatalog({
    kind: 'thread', providerId, composerActions: [action], localCommands: [command('local')]
  }, context, error, commandsOpen);
}
const names = (results: ReturnType<typeof useCatalog>) => results.commands.map(row => row.name);
const settle = () => act(async () => {});

beforeEach(() => {
  vi.resetAllMocks();
  io.desktop = true;
  for (const hook of [io.onApps, io.onSkills, io.onSocket]) hook.mockReturnValue(io.off);
  io.contributions.mockResolvedValue({ mentionProviders: [plugin], pluginSkills: [{ name: 'sample', skillNames: ['tools'] }] });
  io.commands.mockResolvedValue({ commands: [
    { name: 'shared' }, { name: 'custom', providerId: 'one' }, { name: 'other', providerId: 'two' }
  ] });
  io.native.mockResolvedValue({ commands: [command('native')] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('shares identical scopes across mounted composers and merges local changes without host reads', async () => {
  const a = renderHook(useCatalog, { initialProps: props });
  const b = renderHook(useCatalog, { initialProps: props });
  await settle();
  expect(names(a.result.current)).toEqual(['/local', '/compact', '/tools', '/shared', '/custom', '/native']);
  expect(b.result.current.mentionProviders).toEqual([plugin]);
  for (let index = 0; index < 15; index++) a.rerender({ ...props, action: 'action' + index });
  expect(names(a.result.current)).toContain('/action14');
  expect(names(b.result.current)).toContain('/compact');
  const third = renderHook(useCatalog, { initialProps: props });
  await settle();
  for (const callback of [io.contributions, io.native, io.commands, io.onApps, io.onSkills, io.onSocket]) {
    expect(callback).toHaveBeenCalledOnce();
  }
  a.unmount(); b.unmount();
  expect(io.off).not.toHaveBeenCalled();
  third.unmount();
  expect(io.off).toHaveBeenCalledTimes(3);
  renderHook(useCatalog, { initialProps: props });
  await settle();
  expect(io.native).toHaveBeenCalledTimes(2);
  expect(io.contributions).toHaveBeenCalledTimes(2);
});

it('refreshes immediately on plugin, explicit reload and reconnect events and drops a superseded response', async () => {
  const initial = Promise.withResolvers<unknown>();
  io.contributions.mockReturnValueOnce(initial.promise);
  const a = renderHook(useCatalog, { initialProps: props });
  renderHook(useCatalog, { initialProps: props });
  await settle();
  expect(a.result.current.mentionProviders).toEqual([]);
  const socket = io.onSocket.mock.calls[0]![0];
  const notify = async (fn: () => void) => { await act(async () => fn()); };
  await notify(() => socket({ type: 'product:connected', payload: { reconnected: false } }));
  await notify(() => socket({ type: 'plugin-apps:changed' }));
  expect(io.native).toHaveBeenCalledTimes(1);
  await notify(io.onApps.mock.calls[0]![0]);
  await notify(() => initial.resolve({ mentionProviders: [] }));
  expect(a.result.current.mentionProviders).toEqual([plugin]);
  await notify(io.onSkills.mock.calls[0]![0]);
  await notify(() => { window.dispatchEvent(new Event(COMPOSER_COMMANDS_RELOAD_EVENT)); });
  await notify(() => socket({ type: 'product:reset' }));
  await notify(() => socket({ type: 'product:connected', payload: { reconnected: true } }));
  io.desktop = false;
  await notify(() => socket({ type: 'plugin-apps:changed' }));
  for (const callback of [io.native, io.commands, io.contributions]) expect(callback).toHaveBeenCalledTimes(6);
});

it('isolates host, project root, provider and environment, and never shows stale commands after returning', async () => {
  const a = renderHook(useCatalog, { initialProps: props });
  await settle();
  const next = Promise.withResolvers<unknown>();
  io.native.mockReturnValueOnce(next.promise);
  a.rerender({ ...props, providerId: 'two' });
  expect(names(a.result.current)).not.toContain('/native');
  await settle();
  expect(names(a.result.current)).toContain('/other');
  expect(names(a.result.current)).not.toContain('/custom');
  io.native.mockRejectedValueOnce(new Error('disconnected'));
  a.rerender(props);
  await settle();
  await act(async () => next.resolve({ commands: [command('late')] }));
  expect(names(a.result.current)).not.toContain('/native');
  expect(names(a.result.current)).not.toContain('/late');
  expect(error.current).toHaveBeenCalledWith('disconnected');
  let current = context;
  for (const change of [{ hostId: 'b' }, { projectRoot: '/another' }, { environmentId: 'f' }, { projectId: 'p2' }, { hostConnected: false }]) {
    current = { ...current, ...change };
    a.rerender({ ...props, context: current });
    await settle();
  }
  expect(io.native).toHaveBeenCalledTimes(8);
  expect(io.contributions).toHaveBeenCalledOnce();
});

it('evicts failed requests so another field can retry and its results survive the first unmount', async () => {
  for (const read of [io.native, io.commands, io.contributions]) read.mockRejectedValueOnce(new Error('offline'));
  const first = renderHook(useCatalog, { initialProps: props });
  await settle();
  expect(names(first.result.current)).toEqual(['/local','/compact']);
  const second = renderHook(useCatalog, { initialProps: props });
  await settle();
  expect(names(second.result.current)).toContain('/native');
  first.unmount();
  renderHook(useCatalog, { initialProps: props });
  await settle();
  for (const read of [io.native, io.commands, io.contributions]) expect(read).toHaveBeenCalledTimes(2);
});

it('coalesces automatic skill updates while retaining the independent plugin inventory', async () => {
  vi.useFakeTimers();
  const a = renderHook(useCatalog, { initialProps: props });
  renderHook(useCatalog, { initialProps: props });
  await settle();
  for (let i = 0; i < 5; i++) {
    await act(async () => { io.onSkills.mock.calls[0]![0](); await vi.advanceTimersByTimeAsync(300); });
  }
  expect(io.native).toHaveBeenCalledOnce();
  expect(io.commands).toHaveBeenCalledOnce();
  expect(names(a.result.current)).toEqual(['/local', '/compact', '/tools']);
  expect(a.result.current.mentionProviders).toEqual([plugin]);
  await act(async () => { await vi.advanceTimersByTimeAsync(700); });
  expect(io.native).toHaveBeenCalledTimes(2);
  expect(io.commands).toHaveBeenCalledTimes(2);
  expect(io.contributions).toHaveBeenCalledOnce();
  expect(names(a.result.current)).toContain('/native');
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds a continuous watcher storm, gives the open slash menu priority and cancels timers on unmount', async () => {
  vi.useFakeTimers();
  const field = renderHook(useCatalog, { initialProps: props });
  await settle();
  const changed = io.onSkills.mock.calls[0]![0];
  for (let i = 0; i < 6; i++) {
    await act(async () => { changed(); await vi.advanceTimersByTimeAsync(500); });
  }
  expect(io.native).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
  await act(async () => { changed(); });
  expect(io.native).toHaveBeenCalledTimes(2);
  field.rerender({ ...props, commandsOpen: true });
  await settle();
  expect(io.native).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
  expect(io.contributions).toHaveBeenCalledOnce();
  field.rerender(props);
  await act(async () => { changed(); });
  field.unmount();
  expect(vi.getTimerCount()).toBe(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(io.native).toHaveBeenCalledTimes(3);
});

it('prevents pending skill reads from publishing after a change, and a manual reload bypasses the delay', async () => {
  vi.useFakeTimers();
  const stale = Promise.withResolvers<unknown>();
  io.native.mockReturnValueOnce(stale.promise);
  const field = renderHook(useCatalog, { initialProps: props });
  await settle();
  await act(async () => { io.onSkills.mock.calls[0]![0](); });
  await act(async () => stale.resolve({ commands: [command('stale')] }));
  expect(names(field.result.current)).not.toContain('/stale');
  await act(async () => { window.dispatchEvent(new Event(COMPOSER_COMMANDS_RELOAD_EVENT)); });
  expect(io.native).toHaveBeenCalledTimes(2);
  expect(io.contributions).toHaveBeenCalledTimes(2);
  expect(names(field.result.current)).toContain('/native');
  expect(vi.getTimerCount()).toBe(0);
});
