import { expect, it, vi } from 'vitest';
import { runCli } from '../run-cli.js';

const source = { id: 'extra', hostId: 'build', path: '/srv/Store Front', createdAt: 100 };
const project = { id: 'api:demo', sources: [source], other: 'private' };
const add = ['add', project.id, '--machine', 'build', '--path=/link/repo'];
const remove = ['remove', project.id, source.id];

function fixture(body: unknown, status = 200) {
  const fetchImpl = vi.fn(async (_input: URL | RequestInfo, _init?: RequestInit) => Response.json(body, { status }));
  const run = (...args: string[]) => runCli(['node', 'zcc', 'project', 'source', ...args], {
    dataDir: '/unused', serverUrl: 'http://fixture.invalid', fetchImpl
  });
  return { run, fetchImpl };
}

it('lists only checkout metadata in text and JSON', async () => {
  const { run, fetchImpl } = fixture({ sources: [{ ...source, other: 'private' }] });
  expect(JSON.parse((await run('list', project.id, '--json')).stdout)).toEqual({ sources: [source] });
  expect((await run('list', project.id)).stdout).toBe('extra\tbuild\t/srv/Store Front\n');
  expect(String(fetchImpl.mock.calls[0][0])).toBe('http://fixture.invalid/api/v1/projects/api%3Ademo/sources');
  expect(fetchImpl.mock.calls[0][1]?.method).toBe('GET');
});

it('requires an explicit registration receipt before displaying its canonical path', async () => {
  const { run, fetchImpl } = fixture({ project, source }, 201);
  expect(JSON.parse((await run(...add, '--json')).stdout)).toEqual({ source });
  expect(fetchImpl.mock.calls[0][1]).toMatchObject({ method: 'POST', body: JSON.stringify({ hostId: 'build', path: '/link/repo' }) });
  expect((await fixture({ project }, 201).run(...add)).stderr).toContain('Registration unconfirmed');
});

it('prints each checkout on a separate line even for paths with spaces', async () => {
  const { run } = fixture({ sources: [source, { ...source, id: 'other', hostId: 'mac' }] });
  expect((await run('list', project.id)).stdout).toBe('extra\tbuild\t/srv/Store Front\nother\tmac\t/srv/Store Front\n');
});

it('sets and displays the verified default, and reports a missing registration', async () => {
  const receipt = { projectId: project.id, defaultSourceId: source.id };
  const { run, fetchImpl } = fixture(receipt);
  expect(JSON.parse((await run('default', project.id, source.id, '--json')).stdout)).toEqual(receipt);
  expect(fetchImpl.mock.calls[0][1]).toMatchObject({ method: 'POST', body: JSON.stringify({ sourceId: source.id }) });
  expect(String(fetchImpl.mock.calls[0][0])).toMatch(/sources\/default$/);
  const list = fixture({ sources: [source], defaultSourceId: source.id });
  expect((await list.run('list', project.id)).stdout).toContain('\tdefault');
  const missing = fixture({ sources: [], defaultSourceId: source.id });
  expect(JSON.parse((await missing.run('list', project.id, '--json')).stdout).defaultMissing).toBe(true);
  expect((await missing.run('list', project.id)).stdout).toContain('unavailable');
  expect((await fixture({ sources: [], defaultSourceId: '../bad' }).run('list', project.id)).exitCode).toBe(1);
  expect((await run('default', project.id, 'original:api:demo')).exitCode).toBe(1);
  expect((await run('default', project.id, '../bad')).exitCode).toBe(2);
  expect((await fixture({}, 403).run('default', project.id, source.id)).exitCode).toBe(5);
});

it('unregisters only the specified extra source', async () => {
  const { run, fetchImpl } = fixture({ project: { ...project, sources: [] } });
  expect(JSON.parse((await run(...remove, '--json')).stdout)).toEqual({ projectId: project.id, removed: 'extra' });
  expect(String(fetchImpl.mock.calls[0][0])).toMatch(/sources\/extra$/);
  expect(fetchImpl.mock.calls[0][1]?.method).toBe('DELETE');
});

it('refuses ambiguous, malformed and destructive requests locally', async () => {
  const { run, fetchImpl } = fixture({});
  for (const args of [[], ['list', '..'], ['list', 'repo', 'unexpected'], ['remove', 'repo', 'original:repo'],
    ['remove', 'repo', '../extra'], [...remove, '--force'], ['add', 'repo', '--machine', 'host', '--path', 'relative'],
    ['add', 'repo', '--path', '/ok'], [...add, '--machine=other'], [...add, '--bad'], ['add', 'repo', '--machine']]) {
    expect((await run(...args)).exitCode).toBe(2);
  }
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('rejects malformed or unrelated receipts and propagates refusals without retrying', async () => {
  for (const [args, body] of [
    [['list', project.id], {}], [['list', project.id], { sources: [null] }],
    [add, { project, source: { ...source, hostId: 'other' } }], [remove, { project }], [remove, {}]
  ] as const) expect((await fixture(body).run(...args)).exitCode).toBe(1);
  for (const args of [add, remove, ['list', project.id]]) {
    const { run, fetchImpl } = fixture({ error: 'Access refused' }, 403);
    expect(await run(...args)).toMatchObject({ exitCode: 5, stderr: expect.stringContaining('Access refused') });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  }
});
