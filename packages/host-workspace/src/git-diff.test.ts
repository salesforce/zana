import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readWorkspaceDiffPatch } from './git-diff.js';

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
    for (const name of names) writeFileSync(join(cwd, name), name + ' changed\n');
    for (const name of names) {
      const [entry] = await readWorkspaceDiffPatch(join(cwd, 'sub'), { type: 'uncommitted' }, [name]);
      expect(entry?.patch).toContain('+' + name + ' changed');
    }
    writeFileSync(join(cwd, 'new[2]'), 'added\n');
    const [entry] = await readWorkspaceDiffPatch(cwd, { type: 'uncommitted' }, ['new[2]']);
    expect(entry?.patch).toContain('+added');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
