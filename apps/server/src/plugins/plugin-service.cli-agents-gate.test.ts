import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ApiOptions = { authorizeCliAgents?: (token: 'insert' | 'submit') => void; cliAgentWritesEnabled?: () => boolean };
const captured: ApiOptions[] = [];
vi.mock('./plugin-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./plugin-api.js')>();
  return { ...actual, createPluginApi: ((id: string, dir: string, options?: ApiOptions) => { captured.push(options ?? {}); return actual.createPluginApi(id, dir, options as never); }) as typeof actual.createPluginApi };
});

const { createPluginService } = await import('./plugin-service.js');

const roots: string[] = [];
const services: ReturnType<typeof createPluginService>[] = [];
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'cli-agents-gate-')); roots.push(dir); return dir; };
function bundledPlugin(bundled: string, id: string, cliAgents?: unknown) {
  const dir = join(bundled, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: `zcc-plugin-${id}`, version: '1.0.0', engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: id, description: 'cliAgents gate fixture', branding: { icon: 'Puzzle' }, server: './server.mjs', ...(cliAgents ? { cliAgents } : {}) }
  }));
  writeFileSync(join(dir, 'server.mjs'), 'export default zcc => { zcc.rpc.method("ping", async () => "pong"); };\n');
}
/** Starts the install and resolves once the host API options were captured. The API is created before the worker starts, so a slow or refused sandboxed worker start cannot stall the assertions. */
async function installAndCapture(subject: ReturnType<typeof createPluginService>) {
  const settled = subject.install('builtin:tasks', { enable: true }).catch(() => undefined);
  for (let i = 0; i < 200 && captured.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 25));
  if (captured.length === 0) await settled;
}
/** Installs the bundled plugin and returns the options the service handed to its host API. */
async function optionsFor(config: Record<string, unknown>, cliAgents?: unknown) {
  const dataDir = root(), bundled = root();
  bundledPlugin(bundled, 'tasks', cliAgents);
  captured.length = 0;
  const subject = createPluginService({ dataDir, bundledRoot: bundled, getAppConfig: () => config as never }); services.push(subject);
  await installAndCapture(subject);
  const options = captured.at(-1);
  if (!options?.authorizeCliAgents) throw new Error('service did not pass authorizeCliAgents to createPluginApi');
  return options;
}

beforeEach(() => { vi.stubEnv('ZCC_PLUGIN_SANDBOX', ''); vi.stubEnv('ZCC_PLUGIN_CLI_AGENT_WRITES', ''); vi.stubEnv('ZCC_OFFICIAL_MARKETPLACE_URL', 'off'); vi.stubEnv('ZCC_INTERNAL_MARKETPLACE_SOURCE', 'off'); });
afterEach(() => { services.splice(0).forEach(s => s.stop()); roots.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('plugin service wires the zcc.cliAgents gate from the manifest', () => {
  for (const pluginSandbox of ['off', 'enforce'] as const) {
    it(`denies both tokens for a bundled plugin with no declaration (sandbox ${pluginSandbox})`, async () => {
      const { authorizeCliAgents } = await optionsFor({ pluginSandbox });
      expect(() => authorizeCliAgents!('insert')).toThrow('cliAgents.insertText denied: manifest does not declare zcc.cliAgents "insert"');
      expect(() => authorizeCliAgents!('submit')).toThrow('cliAgents.submitText denied: manifest does not declare zcc.cliAgents "submit"');
    });

    it(`grants only the declared token (sandbox ${pluginSandbox})`, async () => {
      const { authorizeCliAgents } = await optionsFor({ pluginSandbox }, ['insert']);
      expect(() => authorizeCliAgents!('insert')).not.toThrow();
      expect(() => authorizeCliAgents!('submit')).toThrow('does not declare zcc.cliAgents "submit"');
    });
  }

  it('still denies on a platform with no sandbox backend (win32)', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    const { authorizeCliAgents } = await optionsFor({ pluginSandbox: 'off' });
    expect(() => authorizeCliAgents!('insert')).toThrow('denied');
  });

  it('grants both declared tokens', async () => {
    const { authorizeCliAgents } = await optionsFor({}, ['submit', 'insert']);
    expect(() => { authorizeCliAgents!('insert'); authorizeCliAgents!('submit'); }).not.toThrow();
  });

  it('reads the kill switch from the live app config and the env on every call', async () => {
    const config: Record<string, unknown> = {};
    const dataDir = root(), bundled = root();
    bundledPlugin(bundled, 'tasks', ['insert']);
    captured.length = 0;
    const subject = createPluginService({ dataDir, bundledRoot: bundled, getAppConfig: () => config as never }); services.push(subject);
    await installAndCapture(subject);
    const enabled = captured.at(-1)!.cliAgentWritesEnabled!;
    expect(enabled()).toBe(true);
    config.pluginCliAgentWrites = 'off';
    expect(enabled()).toBe(false);
    config.pluginCliAgentWrites = 'enabled';
    expect(enabled()).toBe(true);
    vi.stubEnv('ZCC_PLUGIN_CLI_AGENT_WRITES', 'off');
    expect(enabled()).toBe(false);
  });

  it('shows declared tokens on the UI snapshot, in insert, submit order', async () => {
    const dataDir = root(), bundled = root();
    bundledPlugin(bundled, 'tasks', ['submit', 'insert']);
    const subject = createPluginService({ dataDir, bundledRoot: bundled, getAppConfig: () => ({ pluginSandbox: 'off' }) as never }); services.push(subject);
    await subject.install('builtin:tasks', { enable: true }).catch(() => undefined);
    const entry = subject.snapshot().find((row) => row.id === 'tasks');
    expect(entry?.cliAgents).toEqual(['insert', 'submit']);
  });
});
