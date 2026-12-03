// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { saveTerminalTheme, terminalThemeOptions, watchTerminalAppearance, watchTerminalTheme } from './terminal-appearance';

const watch = vi.fn();
afterEach(() => {
  delete document.documentElement.dataset.theme;
  delete (window as any).cc;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  watch.mockClear();
});

it('uses the native palettes, bounds the font size and ignores a stale config response', async () => {
  let update!: (data: object) => void;
  let loaded!: (data: object) => void;
  const off = vi.fn();
  (window as any).cc = {config: {
    get: () => new Promise(resolve => { loaded = resolve; }),
    onChanged: (cb: typeof update) => { update = cb; return off; },
  }};
  document.documentElement.dataset.theme = 'light';
  const stop = watchTerminalAppearance(document, watch);
  expect(watch).toHaveBeenLastCalledWith(13, expect.objectContaining({background:'#ffffff'}));
  update({fontSize:23, terminalTheme:'nord'});
  loaded({fontSize:11, terminalTheme:'dracula'});
  await Promise.resolve();
  expect(watch).toHaveBeenLastCalledWith(20, expect.objectContaining({background:'#2e3440'}));
  update({fontSize:8, terminalTheme:'auto'});
  document.documentElement.dataset.theme = 'dark';
  await vi.waitFor(() => expect(watch).toHaveBeenLastCalledWith(10, expect.objectContaining({background:'#1e1e1e'})));
  stop();
  expect(off).toHaveBeenCalledOnce();
});

it('loads web preferences and releases the request on unmount', async () => {
  const prefs = { ok:true, json: async () => ({ config:{fontSize:16,terminalTheme:'dracula'} }) };
  const fetcher = vi.fn(async () => prefs);
  vi.stubGlobal('fetch', fetcher);
  const stop = watchTerminalAppearance(document, watch);
  if (['http:', 'https:'].includes(document.location.protocol)) {
    await vi.waitFor(() => expect(watch).toHaveBeenLastCalledWith(16, expect.objectContaining({background:'#282a36'})));
    expect(fetcher).toHaveBeenCalledWith('/api/v1/config', expect.objectContaining({mode:'same-origin'}));
  }
  stop();
});

it('shares one host subscription across the live terminal and read-only surfaces', async () => {
  let update!: (next: object) => void;
  const off = vi.fn();
  const config = {
    get: vi.fn(async () => ({fontSize: 16, terminalTheme: 'nord'})),
    onChanged: vi.fn((listener: typeof update) => { update = listener; return off; }),
  };
  (window as any).cc = { config };
  const preview = vi.fn();
  const stopLive = watchTerminalAppearance(document, watch);
  const stopPreview = watchTerminalAppearance(document, preview);
  await vi.waitFor(() => expect(preview).toHaveBeenLastCalledWith(16, expect.objectContaining({ background: '#2e3440' })));
  expect(config.onChanged).toHaveBeenCalledTimes(1);
  expect(config.get).toHaveBeenCalledTimes(1);
  const count = preview.mock.calls.length;
  update({fontSize: 16, terminalTheme: 'nord', theme: 'light'});
  expect(preview).toHaveBeenCalledTimes(count);
  stopLive();
  update({fontSize: 14, terminalTheme: 'auto', theme: 'light'});
  expect(preview).toHaveBeenLastCalledWith(14, expect.objectContaining({ background: '#ffffff' }));
  expect(off).not.toHaveBeenCalled();
  stopPreview();
  stopLive();
  expect(off).toHaveBeenCalledOnce();
});

it('refreshes web settings when the window returns and stops after the last view closes', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: false })
    .mockResolvedValue({ ok: true, json: async () => ({ config: {fontSize: 19, terminalTheme: 'one-dark'} }) });
  vi.stubGlobal('fetch', fetcher);
  const stop = watchTerminalAppearance(document, watch);
  await Promise.resolve();
  window.dispatchEvent(new Event('focus'));
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => expect(watch).toHaveBeenLastCalledWith(19, expect.objectContaining({background: '#282c34'})));
  expect(fetcher).toHaveBeenCalledTimes(2);
  stop();
  window.dispatchEvent(new Event('focus'));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

it('lists exactly the palettes supported by the host Settings picker', async () => {
  const module = pathToFileURL(resolve(process.cwd(), 'packages/domain/src/terminal-themes.ts')).href;
  const { TERMINAL_THEME_OPTIONS } = await import(/* @vite-ignore */ module) as { TERMINAL_THEME_OPTIONS: {id: string; label: string}[] };
  expect(terminalThemeOptions).toEqual(TERMINAL_THEME_OPTIONS.map(({id, label}) => ({value:id, label})));
});

it('distinguishes Auto from an explicit matching palette and writes only the chosen preference', async () => {
  const loaded = deferred<object>();
  let update!: (prefs: object) => void;
  const off = vi.fn();
  const config = { get: () => loaded.promise, onChanged: (listener: typeof update) => { update = listener; return off; },
    set: vi.fn(async (patch: object) => ({...patch, fontSize:15})) };
  (window as any).cc = {config};
  document.documentElement.dataset.theme = 'dark';
  const chosen = vi.fn();
  const stopTheme = watchTerminalTheme(document, chosen);
  const stopLive = watchTerminalAppearance(document, watch);
  expect(chosen).toHaveBeenLastCalledWith('auto');
  expect(config.set).not.toHaveBeenCalled();
  await saveTerminalTheme(document, 'github-dark');
  expect(config.set.mock.calls).toEqual([[{terminalTheme:'github-dark'}]]);
  expect(chosen).toHaveBeenLastCalledWith('github-dark');
  expect(watch).toHaveBeenLastCalledWith(15, expect.objectContaining({background:'#1e1e1e'}));
  loaded.resolve({terminalTheme:'dracula'});
  await Promise.resolve();
  expect(chosen).toHaveBeenLastCalledWith('github-dark');
  const count = watch.mock.calls.length;
  update({terminalTheme:'auto', fontSize:15});
  expect(chosen).toHaveBeenLastCalledWith('auto');
  expect(watch).toHaveBeenCalledTimes(count);
  stopTheme(); stopTheme(); stopLive();
  expect(off).toHaveBeenCalledTimes(1);
});

it('serializes choices across controls and keeps the host preference when a newer event beats an older reply', async () => {
  const first = deferred<object>(), second = deferred<object>();
  let changed!: (prefs: object) => void;
  const off = vi.fn();
  const config = { get: async () => ({terminalTheme:'auto'}), onChanged: (cb: typeof changed) => { changed = cb; return off; },
    set: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise) };
  (window as any).cc = {config};
  const chosen = vi.fn(), stop = watchTerminalTheme(document, chosen);
  const one = saveTerminalTheme(document,'dracula'), two = saveTerminalTheme(document,'nord');
  await vi.waitFor(() => expect(config.set.mock.calls).toEqual([[{terminalTheme:'dracula'}]]));
  changed({terminalTheme:'monokai'});
  first.resolve({terminalTheme:'dracula'});
  await one;
  expect(chosen).toHaveBeenLastCalledWith('monokai');
  expect(config.set.mock.calls[1]).toEqual([{terminalTheme:'nord'}]);
  stop();
  expect(off).not.toHaveBeenCalled();
  second.resolve({terminalTheme:'nord'});
  await two;
  expect(off).toHaveBeenCalledTimes(1);
});

it('merges an acknowledged choice without rolling back a concurrent font update', async () => {
  const reply = deferred<object>();
  let changed!: (prefs: object) => void;
  const set = vi.fn(() => reply.promise);
  (window as any).cc = {config: {get: async () => ({terminalTheme:'auto'}), set,
    onChanged: (cb: typeof changed) => { changed = cb; return vi.fn(); }}};
  const stop = watchTerminalAppearance(document, watch);
  const pending = saveTerminalTheme(document, 'nord');
  await vi.waitFor(() => expect(set).toHaveBeenCalled());
  changed({terminalTheme:'auto',fontSize:19});
  reply.resolve({terminalTheme:'nord',fontSize:12});
  await pending;
  expect(watch).toHaveBeenLastCalledWith(19, expect.objectContaining({background:'#2e3440'}));
  stop();
});

it('updates every observing surface from the acknowledged web PATCH and revalidates on later focus', async () => {
  const initial = deferred<object>();
  const fetcher = vi.fn().mockReturnValueOnce(initial.promise).mockResolvedValueOnce({
    ok:true, json: async () => ({config:{terminalTheme:'nord',fontSize:18}}),
  }).mockResolvedValueOnce({ok:true, json:async () => ({config:{terminalTheme:'dracula',fontSize:17}})});
  vi.spyOn(window, 'fetch').mockImplementation(fetcher);
  const ids = vi.fn(), stopTheme = watchTerminalTheme(document, ids), stopLive = watchTerminalAppearance(document, watch);
  await saveTerminalTheme(document,'nord');
  expect(fetcher.mock.calls[1][0]).toBe('/api/v1/config');
  expect(fetcher.mock.calls[1][1]).toMatchObject({method:'PATCH',mode:'same-origin',credentials:'same-origin',redirect:'error',
    headers:{'content-type':'application/json'},body:JSON.stringify({terminalTheme:'nord'})});
  expect(ids).toHaveBeenLastCalledWith('nord');
  expect(watch).toHaveBeenLastCalledWith(18, expect.objectContaining({background:'#2e3440'}));
  initial.resolve({ok:true,json:async () => ({config:{terminalTheme:'monokai'}})});
  await new Promise(done => setTimeout(done, 0));
  expect(ids).toHaveBeenLastCalledWith('nord');
  window.dispatchEvent(new Event('focus'));
  await vi.waitFor(() => expect(ids).toHaveBeenLastCalledWith('dracula'));
  stopTheme(); stopLive();
});

it('rejects unsupported IDs, HTTP errors and unconfirmed writes without publishing them', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({config:{terminalTheme:'auto'}})})
    .mockResolvedValueOnce({ok:false}).mockResolvedValueOnce({ok:true,json:async()=>({config:{terminalTheme:'auto'}})});
  vi.spyOn(window, 'fetch').mockImplementation(fetcher);
  const chosen = vi.fn(), stop = watchTerminalTheme(document, chosen);
  await expect(saveTerminalTheme(document, 'foreign-theme')).rejects.toThrow(/choose/i);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(saveTerminalTheme(document, 'nord')).rejects.toThrow(/could not save/i);
  await expect(saveTerminalTheme(document, 'nord')).rejects.toThrow(/did not confirm/i);
  expect(chosen.mock.calls).toEqual([['auto']]);
  stop();
  const other = document.implementation.createHTMLDocument();
  await expect(saveTerminalTheme(other, 'nord')).rejects.toThrow(/unavailable/i);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('bounds a hung desktop save and releases its temporary observer', async () => {
  vi.useFakeTimers();
  const off = vi.fn(), pending = deferred<object>();
  (window as any).cc = {config:{get:async () => ({}),set:() => pending.promise,onChanged:() => off}};
  const failed = expect(saveTerminalTheme(document,'nord')).rejects.toThrow(/too long to confirm/);
  await vi.advanceTimersByTimeAsync(5000);
  await failed;
  expect(off).toHaveBeenCalledTimes(1);
  pending.resolve({terminalTheme:'nord'});
});
