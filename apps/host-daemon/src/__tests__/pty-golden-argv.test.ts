import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';

// Automated launches create a per-run Claude config dir under the Zana data dir;
// keep those out of the real user's ~/.zcc.
const goldenDataDir = mkdtempSync(join(tmpdir(), 'pty-golden-'));
// Isolation only applies when the isolated dir can authenticate, so pin an API
// key to keep the snapshot independent of the machine's real Claude login.
const priorEnv = { ZCC_DATA_DIR: process.env.ZCC_DATA_DIR, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
process.env.ZCC_DATA_DIR = goldenDataDir;
process.env.ANTHROPIC_API_KEY = 'golden-test-key';
afterAll(() => {
  rmSync(goldenDataDir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(priorEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/**
 * GOLDEN-ARGV REGRESSION NET for the harness-seam extraction.
 *
 * This suite captures the EXACT command, argv, session-scoped env, and the
 * remote command string that the launch layer emits today, across the matrix
 * of {profile} × {persona/projectSettings} × {interactive/scheduled}. The
 * snapshots are recorded against the PRE-refactor `pty.ts`; the LaunchProvider
 * extraction must keep every one of them byte-identical (§Phase 3 of
 * `.zcc/library/designs/harness-and-llm-extraction-master-plan.md`).
 *
 * Minted UUIDs (the per-tab `--session-id` and the identity baked into the
 * ZCC_*_URL env) are normalized to `<UUID>` so the snapshot is stable across
 * runs while still asserting the URL SHAPE and every flag around them.
 */

/**
 * Golden snapshots name harness CLIs by basename. `resolveHarnessCommand` may
 * turn `claude` into `/Users/…/.local/bin/claude` or `/opt/homebrew/bin/codex`.
 * Keep system shells and the scheduled supervisor path so `normalize()` can
 * still tokenise them.
 */
function snapshotCommand(command: string): string {
  if (!command.includes('/') && !command.includes('\\')) return command;
  if (command.endsWith('scheduled-supervisor')) return command;
  if (/^(\/bin\/|\/sbin\/|\/usr\/bin\/|\/usr\/sbin\/)/.test(command)) return command;
  return command.replace(/.*[/\\]/, '') || command;
}

function snapshotSpawnArgs(command: string, args: string[]): string[] {
  if (!command.endsWith('scheduled-supervisor') || args.length === 0) return args;
  return [snapshotCommand(args[0]!), ...args.slice(1)];
}

interface SpawnCall {
  command: string;
  args: string[];
  env: Record<string, string>;
}

const spawns: SpawnCall[] = [];

vi.mock('node-pty', () => ({
  spawn: (command: string, args: string[], opts: { env?: Record<string, string> }) => {
    spawns.push({ command, args, env: opts?.env ?? {} });
    return {
      pid: 4000 + spawns.length,
      write() {},
      onData() {},
      onExit() {},
      resize() {},
      kill() {}
    };
  }
}));

// Deterministic MCP config path so the snapshot doesn't depend on ~/.zcc.
vi.mock('../mcp-config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../mcp-config.js')>();
  return {
    ensureMcpConfigForProjectSync: (id: string, extra?: string[]) =>
      `/tmp/${id}/.mcp.json${extra?.length ? `?extra=${extra.join(',')}` : ''}`,
    alwaysOnPluginMcpAllowlist: () => [],
    sessionPluginMcpServers: () => [],
    // Allowlist launches use the REAL builder against an empty Claude config so the
    // written file (zcc-inbox presence, AC-14d) is asserted, not stubbed.
    externallyProvidedAllowlistEntries: actual.externallyProvidedAllowlistEntries,
    prepareSessionMcpConfig: (input: Parameters<typeof actual.prepareSessionMcpConfig>[0]) =>
      actual.prepareSessionMcpConfig({ ...input, env: { CLAUDE_CONFIG_DIR: goldenDataDir } as NodeJS.ProcessEnv })
  };
});

// tmux never wraps in tests (keep the bare argv), regardless of the host.
vi.mock('../tmux.js', () => ({
  isTmuxAvailable: () => false,
  buildLocalTmuxCommand: (_id: string, command: string, args: string[]) => ({ command, args }),
  wrapRemoteTmux: (_id: string, quoted: string) => quoted,
  tmuxSessionName: (sessionId: string) => `cc-${sessionId}`
}));

// Model-alias resolution reads the developer's real ~/.claude/settings.json
// `model` field (see model-resolve.ts), which would make these golden argv
// snapshots machine-dependent (`--model opus` → whatever concrete id that
// machine pins). This suite asserts the argv SHAPE — that a bare family alias
// is emitted unchanged — so we pin the resolver to identity here; its own
// substitution behaviour is covered by model-resolve.test.ts.
vi.mock('@zana-ai/zcc-llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zana-ai/zcc-llm')>();
  return { ...actual, resolveModelAlias: (model: string) => model };
});

// resolveGenuineClaudeFromPath scans real PATH + spawns `--version` to prefer
// a genuine Claude Code CLI over an ambient shim. Pin to pass-through so this
// snapshot suite's `command: 'claude'` stays independent of whatever
// `claude`-named executables sit on the machine running the suite.
vi.mock('../harness/claude/binary-identity.js', () => ({
  resolveGenuineClaudeFromPath: (fallback: string) => fallback
}));

import { PtyManager, applyHeapCeiling } from '../pty.js';
import { codexHarness } from '../harness/codex/registration.js';
import type { CodexProvider } from '../harness/codex/provider.js';
import { join } from 'node:path';
import type {
  AppConfig,
  Persona,
  ProjectSettings,
  ProjectRemote,
  LaunchProfileId
} from '@zana-ai/zcc-domain/product';

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SESSION_CREDENTIAL_RE = /\b[0-9a-f]{64}\b/gi;
const MCP_BASE = 'http://127.0.0.1:39999';
// The remote reverse-tunnel loopback port is derived from the (random) session
// id (`remotePortForSession`), so it varies per run. Mask it in both places it
// appears — the `ssh -R <port>:127.0.0.1:<mcp>` forward and the `ZCC_*_URL`
// hook endpoints — so the golden snapshots stay stable. The fixed local MCP
// port (39999) is left intact so a drift there still trips the snapshot.
const REVERSE_FORWARD_RE = /\b\d{4,5}(:127\.0\.0\.1:39999)/g;
const HOOK_PORT_RE = /(127\.0\.0\.1:)\d{4,5}(\/hook)/g;
const SCHEDULED_SUPERVISOR_RE = /(?:[A-Za-z]:)?[^"\\]+\/resources\/scheduled-supervisor/g;

/** Replace every UUID + the derived remote port with stable tokens so snapshots don't churn per run. */
function normalize<T>(value: T): T {
  const masked = JSON.stringify(value)
    .replace(/[^"]*\/zcc-session-mcp\//g, '<SESSION_MCP_DIR>/')
    .replace(UUID_RE, '<UUID>')
    .replace(SESSION_CREDENTIAL_RE, '<SESSION_CREDENTIAL>')
    .replace(REVERSE_FORWARD_RE, '<PORT>$1')
    .replace(HOOK_PORT_RE, '$1<PORT>$2')
    .replace(SCHEDULED_SUPERVISOR_RE, '<SCHEDULED_SUPERVISOR>');
  return JSON.parse(masked);
}

/** Only the session-scoped ZCC_* env keys the launcher sets (identity-bearing). */
const SESSION_ENV_KEYS = [
  'ZCC_MCP_URL',
  'ZCC_HOOK_URL',
  'ZCC_NOTIFY_URL',
  'ZCC_FIRSTPROMPT_URL',
  'ZCC_SUBAGENT_URL',
  'ZCC_OVERSEER_URL',
  'ZCC_CONTENTSCREEN_URL',
  'ZCC_SESSION_ID',
  'ZCC_PROJECT_ID',
  'ZCC_THREAD_ID',
  'CLAUDE_CODE_ENABLE_AUTO_MODE',
  'MASTRACODE_YOLO',
  // The launcher defaults a UTF-8 locale when none was inherited (#857), so it
  // is part of the launch contract. LC_ALL / LC_CTYPE are not listed: a user who
  // set one is left alone and nothing is defaulted, which env.test.ts asserts.
  'LANG'
  // NODE_OPTIONS deliberately excluded: it inherits the parent (vitest's own
  // --max-old-space-size), so it's machine-dependent. Covered separately via
  // the pure applyHeapCeiling assertions above.
] as const;

function pickSessionEnv(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of SESSION_ENV_KEYS) {
    if (env[k] !== undefined) out[k] = env[k];
  }
  return out;
}

// HERMETIC ENV: the launcher spreads `...process.env` into every spawn, so any
// ambient ZCC_* session var (present when this suite runs INSIDE a live Zana
// session) leaks into the snapshot. A profile that sets its OWN value (claude's
// fixed-port ZCC_MCP_URL) masks the leak, but a profile that does NOT set one
// (shell has no mcpConfigPath → no ZCC_MCP_URL) inherits the parent session's
// URL verbatim — a random ephemeral port that churns the snapshot every run.
// Strip these once at load so the snapshots assert exactly what the launcher
// sets, independent of who ran it. (SESSION_ENV_KEYS excludes NODE_OPTIONS by
// design — it's asserted separately via the pure applyHeapCeiling tests.)
// Clear every locale input so the no-inherited-locale snapshots exercise the fallback.
for (const k of [...SESSION_ENV_KEYS, 'LC_ALL', 'LC_CTYPE']) {
  delete (process.env as Record<string, string | undefined>)[k];
}

const BASE_CONFIG: AppConfig = {
  version: 1,
  theme: 'dark',
  shell: '/bin/zsh',
  claudeBinary: 'claude',
  fontSize: 13,
  lastProjectId: null
};

const PERSONA: Persona = {
  id: 'persona-1',
  name: 'Reviewer',
  appendSystemPrompt: 'You are a careful reviewer.',
  addDirs: ['/extra/context'],
  allowedTools: ['Read', 'Grep'],
  deniedTools: ['Bash'],
  model: 'opus',
  permissionMode: 'acceptEdits'
};

const PROJECT_SETTINGS: ProjectSettings = {
  appendSystemPrompt: 'Project house rules.',
  addDirs: ['/project/docs'],
  allowedTools: ['Write'],
  deniedTools: ['WebFetch'],
  model: 'sonnet',
  permissionMode: 'plan',
  extraArgs: ['--verbose']
};

const PROFILES: LaunchProfileId[] = [
  'claude',
  'claude-resume',
  'claude-yolo',
  'cursor',
  'cursor-resume',
  'cursor-yolo',
  'codex',
  'codex-resume',
  'codex-yolo',
  'pi',
  'pi-resume',
  'opencode',
  'opencode-resume',
  'opencode-yolo',
  'grok',
  'grok-resume',
  'grok-yolo',
  'mastracode',
  'mastracode-resume',
  'mastracode-yolo',
  'afcode',
  'afcode-resume',
  'afcode-yolo',
  'shell'
];
type LayerName = 'plain' | 'persona' | 'projectSettings' | 'persona+projectSettings';
const LAYERS: LayerName[] = ['plain', 'persona', 'projectSettings', 'persona+projectSettings'];

function layerOpts(layer: LayerName): { persona?: Persona; projectSettings?: ProjectSettings } {
  switch (layer) {
    case 'plain':
      return {};
    case 'persona':
      return { persona: PERSONA };
    case 'projectSettings':
      return { projectSettings: PROJECT_SETTINGS };
    case 'persona+projectSettings':
      return { persona: PERSONA, projectSettings: PROJECT_SETTINGS };
  }
}

describe('golden argv — local create() matrix', () => {
  beforeEach(() => {
    spawns.length = 0;
  });

  for (const profile of PROFILES) {
    for (const layer of LAYERS) {
      for (const scheduled of [false, true]) {
        const label = `${profile} · ${layer} · ${scheduled ? 'scheduled' : 'interactive'}`;
        it(label, () => {
          const mgr = new PtyManager();
          mgr.setMcpBaseUrl(MCP_BASE);
          mgr.create({
            projectId: 'proj1',
            profile,
            cwd: '/tmp/work',
            cols: 80,
            rows: 24,
            config: BASE_CONFIG,
            scheduled,
            ...layerOpts(layer)
          });
          expect(spawns.length).toBe(1);
          const call = spawns[0];
          expect(
            normalize({
              command: snapshotCommand(call.command),
              args: snapshotSpawnArgs(call.command, call.args),
              sessionEnv: pickSessionEnv(call.env)
            })
          ).toMatchSnapshot();
        });
      }
    }
  }
});

describe('golden argv — per-session plugin instructions', () => {
  beforeEach(() => {
    spawns.length = 0;
  });

  for (const profile of ['claude', 'codex'] as const) {
    it(`${profile} · plugin instructions · interactive`, () => {
      const mgr = new PtyManager();
      mgr.setMcpBaseUrl(MCP_BASE);
      mgr.create({
        projectId: 'proj1', profile, cwd: '/tmp/work', cols: 80, rows: 24, config: BASE_CONFIG,
        pluginInstructions: 'Instructions from the ZCC plugin "demo":\nbe polite'
      });
      const call = spawns[0];
      expect(
        normalize({
          command: snapshotCommand(call.command),
          args: snapshotSpawnArgs(call.command, call.args),
          sessionEnv: pickSessionEnv(call.env)
        })
      ).toMatchSnapshot();
    });
  }
});

describe('preallocated launch identity', () => {
  it.each([false, true])('records actual local/remote hook-base evidence (headless=%s)', (headless) => {
    for (const hookBase of [false, true]) {
      const mgr = new PtyManager();
      if (hookBase) mgr.setMcpBaseUrl(MCP_BASE);
      // This test asserts the capability surface's hookBase evidence, not the
      // fail-closed veto gate (OBL-018, covered in pty-native-tool-veto.test.ts).
      // The no-hook branch must still spawn to observe hookBase:false, so it
      // opts out of the policy requirement.
      const options = { projectId: 'proj1', profile: 'codex' as const, cwd: '/tmp/work', cols: 80, rows: 24, config: BASE_CONFIG, headless, nativeToolPolicyRequired: false };
      const local = mgr.create(options);
      expect(local.capabilitySurface).toEqual({ surface: 'pty', harness: 'codex', headless, hookBase });
      const remote = mgr.createRemote({ ...options, remote: { host: 'test-host', path: '/tmp/work' } });
      // Remote headless sessions do not receive hook forwarding, so their
      // descriptor remains unavailable rather than overstating enforcement.
      expect(remote.capabilitySurface).toEqual({ surface: 'pty', harness: 'codex', headless, hookBase: hookBase && !headless });
    }
  });

  it('uses one coordinator-owned session id in record, env, hooks, and tmux identity', () => {
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    const session = mgr.create({
      projectId: 'proj1', profile: 'claude', cwd: '/tmp/work', cols: 80, rows: 24,
      config: BASE_CONFIG, preallocatedSessionId: '11111111-1111-4111-8111-111111111111'
    });
    const call = spawns[spawns.length - 1];
    expect(session.id).toBe('11111111-1111-4111-8111-111111111111');
    expect(call.env.ZCC_SESSION_ID).toBe(session.id);
    expect(call.env.ZCC_MCP_URL).toContain(session.id);
    expect(call.env.ZCC_NOTIFY_URL).toContain(session.id);
  });
});

describe('restored harness identity', () => {
  it('retains an OpenCode resume id on the replacement PTY session', () => {
    const mgr = new PtyManager();
    const session = mgr.create({
      projectId: 'proj1',
      profile: 'opencode-resume',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      config: BASE_CONFIG,
      resumeSessionId: 'ses_abc123',
      // Not exercising the veto gate here; this harness has no MCP relay.
      nativeToolPolicyRequired: false
    });

    expect(session.openCodeSessionId).toBe('ses_abc123');
  });
});

describe('spawn PATH for GUI launches', () => {
  beforeEach(() => {
    spawns.length = 0;
  });

  it('puts user CLI dirs on the child PATH', () => {
    const mgr = new PtyManager();
    mgr.create({
      projectId: 'proj1',
      profile: 'claude',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      config: BASE_CONFIG,
      // Not exercising the veto gate here; this harness has no MCP relay.
      nativeToolPolicyRequired: false
    });
    const path = spawns[0]!.env.PATH ?? '';
    expect(path.split(':')).toEqual(expect.arrayContaining([join(homedir(), '.local', 'bin')]));
  });
});

describe('golden argv — auto-mode + overseer variants', () => {
  beforeEach(() => {
    spawns.length = 0;
  });

  it('auto-mode default ON for interactive claude (no explicit permission mode)', () => {
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    mgr.create({
      projectId: 'proj1',
      profile: 'claude',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      config: BASE_CONFIG
    });
    const call = spawns[0];
    expect(
      normalize({ command: snapshotCommand(call.command), args: snapshotSpawnArgs(call.command, call.args), sessionEnv: pickSessionEnv(call.env) })
    ).toMatchSnapshot();
  });

  it('auto-mode disabled by config.autoModeEnabled=false', () => {
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    mgr.create({
      projectId: 'proj1',
      profile: 'claude',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      config: { ...BASE_CONFIG, autoModeEnabled: false }
    });
    const call = spawns[0];
    expect(normalize({ args: call.args, sessionEnv: pickSessionEnv(call.env) })).toMatchSnapshot();
  });

  it('skillSettings ride the --settings payload without disturbing the unset case', () => {
    const run = (skillSettings?: { skillOverrides: Record<string, 'off'> }) => {
      spawns.length = 0;
      const mgr = new PtyManager();
      mgr.setMcpBaseUrl(MCP_BASE);
      mgr.create({ projectId: 'proj1', profile: 'claude', cwd: '/tmp/work', cols: 80, rows: 24, config: BASE_CONFIG, ...(skillSettings ? { skillSettings } : {}) });
      const args = spawns[0].args as string[];
      const i = args.indexOf('--settings');
      return i >= 0 ? JSON.parse(args[i + 1] as string) : {};
    };
    expect(run().skillOverrides).toBeUndefined();
    expect(run({ skillOverrides: { drop: 'off' } }).skillOverrides).toEqual({ drop: 'off' });
  });

  it('auto-mode classifier trust block via config lists', () => {
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    mgr.create({
      projectId: 'proj1',
      profile: 'claude',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      config: {
        ...BASE_CONFIG,
        autoModeAllow: ['Read(*)'],
        autoModeHardDeny: ['Bash(rm*)'],
        autoModeClassifyAllShell: true
      }
    });
    const call = spawns[0];
    expect(normalize({ args: call.args })).toMatchSnapshot();
  });

  it('overseer hook installed when overseerMode=on and auto-mode off', () => {
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    mgr.create({
      projectId: 'proj1',
      profile: 'claude',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      config: { ...BASE_CONFIG, autoModeEnabled: false, overseerMode: 'on' }
    });
    const call = spawns[0];
    expect(
      normalize({ args: snapshotSpawnArgs(call.command, call.args), sessionEnv: pickSessionEnv(call.env) })
    ).toMatchSnapshot();
  });

  it('content-screen hook installed when contentScreenMode=on', () => {
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    mgr.create({
      projectId: 'proj1',
      profile: 'claude',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      config: { ...BASE_CONFIG, contentScreenMode: 'on' }
    });
    const call = spawns[0];
    expect(
      normalize({ args: snapshotSpawnArgs(call.command, call.args), sessionEnv: pickSessionEnv(call.env) })
    ).toMatchSnapshot();
  });

  it('content-screen hook installed regardless of scheduled/headless/yolo (unlike overseer)', () => {
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    mgr.create({
      projectId: 'proj1',
      profile: 'claude-yolo',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      scheduled: true,
      headless: true,
      config: { ...BASE_CONFIG, contentScreenMode: 'on', overseerMode: 'on' }
    });
    const call = spawns[0];
    expect(
      normalize({ args: snapshotSpawnArgs(call.command, call.args), sessionEnv: pickSessionEnv(call.env) })
    ).toMatchSnapshot();
  });

  it('heap ceiling injected into a clean NODE_OPTIONS for claude', () => {
    // Exercise the pure builder against a CLEAN env: the integration path
    // inherits the parent process's NODE_OPTIONS (vitest sets its own
    // --max-old-space-size), and applyHeapCeiling deliberately respects an
    // existing explicit choice — so a live create() spawn is environment-
    // dependent. The pure function is the deterministic contract.
    const env: Record<string, string> = {};
    applyHeapCeiling(env, true, { ...BASE_CONFIG, claudeMaxOldSpaceMB: 3072 });
    expect(env.NODE_OPTIONS).toBe('--max-old-space-size=3072');
  });

  it('heap ceiling is NOT injected for a non-claude profile', () => {
    const env: Record<string, string> = {};
    applyHeapCeiling(env, false, { ...BASE_CONFIG, claudeMaxOldSpaceMB: 3072 });
    expect(env.NODE_OPTIONS).toBeUndefined();
  });

  it('heap ceiling respects an already-set --max-old-space-size', () => {
    const env: Record<string, string> = { NODE_OPTIONS: '--max-old-space-size=8192' };
    applyHeapCeiling(env, true, { ...BASE_CONFIG, claudeMaxOldSpaceMB: 3072 });
    expect(env.NODE_OPTIONS).toBe('--max-old-space-size=8192');
  });

  it('no MCP / hooks when mcpBaseUrl is unset', () => {
    const mgr = new PtyManager();
    // deliberately no setMcpBaseUrl
    mgr.create({
      projectId: 'proj1',
      profile: 'claude',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      config: BASE_CONFIG,
      // This test asserts the no-MCP argv; the veto gate (which would refuse a
      // no-hook spawn) is exercised separately in pty-native-tool-veto.test.ts.
      nativeToolPolicyRequired: false
    });
    const call = spawns[0];
    expect(
      normalize({ command: snapshotCommand(call.command), args: snapshotSpawnArgs(call.command, call.args), sessionEnv: pickSessionEnv(call.env) })
    ).toMatchSnapshot();
  });

  it('autonomous + job-team both active: --disallowedTools AskUserQuestion folds to ONE occurrence', () => {
    // Both `autonomousArgs` and `jobTeamArgs` independently emit
    // `--disallowedTools AskUserQuestion` (pty.ts ~1176/~1205). mergeDisallowedTools
    // runs over the FULL assembled argv (~1225) and must fold every occurrence into
    // one flag with deduped values — a naive double-spread would otherwise emit the
    // flag twice, which strict CLI arg parsers can reject.
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    mgr.create({
      projectId: 'proj1',
      profile: 'claude',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      config: BASE_CONFIG,
      autonomous: true,
      coordinationMode: 'job-team'
    });
    const call = spawns[0];
    const disallowedIdx = call.args.reduce<number[]>((acc, a, i) => {
      if (a === '--disallowedTools') acc.push(i);
      return acc;
    }, []);
    expect(disallowedIdx).toHaveLength(1);
    const values = call.args[disallowedIdx[0] + 1].split(',');
    expect(values.filter((v) => v === 'AskUserQuestion')).toHaveLength(1);
  });
});

describe('golden argv — codex scoped hook trust', () => {
  const codex = codexHarness.implementation as CodexProvider;
  const hashesMasked = (args: string[]) => args.map((arg) => arg.replace(/sha256:[0-9a-f]{64}/g, 'sha256:<HASH>'));

  beforeEach(() => {
    spawns.length = 0;
    // Host-independent identity: the bare launch command is its own verified binary.
    codex.setBinaryResolverForTests((command) => command);
    codex.setHookTrustMode('scoped', 'codex');
  });
  afterEach(() => codex.setHookTrustMode('bypass'));

  it('local codex: bypass flag gone, one hooks.state override trusts only the generated handlers', () => {
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    mgr.create({ projectId: 'proj1', profile: 'codex', cwd: '/tmp/work', cols: 80, rows: 24, config: BASE_CONFIG });
    const args = spawns[0]!.args;
    expect(args).not.toContain('--dangerously-bypass-hook-trust');
    const hookArgs = args.filter((arg) => arg.startsWith('hooks.'));
    expect(hookArgs.filter((arg) => arg.startsWith('hooks.state=')).length).toBe(1);
    expect(normalize({ hooks: hashesMasked(hookArgs) })).toMatchSnapshot();
  });

  it('remote codex keeps the degraded global flag even in scoped mode', () => {
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    mgr.create({
      projectId: 'proj1', profile: 'codex', cwd: '/tmp/work', cols: 80, rows: 24, config: BASE_CONFIG,
      remote: { host: 'devbox', user: 'example-user', remotePath: '/home/user/core' },
      nativeToolPolicyRequired: false
    });
    const remoteCmd = spawns[0]!.args.join(' ');
    expect(remoteCmd).toContain('--dangerously-bypass-hook-trust');
    expect(remoteCmd).not.toContain('hooks.state');
  });
});

describe('golden argv — durable job-team allowlist is result-only', () => {
  beforeEach(() => {
    spawns.length = 0;
  });

  it('grants unit-result tools but not execution.artifact.put/list', () => {
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    mgr.create({
      projectId: 'proj1', profile: 'claude', cwd: '/tmp/work', cols: 80, rows: 24,
      config: BASE_CONFIG, autonomous: true, coordinationMode: 'job-team'
    });
    const joined = spawns[0].args.join(' ');
    expect(joined).toContain('mcp__zcc-inbox__execution.work.complete');
    // Workers are told to heartbeat during long commands, so it must not hit a permission prompt.
    expect(joined).toContain('mcp__zcc-inbox__execution.work.heartbeat');
    expect(joined).not.toContain('execution.artifact');
  });
});

describe('golden argv — caller-pinned session id', () => {
  beforeEach(() => {
    spawns.length = 0;
  });

  it('does not mint --session-id when extraArgs already carry --resume <uuid>', () => {
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    const pinned = 'a8ca9b2c-eaaa-4b62-b865-841a9344151e';
    mgr.create({
      projectId: 'proj1',
      profile: 'claude',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      config: BASE_CONFIG,
      extraArgs: ['--resume', pinned]
    });
    const args = spawns[0].args;
    // exactly one --session-id? none — the caller pinned via --resume
    expect(args.filter((a) => a === '--session-id').length).toBe(0);
    expect(args).toContain('--resume');
  });
});

describe('golden command — remote buildRemoteCmd matrix', () => {
  beforeEach(() => {
    spawns.length = 0;
  });

  const remote: ProjectRemote = { host: 'devbox', user: 'example-user', remotePath: '/home/user/core' };

  for (const profile of PROFILES.filter((profile) => !profile.startsWith('afcode'))) {
    for (const layer of LAYERS) {
      const label = `remote ${profile} · ${layer}`;
      it(label, () => {
        const mgr = new PtyManager();
        mgr.setMcpBaseUrl(MCP_BASE);
        mgr.create({
          projectId: 'proj1',
          profile,
          cwd: '/tmp/work',
          cols: 80,
          rows: 24,
          config: BASE_CONFIG,
          remote,
          // Golden argv matrix: the mocked ssh harness has no reverse-tunnelled
          // native-tool route, so opt out of the veto gate (covered separately in
          // pty-native-tool-veto.test.ts).
          nativeToolPolicyRequired: false,
          ...layerOpts(layer)
        });
        expect(spawns.length).toBe(1);
        const call = spawns[0];
        // ssh command: ['ssh', '-t', target, remoteCmd]
        expect(call.command).toBe('ssh');
        expect(normalize({ args: call.args })).toMatchSnapshot();
      });
    }
  }
});

describe('inherited parent-session callback env', () => {
  // The app can itself run inside a Zana session (dev from a Zana tab, E2E from
  // an agent shell). Its ambient ZCC_*_URL vars name THAT session. A harness that
  // does not re-set a key (codex wires MCP with `-c`, never ZCC_MCP_URL) must not
  // hand the child the parent's endpoint: the fake job-team codex cohort called
  // the parent route and every bound execution tool returned "session is not
  // bound to this execution".
  const PARENT = 'http://127.0.0.1:61000/mcp/parent-proj/parent-session/parent-cred';
  const AMBIENT = {
    ZCC_MCP_URL: PARENT,
    ZCC_HOOK_URL: `${PARENT}/hook`,
    ZCC_NOTIFY_URL: `${PARENT}/notify`,
    ZCC_NATIVETOOL_URL: `${PARENT}/nativetool`,
    ZCC_TOOLACTIVITY_URL: `${PARENT}/toolactivity`
  };

  function withAmbient(run: () => void): void {
    const env = process.env as Record<string, string | undefined>;
    const saved = Object.fromEntries(Object.keys(AMBIENT).map((k) => [k, env[k]]));
    Object.assign(env, AMBIENT);
    try {
      run();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete env[k];
        else env[k] = v;
      }
    }
  }

  beforeEach(() => {
    spawns.length = 0;
  });

  for (const profile of ['codex', 'shell'] as const) {
    it(`${profile} never inherits the parent session's callback URLs`, () => {
      withAmbient(() => {
        const mgr = new PtyManager();
        mgr.setMcpBaseUrl(MCP_BASE);
        const session = mgr.create({
          projectId: 'proj1', profile, cwd: '/tmp/work', cols: 80, rows: 24, config: BASE_CONFIG
        });
        const call = spawns[spawns.length - 1]!;
        for (const [key, parentValue] of Object.entries(AMBIENT)) {
          expect(call.env[key], key).not.toBe(parentValue);
        }
        expect(call.env.ZCC_MCP_URL).toBeUndefined();
        expect(call.env.ZCC_SESSION_ID).toBe(session.id);
        if (profile === 'codex') {
          const url = call.args.find((arg) => arg.startsWith('mcp_servers.zcc-inbox.url='));
          expect(url).toContain(`/mcp/proj1/${session.id}/`);
        }
      });
    });
  }

  it('claude replaces the inherited ZCC_MCP_URL with its own session route', () => {
    withAmbient(() => {
      const mgr = new PtyManager();
      mgr.setMcpBaseUrl(MCP_BASE);
      const session = mgr.create({
        projectId: 'proj1', profile: 'claude', cwd: '/tmp/work', cols: 80, rows: 24, config: BASE_CONFIG
      });
      const call = spawns[spawns.length - 1]!;
      expect(call.env.ZCC_MCP_URL).toContain(`${MCP_BASE}/mcp/proj1/${session.id}/`);
      expect(call.env.ZCC_NOTIFY_URL).toContain(session.id);
    });
  });

  it('remote claude launch carries skillSettings in the remote command only when set', () => {
    const run = (skillSettings?: { skillOverrides: Record<string, 'off'> }) => {
      const mgr = new PtyManager();
      mgr.setMcpBaseUrl(MCP_BASE);
      mgr.create({
        projectId: 'proj1', profile: 'claude', cwd: '/tmp/work', cols: 80, rows: 24, config: BASE_CONFIG,
        remote: { host: 'devbox', user: 'example-user', remotePath: '/home/user/core' },
        ...(skillSettings ? { skillSettings } : {})
      });
      return (spawns[spawns.length - 1]!.args as string[]).join(' ');
    };
    expect(run()).not.toContain('skillOverrides');
    expect(run({ skillOverrides: { dropme: 'off' } })).toContain('dropme');
  });

  it('a remote ssh launch does not carry the parent callback URLs on the local ssh env', () => {
    withAmbient(() => {
      const mgr = new PtyManager();
      mgr.setMcpBaseUrl(MCP_BASE);
      mgr.create({
        projectId: 'proj1', profile: 'codex', cwd: '/tmp/work', cols: 80, rows: 24, config: BASE_CONFIG,
        remote: { host: 'devbox', user: 'example-user', remotePath: '/home/user/core' }
      });
      const call = spawns[spawns.length - 1]!;
      expect(call.command).toBe('ssh');
      for (const key of Object.keys(AMBIENT)) expect(call.env[key], key).toBeUndefined();
    });
  });
});

describe('golden argv: persona MCP allowlist on Claude interactive (D9, AC-14d)', () => {
  type SkillCase = 'none' | 'restricted' | 'lean';
  const SKILLS: Record<SkillCase, { skillOverrides?: Record<string, 'off'>; strictMcp?: true } | undefined> = {
    none: undefined,
    restricted: { skillOverrides: { drop: 'off' } },
    lean: { strictMcp: true }
  };

  const launch = (mcpServers: string[] | undefined, skills: SkillCase) => {
    spawns.length = 0;
    const mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
    mgr.create({
      projectId: 'proj1',
      profile: 'claude',
      cwd: '/tmp/work',
      cols: 80,
      rows: 24,
      config: BASE_CONFIG,
      persona: { id: 'persona-1', name: 'P', ...(mcpServers ? { mcpServers } : {}) },
      ...(SKILLS[skills] ? { skillSettings: SKILLS[skills] } : {})
    });
    const args = spawns[0]!.args as string[];
    const file = args[args.indexOf('--mcp-config') + 1]!;
    return { args, file, strictCount: args.filter((a) => a === '--strict-mcp-config').length };
  };
  const written = (file: string) => Object.keys(JSON.parse(readFileSync(file, 'utf8')).mcpServers as object);

  it.each([
    ['none', 0],
    ['restricted', 0],
    ['lean', 1]
  ] as const)('unset MCP list, skills %s: shared per-project file, strict only for lean', (skills, strict) => {
    const { file, strictCount } = launch(undefined, skills);
    expect(file).toBe('/tmp/proj1/.mcp.json');
    expect(strictCount).toBe(strict);
  });

  it.each([['none'], ['restricted'], ['lean']] as const)(
    'empty list, skills %s: one strict flag, per-session file holds only zcc-inbox',
    (skills) => {
      const { file, strictCount } = launch([], skills);
      expect(strictCount).toBe(1);
      expect(file).toMatch(/zcc-session-mcp\/[0-9a-f-]{36}\.json$/);
      expect(written(file)).toEqual(['zcc-inbox']);
    }
  );

  it.each([['none'], ['restricted'], ['lean']] as const)(
    'listed servers, skills %s: strict flag once, zcc-inbox survives beside the registry entries',
    (skills) => {
      const { file, strictCount } = launch(['plugin:absent:server'], skills);
      expect(strictCount).toBe(1);
      expect(written(file)).toContain('zcc-inbox');
    }
  );

  it('argv with a set list differs from the unset argv only by the file path and the strict flag', () => {
    const unset = launch(undefined, 'restricted');
    const listed = launch([], 'restricted');
    const strip = (a: string[], file: string) => a.filter((x) => x !== file && x !== '--strict-mcp-config');
    expect(strip(listed.args, listed.file).map((x) => x.replace(UUID_RE, '<UUID>'))).toEqual(
      strip(unset.args, unset.file).map((x) => x.replace(UUID_RE, '<UUID>'))
    );
  });

  it('AC-14d: the always-allowed constant is pinned to zcc-inbox', async () => {
    const { ALWAYS_ALLOWED_MCP_SERVERS } = await import('@zana-ai/zcc-domain/product');
    expect([...ALWAYS_ALLOWED_MCP_SERVERS]).toEqual(['zcc-inbox']);
  });
});
