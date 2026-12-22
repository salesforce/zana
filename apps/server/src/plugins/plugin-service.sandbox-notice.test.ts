import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let failWith = 'Plugin sandbox unavailable: bwrap: setting up uid map: Permission denied';
vi.mock('./isolated-plugin-runtime.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./isolated-plugin-runtime.js')>();
  return { ...actual, createIsolatedPluginRuntime: (() => { throw new Error(failWith); }) as typeof actual.createIsolatedPluginRuntime };
});
const { createPluginService } = await import('./plugin-service.js');

const roots: string[] = [];
const services: ReturnType<typeof createPluginService>[] = [];
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'sandbox-notice-')); roots.push(dir); return dir; };
function bundledPlugin(bundled: string, id: string) {
  const dir = join(bundled, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: `zcc-plugin-${id}`, version: '1.0.0', engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: id, description: 'Notice fixture', branding: { icon: 'Puzzle' }, server: './server.mjs' }
  }));
  writeFileSync(join(dir, 'server.mjs'), 'export default () => {};\n');
}
async function run(onSandboxUnavailable: (reason: string) => void, ids: string[]) {
  const dataDir = root(), bundled = root();
  ids.forEach(id => bundledPlugin(bundled, id));
  const subject = createPluginService({ dataDir, bundledRoot: bundled, onSandboxUnavailable }); services.push(subject);
  for (const id of ids) await subject.install(`builtin:${id}`, { enable: true }).catch(() => undefined);
}

beforeEach(() => { vi.stubEnv('ZCC_OFFICIAL_MARKETPLACE_URL', 'off'); vi.stubEnv('ZCC_INTERNAL_MARKETPLACE_SOURCE', 'off'); });
afterEach(() => { services.splice(0).forEach(s => s.stop()); roots.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })); vi.unstubAllEnvs(); });

describe.skipIf(process.platform === 'win32')('plugin service reports a refused sandbox once per process (#1214 PR 8)', () => {
  it('notifies once with the reason even when several plugins are refused', async () => {
    failWith = 'Plugin sandbox unavailable: bwrap: setting up uid map: Permission denied';
    const notify = vi.fn();
    await run(notify, ['tasks', 'memory']);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toContain('uid map');
  });
  it('does not notify for an unrelated activation failure', async () => {
    failWith = 'boom';
    const notify = vi.fn();
    await run(notify, ['tasks']);
    expect(notify).not.toHaveBeenCalled();
  });
  it('survives a throwing notifier', async () => {
    failWith = 'Plugin sandbox unavailable: x';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(run(() => { throw new Error('nope'); }, ['tasks'])).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
