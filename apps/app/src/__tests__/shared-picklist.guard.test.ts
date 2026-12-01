import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('uses themed picklists throughout the renderer and bundled plugin views', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const sources = execFileSync('git', [
    'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    'apps/app/src', 'packages/ui/src', 'plugins'
  ], { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }).split('\0').filter(path =>
    /\.(tsx|jsx)$/.test(path) &&
    !/\.(test|spec|stories)\.[jt]sx$|\/(vendor|__tests__|__fixtures__|fixtures|dist)\//.test(path)
  );
  const nativePickers = sources.filter(path => {
    const file = join(root, path);
    return existsSync(file) && /<select(?=[\s/>])/.test(readFileSync(file, 'utf8'));
  });
  expect(nativePickers, 'Use PopoverPicklist for in-app single-choice fields').toEqual([]);
});
