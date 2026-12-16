import { describe, it, expect, vi, afterAll } from 'vitest';
import { providerFor, registrationFor } from '../registry.js';
import {
  OpenCodeAgentDiscoveryCache,
  OpenCodeAgentDiscoveryError,
  OpenCodeProvider,
  classifyOpenCodePaneCommand,
  enrichOpenCodeAgentDescriptors,
  openCodeDebugConcurrency,
  runOpenCodeAgentDiscovery,
  runOpenCodeRoleDiscovery,
  parseOpenCodeAgentDescriptors,
  parseOpenCodeAgentDebugOutput,
  parseOpenCodeAgentDiscoveryOutput,
  invalidateOpenCodeModels,
  parseOpenCodeModelIds
} from '../opencode/provider.js';
import { withLiveModelTargets } from '../launch-provider.js';
import { resolveModelTarget } from '../target-resolution.js';
import type { AppConfig, ProjectRemote } from '@zana-ai/zcc-domain/product';
import { shellQuote, shellQuoteArgv } from '../shell-quote.js';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CONFIG: AppConfig = {
  version: 1,
  theme: 'dark',
  shell: '/bin/zsh',
  claudeBinary: 'claude',
  fontSize: 13,
  lastProjectId: null
};

describe('parseOpenCodeAgentDescriptors', () => {
  it('returns renderer-safe mode-aware descriptors and dedupes by id', () => {
    expect(parseOpenCodeAgentDescriptors([
      '  build (primary)  ',
      'general (all)',
      'research (subagent)',
      'build (primary)'
    ].join('\n'))).toEqual([
      { id: 'build', label: 'build', mode: 'primary', hidden: false, directLaunchAllowed: true },
      { id: 'general', label: 'general', mode: 'all', hidden: false, directLaunchAllowed: true },
      { id: 'research', label: 'research', mode: 'subagent', hidden: false, directLaunchAllowed: false }
    ]);
  });

  it('skips unknown modes and unsafe ids', () => {
    const tooLong = 'x'.repeat(257);
    expect(parseOpenCodeAgentDescriptors([
      'ok (primary)',
      'also-ok (subagent)',
      'unknown (mystery)',
      'two words (primary)',
      '-flag (primary)',
      'bad\u0007id (primary)',
      'bad\u0080id (primary)',
      `${tooLong} (primary)`,
      ' (primary)'
    ].join('\n'))).toEqual([
      { id: 'ok', label: 'ok', mode: 'primary', hidden: false, directLaunchAllowed: true },
      { id: 'also-ok', label: 'also-ok', mode: 'subagent', hidden: false, directLaunchAllowed: false }
    ]);
  });

  it('accepts whitespace-only output as an established empty catalog but rejects non-empty output without headings', () => {
    expect(parseOpenCodeAgentDiscoveryOutput(' \n\t\r\n')).toEqual([]);
    expect(() => parseOpenCodeAgentDiscoveryOutput('build\tprimary\nplan\tprimary'))
      .toThrow('OpenCode agent discovery returned non-empty unrecognized output');
  });

  it('ignores non-heading lines and invalid candidate headings while preserving safe headings', () => {
    expect(parseOpenCodeAgentDiscoveryOutput([
      'OpenCode agents',
      'build (primary)',
      'warning: config changed',
      'build (primary)',
      '-unsafe (all)',
      'two words (subagent)',
      'researcher (subagent)'
    ].join('\n'))).toEqual([
      { id: 'build', label: 'build', mode: 'primary', hidden: false, directLaunchAllowed: true },
      { id: 'researcher', label: 'researcher', mode: 'subagent', hidden: false, directLaunchAllowed: false }
    ]);
  });

  it('accepts complete expected OpenCode output including blank lines and all recognized modes', () => {
    expect(parseOpenCodeAgentDiscoveryOutput('\nbuild (primary)\nplan (subagent)\ngeneral (all)\n')).toEqual([
      { id: 'build', label: 'build', mode: 'primary', hidden: false, directLaunchAllowed: true },
      { id: 'plan', label: 'plan', mode: 'subagent', hidden: false, directLaunchAllowed: false },
      { id: 'general', label: 'general', mode: 'all', hidden: false, directLaunchAllowed: true }
    ]);
  });

  it('accepts real-shaped OpenCode output without parsing or validating permission details', () => {
    expect(parseOpenCodeAgentDiscoveryOutput([
      'build (primary)',
      '  [',
      '  {',
      '    "permission": "*",',
      '    "action": "allow",',
      '    "pattern": "*"',
      '  },',
      '  {',
      '    "permission": "external_directory",',
      '    "pattern": "/Users/example/.local/share/opencode/tool-output/*",',
      '    "action": "allow",',
      '    "futureShape": { "nested": [true, false] }',
      '  }',
      ']',
      'human log text may appear here',
      'researcher (subagent)',
      '  [',
      '  this block is intentionally not valid JSON',
      '  ]'
    ].join('\n'))).toEqual([
      { id: 'build', label: 'build', mode: 'primary', hidden: false, directLaunchAllowed: true },
      { id: 'researcher', label: 'researcher', mode: 'subagent', hidden: false, directLaunchAllowed: false }
    ]);
  });

  it('parses only renderer-safe hidden metadata from debug JSON', () => {
    expect(parseOpenCodeAgentDebugOutput('{"hidden":true,"description":"secret","permission":{"*":"allow"}}'))
      .toEqual({ hidden: true });
    expect(parseOpenCodeAgentDebugOutput('{"name":"visible"}')).toEqual({ hidden: false });
    expect(parseOpenCodeAgentDebugOutput('{"name":"visible","hidden":null}')).toEqual({ hidden: false });
    expect(parseOpenCodeAgentDebugOutput('{"name":"visible","hidden":"unexpected"}')).toEqual({ hidden: false });
    expect(parseOpenCodeAgentDebugOutput('{\n  "name": "hidden",\n  "hidden": true,\n  "permission": ['))
      .toEqual({ hidden: true });
    expect(parseOpenCodeAgentDebugOutput('{\n  "name": "visible",\n  "description": "\\\"hidden\\\": true",\n  "permission": ['))
      .toEqual({ hidden: false });
    for (const output of ['[]', 'null', 'not json', 'warning: stale config\n{"hidden":null}']) {
      expect(() => parseOpenCodeAgentDebugOutput(output)).toThrow('OpenCode agent debug returned invalid metadata');
    }
  });

  it('enriches primary agents with bounded debug metadata and excludes hidden direct launch', async () => {
    let active = 0;
    let peak = 0;
    const release: Array<() => void> = [];
    const loadDebug = vi.fn((id: string) => new Promise<string>((resolve) => {
      active += 1;
      peak = Math.max(peak, active);
      release.push(() => {
        active -= 1;
        resolve(JSON.stringify({ hidden: id === 'hidden-primary', description: 'must not escape' }));
      });
    }));
    const enriched = enrichOpenCodeAgentDescriptors([
      { id: 'hidden-primary', label: 'hidden-primary', mode: 'primary', hidden: false, directLaunchAllowed: true },
      { id: 'visible-primary', label: 'visible-primary', mode: 'primary', hidden: false, directLaunchAllowed: true },
      { id: 'visible-all', label: 'visible-all', mode: 'all', hidden: false, directLaunchAllowed: true },
      { id: 'worker', label: 'worker', mode: 'subagent', hidden: false, directLaunchAllowed: false }
    ], loadDebug, 2);
    await vi.waitFor(() => expect(loadDebug).toHaveBeenCalledTimes(2));
    expect(peak).toBe(2);
    release.splice(0).forEach((done) => done());
    await vi.waitFor(() => expect(loadDebug).toHaveBeenCalledTimes(3));
    release.splice(0).forEach((done) => done());

    await expect(enriched).resolves.toEqual([
      { id: 'hidden-primary', label: 'hidden-primary', mode: 'primary', hidden: true, directLaunchAllowed: false },
      { id: 'visible-primary', label: 'visible-primary', mode: 'primary', hidden: false, directLaunchAllowed: true },
      { id: 'visible-all', label: 'visible-all', mode: 'all', hidden: false, directLaunchAllowed: true },
      { id: 'worker', label: 'worker', mode: 'subagent', hidden: false, directLaunchAllowed: false }
    ]);
    expect(loadDebug).not.toHaveBeenCalledWith('worker');
  });

  it('scales debug concurrency with cores inside [2, 4]', () => {
    expect([1, 4, 8].map((cores) => openCodeDebugConcurrency(cores))).toEqual([2, 2, 2]);
    expect([12, 16, 64].map((cores) => openCodeDebugConcurrency(cores))).toEqual([3, 4, 4]);
  });

  it('uses the scaled default concurrency when none is passed', async () => {
    let active = 0;
    let peak = 0;
    const descriptors = Array.from({ length: 12 }, (_, i) => ({
      id: `a${i}`, label: `a${i}`, mode: 'primary' as const, hidden: false, directLaunchAllowed: true
    }));
    await enrichOpenCodeAgentDescriptors(descriptors, async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return '{"hidden": false}';
    });
    expect(peak).toBe(openCodeDebugConcurrency());
  });

  describe.skipIf(process.platform === 'win32')('discovery budget (real child processes)', () => {
    const makeBin = (debugBody: string) => {
      const dir = mkdtempSync(join(tmpdir(), 'zcc-oc-budget-'));
      const bin = join(dir, 'opencode');
      writeFileSync(bin, `#!/bin/sh
if [ "$1" = "agent" ]; then printf 'build (primary)\nplan (primary)\nworker (subagent)\n'; exit 0; fi
${debugBody}
`);
      chmodSync(bin, 0o755);
      return { dir, bin };
    };

    it('resolves every primary agent within budget', async () => {
      const { dir, bin } = makeBin(`printf '{"name":"%s","hidden":%s,\n  "permission": []}' "$3" "$([ "$3" = plan ] && echo true || echo false)"`);
      try {
        const out = await runOpenCodeAgentDiscovery(bin, dir, 5_000);
        expect(out.map(({ id, hidden, directLaunchAllowed }) => [id, hidden, directLaunchAllowed])).toEqual([
          ['build', false, true], ['plan', true, false], ['worker', false, false]
        ]);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });

    it('fails typed (debug-failed) instead of overrunning when debug commands outlast the budget', async () => {
      const { dir, bin } = makeBin('exec sleep 30');
      const started = Date.now();
      try {
        // Generous budget: the instant `agent list` must always finish inside it, so
        // only the hung debug phase can trip the typed failure (never a loaded host).
        await expect(runOpenCodeAgentDiscovery(bin, dir, 3_000)).rejects.toMatchObject({ code: 'debug-failed' });
        expect(Date.now() - started).toBeLessThan(15_000);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });

    it('fails typed (list-failed) when `agent list` itself hangs past the budget', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'zcc-oc-list-'));
      const bin = join(dir, 'opencode');
      writeFileSync(bin, '#!/bin/sh\nexec sleep 30\n');
      chmodSync(bin, 0o755);
      const started = Date.now();
      try {
        const error = await runOpenCodeAgentDiscovery(bin, dir, 400).catch((cause) => cause);
        expect(error).toBeInstanceOf(OpenCodeAgentDiscoveryError);
        expect(error).toMatchObject({ code: 'list-failed' });
        expect(error.agentId).toBeUndefined();
        expect(Date.now() - started).toBeLessThan(15_000);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });

    it('types every `agent list` failure mode as list-failed', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'zcc-oc-list-'));
      const script = (name: string, body: string) => {
        const bin = join(dir, name);
        writeFileSync(bin, `#!/bin/sh\n${body}\n`);
        chmodSync(bin, 0o755);
        return bin;
      };
      try {
        for (const bin of [
          join(dir, 'does-not-exist'),
          script('exit1', 'exit 1'),
          script('garbage', 'echo "totally unrecognized output"')
        ]) {
          await expect(runOpenCodeAgentDiscovery(bin, dir, 5_000)).rejects.toMatchObject({ code: 'list-failed' });
          await expect(runOpenCodeRoleDiscovery(bin, dir, 'build', 5_000)).rejects.toMatchObject({ code: 'list-failed' });
        }
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });

    describe('single-role resolution (launch path)', () => {
      const debugJson = `printf '{"name":"%s","hidden":%s,\n  "permission": []}' "$3" "$([ "$3" = secret ] && echo true || echo false)"`;
      const withBin = async (debugBody: string, run: (bin: string, dir: string) => Promise<void>, listBody?: string) => {
        const { dir, bin } = makeBin(debugBody);
        if (listBody) {
          writeFileSync(bin, `#!/bin/sh
if [ "$1" = "agent" ]; then ${listBody}; fi
${debugBody}
`);
        }
        try { await run(bin, dir); } finally { rmSync(dir, { recursive: true, force: true }); }
      };

      it('resolves a visible primary role with one debug call and never touches other agents', async () => {
        await withBin(`echo "$3" >> "$(dirname "$0")/debug.log"; ${debugJson}`, async (bin, dir) => {
          const out = await runOpenCodeRoleDiscovery(bin, dir, 'build', 5_000);
          expect(out).toEqual([{ id: 'build', label: 'build', mode: 'primary', hidden: false, directLaunchAllowed: true }]);
          expect(readFileSync(join(dir, 'debug.log'), 'utf8').trim().split('\n')).toEqual(['build']);
        });
      });

      it('marks a hidden primary as not directly launchable', async () => {
        await withBin(debugJson, async (bin, dir) => {
          const out = await runOpenCodeRoleDiscovery(bin, dir, 'secret', 5_000);
          expect(out).toEqual([{ id: 'secret', label: 'secret', mode: 'primary', hidden: true, directLaunchAllowed: false }]);
        }, `printf 'secret (primary)\\n'; exit 0`);
      });

      it('returns the subagent descriptor (not launchable) even though the speculative debug fails', async () => {
        await withBin('exit 1', async (bin, dir) => {
          const out = await runOpenCodeRoleDiscovery(bin, dir, 'worker', 5_000);
          expect(out).toEqual([{ id: 'worker', label: 'worker', mode: 'subagent', hidden: false, directLaunchAllowed: false }]);
        });
      });

      it('returns nothing for an unknown role; its failed speculative debug is not an error', async () => {
        await withBin('exit 1', async (bin, dir) => {
          expect(await runOpenCodeRoleDiscovery(bin, dir, 'nope', 5_000)).toEqual([]);
        });
      });

      it('never spawns for an id that is not a plain agent id (flag injection)', async () => {
        await withBin(`touch "$(dirname "$0")/spawned"; exit 1`, async (bin, dir) => {
          for (const id of ['--help', '-x', '', 'a b', 'a;b', '../x', 'x'.repeat(300)]) {
            expect(await runOpenCodeRoleDiscovery(bin, dir, id, 5_000)).toEqual([]);
          }
          expect(existsSync(join(dir, 'spawned'))).toBe(false);
        }, `touch "$(dirname "$0")/spawned"; exit 1`);
      });

      it('types a failing debug as debug-failed and bad metadata as invalid-debug-metadata with the role id', async () => {
        await withBin('exit 3', async (bin, dir) => {
          await expect(runOpenCodeRoleDiscovery(bin, dir, 'build', 5_000))
            .rejects.toMatchObject({ code: 'debug-failed', agentId: 'build' });
        });
        await withBin('echo not-json', async (bin, dir) => {
          await expect(runOpenCodeRoleDiscovery(bin, dir, 'build', 5_000))
            .rejects.toMatchObject({ code: 'invalid-debug-metadata', agentId: 'build' });
        });
      });

      it('runs `agent list` and `debug agent <id>` concurrently (one CLI call of latency, not two)', async () => {
        // List refuses to answer until debug has started, so it only passes when the
        // two overlap; sequential execution would fail the list typed.
        await withBin(`touch "$(dirname "$0")/debug-started"; ${debugJson}`, async (bin, dir) => {
          const out = await runOpenCodeRoleDiscovery(bin, dir, 'build', 10_000);
          expect(out.map(({ id }) => id)).toEqual(['build']);
        }, `i=0; while [ ! -e "$(dirname "$0")/debug-started" ] && [ $i -lt 100 ]; do sleep 0.05; i=$((i+1)); done; [ -e "$(dirname "$0")/debug-started" ] || exit 9; printf 'build (primary)\\n'; exit 0`);
      });

      it('fails typed (debug-failed) when only the debug phase outlasts the budget', async () => {
        await withBin('exec sleep 30', async (bin, dir) => {
          await expect(runOpenCodeRoleDiscovery(bin, dir, 'build', 3_000)).rejects.toMatchObject({ code: 'debug-failed', agentId: 'build' });
        });
      });

      it('provider.discoverRoleTargets({ roleId }) returns only that role and scopes its cache per cwd + role', async () => {
        await withBin(`echo "$3" >> "$(dirname "$0")/debug.log"; ${debugJson}`, async (bin, dir) => {
          const config = { ...CONFIG, opencodeBinary: bin, nativeAgentDiscoveryEnabled: true };
          const provider = new OpenCodeProvider();
          expect(await provider.discoverRoleTargets({ cwd: dir, config, roleId: 'build' })).toEqual([
            { id: 'build', label: 'build', scope: ['local', 'remote'] }
          ]);
          expect(await provider.discoverRoleTargets({ cwd: dir, config, roleId: 'secret' })).toEqual([]);
          expect(await provider.discoverRoleTargets({ cwd: dir, config, roleId: 'worker' })).toEqual([]);
          // cached: a second lookup must not spawn debug for it again
          await provider.discoverRoleTargets({ cwd: dir, config, roleId: 'build' });
          const calls = readFileSync(join(dir, 'debug.log'), 'utf8').trim().split('\n');
          expect(calls.filter((id) => id === 'build')).toHaveLength(1);
          // a completed FULL catalog answers later role lookups with no new CLI call
          const full = await provider.discoverAgentDescriptors({ cwd: dir, config });
          expect(full.status).toBe('success');
          const before = readFileSync(join(dir, 'debug.log'), 'utf8');
          expect(await provider.discoverRoleTargets({ cwd: dir, config, roleId: 'plan' })).toEqual([
            { id: 'plan', label: 'plan', scope: ['local', 'remote'] }
          ]);
          expect(await provider.discoverRoleTargets({ cwd: dir, config, roleId: 'nope' })).toEqual([]);
          expect(readFileSync(join(dir, 'debug.log'), 'utf8')).toBe(before);
        }, `printf 'build (primary)\\nplan (primary)\\nsecret (primary)\\nworker (subagent)\\n'; exit 0`);
      });

      it('falls back to static roles when single-role discovery fails', async () => {
        await withBin('exit 3', async (bin, dir) => {
          const provider = new OpenCodeProvider();
          const config = { ...CONFIG, opencodeBinary: bin, nativeAgentDiscoveryEnabled: true };
          expect(await provider.discoverRoleTargets({ cwd: dir, config, roleId: 'build' }))
            .toEqual(provider.adapter.descriptor.targets?.roles ?? []);
        });
      });
    });
  });

  it('fails enrichment closed when any primary debug command fails', async () => {
    await expect(enrichOpenCodeAgentDescriptors([
      { id: 'visible', label: 'visible', mode: 'primary', hidden: false, directLaunchAllowed: true },
      { id: 'worker', label: 'worker', mode: 'subagent', hidden: false, directLaunchAllowed: false }
    ], async () => { throw new Error('sensitive debug failure'); })).rejects.toMatchObject({
      code: 'debug-failed',
      agentId: 'visible'
    });
  });

  it('classifies invalid debug metadata with only the safe candidate id', async () => {
    await expect(enrichOpenCodeAgentDescriptors([
      { id: 'visible', label: 'visible', mode: 'primary', hidden: false, directLaunchAllowed: true }
    ], async () => 'not json')).rejects.toMatchObject({
      code: 'invalid-debug-metadata',
      agentId: 'visible'
    });
  });

  it('projects internal discovery errors to renderer-safe typed failures', async () => {
    expect(OpenCodeProvider.failureResult(new OpenCodeAgentDiscoveryError('list-failed'))).toEqual({
      status: 'failure',
      reason: 'list-failed'
    });
    expect(OpenCodeProvider.failureResult(
      new OpenCodeAgentDiscoveryError('debug-failed', 'build', { cause: new Error('/secret/path permission denied') })
    )).toEqual({ status: 'failure', reason: 'debug-failed', agentId: 'build' });
    expect(OpenCodeProvider.failureResult(new Error('raw stdout and prompt'))).toEqual({
      status: 'failure',
      reason: 'list-failed'
    });
  });

  it('rejects non-empty permission or log output when no safe heading exists', () => {
    expect(() => parseOpenCodeAgentDiscoveryOutput('  [\nwarning\n  ]'))
      .toThrow('OpenCode agent discovery returned non-empty unrecognized output');
  });

  it('filters role targets authoritatively before launch mapping', () => {
    expect(OpenCodeProvider.roleTargetsFromDiscovery({ status: 'success', descriptors: [
      { id: 'build', label: 'build', mode: 'subagent', hidden: false, directLaunchAllowed: false },
      { id: 'hidden', label: 'hidden', mode: 'primary', hidden: true, directLaunchAllowed: false },
      { id: 'general', label: 'general', mode: 'all', hidden: false, directLaunchAllowed: true }
    ] }, [
      { id: 'build', label: 'Build', scope: ['local'] },
      { id: 'plan', label: 'Plan', scope: ['local'] }
    ])).toEqual([{ id: 'general', label: 'general', scope: ['local', 'remote'] }]);
  });

  it('keeps static fallback available to UI mapping after discovery failure', () => {
    const staticRoles = [{ id: 'build', label: 'Build', scope: ['local'] as ['local'] }];
    expect(OpenCodeProvider.roleTargetsFromDiscovery({ status: 'failure' }, staticRoles)).toBe(staticRoles);
  });

  it('contains unexpected discovery exceptions at launch preflight', async () => {
    class ThrowingOpenCodeProvider extends OpenCodeProvider {
      override async discoverAgentDescriptors(): ReturnType<OpenCodeProvider['discoverAgentDescriptors']> {
        throw new Error('parser escaped');
      }
    }
    await expect(new ThrowingOpenCodeProvider().discoverRoleTargets({
      cwd: '/repo', config: { ...CONFIG, nativeAgentDiscoveryEnabled: true }
    }))
      .resolves.toEqual(new ThrowingOpenCodeProvider().adapter.descriptor.targets?.roles);
  });

  it('uses built-in roles without invoking project discovery when disabled', async () => {
    class ThrowingOpenCodeProvider extends OpenCodeProvider {
      override async discoverAgentDescriptors(): ReturnType<OpenCodeProvider['discoverAgentDescriptors']> {
        throw new Error('discovery must not run');
      }
    }
    await expect(new ThrowingOpenCodeProvider().discoverRoleTargets({ cwd: '/repo', config: CONFIG }))
      .resolves.toEqual(new ThrowingOpenCodeProvider().adapter.descriptor.targets?.roles);
  });
});

describe('OpenCodeAgentDiscoveryCache role scope', () => {
  const d = (id: string) => ({ id, label: id, mode: 'primary' as const, hidden: false, directLaunchAllowed: true });
  it('caches per (command, cwd, role) apart from the full catalog and exposes only completed full entries via peek', async () => {
    const cache = new OpenCodeAgentDiscoveryCache();
    const role = vi.fn(async () => [d('build')]);
    expect(await cache.discover('oc', '/p', role, {}, 'build')).toEqual([d('build')]);
    await cache.discover('oc', '/p', role, {}, 'build');
    expect(role).toHaveBeenCalledTimes(1);
    expect(cache.peek('oc', '/p')).toBeUndefined();
    await cache.discover('oc', '/p', role, {}, 'plan');
    expect(role).toHaveBeenCalledTimes(2);
    const full = vi.fn(async () => [d('build'), d('plan')]);
    await cache.discover('oc', '/p', full);
    expect(cache.peek('oc', '/p')).toEqual([d('build'), d('plan')]);
    expect(cache.peek('oc', '/other')).toBeUndefined();
  });

  it('expires peek with the entry TTL', async () => {
    let now = 0;
    const cache = new OpenCodeAgentDiscoveryCache(1_000, 8, () => now);
    await cache.discover('oc', '/p', async () => [d('build')]);
    expect(cache.peek('oc', '/p')).toEqual([d('build')]);
    now = 2_000;
    expect(cache.peek('oc', '/p')).toBeUndefined();
  });

  it('a full refresh drops that cwd\'s scoped entries but not another cwd\'s', async () => {
    const cache = new OpenCodeAgentDiscoveryCache();
    const a = vi.fn(async () => [d('build')]);
    const b = vi.fn(async () => [d('build')]);
    await cache.discover('oc', '/p', a, {}, 'build');
    await cache.discover('oc', '/q', b, {}, 'build');
    await cache.discover('oc', '/p', async () => [d('build'), d('x')], { bypassCache: true });
    await cache.discover('oc', '/p', a, {}, 'build');
    await cache.discover('oc', '/q', b, {}, 'build');
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(1);
  });
});

describe('OpenCodeAgentDiscoveryCache role failure memory', () => {
  const d = (id: string) => ({ id, label: id, mode: 'primary' as const, hidden: false, directLaunchAllowed: true });
  it('replays a role failure to the next caller without re-running the CLI, until the TTL lapses', async () => {
    let now = 0;
    const cache = new OpenCodeAgentDiscoveryCache(Infinity, 8, () => now, 2, 128, 30_000);
    const boom = new Error('budget exhausted');
    const load = vi.fn().mockRejectedValueOnce(boom).mockResolvedValue([d('build')]);
    await expect(cache.discover('oc', '/p', load, {}, 'build')).rejects.toBe(boom);
    await expect(cache.discover('oc', '/p', load, {}, 'build')).rejects.toBe(boom);
    expect(load).toHaveBeenCalledTimes(1);
    // another role and another cwd are independent
    await expect(cache.discover('oc', '/p', async () => [d('plan')], {}, 'plan')).resolves.toEqual([d('plan')]);
    await expect(cache.discover('oc', '/q', async () => [d('build')], {}, 'build')).resolves.toEqual([d('build')]);
    now = 30_001;
    await expect(cache.discover('oc', '/p', load, {}, 'build')).resolves.toEqual([d('build')]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('shares one in-flight role discovery between concurrent preflight and re-check, and both see the same failure', async () => {
    const cache = new OpenCodeAgentDiscoveryCache();
    let reject!: (e: Error) => void;
    const load = vi.fn(() => new Promise<never>((_, r) => { reject = r; }));
    const a = cache.discover('oc', '/p', load, {}, 'build');
    const b = cache.discover('oc', '/p', load, {}, 'build');
    expect(load).toHaveBeenCalledTimes(1);
    const err = new Error('slow');
    reject(err);
    await expect(a).rejects.toBe(err);
    await expect(b).rejects.toBe(err);
    await expect(cache.discover('oc', '/p', load, {}, 'build')).rejects.toBe(err);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('explicit refresh and clearFailures drop remembered failures; full catalog failures are not remembered', async () => {
    const cache = new OpenCodeAgentDiscoveryCache();
    const load = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue([d('build')]);
    await expect(cache.discover('oc', '/p', load, {}, 'build')).rejects.toThrow('x');
    await expect(cache.discover('oc', '/p', load, { bypassCache: true }, 'build')).resolves.toEqual([d('build')]);

    const again = vi.fn().mockRejectedValueOnce(new Error('y')).mockResolvedValue([d('build')]);
    await expect(cache.discover('oc', '/r', again, {}, 'plan')).rejects.toThrow('y');
    cache.clearFailures();
    await expect(cache.discover('oc', '/r', again, {}, 'plan')).resolves.toEqual([d('build')]);

    const full = vi.fn().mockRejectedValueOnce(new Error('z')).mockResolvedValue([]);
    await expect(cache.discover('oc', '/s', full)).rejects.toThrow('z');
    await expect(cache.discover('oc', '/s', full)).resolves.toEqual([]);

    const fullFail = vi.fn().mockRejectedValue(new Error('w'));
    await expect(cache.discover('oc', '/t', fullFail, {}, 'build')).rejects.toThrow('w');
    await expect(cache.discover('oc', '/t', async () => [d('x')], { bypassCache: true })).resolves.toEqual([d('x')]);
    await expect(cache.discover('oc', '/t', async () => [d('build')], {}, 'build')).resolves.toEqual([d('build')]);
  });

  it('bounds the failure map and does not remember a queue-full rejection', async () => {
    const cache = new OpenCodeAgentDiscoveryCache(Infinity, 8, () => 0, 2, 128, 30_000, 2);
    const fail = vi.fn().mockRejectedValue(new Error('f'));
    for (const cwd of ['/1', '/2', '/3']) await expect(cache.discover('oc', cwd, fail, {}, 'build')).rejects.toThrow('f');
    expect(fail).toHaveBeenCalledTimes(3);
    await expect(cache.discover('oc', '/1', fail, {}, 'build')).rejects.toThrow('f'); // evicted: re-run
    expect(fail).toHaveBeenCalledTimes(4);
    await expect(cache.discover('oc', '/3', fail, {}, 'build')).rejects.toThrow('f'); // retained: replay
    expect(fail).toHaveBeenCalledTimes(4);

    const tiny = new OpenCodeAgentDiscoveryCache(Infinity, 8, () => 0, 1, 0);
    let release!: () => void;
    const hold = tiny.discover('oc', '/h', () => new Promise((r) => { release = () => r([]); }), {}, 'build');
    await expect(tiny.discover('oc', '/h2', async () => [], {}, 'build')).rejects.toThrow('queue is full');
    const ok = vi.fn(async () => [d('build')]);
    release();
    await hold;
    await expect(tiny.discover('oc', '/h2', ok, {}, 'build')).resolves.toEqual([d('build')]);
  });
});

describe('OpenCodeAgentDiscoveryCache', () => {
  it('dedupes in-flight work, caches success by binary and cwd, and bypasses only explicit refresh', async () => {
    let now = 1_000;
    const cache = new OpenCodeAgentDiscoveryCache(5_000, 2, () => now);
    let resolveFirst!: (value: readonly never[]) => void;
    const firstLoader = vi.fn(() => firstLoader.mock.calls.length === 1
      ? new Promise<readonly never[]>((resolve) => { resolveFirst = resolve; })
      : Promise.resolve([]));
    const first = cache.discover('/bin/opencode', '/one', firstLoader);
    const duplicate = cache.discover('/bin/opencode', '/one', firstLoader);
    expect(firstLoader).toHaveBeenCalledTimes(1);
    resolveFirst([]);
    await expect(Promise.all([first, duplicate])).resolves.toEqual([[], []]);

    await cache.discover('/bin/opencode', '/one', firstLoader);
    expect(firstLoader).toHaveBeenCalledTimes(1);
    await cache.discover('/other/opencode', '/one', vi.fn(async () => []));
    await cache.discover('/bin/opencode', '/two', vi.fn(async () => []));
    await cache.discover('/bin/opencode', '/one', firstLoader, { bypassCache: true });
    expect(firstLoader).toHaveBeenCalledTimes(2);

    now += 5_001;
    await cache.discover('/bin/opencode', '/one', firstLoader);
    expect(firstLoader).toHaveBeenCalledTimes(3);
  });

  it('keeps default discovery results for the app lifetime until explicit refresh', async () => {
    let now = 1_000;
    const cache = new OpenCodeAgentDiscoveryCache(undefined, 8, () => now);
    const load = vi.fn(async () => [] as const);
    await cache.discover('opencode', '/project', load);
    now += 86_400_000;
    await cache.discover('opencode', '/project', load);
    expect(load).toHaveBeenCalledTimes(1);
    await cache.discover('opencode', '/project', load, { bypassCache: true });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not retain failed discovery', async () => {
    const cache = new OpenCodeAgentDiscoveryCache();
    const loader = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce([]);
    await expect(cache.discover('opencode', '/one', loader)).rejects.toThrow('boom');
    await expect(cache.discover('opencode', '/one', loader)).resolves.toEqual([]);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('does not let an older automatic completion replace a newer force-refresh cache entry', async () => {
    const cache = new OpenCodeAgentDiscoveryCache();
    const oldResult = [{ id: 'old', label: 'old', mode: 'primary', hidden: false, directLaunchAllowed: true }] as const;
    const refreshedResult = [{ id: 'new', label: 'new', mode: 'primary', hidden: false, directLaunchAllowed: true }] as const;
    let resolveOld!: (value: typeof oldResult) => void;
    let resolveRefresh!: (value: typeof refreshedResult) => void;
    const oldLoad = cache.discover('opencode', '/one', () => new Promise((resolve) => { resolveOld = resolve; }));
    const refreshLoad = cache.discover(
      'opencode',
      '/one',
      () => new Promise((resolve) => { resolveRefresh = resolve; }),
      { bypassCache: true }
    );

    resolveRefresh(refreshedResult);
    await expect(refreshLoad).resolves.toEqual(refreshedResult);
    resolveOld(oldResult);
    await expect(oldLoad).resolves.toEqual(oldResult);

    const cachedLoad = vi.fn(async () => oldResult);
    await expect(cache.discover('opencode', '/one', cachedLoad)).resolves.toEqual(refreshedResult);
    expect(cachedLoad).not.toHaveBeenCalled();
  });

  it('globally bounds concurrent discovery across keys and cache-bypass calls', async () => {
    const cache = new OpenCodeAgentDiscoveryCache(5_000, 8, Date.now, 2);
    const releases: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    const loader = vi.fn(() => new Promise<readonly never[]>((resolve) => {
      active += 1;
      peak = Math.max(peak, active);
      releases.push(() => {
        active -= 1;
        resolve([]);
      });
    }));

    const discoveries = [
      cache.discover('opencode', '/one', loader, { bypassCache: true }),
      cache.discover('opencode', '/two', loader, { bypassCache: true }),
      cache.discover('opencode', '/three', loader, { bypassCache: true })
    ];
    await vi.waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
    expect(peak).toBe(2);
    releases.shift()?.();
    await vi.waitFor(() => expect(loader).toHaveBeenCalledTimes(3));
    expect(peak).toBe(2);
    releases.splice(0).forEach((release) => release());
    await expect(Promise.all(discoveries)).resolves.toEqual([[], [], []]);
  });

  it('coalesces force refreshes for the same key while preserving automatic bypass', async () => {
    const cache = new OpenCodeAgentDiscoveryCache();
    let resolveAutomatic!: (value: readonly never[]) => void;
    let resolveRefresh!: (value: readonly never[]) => void;
    const automaticLoader = vi.fn(() => new Promise<readonly never[]>((resolve) => { resolveAutomatic = resolve; }));
    const refreshLoader = vi.fn(() => new Promise<readonly never[]>((resolve) => { resolveRefresh = resolve; }));

    const automatic = cache.discover('opencode', '/one', automaticLoader);
    const refresh = cache.discover('opencode', '/one', refreshLoader, { bypassCache: true });
    const duplicateRefresh = cache.discover('opencode', '/one', refreshLoader, { bypassCache: true });

    expect(automaticLoader).toHaveBeenCalledTimes(1);
    expect(refreshLoader).toHaveBeenCalledTimes(1);
    expect(duplicateRefresh).toBe(refresh);
    resolveRefresh([]);
    resolveAutomatic([]);
    await expect(Promise.all([automatic, refresh, duplicateRefresh])).resolves.toEqual([[], [], []]);
  });

  it('rejects cleanly when the global pending queue is full', async () => {
    const cache = new OpenCodeAgentDiscoveryCache(5_000, 8, Date.now, 1, 2);
    const releases: Array<() => void> = [];
    const loader = vi.fn(() => new Promise<readonly never[]>((resolve) => releases.push(() => resolve([]))));

    const active = cache.discover('opencode', '/active', loader, { bypassCache: true });
    const pendingOne = cache.discover('opencode', '/pending-one', loader, { bypassCache: true });
    const pendingTwo = cache.discover('opencode', '/pending-two', loader, { bypassCache: true });
    await expect(cache.discover('opencode', '/overflow', loader, { bypassCache: true }))
      .rejects.toThrow('OpenCode agent discovery queue is full');
    expect(loader).toHaveBeenCalledTimes(1);

    releases.shift()?.();
    await vi.waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
    releases.shift()?.();
    await vi.waitFor(() => expect(loader).toHaveBeenCalledTimes(3));
    releases.shift()?.();
    await expect(Promise.all([active, pendingOne, pendingTwo])).resolves.toEqual([[], [], []]);
  });
});

describe('registry.providerFor — opencode family', () => {
  it('routes opencode profiles to the OpenCodeProvider', () => {
    expect(providerFor('opencode')).toBeInstanceOf(OpenCodeProvider);
    expect(providerFor('opencode-resume')).toBeInstanceOf(OpenCodeProvider);
    expect(providerFor('opencode-yolo')).toBeInstanceOf(OpenCodeProvider);
  });

  it('reuses ONE instance per family (built once, Rule 3)', () => {
    expect(providerFor('opencode')).toBe(providerFor('opencode-resume'));
    expect(providerFor('opencode')).toBe(providerFor('opencode-yolo'));
  });

  it('has a stable provider id', () => {
    expect(providerFor('opencode').id).toBe('opencode');
  });
});

describe('OpenCodeProvider', () => {
  const p = new OpenCodeProvider();

  it('builds only a registration-owned exact native resume plan', () => {
    expect(registrationFor('opencode')?.nativeConversationResume?.('ses_exact')).toEqual({
      profile: 'opencode-resume', resumeSessionId: 'ses_exact'
    });
  });
  const remote: ProjectRemote = { host: 'devbox', user: 'example-user', remotePath: '/home/user/core' };

  it('resolveLaunch: bare opencode, no args', () => {
    expect(p.resolveLaunch('opencode', CONFIG, false)).toEqual({ command: 'opencode', args: [] });
  });

  it('resolveLaunch: opencode-resume prepends --continue when no session id is detected', () => {
    expect(p.resolveLaunch('opencode-resume', CONFIG, false)).toEqual({
      command: 'opencode',
      args: ['--continue']
    });
  });

  it('resolveLaunch: opencode-resume targets a detected session id via --session', () => {
    expect(p.resolveLaunch('opencode-resume', CONFIG, false, 'ses_abc123')).toEqual({
      command: 'opencode',
      args: ['--session', 'ses_abc123']
    });
  });

  it('resolveLaunch: opencode-yolo passes --auto (auto-approve)', () => {
    expect(p.resolveLaunch('opencode-yolo', CONFIG, false)).toEqual({
      command: 'opencode',
      args: ['--auto']
    });
  });

  it('honors the configured opencodeBinary path', () => {
    const cfg: AppConfig = { ...CONFIG, opencodeBinary: '/opt/opencode/opencode' };
    expect(p.resolveLaunch('opencode', cfg, false).command).toBe('/opt/opencode/opencode');
  });

  it('leaves installation-specific models, providers and capability tiers to live inventory', () => {
    expect(p.adapter.descriptor.targets).toMatchObject({
      models: [], providers: [],
      modelLevelMapping: { low: undefined, medium: undefined, high: undefined, 'extra-high': undefined }
    });
  });

  it('describes 1.18.0 as a minimum supported and reviewed floor', () => {
    expect(p.adapter.evidence.every(({ observed }) =>
      observed?.startsWith('Minimum supported/reviewed CLI floor: 1.18.0.')
    )).toBe(true);
  });

  it('maps dynamic roles to explicit reviewed discovery evidence', () => {
    expect(p.dynamicRoleEvidenceTarget(
      { id: 'custom-reviewer', label: 'custom-reviewer', scope: ['local'] },
      '1.18.10'
    )).toEqual({
      id: 'opencode.role.discovery', label: 'custom-reviewer', scope: ['local'], evidenceVersion: '1.18.0'
    });
    expect(p.dynamicRoleEvidenceTarget(
      { id: 'general', label: 'general', scope: ['local', 'remote'] },
      '1.18.10'
    )).toEqual({
      id: 'opencode.role.discovery', label: 'general', scope: ['local', 'remote'], evidenceVersion: '1.18.0'
    });
    expect(p.adapter.evidence.filter(({ id }) => id === 'opencode.role.discovery').map(({ scope }) => scope))
      .toEqual(['local', 'remote']);
  });

  it('declares approved global execution-state mappings', () => {
    expect(p.adapter.descriptor.targets?.executionStateMapping).toEqual({
      plan: 'plan',
      interactive: 'default',
      'accept-edits': 'default',
      autonomous: 'build + auto-approve'
    });
    expect(p.executionContribution('opencode.execution.accept-edits')).toEqual({});
    expect(p.executionContribution('opencode.execution.autonomous')).toEqual({
      args: ['--agent', 'build', '--auto']
    });
  });

  it('declares argv-bound opening-task delivery for both local and remote launches', () => {
    expect(p.adapter.descriptor.initialTaskDelivery).toMatchObject({
      local: 'spawn-arg',
      remote: 'spawn-arg',
      acceptanceSignal: 'argv-bound'
    });
  });

  it('mcpEnv wires zcc-inbox as a remote server via OPENCODE_CONFIG_CONTENT', () => {
    const env = p.mcpEnv('opencode', 'http://127.0.0.1:8765/mcp/proj/sess');
    expect(Object.keys(env)).toEqual(['OPENCODE_CONFIG_CONTENT']);
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT)).toEqual({
      mcp: {
        'zcc-inbox': {
          type: 'remote',
          url: 'http://127.0.0.1:8765/mcp/proj/sess',
          enabled: true
        }
      }
    });
  });

  it('mcpEnv bakes the per-session URL straight into the value (no substitution token)', () => {
    const env = p.mcpEnv('opencode-resume', 'http://host/mcp/a/b');
    expect(env.OPENCODE_CONFIG_CONTENT).toContain('"url":"http://host/mcp/a/b"');
    expect(env.OPENCODE_CONFIG_CONTENT).not.toContain('${');
  });

  it('mcpConfigFile wires the SAME zcc-inbox block via the clobber-proof OPENCODE_CONFIG file', () => {
    const file = p.mcpConfigFile('opencode', 'http://127.0.0.1:8765/mcp/proj/sess');
    expect(file.envVar).toBe('OPENCODE_CONFIG');
    // Byte-identical to the env channel: OpenCode deep-merges the file back in, so a
    // shim that overwrites OPENCODE_CONFIG_CONTENT can't drop zcc-inbox.
    expect(JSON.parse(file.contents)).toEqual(
      JSON.parse(p.mcpEnv('opencode', 'http://127.0.0.1:8765/mcp/proj/sess').OPENCODE_CONFIG_CONTENT)
    );
  });

  it('arg builders are no-ops (OpenCode reads MCP/agents/hooks from its own config)', () => {
    expect(p.personaArgs({ id: 'p', name: 'P', appendSystemPrompt: 'x' }, 'opencode')).toEqual([]);
    expect(p.projectSettingsArgs({ model: 'opus' }, 'opencode')).toEqual([]);
    // MCP rides the env (mcpEnv), never argv.
    expect(p.mcpArgs('opencode', 'http://127.0.0.1/mcp/p/s')).toEqual([]);
    expect(p.guidanceArgs('opencode', 'Be concise.')).toEqual([]);
    expect(p.hookArgs('opencode', { stop: 'http://h/hook/stop/p/s' })).toEqual([]);
  });

  it('auth injection is empty (OpenCode authenticates via its own login)', () => {
    expect(p.authKey('opencode')).toBeNull();
    expect(p.authInjection('opencode', { baseUrl: 'https://x', token: 'k' })).toEqual({});
  });

  it('auto-mode always off', () => {
    expect(p.computeAutoModeActive({ profile: 'opencode', config: CONFIG, extraArgs: [] })).toBe(
      false
    );
  });

  it('baseArgsPinSession true only for opencode-resume', () => {
    expect(p.baseArgsPinSession('opencode-resume')).toBe(true);
    expect(p.baseArgsPinSession('opencode')).toBe(false);
    expect(p.baseArgsPinSession('opencode-yolo')).toBe(false);
  });

  it('capabilities: agent + promptArgv, no launcher-injected flags', () => {
    const caps = p.capabilities('opencode');
    expect(caps.isAgent).toBe(true);
    expect(caps.acceptsPromptArgv).toBe(true);
    expect(caps.hasTranscript).toBe(true);
    // The zcc-inbox MCP rides OPENCODE_CONFIG_CONTENT, NOT the claude --mcp-config
    // path, so this stays false (it gates the claude-only flag block in create()).
    expect(caps.injectsClaudeMcpConfig).toBe(false);
    expect(caps.supportsHooks).toBe(false);
    expect(caps.acceptsSessionId).toBe(false);
    expect(caps.acceptsPermissionMode).toBe(false);
    expect(caps.canAutoCloseOnFinish).toBe(false);
    expect(caps.emitsOscStatus).toBe(false);
  });

  it('remote command starts OpenCode in a pane-local login shell', () => {
    expect(p.buildRemoteCommand({ profile: 'opencode', config: CONFIG, remote }).cmd).toBe(
      `cd '/home/user/core' && exec 'bash' '-lic' ${shellQuote(`exec ${shellQuoteArgv(['opencode'])}`)}`
    );
  });

  it('exports remote MCP config INSIDE the login shell (survives profile re-source)', () => {
    const url = 'http://127.0.0.1:45678/mcp/project/session/token';
    const { cmd } = p.buildRemoteCommand({ profile: 'opencode', config: CONFIG, remote, remoteMcpUrl: url });
    const configContent = JSON.stringify({ mcp: { 'zcc-inbox': { type: 'remote', url, enabled: true } } });
    const inner = `export ${shellQuote(`OPENCODE_CONFIG_CONTENT=${configContent}`)}; exec ${shellQuoteArgv(['opencode'])}`;
    expect(cmd).toBe(`cd '/home/user/core' && exec 'bash' '-lic' ${shellQuote(inner)}`);
    // The var is set INSIDE the -lic script (after profile sourcing), NOT as an
    // outer `env KEY=… bash …` prefix — a login profile that configures opencode
    // re-sources over an outer `env` and clobbered zcc-inbox,
    // leaving the worker with no execution.work.* tools (kickoff-churn root cause).
    expect(cmd).not.toContain(`'env'`);
    expect(cmd).toContain('zcc-inbox');
  });

  it('remote command keeps resume and opening prompt inside the login shell argv', () => {
    const { cmd } = p.buildRemoteCommand({
      profile: 'opencode-resume',
      config: CONFIG,
      remote,
      extraArgs: ['--prompt', 'hello world']
    });
    expect(cmd).toBe(
      `cd '/home/user/core' && exec 'bash' '-lic' ${shellQuote(
        `exec ${shellQuoteArgv(['opencode', '--continue', '--prompt', 'hello world'])}`
      )}`
    );
  });

  it('quotes remote cwd and task bytes through both shell layers', () => {
    const { cmd } = p.buildRemoteCommand({
      profile: 'opencode',
      config: CONFIG,
      remote: { host: 'devbox', remotePath: "/srv/team's app" },
      extraArgs: ['--prompt', 'say "$(whoami)"; `id` $HOME']
    });
    expect(cmd).toBe(
      `cd '/srv/team'\\''s app' && exec 'bash' '-lic' ${shellQuote(
        `exec ${shellQuoteArgv(['opencode', '--prompt', 'say "$(whoami)"; `id` $HOME'])}`
      )}`
    );
  });

  it('does not use configured local binary paths for remote OpenCode', () => {
    const { cmd } = p.buildRemoteCommand({
      profile: 'opencode',
      config: { ...CONFIG, opencodeBinary: '/opt/local/opencode' },
      remote
    });
    expect(cmd).toContain("'opencode'");
    expect(cmd).not.toContain('/opt/local/opencode');
  });

  it('remote command binds verified structured target routing', () => {
    const { cmd } = p.buildRemoteCommand({
      profile: 'opencode',
      config: {
        ...CONFIG,
        harnessRouting: {
          schemaVersion: 1,
          byAdapter: {
            opencode: { modelTargetId: 'custom/gpt-6-luna', executionState: 'plan' }
          }
        }
      },
      remote,
      projectSettings: {
        harnessRouting: {
          schemaVersion: 1,
          byAdapter: {
            opencode: { modelTargetId: 'custom/gpt-5.6-terra-1M', executionState: 'interactive' }
          }
        }
      },
      persona: { id: 'p', name: 'P', modelLevel: 'high', executionState: 'accept-edits' },
      harnessRouting: {
        schemaVersion: 1,
        byAdapter: {
          opencode: { modelTargetId: 'custom/gemini-3.5-flash', executionState: 'autonomous' }
        }
      }
    });
    expect(cmd).toBe(
      `cd '/home/user/core' && exec 'bash' '-lic' ${shellQuote(
        `exec ${shellQuoteArgv(['opencode', '--model', 'custom/gemini-3.5-flash', '--agent', 'build', '--auto'])}`
      )}`
    );
  });

  it('title maps each profile', () => {
    expect(p.title('opencode')).toBe('opencode');
    expect(p.title('opencode-resume')).toBe('opencode --continue');
    expect(p.title('opencode-yolo')).toBe('opencode --auto');
  });

  it('validateRoutingCombination allows a native role with yolo --auto, not with execution state', () => {
    expect(p.validateRoutingCombination({
      roleTargetId: 'build',
      executionOrigin: 'explicit-native'
    })).toBeUndefined();
    expect(p.validateRoutingCombination({
      roleTargetId: 'build',
      executionOrigin: 'inherited-native-default'
    })).toBeUndefined();
    expect(p.validateRoutingCombination({
      roleTargetId: 'build',
      executionOrigin: 'portable-mapped'
    })).toBe('OpenCode native role and execution state require one compatible role policy; clear one selection');
    expect(p.validateRoutingCombination({
      roleTargetId: 'build',
      executionOrigin: 'explicit-native',
      executionTargetId: 'opencode.execution.plan'
    })).toBe('OpenCode native role and execution state require one compatible role policy; clear one selection');
  });

  describe('detectBlockedPrompt (LAS-07 — the non-OSC "needs-you" signal)', () => {
    // Captured live via node-pty (matches the binary source strings
    // `M(q,T("△")),M(q,T("Permission required"))` +
    // `options:{once:"Allow once",always:"Allow always"}`).
    const BLOCKED_SCREEN = [
      '△ Permission required',
      '  # Shell command',
      '$ echo hello > /tmp/oc_perm_test.txt',
      '  Allow once   Allow always   Reject'
    ].join('\n');

    it('matches the real OpenCode permission-prompt screen', () => {
      expect(p.detectBlockedPrompt('opencode', BLOCKED_SCREEN)).toBe(true);
    });

    it('matches on any single action label (title + one button)', () => {
      expect(p.detectBlockedPrompt('opencode', 'Permission required\nReject')).toBe(true);
      expect(p.detectBlockedPrompt('opencode', 'Permission required\nAllow once')).toBe(true);
      expect(p.detectBlockedPrompt('opencode', 'Permission required\nAllow always')).toBe(true);
    });

    it('is case-insensitive (defends against a repaint casing quirk)', () => {
      expect(p.detectBlockedPrompt('opencode', 'PERMISSION REQUIRED ... ALLOW ONCE')).toBe(true);
    });

    it('requires BOTH the title AND an action — prose mentioning permission cannot trip it', () => {
      // Streamed reasoning that happens to say "permission" is NOT a prompt.
      expect(
        p.detectBlockedPrompt('opencode', 'I need permission to edit this file, let me ask.')
      ).toBe(false);
      // The title alone (no action button visible yet) is not enough.
      expect(p.detectBlockedPrompt('opencode', '△ Permission required')).toBe(false);
      // An action word in ordinary output, no title.
      expect(p.detectBlockedPrompt('opencode', 'Reject the null hypothesis.')).toBe(false);
    });

    it('is a no-op for empty / ordinary output', () => {
      expect(p.detectBlockedPrompt('opencode', '')).toBe(false);
      expect(p.detectBlockedPrompt('opencode', 'Reading files and running the build...')).toBe(
        false
      );
    });

    // Surface 2 — the interactive QUESTION / ask-tool prompt (QuestionV2). Captured
    // from a live OpenCode question card: a numbered-options list + a "Type your own
    // answer" row + the select-footer key-hint bar `↑↓ select  enter submit  esc
    // dismiss`. The footer's `r("enter ")+"submit"` / `r("esc ")+"dismiss"` span
    // concatenation renders the two phrases contiguously.
    const QUESTION_SCREEN = [
      'How would you like to spend a free weekend?',
      '  1. Hiking in the mountains',
      '  2. Reading at home',
      '  3. Visiting a museum',
      '  4. Cooking a big meal',
      '  5. Type your own answer',
      '↑↓ select  enter submit  esc dismiss'
    ].join('\n');

    it('matches the interactive question surface via the select-footer key hints', () => {
      expect(p.detectBlockedPrompt('opencode', QUESTION_SCREEN)).toBe(true);
    });

    it('matches the current interactive question footer using "enter confirm"', () => {
      expect(
        p.detectBlockedPrompt('opencode', 'tab select  enter confirm  esc dismiss')
      ).toBe(true);
    });

    it('requires BOTH footer phrases — a lone "submit"/"dismiss" cannot trip it', () => {
      // Only one half of the key-hint pair present.
      expect(p.detectBlockedPrompt('opencode', 'press enter submit to continue')).toBe(false);
      expect(p.detectBlockedPrompt('opencode', 'press enter confirm to continue')).toBe(false);
      expect(p.detectBlockedPrompt('opencode', 'you can esc dismiss this later')).toBe(false);
      // Prose that mentions submit/dismiss but never the contiguous key hints.
      expect(
        p.detectBlockedPrompt('opencode', 'I will submit the PR and dismiss the warning.')
      ).toBe(false);
    });
  });
});

describe('parseOpenCodeModelIds', () => {
  it('keeps provider/model ids, trims, dedupes first-seen, and drops noise', () => {
    expect(parseOpenCodeModelIds([
      '  custom/gpt-6.1-sol  ',
      'Available models:',        // banner — no slash
      'custom/grok-4.6',
      'custom/gpt-6.1-sol',     // duplicate
      '',                         // blank
      '-flag',                    // starts with '-' → rejected id shape
      'bare-model',               // no slash
      'custom/gemini-3.5-flash'
    ].join('\n'))).toEqual([
      'custom/gpt-6.1-sol',
      'custom/grok-4.6',
      'custom/gemini-3.5-flash'
    ]);
  });

  it('returns an empty list for whitespace or pure-banner output', () => {
    expect(parseOpenCodeModelIds(' \n\t\r\n')).toEqual([]);
    expect(parseOpenCodeModelIds('Fetching models...\nNo models configured')).toEqual([]);
  });
});

describe('OpenCodeProvider.explainUnexpectedExit', () => {
  const p = new OpenCodeProvider();
  const NOT_FOUND = 'Error: ProviderModelNotFoundError: model custom/retired-model not found';

  it('explains an exit-64 ProviderModelNotFoundError with an actionable message', () => {
    const msg = p.explainUnexpectedExit('opencode', 64, NOT_FOUND);
    expect(msg).toContain('no longer available on the gateway');
    expect(msg).toMatch(/--agent|routing|persona/i);
  });

  it('matches the generic model-not-found phrasing case-insensitively', () => {
    expect(p.explainUnexpectedExit('opencode', 64, 'ModelNotFoundError')).toBeTruthy();
    expect(p.explainUnexpectedExit('opencode', 64, 'the requested Model X not Found here')).toBeTruthy();
  });

  it('stays silent for a different exit code or an unrelated crash', () => {
    expect(p.explainUnexpectedExit('opencode', 1, NOT_FOUND)).toBeUndefined();
    expect(p.explainUnexpectedExit('opencode', 64, 'Segmentation fault')).toBeUndefined();
    expect(p.explainUnexpectedExit('opencode', 0, NOT_FOUND)).toBeUndefined();
  });
});

describe('OpenCodeProvider.discoverModelTargets', () => {
  const p = new OpenCodeProvider();
  const scripts: string[] = [];

  const fakeBinary = (body: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-oc-models-'));
    const path = join(dir, 'opencode');
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    chmodSync(path, 0o755);
    scripts.push(dir);
    return path;
  };

  afterAll(() => {
    for (const dir of scripts) rmSync(dir, { recursive: true, force: true });
  });

  it('returns the live gateway ids parsed from `opencode models`', async () => {
    const bin = fakeBinary('printf "custom/gpt-6.1-sol\\ncustom/grok-4.6\\n"');
    const cfg: AppConfig = { ...CONFIG, opencodeBinary: bin };
    // Unique cwd per binary keeps the module-level discovery cache from colliding.
    await expect(p.discoverModelTargets({ cwd: tmpdir(), config: cfg }))
      .resolves.toEqual(['custom/gpt-6.1-sol', 'custom/grok-4.6']);
  });

  it('returns the live inventory without writing it onto the shared provider', async () => {
    const bin = fakeBinary('printf "custom/gpt-7-luna\\ncustom/gpt-7-terra\\ncustom/gpt-7-sol\\n"');
    const cfg: AppConfig = { ...CONFIG, opencodeBinary: bin };
    const ids = await p.discoverModelTargets({ cwd: tmpdir(), config: cfg });
    expect(ids).toEqual(['custom/gpt-7-luna', 'custom/gpt-7-terra', 'custom/gpt-7-sol']);
    expect(p.adapter.descriptor.targets?.models).toEqual([]);
    const view = withLiveModelTargets(p, ids);
    expect(view.adapter.descriptor.targets?.models.map(({ id }) => id)).toEqual(ids);
    expect(Object.values(view.adapter.descriptor.targets!.modelLevelMapping)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('returns undefined when the CLI exits non-zero without inventing models', async () => {
    const bin = fakeBinary('echo "boom" >&2\nexit 1');
    const cfg: AppConfig = { ...CONFIG, opencodeBinary: bin };
    await expect(p.discoverModelTargets({ cwd: tmpdir(), config: cfg })).resolves.toBeUndefined();
  });

  it('remembers a failed probe so preflight and commit agree and the timeout is paid once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-oc-flaky-'));
    scripts.push(dir);
    const marker = join(dir, 'seen');
    // Fails the first run, would succeed on any later run.
    const bin = fakeBinary(`if [ ! -e "${marker}" ]; then : > "${marker}"; exit 1; fi\nprintf "custom/retry-a\\n"`);
    const cfg: AppConfig = { ...CONFIG, opencodeBinary: bin };
    const input = { cwd: dir, config: cfg };
    await expect(p.discoverModelTargets(input)).resolves.toBeUndefined();
    // Commit-time re-check inside the TTL: same answer, no second probe.
    await expect(p.discoverModelTargets(input)).resolves.toBeUndefined();
    expect(existsSync(marker)).toBe(true);
    // Invalidation drops the failure record; the next probe sees the healthy CLI.
    invalidateOpenCodeModels();
    await expect(p.discoverModelTargets(input)).resolves.toEqual(['custom/retry-a']);
  });

  it('re-probes once the failure record expires', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-oc-expire-'));
    scripts.push(dir);
    const marker = join(dir, 'seen');
    const bin = fakeBinary(`if [ ! -e "${marker}" ]; then : > "${marker}"; exit 1; fi\nprintf "custom/after-ttl\\n"`);
    const input = { cwd: dir, config: { ...CONFIG, opencodeBinary: bin } as AppConfig };
    const now = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      await expect(p.discoverModelTargets(input)).resolves.toBeUndefined();
      spy.mockReturnValue(now + 31_000);
      await expect(p.discoverModelTargets(input)).resolves.toEqual(['custom/after-ttl']);
    } finally {
      spy.mockRestore();
    }
  });

  it('caches an empty parse as a failure, then reports undefined', async () => {
    const bin = fakeBinary('printf "nothing usable\\n"');
    const cfg: AppConfig = { ...CONFIG, opencodeBinary: bin };
    await expect(p.discoverModelTargets({ cwd: tmpdir(), config: cfg })).resolves.toBeUndefined();
    await expect(p.discoverModelTargets({ cwd: tmpdir(), config: cfg })).resolves.toBeUndefined();
  });

  it('returns undefined when the CLI lists nothing usable (empty parse is not authoritative)', async () => {
    const bin = fakeBinary('printf "Fetching models...\\nNo models configured\\n"');
    const cfg: AppConfig = { ...CONFIG, opencodeBinary: bin };
    await expect(p.discoverModelTargets({ cwd: tmpdir(), config: cfg })).resolves.toBeUndefined();
  });
});

describe('OpenCode portable model levels', () => {
  it('requires an authorized concrete model for a requested portable level', () => {
    const view = withLiveModelTargets(new OpenCodeProvider(), ['provider-a/fast', 'provider-b/large']);
    const input = { config: CONFIG, profile: 'opencode' as const, extraArgs: [], scope: 'local' as const };
    expect(resolveModelTarget(view, input).targetId).toBeUndefined();
    const low = { ...input, persona: { id: 'p', name: 'P', modelLevel: 'low' as const } };
    // No seeded rule matches this inventory: strict callers fail, others use the harness default.
    expect(() => resolveModelTarget(view, { ...low, strictTier: true }))
      .toThrow('OpenCode does not support low model level.');
    expect(resolveModelTarget(view, low)).toMatchObject({ tierFallback: 'low', contribution: {} });
    expect(resolveModelTarget(view, low).targetId).toBeUndefined();
    expect(resolveModelTarget(view, { ...input, persona: { id: 'p', name: 'P', modelLevel: 'low' },
      authorizedModel: { adapterId: 'opencode', level: 'low', targetId: 'provider-a/fast' } }).targetId)
      .toBe('provider-a/fast');
  });
});

describe('OpenCode launch-scoped live model view (OC1)', () => {
  it('overlays installed IDs and namespaces while the shared provider remains empty', () => {
    const shared = new OpenCodeProvider();
    const view = withLiveModelTargets(shared, ['custom/gpt-7-luna', 'custom/gpt-7-luna', 'custom/gemini-4', 'bare-model', '--unsafe']);
    expect(view).not.toBe(shared);
    expect(view.adapter.descriptor.targets?.models.map(({ id, provider }) => [id, provider])).toEqual([
      ['custom/gpt-7-luna', 'custom'], ['custom/gemini-4', 'custom']
    ]);
    expect(view.adapter.descriptor.targets?.providers).toEqual([{ id: 'custom', label: 'custom' }]);
    expect(view.adapter.evidence.some(({ id, scope }) => id === 'custom/gemini-4' && scope === 'remote')).toBe(true);
    expect(shared.adapter.descriptor.targets?.models.some(({ id }) => id === 'custom/gemini-4')).toBe(false);
    // Behaviour is inherited from the shared instance; only `adapter` differs.
    expect(view.modelContribution('custom/gemini-4')).toEqual({ args: ['--model', 'custom/gemini-4'] });
    expect(view.nativeRolePinsModel).toBe(true);
  });

  it('returns the shared provider for an absent or empty inventory', () => {
    const shared = new OpenCodeProvider();
    expect(withLiveModelTargets(shared, undefined)).toBe(shared);
    expect(withLiveModelTargets(shared, [])).toBe(shared);
    expect(shared.liveModelAdapter([])).toBe(shared.adapter);
  });

  it('renders a remote command with the authorized model pin verbatim, never a re-mapped level', () => {
    const remote = { host: 'box', remotePath: '/srv/p' } as ProjectRemote;
    const persona = { id: 'p', name: 'P', modelLevel: 'low' as const };
    const render = registrationFor('opencode')!.renderRemoteCommand;
    const a = render({ profile: 'opencode', config: CONFIG, remote, persona,
      authorizedModel: { adapterId: 'opencode', level: 'low', targetId: 'custom/gpt-7-luna' } });
    const b = render({ profile: 'opencode', config: CONFIG, remote, persona,
      authorizedModel: { adapterId: 'opencode', level: 'low', targetId: 'custom/gpt-8-luna' } });
    // Without a pin or a live inventory the tier falls back to the harness default model.
    expect(render({ profile: 'opencode', config: CONFIG, remote, persona }).cmd).not.toContain('--model');
    expect(a.cmd).toContain('custom/gpt-7-luna');
    expect(b.cmd).toContain('custom/gpt-8-luna');
    expect(b.cmd).not.toContain('gpt-7-luna');
    // Invalidating the probe cache cannot change an already-authorized pin.
    invalidateOpenCodeModels();
    expect(render({ profile: 'opencode', config: CONFIG, remote, persona,
      authorizedModel: { adapterId: 'opencode', level: 'low', targetId: 'custom/gpt-7-luna' } }).cmd).toContain('custom/gpt-7-luna');
  });
});

describe.runIf(process.env.ZCC_LIVE_OPENCODE === '1')('OpenCodeProvider live discovery', () => {
  it('discovers this project through the real CLI', async () => {
    const result = await new OpenCodeProvider().discoverAgentDescriptors({
      cwd: process.cwd(),
      config: CONFIG
    }, { bypassCache: true });
    expect(result).toMatchObject({ status: 'success' });
    if (result.status === 'success') {
      // Assert only the built-in primaries every install has — never a
      // developer-local custom agent name (kept out of the committed suite).
      expect(result.descriptors.filter(({ directLaunchAllowed }) => directLaunchAllowed).map(({ id }) => id))
        .toEqual(expect.arrayContaining(['build', 'plan']));
      expect(result.descriptors.filter(({ hidden }) => hidden).map(({ id }) => id))
        .toEqual(expect.arrayContaining(['compaction', 'summary', 'title']));
    }
  }, 30_000);
});

describe('classifyOpenCodePaneCommand', () => {
  it('classifies the agent binary / node runtime as alive', () => {
    for (const cmd of ['opencode', 'node', 'bun', 'opencode-ai', 'OpenCode', '/usr/local/bin/opencode', ' node ']) {
      expect(classifyOpenCodePaneCommand(cmd)).toBe('alive');
    }
  });

  it('classifies a bare/login shell as dead (agent exited, wrapper survives)', () => {
    for (const cmd of ['bash', 'zsh', 'sh', 'fish', 'dash', '-bash', '-zsh', '/bin/bash', 'BASH']) {
      expect(classifyOpenCodePaneCommand(cmd)).toBe('dead');
    }
  });

  it('classifies empty or unrecognized output as unknown (fail safe — never a false dead)', () => {
    for (const cmd of ['', '   ', 'ssh', 'tmux', 'vim', 'python', 'unknown-thing']) {
      expect(classifyOpenCodePaneCommand(cmd)).toBe('unknown');
    }
  });
});

describe('OpenCodeProvider agent-liveness capability', () => {
  it('reports agent liveness and classifies via the shared classifier', () => {
    const provider = new OpenCodeProvider();
    expect(provider.reportsAgentLiveness).toBe(true);
    expect(provider.classifyPaneCommand('bash')).toBe('dead');
    expect(provider.classifyPaneCommand('opencode')).toBe('alive');
  });

  it('opts into a bracketed-paste envelope on injected replies', () => {
    // OpenCode's Go TUI has no burst-paste heuristic, so a multi-line assignment
    // must arrive bracketed or each embedded newline submits an early, truncated
    // turn. Claude/shell keep the base default (false) — asserted below.
    expect(new OpenCodeProvider().submitViaBracketedPaste).toBe(true);
  });
});
