import { expect, it, vi } from 'vitest';
import { runCli } from '../run-cli.js';

it('prints Views and forwards a typed patch with its revision to the product API', async () => {
  const revision = 'a'.repeat(64);
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ views: [{ id: 'local-test', name: 'Desk', source: 'personal', hidden: true }] }))
    .mockResolvedValueOnce(Response.json({ view: { id: 'local-test', name: 'New desk' } }));
  const run = (...args: string[]) => runCli(['node', 'zcc', 'views', ...args], { fetchImpl, serverUrl: 'http://localhost:8780' });
  expect((await run('list')).stdout).toContain('local-test\tDesk\tpersonal\thidden');
  expect(JSON.parse((await run('update', 'local-test', '{"name":"New desk"}', '--revision', revision, '--json')).stdout)).toEqual({
    view: { id: 'local-test', name: 'New desk' },
  });
  expect(JSON.parse(fetchImpl.mock.calls[1]![1]!.body as string)).toEqual({
    action: 'update', id: 'local-test', patch: { name: 'New desk' }, revision,
  });
});

it('rejects malformed patches and deletion without confirmation before making a request', async () => {
  const fetchImpl = vi.fn<typeof fetch>();
  for (const args of [['update', 'local-test', '{bad'], ['delete', 'local-test'], ['get', ''], ['list', 'extra']]) {
    expect((await runCli(['node', 'zcc', 'views', ...args], { fetchImpl })).exitCode).toBe(2);
  }
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('lists Views by default and forwards duplication and confirmed deletion', async () => {
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ views: [{ id: 'default', name: 'Default', source: 'built-in', hidden: false, startup: true }] }))
    .mockResolvedValueOnce(Response.json({ view: { id: 'local-copy', name: 'Copy' } }))
    .mockResolvedValueOnce(Response.json({ deleted: 'local-copy' }));
  const run = (...args: string[]) => runCli(['node', 'zcc', 'views', ...args], { fetchImpl, serverUrl: 'http://localhost:8780' });
  expect((await run()).stdout).toContain('default\tDefault\tbuilt-in\tvisible\tstartup');
  expect((await run('duplicate', 'default', 'Copy')).exitCode).toBe(0);
  expect((await run('delete', 'local-copy', '--confirm')).exitCode).toBe(0);
  const requests = fetchImpl.mock.calls.map(([, options]) => JSON.parse(options!.body as string));
  expect(requests).toEqual([
    { action: 'list' },
    { action: 'duplicate', id: 'default', name: 'Copy' },
    { action: 'delete', id: 'local-copy', confirmDelete: true },
  ]);
});
