// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useComposerSuggestions } from './use-composer-suggestions.js';

const h = vi.hoisted(() => ({ paths: vi.fn(), store: { threads: [], load: vi.fn() } }));
vi.mock('../../thread-store.js', () => ({ useThreads: (select: (s: typeof h.store) => unknown) => select(h.store) }));
vi.mock('../../lib/fetch-with-app-surface.js', () => ({ apiJson: async () => ({}) }));
vi.mock('../../lib/product-client.js', () => ({ product: {
  projects: { paths: h.paths }, threads: { search: async () => ({ threads: [] }) },
  pluginApps: { onChanged: () => () => {} }
} }));
afterEach(cleanup);

it('reloads @ paths when only the environment changes and ignores a late reply from the first folder', async () => {
  let finish!: (reply: unknown) => void;
  const files = (name: string) => ({ paths: [{ name, kind: 'file', path: name }] });
  h.paths.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(files('second.txt'));
  const args = {
    trigger: { kind: 'mention' as const, char: '@', query: '', from: 0, to: 1 },
    projectId: 'p', hostId: 'h', projects: [], commands: [], commandsLoaded: true, mentionProviders: []
  };
  const { result, rerender } = renderHook((environmentId: string) => useComposerSuggestions({ ...args, environmentId }),
    { initialProps: 'first' });
  rerender('second');
  expect(h.paths.mock.calls).toEqual(['first', 'second'].map(environmentId =>
    ['p', { limit: 200, hostId: 'h', environmentId }]));
  await waitFor(() => expect(JSON.stringify(result.current.suggestions)).toContain('second.txt'));
  await act(async () => finish(files('first.txt')));
  expect(JSON.stringify(result.current.suggestions)).not.toContain('first.txt');
});
