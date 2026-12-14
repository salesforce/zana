import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runPluginSourceCommand } from './plugin-source-command.js';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));
describe('plugin source file capture', () => {
  it('captures complete output above 8192 bytes, isolated cwd and HOME', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'source-test-')); dirs.push(cwd);
    const result = await runPluginSourceCommand(process.execPath, ['-e', "process.stdout.write(JSON.stringify({cwd:process.cwd(),home:process.env.HOME,data:'x'.repeat(40000)}));process.stderr.write('diagnostic')"], cwd, { env: { HOME: cwd } });
    expect(result.code).toBe(0); expect(result.stderr).toBe('diagnostic');
    expect(JSON.parse(result.stdout)).toEqual({ cwd: realpathSync(cwd), home: cwd, data: 'x'.repeat(40_000) });
  });
  it('returns nonzero exits and rejects missing executables, timeouts and oversized output', async () => {
    expect(await runPluginSourceCommand(process.execPath, ['-e', 'process.exit(7)'], tmpdir())).toMatchObject({ code: 7 });
    await expect(runPluginSourceCommand('/missing-zcc-executable', [], tmpdir())).rejects.toThrow();
    await expect(runPluginSourceCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], tmpdir(), { timeoutMs: 30 })).rejects.toThrow(/timed out/);
    await expect(runPluginSourceCommand(process.execPath, ['-e', "process.stdout.write('x'.repeat(100000))"], tmpdir(), { maxBytes: 100 })).rejects.toThrow(/size limit/);
    await expect(runPluginSourceCommand(process.execPath, ['-e', "setInterval(()=>process.stdout.write('x'.repeat(10000)),1)"], tmpdir(), { maxBytes: 100 })).rejects.toThrow(/size limit/);
  });
  it('creates private capture files and removes them on completion', async () => {
    const before = new Set(readdirSync(tmpdir()));
    const pending = runPluginSourceCommand(process.execPath, ['-e', 'setTimeout(()=>{},150)'], tmpdir());
    const added = readdirSync(tmpdir()).filter(name => name.startsWith('zcc-plugin-source-') && !before.has(name));
    expect(added).toHaveLength(1);
    if (process.platform !== 'win32') expect(statSync(join(tmpdir(), added[0]!, 'stdout')).mode & 0o777).toBe(0o600);
    await pending;
    expect(readdirSync(tmpdir())).not.toContain(added[0]);
  });
  it('cancels outstanding commands on shutdown and refuses already-cancelled work', async () => {
    const controller = new AbortController();
    const pending = runPluginSourceCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], tmpdir(), { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow(/cancelled/);
    await expect(runPluginSourceCommand(process.execPath, ['--version'], tmpdir(), { signal: controller.signal })).rejects.toThrow(/cancelled/);
  });
  it('passes git tokens but not Zana credentials or unlisted variables to the command', async () => {
    const keys = ['ZCC_HOST_ENROLL_TOKEN', 'ZCC_SESSION_TOKEN', 'ZCC_PRODUCT_SERVER_CREDENTIAL'];
    const saved = keys.map(key => process.env[key]);
    keys.forEach(key => { process.env[key] = 'secret-value-0123456789'; });
    process.env.GIT_TEST_PASSTHROUGH = 'kept';
    process.env.TEST_VENDOR_API_KEY = 'vendor';
    process.env.GH_TOKEN = 'git-token';
    process.env.NPM_TOKEN = 'npm-token';
    try {
      const dump = ['-e', 'process.stdout.write(JSON.stringify(process.env))'];
      const result = await runPluginSourceCommand(process.execPath, dump, tmpdir(), { credentials: 'git' });
      const seen = JSON.parse(result.stdout) as Record<string, string>;
      const none = JSON.parse((await runPluginSourceCommand(process.execPath, dump, tmpdir())).stdout) as Record<string, string>;
      const registry = JSON.parse((await runPluginSourceCommand(process.execPath, dump, tmpdir(), { credentials: 'registry' })).stdout) as Record<string, string>;
      expect(none.GH_TOKEN).toBeUndefined();
      expect(none.NPM_TOKEN).toBeUndefined();
      expect(seen.NPM_TOKEN).toBeUndefined();
      expect(registry.NPM_TOKEN).toBe('npm-token');
      expect(registry.GH_TOKEN).toBeUndefined();
      for (const key of keys) expect(seen[key]).toBeUndefined();
      expect(seen.GIT_TEST_PASSTHROUGH).toBe('kept');
      expect(seen.GH_TOKEN).toBe('git-token');
      expect(seen.TEST_VENDOR_API_KEY).toBeUndefined();
    } finally {
      keys.forEach((key, index) => { if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index]; });
      delete process.env.GIT_TEST_PASSTHROUGH; delete process.env.TEST_VENDOR_API_KEY; delete process.env.GH_TOKEN; delete process.env.NPM_TOKEN;
    }
  });
  it('defaults to git credentials for a git executable path or .exe name', async () => {
    const { mkdtempSync, writeFileSync, chmodSync, rmSync } = await import('node:fs');
    const bin = mkdtempSync(join(tmpdir(), 'zcc-fake-git-'));
    const fake = join(bin, process.platform === 'win32' ? 'git.cmd' : 'git');
    process.env.GH_TOKEN = 'git-token';
    try {
      writeFileSync(fake, process.platform === 'win32' ? '@echo %GH_TOKEN%' : '#!/bin/sh\necho "$GH_TOKEN"');
      chmodSync(fake, 0o755);
      expect((await runPluginSourceCommand(fake, [], tmpdir())).stdout.trim()).toBe('git-token');
    } finally { delete process.env.GH_TOKEN; rmSync(bin, { recursive: true, force: true }); }
  });
});
