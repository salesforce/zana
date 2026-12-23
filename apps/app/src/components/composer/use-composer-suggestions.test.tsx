// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useComposerSuggestions } from './use-composer-suggestions.js';
import { suggestionKey, type ActiveTrigger } from './types.js';

const io = vi.hoisted(() => ({
  search: vi.fn(), paths: vi.fn(), api: vi.fn(), load: vi.fn(),
  threads: [{ id: 'local', title: 'deploy service', projectId: 'p' }]
}));
vi.mock('../../lib/product-client.js', () => ({ product: { projects: { paths: io.paths }, threads: { search: io.search } } }));
vi.mock('../../lib/fetch-with-app-surface.js', () => ({ apiJson: io.api }));
vi.mock('../../thread-store.js', () => ({ useThreads: (select: (s: typeof io) => unknown) => select(io) }));

const mention = (query = '', char = '@'): ActiveTrigger => ({ char, query, kind: 'mention', from: 0, to: query.length + 1 });
const providers = [{ pluginId: 'first', id: 'a' }, { pluginId: 'second', id: 'b' }, { pluginId: 'third', id: 'c', trigger: '#' }];
const props: Parameters<typeof useComposerSuggestions>[0] = {
  trigger: mention(), projectId: 'p', hostId: 'h', threadId: 't', projects: [{ id: 'p', name: 'deploy project' }],
  commands: [{ name: '/build', description: 'build' }], commandsLoaded: true, mentionProviders: providers
};
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const item = (id: string) => ({ id, label: 'deploy ' + id });
const keys = (field: ReturnType<typeof useComposerSuggestions>) => field.suggestions.map(suggestionKey);
beforeEach(() => {
  vi.useFakeTimers();vi.resetAllMocks();
  io.api.mockResolvedValue({ items: [] });
  io.search.mockResolvedValue({ threads: [] });
  io.paths.mockResolvedValue({ paths: [{ name: 'deploy', path: 'deploy', kind: 'file' }] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('keeps local results immediate and sends only the final prefix to each matching provider and thread search', async () => {
  const { result, rerender } = renderHook(useComposerSuggestions, { initialProps: props });
  expect(keys(result.current)).toContain('thread:local');
  for (let i = 1; i <= 6; i++) {
    await tick(75);
    rerender({ ...props, trigger: mention('deploy'.slice(0, i)) });
  }
  await tick(99);
  expect(io.api).not.toHaveBeenCalled();
  expect(io.search).not.toHaveBeenCalled();
  expect(io.load).toHaveBeenCalledOnce();
  expect(io.paths).toHaveBeenCalledOnce();
  expect(keys(result.current)).toContain('path:deploy');
  await tick(1);
  expect(io.search).toHaveBeenCalledExactlyOnceWith('deploy','p', { signal: expect.anything() });
  expect(io.api).toHaveBeenCalledTimes(2);
  expect(JSON.parse(io.api.mock.calls[0]![1].body)).toEqual({ query: 'deploy', trigger: '@', projectId: 'p', threadId: 't' });
});

it('publishes providers independently, respects their order and merges valid thread rows', async () => {
  const first = Promise.withResolvers<unknown>();
  io.api.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ items: [item('fast')] });
  io.search.mockResolvedValue({ threads: [null, {}, { id: 'remote', projectId: 'p', title: 'deploy remote' }] });
  const { result } = renderHook(useComposerSuggestions, { initialProps: props });
  await tick(100);
  expect(keys(result.current)).toEqual(expect.arrayContaining(['plugin:second:b:fast', 'thread:remote', 'path:deploy']));
  await act(async () => first.resolve({ items: [item('slow')] }));
  expect(keys(result.current).slice(0,2)).toEqual(['plugin:first:a:slow', 'plugin:second:b:fast']);
});

it('aborts stale searches and ignores completions from an old scope, including providers ignoring abort', async () => {
  const old = Promise.withResolvers<unknown>();
  const prior = Promise.withResolvers<unknown>();
  io.api.mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error('offline'));
  io.search.mockReturnValueOnce(prior.promise);
  const { result, rerender, unmount } = renderHook(useComposerSuggestions, { initialProps: props });
  await tick(100);
  io.paths.mockRejectedValueOnce(new Error('host offline'));
  rerender({ ...props, projectId: 'p2', trigger: mention('deploy') });
  expect(io.search.mock.calls[0]![2].signal.aborted).toBe(true);
  expect(io.api.mock.calls[0]![1].signal.aborted).toBe(true);
  await tick(100);
  await act(async () => {
    old.resolve({ items: [item('old')] });
    prior.resolve({ threads: [{ id: 'old', title: 'deploy', projectId: 'p' }] });
  });
  expect(keys(result.current)).not.toContain('plugin:first:a:old');
  expect(keys(result.current)).not.toContain('thread:old');
  expect(keys(result.current)).not.toContain('path:deploy');
  unmount();
  expect(io.api.mock.calls.at(-1)![1].signal.aborted).toBe(true);
  expect(io.search.mock.calls.at(-1)![2].signal.aborted).toBe(true);
});

it('runs custom triggers without scanning local paths or threads and clears results on dismissal', async () => {
  io.api.mockResolvedValueOnce({ items: [item('ticket')] });
  const { result, rerender } = renderHook(useComposerSuggestions, { initialProps: { ...props, trigger: mention('', '#') } as typeof props });
  await tick(100);
  expect(io.load).not.toHaveBeenCalled();
  expect(io.paths).not.toHaveBeenCalled();
  expect(io.search).not.toHaveBeenCalled();
  expect(keys(result.current)).toEqual(['plugin:third:c:ticket']);
  rerender({ ...props, trigger: null });
  expect(result.current.menuOpen).toBe(false);
  rerender({ ...props, trigger: { ...mention('', '/'), kind: 'command' } });
  await tick(120);
  expect(result.current.suggestions[0]).toMatchObject({ kind: 'command', name: '/build' });
  expect(io.api).toHaveBeenCalledOnce();
});

it('preserves an explicitly selected local item when late plugin rows fill the menu', async () => {
  io.api.mockResolvedValueOnce({ items: ['1','2','3','4'].map(item) });
  io.paths.mockResolvedValue({ paths: Array.from({ length: 8 }, (_, n) => ({ path: 'f'+n, name: 'f'+n, kind: 'file' })) });
  const { result, rerender } = renderHook(useComposerSuggestions, { initialProps: props });
  await tick(0);
  const selectedKey = keys(result.current).at(-1)!;
  rerender({ ...props, selectedKey });
  await tick(100);
  expect(result.current.suggestions).toHaveLength(8);
  expect(keys(result.current)).toContain(selectedKey);
});

it('retains keyboard selection across a late higher-priority provider filling the plugin category', async () => {
  const slow = Promise.withResolvers<unknown>();
  io.api.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ items: [item('selected')] });
  const { result, rerender } = renderHook(useComposerSuggestions, { initialProps: props });
  await tick(100);
  const selectedKey = keys(result.current)[0]!;
  expect(selectedKey).toBe('plugin:second:b:selected');
  rerender({ ...props, selectedKey });
  await act(async () => slow.resolve({ items: ['1','2','3','4','5'].map(item) }));
  expect(keys(result.current).slice(0,4)).toEqual(['plugin:first:a:1','plugin:first:a:2','plugin:first:a:3',selectedKey]);
  rerender({ ...props, selectedKey, trigger: mention('other') });
  expect(keys(result.current)).not.toContain(selectedKey);
});
