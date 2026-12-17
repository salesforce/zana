import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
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

describe('lintPlugins policy on a synthetic tree', () => {
  const dirs: string[] = [];
  afterEach(() => { dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })); });
  const tree = (plugins: Record<string, { zcc?: Record<string, unknown>; server?: string; rawPackage?: string }>) => {
    const dir = mkdtempSync(join(tmpdir(), 'lint-tree-'));
    dirs.push(dir);
    for (const [name, spec] of Object.entries(plugins)) {
      const pluginDir = join(dir, 'plugins', name);
      mkdirSync(pluginDir, { recursive: true });
      writeFileSync(join(pluginDir, 'package.json'), spec.rawPackage ?? JSON.stringify({ name, ...(spec.zcc ? { zcc: { server: './server.mjs', ...spec.zcc } } : {}) }));
      writeFileSync(join(pluginDir, 'server.mjs'), spec.server ?? '');
    }
    return dir;
  };
  const fetchCode = `fetch('https://example.test');\n`;
  const addonCode = `process.dlopen(module, 'x.node');\n`;

  it('classifies blocks and fails only what the policy says', async () => {
    const root = tree({
      noblock: { zcc: {}, server: fetchCode },
      noblockaddon: { zcc: {}, server: addonCode },
      excused: { zcc: { sandbox: { exception: 'Runs a binary' } }, server: fetchCode },
      mixed: { zcc: { sandbox: { exception: 'Why', net: false } }, server: fetchCode },
      granted: { zcc: { sandbox: { net: true } }, server: fetchCode },
      grantedbad: { zcc: { sandbox: { exec: ['gh'] } }, server: fetchCode },
      notplugin: { server: fetchCode },
      broken: { rawPackage: '{ not json' }
    });
    const byName = Object.fromEntries((await lintPlugins(root)).map((r) => [r.plugin, r]));
    expect(Object.keys(byName).sort()).toEqual(['excused', 'granted', 'grantedbad', 'mixed', 'noblock', 'noblockaddon']);
    expect(byName.noblock).toMatchObject({ block: 'none', failures: [] });
    expect(byName.noblockaddon).toMatchObject({ block: 'none' });
    expect(byName.noblockaddon!.failures).toHaveLength(1);
    expect(byName.excused).toMatchObject({ block: 'exception', failures: [] });
    expect(byName.mixed!.block).toBe('grants');
    expect(byName.mixed!.failures).toHaveLength(1);
    expect(byName.granted).toMatchObject({ block: 'grants', failures: [] });
    expect(byName.grantedbad!.failures).toHaveLength(1);
  });

  it('main reports failures, exits 1 and writes the table file', async () => {
    const root = tree({ grantedbad: { zcc: { sandbox: { exec: ['gh'] } }, server: fetchCode }, ok: { zcc: {}, server: '' } });
    const lines: string[] = [];
    const file = join(root, 'table.txt');
    expect(await main(root, (text) => lines.push(text), file)).toBe(1);
    expect(lines.join('\n')).toContain('grantedbad: 1 undeclared finding(s)');
    expect(lines.join('\n')).toContain('Declare the access');
    expect(readFileSync(file, 'utf8')).toContain('Plugin sandbox usage');
  });
});
