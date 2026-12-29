import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readWorkspaceDiffFiles, readWorkspaceDiffPatch } from './git-diff.js';

it('reads exact tracked paths from a nested directory and untracked files literally', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'zana-literal-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd });
  try {
    git('init', '-q');
    const names = ['route[1].ts', 'route1.ts'];
    if (process.platform !== 'win32') names.push(':foo.ts');
    mkdirSync(join(cwd, 'sub'));
    for (const name of names) writeFileSync(join(cwd, name), 'old\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial');
    const sha = git('rev-parse', 'HEAD').toString().trim();
    const [committed] = await readWorkspaceDiffPatch(join(cwd, 'sub'), { type: 'commit', sha }, ['route[1].ts']);
    expect(committed?.patch).toContain('+++ b/route[1].ts');
    expect(committed?.patch).not.toContain('route1.ts');
    for (const name of names) writeFileSync(join(cwd, name), name + ' changed\n');
    for (const name of names) {
      const [entry] = await readWorkspaceDiffPatch(join(cwd, 'sub'), { type: 'uncommitted' }, [name]);
      expect(entry?.patch).toContain('+' + name + ' changed');
    }
    writeFileSync(join(cwd, 'new[2]'), 'added\n');
    writeFileSync(join(cwd, 'new2'), 'other\nfile\n');
    const { files } = await readWorkspaceDiffFiles(cwd, { type: 'uncommitted' });
    expect(files.filter(file => file.origin === 'untracked')).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'new[2]', additions: 1 }),
      expect.objectContaining({ path: 'new2', additions: 2 })
    ]));
    const [entry] = await readWorkspaceDiffPatch(cwd, { type: 'uncommitted' }, ['new[2]']);
    expect(entry?.patch).toContain('+added');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
