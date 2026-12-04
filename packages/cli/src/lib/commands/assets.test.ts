import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCli } from '../run-cli.js';

const key = 'zpa_' + 'a'.repeat(43);
const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const file = {
  id: 'id1',
  path: 'sales/brief',
  version: 2,
  latestVersion: 2,
  byteCount: 3,
  sha256: hash('abc')
};
const limits = { inlineBytes: 4, maxFileBytes: 64, directUpload: true };
const project = { id: 'project-a', name: 'Acme', organizationName: 'Sales', scope: 'write' };
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zcc-assets-cli-'));
  vi.stubEnv('ZCC_ASSET_TOKEN', key);
  vi.stubEnv('ZCC_ASSET_ORIGIN', 'https://connect.example');
  vi.stubEnv('ZCC_SERVER_URL', 'https://unrelated.example');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});
function run(args: string[], fetchImpl = vi.fn<typeof fetch>()) {
  return runCli(['node', 'zcc', 'assets', ...args], { fetchImpl });
}
const replies = (...responses: unknown[]) => {
  const fn = vi.fn<typeof fetch>();
  for (const item of responses)
    fn.mockResolvedValueOnce(item instanceof Response ? item : Response.json(item));
  return fn;
};

it('validates commands offline, including versions, required fields and mutually exclusive actions', async () => {
  expect((await run(['--help'])).stdout).toContain('assets revise');
  for (const args of [
    [],
    ['unknown'],
    ['list', '--out', 'x'],
    ['list', 'extra'],
    ['download', 'f'],
    ['revise', 'f', 'x'],
    ['publish', 'x'],
    ['publish', 'x', '--path', 'x', '--request-id', 'bad'],
    ['show', 'f', '--version', '0'],
    ['comment', 'f', '--body', 'hello'],
    ['comment', 'f', '--version', '1']
  ]) {
    const result = await run([...args, '--json']);
    expect(result.exitCode, args.join(' ')).toBe(2);
    expect(JSON.parse(result.stderr!)).toHaveProperty('error');
  }
  vi.stubEnv('ZCC_ASSET_TOKEN', '');
  expect((await run(['list'])).exitCode).toBe(5);
});

it('contacts only the configured Connect origin, sends the project key, and prints readable listings', async () => {
  const fetcher = replies(
    project,
    { folders: [{ path: 'more' }], files: [file] },
    { versions: [{ ...file, authorId: 'agent:key', updatedAt: 0 }] },
    file
  );
  expect((await run(['project'], fetcher)).stdout).toContain('Sales / Acme');
  expect((await run(['list', '--directory', 'sales'], fetcher)).stdout).toContain('sales/brief\tv2\tid1');
  expect((await run(['history', 'id1'], fetcher)).stdout).toContain('agent:key');
  expect(JSON.parse((await run(['show', 'id1', '--version', '2', '--json'], fetcher)).stdout).sha256).toBe(
    file.sha256
  );
  for (const [url, init] of fetcher.mock.calls) {
    expect(new URL(String(url)).origin).toBe('https://connect.example');
    expect(init).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + key }
    });
    expect(new Headers(init?.headers).has('cookie')).toBe(false);
  }
  expect(String(fetcher.mock.calls[1][0])).toContain('directory=sales');
  expect(String(fetcher.mock.calls[3][0])).toContain('version=2');
  for (const origin of [
    'http://remote.example',
    'https://connect.example/path',
    'https://user@example.test'
  ]) {
    vi.stubEnv('ZCC_ASSET_ORIGIN', origin);
    expect((await run(['project'], fetcher)).exitCode).toBe(1);
  }
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it('verifies downloads before publishing a local path and preserves existing files on every failure', async () => {
  const output = join(dir, 'brief.txt');
  const dl = (bytes: string | null, meta = file) =>
    run(['download', 'id1', '--out', output, '--json'], replies(meta, new Response(bytes)));
  for (const data of [null, 'ab', 'abcd', 'xyz']) {
    expect((await dl(data)).exitCode).toBe(1);
    expect(await readdir(dir)).toEqual([]);
  }
  expect(JSON.parse((await dl('abc')).stdout)).toMatchObject({ version: 2, sha256: file.sha256 });
  expect((await dl('xyz', { ...file, sha256: hash('xyz') })).exitCode).toBe(1);
  expect(await readFile(output, 'utf8')).toBe('abc');
  expect(await readdir(dir)).toEqual(['brief.txt']);
});

it('preserves version preconditions, streams object uploads without credentials and supports committed retries', async () => {
  const source = join(dir, 'brief');
  await writeFile(source, 'revision');
  const requestId = '00112233-4455-6677-8899-aabbccddeeff';
  const offer = {
    uploadId: 'u1',
    upload: {
      method: 'PUT',
      url: 'https://storage.example/file',
      headers: { authorization: 'discard', cookie: 'discard' }
    }
  };
  const args = ['revise', file.id, source, '--expected-version', '2', '--request-id', requestId];
  const result = { ...file, version: 3 };
  const fetcher = replies(
    project,
    file,
    { uploadLimits: limits },
    offer,
    new Response(null, { status: 200 }),
    result
  );
  expect(JSON.parse((await run(args, fetcher)).stdout)).toEqual(result);
  expect(JSON.parse(String(fetcher.mock.calls[3][1]?.body))).toMatchObject({
    projectId: project.id,
    fileId: file.id,
    path: file.path,
    expectedVersion: 2,
    requestId,
    sha256: hash('revision')
  });
  const put = fetcher.mock.calls[4][1];
  expect(put).toMatchObject({ redirect: 'error', credentials: 'omit', method: 'PUT' });
  expect([...new Headers(put?.headers).keys()]).toEqual([]);
  const retry = replies(project, file, { uploadLimits: limits }, { uploadId: 'u1', published: result });
  expect(JSON.parse((await run(args, retry)).stdout)).toEqual(result);
  expect(retry).toHaveBeenCalledTimes(4);
  const failed = replies(project, file, { uploadLimits: limits }, offer, new Response(null, { status: 500 }));
  expect((await run(args, failed)).exitCode).toBe(1);
  expect(failed).toHaveBeenCalledTimes(5);
  const denied = await run(['publish', source, '--path', 'x'], replies({ ...project, scope: 'read' }));
  expect(denied.exitCode).toBe(5);
  expect((await run(['publish', dir, '--path', 'x'], replies(project))).exitCode).toBe(2);
});

it('submits version-specific comments, handles empty listings and preserves server errors in JSON', async () => {
  const fetcher = replies({ id: 'comment' }, { folders: [], files: [] });
  expect((await run(['comment', 'id1', '--version', '1', '--body', 'reviewed'], fetcher)).exitCode).toBe(0);
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
    fileId: 'id1',
    version: 1,
    body: 'reviewed'
  });
  expect((await run(['list'], fetcher)).stdout.trim()).toBe('No assets.');
  for (const [status, code] of [
    [401, 5],
    [403, 5],
    [404, 3],
    [409, 4],
    [429, 4],
    [503, 1]
  ]) {
    const result = await run(
      ['history', 'id1', '--json'],
      replies(Response.json({ error: 'server_code' }, { status }))
    );
    expect(result.exitCode).toBe(code);
    expect(JSON.parse(result.stderr!)).toEqual({ status, error: 'server_code' });
    expect(result.stdout).toBe('');
  }
});
