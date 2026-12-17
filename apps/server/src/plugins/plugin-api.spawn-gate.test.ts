import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPluginApi } from './plugin-api';

// Kept apart from plugin-sandbox.*: that CI job runs from apps/server, where plugin-api's transitive imports do not resolve.
describe('process.spawn gate: api wiring', () => {
  it('reaches the plugin through api.process.spawn', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-api-gate-')));
    const handle = createPluginApi('gate-wire', dir, { authorizeSpawn: (command) => { throw new Error(`process.spawn denied: '${command}' x`); } });
    try { await expect(handle.api.process.spawn('tool', [])).rejects.toThrow("process.spawn denied: 'tool' x"); }
    finally { await handle.dispose?.(); rmSync(dir, { recursive: true, force: true }); }
  });
});
