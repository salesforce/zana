import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// #1214 PR 8: the hub shows "Not sandboxed: runs programs you choose" for every plugin with a `zcc.sandbox.exception`.
// Pinning the list means a new exception is a deliberate, reviewed security claim, not a silent one.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED = [
  'browser-automation', 'herdr-preview', 'provider-acp', 'provider-afcode', 'provider-claude-code', 'provider-codex', 'provider-pi', 'storage-retention'
];

it('exactly these shipped plugins declare a sandbox exception', () => {
  const found: string[] = [];
  for (const name of readdirSync(join(root, 'plugins'))) {
    const file = join(root, 'plugins', name, 'package.json');
    if (!existsSync(file)) continue;
    const sandbox = JSON.parse(readFileSync(file, 'utf8'))?.zcc?.sandbox;
    if (sandbox && typeof sandbox.exception === 'string') found.push(name);
  }
  expect(found.sort()).toEqual([...EXPECTED].sort());
});
