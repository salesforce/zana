import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { lintPlugins, main, usageTable } from './plugin-sandbox-lint';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

it('no shipped plugin uses more than its zcc.sandbox block declares', async () => {
  const results = await lintPlugins(root);
  expect(results.length).toBeGreaterThan(10);
  expect(results.flatMap((r) => r.failures.map((f) => `${r.plugin}: ${f.file}:${f.line} ${f.capability} ${f.detail}`))).toEqual([]);
  expect(usageTable(results)).toContain('plugin');
});

it('main prints the table and exits zero when the plugins pass', async () => {
  const lines: string[] = [];
  expect(await main(root, (text) => lines.push(text))).toBe(0);
  expect(lines.join('\n')).toContain('Plugin sandbox usage');
});
