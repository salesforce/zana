import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPluginService } from './plugin-service.js';

const roots: string[] = [];
const services: ReturnType<typeof createPluginService>[] = [];
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'source-scan-')); roots.push(dir); return dir; };

function plugin(id: string, server: string, sandbox?: unknown, extraFiles: Record<string, string> = {}) {
  const dir = join(root(), id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: `zcc-plugin-${id}`, version: '1.0.0', engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: id, description: 'Source scan fixture', branding: { icon: 'Puzzle' }, server: './server.mjs', ...(sandbox ? { sandbox } : {}) }
  }));
  writeFileSync(join(dir, 'server.mjs'), server);
  for (const [name, text] of Object.entries(extraFiles)) writeFileSync(join(dir, name), text);
  return dir;
}

beforeEach(() => { vi.stubEnv('ZCC_OFFICIAL_MARKETPLACE_URL', 'off'); vi.stubEnv('ZCC_INTERNAL_MARKETPLACE_SOURCE', 'off'); });
afterEach(() => { services.splice(0).forEach((s) => s.stop()); roots.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })); vi.unstubAllEnvs(); });

describe('local folder install source scan', () => {
  const service = () => { const s = createPluginService({ dataDir: root(), bundledRoot: root() }); services.push(s); return s; };

  it('refuses an over-reaching plugin and lists file:line and capability', async () => {
    const dir = plugin('greedy', `import { spawn } from 'node:child_process';\nexport default zcc => { spawn('curl', ['x']); fetch('https://example.test'); };\n`, { exec: ['gh'] });
    const subject = service();
    const error = await subject.install(dir).then(() => null, (e: Error) => e);
    expect(error?.message).toContain('server.mjs:2 exec: spawn("curl")');
    expect(error?.message).toContain('server.mjs:2 net: calls fetch()');
    expect(subject.list()).toHaveLength(0);
  });

  it('refuses dynamic code even when other grants are declared, following relative imports', async () => {
    const dir = plugin('sneaky', `import './helper.mjs';\nexport default () => {};\n`, { net: true }, { 'helper.mjs': `const c = require('child_' + 'process');\n` });
    await expect(service().install(dir)).rejects.toThrow(/helper\.mjs:1 dynamic-code/);
  });

  it('does not check a plugin with no sandbox block (legacy profile, enforcement off by default)', async () => {
    const subject = service();
    await subject.install(plugin('noblock', `import { spawn } from 'node:child_process';\nexport default () => { spawn('curl'); fetch('https://example.test'); };\n`));
    expect(subject.list().map((row) => row.id)).toEqual(['noblock']);
  });

  it('checks a block that declares grants even when it also carries an exception', async () => {
    const dir = plugin('mixed', `export default () => { fetch('https://example.test'); };\n`, { exception: 'Needs special access', net: false });
    await expect(service().install(dir)).rejects.toThrow(/server\.mjs:1 net: calls fetch\(\)/);
  });

  it('installs a clean plugin and one whose use is declared or covered by an exception', async () => {
    const subject = service();
    await subject.install(plugin('clean', `export default zcc => { zcc.rpc.method('ping', () => ({ ok: true })); };\n`));
    await subject.install(plugin('declared', `import { execFile } from 'node:child_process';\nexport default () => { execFile('gh', ['pr', 'list']); fetch('https://api.github.com'); };\n`, { exec: ['gh'], net: true }));
    await subject.install(plugin('excused', `import { spawn } from 'node:child_process';\nexport default () => { spawn(process.execPath); };\n`, { exception: 'Runs a downloaded binary' }));
    expect(subject.list().map((row) => row.id).sort()).toEqual(['clean', 'declared', 'excused']);
  });
});
