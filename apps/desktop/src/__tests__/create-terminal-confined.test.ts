import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Project, AppConfig, ProjectSettings } from '@zana-ai/zcc-domain/product';
import { electronZccDataDir } from '@zana-ai/zcc-server/electron-data-dir';
import { MANAGED_WORKTREE_DIR_NAME } from '@zana-ai/zcc-domain';

/**
 * Main-path enforcement of the launch-arg denylist (A6). `createTerminalConfined`
 * is the SINGLE chokepoint shared by the `terminals:create` IPC handler AND the
 * `zcc` CLI control plane (control-plane.ts term.create -> createTerminal). It
 * must strip denied flags from the UNTRUSTED `req.extraArgs` before they reach
 * `ptys.create`, so no caller — renderer OR core — can bypass the denylist. The
 * renderer host.ts pass is advisory (toast only); THIS is the authority
 * (CLAUDE.md #1).
 *
 * We mock `./pty.js` to capture the exact `extraArgs` reaching `ptys.create`,
 * and `./store.js` to seed one project + config. `electron` is mocked so
 * importing index.ts (which registers app handlers and a whenReady bootstrap at
 * module scope) is side-effect-free in the test environment. `resolvePersonaLaunch`
 * (persona-store.js) runs for real so the prompt-positional wiring is exercised.
 */

const PROJECT: Project = {
  id: 'p1',
  name: 'Proj',
  path: '/tmp/proj'
} as Project;

// Main launch code canonicalizes registered project paths. Keep this shared
// fixture real rather than depending on a developer's leftover /tmp state.
mkdirSync(PROJECT.path, { recursive: true });

const CONFIG: AppConfig = {
  version: 1,
  theme: 'dark',
  shell: '/bin/zsh',
  claudeBinary: 'claude',
  fontSize: 13,
  lastProjectId: null
};

const PROJECT_SETTINGS: ProjectSettings = {} as ProjectSettings;
let projects: Project[] = [PROJECT];
const createScratchSubfolder = vi.fn(() => '/tmp/proj/scratch');

// Capture every ptys.create() call so we can assert what reaches the pty layer.
const createCalls: Array<{
  cwd: string;
  extraArgs?: string[];
  profile: string;
  persona: unknown;
  remote?: unknown;
  remoteToolProxy?: boolean;
  openingPrompt?: string;
  authorizedModel?: unknown;
  projectId?: string;
  threadId?: string;
}> = [];

vi.mock('@zana-ai/zcc-host-daemon/pty', () => {
  class PtyManager {
    setMcpBaseUrl() {}
    setProjectRoots() {}
    setRulesResolver() {} setAgentStateProbe() {}
    create(opts: {
      cwd: string;
      extraArgs?: string[];
      profile: string;
      persona: unknown;
      remote?: unknown;
      remoteToolProxy?: boolean;
      openingPrompt?: string;
      authorizedModel?: unknown;
      projectId?: string;
      threadId?: string;
    }) {
      createCalls.push({
        authorizedModel: opts.authorizedModel,
        projectId: opts.projectId,
        ...(opts.threadId ? { threadId: opts.threadId } : {}),
        cwd: opts.cwd,
        extraArgs: opts.extraArgs,
        profile: opts.profile,
        persona: opts.persona,
        remote: opts.remote,
        remoteToolProxy: opts.remoteToolProxy,
        openingPrompt: opts.openingPrompt
      });
      return { id: `s${createCalls.length}` };
    }
    // createTerminalConfined's OpenCode spawn-time tab-namer trigger calls
    // ptys.getSession() right after create() — return null so fireTabNamer's
    // liveness check bails cleanly instead of throwing on a missing session.
    getSession() {
      return null;
    }
  }
  return {
    PtyManager,
    isClaudeProfile: (p: string) => p === 'claude'
  };
});

vi.mock('@zana-ai/zcc-server/services/projects/store', () => ({
  store: {
    listProjects: () => projects,
    getConfig: () => CONFIG,
    getProjectSettings: () => PROJECT_SETTINGS,
    createScratchSubfolder,
    ensureRemoteProjectLocalDir: (project: Project) => project
  },
  scratchWorkspaceRoot: () => '/tmp/scratch-root',
  worktreeRoot: () => '/tmp/zcc-worktrees',
  worktreeTargetDir: (_p: unknown, slug: string) => `/tmp/zcc-worktrees/${slug}`
}));

// index.ts registers app.on(...) and app.whenReady().then(bootstrap) at module
// scope. A never-resolving whenReady keeps bootstrap from running during import.
vi.mock('electron', async () => ({
  // index.ts constructs the harness credential store at module scope, which
  // reads `safeStorage`; isEncryptionAvailable:false routes it to its plaintext
  // fallback so no encrypt/decrypt stub is needed.
  safeStorage: { isEncryptionAvailable: () => false },
  app: {
    on: () => {},
    whenReady: () => new Promise(() => {}),
    getPath: (await import('./user-data-fixture.js')).createTestGetPath(),
    setName: () => {},
    requestSingleInstanceLock: () => true,
    quit: () => {}
  },
  BrowserWindow: class {
    static getAllWindows() {
      return [];
    }
    static getFocusedWindow() {
      return null;
    }
  },
  ipcMain: { handle: () => {}, on: () => {} },
  dialog: {},
  shell: {},
  screen: {},
  Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) },
  nativeImage: { createFromPath: () => ({}) },
  powerMonitor: { on: () => {} }
}));

// updater.ts pulls electron-updater which touches app.getVersion at import.
vi.mock('../updater.js', () => ({
  createUpdater: () => ({})
}));

// Avoid writing a real ~/.zcc/mcp file if any claude-profile path touches it.
vi.mock('@zana-ai/zcc-host-daemon/mcp-config', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureMcpConfigForProject: () => '/tmp/p1/.mcp.json',
  ensureMcpConfigForProjectSync: () => '/tmp/p1/.mcp.json',
  alwaysOnPluginMcpAllowlist: () => []
}));

const {
  createTerminalConfined,
  revalidateEffectiveLaunch,
  resolveEffectiveLaunch,
  resolveWorktreeForRequest,
  sanitizeRendererTerminalRequest
} = await import('../host.js');

describe('sanitizeRendererTerminalRequest', () => {
  it('strips renderer-forgeable team, background, and resolved-worktree authority', () => {
    expect(sanitizeRendererTerminalRequest({
      projectId: 'p1', profile: 'claude', cols: 80, rows: 24,
      headless: true,
      worktreeInfo: { path: '/tmp/forged', branch: 'forged' },
      workspaceEnvironmentId: 'forged-env',
      cohort: { cohortId: 'forged', teamId: 'team', teamName: 'Team', role: 'orchestrator' }
    })).toEqual({ projectId: 'p1', profile: 'claude', cols: 80, rows: 24 });
  });
});

describe('resolveWorktreeForRequest', () => {
  it('fails closed for an explicit unusable name', async () => {
    const result = await resolveWorktreeForRequest({
      projectId: 'p1', profile: 'claude', cols: 80, rows: 24, worktree: { branch: '///' }
    });
    expect(result).toEqual({ ok: false, code: 'INVALID', message: 'Worktree name required.' });
  });

  it('keeps legacy boolean intent compatible when project is not a git repo', async () => {
    const request = {
      projectId: 'p1', profile: 'claude' as const, cols: 80, rows: 24, worktree: true
    };
    expect(await resolveWorktreeForRequest(request)).toEqual({ ok: true, value: request });
  });

  it('fails visibly for named intent when project is not a git repo', async () => {
    const result = await resolveWorktreeForRequest({
      projectId: 'p1', profile: 'claude', cols: 80, rows: 24,
      worktree: { branch: 'task' }
    });
    expect(result).toEqual({
      ok: false,
      code: 'WORKTREE_UNAVAILABLE',
      message: 'Worktree isolation requires a Git repository.'
    });
  });

  it('provisions a managed workspace via the product Environment API', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        environment: {
          id: '11111111-1111-4111-8111-111111111111',
          path: '/tmp/.zcc/worktrees/11111111-1111-4111-8111-111111111111/proj',
          branchName: 'zcc/task'
        }
      })
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const result = await resolveWorktreeForRequest({
        projectId: 'p1', profile: 'claude', cols: 80, rows: 24,
        workspace: { kind: 'worktree' }
      });
      expect(result).toEqual({
        ok: true,
        value: {
          projectId: 'p1',
          profile: 'claude',
          cols: 80,
          rows: 24,
          workspace: { kind: 'worktree' },
          worktreeInfo: {
            path: '/tmp/.zcc/worktrees/11111111-1111-4111-8111-111111111111/proj',
            branch: 'zcc/task'
          },
          workspaceEnvironmentId: '11111111-1111-4111-8111-111111111111'
        }
      });
      expect(fetchMock).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fails closed when the Environment API cannot provision a workspace', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      json: async () => ({ ok: false, code: 'WORKTREE_CREATE_FAILED', message: 'host offline' })
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(resolveWorktreeForRequest({
        projectId: 'p1', profile: 'claude', cols: 80, rows: 24,
        workspace: { kind: 'worktree' }
      })).resolves.toEqual({
        ok: false,
        code: 'WORKTREE_CREATE_FAILED',
        message: 'host offline'
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not provision a managed workspace for Quick Agent isolateScratch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      const request = {
        projectId: 'p1',
        profile: 'claude' as const,
        cols: 80,
        rows: 24,
        workspace: { kind: 'worktree' as const },
        isolateScratch: true as const
      };
      expect(await resolveWorktreeForRequest(request)).toEqual({ ok: true, value: request });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('resolveEffectiveLaunch', () => {
  it('does not materialize an isolated scratch cwd during pre-authorization resolution', () => {
    createScratchSubfolder.mockClear();
    expect(resolveEffectiveLaunch({
      isolateScratch: 'review auth ordering',
      title: 'Quick Agent'
    }, { ...PROJECT, quickAgent: true })).toMatchObject({
      projectRoot: realpathSync('/tmp/proj'),
      cwd: realpathSync('/tmp/proj'),
      trustedPath: '/tmp/proj'
    });
    expect(createScratchSubfolder).not.toHaveBeenCalled();
  });

  it('selects a confined request cwd instead of the registered project root', () => {
    mkdirSync('/tmp/proj/packages/app', { recursive: true });
    expect(resolveEffectiveLaunch({
      cwd: '/tmp/proj/packages/app'
    }, PROJECT)).toEqual({
      projectRoot: realpathSync('/tmp/proj'),
      cwd: realpathSync('/tmp/proj/packages/app'),
      trustedPath: '/tmp/proj/packages/app'
    });
  });

  it('selects a main-minted worktree outside the registered project root', () => {
    mkdirSync('/tmp/zcc-worktrees/task', { recursive: true });
    expect(resolveEffectiveLaunch({
      worktreeInfo: { path: '/tmp/zcc-worktrees/task', branch: 'zcc/task' }
    }, PROJECT)).toEqual({
      projectRoot: realpathSync('/tmp/proj'),
      cwd: realpathSync('/tmp/zcc-worktrees/task'),
      trustedPath: '/tmp/zcc-worktrees/task',
      worktree: { path: realpathSync('/tmp/zcc-worktrees/task'), branch: 'zcc/task' }
    });
  });

  it('selects a managed Environment worktree under the app data dir', () => {
    const managed = join(electronZccDataDir(), MANAGED_WORKTREE_DIR_NAME, 'env-1', 'proj');
    mkdirSync(managed, { recursive: true });
    expect(resolveEffectiveLaunch({
      worktreeInfo: { path: managed, branch: 'zcc/env' }
    }, PROJECT)).toEqual({
      projectRoot: realpathSync('/tmp/proj'),
      cwd: realpathSync(managed),
      trustedPath: managed,
      worktree: { path: realpathSync(managed), branch: 'zcc/env' }
    });
  });

  it('snapshots canonical project root and effective cwd', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'zcc-effective-launch-'));
    try {
      const root = join(fixture, 'root');
      const child = join(root, 'child');
      const rootLink = join(fixture, 'root-link');
      const childLink = join(root, 'child-link');
      mkdirSync(child, { recursive: true });
      symlinkSync(root, rootLink, 'dir');
      symlinkSync(child, childLink, 'dir');

      expect(resolveEffectiveLaunch({ cwd: childLink }, { ...PROJECT, path: rootLink })).toMatchObject({
        projectRoot: realpathSync(root),
        cwd: realpathSync(child)
      });
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('fails commit revalidation when project-root or cwd symlink retargets', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'zcc-effective-launch-'));
    try {
      const firstRoot = join(fixture, 'first');
      const secondRoot = join(fixture, 'second');
      const firstChild = join(firstRoot, 'child');
      const secondChild = join(secondRoot, 'child');
      const rootLink = join(fixture, 'root-link');
      const cwdLink = join(firstRoot, 'cwd-link');
      mkdirSync(firstChild, { recursive: true });
      mkdirSync(secondChild, { recursive: true });
      symlinkSync(firstRoot, rootLink, 'dir');
      symlinkSync(firstChild, cwdLink, 'dir');
      const project = { ...PROJECT, path: rootLink };
      const effective = resolveEffectiveLaunch({ cwd: cwdLink }, project);

      unlinkSync(cwdLink);
      symlinkSync(secondChild, cwdLink, 'dir');
      expect(revalidateEffectiveLaunch(effective, project)).toEqual({
        ok: false,
        reason: 'effective launch path changed after preflight'
      });

      unlinkSync(rootLink);
      symlinkSync(secondRoot, rootLink, 'dir');
      expect(revalidateEffectiveLaunch(effective, project)).toEqual({
        ok: false,
        reason: 'project canonical root changed after preflight'
      });
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});

function lastCreate() {
  return createCalls[createCalls.length - 1];
}

describe('createTerminalConfined — main-side denylist enforcement', () => {
  beforeEach(() => {
    createCalls.length = 0;
    projects = [PROJECT];
  });

  it('forwards only the main-supplied thread binding to ptys.create', () => {
    // A request-borne thread id (renderer/CLI input) is never the binding source.
    expect(createTerminalConfined({
      projectId: 'p1', profile: 'claude', cols: 80, rows: 24, threadId: 'forged-thread'
    } as Parameters<typeof createTerminalConfined>[0]).ok).toBe(true);
    expect(lastCreate()).not.toHaveProperty('threadId');
    expect(lastCreate().projectId).toBe('p1');
    expect(createTerminalConfined(
      { projectId: 'p1', profile: 'claude', cols: 80, rows: 24, threadId: 'forged-thread' } as Parameters<typeof createTerminalConfined>[0],
      { threadId: 'main-thread' }
    ).ok).toBe(true);
    expect(lastCreate().threadId).toBe('main-thread');
  });

  it('forwards only the main-supplied authorized model pin to ptys.create', () => {
    const pin = { adapterId: 'opencode', level: 'low' as const, targetId: 'fixture-provider/gpt-7-luna' };
    const forged = { adapterId: 'opencode', level: 'low', targetId: 'evil/model' };
    // A request-borne field (renderer/CLI input) is never the pin source.
    expect(createTerminalConfined({
      projectId: 'p1', profile: 'claude', cols: 80, rows: 24, authorizedModel: forged
    } as Parameters<typeof createTerminalConfined>[0]).ok).toBe(true);
    expect(lastCreate().authorizedModel).toBeUndefined();
    expect(createTerminalConfined(
      { projectId: 'p1', profile: 'claude', cols: 80, rows: 24, authorizedModel: forged } as Parameters<typeof createTerminalConfined>[0],
      { authorizedModel: pin }
    ).ok).toBe(true);
    expect(lastCreate().authorizedModel).toEqual(pin);
  });

  it('strips a denied flag while preserving benign flags (--flag value form)', () => {
    const res = createTerminalConfined({
      projectId: 'p1',
      profile: 'claude',
      cols: 80,
      rows: 24,
      extraArgs: ['--model', 'opus', '--dangerously-skip-permissions', '-p', 'x']
    });
    expect(res.ok).toBe(true);
    const args = lastCreate().extraArgs ?? [];
    expect(args).not.toContain('--dangerously-skip-permissions');
    expect(args).toEqual(['--model', 'opus', '-p', 'x']);
  });

  it('strips --mcp-config + its value but keeps the prompt positional last', () => {
    const res = createTerminalConfined({
      projectId: 'p1',
      profile: 'claude',
      cols: 80,
      rows: 24,
      extraArgs: ['--mcp-config', '/tmp/evil.json'],
      // prompt is appended by resolvePersonaLaunch for claude-family profiles
      prompt: 'do work'
    } as Parameters<typeof createTerminalConfined>[0]);
    expect(res.ok).toBe(true);
    const args = lastCreate().extraArgs ?? [];
    expect(args).not.toContain('--mcp-config');
    expect(args).not.toContain('/tmp/evil.json');
    expect(args[args.length - 1]).toBe('do work');
  });

  it('strips the --flag=value form too', () => {
    createTerminalConfined({
      projectId: 'p1',
      profile: 'claude',
      cols: 80,
      rows: 24,
      extraArgs: ['--permission-mode=acceptEdits', '--allowedTools=Bash', '--model=opus']
    });
    const args = lastCreate().extraArgs ?? [];
    expect(args).toEqual(['--model=opus']);
  });

  it('does not throw on undefined extraArgs and forwards an empty vector', () => {
    const res = createTerminalConfined({
      projectId: 'p1',
      profile: 'shell',
      cols: 80,
      rows: 24,
      extraArgs: undefined
    });
    expect(res.ok).toBe(true);
    expect(lastCreate().extraArgs ?? []).toEqual([]);
  });

  it('honors a shell launch command as $SHELL -lc extraArgs', () => {
    const res = createTerminalConfined({
      projectId: 'p1',
      profile: 'shell',
      cols: 80,
      rows: 24,
      prompt: 'npm run dev'
    });
    expect(res.ok).toBe(true);
    expect(lastCreate().extraArgs).toEqual(['-lc', 'npm run dev']);
  });

  it('uses the Quick Agent workspace root when scratch isolation is not requested', () => {
    const quickAgentProject = { ...PROJECT, path: '/tmp/zcc-workspace', quickAgent: true };
    mkdirSync(quickAgentProject.path, { recursive: true });
    projects = [quickAgentProject];
    const res = createTerminalConfined({
      projectId: quickAgentProject.id,
      profile: 'claude-yolo',
      cols: 80,
      rows: 24
    });
    expect(res.ok).toBe(true);
    expect(lastCreate().cwd).toBe(realpathSync('/tmp/zcc-workspace'));
  });

  it('materializes and canonically confines an isolated scratch cwd only at spawn', () => {
    const quickAgentProject = { ...PROJECT, quickAgent: true };
    const scratch = '/tmp/proj/authorized-scratch';
    projects = [quickAgentProject];
    rmSync(scratch, { recursive: true, force: true });
    createScratchSubfolder.mockImplementationOnce(() => {
      mkdirSync(scratch, { recursive: true });
      return scratch;
    });

    const res = createTerminalConfined({
      projectId: quickAgentProject.id,
      profile: 'claude-yolo',
      cols: 80,
      rows: 24,
      isolateScratch: 'authorized scratch'
    });

    expect(res.ok).toBe(true);
    expect(createScratchSubfolder).toHaveBeenCalledWith('authorized scratch');
    expect(lastCreate().cwd).toBe(realpathSync(scratch));
    rmSync(scratch, { recursive: true, force: true });
  });

  it('resolves a seeded launch through the configured global harness', () => {
    const prior = CONFIG.defaultHarness;
    const priorEnabled = CONFIG.harnessCodexEnabled;
    CONFIG.defaultHarness = 'codex';
    CONFIG.harnessCodexEnabled = true;
    try {
      const res = createTerminalConfined({
        projectId: 'p1',
        profile: 'claude',
        profileSource: 'seeded-default',
        cols: 80,
        rows: 24
      });
      expect(res.ok).toBe(true);
      expect(lastCreate().profile).toBe('codex');
    } finally {
      CONFIG.defaultHarness = prior;
      CONFIG.harnessCodexEnabled = priorEnabled;
    }
  });

  it('formats a seeded prompt for the resolved OpenCode profile', () => {
    const prior = CONFIG.defaultHarness;
    const priorEnabled = CONFIG.harnessOpenCodeEnabled;
    CONFIG.defaultHarness = 'opencode';
    CONFIG.harnessOpenCodeEnabled = true;
    try {
      const res = createTerminalConfined({
        projectId: 'p1',
        profile: 'claude',
        profileSource: 'seeded-default',
        prompt: 'do work',
        cols: 80,
        rows: 24
      });
      expect(res.ok).toBe(true);
      expect(lastCreate().profile).toBe('opencode');
      expect(lastCreate().extraArgs).toEqual(['--prompt', 'do work']);
    } finally {
      CONFIG.defaultHarness = prior;
      CONFIG.harnessOpenCodeEnabled = priorEnabled;
    }
  });

  it('delivers a Mastra Code opening task via stdin, not --prompt argv', () => {
    const res = createTerminalConfined({
      projectId: 'p1',
      profile: 'mastracode',
      prompt: 'analyse the repo',
      cols: 80,
      rows: 24
    });
    expect(res.ok).toBe(true);
    expect(lastCreate().profile).toBe('mastracode');
    expect(lastCreate().extraArgs ?? []).not.toContain('analyse the repo');
    expect(lastCreate().extraArgs ?? []).not.toContain('--prompt');
    expect(lastCreate().openingPrompt).toBe('analyse the repo');
  });

  it('does not stdin-inject a Mastra Code resume launch', () => {
    const res = createTerminalConfined({
      projectId: 'p1',
      profile: 'mastracode-resume',
      prompt: 'analyse the repo',
      cols: 80,
      rows: 24
    });
    expect(res.ok).toBe(true);
    expect(lastCreate().profile).toBe('mastracode-resume');
    expect(lastCreate().openingPrompt).toBeUndefined();
  });

  it('blocks a seeded launch when its configured global harness is disabled', () => {
    const prior = CONFIG.defaultHarness;
    const priorEnabled = CONFIG.harnessOpenCodeEnabled;
    CONFIG.defaultHarness = 'opencode';
    CONFIG.harnessOpenCodeEnabled = false;
    try {
      const res = createTerminalConfined({
        projectId: 'p1',
        profile: 'claude',
        profileSource: 'seeded-default',
        cols: 80,
        rows: 24
      });
      expect(res).toMatchObject({ ok: false, code: 'UNAVAILABLE_DEFAULT' });
      expect(createCalls).toHaveLength(0);
    } finally {
      CONFIG.defaultHarness = prior;
      CONFIG.harnessOpenCodeEnabled = priorEnabled;
    }
  });
});

describe('createTerminalConfined — CLI remote tools', () => {
  const sshProject = {
    ...PROJECT,
    id: 'p-ssh',
    remote: { host: 'devbox' }
  } as Project;

  beforeEach(() => {
    createCalls.length = 0;
    projects = [sshProject];
  });

  it('omits ssh remote when Experimental is on and the renderer asks for remote tools', () => {
    const res = createTerminalConfined(
      {
        projectId: 'p-ssh',
        profile: 'claude',
        cols: 80,
        rows: 24,
        remoteToolProxy: true
      },
      {
        launchSnapshot: {
          project: sshProject,
          config: { ...CONFIG, cliRemoteToolProxyEnabled: true },
          projectSettings: PROJECT_SETTINGS,
          personas: []
        }
      }
    );
    expect(res.ok).toBe(true);
    expect(lastCreate().remote).toBeUndefined();
    expect(lastCreate().remoteToolProxy).toBe(true);
  });

  it('keeps ssh -t when Experimental is off even if the renderer asks for remote tools', () => {
    const res = createTerminalConfined(
      {
        projectId: 'p-ssh',
        profile: 'claude',
        cols: 80,
        rows: 24,
        remoteToolProxy: true
      },
      {
        launchSnapshot: {
          project: sshProject,
          config: { ...CONFIG, cliRemoteToolProxyEnabled: false },
          projectSettings: PROJECT_SETTINGS,
          personas: []
        }
      }
    );
    expect(res.ok).toBe(true);
    expect(lastCreate().remote).toEqual({ host: 'devbox' });
    expect(lastCreate().remoteToolProxy).toBeUndefined();
  });
});
