/**
 * Project-focus navigation — verify the focusedProjectId round-trip:
 * enter/exit mutate the store AND persist to AppConfig, and the focused
 * project ID is hydrated from config on init.
 *
 * This is a simpler integration-style test that verifies the contract rather
 * than testing the full store state machine (which would require extensive
 * mocking). The windowScope.test.ts already covers the detection logic.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

describe('project-focus navigation contract', () => {
  // Every test below dynamically imports store.ts fresh (vi.resetModules() in
  // afterEach forces this, for state isolation). resetModules() only clears
  // the module-INSTANTIATION cache, not Vite's compiled-code transform cache —
  // so whichever test runs first still pays the one-time COLD TRANSFORM of the
  // ~3600-line store.ts (+ transitive deps), which can push past the default
  // 5s test timeout under full-suite CPU contention (see the identical note
  // in inboxNavigation.test.ts, which shares this exact isolation pattern and
  // hit the same flake). Pay it here instead, in a hook with its own generous
  // timeout, before any test's budget starts ticking. Safe to run before
  // `window` exists — store.ts only touches `window` inside functions guarded
  // by `typeof window`, never at module scope.
  beforeAll(async () => {
    await import('../store.js');
  }, 20_000);

  let mockConfig: {
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    onDidChange: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    mockConfig = {
      get: vi.fn(async () => ({ focusedProjectId: null })),
      set: vi.fn(async () => ({ focusedProjectId: null })),
      onDidChange: vi.fn(() => vi.fn())
    };

    // These tests run in the node environment (no jsdom), so `window` must be
    // hand-rolled. Delegate setTimeout/clearTimeout to the node globals — the
    // store's debounced workspace-mode persist (persistProjectViews) calls
    // window.setTimeout, so a bare object would throw. enterProjectFocus →
    // selectProject touches the project (fire-and-forget), so
    // projects.touch + config are all the IPC surface this exercises.
    globalThis.window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      cc: {
        config: mockConfig,
        ipc: {
          on: vi.fn(() => vi.fn()),
          invoke: vi.fn(),
          send: vi.fn()
        },
        projects: {
          touch: vi.fn(async () => {})
        }
      }
    } as any;
  });

  afterEach(() => {
    delete (globalThis as any).window;
    vi.resetModules();
  });

  it('enterProjectFocus persists focusedProjectId to config', async () => {
    const { useUi } = await import('../store.js');

    useUi.getState().enterProjectFocus('proj-123');

    expect(useUi.getState().focusedProjectId).toBe('proj-123');
    expect(mockConfig.set).toHaveBeenCalledWith({ focusedProjectId: 'proj-123' });
  });

  it('exitProjectFocus clears focusedProjectId and persists null', async () => {
    const { useUi } = await import('../store.js');

    useUi.getState().enterProjectFocus('proj-123');
    mockConfig.set.mockClear();

    useUi.getState().exitProjectFocus();

    expect(useUi.getState().focusedProjectId).toBeNull();
    expect(mockConfig.set).toHaveBeenCalledWith({ focusedProjectId: null });
  });

  it('exitProjectFocus navigates off the project URL onto Agents', async () => {
    const { useUi } = await import('../store.js');
    const { getLastAppNavigatePath, registerAppNavigate } = await import('../lib/app-navigate.js');
    const navigate = vi.fn();
    registerAppNavigate(navigate);

    useUi.getState().enterProjectFocus('proj-123');
    navigate.mockClear();

    useUi.getState().exitProjectFocus();

    expect(useUi.getState().focusedProjectId).toBeNull();
    expect(useUi.getState().nav).toBe('agents');
    expect(getLastAppNavigatePath()).toBe('/agents');
    expect(navigate).toHaveBeenCalledWith('/agents', undefined);

    registerAppNavigate(null);
  });

  it('exitProjectFocus keeps Inbox as Back without sticky project focus', async () => {
    const { useUi } = await import('../store.js');
    const { getLastAppNavigatePath, registerAppNavigate } = await import('../lib/app-navigate.js');
    const navigate = vi.fn();
    registerAppNavigate(navigate);

    useUi.getState().enterProjectFocus('proj-123');
    navigate.mockClear();

    useUi.getState().exitProjectFocus('/inbox');

    expect(useUi.getState().focusedProjectId).toBeNull();
    expect(useUi.getState().nav).toBe('inbox');
    expect(getLastAppNavigatePath()).toBe('/inbox');
    expect(navigate).toHaveBeenCalledWith('/inbox', undefined);

    registerAppNavigate(null);
  });

  it('exitProjectFocus ignores a project Back path', async () => {
    const { useUi } = await import('../store.js');
    const { getLastAppNavigatePath, registerAppNavigate } = await import('../lib/app-navigate.js');
    const navigate = vi.fn();
    registerAppNavigate(navigate);

    useUi.getState().enterProjectFocus('proj-123');
    navigate.mockClear();

    useUi.getState().exitProjectFocus('/projects/proj-123/feed');

    expect(useUi.getState().focusedProjectId).toBeNull();
    expect(useUi.getState().nav).toBe('agents');
    expect(getLastAppNavigatePath()).toBe('/agents');

    registerAppNavigate(null);
  });

  it('enterProjectFocus opens Projects on the Agents board', async () => {
    const { useUi } = await import('../store.js');

    useUi.getState().setProjectView('proj-123', 'explorer');
    useUi.getState().enterProjectFocus('proj-123');

    expect(useUi.getState().nav).toBe('projects');
    expect(useUi.getState().projectView['proj-123']).toBe('agents');
  });

  it('defaults to Home rather than an unfocused Projects board', async () => {
    const { useUi } = await import('../store.js');
    expect(useUi.getState().nav).toBe('home');
    expect(useUi.getState().focusedProjectId).toBeNull();
  });

  it('focusedProjectId can be set and retrieved', async () => {
    const { useUi } = await import('../store.js');

    // Initially null
    expect(useUi.getState().focusedProjectId).toBeNull();

    // Can be set via enterProjectFocus
    useUi.getState().enterProjectFocus('proj-persisted');
    expect(useUi.getState().focusedProjectId).toBe('proj-persisted');
  });

  it('openProjectSettings navigates to that project\'s settings, not global Settings', async () => {
    const { useUi } = await import('../store.js');
    const { getLastAppNavigatePath, registerAppNavigate } = await import('../lib/app-navigate.js');
    const navigate = vi.fn();
    registerAppNavigate(navigate);

    useUi.getState().enterProjectFocus('other-proj');
    useUi.getState().openProjectSettings('proj-settings');

    expect(useUi.getState().nav).toBe('settings');
    expect(useUi.getState().settingsTab).toBe('project');
    expect(useUi.getState().focusedProjectId).toBe('proj-settings');
    expect(useUi.getState().selectedProjectId).toBe('proj-settings');
    expect(getLastAppNavigatePath()).toBe('/projects/proj-settings/settings');
    expect(navigate).toHaveBeenCalledWith('/projects/proj-settings/settings', undefined);

    registerAppNavigate(null);
  });

  describe('toggleSettings (⌘, and the Settings… menu item)', () => {
    async function setup(projectIds: string[] = ['proj-1']) {
      const store = await import('../store.js');
      const nav = await import('../lib/app-navigate.js');
      nav.registerAppNavigate(vi.fn());
      store.useData.setState({
        projects: projectIds.map((id) => ({ id, name: id, path: `/p/${id}` })) as never
      });
      return { useUi: store.useUi, lastPath: nav.getLastAppNavigatePath };
    }

    afterEach(async () => {
      (await import('../lib/app-navigate.js')).registerAppNavigate(null);
    });

    it("drilled into a project, opens that project's Settings", async () => {
      const { useUi, lastPath } = await setup();
      useUi.getState().enterProjectFocus('proj-1');

      useUi.getState().toggleSettings();

      expect(lastPath()).toBe('/projects/proj-1/settings');
      expect(useUi.getState().nav).toBe('settings');
      expect(useUi.getState().settingsTab).toBe('project');
      expect(useUi.getState().focusedProjectId).toBe('proj-1');
    });

    it('not drilled in, opens global Settings', async () => {
      const { useUi, lastPath } = await setup();

      useUi.getState().toggleSettings();

      expect(lastPath()).toBe('/settings');
      expect(useUi.getState().nav).toBe('settings');
      expect(useUi.getState().focusedProjectId).toBeNull();
    });

    it('opens global Settings when the focused project has been removed', async () => {
      const { useUi, lastPath } = await setup([]);
      useUi.getState().enterProjectFocus('gone');

      useUi.getState().toggleSettings();

      expect(lastPath()).toBe('/settings');
    });

    it('closes project Settings back to the project view it came from', async () => {
      const { useUi, lastPath } = await setup();
      useUi.getState().enterProjectFocus('proj-1');
      useUi.getState().setProjectView('proj-1', 'explorer');
      useUi.getState().toggleSettings();

      useUi.getState().toggleSettings();

      expect(lastPath()).toBe('/projects/proj-1/explorer');
      expect(useUi.getState().nav).toBe('projects');
      expect(useUi.getState().focusedProjectId).toBe('proj-1');
    });

    async function routeVisitor() {
      const { createElement } = await import('react');
      const { renderToStaticMarkup } = await import('react-dom/server');
      const { MemoryRouter } = await import('react-router-dom');
      const { useAppSettingsRouteMemory } = await import('../hooks/useAppSettingsRouteMemory.js');
      const Probe = () => { useAppSettingsRouteMemory(); return null; };
      return (path: string) =>
        renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Probe)));
    }

    it('closes project Settings back to the project route it was opened from', async () => {
      const { useUi, lastPath } = await setup();
      const visit = await routeVisitor();
      useUi.getState().enterProjectFocus('proj-1');
      // A route that never writes projectView (a schedule's detail page).
      visit('/projects/proj-1/schedules/sched-1');
      useUi.getState().toggleSettings();
      visit('/projects/proj-1/settings');

      useUi.getState().toggleSettings();

      expect(lastPath()).toBe('/projects/proj-1/schedules/sched-1');
      expect(useUi.getState().nav).toBe('projects');
      expect(useUi.getState().focusedProjectId).toBe('proj-1');
    });

    it("closes project Settings back to the project's Inbox it was opened from", async () => {
      const { useUi, lastPath } = await setup();
      const visit = await routeVisitor();
      useUi.getState().enterProjectFocus('proj-1');
      useUi.getState().setNav('inbox');
      expect(lastPath()).toBe('/projects/proj-1/inbox');
      visit(lastPath()!);
      useUi.getState().toggleSettings();
      expect(lastPath()).toBe('/projects/proj-1/settings');
      visit(lastPath()!);

      useUi.getState().toggleSettings();

      expect(lastPath()).toBe('/projects/proj-1/inbox');
      expect(useUi.getState().nav).toBe('inbox');
      expect(useUi.getState().focusedProjectId).toBe('proj-1');
    });

    it('keeps History on the project rail only when a project is focused', async () => {
      const { useUi, lastPath } = await setup();
      useUi.getState().setNav('conversation-history');
      expect(lastPath()).toBe('/history');
      useUi.getState().enterProjectFocus('proj-1');
      useUi.getState().setNav('conversation-history');
      expect(lastPath()).toBe('/projects/proj-1/history');
      expect(useUi.getState().focusedProjectId).toBe('proj-1');
    });

    it('opens the cross-project Inbox when not drilled in or the focus is stale', async () => {
      const { useUi, lastPath } = await setup();
      useUi.getState().setNav('inbox');
      expect(lastPath()).toBe('/inbox');

      useUi.setState({ focusedProjectId: 'gone' });
      useUi.getState().setNav('inbox');
      expect(lastPath()).toBe('/inbox');
    });

    it("ignores a remembered route from another project and uses this project's view", async () => {
      const { useUi, lastPath } = await setup(['proj-1', 'proj-2']);
      const visit = await routeVisitor();
      visit('/projects/proj-2/terminals');
      useUi.getState().enterProjectFocus('proj-1');
      useUi.getState().setProjectView('proj-1', 'explorer');
      useUi.getState().openProjectSettings('proj-1');
      visit('/projects/proj-1/settings');

      useUi.getState().toggleSettings();

      expect(lastPath()).toBe('/projects/proj-1/explorer');
    });

    it("closes to the project's Agents board when it has no remembered view", async () => {
      const { useUi, lastPath } = await setup();
      useUi.getState().openProjectSettings('proj-1');

      useUi.getState().toggleSettings();

      expect(lastPath()).toBe('/projects/proj-1');
      expect(useUi.getState().nav).toBe('projects');
    });

    it('closes global Settings to the remembered app route, not always Home', async () => {
      const { useUi, lastPath } = await setup();
      const visit = await routeVisitor();
      visit('/inbox');
      useUi.getState().toggleSettings();
      visit('/settings');

      useUi.getState().toggleSettings();

      expect(lastPath()).toBe('/inbox');
      expect(useUi.getState().nav).toBe('inbox');
    });
  });

  it('selectProject mirrors lastProjectId into the data store and config immediately', async () => {
    const { useUi, useData } = await import('../store.js');

    useUi.getState().selectProject('proj-last');

    expect(useUi.getState().selectedProjectId).toBe('proj-last');
    expect(useData.getState().lastProjectId).toBe('proj-last');
    expect(mockConfig.set).toHaveBeenCalledWith({ lastProjectId: 'proj-last' });
  });

  it('setProjectExpanded and toggleProjectExpanded persist projectExpanded to config', async () => {
    vi.useFakeTimers();
    globalThis.window.setTimeout = globalThis.setTimeout.bind(globalThis);
    globalThis.window.clearTimeout = globalThis.clearTimeout.bind(globalThis);
    try {
      const { useUi } = await import('../store.js');

      useUi.getState().setProjectExpanded('proj-1', false);
      expect(useUi.getState().projectExpanded['proj-1']).toBe(false);
      vi.advanceTimersByTime(200);
      expect(mockConfig.set).toHaveBeenCalledWith({ projectExpanded: { 'proj-1': false } });

      mockConfig.set.mockClear();
      useUi.getState().toggleProjectExpanded('proj-1');
      expect(useUi.getState().projectExpanded['proj-1']).toBe(true);
      vi.advanceTimersByTime(200);
      expect(mockConfig.set).toHaveBeenCalledWith({ projectExpanded: { 'proj-1': true } });
    } finally {
      vi.useRealTimers();
    }
  });

});
