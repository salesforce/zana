import { describe, expect, it } from 'vitest';
import { resolvePluginEnvFrom } from './plugin-env-from.js';

const found = () => true;

describe('resolvePluginEnvFrom', () => {
  it('runs the declared command with argv and no shell, and returns the trimmed value', async () => {
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    const result = await resolvePluginEnvFrom([{ name: 'GH_TOKEN', command: 'gh', args: ['auth', 'token', '--hostname', 'github.com'] }], {
      source: { PATH: '/bin:/usr/bin', HOME: '/h' }, exists: found,
      run: async (file, args) => { calls.push({ file, args }); return 'gho_abc\n'; }
    });
    expect(result).toEqual({ env: { GH_TOKEN: 'gho_abc' }, skipped: [] });
    expect(calls).toEqual([{ file: '/bin/gh', args: ['auth', 'token', '--hostname', 'github.com'] }]);
  });

  it('on Windows splits PATH on ";", tries PATHEXT and skips the POSIX fallback directories', async () => {
    const calls: string[] = [];
    const seen: string[] = [];
    const result = await resolvePluginEnvFrom([{ name: 'GH_TOKEN', command: 'gh' }], {
      platform: 'win32', source: { Path: 'C:\\Program Files\\GitHub CLI;C:\\Windows', PATHEXT: '.COM;.EXE' },
      exists: (path) => { seen.push(path); return path === 'C:\\Program Files\\GitHub CLI\\gh.exe'; },
      run: async (file) => { calls.push(file); return 'gho_win\n'; }
    });
    expect(result).toEqual({ env: { GH_TOKEN: 'gho_win' }, skipped: [] });
    expect(calls).toEqual(['C:\\Program Files\\GitHub CLI\\gh.exe']);
    expect(seen.some((path) => path.startsWith('/opt/homebrew'))).toBe(false);
    const missing = await resolvePluginEnvFrom([{ name: 'GH_TOKEN', command: 'gh' }], { platform: 'win32', source: { PATH: 'C:\\Windows' }, exists: () => false, run: async () => 'x' });
    expect(missing.skipped).toEqual(['GH_TOKEN: gh not found']);
  });

  it('keeps a value the server environment already sets, without running the command', async () => {
    let ran = false;
    const result = await resolvePluginEnvFrom([{ name: 'GH_TOKEN', command: 'gh' }], { source: { PATH: '/bin', GH_TOKEN: 'from-env' }, exists: found, run: async () => { ran = true; return 'x'; } });
    expect(ran).toBe(false);
    expect(result.env).toEqual({});
    expect(result.skipped[0]).toContain('already set');
  });

  it('skips a missing program, a failure, an empty answer and a multi-line answer, and never leaks a value', async () => {
    const answers: Record<string, () => Promise<string>> = {
      FAIL: async () => { throw new Error('Command failed: gh\nsecret-in-stderr'); },
      EMPTY: async () => '\n', MULTI: async () => 'a\nb', BIG: async () => 'x'.repeat(5000)
    };
    const result = await resolvePluginEnvFrom(
      [{ name: 'GONE', command: 'nope' }, ...Object.keys(answers).map((name) => ({ name, command: name.toLowerCase() }))],
      { source: { PATH: '/bin' }, exists: (path) => !path.endsWith('/nope'), run: (file) => answers[file.split('/').at(-1)!.toUpperCase()]!() }
    );
    expect(result.env).toEqual({});
    expect(result.skipped).toHaveLength(5);
    expect(result.skipped.join('\n')).not.toContain('secret-in-stderr');
    expect(result.skipped[0]).toContain('not found');
  });

  it('refuses a name on the credential denylist', async () => {
    const result = await resolvePluginEnvFrom([{ name: 'ZCC_HOST_ENROLL_TOKEN', command: 'gh' }], { source: { PATH: '/bin' }, exists: found, run: async () => 'x' });
    expect(result.env).toEqual({});
    expect(result.skipped[0]).toContain('denylist');
  });

  it('runs a real program through execFile (no shell, trimmed output)', async () => {
    const result = await resolvePluginEnvFrom([{ name: 'ZZ_PROBE', command: 'echo', args: ['$HOME && x'] }], { source: { PATH: '/bin:/usr/bin' } });
    expect(result.env.ZZ_PROBE).toBe('$HOME && x');
  });

  it('reports a real failing program without a value', async () => {
    const result = await resolvePluginEnvFrom([{ name: 'ZZ_PROBE', command: 'false' }], { source: { PATH: '/bin:/usr/bin' } });
    expect(result.env).toEqual({});
    expect(result.skipped[0]).toContain('failed');
  });
});
