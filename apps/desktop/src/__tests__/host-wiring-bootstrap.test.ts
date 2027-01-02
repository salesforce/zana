import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { AGENT_STATUS_SEED_MARKER } from '@zana-ai/zcc-contracts/runtime';

/**
 * Drives host.ts through a real `bootstrapNormal()` with Electron and the
 * heavyweight process-spawning seams stubbed, then exercises the wiring
 * callbacks main hands to the execution service, plan handoff, IPC registry,
 * MCP server and the PTY exit bridge.
 */
const h = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as typeof import('node:fs');
  const os = require('node:os') as typeof import('node:os');
  const path = require('node:path') as typeof import('node:path');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'host-wiring-boot-')));
  process.env.HOME = root;
  process.env.ZCC_DATA_DIR = path.join(root, '.zcc');
  process.env.ZCC_EXECUTION_STORE = 'json';
  const { EventEmitter } = require('node:events') as typeof import('node:events');
  const loose = (): any => new Proxy(function () {}, {
    get: (_t, key) => (typeof key === 'symbol' || key === 'then' ? undefined : loose()),
    apply: () => loose(),
    construct: () => loose() as object
  });
  return {
    root,
    loose,
    EventEmitter,
    appHandlers: new Map<string, ((...a: any[]) => any)[]>(),
    ready: undefined as undefined | (() => void),
    squadOpts: undefined as any,
    drainOpts: undefined as any,
    handoffOpts: undefined as any,
    ipcCtx: undefined as any,
    trayDeps: undefined as import('../tray.js').TrayDeps | undefined,
    mcpDeps: undefined as any,
    ptys: undefined as any,
    quit: undefined as any,
    ipcHandlers: new Map<string, (...a: any[]) => any>(),
    menuTemplate: undefined as any,
    goalDeps: undefined as any,
    followupDeps: undefined as any,
    schedulerDeps: undefined as Parameters<import('@zana-ai/zcc-server/services/scheduler/scheduler').SchedulerManager['setDeps']>[0] | undefined,
    lifecycleStore: undefined as any,
    lifecycleIntegration: undefined as any,
    lifecycleOverride: {} as Record<string, (...a: any[]) => any>,
    installedVersions: {} as Record<string, string>,
    runtimeOverride: {} as Record<string, (...a: any[]) => any>,
    controlPlaneDeps: undefined as any,
    browserManager: undefined as any,
    mobileStart: vi.fn(),
    admission: vi.fn(async (_request: unknown): Promise<{ code: string; message: string } | null> => null),
    lastWin: undefined as any,
    windowHandlers: new Map<any, Map<string, ((...a: any[]) => any)[]>>(),
    companionHost: undefined as ReturnType<typeof import('../companion-host.js').createCompanionHost> | undefined,
    winOptions: [] as any[],
    sent: [] as unknown[][],
    winDestroyed: false,
    contentsDestroyed: (() => false) as () => boolean,
    runtimeStart: undefined as any,
    runtimeOptions: undefined as import('../runtime/runtime-supervisor.js').StartRuntimeSupervisorOptions | undefined,
    nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false, shouldUseHighContrastColors: false }),
    overlays: [] as unknown[]
  };
});

// These suites drive launches, not plugin admission (covered in dispatch-admission tests): admit everything.
vi.mock('../runtime/dispatch-admission.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../runtime/dispatch-admission.js')>()), createMainDispatchAdmission: () => (request: unknown) => h.admission(request) }));
vi.mock('../native/agent-sound-events.js', () => ({ startAgentSoundEvents: vi.fn(() => vi.fn()) }));

vi.mock('electron', () => {
  const loose = h.loose;
  const app = new Proxy({
    isPackaged: false,
    on: (name: string, fn: (...a: any[]) => any) => { h.appHandlers.set(name, [...(h.appHandlers.get(name) ?? []), fn]); },
    whenReady: () => ({ then: (fn: () => unknown) => { h.ready = () => void fn(); } }),
    getPath: (name: string) => name === 'home' ? h.root : `${h.root}/${name}`,
    getVersion: () => '9.9.9',
    getName: () => 'Zana',
    setName: () => {},
    requestSingleInstanceLock: () => true,
    quit: () => { h.quit?.(); },
    dock: loose()
  } as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : (typeof k === 'symbol' ? undefined : loose())) });
  class BrowserWindow {
    private static nextId = 1;
    static getAllWindows() { return []; }
    static getFocusedWindow() { return null; }
    static fromWebContents() { return null; }
    constructor(options: unknown) {
      h.winOptions.push(options);
      const id = BrowserWindow.nextId++;
      const handlers = new Map<string, ((...a: any[]) => any)[]>();
      // Electron objects are synchronous values even when a helper returns them in a promise.
      const fallback = { get: (target: Record<string, unknown>, key: string | symbol) =>
        key in target ? target[key as string] : key === 'then' ? undefined : loose() };
      const win: any = new Proxy({
        id,
        getBounds: () => ({ x: 0, y: 0, width: 1280, height: 800 }),
        isDestroyed: () => h.winDestroyed,
        isFocused: () => false,
        on: (name: string, fn: (...a: any[]) => any) => {
          handlers.set(name, [...(handlers.get(name) ?? []), fn]);
          return win;
        },
        loadURL: vi.fn(async (_url: string) => {}),
        setTitleBarOverlay: (options: unknown) => { h.overlays.push(options); },
        setBackgroundColor: vi.fn(),
        setVibrancy: vi.fn(),
        webContents: new Proxy(Object.assign(new h.EventEmitter(), {
          id,
          getURL: vi.fn(() => ''),
          isDestroyed: () => h.contentsDestroyed(),
          send: (...a: unknown[]) => { h.sent.push(a); }
        }), fallback)
      }, fallback);
      h.lastWin = win;
      h.windowHandlers.set(win, handlers);
      return win;
    }
  }
  const display = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
  return {
    safeStorage: { isEncryptionAvailable: () => false },
    app,
    BrowserWindow,
    ipcMain: { handle: (c: string, fn: (...a: any[]) => any) => { h.ipcHandlers.set(c, fn); }, on: () => {}, removeHandler: () => {} },
    dialog: loose(),
    shell: loose(),
    screen: new Proxy({ getAllDisplays: () => [display], getPrimaryDisplay: () => display }, {
      get: (target, key) => key in target ? target[key as keyof typeof target] : loose()
    }),
    Menu: { setApplicationMenu: () => {}, getApplicationMenu: () => null, buildFromTemplate: (t: unknown) => { h.menuTemplate = t; return {}; } },
    nativeImage: { createFromPath: () => loose(), createEmpty: () => loose() },
    powerMonitor: { on: () => {}, off: () => {} },
    powerSaveBlocker: loose(),
    session: loose(),
    nativeTheme: h.nativeTheme,
    systemPreferences: loose(),
    Notification: class extends h.EventEmitter {
      static isSupported() { return false; }
      show() { this.emit('show'); }
    },
    clipboard: loose()
  };
});

vi.mock('../tray.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../tray.js')>();
  return { ...actual, TrayController: class extends actual.TrayController {
    constructor(deps: import('../tray.js').TrayDeps) {
      super(deps);
      h.trayDeps = deps;
    }
  } };
});

vi.mock('../companion-host.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../companion-host.js')>();
  return {
    ...actual,
    createCompanionHost: (...args: Parameters<typeof actual.createCompanionHost>) => {
      const host = actual.createCompanionHost(...args);
      vi.spyOn(host, 'onAppOpened');
      h.companionHost = host;
      return host;
    }
  };
});

vi.mock('@zana-ai/zcc-host-daemon/pty', () => {
  class PtyManager extends h.EventEmitter {
    sessions = new Map<string, any>();
    constructor() {
      super();
      h.ptys = this;
      return new Proxy(this, {
        get: (t, k, r) => (k in t || typeof k === 'symbol' ? Reflect.get(t, k, r) : (() => undefined))
      });
    }
    createCalls: any[] = [];
    agentProbe: ((id: string) => string | undefined) | undefined;
    inputStates = new Map<string, { inputDirty: boolean }>();
    inserted: Array<[string, string]> = [];
    setAgentStateProbe(probe: (id: string) => string | undefined) { this.agentProbe = probe; }
    getInputState(id: string) { return this.inputStates.get(id) ?? null; }
    preflightPromptText() { return null; }
    insert(id: string, text: string) { this.inserted.push([id, text]); return Promise.resolve({ ok: true as const, draftWasPending: false }); }
    create(opts: any) {
      this.createCalls.push(opts);
      const id = opts.preallocatedSessionId ?? `s${this.createCalls.length}`;
      const session = { id, projectId: opts.projectId, profile: opts.profile, title: opts.title ?? 't', status: 'running', cwd: opts.cwd, cohort: opts.cohort, startedAt: Date.now() };
      this.sessions.set(id, session);
      return session;
    }
    waitForReady(id: string) { return Promise.resolve(this.sessions.get(id)); }
    getSession(id: string) { return this.sessions.get(id) ?? null; }
    getRememberedSession(id: string) { return this.sessions.get(id) ?? null; }
    list() { return [...this.sessions.values()]; }
    listEndingAtShutdown() { return [...this.sessions.values()].filter((x) => x.status !== 'exited' && !x.remoteTmuxId); }
    listAll() { return [...this.sessions.values()]; }
    liveCount() { return 0; }
    reapRemoteProcess() { return Promise.resolve(true); }
    killRemoteTmux() { return Promise.resolve(true); }
  }
  return { PtyManager, isClaudeProfile: (p: string) => p === 'claude' };
});

vi.mock('@zana-ai/zcc-server/services/execution/service', async () => {
  const actual: any = await vi.importActual('@zana-ai/zcc-server/services/execution/service');
  const Wrapped = new Proxy(actual.SquadExecutionService, {
    construct(target, args, nt) { h.squadOpts = args[0]; return Reflect.construct(target, args, nt); }
  });
  return { ...actual, SquadExecutionService: Wrapped };
});
vi.mock('@zana-ai/zcc-server/services/execution/execution-delivery-drain', async () => {
  const actual: any = await vi.importActual('@zana-ai/zcc-server/services/execution/execution-delivery-drain');
  const Wrapped = new Proxy(actual.ExecutionDeliveryDrainService, {
    construct(target, args, nt) { h.drainOpts = args[0]; return Reflect.construct(target, args, nt); }
  });
  return { ...actual, ExecutionDeliveryDrainService: Wrapped };
});
vi.mock('../team-plan-handoff.js', async () => {
  const actual: any = await vi.importActual('../team-plan-handoff.js');
  const Wrapped = new Proxy(actual.TeamPlanHandoff, {
    construct(target, args, nt) { h.handoffOpts = args[0]; return Reflect.construct(target, args, nt); }
  });
  return { ...actual, TeamPlanHandoff: Wrapped };
});
vi.mock('../execution-storage.js', async () => {
  const actual: any = await vi.importActual('../execution-storage.js');
  return {
    ...actual,
    openExecutionStorage: (deps: any) => actual.openExecutionStorage({ ...deps, readState: () => [{ id: 'e0', state: 'running' }] })
  };
});
vi.mock('@zana-ai/zcc-server/services/launch/team-lifecycle-store', async () => {
  const actual: any = await vi.importActual('@zana-ai/zcc-server/services/launch/team-lifecycle-store');
  return {
    ...actual,
    createTeamLifecycleStore: (opts: unknown) => { h.lifecycleStore = actual.createTeamLifecycleStore(opts); return h.lifecycleStore; },
    createTeamLifecycleIntegration: (opts: unknown) => {
      const real = actual.createTeamLifecycleIntegration(opts);
      h.lifecycleIntegration = real;
      return new Proxy(real, { get: (t, k) => (typeof k === 'string' && h.lifecycleOverride[k]) || t[k] });
    }
  };
});
vi.mock('@zana-ai/zcc-host-daemon/harness/harness-verify', async () => {
  const actual: any = await vi.importActual('@zana-ai/zcc-host-daemon/harness/harness-verify');
  return {
    ...actual,
    verifyHarnesses: async () => [{ family: 'claude', enabled: true, installed: true }, { family: 'codex', enabled: true, installed: false }],
    // Launch preflight otherwise probes the real CLI on PATH: a framework-persona claude launch needs a
    // verifiable version, so it was DENIED on CI runners with no `claude` binary. Pin a version above
    // every evidence floor for claude (matching verifyHarnesses above); other families stay absent.
    installedHarnessVersion: async (_config: unknown, adapterId: string) => h.installedVersions[adapterId] ?? (adapterId === 'claude' ? '999.0.0' : undefined)
  };
});
// The per-principal launch budget derives from machine RAM, and the mocked spawns never drain it. A small CI
// runner exhausted it mid-file ("principal launch budget exhausted"); pin a budget no test here can reach.
vi.mock('@zana-ai/zcc-host-daemon/capacity', async () => {
  const actual: any = await vi.importActual('@zana-ai/zcc-host-daemon/capacity');
  return { ...actual, resolveMaxLiveSessions: () => 64 };
});
vi.mock('../ipc/register.js',() => ({ registerIpcFamilies: (ctx: unknown) => { h.ipcCtx = ctx; } }));
vi.mock('@zana-ai/zcc-server/services/mcp/mcp-server', () => ({
  startMcpServer: async (deps: unknown) => { h.mcpDeps = deps; return { port: 9876, close: async () => {} }; }
}));
vi.mock('../control/control-plane.js', () => ({ startControlPlane: async (deps: unknown) => {
  h.controlPlaneDeps = deps;
  return { close: async () => {} };
} }));
vi.mock('../desktop-browser-view.js', async () => {
  const actual: any = await vi.importActual('../desktop-browser-view.js');
  return { ...actual, createDesktopBrowserViewManager: (...args: any[]) => {
    h.browserManager = actual.createDesktopBrowserViewManager(...args);
    return h.browserManager;
  } };
});
vi.mock('../runtime/runtime-supervisor.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../runtime/runtime-supervisor.js')>();
  return {
    ...actual,
    // Dev product-route runtime, with per-test method overrides for Modern member probes.
    createProductRouteSquadRuntime: (...args: Parameters<typeof actual.createProductRouteSquadRuntime>) => {
      const real = actual.createProductRouteSquadRuntime(...args);
      return new Proxy(real, { get: (t, k) => (typeof k === 'string' && h.runtimeOverride[k]) || (t as any)[k] });
    },
    startRuntimeSupervisor: async (options: Parameters<typeof actual.startRuntimeSupervisor>[0]) => {
      h.runtimeOptions = options;
      if (h.runtimeStart) return h.runtimeStart;
      throw new Error('no runtime in unit test');
    }
  };
});
vi.mock('@zana-ai/zcc-server/mobile/manager', () => ({
  MobileGatewayManager: class { start() { h.mobileStart(); return Promise.reject(new Error('port held')); } close() { return Promise.resolve(); } status() { return {}; } }
}));
vi.mock('../updater.js', () => ({ createUpdater: () => ({ start() {}, stop() {}, checkForUpdates: async () => {} }) }));
vi.mock('../startup-dependency-doctor.js', () => ({ runStartupDependencyDoctor: async () => ({}) }));
vi.mock('../test-tap.js', () => ({
  record: () => {}, recordLog: () => {}, isEnabled: () => false, enable: () => {},
  drain: () => ({ entries: [], cursor: 0 }), snapshot: () => ({ entries: [] }), reset: () => {}
}));

const { GoalManager } = await import('@zana-ai/zcc-server/services/goals/goal-manager');
const { FollowUpManager } = await import('@zana-ai/zcc-server/services/followups/followup-manager');
const { SchedulerManager } = await import('@zana-ai/zcc-server/services/scheduler/scheduler');
for (const [klass, key] of [[GoalManager, 'goalDeps'], [FollowUpManager, 'followupDeps'], [SchedulerManager, 'schedulerDeps']] as const) {
  const original = (klass.prototype as any).setDeps;
  (klass.prototype as any).setDeps = function (deps: unknown) { (h as any)[key] = deps; return original.call(this, deps); };
}
const host = await import('../host.js');
const { IPC } = await import('@zana-ai/zcc-desktop-contract');
const { store } = await import('@zana-ai/zcc-server/services/projects/store');
const registry = await import('@zana-ai/zcc-host-daemon/harness/registry');
const { mkdirSync, symlinkSync, realpathSync, writeFileSync } = await import('node:fs');


const settle = () => new Promise<void>((r) => setImmediate(r));
/** Lets post-launch store writes from the previous launch land so the next preflight fence sees a quiet store. */
const quiesce = () => new Promise<void>((r) => setTimeout(r, 300));
/** Launch and return the result plus the single option bag that reached PtyManager.create (undefined when no spawn happened). */
const launchAndCapture = async (req: Record<string, unknown>, opts: { settle?: boolean } = {}) => {
  if (opts.settle !== false) await quiesce();
  const before = h.ptys.createCalls.length;
  const result = await host.createInteractiveTerminal({ projectId: project.id, cols: 80, rows: 24, ...req } as never);
  const spawned = h.ptys.createCalls.slice(before);
  expect(spawned.length).toBe(result.ok ? 1 : 0);
  return { result, spawn: spawned[0] as any };
};
const ctx = () => h.ipcCtx as any;
/** Assertion message carrying the launch outcome, so a CI-only DENIED shows its code and reason. */
const describeResult = (result: unknown) => `launch result: ${JSON.stringify(result)}`;
const sessionFixture = (over: Record<string, unknown> = {}) => ({
  id: 'sx', projectId: 'p1', profile: 'shell', title: 'T', status: 'running', cwd: h.root, startedAt: Date.now(), ...over
});
let project: any;

describe('host bootstrap wiring', () => {
  it('boots through bootstrapNormal and registers IPC, MCP and listeners', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173');
    const realGetConfig = store.getConfig.bind(store);
    const scratch = vi.spyOn(store, 'ensureScratchRoot');
    const scheduleLoad = vi.spyOn(SchedulerManager.prototype, 'loadAll');
    const goalLoad = vi.spyOn(GoalManager.prototype, 'loadAll');
    const followUpLoad = vi.spyOn(FollowUpManager.prototype, 'loadAll');
    // Theme light: the boot window must open on the light background.
    const configSpy = vi.spyOn(store, 'getConfig').mockImplementation(() => ({ ...realGetConfig(), mobileGatewayEnabled: true, theme: 'light' }));
    try {
      h.ready!();
      await vi.waitFor(() => expect(h.controlPlaneDeps, JSON.stringify(vi.mocked(console.error).mock.calls)).toBeDefined(), { timeout: 20000 });
      expect(h.controlPlaneDeps.pluginCommands.cliContributions).toBeTypeOf('function');
      // A normal boot navigates exactly once. Only the pre-server repair
      // document needs another main-driven load after migration succeeds.
      await settle();
      expect(h.lastWin.loadURL).toHaveBeenCalledTimes(1);
      const snapshot = scheduleLoad.mock.calls[0]?.[0];
      expect(snapshot?.some(project => project.quickAgent)).toBe(true);
      expect(goalLoad.mock.calls[0]?.[0]).toBe(snapshot);
      expect(followUpLoad.mock.calls[0]?.[0]).toBe(snapshot);
      expect(scratch).toHaveBeenCalledTimes(1);
      // The window paints the light --bg-base and its preload seeds data-theme=light.
      expect(h.winOptions[0].backgroundColor).toBe('#f6f8fa');
      expect(h.winOptions[0].vibrancy).toBeUndefined();
      expect(h.winOptions[0].webPreferences.additionalArguments).toContain('--zcc-theme=light');
      expect(h.controlPlaneDeps.pluginCommands.runCliCommand).toBeTypeOf('function');
      for (const action of ['enable', 'disable', 'remove', 'reload', 'update', 'updateAll']) {
        expect(h.controlPlaneDeps.pluginCommands[action]).toBeTypeOf('function');
      }
    } finally {
      vi.unstubAllEnvs();
      configSpy.mockRestore();
      scratch.mockRestore();
      scheduleLoad.mockRestore();
      goalLoad.mockRestore();
      followUpLoad.mockRestore();
    }
    expect(h.mobileStart).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(vi.mocked(console.error).mock.calls.some(call => String(call[0]).includes('mobileGateway.start'))).toBe(true));
    expect(h.ipcCtx.createInteractiveTerminal).toBe(host.createInteractiveTerminal);
    expect(h.ipcCtx.launchAuthorizedTerminal).toBeTypeOf('function');
    expect(h.goalDeps.runEvaluator).toBeTypeOf('function');
    expect(h.followupDeps.getSession).toBeTypeOf('function');
    expect(h.followupDeps.resolveResume).toBeTypeOf('function');
    const dir = `${h.root}/proj`;
    mkdirSync(dir, { recursive: true });
    project = await h.mcpDeps.registerProject(dir);
    expect(project.alreadyExisted).toBe(false);
    expect((await h.mcpDeps.registerProject(dir)).alreadyExisted).toBe(true);
    project = project.project;
  }, 30000);

  it.skipIf(process.platform === 'win32')('rejects a terminal attachment claimed under a different project', async () => {
    const { BrowserWindow } = await import('electron');
    const renderer = 'http://127.0.0.1:5173';
    vi.stubEnv('ELECTRON_RENDERER_URL', renderer);
    const owner = vi.spyOn(BrowserWindow, 'fromWebContents').mockReturnValue(h.lastWin);
    const listed = vi.spyOn(store, 'listProjects');
    const sender = { mainFrame: {}, getURL: () => renderer };
    const session = sessionFixture({ id: 'owned-cli', projectId: project.id, profile: 'pi' });
    h.ptys.sessions.set(session.id, session);
    try {
      const open = h.ipcHandlers.get(IPC.terminals.openAttachment)!;
      await expect(open({ sender, senderFrame: sender.mainFrame }, 'another-project', session.id))
        .rejects.toThrow('A running CLI Agent in this local project is required');
      expect(listed).toHaveBeenCalled();
    } finally {
      h.ptys.sessions.delete(session.id);
      listed.mockRestore();
      owner.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('forwards the Changes view only when requested through the MCP preview tool', async () => {
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ delivered: 1 }));
    try {
      const target = { threadId: 'thread/one', projectId: 'project-1' };
      const file = { source: 'workspace', path: 'src/app.ts', lineNumber: 7 };
      for (const options of [{ view: 'changes' }, {}]) {
        await expect(h.mcpDeps.previewFile({ ...target, ...file, ...options })).resolves.toMatchObject({
          delivered: 1, source: file.source, path: file.path
        });
        const [url, init] = request.mock.calls.at(-1)!;
        expect(String(url)).toContain('/api/v1/threads/thread%2Fone/open');
        expect(init?.method).toBe('POST');
        expect(JSON.parse(String(init?.body))).toEqual({ projectId: target.projectId, file: { ...file, ...options } });
      }
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      request.mockRestore();
    }
  });

  it('dismisses the companion through window focus, both Dock activation handlers and explicit app opens', () => {
    const opened = vi.mocked(h.companionHost!.onAppOpened);
    const win = h.lastWin;
    const focus = h.windowHandlers.get(win)!.get('focus')!;
    expect(focus).toHaveLength(1);
    opened.mockClear();
    focus[0]();
    expect(opened).toHaveBeenCalledOnce();
    expect(opened.mock.calls[0][0]).toBe(win);

    const activate = h.appHandlers.get('activate')!;
    expect(activate).toHaveLength(2);
    for (const handler of activate) {
      opened.mockClear();
      handler();
      expect(opened.mock.calls[0]).toEqual([]);
    }

    opened.mockClear();
    ctx().showMainWindow();
    expect(opened.mock.calls[0]).toEqual([]);
  });

  it('re-colours the Windows caption buttons on a Theme change and an OS appearance change', () => {
    const platform = process.platform;
    const config = store.getConfig();
    const theme = vi.spyOn(store, 'getConfig');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      h.overlays.length = 0;
      theme.mockReturnValue({ ...config, theme: 'light' });
      ctx().refreshTitleBarOverlays();
      // The main window is the inset workspace, whose title bar paints --inset-chrome.
      expect(h.overlays).toEqual([{ color: '#edf0f4', symbolColor: '#57606a', height: 44 }]);
      // Theme System: bootstrap's listener follows the OS.
      theme.mockReturnValue({ ...config, theme: 'system' });
      h.nativeTheme.shouldUseDarkColors = true;
      h.nativeTheme.emit('updated');
      expect(h.overlays.at(-1)).toEqual({ color: '#131313', symbolColor: '#8b949e', height: 44 });
      expect(h.overlays).toHaveLength(2);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true });
      h.nativeTheme.shouldUseDarkColors = false;
      theme.mockRestore();
    }
  });

  it('applies the browser ownership policy to navigation and redirects without exempting unrelated contents', () => {
    const owned = Object.assign(new h.EventEmitter(), { id: 101, setWindowOpenHandler: vi.fn() });
    const unrelated = Object.assign(new h.EventEmitter(), { id: 102, setWindowOpenHandler: vi.fn() });
    const allow = vi.spyOn(h.browserManager, 'allowsNavigation').mockImplementation((contents, url) =>
      contents === owned && /^https?:\/\//.test(url as string));
    const created = h.appHandlers.get('web-contents-created')![0];
    created({}, owned);
    created({}, unrelated);
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173');
    try {
      for (const eventName of ['will-navigate', 'will-redirect']) {
        for (const [contents, url, blocked] of [
          [owned, 'https://provider.test/callback', false],
          [owned, 'javascript:alert(1)', true],
          [unrelated, 'https://provider.test/callback', true],
          [unrelated, 'http://127.0.0.1:5173/threads/test', false]
        ] as const) {
          const event = { preventDefault: vi.fn() };
          contents.emit(eventName, event, url);
          expect(event.preventDefault).toHaveBeenCalledTimes(blocked ? 1 : 0);
        }
      }
      expect(allow).toHaveBeenCalledWith(owned, 'https://provider.test/callback');
      expect(allow).toHaveBeenCalledWith(unrelated, 'https://provider.test/callback');
      expect(allow).not.toHaveBeenCalledWith(unrelated, 'http://127.0.0.1:5173/threads/test');
    } finally {
      allow.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('rejects registerProject targets that are missing or outside the trusted bases', async () => {
    await expect(h.mcpDeps.registerProject(`${h.root}/nope`)).rejects.toThrow(/does not exist/);
    await expect(h.mcpDeps.registerProject('/etc')).rejects.toThrow(/outside HOME/);
  });

  it('exposes every IPC ctx getter and setter', async () => {
    const c = ctx();
    for (const key of Object.keys(c)) {
      expect(() => c[key]).not.toThrow();
    }
    for (const key of ['activeForegroundSessionId', 'extensionEntries', 'favoriteAgentKeys', 'offLoudInboxAppended', 'pendingWhatsNew']) {
      const current = c[key];
      c[key] = current;
      expect(c[key]).toBe(current);
    }
    expect(c.localProjects().length).toBeGreaterThan(0);
    expect(c.isTeamWorkerRestore({ cohort: { role: 'worker' } })).toBe(true);
    expect(c.restorePrincipal({ id: 'c', request: { cohort: { role: 'worker' } } })).toEqual({ kind: 'team', id: 'restore:c' });
    expect(c.restorePrincipal({ id: 'c', request: {} })).toEqual({ kind: 'automation', id: 'restore:c' });
    // Real wiring: no matching project/team/snapshots -> nothing restorable.
    expect(c.exactNativeRecoveryAvailability({ projectId: 'no-such-project', teamId: 'no-such-team', nativeRecoverySnapshots: [{ slotId: 's' }] }))
      .toMatchObject({ available: false, restorableSlots: 0 });
    expect(c.exactNativeRecoveryAvailability({ projectId: project.id, teamId: 't1' }))
      .toMatchObject({ available: false, restorableSlots: 0 });
    // Real wiring: unknown execution fences as CONFLICT before any worktree action runs.
    expect(await c.squadWorktreeAction(project.id, 'no-such-exec', 1, 'leave'))
      .toMatchObject({ ok: false, code: 'CONFLICT', message: expect.stringContaining('Squad run changed') });
    expect(c.restoreSquadWorktreeFollowUpClaim).toBeTypeOf('function');
  });

  it('fences Modern exact-native availability on the retained worktree and the project host', async () => {
    const c = ctx();
    const environmentPath = realpathSync(project.path);
    const file = `${h.root}/not-a-directory`;
    writeFileSync(file, 'x');
    vi.spyOn(c.teams, 'list').mockReturnValue([{ id: 'tm', transport: 'MODERN', slots: [{ personaId: 'ma' }], orchestratorPersonaId: 'mo' }]);
    vi.spyOn(c.personas, 'list').mockReturnValue([
      { id: 'ma', name: 'A', baseProfile: 'claude' }, { id: 'mo', name: 'O', baseProfile: 'claude' }
    ]);
    const projects = vi.spyOn(store, 'listProjects');
    const snapshot = {
      slotId: '0:ma:0', role: 'worker', personaId: 'ma', profileId: 'claude', nativeConversationId: 'prov-1', transport: 'MODERN',
      threadId: 'thread-1', generation: 1, providerThreadId: 'prov-1', providerId: 'claude-code', hostId: 'host-1', environmentPath
    };
    const availability = (record: Record<string, unknown> = {}) => c.exactNativeRecoveryAvailability({
      projectId: project.id, teamId: 'tm', nativeRecoverySnapshots: [snapshot], ...record });
    try {
      // Project carries a host: the snapshot's host must match it.
      projects.mockReturnValue([{ ...project, remote: undefined, hostId: 'host-1' }] as never);
      expect(availability()).toMatchObject({ available: false, restorableSlots: 1, totalSlots: 2, reason: 'PARTIAL_RESTORE' });
      projects.mockReturnValue([{ ...project, remote: undefined, hostId: 'host-2' }] as never);
      expect(availability()).toMatchObject({ restorableSlots: 0 });
      // No project host: any recorded snapshot host is accepted.
      projects.mockReturnValue([{ ...project, remote: undefined, hostId: undefined }] as never);
      expect(availability()).toMatchObject({ restorableSlots: 1 });
      // A retained Squad worktree replaces the project path; it must exist and be a directory.
      expect(availability({ squadWorktree: { path: `${h.root}/gone` } })).toMatchObject({ restorableSlots: 0 });
      expect(availability({ squadWorktree: { path: file } })).toMatchObject({ restorableSlots: 0 });
      expect(availability({ squadWorktree: { path: environmentPath } })).toMatchObject({ restorableSlots: 1 });
    } finally {
      projects.mockRestore();
      vi.mocked(c.teams.list).mockRestore();
      vi.mocked(c.personas.list).mockRestore();
    }
  });

  it('builds the app menu with a working GitHub link and bug report entry', async () => {
    const { shell } = await import('electron');
    const items: any[] = [];
    const walk = (nodes: any[]) => nodes.forEach((n) => { items.push(n); if (Array.isArray(n.submenu)) walk(n.submenu); });
    walk(h.menuTemplate);
    for (const item of items.filter((i) => typeof i.click === 'function')) {
      try { item.click({}, {}); } catch { /* menu click needs a window */ }
    }
    expect(items.some((i) => i.label === 'View on GitHub')).toBe(true);
    expect(items.find((i) => i.role === 'pasteAndMatchStyle')).toMatchObject({ accelerator: 'CmdOrCtrl+Shift+V' });
    expect(shell).toBeDefined();
    expect(items.find((i) => i.id === 'companion-enter')).toMatchObject({ visible: false, enabled: false });
    expect(() => ctx().syncCompanionMenu()).not.toThrow();
    // Off macOS, View > Zoom In answers plain Ctrl+=, not the zoomIn role's Ctrl+Plus (Shift+=).
    if (process.platform !== 'darwin') {
      expect(items.some((i) => i.role === 'zoomIn' || i.role === 'zoomOut')).toBe(false);
      expect(items.find((i) => i.label === 'Zoom In' && i.visible !== false)).toMatchObject({ accelerator: 'CmdOrCtrl+=' });
    }
  });

  it('launches terminals through authorize, revalidate and spawn', async () => {
    const result = await host.createInteractiveTerminal({ projectId: project.id, profile: 'shell', cols: 80, rows: 24 } as never);
    expect(result, describeResult(result)).toMatchObject({ ok: true });
    expect(await host.createInteractiveTerminal({ projectId: 'nope', profile: 'shell', cols: 1, rows: 1 } as never)).toMatchObject({ ok: false });
  });

  it('resolves framework personas and explicit personas during launch preflight and revalidation', async () => {
    const c = ctx();
    // Boot-time extension discovery assigns extensionEntries asynchronously and would clobber the fixture
    // mid-launch (flipping the preflight store fence to STALE_PREFLIGHT, or dropping the framework persona).
    // Install the fixture until it survives a quiet window, then launch with no further wait.
    const fixture = [{ id: 'fw', manifest: { title: 'FW', agentPreset: { systemPrompt: 'be careful', label: 'Careful' } } }];
    await vi.waitFor(async () => {
      c.extensionEntries = fixture;
      await quiesce();
      expect(c.extensionEntries).toBe(fixture);
    }, { timeout: 10000, interval: 0 });
    expect(host.resolveFrameworkPersona(['fw'], true)).toMatchObject({ id: 'framework:fw', appendSystemPrompt: 'be careful' });
    const framework = await launchAndCapture({ profile: 'claude', frameworkIds: ['fw'], prompt: 'task' }, { settle: false });
    expect(framework.result, describeResult(framework.result)).toMatchObject({ ok: true, value: { profile: 'claude' } });
    // Primer comes from main's own extension entry, stamped as a host persona; user typed a task so no kickoff prompt.
    expect(framework.spawn).toMatchObject({
      profile: 'claude',
      extraArgs: ['task'],
      persona: { id: 'framework:fw', name: 'Careful', baseProfile: 'claude', appendSystemPrompt: 'be careful', source: { extensionId: 'fw' } }
    });
    expect(framework.spawn.persona.initialPrompt).toBeUndefined();
    const bare = await launchAndCapture({ profile: 'claude', frameworkIds: ['unknown'] });
    // Unknown framework id resolves no preset -> bare launch with no persona/system prompt.
    expect(bare.result, describeResult(bare.result)).toMatchObject({ ok: true, value: { profile: 'claude' } });
    expect(bare.spawn.profile).toBe('claude');
    expect(bare.spawn.persona).toBeUndefined();
    vi.spyOn(c.personas, 'list').mockReturnValue([{ id: 'pers', name: 'Pers', baseProfile: 'claude' }]);
    const persona = await launchAndCapture({ profile: 'claude', personaId: 'pers', extraArgs: ['--model', 'x'] });
    expect(persona.result, describeResult(persona.result)).toMatchObject({ ok: true, value: { profile: 'claude' } });
    expect(persona.spawn).toMatchObject({ profile: 'claude', persona: { id: 'pers', name: 'Pers' }, extraArgs: ['--model', 'x'] });
    // Explicit personaId wins over frameworkIds.
    const both = await launchAndCapture({ profile: 'claude', personaId: 'pers', frameworkIds: ['fw'] });
    expect(both.spawn.persona).toMatchObject({ id: 'pers' });
    vi.mocked(c.personas.list).mockRestore();
  });

  it('prepares native sessions for resume-less launches and tolerates preparation failure', async () => {
    const cursor = registry.registrationFor('cursor' as never) as any;
    const spy = vi.spyOn(cursor, 'prepareNativeSession');
    spy.mockResolvedValueOnce({ id: 'chat-1' });
    const ok = await launchAndCapture({ profile: 'cursor' });
    spy.mockResolvedValueOnce(undefined);
    const none = await launchAndCapture({ profile: 'cursor' });
    spy.mockRejectedValueOnce(new Error('mint failed'));
    const failed = await launchAndCapture({ profile: 'cursor' });
    const pinned = await launchAndCapture({ profile: 'cursor', resumeSessionId: 'r1' });
    for (const r of [ok, none, failed, pinned]) expect(r.result, describeResult(r.result)).toMatchObject({ ok: true, value: { profile: 'cursor' } });
    expect(ok.spawn.resumeSessionId).toBe('chat-1');
    expect(none.spawn.resumeSessionId).toBeUndefined();
    expect(failed.spawn.resumeSessionId).toBeUndefined();
    expect(pinned.spawn.resumeSessionId).toBe('r1');
    expect(spy).toHaveBeenCalledTimes(3);
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ profile: 'cursor', cwd: project.path }));
    spy.mockRestore();
  });

  describe('control-plane resume', () => {
    const UUID = '3f2b8c1e-5a4d-4e6f-9b0a-1c2d3e4f5a6b';
    const cp = { kind: 'automation', id: 'control-plane:test' } as const;
    const base = () => ({ projectId: project.id, profile: 'claude', cols: 80, rows: 24, resumeSessionId: UUID });
    afterEach(() => { vi.mocked(ctx().conversationHistory.validate).mockRestore?.(); });

    it('spawns an owned external resume rewritten into the profile dialect', async () => {
      const validate = vi.spyOn(ctx().conversationHistory, 'validate').mockResolvedValue(true);
      const before = h.ptys.createCalls.length;
      const result = await ctx().launchAuthorizedTerminal(base(), cp);
      expect(result.ok, describeResult(result)).toBe(true);
      expect(validate).toHaveBeenCalledTimes(1);
      expect(h.ptys.createCalls.length).toBe(before + 1);
      expect(h.ptys.createCalls.at(-1).extraArgs).toEqual(expect.arrayContaining(['--resume', UUID]));
    });

    it('returns RESUME_FORBIDDEN and spawns nothing for a foreign id', async () => {
      vi.spyOn(ctx().conversationHistory, 'validate').mockResolvedValue(false);
      const before = h.ptys.createCalls.length;
      const result = await ctx().launchAuthorizedTerminal(base(), cp);
      expect(result).toMatchObject({ ok: false, code: 'RESUME_FORBIDDEN' });
      expect(h.ptys.createCalls.length).toBe(before);
    });

    it('rejects a malformed external id before the ownership check', async () => {
      const validate = vi.spyOn(ctx().conversationHistory, 'validate').mockResolvedValue(true);
      const result = await ctx().launchAuthorizedTerminal({ ...base(), resumeSessionId: 'not a uuid' }, cp);
      expect(result).toMatchObject({ ok: false, code: 'BAD_ARGS' });
      expect(validate).not.toHaveBeenCalled();
    });

    it('does not run the external gate for a non-control-plane principal', async () => {
      const validate = vi.spyOn(ctx().conversationHistory, 'validate').mockResolvedValue(false);
      const result = await ctx().launchAuthorizedTerminal(base(), { kind: 'interactive-user', id: 'interactive:local' });
      expect(validate).not.toHaveBeenCalled();
      expect(result.ok, describeResult(result)).toBe(true);
      expect(h.ptys.createCalls.at(-1).resumeSessionId ?? h.ptys.createCalls.at(-1).extraArgs).toBeDefined();
    });

    it('createTerminalConfined returns the resume check failure', () => {
      const bad = host.createTerminalConfined({ ...base(), resumeSessionId: 'x'.repeat(5000) } as never);
      expect(bad).toMatchObject({ ok: false, code: 'BAD_ARGS' });
      const external = host.createTerminalConfined({ ...base(), resumeSessionId: 'nope' } as never, { externalResume: true });
      expect(external).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    });
  });

  describe('PTY dispatch admission', () => {
    beforeEach(() => { h.admission.mockReset(); h.admission.mockResolvedValue(null); });

    it('admits an interactive opening prompt as initial/user before spawning', async () => {
      const { result, spawn } = await launchAndCapture({ profile: 'shell', prompt: 'do the thing' });
      expect(result).toMatchObject({ ok: true });
      expect(spawn).toBeDefined();
      expect(h.admission).toHaveBeenCalledWith({ projectId: project.id, entry: 'initial', origin: 'user', promptText: 'do the thing' });
    });

    it('refuses the launch with the plugin code and spawns nothing when admission refuses', async () => {
      h.admission.mockResolvedValue({ code: 'DISPATCH_REJECTED', message: 'blocked by policy' });
      const { result } = await launchAndCapture({ profile: 'shell', prompt: 'do the thing' });
      expect(result).toEqual({ ok: false, code: 'DISPATCH_REJECTED', message: 'blocked by policy' });
    });

    it('does not admit a launch with no opening prompt', async () => {
      await launchAndCapture({ profile: 'shell' });
      await launchAndCapture({ profile: 'shell', prompt: '   ' });
      expect(h.admission).not.toHaveBeenCalled();
    });

    it('does not admit a restore of existing work', async () => {
      await launchAndCapture({ profile: 'shell', prompt: 'continue', resumeSessionId: 'r1' });
      expect(h.admission).not.toHaveBeenCalled();
    });

    it('admits a Job Team slot as job-team-dispatch/system', async () => {
      await ctx().launchAuthorizedTerminal(
        { projectId: project.id, profile: 'shell', cols: 80, rows: 24, prompt: 'task' },
        { kind: 'team', id: 'team:t1' }
      );
      expect(h.admission).toHaveBeenCalledWith({ projectId: project.id, entry: 'job-team-dispatch', origin: 'system', promptText: 'task' });
    });

    it('admits a control-plane reply against the session main holds and reports a refusal', async () => {
      const { spawn } = await launchAndCapture({ profile: 'shell' });
      expect(spawn).toBeDefined();
      const sessionId = h.ptys.createCalls.at(-1) && h.ptys.list()[0]?.id;
      expect(sessionId).toBeTruthy();
      const replyTerminal = h.controlPlaneDeps.replyTerminal;
      h.admission.mockResolvedValue({ code: 'DISPATCH_WAITING', message: 'busy' });
      await expect(replyTerminal(sessionId, 'hi', 'operator')).resolves.toEqual({ refused: { code: 'DISPATCH_WAITING', message: 'busy' } });
      expect(h.admission).toHaveBeenCalledWith({ sessionId, projectId: project.id, entry: 'reply', origin: 'user', promptText: 'hi' });
      // An agent on the same-uid control socket is never labelled as the human.
      await replyTerminal(sessionId, 'hi', 'agent');
      expect(h.admission).toHaveBeenLastCalledWith({ sessionId, projectId: project.id, entry: 'reply', origin: 'agent', promptText: 'hi' });
      h.admission.mockResolvedValue(null);
      expect(await replyTerminal('ghost', 'hi')).toBeFalsy();
      expect(h.admission).toHaveBeenCalledTimes(2);
    });
  });

  it('wires prompt text ops, the agent-state probe and input-state stamping (#861)', async () => {
    const deps = h.controlPlaneDeps;
    h.ptys.sessions.set('pt-live', sessionFixture({ id: 'pt-live', projectId: project.id }));
    h.ptys.sessions.set('pt-orphan', sessionFixture({ id: 'pt-orphan', projectId: 'unregistered-project' }));
    h.ptys.inputStates.set('pt-live', { inputDirty: true });
    // The probe reports only sessions main owns, and nothing for an untracked state.
    expect(h.ptys.agentProbe('pt-ghost')).toBeUndefined();
    expect(h.ptys.agentProbe('pt-live')).toBeUndefined();
    // Control-plane reads carry the sticky guard; an unknown session reads null.
    expect(deps.listTerminals(project.id).find((x: any) => x.id === 'pt-live')).toMatchObject({ inputDirty: true });
    expect(deps.listTerminals().find((x: any) => x.id === 'pt-orphan')?.inputDirty).toBeUndefined();
    expect(deps.getSession('pt-live')).toMatchObject({ inputDirty: true });
    expect(deps.getSession('pt-ghost')).toBeNull();
    // insert goes through main's own project/realpath checks, then the PtyManager.
    await expect(deps.insertTerminalText({ sessionId: 'pt-live', projectId: project.id, text: 'hello' }, 'operator'))
      .resolves.toEqual({ ok: true, value: { inserted: true, draftWasPending: false } });
    expect(h.ptys.inserted).toContainEqual(['pt-live', 'hello']);
    await expect(deps.insertTerminalText({ sessionId: 'pt-orphan', projectId: 'unregistered-project', text: 'x' }, 'operator'))
      .resolves.toMatchObject({ ok: false, code: 'NOT_FOUND' });
    await expect(deps.submitTerminalText({ sessionId: 'pt-ghost', projectId: project.id, text: 'x' }, 'product-server', {}))
      .resolves.toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('runs a spawn lifecycle and records a follow-up execution on the restore capability', async () => {
    const onSessionCreated = vi.fn();
    const withSpawnLock = vi.fn(async (spawn: () => Promise<unknown>) => spawn());
    const result = await ctx().launchAuthorizedTerminal(
      { projectId: project.id, profile: 'shell', cols: 80, rows: 24 },
      { kind: 'automation', id: 'automation:test' },
      undefined, undefined, undefined, undefined, undefined, undefined, false,
      { maySpawn: async () => true, claimRunning: async () => true, withSpawnLock, onSessionCreated },
      'follow-exec'
    );
    expect(result).toMatchObject({ ok: true });
    expect(onSessionCreated).toHaveBeenCalledTimes(1);
    expect(withSpawnLock).toHaveBeenCalledTimes(1);
    expect(ctx().restoreCapabilities.findSession(result.value.id)?.followUpExecutionId).toBe('follow-exec');
    const gated = await ctx().launchAuthorizedTerminal(
      { projectId: project.id, profile: 'shell', cols: 80, rows: 24 },
      { kind: 'automation', id: 'automation:test2' },
      undefined, undefined, undefined, undefined, undefined, undefined, false,
      { maySpawn: async () => false, claimRunning: async () => true }
    );
    expect(gated.ok).toBe(false);
  });

  it('resolves effective launches for squad worktrees and revalidates them', () => {
    const { realpathSync, mkdirSync: mk } = require('node:fs') as typeof import('node:fs');
    const root = realpathSync(project.path);
    const squadBase = `${root}/.worktrees`;
    mk(`${squadBase}/squad-1`, { recursive: true });
    const launch = host.resolveEffectiveLaunch({ worktreeInfo: { path: `${squadBase}/squad-1`, branch: 'b' } } as never, project);
    expect(launch.worktree?.branch).toBe('b');
    expect(host.revalidateEffectiveLaunch(launch, project)).toEqual({ ok: true });
    // A user-owned squad target may be the project root itself; anything beyond the project stays rejected.
    const outside = { ...launch, cwd: h.root, trustedPath: h.root };
    expect(host.revalidateEffectiveLaunch(outside, project)).toEqual({ ok: false, reason: 'effective launch path changed after preflight' });
    const escaped = host.resolveEffectiveLaunch({ worktreeInfo: { path: h.root, branch: 'b' } } as never, project);
    expect(escaped.worktree).toBeUndefined();
    const zccTrusted = `${h.root}/zcc-worktrees/wt1`;
    mk(zccTrusted, { recursive: true });
    const trusted = host.resolveEffectiveLaunch({ worktreeInfo: { path: zccTrusted, branch: 'w' } } as never, project);
    expect(trusted.worktree?.branch).toBe('w');
    expect(host.revalidateEffectiveLaunch(trusted, project)).toEqual({ ok: true });
  });

  it('prunes or retains worktrees according to execution ownership and retain intent', () => {
    const wt = `${h.root}/zcc-worktrees/wt-retain`;
    mkdirSync(wt, { recursive: true });
    const base = { projectId: project.id, profile: 'shell', cols: 80, rows: 24, worktreeInfo: { path: wt, branch: 'wb' } } as never;
    const plain = host.createTerminalConfined(base);
    const retained = host.createTerminalConfined(base, { retainWorktree: true });
    const squad = host.createTerminalConfined({ ...(base as object), cohort: { executionId: 'e1', role: 'worker', slotId: 's', teamId: 't', cohortId: 'c', teamName: 'T' } } as never);
    expect([plain.ok, retained.ok, squad.ok]).toEqual([true, true, true]);
    const env = host.createTerminalConfined({ ...(base as object), workspaceEnvironmentId: 'env1' } as never);
    expect(env.ok).toBe(true);
  });

  it('covers terminateSession for missing, local and remote sessions', async () => {
    const c = ctx();
    await c.terminateSession('absent');
    h.ptys.sessions.set('t-local', sessionFixture({ id: 't-local' }));
    await c.terminateSession('t-local');
    await c.terminateSession('t-local', false);
    const remoteSpy = vi.spyOn(store, 'listProjects').mockReturnValue([{ id: 'p1', name: 'R', path: h.root, remote: { host: 'h' } } as never]);
    h.ptys.sessions.set('t-remote', sessionFixture({ id: 't-remote', projectId: 'p1', remoteTmuxId: 'tm' }));
    vi.spyOn(h.ptys, 'killRemoteTmux').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await c.terminateSession('t-remote');
    await c.terminateSession('t-remote');
    remoteSpy.mockRestore();
  });

  describe('terminateSession keepResumable', () => {
    const putCap = (c: any, id: string, over: Record<string, unknown> = {}, projectId = project.id) => c.restoreCapabilities.put({
      id, request: { projectId, cols: 80, rows: 24, profile: 'codex', ...over }, sessionId: `${id}-s`, sessionProfile: 'codex', sessionTitle: 'T', createdAt: Date.now()
    });

    it('returns false and leaves the entry live-looking when the remote tmux kill fails', async () => {
      const c = ctx();
      putCap(c, 'keepR');
      const remoteSpy = vi.spyOn(store, 'listProjects').mockReturnValue([{ id: project.id, name: 'R', path: h.root, remote: { host: 'h' } } as never]);
      h.ptys.sessions.set('keepR-s', sessionFixture({ id: 'keepR-s', projectId: project.id, remoteTmuxId: 'tm' }));
      const closeSpy = vi.fn(() => true);
      h.ptys.closeExpected = closeSpy;
      vi.spyOn(h.ptys, 'killRemoteTmux').mockResolvedValueOnce(false);
      expect(await c.terminateSession('keepR-s', true, { keepResumable: true })).toBe(false);
      expect(closeSpy).not.toHaveBeenCalled();
      const entry = c.restoreCapabilities.findSession('keepR-s');
      expect(entry).toBeTruthy();
      expect(entry.exitedAt).toBeUndefined();
      remoteSpy.mockRestore();
      delete h.ptys.closeExpected;
    });

    it('keeps an ordinary entry, marks it exited, kills tmux and closes the session', async () => {
      const c = ctx();
      putCap(c, 'keep1');
      h.ptys.sessions.set('keep1-s', sessionFixture({ id: 'keep1-s', projectId: project.id }));
      const closeSpy = vi.fn(() => true);
      h.ptys.closeExpected = closeSpy;
      const tmux = await import('@zana-ai/zcc-host-daemon/tmux');
      const killSpy = vi.spyOn(tmux, 'killLocalTmuxSession').mockResolvedValue(undefined as never);
      expect(await c.terminateSession('keep1-s', true, { keepResumable: true })).toBe(true);
      expect(closeSpy).toHaveBeenCalledWith('keep1-s');
      expect(killSpy).toHaveBeenCalledWith('keep1-s');
      killSpy.mockRestore();
      delete h.ptys.closeExpected;
      const entry = c.restoreCapabilities.get('keep1');
      expect(entry).toBeDefined();
      expect(entry.exitedAt).toEqual(expect.any(Number));
    });

    it('keeps and marks exited when no live pty session exists', async () => {
      const c = ctx();
      putCap(c, 'keep-nopty');
      expect(await c.terminateSession('keep-nopty-s', true, { keepResumable: true })).toBe(true);
      expect(c.restoreCapabilities.get('keep-nopty').exitedAt).toEqual(expect.any(Number));
    });

    it('removes a Squad worker seat entry even when keepResumable is requested', async () => {
      const c = ctx();
      putCap(c, 'seat', { cohort: { executionId: 'e1', role: 'worker', slotId: 's', cohortId: 'c', teamId: 't', teamName: 'T' } });
      h.ptys.sessions.set('seat-s', sessionFixture({ id: 'seat-s', projectId: project.id }));
      await c.terminateSession('seat-s', true, { keepResumable: true });
      expect(c.restoreCapabilities.get('seat')).toBeUndefined();
    });

    it('does not throw when there is no ledger entry', async () => {
      const c = ctx();
      h.ptys.sessions.set('no-entry', sessionFixture({ id: 'no-entry', projectId: project.id }));
      h.ptys.closeExpected = () => true;
      await expect(c.terminateSession('no-entry', true, { keepResumable: true })).resolves.toBe(true);
      delete h.ptys.closeExpected;
      await expect(c.terminateSession('no-entry-2', true, { keepResumable: true })).resolves.toBe(true);
    });

    it('removes the entry when keepResumable is absent or false', async () => {
      const c = ctx();
      putCap(c, 'rm-a');
      putCap(c, 'rm-b');
      await c.terminateSession('rm-a-s');
      await c.terminateSession('rm-b-s', true, { keepResumable: false });
      expect(c.restoreCapabilities.get('rm-a')).toBeUndefined();
      expect(c.restoreCapabilities.get('rm-b')).toBeUndefined();
    });

    it('trims the oldest exited entries of one Project beyond the cap and leaves others alone', async () => {
      const c = ctx();
      const cap = 50;
      for (let i = 0; i < cap + 1; i++) {
        putCap(c, `cap-${i}`, {}, 'cap-proj');
        c.restoreCapabilities.markExited(`cap-${i}-s`, 1000 + i, { kept: true });
      }
      for (let i = 0; i < 3; i++) {
        putCap(c, `oth-${i}`, {}, 'other-proj');
        c.restoreCapabilities.markExited(`oth-${i}-s`, 1 + i, { kept: true });
      }
      putCap(c, 'cap-new', {}, 'cap-proj');
      await c.terminateSession('cap-new-s', true, { keepResumable: true });
      // 52 exited for cap-proj; the two oldest go.
      expect(c.restoreCapabilities.get('cap-0')).toBeUndefined();
      expect(c.restoreCapabilities.get('cap-1')).toBeUndefined();
      expect(c.restoreCapabilities.get('cap-2')).toBeDefined();
      expect(c.restoreCapabilities.get('cap-new')).toBeDefined();
      const left = c.restoreCapabilities.list().filter((e: any) => e.request.projectId === 'cap-proj' && e.exitedAt != null);
      expect(left).toHaveLength(cap);
      expect(c.restoreCapabilities.list().filter((e: any) => e.request.projectId === 'other-proj')).toHaveLength(3);
    });
  });

  it('handles pty data for non-worker, worker and screen-scan sessions', async () => {
    vi.useFakeTimers();
    try {
      h.ptys.sessions.set('d-shell', sessionFixture({ id: 'd-shell' }));
      h.ptys.emit('data', 'd-shell', 'out');
      h.ptys.emit('data', 'd-shell', 'out');
      h.ptys.sessions.set('d-worker', sessionFixture({ id: 'd-worker', cohort: { executionId: 'e-none', role: 'worker', slotId: 'sl', cohortId: 'c', teamId: 't', teamName: 'T' } }));
      h.ptys.emit('data', 'd-worker', 'out');
      h.ptys.sessions.set('d-oc', sessionFixture({ id: 'd-oc', profile: 'opencode' }));
      h.ptys.emit('data', 'd-oc', 'Permission required');
      h.ptys.emit('data', 'ghost', 'x');
      await vi.advanceTimersByTimeAsync(3000);
      h.ptys.sessions.set('d-oc2', sessionFixture({ id: 'd-oc2', profile: 'opencode' }));
      h.ptys.emit('data', 'd-oc2', 'Permission required');
      h.ptys.sessions.delete('d-oc2');
      await vi.advanceTimersByTimeAsync(3000);
    } finally { vi.useRealTimers(); }
  });

  it('refreshes restore capabilities and tears down session state on pty exit', async () => {
    const c = ctx();
    const put = (id: string, request: Record<string, unknown>) => c.restoreCapabilities.put({
      id, request: { projectId: project.id, cols: 80, rows: 24, ...request }, sessionId: `${id}-s`, sessionProfile: 'codex', sessionTitle: 'T', createdAt: Date.now()
    });
    put('cap-codex', { profile: 'codex', extraArgs: ['--x'] });
    put('cap-shell', { profile: 'shell' });
    const exit = async (session: Record<string, unknown>, code = 0, signal?: number | null, reason?: string | null) => {
      h.ptys.sessions.set(session.id as string, session);
      h.ptys.emit('exit', session.id, code, signal, reason);
      await settle();
    };
    await exit(sessionFixture({ id: 'cap-codex-s', profile: 'codex', status: 'exited', restoreCapabilityId: 'cap-codex', codexSessionId: 'uuid-1', remoteTmuxId: 'tm1' }));
    expect(c.restoreCapabilities.get('cap-codex').request).toMatchObject({ profile: 'codex-resume', resumeSessionId: 'uuid-1' });
    await exit(sessionFixture({ id: 'cap-shell-s', profile: 'shell', status: 'running', restoreCapabilityId: 'cap-shell' }), 1, 9, 'killed');
    expect(c.restoreCapabilities.get('cap-shell').request.profile).toBe('shell');
    await exit(sessionFixture({ id: 'cap-missing-s', status: 'exited', restoreCapabilityId: 'does-not-exist' }));
    await exit(sessionFixture({ id: 'cap-none-s', status: 'exited' }));
    await exit(sessionFixture({ id: 'w-exit', status: 'exited', cohort: { executionId: 'e-w', role: 'worker', slotId: 'sl', cohortId: 'c1', teamId: 't', teamName: 'T' } }));
    await exit(sessionFixture({ id: 'o-exit', status: 'exited', cohort: { executionId: 'e-o', role: 'orchestrator', slotId: 'sl', cohortId: 'c2', teamId: 't', teamName: 'T' } }));
    h.ptys.emit('exit', 'never-seen', 0);
    await settle();
  });

  describe('CLI-friendly mode keeps agents that finish by themselves (#853)', () => {
    const putKept = (c: any, id: string, resume?: string, projectId = project.id) => c.restoreCapabilities.put({
      id, request: { projectId, cols: 80, rows: 24, profile: 'codex', resumeSessionId: resume }, sessionId: `${id}-s`, sessionProfile: 'codex', sessionTitle: 'T', createdAt: Date.now()
    });
    const exitSession = async (id: string, capId: string, extra: Record<string, unknown> = {}) => {
      h.ptys.sessions.set(id, sessionFixture({ id, projectId: project.id, profile: 'codex', status: 'exited', restoreCapabilityId: capId, ...extra }));
      h.ptys.emit('exit', id, 0);
      await settle();
    };

    it('marks a finished agent kept when the mode is on', async () => {
      const c = ctx();
      const real = store.getConfig.bind(store);
      const spy = vi.spyOn(store, 'getConfig').mockImplementation(() => ({ ...real(), cliFriendlyModeEnabled: true }));
      try {
        putKept(c, 'nat-on');
        await exitSession('nat-on-s', 'nat-on');
        expect(c.restoreCapabilities.get('nat-on')).toMatchObject({ kept: true, exitedAt: expect.any(Number) });
      } finally { spy.mockRestore(); }
    });

    it('does not keep it when the mode is off, nor a Squad worker seat', async () => {
      const c = ctx();
      putKept(c, 'nat-off');
      await exitSession('nat-off-s', 'nat-off');
      expect(c.restoreCapabilities.get('nat-off').kept).toBeUndefined();
      const real = store.getConfig.bind(store);
      const spy = vi.spyOn(store, 'getConfig').mockImplementation(() => ({ ...real(), cliFriendlyModeEnabled: true }));
      try {
        c.restoreCapabilities.put({
          id: 'nat-seat', request: { projectId: project.id, cols: 80, rows: 24, profile: 'codex', cohort: { executionId: 'e1', role: 'worker', slotId: 's', cohortId: 'c', teamId: 't', teamName: 'T' } },
          sessionId: 'nat-seat-s', sessionProfile: 'codex', sessionTitle: 'T', createdAt: Date.now()
        });
        await exitSession('nat-seat-s', 'nat-seat');
        expect(c.restoreCapabilities.get('nat-seat').kept).toBeUndefined();
      } finally { spy.mockRestore(); }
    });

    it('leaves one Done card per conversation when a resumed agent is kept again', async () => {
      const c = ctx();
      const real = store.getConfig.bind(store);
      const spy = vi.spyOn(store, 'getConfig').mockImplementation(() => ({ ...real(), cliFriendlyModeEnabled: true }));
      try {
        putKept(c, 'dd-old', 'conv-1');
        c.restoreCapabilities.markExited('dd-old-s', 1, { kept: true });
        putKept(c, 'dd-other', 'conv-2');
        c.restoreCapabilities.markExited('dd-other-s', 1, { kept: true });
        putKept(c, 'dd-none-a');
        c.restoreCapabilities.markExited('dd-none-a-s', 1, { kept: true });
        putKept(c, 'dd-none-b');
        putKept(c, 'dd-new', 'conv-1');
        await exitSession('dd-new-s', 'dd-new', { codexSessionId: 'conv-1' });
        await exitSession('dd-none-b-s', 'dd-none-b');
        expect(c.restoreCapabilities.get('dd-old')).toBeUndefined();
        expect(c.restoreCapabilities.get('dd-new')).toBeDefined();
        expect(c.restoreCapabilities.get('dd-other')).toBeDefined();
        expect(c.restoreCapabilities.get('dd-none-a')).toBeDefined();
        expect(c.restoreCapabilities.get('dd-none-b')).toBeDefined();
      } finally { spy.mockRestore(); }
    });
  });

  it('closes remaining cohort members when a non-execution orchestrator exits', async () => {
    const cohort = { cohortId: 'c-cascade', teamId: 't', teamName: 'Cascade', slotId: 's' };
    h.ptys.sessions.set('casc-member', sessionFixture({ id: 'casc-member', cohort: { ...cohort, role: 'worker' } }));
    h.ptys.sessions.set('casc-exited', sessionFixture({ id: 'casc-exited', status: 'exited', cohort: { ...cohort, role: 'worker' } }));
    h.ptys.sessions.set('casc-orch', sessionFixture({ id: 'casc-orch', status: 'exited', cohort: { ...cohort, role: 'orchestrator' } }));
    h.ptys.emit('exit', 'casc-orch', 0);
    await settle();
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('closed 1 member(s)'));
  });

  it('drives execution-service wiring callbacks', async () => {
    const o = h.squadOpts;
    const c = ctx();
    vi.spyOn(c.teams, 'list').mockReturnValue([{ id: 't1', routingEnforced: true, slots: [{ personaId: 'pa' }, { personaId: 'pb' }, { personaId: 'pc' }], orchestratorPersonaId: 'po' }]);
    vi.spyOn(c.personas, 'list').mockReturnValue([
      { id: 'pa', name: 'A', baseProfile: 'claude', model: 'sonnet' },
      { id: 'pb', name: 'B', baseProfile: 'opencode', model: 'prov/model-b' },
      { id: 'pc', name: 'C', baseProfile: 'cursor', model: 'cm' },
      { id: 'po', name: 'O', baseProfile: 'shell' }
    ]);
    const openCode = registry.providerFor('opencode' as never) as any;
    const cursor = registry.providerFor('cursor' as never) as any;
    openCode.discoverModelTargets = vi.fn().mockResolvedValue(['prov/model-b']);
    cursor.discoverModelTargets = vi.fn().mockRejectedValue(new Error('cursor down'));
    const request = {
      teamId: 't1', workUnits: [], slots: [{ initialTask: 'a' }, { initialTask: 'b' }], coordinationMode: 'durable',
      policy: { maxLaunches: 50 }, sourceBundle: { sources: [{ byteSize: 5 }, { byteSize: 7 }] },
      resolvedModels: [{ slotId: 's1', personaId: 'pa', provider: 'claude', model: 'sonnet', level: 'high' }, { slotId: 's2', provider: 'x', model: 'y' }]
    };
    const admission = await o.admissionInput(project.id, request);
    expect(admission).toMatchObject({ slotCount: 2, maxSlots: 32, sourceBytes: 12 });
    expect(admission.slotRoutes).toHaveLength(2);
    // Per-slot admission: the slot with no level is exempt from the level check only; the known-level slot keeps it.
    expect(admission.enforceRouting).toBe(true);
    expect(admission.levelExemptSlotIds).toEqual(['s2']);
    // No worker slot has a known level: level enforcement degrades to advisory, with nothing to exempt.
    const unknownOnly = await o.admissionInput(project.id, { ...request, resolvedModels: [{ slotId: 's2', provider: 'x', model: 'y' }] });
    expect(unknownOnly.enforceRouting).toBe(false);
    expect(unknownOnly.levelExemptSlotIds).toBeUndefined();
    const leveled = await o.admissionInput(project.id, { ...request, resolvedModels: [{ slotId: 's1', personaId: 'pa', provider: 'claude', model: 'sonnet', level: 'high' }] });
    expect(leveled.enforceRouting).toBe(true);
    expect(leveled.levelExemptSlotIds).toBeUndefined();
    const enforcedTeams = vi.mocked(c.teams.list).getMockImplementation()!;
    vi.mocked(c.teams.list).mockReturnValue([{ id: 't1', routingEnforced: false, slots: [{ personaId: 'pa' }], orchestratorPersonaId: 'po' }]);
    expect((await o.admissionInput(project.id, { ...request, resolvedModels: [{ slotId: 's1', personaId: 'pa', provider: 'claude', model: 'sonnet', level: 'high' }] })).enforceRouting).toBe(false);
    vi.mocked(c.teams.list).mockImplementation(enforcedTeams);
    const missing = await o.admissionInput('no-project', { teamId: 'ghost', workUnits: [], slots: [] });
    expect(missing.slotRoutes).toEqual([]);
    expect(missing.slotCount).toBe(0);
    expect(await o.getTeamLaunch('nobody', 'lr')).toBeUndefined();
    expect(await o.cancelTeamLaunch('nobody', 'lr')).toMatchObject({ ok: false });
    o.revokeTeamAuthorizations(['unknown-auth']);
    expect(o.isRegisteredProject(project.id)).toBe(true);
    expect(o.isRegisteredProject('zzz')).toBe(false);
    h.ptys.sessions.set('owner-live', sessionFixture({ id: 'owner-live', projectId: project.id }));
    expect(o.hasLivePredecessor(project.id, ['owner-live'])).toBe(true);
    expect(o.hasLivePredecessor(project.id, ['other'])).toBe(false);
    expect(o.mayResumeRetainedWorktree('exec-free')).toBe(true);
    expect(() => o.cacheResumeToken(project.id, 'exec-tok', 'tok', Date.now() + 1000)).toThrow(/Encryption/);
    o.clearResumeToken(project.id, 'exec-tok');
    expect(o.preflightWorkflow('missing-team', {})).toMatchObject({ ok: false, code: 'INVALID_WORKFLOW_PROFILE' });
    expect(() => o.preflightWorkflow('t1', {})).not.toThrow();
    const routingRecord = {
      id: 'routing-test', teamId: 't1', resolvedModels: [],
      authorizationContext: { slots: [] }
    };
    // Startup dispatch can precede authorization. This must not memoize advisory
    // routing, or the later complete roster would never enforce.
    expect(o.routingEnforcementEnabled(routingRecord)).toBe(false);
    expect(o.routingEnforcementRequested(routingRecord)).toBe(true);
    routingRecord.authorizationContext.slots = [
      { slotId: 'orchestrator:po' }, { slotId: 'worker-1' }
    ];
    routingRecord.resolvedModels = [{ slotId: 'worker-1', provider: 'test', model: 'model', level: 'medium' }];
    expect(o.routingEnforcementEnabled(routingRecord)).toBe(true);
    // Legacy runs: a policy recorded without the per-requirement flags is read like no policy (old derivation from the live Squad).
    expect(o.routingEnforcementEnabled({ ...routingRecord, routingPolicy: { version: 1, hardRequirements: true } })).toBe(true);
    expect(o.routingEnforcementRequested({ ...routingRecord, routingPolicy: { version: 1, hardRequirements: true } })).toBe(true);
    // A recorded flag wins over the live Squad.
    expect(o.routingEnforcementEnabled({ ...routingRecord, routingPolicy: { version: 1, hardRequirements: true, requested: false, levelEnforced: false } })).toBe(false);
    await o.onTerminal({ id: 'routing-test' });
    routingRecord.resolvedModels = [];
    expect(o.routingEnforcementEnabled(routingRecord)).toBe(false);
    expect(o.routingEnforcementRequested(routingRecord)).toBe(true);
    // The launch records the gate result; dispatch then reads it, not the live Squad.
    const policy = o.resolveRoutingPolicy(project.id, { teamId: 't1', slots: [{ initialTask: 'a' }] },
      [{ slotId: '0:pa:0', level: 'medium' }]);
    // Team t1 expands to pa, pb, pc workers: pb and pc have no known level.
    expect(policy).toEqual({ version: 1, hardRequirements: true, requested: true, levelEnforced: true, degradedSlots: [{ slotId: '1:pb:0', why: 'level-unknown' }, { slotId: '2:pc:0', why: 'level-unknown' }] });
    const recorded = { ...routingRecord, routingPolicy: policy };
    expect(o.routingEnforcementEnabled(recorded)).toBe(true);
    expect(o.routingEnforcementRequested(recorded)).toBe(true);
    const liveTeams = vi.mocked(c.teams.list).getMockImplementation()!;
    vi.mocked(c.teams.list).mockReturnValue([{ id: 't1', routingEnforced: false, slots: [{ personaId: 'pa' }], orchestratorPersonaId: 'po' }]);
    expect(o.routingEnforcementEnabled(recorded)).toBe(true);
    expect(o.routingEnforcementRequested(recorded)).toBe(true);
    expect(o.resolveRoutingPolicy(project.id, { teamId: 't1', slots: [{ initialTask: 'a' }] }, [{ slotId: '0:pa:0', level: 'medium' }]))
      .toEqual({ version: 1, hardRequirements: true, requested: false, levelEnforced: false });
    vi.mocked(c.teams.list).mockImplementation(liveTeams);
    expect(typeof o.claimRecoveryObserveEnabled()).toBe('boolean');
    expect(typeof o.claimRecoveryEnforceEnabled()).toBe('boolean');
    expect(typeof o.planStartupGraceMs()).toBe('number');
    await expect(o.isPlanCorrectionOpen('no-such-execution')).resolves.toBe(false);
    expect(typeof o.routeFitObserveEnabled()).toBe('boolean');
    const tryIt = (fn: () => unknown) => { try { return fn(); } catch { return undefined; } };
    tryIt(() => o.getAgentState('owner-live'));
    tryIt(() => o.getWorkerLiveness('owner-live'));
    tryIt(() => o.closeWorkerSession('owner-live'));
    expect(o.stallFirstDispatch).toBeUndefined();
    expect(o.now()).toBeGreaterThan(0);
    await Promise.resolve(tryIt(() => o.readSessionStats('absent'))).catch(() => undefined);
    await Promise.resolve(tryIt(() => o.readSessionStats('owner-live', {}))).catch(() => undefined);
    tryIt(() => o.deliverToWorker('owner-live', 'text'));
    tryIt(() => o.replyToSession('owner-live', 'text'));
    expect(typeof o.prepareSquadWorktree).toBe('function');
    expect(typeof o.onTerminal).toBe('function');
    expect(typeof o.resolveExactNativeRecoverySnapshots).toBe('function');
    await Promise.resolve(tryIt(() => o.authorizePlanRegistration({ id: 'x' }, []))).catch(() => undefined);
    // Submitter present: tier-fit advisory is evaluated; it never throws out of registration authorization.
    await Promise.resolve(tryIt(() => o.authorizePlanRegistration({ id: 'x', resolvedModels: [] }, [], { slotId: 'w' }))).catch(() => undefined);
    // Tier-fit is advisory: it logs a warning, never throws, and is silent without route facts or findings.
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const planUnit = { id: 'u1', title: 'U', task: 't', dependencies: [], routing: { version: 1, minimumLevel: 'extra-high' } } as never;
    host.logPlanTierFit('x', [planUnit], undefined);
    host.logPlanTierFit('x', [planUnit], [{ slotId: 'w', personaId: 'p', level: 'extra-high' }] as never);
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining('plan tier fit'));
    host.logPlanTierFit('x', [planUnit], [{ slotId: 'w', personaId: 'p', level: 'low' }] as never);
    expect(info).toHaveBeenCalledWith(expect.stringContaining('plan tier fit: execution x: under-tiered'));
    info.mockClear();
    // A snapshot without a personaId is tolerated (treated as empty), still reported.
    host.logPlanTierFit('y', [planUnit], [{ slotId: 'w', level: 'low' }] as never);
    expect(info).toHaveBeenCalledWith(expect.stringContaining('plan tier fit: execution y'));
    info.mockRestore();
    vi.mocked(c.teams.list).mockRestore();
    vi.mocked(c.personas.list).mockRestore();
  });

  it('forwards the retain option from the exported cancel wrapper and the execution deps to the lifecycle store', async () => {
    const seen: unknown[] = [];
    h.lifecycleOverride.cancelTeamLaunch = async (_c: string, _id: string, opts?: unknown) => {
      seen.push(opts);
      return { ok: true, canceledSessionIds: [], pendingSessionIds: [], lifecycleState: 'cancelled' };
    };
    await host.cancelTeamLaunch('c', 'ok', { retainOrchestrator: true });
    await host.cancelTeamLaunch('c', 'ok');
    expect(seen).toEqual([{ retainOrchestrator: true }, undefined]);
  });

  it('reports team launch lifecycle results through the exported wrappers', async () => {
    h.lifecycleOverride.cancelTeamLaunch = async (_c: string, id: string) => id === 'ok'
      ? { ok: true, canceledSessionIds: ['a'], pendingSessionIds: [], lifecycleState: 'cancelled' }
      : { ok: false, code: 'NOT_FOUND' };
    h.lifecycleOverride.getTeamLaunch = async (_c: string, id: string) => id === 'ok'
      ? { ok: true, record: { id: 'rec' } }
      : { ok: false, code: 'NOT_FOUND' };
    expect(await host.cancelTeamLaunch(' ', 'x')).toMatchObject({ ok: false, code: 'INVALID' });
    expect(await host.cancelTeamLaunch('c', 'ok')).toMatchObject({ ok: true, value: { canceledSessionIds: ['a'] } });
    expect(await host.cancelTeamLaunch('c', 'bad')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await host.getTeamLaunch('c', 'ok')).toEqual({ ok: true, value: { id: 'rec' } });
    expect(await host.getTeamLaunch('c', 'bad')).toMatchObject({ ok: false });
    expect(await h.squadOpts.getTeamLaunch('c', 'ok')).toEqual({ id: 'rec' });
    expect(await h.squadOpts.cancelTeamLaunch('c', 'ok')).toMatchObject({ ok: true });
    h.lifecycleOverride = {};
  });

  it('checks Modern team models against the ACP runtime and snapshots canonical providers', async () => {
    const c = ctx();
    const o = h.squadOpts;
    vi.spyOn(c.teams, 'list').mockReturnValue([{ id: 'tm', transport: 'MODERN', slots: [{ personaId: 'ma' }, { personaId: 'mb' }], orchestratorPersonaId: 'mo' }]);
    vi.spyOn(c.personas, 'list').mockReturnValue([
      { id: 'ma', name: 'A', baseProfile: 'claude', model: 'sonnet' },
      { id: 'mb', name: 'B', baseProfile: 'opencode', model: 'prov/model-b' },
      { id: 'mo', name: 'O', baseProfile: 'claude' }
    ]);
    const preflight = vi.fn(async () => ({ ready: true, providers: [] }));
    h.runtimeOverride.preflightSquadRuntime = preflight;
    try {
      const request = { teamId: 'tm', workUnits: [], slots: [{ initialTask: 'a' }, { initialTask: 'b' }], coordinationMode: 'durable' };
      const ready = await o.admissionInput(project.id, request);
      expect(preflight).toHaveBeenCalled();
      const [checked] = preflight.mock.calls.at(-1)! as unknown as [{ projectId: string; providerIds: string[]; selections: unknown[] }];
      expect(checked.projectId).toBe(project.id);
      // ACP ids, never CLI harness families: CLI inventories cannot attest ACP model ids.
      expect(checked.providerIds).toContain('claude-code');
      expect(checked.providerIds).not.toContain('claude');
      expect(JSON.stringify(ready)).toContain('available');
      preflight.mockResolvedValue({ ready: false, providers: [] });
      expect(JSON.stringify(await o.admissionInput(project.id, request))).toContain('unavailable');

      const snapshots = await o.resolveTeamModelSnapshots(project.id, { teamId: 'tm', slots: [{ initialTask: 'a' }, { initialTask: 'b' }, { initialTask: 'o' }] });
      expect(snapshots.map((snapshot: { provider: string }) => snapshot.provider)).toEqual(['claude-code', 'acp-opencode', 'claude-code']);
    } finally {
      vi.mocked(c.teams.list).mockRestore();
      vi.mocked(c.personas.list).mockRestore();
      h.runtimeOverride = {};
    }
  });

  it('stamps skillAllowlist on resolved model snapshots only for restricted slots', async () => {
    const c = ctx();
    vi.spyOn(c.teams, 'list').mockReturnValue([{ id: 'tm', transport: 'MODERN', slots: [{ personaId: 'ma' }, { personaId: 'mb' }], orchestratorPersonaId: 'mo' }]);
    vi.spyOn(c.personas, 'list').mockReturnValue([
      { id: 'ma', name: 'A', baseProfile: 'claude', model: 'sonnet', skills: ['review'] },
      { id: 'mb', name: 'B', baseProfile: 'claude', model: 'sonnet' },
      { id: 'mo', name: 'O', baseProfile: 'claude' }
    ]);
    try {
      const snapshots = await h.squadOpts.resolveTeamModelSnapshots(project.id, { teamId: 'tm', slots: [{ initialTask: 'a' }, { initialTask: 'b' }, { initialTask: 'o' }] });
      expect(snapshots[0].skillAllowlist).toEqual(expect.arrayContaining(['review']));
      expect(snapshots[1]).not.toHaveProperty('skillAllowlist');
    } finally {
      vi.mocked(c.teams.list).mockRestore();
      vi.mocked(c.personas.list).mockRestore();
    }
  });

  describe('Grok Build engine model resolution (#1180)', () => {
    const grokTeam = () => {
      const c = ctx();
      vi.spyOn(c.teams, 'list').mockReturnValue([{ id: 'tm', transport: 'MODERN', slots: [{ personaId: 'ca' }], orchestratorPersonaId: 'mo' }]);
      vi.spyOn(c.personas, 'list').mockReturnValue([
        { id: 'ca', name: 'C', baseProfile: 'cursor', harnessRouting: { schemaVersion: 1, byAdapter: { cursor: { modelTargetId: 'grok-4' } } } },
        { id: 'mo', name: 'O', baseProfile: 'claude' }
      ]);
      const cursor = registry.providerFor('cursor' as never) as any;
      const listing = vi.spyOn(cursor, 'discoverEngineModelTargets').mockResolvedValue(['grok-4', 'grok-3']);
      const versions = registry.HARNESS_REGISTRATIONS.map((registration: any) => registration.descriptor?.id ?? registration.id).filter(Boolean);
      for (const id of new Set<string>([cursor.adapter.descriptor.id, ...versions])) h.installedVersions[id] = 'grok-engine:1.2.3';
      return { c, listing };
    };
    const restore = (c: any) => {
      vi.mocked(c.teams.list).mockRestore();
      vi.mocked(c.personas.list).mockRestore();
      h.installedVersions = {};
    };
    const slots = [{ initialTask: 'a' }, { initialTask: 'o' }];

    it('snapshots an offered model, reading the engine listing from this host', async () => {
      const { c, listing } = grokTeam();
      try {
        const snapshots = await h.squadOpts.resolveTeamModelSnapshots(project.id, { teamId: 'tm', slots });
        expect(snapshots[0]).toMatchObject({ model: 'grok-4' });
        expect(listing).toHaveBeenCalled();
      } finally { restore(c); }
    });

    it('snapshots a CLI-transport Team through the live-scoped provider on the same engine listing', async () => {
      const { c, listing } = grokTeam();
      vi.mocked(c.teams.list).mockReturnValue([{ id: 'tm', transport: 'CLI', slots: [{ personaId: 'ca' }], orchestratorPersonaId: 'mo' }]);
      // An earlier test leaves a failing live listing on the shared provider; this one needs the live view to resolve.
      const cursor = registry.providerFor('cursor' as never) as any;
      const priorDiscover = cursor.discoverModelTargets;
      cursor.discoverModelTargets = vi.fn().mockResolvedValue(['grok-4']);
      try {
        const snapshots = await h.squadOpts.resolveTeamModelSnapshots(project.id, { teamId: 'tm', slots });
        expect(snapshots[0]).toMatchObject({ model: 'grok-4' });
        expect(listing).toHaveBeenCalled();
      } finally { cursor.discoverModelTargets = priorDiscover; restore(c); }
    });

    it('refuses a model the installed Grok Build engine does not offer, naming what it does', async () => {
      const { c, listing } = grokTeam();
      listing.mockResolvedValue(['grok-3']);
      try {
        await expect(h.squadOpts.resolveTeamModelSnapshots(project.id, { teamId: 'tm', slots }))
          .rejects.toThrow(/does not offer model grok-4.*grok-3/);
      } finally { restore(c); }
    });

    it('resolves admission models for an unregistered project on the default profile and working directory', async () => {
      const { c } = grokTeam();
      h.runtimeOverride.preflightSquadRuntime = vi.fn(async () => ({ ready: true, providers: [] }));
      try {
        const result = await h.squadOpts.admissionInput('no-such-project', { teamId: 'tm', workUnits: [], slots, coordinationMode: 'durable' });
        expect(result).toMatchObject({ slotCount: 2, requiredProviders: ['claude'] });
      } finally { restore(c); h.runtimeOverride = {}; }
    });

    it('forwards force from the Team stop operation to the execution service', async () => {
      const execution = (await h.squadOpts.store.claim({
        callerPrincipalId: 'force-owner', projectId: project.id, teamId: 'tm', jobTitle: 'Work', requestDigest: 'digest-force',
        launchRequestId: 'force-launch', resolvedModels: [], request: { version: 1, slots: [{ initialTask: 'Work' }], resolvedModels: [] }
      })).record as { id: string };
      const forced = await h.controlPlaneDeps.teamOps.stop(execution.id, undefined, 'force-owner', { force: true });
      const plain = await h.controlPlaneDeps.teamOps.stop(execution.id, undefined, 'force-owner');
      expect(forced).toBeDefined();
      expect(plain).toBeDefined();
      expect((forced as { code?: string }).code).not.toBe('NOT_FOUND');
    });
  });

  it('fences Modern execution bindings and route identities to the exact live member generation', async () => {
    const deps = h.mcpDeps;
    const modern = { executionId: 'e-modern', slotId: '0:w1:0', role: 'worker', authorizationId: 'auth-modern', generation: 3 };
    h.lifecycleOverride.resolveModernBinding = async (sessionId: string, projectId: string) =>
      sessionId === 'modern-1' && projectId === 'p1' ? modern : undefined;
    const live = vi.fn(async () => true);
    h.runtimeOverride.isSquadMemberLive = live;
    const findBinding = vi.spyOn(h.lifecycleStore, 'findModernWorkerBinding');
    try {
      const expected = { executionId: 'e-modern', projectId: 'p1', slotId: '0:w1:0', role: 'worker', principalId: 'modern-1',
        authorizationId: 'auth-modern', memberFence: { bindingId: 'modern-1', generation: 3 } };
      expect(await deps.resolveExecutionCohortBinding('modern-1', 'p1')).toEqual(expected);
      expect(await deps.resolveExecutionCohortBinding('modern-1', 'p1', { bindingId: 'modern-1', generation: 3 })).toEqual(expected);
      // A stale generation or another member's fence never resolves the binding.
      expect(await deps.resolveExecutionCohortBinding('modern-1', 'p1', { bindingId: 'modern-1', generation: 2 })).toBeUndefined();
      expect(await deps.resolveExecutionCohortBinding('modern-1', 'p1', { bindingId: 'modern-2', generation: 3 })).toBeUndefined();
      expect(await deps.resolveExecutionCohortBinding('modern-1', 'p2')).toBeUndefined();
      expect(await deps.resolveExecutionCohortBinding('nobody', 'p1')).toBeUndefined();

      // An exited PTY in the same project falls through to the Modern lookup instead of authorizing.
      h.ptys.sessions.set('pty-exited', sessionFixture({ id: 'pty-exited', status: 'exited',
        cohort: { executionId: 'e-pty', slotId: 's', role: 'worker' } }));
      expect(await deps.resolveExecutionCohortBinding('pty-exited', 'p1')).toBeUndefined();
      expect(await deps.validateExecutionRouteIdentity('pty-exited', 'p1')).toBe(false);

      expect(await deps.validateExecutionRouteIdentity('modern-1', 'p1')).toBe(true);
      expect(live).toHaveBeenCalledWith('modern-1', 'p1', 3);
      live.mockResolvedValueOnce(false);
      expect(await deps.validateExecutionRouteIdentity('modern-1', 'p1')).toBe(false);
      live.mockClear();
      expect(await deps.validateExecutionRouteIdentity('nobody', 'p1')).toBe(false);
      expect(live).not.toHaveBeenCalled();

      // A Modern member is never a launch owner, even if it otherwise looks live.
      findBinding.mockResolvedValueOnce({ generation: 3 } as never);
      expect(await deps.validateLaunchRouteIdentity('modern-1', 'p1')).toBe(false);
    } finally {
      h.ptys.sessions.delete('pty-exited');
      findBinding.mockRestore();
      h.lifecycleOverride = {};
      h.runtimeOverride = {};
    }
  });

  it('retainParkedWorker holds only a bound Modern member of the same execution, passing the host generation and 0 for a release', async () => {
    const retain = vi.fn(async () => true);
    h.runtimeOverride.retainSquadMember = retain;
    const find = vi.fn(async (sessionId: string) => sessionId === 'modern-1'
      ? { generation: 4, worker: { modernContext: { executionId: 'e-1' } } }
      : sessionId === 'other-exec' ? { generation: 4, worker: { modernContext: { executionId: 'e-2' } } } : undefined);
    const findSpy = vi.spyOn(h.lifecycleStore, 'findModernWorkerBinding').mockImplementation(find as never);
    try {
      const record = { id: 'e-1', projectId: 'p1' } as never;
      await h.squadOpts.retainParkedWorker(record, 'modern-1', 123_456);
      expect(retain).toHaveBeenLastCalledWith({ bindingId: 'modern-1', generation: 4, projectId: 'p1', retainUntilMs: 123_456 });
      await h.squadOpts.retainParkedWorker(record, 'modern-1', null);
      expect(retain).toHaveBeenLastCalledWith({ bindingId: 'modern-1', generation: 4, projectId: 'p1', retainUntilMs: 0 });
      retain.mockClear();
      await h.squadOpts.retainParkedWorker(record, 'pty-worker', 5); // CLI/PTY worker: no Modern binding
      await h.squadOpts.retainParkedWorker(record, 'other-exec', 5); // another execution's member
      expect(retain).not.toHaveBeenCalled();
    } finally {
      findSpy.mockRestore();
      h.runtimeOverride = {};
    }
  });

  it('replyToSession treats an uncertain Modern receipt as delivered and a rejected one as not', async () => {
    const deliver = vi.fn(async () => ({ state: 'uncertain' }));
    h.runtimeOverride.deliverSquadMember = deliver;
    const listSpy = vi.spyOn(h.lifecycleStore, 'list').mockResolvedValue([{ state: 'active', workers: [{ transport: 'MODERN', threadId: 'modern-1', bindingState: 'BOUND',
      process: 'running', capacityReleased: false, projectId: 'p1', generation: 2 }] }] as never);
    try {
      expect(await h.squadOpts.replyToSession('modern-1', 'hello')).toBe(true);
      deliver.mockResolvedValueOnce({ state: 'rejected' });
      expect(await h.squadOpts.replyToSession('modern-1', 'hello')).toBe(false);
      expect(await h.squadOpts.replyToSession('unbound', 'hello')).toBe(false);
    } finally {
      listSpy.mockRestore();
      h.runtimeOverride = {};
    }
  });

  it('delivery drain reply surfaces rejected/uncertain/accepted Modern receipts', async () => {
    const deliver = vi.fn(async () => ({ state: 'uncertain' }));
    h.runtimeOverride.deliverSquadMember = deliver;
    const listSpy = vi.spyOn(h.lifecycleStore, 'list').mockResolvedValue([{ state: 'active', workers: [{ transport: 'MODERN', threadId: 'modern-1', bindingState: 'BOUND',
      process: 'running', capacityReleased: false, projectId: 'p1', generation: 2 }] }] as never);
    try {
      expect(await h.drainOpts.reply('modern-1', 'hi', { assignmentId: 'a1', idempotencyKey: 'k1' })).toBe('uncertain');
      deliver.mockResolvedValueOnce({ state: 'rejected' });
      expect(await h.drainOpts.reply('modern-1', 'hi')).toBe(false);
      deliver.mockResolvedValueOnce({ state: 'accepted' });
      expect(await h.drainOpts.reply('modern-1', 'hi')).toBe(true);
      expect(await h.drainOpts.reply('unbound', 'hi')).toBe(false);
    } finally {
      listSpy.mockRestore();
      h.runtimeOverride = {};
    }
  });

  it('delivery drain onStalled announces one stall per execution with only that execution\'s delivery ids', async () => {
    const announce = vi.spyOn(ctx().squadExecutionService, 'announceDeliveryStall').mockResolvedValue(undefined as never);
    try {
      await h.drainOpts.onStalled('s1', [
        { id: 'd1', executionId: 'e1' }, { id: 'd2', executionId: 'e2' }, { id: 'd3', executionId: 'e1' }
      ]);
      expect(announce.mock.calls).toEqual([['e1', ['d1', 'd3']], ['e2', ['d2']]]);
      announce.mockClear();
      await h.drainOpts.onStalled('s1', []);
      expect(announce).not.toHaveBeenCalled();
    } finally {
      announce.mockRestore();
    }
  });

  it('resolves and persists host-attested automated MCP catalogues', async () => {
    const resolve = h.mcpDeps.resolveAutomatedMcpCatalogue;
    const executionStore = ctx().executionStore;
    const record = { id: 'execution-1' };
    const binding = { executionId: 'execution-1', projectId: project.id, slotId: 'worker-1', role: 'worker' as const };
    const get = vi.spyOn(executionStore, 'getInProject').mockResolvedValue(record);
    const persist = vi.spyOn(executionStore, 'recordAutomatedMcpCatalogueProvenance').mockImplementation(async (_id: string, _slotId: string, provenance: unknown) => ({
      version: 1 as const, ...(provenance as object)
    }));
    const projects = vi.spyOn(store, 'listProjects').mockReturnValue([{ ...project, remote: undefined }] as never);
    try {
      const local = await resolve(binding);
      expect(local.tools).not.toContain('remote_exec');
      expect(persist).toHaveBeenCalledWith('execution-1', 'worker-1', expect.objectContaining({ role: 'worker', capabilities: [] }));

      projects.mockReturnValue([{ ...project, remote: { host: 'remote.test' } }] as never);
      const remote = await resolve(binding);
      expect(remote.tools).toContain('remote_exec');
      expect(persist).toHaveBeenLastCalledWith('execution-1', 'worker-1', expect.objectContaining({ capabilities: ['remote_fs'] }));

      get.mockResolvedValueOnce({ id: 'execution-1', automatedMcpCatalogueProvenance: {
        'worker-1': { version: 1, role: 'worker', capabilities: [], tools: ['execution.snapshot'], digest: 'a'.repeat(64) }
      } });
      expect(await resolve(binding)).toMatchObject({ tools: ['execution.snapshot'] });
      expect(persist).toHaveBeenCalledTimes(2);

      get.mockResolvedValueOnce({ id: 'execution-1', automatedMcpCatalogueProvenance: {
        'worker-1': { version: 1, role: 'orchestrator', capabilities: [], tools: ['execution.snapshot'], digest: 'a'.repeat(64) }
      } });
      await expect(resolve(binding)).rejects.toThrow('role mismatch');

      get.mockResolvedValueOnce(undefined);
      await expect(resolve(binding)).rejects.toThrow('unavailable');
    } finally {
      get.mockRestore();
      persist.mockRestore();
      projects.mockRestore();
    }
  });

  it('reports team task outcomes for known and unknown workers', async () => {
    expect(await host.reportTeamTask('worker-1', 'lr-1', 'slot-1', 'complete')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    vi.spyOn(h.lifecycleStore, 'list').mockResolvedValue([{ id: 'rec', launchRequestId: 'lr-1', workers: [{ sessionId: 'worker-1', slotId: 'slot-1' }] }]);
    const update = vi.spyOn(h.lifecycleStore, 'updateWorker').mockResolvedValue({ record: { id: 'rec' } });
    expect(await host.reportTeamTask('worker-1', 'lr-1', 'slot-1', 'complete')).toMatchObject({ ok: true });
    expect(await host.reportTeamTask('worker-1', 'lr-1', 'slot-1', 'failed')).toMatchObject({ ok: true });
    expect(update).toHaveBeenLastCalledWith('rec', 'slot-1', { task: 'caller-reported-failed' });
  });

  it('wires the plan handoff to the execution service, nudges and cleanup', async () => {
    const o = h.handoffOpts;
    expect(await o.isPlanless(project.id, 'no-such-exec')).toBe(true);
    const ctxSession = { slotId: 's', executionId: 'e', projectId: project.id, sessionId: 'sess' };
    const registerPlan = vi.spyOn(ctx().squadExecutionService, 'registerPlan');
    registerPlan.mockResolvedValueOnce({ ok: true });
    expect(await o.register(ctxSession, [])).toEqual({ ok: true });
    registerPlan.mockResolvedValueOnce({ ok: false, message: 'bad plan' });
    expect(await o.register(ctxSession, [])).toEqual({ ok: false, message: 'bad plan' });
    o.nudge('sess', 'hello');
    await o.cleanup(project.path, 'e');
    o.logError('ctx', new Error('boom'));
    registerPlan.mockRestore();
  });

  it('judges a coordinator-authored plan against the live Squad and tolerates a missing Squad', async () => {
    const c = ctx();
    const o = h.handoffOpts;
    const unit = { id: 'a', title: 'A', task: 't', dependencies: [], routing: { version: 1, requiredRole: 'ghost-role' } };
    const get = vi.spyOn(c.executionStore, 'getInProject');
    vi.spyOn(c.teams, 'list').mockReturnValue([{ id: 'tj', name: 'Judge', routingEnforced: true, slots: [{ personaId: 'pa' }], orchestratorPersonaId: 'po' }]);
    vi.spyOn(c.personas, 'list').mockReturnValue([
      { id: 'pa', name: 'A', baseProfile: 'claude' }, { id: 'po', name: 'O', baseProfile: 'claude' }
    ]);
    try {
      const sess = { slotId: 's', executionId: 'ej', projectId: project.id, sessionId: 'sess' };
      get.mockResolvedValue({ teamId: 'tj', coordinationMode: 'freeform' } as never);
      const verdict = await o.judgeAuthored(sess, [unit]);
      expect(verdict).toMatchObject({ reason: expect.stringContaining('does not fit this Squad') });
      // A Squad deleted since launch yields no judgement instead of throwing.
      get.mockResolvedValue({ teamId: 'gone', coordinationMode: 'freeform' } as never);
      expect(await o.judgeAuthored(sess, [unit])).toBeUndefined();
      // A provided (non-freeform) plan is never judged here.
      get.mockResolvedValue({ teamId: 'tj', coordinationMode: 'structured' } as never);
      expect(await o.judgeAuthored(sess, [unit])).toBeUndefined();
    } finally {
      get.mockRestore();
      vi.mocked(c.teams.list).mockRestore();
      vi.mocked(c.personas.list).mockRestore();
    }
  });

  it('serves Squad summaries with roster projection to the control plane team.list op', () => {
    const c = ctx();
    vi.spyOn(c.teams, 'list').mockReturnValue([{ id: 'tl', name: 'T', slots: [{ personaId: 'pa' }], orchestratorPersonaId: 'po' }]);
    vi.spyOn(c.personas, 'list').mockReturnValue([{ id: 'pa', name: 'Alpha', baseProfile: 'claude' }]);
    try {
      const summaries = h.controlPlaneDeps.listTeams();
      expect(summaries).toHaveLength(1);
      expect(summaries[0]).toMatchObject({ id: 'tl', name: 'T' });
      expect(JSON.stringify(summaries)).not.toContain('initialPrompt');
    } finally {
      vi.mocked(c.teams.list).mockRestore();
      vi.mocked(c.personas.list).mockRestore();
    }
  });

  it('ignores unrelated goal evaluator and follow-up dependency edges', async () => {
    const c = ctx();
    vi.spyOn(c.promptRegistry, 'get').mockReturnValueOnce(undefined).mockReturnValueOnce({ id: 'builtin:goal-evaluator' });
    vi.spyOn(c.llmService, 'run').mockResolvedValue({ ok: true, text: 'ok', provider: 'claude-cli', ms: 1 });
    const vars = { statement: 's', criteria: 'c', lastTurn: 'l', report: 'r' };
    expect(await h.goalDeps.runEvaluator(vars, 'k')).toMatchObject({ ok: false });
    expect(await h.goalDeps.runEvaluator(vars, 'k')).toMatchObject({ ok: true });
    h.ptys.sessions.set('f1', sessionFixture({ id: 'f1', scheduled: true, headless: true, claudeSessionId: 'cs', personaId: 'pp' }));
    expect(h.followupDeps.getSession('f1')).toEqual({ scheduled: true, headless: true });
    expect(h.followupDeps.getSession('zz')).toBeNull();
    expect(h.followupDeps.resolveProjectForSession('f1')).toBe('p1');
    expect(h.followupDeps.resolveResume('f1')).toMatchObject({ claudeSessionId: 'cs', personaId: 'pp' });
    expect(h.followupDeps.resolveResume('zz')).toBeNull();
    expect(typeof h.followupDeps.followupsFromIdle()).toBe('boolean');
  });

  it('clears memoized inbox summaries when config or prompt changes invalidate reuse', async () => {
    const c = ctx();
    await c.inboxStore.append({ projectId: project.id, comments: 'Memo lifecycle fixture' });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const run = vi.spyOn(c.llmService, 'run').mockResolvedValue({
      ok: true,
      text: JSON.stringify({ headline: 'Ready', done: [], attention: [] }),
      provider: 'claude-cli',
      ms: 1
    });
    const summaryCalls = () => run.mock.calls.filter(([, , dedupeKey]) => dedupeKey === 'inbox-summary:all');
    try {
      for (const [expectedCalls, invalidate] of [
        undefined,
        () => c.invalidateLlmReuse(),
        () => c.promptRegistry.emit('changed')
      ].map((invalidate, index) => [index + 1, invalidate] as const)) {
        invalidate?.();
        await expect(c.inboxSummary.summarize(null)).resolves.toMatchObject({ ok: true, digest: { headline: 'Ready' } });
        await expect(c.inboxSummary.summarize(null)).resolves.toMatchObject({ ok: true, digest: { headline: 'Ready' } });
        expect(summaryCalls()).toHaveLength(expectedCalls);
      }
      expect(c.memoCounters()['inbox-summary']).toMatchObject({ requests: 6, hits: 3, misses: 3, providerCalls: 3 });
    } finally {
      run.mockRestore();
      clock.mockRestore();
    }
  });

  it('wires memo identities and remote read offsets through main-owned services', async () => {
    const c = ctx();
    const entry = { id: 'builtin:test', userTemplate: '{{entries}}' };
    const get = vi.spyOn(c.promptRegistry, 'get');
    const identity = vi.spyOn(c.llmService, 'requestIdentity').mockReturnValue('identity');
    const config = store.getConfig();
    const getConfig = vi.spyOn(store, 'getConfig');
    try {
      get.mockReturnValue(entry);
      expect(c.inboxSummary['deps'].requestIdentity('inbox')).toBe('identity');
      expect(c.feedNoiseClassifier['deps'].requestIdentity('noise')).toBe('identity');
      expect(c.feedSummary['deps'].requestIdentity('feed')).toBe('identity');
      get.mockReturnValue(undefined);
      expect(c.inboxSummary['deps'].requestIdentity('inbox')).toBe('');
      expect(c.feedNoiseClassifier['deps'].requestIdentity('noise')).toBe('');
      expect(c.feedSummary['deps'].requestIdentity('feed')).toBe('');

      getConfig.mockReturnValue({ ...config, claudeBinary: 'claude-one' });
      c.llmService.requestIdentity(entry, { entries: 'one' });
      getConfig.mockReturnValue({ ...config, claudeBinary: 'claude-two' });
      c.llmService.requestIdentity(entry, { entries: 'two' });
      expect(c.llmService.invalidateProviderIdentity).toBeDefined();

      await expect(h.mcpDeps.remoteFs.readFile(project.id, 'remote.txt', 42)).resolves.toMatchObject({
        ok: false,
        message: 'Not a remote project'
      });
    } finally {
      get.mockRestore();
      identity.mockRestore();
      getConfig.mockRestore();
    }
  });

  it('wires the Codex background prompt provider through the active runtime supervisor', async () => {
    const statuses = await ctx().llmService.providerStatuses();
    expect(statuses).toContainEqual({ id: 'codex', available: false, reason: 'host-offline' });
  });

  it('parses overseer hook bodies and rejects malformed ones', async () => {
    const hook = h.mcpDeps.onOverseerHook;
    h.ptys.sessions.set('ov', sessionFixture({ id: 'ov', projectId: project.id }));
    h.ptys.sessions.set('ov-exited', sessionFixture({ id: 'ov-exited', status: 'exited' }));
    expect(await hook(project.id, 'missing', '{}')).toBeNull();
    expect(await hook(project.id, 'ov-exited', '{}')).toBeNull();
    expect(await hook(project.id, 'ov', 'not json')).toBeNull();
    expect(await hook(project.id, 'ov', JSON.stringify({ tool_input: {} }))).toBeNull();
    await hook(project.id, 'ov', JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }));
    await hook(project.id, 'ov', JSON.stringify({ tool_name: 'Bash', tool_input: 'string-input' }));
  });

  it('maps native approval and interrupt bodies to agent-status transitions', async () => {
    const hook = h.mcpDeps.onNotifyHook;
    h.ptys.sessions.set('cx1', sessionFixture({ id: 'cx1', projectId: project.id, profile: 'codex' }));
    const requested = vi.spyOn(ctx().agentStatus, 'inputRequested');
    const resolved = vi.spyOn(ctx().agentStatus, 'inputResolved');
    const finished = vi.spyOn(ctx().agentStatus, 'turnFinished');
    try {
      const approval = { turn_id: 't1', tool_name: 'Bash', tool_input: { command: 'ls' } };
      hook(project.id, 'cx1', 'blocked', JSON.stringify({ hook_event_name: 'PermissionRequest', ...approval }));
      expect(requested).toHaveBeenCalledWith('cx1', expect.stringMatching(/^approval:t1:Bash:/));
      hook(project.id, 'cx1', 'unblocked', JSON.stringify({ hook_event_name: 'PostToolUse', tool_use_id: 'u1', ...approval }));
      expect(resolved).toHaveBeenCalledWith('cx1', [expect.stringMatching(/^approval:t1:Bash:/)]);
      hook(project.id, 'cx1', 'unblocked', JSON.stringify({ hook_event_name: 'Interrupt' }));
      expect(finished).toHaveBeenCalledWith('cx1');
      await settle();
    } finally {
      for (const spy of [requested, resolved, finished]) spy.mockRestore();
    }
  });

  it('turns a StopFailure notify body into an API-error stop and cancels on new turns', async () => {
    const hook = h.mcpDeps.onNotifyHook;
    const stop = JSON.stringify({ hook_event_name: 'StopFailure', error: 'unknown', error_details: 'Provider anthropic not found' });
    h.ptys.sessions.set('af1', sessionFixture({ id: 'af1', projectId: project.id, profile: 'claude' }));
    h.ptys.sessions.set('af-exited', sessionFixture({ id: 'af-exited', projectId: project.id, profile: 'claude', status: 'exited' }));
    const onStop = vi.spyOn(ctx().apiErrorResume, 'onApiErrorStop').mockResolvedValue(undefined);
    const cancel = vi.spyOn(ctx().apiErrorResume, 'cancel');
    const turnFinished = vi.spyOn(ctx().agentStatus, 'turnFinished');
    const clearTools = vi.spyOn(ctx().agentStatus, 'clearToolsInFlight');
    const schedulerDone = vi.spyOn(ctx().scheduler, 'onAgentFinished');
    const goalsDone = vi.spyOn(ctx().goals, 'onAgentFinished');
    try {
      hook(project.id, 'af1', 'unblocked', stop);
      expect(onStop).toHaveBeenCalledTimes(1);
      expect(onStop).toHaveBeenCalledWith('af1', expect.objectContaining({ text: expect.stringContaining('Provider anthropic') }));
      expect(turnFinished).toHaveBeenCalledWith('af1');
      expect(clearTools).toHaveBeenCalledWith('af1');
      // An errored turn is not a finished run: the scheduler and goals stay out of it.
      expect(schedulerDone).not.toHaveBeenCalled();
      expect(goalsDone).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
      hook('other-project', 'af1', 'unblocked', stop);
      hook(project.id, 'af-exited', 'unblocked', stop);
      // A body that isn't a StopFailure maps to no interaction event: nothing happens.
      hook(project.id, 'af1', 'unblocked', JSON.stringify({ hook_event_name: 'Stop' }));
      expect(onStop).toHaveBeenCalledTimes(1);
      // Blocked on a person is not a new turn, so a pending resume stays armed.
      hook(project.id, 'af1', 'blocked');
      expect(cancel).not.toHaveBeenCalled();
      // A new turn (no body) cancels a pending resume; so does a lifecycle Stop.
      hook(project.id, 'af1', 'unblocked');
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenLastCalledWith('af1');
      h.mcpDeps.onStopHook(project.id, 'af1');
      expect(cancel).toHaveBeenCalledTimes(2);
      expect(cancel).toHaveBeenLastCalledWith('af1');
      await settle();
    } finally {
      for (const spy of [onStop, cancel, turnFinished, clearTools, schedulerDone, goalsDone]) spy.mockRestore();
    }
  });

  it('forgets resume state on pty exit and exposes the service to IPC', async () => {
    const forget = vi.spyOn(ctx().apiErrorResume, 'forget');
    try {
      h.ptys.sessions.set('af2', sessionFixture({ id: 'af2' }));
      h.ptys.emit('exit', 'af2', 0);
      await settle();
      expect(forget).toHaveBeenCalledWith('af2');
    } finally {
      forget.mockRestore();
    }
    expect(ctx().apiErrorResume.check).toBeTypeOf('function');
    expect(await ctx().apiErrorResume.check('nothing', [])).toEqual({ ruleId: null, skipped: [] });
  });

  it('feeds agent status to the wrap-up service, forgets it on exit and exposes it to IPC', async () => {
    const observe = vi.spyOn(ctx().wrapUpClose, 'observe');
    const forget = vi.spyOn(ctx().wrapUpClose, 'forget');
    try {
      h.ptys.sessions.set('wu1', sessionFixture({ id: 'wu1', projectId: project.id, profile: 'claude' }));
      ctx().agentStatus.emit('status', 'wu1', 'working', 1);
      expect(observe).toHaveBeenCalledWith('wu1', 'working');
      h.ptys.emit('exit', 'wu1', 0);
      await settle();
      expect(forget).toHaveBeenCalledWith('wu1');
    } finally {
      observe.mockRestore();
      forget.mockRestore();
    }
    expect(ctx().wrapUpClose.run).toBeTypeOf('function');
  });

  it('spares an agent from auto-close while it is wrapping up', async () => {
    h.ptys.sessions.set('wu2', sessionFixture({ id: 'wu2', projectId: project.id, profile: 'claude' }));
    const config = store.getConfig();
    const cfg = vi.spyOn(store, 'getConfig').mockReturnValue({ ...config, autoCloseIdleEnabled: true });
    const wrapping = vi.spyOn(ctx().wrapUpClose, 'isWrappingUp').mockReturnValue(true);
    try {
      const eligible = () => (ctx().autoCloseIdle as any).eligible('wu2') as boolean;
      expect(eligible()).toBe(false);
      wrapping.mockReturnValue(false);
      expect(eligible()).toBe(true);
    } finally {
      wrapping.mockRestore();
      cfg.mockRestore();
    }
  });

  it('keeps heartbeat nudges away from an agent while it is wrapping up', async () => {
    h.ptys.sessions.set('wu3', sessionFixture({ id: 'wu3', projectId: project.id, profile: 'claude', heartbeat: true } as never));
    const config = store.getConfig();
    const cfg = vi.spyOn(store, 'getConfig').mockReturnValue({ ...config, heartbeatEnabled: true });
    const wrapping = vi.spyOn(ctx().wrapUpClose, 'isWrappingUp').mockReturnValue(true);
    try {
      const eligible = () => (ctx().heartbeat as any).eligible('wu3') as boolean;
      expect(eligible()).toBe(false);
      wrapping.mockReturnValue(false);
      expect(eligible()).toBe(true);
    } finally {
      wrapping.mockRestore();
      cfg.mockRestore();
    }
  });

  it('tells the wrap-up service when an API error ends a Claude turn', async () => {
    h.ptys.sessions.set('wu5', sessionFixture({ id: 'wu5', projectId: project.id, profile: 'claude' }));
    const failed = vi.spyOn(ctx().wrapUpClose, 'onTurnFailed');
    try {
      const body = JSON.stringify({ hook_event_name: 'StopFailure', error: 'rate_limit', error_details: '429 slow down' });
      h.mcpDeps.onNotifyHook(project.id, 'wu5', 'unblocked', body);
      expect(failed).toHaveBeenCalledWith('wu5');
      await settle();
    } finally {
      failed.mockRestore();
    }
  });

  it('authorizes test alerts only from trusted main frames', async () => {
    const { BrowserWindow } = await import('electron');
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173');
    const caller = vi.spyOn(BrowserWindow, 'fromWebContents').mockReturnValue(h.lastWin);
    const sender = { mainFrame: {}, getURL: () => 'http://127.0.0.1:5173' };
    const test = h.ipcHandlers.get(IPC.app.testDesktopNotification)!;
    try {
      expect(await test({ sender, senderFrame: {} })).toBe('failed');
      expect(await test({ sender, senderFrame: sender.mainFrame })).toBe('unsupported');
    } finally { caller.mockRestore(); vi.unstubAllEnvs(); }
  });

  it('routes a background alert to its Inbox entry and resets the Mac badge on focus', async () => {
    const { app, Notification } = await import('electron');
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const dock = app.dock;
    const setBadge = vi.fn();
    const win = ctx().mainWindow();
    const focus = vi.spyOn(win, 'isFocused');
    const config = vi.spyOn(store, 'getConfig').mockReturnValue({ desktopInboxAlerts: 'priority' } as never);
    const supported = vi.spyOn(Notification, 'isSupported').mockReturnValue(true);
    const show = vi.spyOn(Notification.prototype, 'show');
    const entry = { id: 'alert', projectId: project.id, notify: 'loud', docs: [], ts: 1 };
    try {
      ctx().markRendererReady(win);
      Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
      Object.assign(app, { dock: { setBadge } });
      focus.mockReturnValue(true);
      ctx().handleLoudInboxEntry({ ...entry, id: 'focused' });
      expect(show).not.toHaveBeenCalled();
      focus.mockReturnValue(false);
      ctx().handleLoudInboxEntry(entry);
      expect(show).toHaveBeenCalledTimes(1);
      expect(setBadge).toHaveBeenCalledWith('1');
      (show.mock.contexts[0] as Electron.Notification).emit('click');
      await vi.waitFor(() => expect(h.sent).toContainEqual(['app:focusInboxEntry', entry.id, project.id]));
      const onFocus = () => h.appHandlers.get('browser-window-focus')!.forEach(listener => listener({}, win));
      onFocus();
      expect(setBadge).toHaveBeenLastCalledWith('');
      setBadge.mockClear();
      Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
      onFocus();
      expect(setBadge).not.toHaveBeenCalled();
    } finally {
      focus.mockRestore();
      Object.assign(app, { dock });
      Object.defineProperty(process, 'platform', platform);
      show.mockRestore();
      supported.mockRestore();
      config.mockRestore();
    }
  });

  it('authorizes sound previews in main and rejects unknown sounds, frames and windows', async () => {
    const { BrowserWindow } = await import('electron');
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173');
    const caller = vi.spyOn(BrowserWindow, 'fromWebContents').mockReturnValue(h.lastWin);
    const config = vi.spyOn(store, 'getConfig').mockReturnValue({ agentSoundVolume: 75 } as never);
    const sender = { mainFrame: {}, getURL: () => 'http://127.0.0.1:5173' };
    const event = { sender, senderFrame: sender.mainFrame };
    const preview = h.ipcHandlers.get(IPC.app.previewAgentSound)!;
    try {
      expect(await preview(event, 'idle')).toEqual({ volume: 75, clip: undefined });
      expect(await preview(event, 'needs-you')).toEqual({ volume: 75, clip: undefined });
      expect(await preview(event, 'other')).toBeUndefined();
      expect(await preview({ ...event, senderFrame: {} }, 'idle')).toBeUndefined();
      expect(await preview({ ...event, sender: { ...sender, getURL: () => 'https://untrusted.example' } }, 'idle')).toBeUndefined();
      caller.mockReturnValue(null);
      expect(await preview(event, 'idle')).toBeUndefined();
    } finally { config.mockRestore(); caller.mockRestore(); vi.unstubAllEnvs(); }
  });

  it('sends each chime to one live window and tolerates windows closing', async () => {
    const registry = await import('../window/main-window-registry.js');
    const config = vi.spyOn(store, 'getConfig').mockReturnValue({ agentSoundNeedsYou: true, agentSoundVolume: 65 } as never);
    let now = 10_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const alive = h.contentsDestroyed;
    const cues = () => h.sent.filter(([channel]) => channel === IPC.app.onAgentSound);
    const ring = (id: string) => {
      now += 3_000;
      ctx().agentSounds.observe(id, 'working');
      ctx().agentSounds.observe(id, 'blocked');
      ctx().agentSounds.remove(id);
    };
    let finder: ReturnType<typeof vi.spyOn> | undefined;
    try {
      h.sent.length = 0;
      ring('sound-primary');
      expect(cues()).toEqual([[IPC.app.onAgentSound, 'needs-you', 65]]);
      finder = vi.spyOn(registry, 'findUnscopedWindow').mockReturnValue(null);
      ring('sound-scoped-fallback');
      expect(cues()).toHaveLength(2);
      h.winDestroyed = true;
      ring('sound-destroyed');
      h.winDestroyed = false;
      h.contentsDestroyed = () => true;
      ring('sound-destroyed-contents');
      h.contentsDestroyed = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
      ring('sound-closing-contents');
      expect(cues()).toHaveLength(2);
    } finally {
      finder?.mockRestore(); config.mockRestore(); clock.mockRestore();
      h.winDestroyed = false; h.contentsDestroyed = alive;
    }
  });

  it('routes CLI attention sounds only for visible live agents and releases them on exit', () => {
    const observe = vi.spyOn(ctx().agentSounds, 'observe');
    const remove = vi.spyOn(ctx().agentSounds, 'remove');
    try {
      h.ptys.sessions.set('sound-visible', sessionFixture({ id: 'sound-visible', projectId: project.id, profile: 'claude' }));
      ctx().agentStatus.emit('status', 'sound-visible', 'working', 1);
      expect(observe).toHaveBeenCalledWith('cli:sound-visible', 'working');
      for (const [id, flags] of [['sound-hidden', { headless: true }], ['sound-scheduled', { scheduled: true }]] as const) {
        h.ptys.sessions.set(id, sessionFixture({ id, projectId: project.id, ...flags }));
        ctx().agentStatus.emit('status', id, 'blocked', 1);
        expect(remove).toHaveBeenCalledWith(`cli:${id}`);
      }
      ctx().agentStatus.emit('status', 'sound-missing', 'blocked', 1);
      expect(remove).toHaveBeenCalledWith('cli:sound-missing');
      h.ptys.emit('exit', 'sound-visible', 0);
      expect(remove).toHaveBeenCalledWith('cli:sound-visible');
    } finally { observe.mockRestore(); remove.mockRestore(); }
  });

  it('forwards scheduled activity and checks local idle state before Scheduler auto-close', () => {
    const session = sessionFixture({ id: 'scheduled-idle', projectId: project.id, profile: 'claude', scheduled: true });
    h.ptys.sessions.set(session.id, session);
    const observe = vi.spyOn(ctx().scheduler, 'onAgentStateChanged');
    const idle = vi.spyOn(ctx().agentStatus, 'isCurrentlyIdle').mockReturnValue(true);
    const apiError = vi.spyOn(ctx().apiErrorResume, 'restedOnApiError').mockReturnValue(false);
    const projects = vi.spyOn(store, 'listProjects');
    try {
      ctx().agentStatus.emit('status', session.id, 'idle', 1);
      expect(observe).toHaveBeenCalledWith(session.id);
      const isLocallyIdle = h.schedulerDeps!.isLocallyIdle!;
      const scheduledSession = h.ptys.getSession(session.id);
      expect(isLocallyIdle(scheduledSession)).toBe(true);
      expect(idle).toHaveBeenCalledWith(session.id);
      idle.mockReturnValue(false);
      expect(isLocallyIdle(scheduledSession)).toBe(false);

      idle.mockReturnValue(true);
      apiError.mockReturnValue(true);
      expect(isLocallyIdle(scheduledSession)).toBe(false);

      apiError.mockReturnValue(false);
      projects.mockReturnValue([{ ...project, remote: { host: 'ssh-host' } }]);
      expect(isLocallyIdle(scheduledSession)).toBe(false);
      expect(isLocallyIdle({ ...scheduledSession, remoteToolProxy: true })).toBe(true);
    } finally {
      h.ptys.sessions.delete(session.id);
      for (const spy of [observe, idle, apiError, projects]) spy.mockRestore();
    }
  });

  it('holds peer messages and mail for an agent while it wraps up', async () => {
    h.ptys.sessions.set('wu6', sessionFixture({ id: 'wu6', projectId: project.id, profile: 'claude' }));
    const reply = vi.fn(() => true);
    h.ptys.reply = reply;
    const wrapping = vi.spyOn(ctx().wrapUpClose, 'isWrappingUp').mockReturnValue(true);
    const pull = vi.spyOn(h.mcpDeps.agentMessageLog, 'pull');
    try {
      expect(h.mcpDeps.injectToSession('wu6', 'hello')).toBe(false);
      expect(reply).not.toHaveBeenCalled();
      ctx().agentStatus.emit('status', 'wu6', 'working', 1);
      ctx().agentStatus.emit('status', 'wu6', 'idle', 2);
      expect(pull).not.toHaveBeenCalledWith('wu6');
      wrapping.mockReturnValue(false);
      expect(h.mcpDeps.injectToSession('wu6', 'hello')).toBe(true);
      expect(reply).toHaveBeenCalledWith('wu6', 'hello');
      ctx().agentStatus.emit('status', 'wu6', 'working', 3);
      ctx().agentStatus.emit('status', 'wu6', 'idle', 4);
      expect(pull).toHaveBeenCalledWith('wu6');
      await settle();
    } finally {
      pull.mockRestore();
      wrapping.mockRestore();
      delete (h.ptys as { reply?: unknown }).reply;
    }
  });

  it('tells the wrap-up service when a Claude turn starts and stops', async () => {
    h.ptys.sessions.set('wu4', sessionFixture({ id: 'wu4', projectId: project.id, profile: 'claude' }));
    const started = vi.spyOn(ctx().wrapUpClose, 'onTurnStarted');
    const finished = vi.spyOn(ctx().wrapUpClose, 'onTurnFinished');
    try {
      h.mcpDeps.onNotifyHook(project.id, 'wu4', 'unblocked');
      expect(started).toHaveBeenCalledWith('wu4');
      h.mcpDeps.onNotifyHook(project.id, 'wu4', 'blocked');
      expect(started).toHaveBeenCalledTimes(1);
      h.mcpDeps.onStopHook(project.id, 'wu4');
      expect(finished).toHaveBeenCalledWith('wu4');
      await settle();
    } finally {
      started.mockRestore();
      finished.mockRestore();
    }
  });

  describe('Squad worker API-error recovery routing', () => {
    const workerCohort = { executionId: 'e-api', role: 'worker', slotId: 'sl-api', cohortId: 'c-api', teamId: 't', teamName: 'T' };
    const stopBody = JSON.stringify({ hook_event_name: 'StopFailure', error: 'rate_limit', error_details: '429 slow down' });
    const claimRecovery = (on: boolean) => {
      const config = store.getConfig();
      return vi.spyOn(store, 'getConfig').mockReturnValue({
        ...config, executionClaimRecoveryObserveEnabled: on, executionClaimRecoveryEnforceEnabled: on
      });
    };

    it('sends a worker StopFailure to the engine and a plain session to the resume rules', async () => {
      h.ptys.sessions.set('api-w', sessionFixture({ id: 'api-w', projectId: project.id, profile: 'claude', cohort: workerCohort }));
      h.ptys.sessions.set('api-p', sessionFixture({ id: 'api-p', projectId: project.id, profile: 'claude' }));
      const cfg = claimRecovery(true);
      const engine = vi.spyOn(ctx().workerApiErrorRecovery, 'onApiErrorStop').mockResolvedValue(undefined);
      const resume = vi.spyOn(ctx().apiErrorResume, 'onApiErrorStop').mockResolvedValue(undefined);
      const turnFinished = vi.spyOn(ctx().agentStatus, 'turnFinished');
      try {
        h.mcpDeps.onNotifyHook(project.id, 'api-w', 'unblocked', stopBody);
        expect(engine).toHaveBeenCalledWith('api-w', { executionId: 'e-api', slotId: 'sl-api' },
          expect.objectContaining({ error: 'rate_limit', retryable: true }));
        expect(resume).not.toHaveBeenCalled();
        expect(turnFinished).toHaveBeenCalledWith('api-w');
        h.mcpDeps.onNotifyHook(project.id, 'api-p', 'unblocked', stopBody);
        expect(resume).toHaveBeenCalledTimes(1);
        expect(engine).toHaveBeenCalledTimes(1);
        await settle();
      } finally {
        for (const spy of [cfg, engine, resume, turnFinished]) spy.mockRestore();
      }
    });

    it('keeps a worker on the resume rules when claim recovery is disabled', async () => {
      h.ptys.sessions.set('api-off', sessionFixture({ id: 'api-off', projectId: project.id, profile: 'claude', cohort: workerCohort }));
      const cfg = claimRecovery(false);
      const engine = vi.spyOn(ctx().workerApiErrorRecovery, 'onApiErrorStop').mockResolvedValue(undefined);
      const resume = vi.spyOn(ctx().apiErrorResume, 'onApiErrorStop').mockResolvedValue(undefined);
      try {
        h.mcpDeps.onNotifyHook(project.id, 'api-off', 'unblocked', stopBody);
        expect(resume).toHaveBeenCalledTimes(1);
        expect(engine).not.toHaveBeenCalled();
        await settle();
      } finally {
        for (const spy of [cfg, engine, resume]) spy.mockRestore();
      }
    });

    it('reads the claim-recovery switches from the live config', async () => {
      const cfg = claimRecovery(false);
      try {
        await expect(ctx().workerApiErrorRecovery.onApiErrorStop('api-cfg', { executionId: 'e-api', slotId: 'sl-api' }, { error: 'x', text: '' }))
          .resolves.toBeUndefined();
        expect(cfg).toHaveBeenCalled();
      } finally {
        cfg.mockRestore();
      }
    });

    it('tells the engine a turn started, with the state the session was in before it', async () => {
      h.ptys.sessions.set('api-turn', sessionFixture({ id: 'api-turn', projectId: project.id, profile: 'claude', cohort: workerCohort }));
      const started = vi.spyOn(ctx().workerApiErrorRecovery, 'onTurnStarted');
      const state = vi.spyOn(ctx().agentStatus, 'get').mockReturnValue('idle');
      const turnStarted = vi.spyOn(ctx().agentStatus, 'turnStarted');
      try {
        h.mcpDeps.onNotifyHook(project.id, 'api-turn', 'unblocked');
        expect(started).toHaveBeenCalledWith('api-turn', 'idle');
        expect(started.mock.invocationCallOrder[0]).toBeLessThan(turnStarted.mock.invocationCallOrder[0]);
      } finally {
        for (const spy of [started, state, turnStarted]) spy.mockRestore();
      }
    });

    it('refuses to restart a session the terminal layer does not know', async () => {
      await expect(ctx().squadWorkerRestarter.restart('no-such-session')).resolves.toEqual({ ok: false, reason: 'not-found' });
    });

    it('forgets the session on exit', async () => {
      const forget = vi.spyOn(ctx().workerApiErrorRecovery, 'forget');
      try {
        h.ptys.sessions.set('api-exit', sessionFixture({ id: 'api-exit' }));
        h.ptys.emit('exit', 'api-exit', 0);
        await settle();
        expect(forget).toHaveBeenCalledWith('api-exit');
      } finally {
        forget.mockRestore();
      }
    });
  });

  describe('Squad worker exit and in-place restart', () => {
    const workerCohort = { executionId: 'e-restart', role: 'worker', slotId: 'sl', cohortId: 'c-restart', teamId: 't', teamName: 'T' };
    const spies = () => {
      const c = ctx();
      return {
        recover: vi.spyOn(c.squadExecutionService, 'recoverExitedWorker').mockResolvedValue(undefined),
        lifecycle: vi.spyOn(h.lifecycleIntegration, 'onSessionExit').mockResolvedValue(undefined)
      };
    };
    const makeWorker = (id: string, capabilityId?: string, stored = true) => {
      if (capabilityId && stored) {
        ctx().restoreCapabilities.put({
          id: capabilityId, request: { projectId: project.id, cols: 80, rows: 24, profile: 'shell', personaId: 'p-worker', cohort: workerCohort },
          sessionId: id, sessionProfile: 'shell', sessionTitle: 'T', createdAt: Date.now()
        });
      }
      h.ptys.sessions.set(id, sessionFixture({ id, cohort: workerCohort, ...(capabilityId ? { restoreCapabilityId: capabilityId } : {}) }));
    };

    it('still recovers the worker on a normal exit', async () => {
      const { recover, lifecycle } = spies();
      try {
        makeWorker('wr-normal');
        h.ptys.emit('exit', 'wr-normal', 0);
        await settle();
        expect(lifecycle).toHaveBeenCalledWith('wr-normal', expect.anything());
        expect(recover).toHaveBeenCalledWith('e-restart', 'sl');
      } finally { recover.mockRestore(); lifecycle.mockRestore(); }
    });

    it('holds the engine back while a restart relaunches the worker', async () => {
      const { recover, lifecycle } = spies();
      try {
        makeWorker('wr-ok', 'cap-wr-ok');
        const restarted = ctx().squadWorkerRestarter.restart('wr-ok');
        await settle();
        h.ptys.emit('exit', 'wr-ok', 0);
        expect(await restarted).toEqual({ ok: true });
        expect(h.ptys.createCalls.at(-1)).toMatchObject({ preallocatedSessionId: 'wr-ok' });
        expect(lifecycle).not.toHaveBeenCalled();
        expect(recover).not.toHaveBeenCalled();
      } finally { recover.mockRestore(); lifecycle.mockRestore(); }
    });

    it('tells the engine the worker is gone when the relaunch fails', async () => {
      const { recover, lifecycle } = spies();
      try {
        makeWorker('wr-fail', 'cap-unstored', false);
        const restarted = ctx().squadWorkerRestarter.restart('wr-fail');
        await settle();
        h.ptys.emit('exit', 'wr-fail', 0);
        expect(await restarted).toMatchObject({ ok: false, reason: 'relaunch-failed' });
        await settle();
        expect(lifecycle).toHaveBeenCalledWith('wr-fail', expect.anything());
        expect(recover).toHaveBeenCalledWith('e-restart', 'sl');
      } finally { recover.mockRestore(); lifecycle.mockRestore(); }
    });
  });

  it('spares an agent that rested on an API error from auto-close until its next turn', async () => {
    h.ptys.sessions.set('af3', sessionFixture({ id: 'af3', projectId: project.id, profile: 'claude' }));
    const config = store.getConfig();
    const cfg = vi.spyOn(store, 'getConfig').mockReturnValue({ ...config, autoCloseIdleEnabled: true });
    try {
      const eligible = () => (ctx().autoCloseIdle as any).eligible('af3') as boolean;
      expect(eligible()).toBe(true);
      await ctx().apiErrorResume.onApiErrorStop('af3', { error: 'x', text: 'y' });
      expect(eligible()).toBe(false);
      ctx().apiErrorResume.cancel('af3');
      expect(eligible()).toBe(true);
      // A favourite is spared on its own, keyed by its Claude session id.
      h.ptys.sessions.set('af4', sessionFixture({ id: 'af4', projectId: project.id, profile: 'claude', claudeSessionId: 'cs-fav' }));
      const favourites = ctx().favoriteAgentKeys;
      ctx().favoriteAgentKeys = new Set(['cs-fav']);
      try {
        expect((ctx().autoCloseIdle as any).eligible('af4')).toBe(false);
      } finally {
        ctx().favoriteAgentKeys = favourites;
      }
    } finally {
      cfg.mockRestore();
    }
  });

  it('renders AskUserQuestion hook payloads only when enabled and well formed', async () => {
    const hook = h.mcpDeps.onQuestionHook;
    h.ptys.sessions.set('q1', sessionFixture({ id: 'q1', projectId: project.id }));
    h.ptys.sessions.set('q2', sessionFixture({ id: 'q2', projectId: project.id, scheduled: { taskId: 'x' } }));
    h.ptys.sessions.set('q-exited', sessionFixture({ id: 'q-exited', status: 'exited' }));
    const config = store.getConfig();
    const cfg = vi.spyOn(store, 'getConfig').mockReturnValue({ ...config, askUserQuestionUiEnabled: false });
    hook(project.id, 'q1', '{}');
    cfg.mockReturnValue({ ...config, askUserQuestionUiEnabled: true });
    hook(project.id, 'ghost', '{}');
    hook(project.id, 'q-exited', '{}');
    hook(project.id, 'q1', 'not json');
    hook(project.id, 'q1', JSON.stringify({}));
    hook(project.id, 'q1', JSON.stringify({ tool_input: { questions: [] } }));
    const payload = { tool_input: { questions: [{ question: 'Pick?', header: 'H', multiSelect: false, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }] } };
    hook(project.id, 'q1', JSON.stringify(payload));
    hook(project.id, 'q2', JSON.stringify(payload));
    await settle();
    cfg.mockRestore();
  });

  it('reports scheduled-run summaries to scheduler and goals, resolving inbox levels', async () => {
    h.mcpDeps.onReport(project.id, 'sess-r', 'done', 'ok');
    h.ptys.sessions.set('lv', sessionFixture({ id: 'lv', scheduled: { taskId: 't' } }));
    h.ptys.sessions.set('lv2', sessionFixture({ id: 'lv2', scheduled: { taskId: 't' }, inboxLevel: 'loud' }));
    expect(h.mcpDeps.resolveScheduledLevel('lv')).toBe('quiet');
    expect(h.mcpDeps.resolveScheduledLevel('lv2')).toBe('loud');
    expect(h.mcpDeps.resolveScheduledLevel('sx-none')).toBeNull();
    await settle();
  });

  it('resolves the local host id through dev-attach call sites', async () => {
    const prev = process.env.ELECTRON_RENDERER_URL;
    process.env.ELECTRON_RENDERER_URL = 'http://localhost:5173';
    try {
      // Dev attach with no supervisor reads the persisted host id (none on disk -> undefined).
      expect(ctx().projectPathToOptions(project.path)).toBeDefined();
      // Feed store keys cache by `project.hostId ?? primaryHostId()`.
      await ctx().feedStore.list(project.id).catch(() => undefined);
      // Catalogue sources consult primaryHostId only for projects pinned to a host.
      const spy = vi.spyOn(store, 'listProjects').mockReturnValue([{ ...project, hostId: 'other-host' } as never]);
      try { for (const s of [ctx().personas, ctx().teams, ctx().templates]) { s.refresh(); s.list(); } } finally { spy.mockRestore(); }
      // Background launches run the host guard for the resolved local host.
      const principal = { kind: 'automation', id: 'automation:bg' };
      await expect(h.goalDeps.launchTerminal({ projectId: 'no-such-project', profile: 'shell', cols: 1, rows: 1 }, principal)).rejects.toThrow();
      await h.goalDeps.launchTerminal({ projectId: project.id, profile: 'shell', cols: 80, rows: 24 }, principal).catch(() => undefined);
      // Triggered squads run the team host guard before the orchestrator check.
      vi.spyOn(ctx().teams, 'list').mockReturnValue([{ id: 'tm1' }] as never);
      await expect(h.goalDeps.launchSquad({
        goal: { id: 'g', title: 'G', statement: 's', assignment: { teamId: 'tm1' } }, project: { id: project.id }, iterationId: 'i'
      })).rejects.toThrow(/orchestrator/);
      vi.mocked(ctx().teams.list).mockRestore();
    } finally {
      if (prev === undefined) delete process.env.ELECTRON_RENDERER_URL; else process.env.ELECTRON_RENDERER_URL = prev;
    }
  });

  it('flushes blocker notices at boot and isolates later failures', async () => {
    const flushBlockerNotices = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));
    const logError = vi.fn();
    const flush = await host.flushBlockerNoticesAtBoot({ flushBlockerNotices }, logError);
    flush();
    await vi.waitFor(() => expect(logError).toHaveBeenCalledWith('execution.flushBlockerNotices', expect.objectContaining({ message: 'offline' })));
  });

  it('routes OS deep links and second-instance argv to the deep link host', async () => {
    const preventDefault = vi.fn();
    const [openUrl] = h.appHandlers.get('open-url')!;
    openUrl({ preventDefault }, 'zana-dev://plugin/design-docs/peer/join?d=abc');
    openUrl({ preventDefault }, 'https://not-a-deep-link.example/');
    expect(preventDefault).toHaveBeenCalledTimes(2);
    const second = h.appHandlers.get('second-instance')!;
    expect(second.length).toBeGreaterThan(0);
    for (const handler of second) {
      handler({}, ['app', 'zana-dev://plugin/design-docs/peer/join?d=def']);
      handler({}, ['app', '--no-link']);
    }
    await settle();
  });

  it('delivers an armed deep link to the ready main window and logs delivery failures', async () => {
    const errors = vi.mocked(console.error);
    const link = 'zana-dev://plugin/design-docs/peer/join?d=ready';
    const [openUrl] = h.appHandlers.get('open-url')!;
    const deliveries = () => h.sent.filter(([channel, d]) => channel === IPC.deepLinks.onLink && (d as any).payload === 'ready');

    // Ready window: link is sent to the renderer.
    ctx().markRendererReady(ctx().mainWindow());
    h.sent.length = 0;
    openUrl({ preventDefault: vi.fn() }, link);
    await vi.waitFor(() => expect(deliveries()).toHaveLength(1));
    expect(deliveries()[0][1]).toMatchObject({ pluginId: 'design-docs', route: 'peer/join' });

    // Window dies between readiness and send.
    const alive = h.contentsDestroyed;
    h.contentsDestroyed = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    errors.mockClear();
    openUrl({ preventDefault: vi.fn() }, link);
    await vi.waitFor(() => expect(errors.mock.calls.some(c => String(c[0]).includes('deepLink.deliver'))).toBe(true));
    expect(deliveries()).toHaveLength(1);

    // Window never becomes ready.
    h.contentsDestroyed = () => true;
    errors.mockClear();
    openUrl({ preventDefault: vi.fn() }, link);
    await vi.waitFor(() => expect(errors.mock.calls.some(c => String(c[0]).includes('deepLink.deliver'))).toBe(true));
    expect(deliveries()).toHaveLength(1);
    h.contentsDestroyed = alive;
  });

  it('sends navigation only to the primary window when a project window is open', async () => {
    const primary = ctx().mainWindow();
    expect(ctx().openNewWindow(primary, {})).toBe(false);
    expect(ctx().openNewWindow(primary, 'unknown-project')).toBe(false);
    expect(ctx().openNewWindow(primary, project.id)).toBe(true);
    const secondary = h.lastWin;
    expect(secondary.id).not.toBe(primary.id);
    const primarySend = vi.spyOn(primary.webContents, 'send');
    const secondarySend = vi.spyOn(secondary.webContents, 'send');
    const alive = h.contentsDestroyed;
    try {
      ctx().markRendererReady(primary);
      h.trayDeps!.openScheduler('task');
      h.trayDeps!.focusSession('session', project.id);
      await vi.waitFor(() => expect(primarySend).toHaveBeenCalledWith('app:focusSession', 'session', project.id));
      expect(primarySend).toHaveBeenCalledWith('app:openScheduler', 'task');
      expect(secondarySend).not.toHaveBeenCalledWith('app:openScheduler', 'task');
      expect(secondarySend).not.toHaveBeenCalledWith('app:focusSession', 'session', project.id);
      primarySend.mockImplementationOnce(() => { throw new Error('window closed'); });
      expect(await ctx().sendToMainWindow('app:openScheduler')).toBe(false);
      h.contentsDestroyed = () => true;
      expect(await ctx().sendToMainWindow('app:openScheduler')).toBe(false);
      expect(await ctx().leaveProjectWindow(primary, 'projects')).toBe(false);
    } finally {
      primarySend.mockRestore(); secondarySend.mockRestore(); h.contentsDestroyed = alive;
    }
  });

  it('loads the opener route and requested UI mode in each new shell window', () => {
    const primary = ctx().mainWindow();
    const previousWindow = h.lastWin;
    const renderer = 'http://127.0.0.1:5173';
    const url = new URL(`/projects/${project.id}/scheduler`, renderer);
    url.searchParams.set('ui', 'basic');
    const newWindows = [];
    vi.stubEnv('ELECTRON_RENDERER_URL', renderer);
    primary.webContents.getURL.mockReturnValueOnce(url.href).mockReturnValueOnce(url.href);
    try {
      expect(ctx().openNewWindow(primary, project.id, 'basic')).toBe(true);
      newWindows.push(h.lastWin);
      url.searchParams.set('projectId', project.id);
      expect(h.lastWin.loadURL).toHaveBeenCalledWith(url.href);

      expect(ctx().openNewWindow(primary, project.id, 'advanced')).toBe(true);
      newWindows.push(h.lastWin);
      url.searchParams.delete('ui');
      expect(h.lastWin.loadURL).toHaveBeenCalledWith(url.href);
    } finally {
      for (const win of newWindows) {
        for (const close of h.windowHandlers.get(win)?.get('closed') ?? []) close();
        h.windowHandlers.delete(win);
      }
      h.lastWin = previousWindow;
      vi.unstubAllEnvs();
    }
  });

  it('applies the Glass Mode preference to all loaded macOS workspace windows', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const previousWindow = h.lastWin;
    const config = { ...store.getConfig(), theme: 'light' as const, glassModeEnabled: true };
    const settings = vi.spyOn(store, 'getConfig').mockReturnValue(config);
    const workspaceWindows = [];
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
      expect(ctx().openNewWindow()).toBe(true);
      workspaceWindows.push(h.lastWin);
      expect(ctx().openNewWindow(undefined, project.id)).toBe(true);
      workspaceWindows.push(h.lastWin);
      expect(workspaceWindows[0]).not.toBe(workspaceWindows[1]);

      ctx().refreshWorkspaceVibrancy();
      for (const win of workspaceWindows) {
        expect(win.setVibrancy).not.toHaveBeenCalled();
        win.webContents.emit('did-finish-load');
        expect(win.setVibrancy).toHaveBeenCalledWith('sidebar');
        expect(win.setBackgroundColor).toHaveBeenCalledWith('#00000000');
      }

      settings.mockReturnValue({ ...config, glassModeEnabled: false });
      ctx().refreshWorkspaceVibrancy();
      for (const win of workspaceWindows) {
        expect(win.setVibrancy.mock.calls).toEqual([['sidebar'], [null]]);
        expect(win.setBackgroundColor.mock.calls).toEqual([['#00000000'], ['#f6f8fa']]);
      }
    } finally {
      for (const win of workspaceWindows) {
        for (const close of h.windowHandlers.get(win)?.get('closed') ?? []) close();
        h.windowHandlers.delete(win);
      }
      h.lastWin = previousWindow;
      Object.defineProperty(process, 'platform', platform);
      settings.mockRestore();
    }
  });

  it('quit marks live agents kept when CLI-friendly mode is on and leaves them alone when off (#853)', async () => {
    const c = ctx();
    for (const id of ['q-on', 'q-seat']) {
      c.restoreCapabilities.put({
        id, request: { projectId: project.id, cols: 80, rows: 24, profile: 'codex', ...(id === 'q-seat' ? { cohort: { executionId: 'e1', role: 'worker', slotId: 's', cohortId: 'c', teamId: 't', teamName: 'T' } } : {}) },
        sessionId: `${id}-s`, sessionProfile: 'codex', sessionTitle: 'T', createdAt: Date.now()
      });
      h.ptys.sessions.set(`${id}-s`, sessionFixture({ id: `${id}-s`, projectId: project.id, profile: 'codex', status: 'running', restoreCapabilityId: id }));
    }
    const real = store.getConfig.bind(store);
    const spy = vi.spyOn(store, 'getConfig').mockImplementation(() => ({ ...real(), cliFriendlyModeEnabled: true, confirmQuitOnLiveSessions: false }));
    try {
      const beforeQuit = h.appHandlers.get('before-quit')![0];
      beforeQuit({ preventDefault: vi.fn() });
      await settle();
      beforeQuit({ preventDefault: vi.fn() });
      await settle();
      expect(c.restoreCapabilities.get('q-on')).toMatchObject({ kept: true, exitedAt: expect.any(Number) });
      expect(c.restoreCapabilities.get('q-seat').kept).toBeUndefined();
    } finally { spy.mockRestore(); }
  });

  it('quit marks only the newest 20 keepable local agents open-at-quit and clears earlier markers (#855)', async () => {
    const c = ctx();
    c.restoreCapabilities.put({ id: 'stale', request: { projectId: project.id, cols: 80, rows: 24, profile: 'codex' }, sessionId: 'stale-s', sessionProfile: 'codex', createdAt: 1, exitedAt: 2, kept: true, openAtQuit: 5 });
    // Earlier tests leak live fixtures into the shared ledger; make these the newest so the cap picks them.
    const FUTURE = Date.now() + 1e9;
    const ids: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      const id = `oq-${i}`;
      ids.push(id);
      c.restoreCapabilities.put({ id, request: { projectId: project.id, cols: 80, rows: 24, profile: 'codex' }, sessionId: `${id}-s`, sessionProfile: 'codex', sessionTitle: 'T', createdAt: FUTURE + i });
      h.ptys.sessions.set(`${id}-s`, sessionFixture({ id: `${id}-s`, projectId: project.id, profile: 'codex', status: 'running', restoreCapabilityId: id }));
    }
    c.restoreCapabilities.put({ id: 'oq-shell', request: { projectId: project.id, cols: 80, rows: 24, profile: 'shell' }, sessionId: 'oq-shell-s', sessionProfile: 'shell', createdAt: FUTURE + 5000 });
    h.ptys.sessions.set('oq-shell-s', sessionFixture({ id: 'oq-shell-s', projectId: project.id, profile: 'shell', status: 'running', restoreCapabilityId: 'oq-shell' }));
    const real = store.getConfig.bind(store);
    const spy = vi.spyOn(store, 'getConfig').mockImplementation(() => ({ ...real(), cliFriendlyModeEnabled: true, confirmQuitOnLiveSessions: false }));
    try {
      const beforeQuit = h.appHandlers.get('before-quit')![0];
      beforeQuit({ preventDefault: vi.fn() });
      await settle();
      const marked = ids.filter((id) => c.restoreCapabilities.get(id)?.openAtQuit != null);
      expect(marked).toHaveLength(20);
      expect(marked).toContain('oq-24');
      expect(marked).not.toContain('oq-4');
      expect(c.restoreCapabilities.get('oq-4')).toMatchObject({ kept: true });
      expect(c.restoreCapabilities.get('oq-shell')?.openAtQuit).toBeUndefined();
      expect(c.restoreCapabilities.get('stale')?.openAtQuit).toBeUndefined();
      expect(c.restoreCapabilities.pendingOpenAtQuit.has('oq-24')).toBe(true);
    } finally { spy.mockRestore(); }
  });

  it('quit writes kept + open-at-quit before the exited refresh so the ledger cannot evict the entry (#855)', async () => {
    const c = ctx();
    const FUTURE = Date.now() + 2e9;
    c.restoreCapabilities.put({ id: 'ord-1', request: { projectId: project.id, cols: 80, rows: 24, profile: 'codex' }, sessionId: 'ord-1-s', sessionProfile: 'codex', sessionTitle: 'T', createdAt: FUTURE });
    h.ptys.sessions.set('ord-1-s', sessionFixture({ id: 'ord-1-s', projectId: project.id, profile: 'codex', status: 'running', restoreCapabilityId: 'ord-1' }));
    const calls: string[] = [];
    const realMark = c.restoreCapabilities.markExited.bind(c.restoreCapabilities);
    const realPut = c.restoreCapabilities.put.bind(c.restoreCapabilities);
    const m = vi.spyOn(c.restoreCapabilities, 'markExited').mockImplementation(((...args: any[]) => {
      if (args[0] === 'ord-1-s') calls.push(`mark:${args[2]?.kept}:${args[2]?.openAtQuit != null}`);
      return (realMark as any)(...args);
    }) as any);
    const p = vi.spyOn(c.restoreCapabilities, 'put').mockImplementation(((entry: any) => {
      if (entry?.id === 'ord-1' && entry.exitedAt != null) calls.push('put:exited');
      return realPut(entry);
    }) as any);
    const real = store.getConfig.bind(store);
    const spy = vi.spyOn(store, 'getConfig').mockImplementation(() => ({ ...real(), cliFriendlyModeEnabled: true, confirmQuitOnLiveSessions: false }));
    try {
      const beforeQuit = h.appHandlers.get('before-quit')![0];
      beforeQuit({ preventDefault: vi.fn() });
      await settle();
      expect(calls[0]).toBe('mark:true:true');
      expect(calls.indexOf('put:exited')).toBeGreaterThan(0);
    } finally { spy.mockRestore(); m.mockRestore(); p.mockRestore(); }
  });

  it('quit with CLI-friendly mode off sets no open-at-quit marker (#855)', async () => {
    const c = ctx();
    c.restoreCapabilities.put({ id: 'oq-off', request: { projectId: project.id, cols: 80, rows: 24, profile: 'codex' }, sessionId: 'oq-off-s', sessionProfile: 'codex', createdAt: 9 });
    h.ptys.sessions.set('oq-off-s', sessionFixture({ id: 'oq-off-s', projectId: project.id, profile: 'codex', status: 'running', restoreCapabilityId: 'oq-off' }));
    const real = store.getConfig.bind(store);
    const spy = vi.spyOn(store, 'getConfig').mockImplementation(() => ({ ...real(), cliFriendlyModeEnabled: false, confirmQuitOnLiveSessions: false }));
    try {
      const beforeQuit = h.appHandlers.get('before-quit')![0];
      beforeQuit({ preventDefault: vi.fn() });
      await settle();
      beforeQuit({ preventDefault: vi.fn() });
      await settle();
      expect(c.restoreCapabilities.get('oq-off')?.openAtQuit).toBeUndefined();
    } finally { spy.mockRestore(); }
  });

  it('records the launch permission posture on the restore capability (#855)', async () => {
    const launch = async (profile: string) => ctx().launchAuthorizedTerminal(
      { projectId: project.id, profile, cols: 80, rows: 24 },
      { kind: 'automation', id: 'automation:intent' }
    );
    const claude = await launch('claude');
    expect(ctx().restoreCapabilities.findSession(claude.value.id)?.permissionIntent)
      .toEqual({ permissionMode: 'default', codexSandbox: 'default', codexApproval: 'default', dangerous: false });
    // A harness whose permission flags are not modelled is recorded as dangerous, so it never relaunches unattended.
    const shell = await launch('shell');
    expect(ctx().restoreCapabilities.findSession(shell.value.id)?.permissionIntent?.dangerous).toBe(true);
  });

  it('a launch that fails after spawn keeps the Done entry it was resuming (#855)', async () => {
    const c = ctx();
    c.restoreCapabilities.put({ id: 'done-1', request: { projectId: project.id, cols: 80, rows: 24, profile: 'shell' }, sessionId: 'done-1-s', sessionProfile: 'shell', createdAt: 1, exitedAt: 2, kept: true });
    c.restoreCapabilities.put({ id: 'plain-1', request: { projectId: project.id, cols: 80, rows: 24, profile: 'shell' }, sessionId: 'plain-1-s', sessionProfile: 'shell', createdAt: 1 });
    h.ptys.closeExpected = () => true;
    const original = h.ptys.waitForReady;
    h.ptys.waitForReady = () => Promise.reject(new Error('never ready'));
    try {
      for (const sessionId of ['done-1-s', 'plain-1-s']) {
        const failed = await c.launchAuthorizedTerminal(
          { projectId: project.id, profile: 'shell', cols: 80, rows: 24 },
          { kind: 'interactive-user', id: 'restore:x' },
          { preallocatedSessionId: sessionId }
        ).catch((error: unknown) => ({ ok: false, error }));
        expect(failed.ok).toBe(false);
      }
    } finally { h.ptys.waitForReady = original; delete h.ptys.closeExpected; }
    expect(c.restoreCapabilities.get('done-1')).toMatchObject({ kept: true, exitedAt: 2 });
    // A live (never exited) entry is still dropped, as before.
    expect(c.restoreCapabilities.get('plain-1')).toBeUndefined();
  });

  it('quits without confirmation when configured and releases services and timers', async () => {
    const config = store.getConfig();
    vi.spyOn(store, 'getConfig').mockReturnValue({ ...config, confirmQuitOnLiveSessions: false });
    const beforeQuit = h.appHandlers.get('before-quit')![0];
    beforeQuit({ preventDefault: vi.fn() });
    await settle();
    expect(() => beforeQuit({ preventDefault: vi.fn() })).not.toThrow();
    // The caption-button theme listener is released.
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      h.overlays.length = 0;
      h.nativeTheme.emit('updated');
      expect(h.overlays).toEqual([]);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    }
  });

  it('connects plugin updates and Modern-thread power activity to the production supervisor', async () => {
    const value = { updated: ['fixture'], failed: [] };
    const updateAllPlugins = vi.fn(async () => value);
    const publishSeed = vi.fn(async (_channel: string, _args: unknown[]) => {});
    const noop = () => () => {};
    h.runtimeStart = new Proxy({
      rendererUrl: 'http://127.0.0.1:1/', hostUrl: 'http://127.0.0.1:1', hostId: 'host-test',
      updateAllPlugins, listProjects: async () => [], close: async () => {},
      // Other startup events share this channel and must not consume the simulated seed failure.
      async publishProductEvent(channel: string, args: unknown[]) {
        if (args[0] === AGENT_STATUS_SEED_MARKER) await publishSeed(channel, args);
      }
    }, { get: (target, key) => key === 'then' ? undefined : key in target ? target[key as keyof typeof target] : noop });
    vi.resetModules();
    h.appHandlers.clear();
    h.controlPlaneDeps = undefined;
    const rendererUrl = process.env.ELECTRON_RENDERER_URL;
    delete process.env.ELECTRON_RENDERER_URL;
    try {
      await import('../host.js');
      h.ready!();
      await vi.waitFor(() => expect(h.controlPlaneDeps?.pluginHost, JSON.stringify(vi.mocked(console.error).mock.calls)).toBeDefined(), { timeout: 20000 });
      await expect(h.controlPlaneDeps.pluginHost.updateAll()).resolves.toEqual(value);
      expect(updateAllPlugins).toHaveBeenCalledOnce();
      updateAllPlugins.mockRejectedValueOnce(new Error('plugin host stopped'));
      await expect(h.controlPlaneDeps.pluginHost.updateAll()).rejects.toThrow('plugin host stopped');

      // A forwarder reset re-seeds the server's agent-status cache from live sessions only.
      // Host start fires its own reseed; let it finish so it cannot publish (or coalesce a reset) after the counters below.
      await new Promise(r => setTimeout(r, 100));
      h.ptys.sessions.set('seed-live', sessionFixture({ id: 'seed-live' }));
      const snap = vi.spyOn(ctx().agentStatus, 'snapshot').mockReturnValue([['seed-live', 'idle'], ['seed-dead', 'idle']]);
      try {
        publishSeed.mockClear();
        h.runtimeOptions!.onProductReset!();
        await settle(); // Complete this pass before the next reset can coalesce with it.
        expect(publishSeed).toHaveBeenCalledTimes(1);
        expect(publishSeed).toHaveBeenCalledWith('terminals:onAgentStatus',
          [AGENT_STATUS_SEED_MARKER, expect.any(Number), [['seed-live', 'idle']]]);
        publishSeed.mockRejectedValueOnce(new Error('link down'));
        h.runtimeOptions!.onProductReset!();
        await settle();
        expect(publishSeed).toHaveBeenCalledTimes(2);
      } finally {
        h.ptys.sessions.delete('seed-live');
        snap.mockRestore();
      }

      const observe = vi.spyOn(ctx().keepAwake, 'observe');
      try {
        expect(h.runtimeOptions?.onLocalThreadWork).toBeTypeOf('function');
        h.runtimeOptions!.onLocalThreadWork!(true);
        expect(observe).toHaveBeenLastCalledWith('modern-threads', 'working');
        h.runtimeOptions!.onLocalThreadWork!(false);
        expect(observe).toHaveBeenLastCalledWith('modern-threads', 'idle');
        expect(observe).toHaveBeenCalledTimes(2);
      } finally {
        observe.mockRestore();
      }
    } finally {
      h.appHandlers.get('before-quit')?.[0]?.({ preventDefault: vi.fn() });
      await settle();
      h.runtimeStart = undefined;
      h.runtimeOptions = undefined;
      if (rendererUrl === undefined) delete process.env.ELECTRON_RENDERER_URL;
      else process.env.ELECTRON_RENDERER_URL = rendererUrl;
    }
  }, 30000);

  it('remounts the repair document exactly once after migration succeeds, even at the same dev URL', async () => {
    vi.resetModules();
    h.appHandlers.clear();
    const renderer = 'http://127.0.0.1:5173/';
    vi.stubEnv('ELECTRON_RENDERER_URL', renderer);
    const migrator = await import('@zana-ai/zcc-server/services/harness-routing/migrator');
    const { MigrationRepairRequiredError } = await import('@zana-ai/zcc-server/services/harness-routing/journal');
    const migrate = vi.spyOn(migrator, 'runHarnessRoutingMigration')
      .mockRejectedValueOnce(new MigrationRepairRequiredError('repair required'));
    const previous = h.lastWin;
    try {
      await import('../host.js');
      h.ready!();
      await vi.waitFor(() => expect(h.lastWin).not.toBe(previous));
      const repair = h.lastWin;
      const state = h.ipcHandlers.get(IPC.startup.state)!;
      const retry = h.ipcHandlers.get(IPC.startup.retry)!;
      expect(state().mode).toBe('repair-required');
      expect(repair.loadURL.mock.calls).toEqual([[renderer]]);
      const pending = retry();
      expect(retry()).toBe(pending);
      await expect(pending).resolves.toEqual({ mode: 'ready' });
      expect(h.lastWin).toBe(repair);
      expect(retry()).toEqual({ mode: 'ready' });
      expect(migrate).toHaveBeenCalledTimes(2);
      expect(repair.loadURL.mock.calls).toEqual([[renderer], [renderer]]);
    } finally {
      migrate.mockRestore();
      h.appHandlers.get('before-quit')?.[0]?.({ preventDefault: vi.fn() });
      await settle();
      vi.unstubAllEnvs();
    }
  }, 30000);
});
