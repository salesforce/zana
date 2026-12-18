import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { checkoutOrigin } from './checkout-identity.js';
import { inspectDirectories } from './inspect-directories.js';

it.each([
  ['https://private:secret@EXAMPLE.org/Team/Repo.git/?token=private#ref', 'example.org/Team/Repo'],
  ['git@EXAMPLE.ORG:Team/Repo.git', 'example.org/Team/Repo'],
  ['ssh://user@example.org:22/Team/Repo.git', 'example.org/Team/Repo'],
  ['ssh://user@example.org:2222/Team/Repo.git', 'example.org:2222/Team/Repo'],
  ['file:///private/repo', null], ['/Users/me/private/repo', null], ['git://example.org/', null],
  ['https://example.org/secret@Team/Repo', null], ['https://example.org/a\nhttps://example.org/b', null],
  ['https://example.org/' + 'a'.repeat(1025), null], ['https://example.org/Team/%20repo', null],
  ['bad', null], ['', null]
])('normalizes %s', (raw, result) => expect(checkoutOrigin(raw!)).toBe(result));

it('reads only the selected Git root and never returns raw origin credentials', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'identity-')));
  const repo = join(dir, 'repo');
  const nested = join(repo, 'nested');
  const link = join(dir, 'link');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
  const inspect = async (path: string) => (await inspectDirectories([path], true)).directories[0];
  try {
    mkdirSync(nested, { recursive: true });
    symlinkSync(repo, link, 'dir');
    await expect(inspectDirectories([repo, link], true)).rejects.toThrow('Choose one checkout');
    expect((await inspect(repo)).checkout?.origin).toBeNull();
    git('init', '-q');
    git('remote', 'add', 'origin', 'https://user:secret@example.org/team/repo.git?token=hidden');
    const result = await inspect(link);
    expect(result).toMatchObject({ path: repo, checkout: { origin: 'example.org/team/repo' } });
    expect(JSON.stringify(result)).not.toMatch(/secret|hidden|user:/);
    expect((await inspect(nested)).checkout?.origin).toBeNull();
    expect((await inspectDirectories([repo])).directories[0]).not.toHaveProperty('checkout');
    git('remote', 'set-url', 'origin', 'git@example.org:team/repo.git');
    expect((await inspect(repo)).checkout).toEqual(result.checkout);
    git('remote', 'set-url', 'origin', 'git@example.org:team/fork.git');
    expect((await inspect(repo)).checkout?.fingerprint).not.toEqual(result.checkout?.fingerprint);
    git('remote', 'set-url', '--add', 'origin', 'git@example.org:team/repo.git');
    expect((await inspect(repo)).checkout?.origin).toBeNull();
  } finally { rmSync(dir, { force: true, recursive: true }); }
});
