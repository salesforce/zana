import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { githubSnapshot } from './adapters/snapshot.js';

const ref = '1'.repeat(40);
const repository = 'example/private';
const url = `https://codeload.github.com/${repository}/legacy.tar.gz/${ref}?token=short-lived`;
const signal = AbortSignal.timeout(60000);
const redirect = (location = url) => new Response(null, { status: 302, headers: { location } });
const token = 'private-source-key';

it('requires a pinned revision, repository and dedicated credential', () => {
  for (const [repo, commit, key] of [[repository, 'main', token], ['../repo', ref, token], [repository, ref, '']]) {
    expect(() => githubSnapshot(repo, commit, key)).toThrow();
  }
});

it('does not treat a signed redirect as proof that an archive exists', async () => {
  const transport = vi.fn(async (_path: string | URL | Request, _init?: RequestInit) => new Response(null, { status: 404 })).mockResolvedValueOnce(redirect());
  await expect(githubSnapshot(repository, ref, token, transport).check(signal)).rejects.toThrow('not accessible');
  expect(transport.mock.calls[1][1]).toEqual({ method: 'HEAD', redirect: 'error', signal });
});

it.each([url.replace('https:', 'http:'), url.replace('example', 'elsewhere'), url.replace(ref, '0'.repeat(40)),
  url.replace('github.com', 'github.com.invalid'), url.replace('https://', 'https://user@'), url + '#other'])('rejects an unexpected archive location %s', async location => {
  const transport = vi.fn(async () => redirect(location));
  await expect(githubSnapshot(repository, ref, token, transport).download(signal)).rejects.toThrow('Unexpected');
  expect(transport).toHaveBeenCalledTimes(1);
});

it.each(['unauthorized', 'second-redirect', 'size-header', 'size-stream', 'invalid'])('rejects %s without exposing provider output', async reason => {
  const transport = vi.fn(async () => {
    if (reason === 'second-redirect') return redirect();
    if (reason === 'size-header') return new Response('bad', { headers: { 'content-length': '20000000' } });
    if (reason === 'size-stream') return new Response(new Uint8Array(17 * 1024 * 1024));
    return new Response('sensitive response');
  }).mockResolvedValueOnce(reason === 'unauthorized' ? new Response('sensitive response', { status: 401 }) : redirect());
  await expect(githubSnapshot(repository, ref, token, transport).download(signal)).rejects.toThrow(/unavailable|large|compressed/);
});

it('keeps credentials on the API request and hashes exactly the downloaded archive', async () => {
  const bytes = gzipSync('snapshot data');
  const transport = vi.fn(async (_path: string | URL | Request, _init?: RequestInit) => new Response(new Uint8Array(bytes)))
    .mockResolvedValueOnce(redirect()).mockResolvedValueOnce(new Response(null)).mockResolvedValueOnce(redirect());
  const snapshot = githubSnapshot(repository, ref, token, transport);
  await snapshot.check(signal);
  expect(await snapshot.download(signal)).toEqual({ bytes, sha256: createHash('sha256').update(bytes).digest('hex') });
  const api = [`https://api.github.com/repos/${repository}/tarball/${ref}`, expect.objectContaining({
    redirect: 'manual', signal, headers: expect.objectContaining({ authorization: `Bearer ${token}` })
  })];
  expect(transport.mock.calls).toEqual([
    api, [new URL(url), { method: 'HEAD', redirect: 'error', signal }],
    api, [new URL(url), { redirect: 'error', signal }]
  ]);
});
