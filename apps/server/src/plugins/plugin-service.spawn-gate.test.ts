import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ApiOptions = { authorizeSpawn?: (command: string) => string };
const captured: ApiOptions[] = [];
vi.mock('./plugin-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./plugin-api.js')>();
  return { ...actual, createPluginApi: ((id: string, dir: string, options?: ApiOptions) => { captured.push(options ?? {}); return actual.createPluginApi(id, dir, options as never); }) as typeof actual.createPluginApi };
});

const { createPluginService } = await import('./plugin-service.js');

const roots: string[] = [];
const services: ReturnType<typeof createPluginService>[] = [];
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'spawn-gate-')); roots.push(dir); return dir; };
function bundledPlugin(bundled: string, id: string, sandbox?: unknown) {
  const dir = join(bundled, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: `zcc-plugin-${id}`, version: '1.0.0', engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: id, description: 'Spawn gate fixture', branding: { icon: 'Puzzle' }, server: './server.mjs', ...(sandbox ? { sandbox } : {}) }
  }));
  writeFileSync(join(dir, 'server.mjs'), 'export default zcc => { zcc.rpc.method("ping", async () => "pong"); };\n');
}
/** Installs the plugin and returns the spawn gate the service handed to its host API. */
async function gateFor(pluginSandbox: 'off' | 'enforce', sandbox?: unknown) {
  const dataDir = root(), bundled = root();
  bundledPlugin(bundled, 'tasks', sandbox);
  captured.length = 0;
  const subject = createPluginService({ dataDir, bundledRoot: bundled, getAppConfig: () => ({ pluginSandbox }) as never }); services.push(subject);
  // Under enforce the worker may be refused where no sandbox backend exists; the host API is created before that, which is all this reads.
  await subject.install('builtin:tasks', { enable: true }).catch(() => undefined);
  const gate = captured.at(-1)?.authorizeSpawn;
  if (!gate) throw new Error('service did not pass authorizeSpawn to createPluginApi');
  return gate;
}

beforeEach(() => { vi.stubEnv('ZCC_PLUGIN_SANDBOX', ''); vi.stubEnv('ZCC_OFFICIAL_MARKETPLACE_URL', 'off'); vi.stubEnv('ZCC_INTERNAL_MARKETPLACE_SOURCE', 'off'); });
afterEach(() => { services.splice(0).forEach(s => s.stop()); roots.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })); vi.unstubAllEnvs(); });

describe.skipIf(process.platform === 'win32')('plugin service wires the process.spawn gate from the sandbox mode', () => {
  it('leaves spawn alone when pluginSandbox is off', async () => {
    expect((await gateFor('off'))('anything')).toBe('anything');
  });

  it('refuses every spawn under enforce when the plugin declares no exec grant', async () => {
    const gate = await gateFor('enforce');
    expect(() => gate('echo')).toThrow('declares no zcc.sandbox exec grant');
  });

  it('allows only the declared binary under enforce, using the manifest read at activation', async () => {
    const gate = await gateFor('enforce', { exec: ['/bin/echo'] });
    expect(gate('/bin/echo')).toMatch(/echo$/);
    expect(() => gate('/bin/cat')).toThrow('not in the plugin\'s declared exec grants');
  });
});
