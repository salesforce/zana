import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { resolvePluginEnvFrom } from './plugin-env-from.js';
import { buildPluginWorkerProfile, resolveSandboxGrants, SANDBOX_EXEC } from './plugin-sandbox.js';
import { readFileSync } from 'node:fs';

// The github plugin's real declaration. Skipped unless this machine is macOS and logged in to github.com through gh.
const declared = JSON.parse(readFileSync(new URL('../../../../plugins/github/package.json', import.meta.url), 'utf8')).zcc.sandbox;
const roots: string[] = [];
afterAll(() => roots.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

it('gh authenticates under the enforced github grant when the host fills GH_TOKEN, with no keychain access', async (context) => {
  const filled = await resolvePluginEnvFrom(declared.envFrom);
  if (process.platform !== 'darwin' || !existsSync(SANDBOX_EXEC) || !filled.env.GH_TOKEN) return context.skip();
  const home = homedir();
  const root = mkdtempSync(join(tmpdir(), 'gh-sandbox-')); roots.push(root);
  const pluginRoot = join(root, 'p'); const dataDir = join(root, 'd');
  mkdirSync(pluginRoot); mkdirSync(dataDir);
  const grants = resolveSandboxGrants(declared, { homeDir: home });
  expect(grants.dropped).toEqual([]);
  const profile = buildPluginWorkerProfile({ pluginRoot, dataDir, homeDir: home, execPath: process.execPath, readRoots: [], grants });
  const script = `const r=require('child_process').spawnSync('gh',['api','user','--jq','.login'],{encoding:'utf8'});console.log(JSON.stringify({s:r.status,login:(r.stdout||'').trim().length>0}))`;
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, GH_TOKEN: filled.env.GH_TOKEN };
  const run = spawnSync(SANDBOX_EXEC, ['-p', profile, process.execPath, '-e', script], { encoding: 'utf8', env });
  expect(run.status, run.stderr).toBe(0);
  expect(JSON.parse(run.stdout.trim().split('\n').at(-1)!)).toEqual({ s: 0, login: true });
  // Control: the same worker without the host-filled value cannot read the keyring.
  const bare = spawnSync(SANDBOX_EXEC, ['-p', profile, process.execPath, '-e', script.replace("'gh',['api','user','--jq','.login']", "'gh',['auth','status','--hostname','github.com']")], { encoding: 'utf8', env: { PATH: env.PATH, HOME: home } });
  expect(JSON.parse(bare.stdout.trim().split('\n').at(-1)!).s).not.toBe(0);
}, 30000);
