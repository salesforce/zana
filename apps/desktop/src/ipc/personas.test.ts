import { beforeEach, describe, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => ({ customViewsEnabled: false }));
vi.mock('@zana-ai/zcc-server/services/projects/store', () => ({ store: { getConfig: () => settings } }));

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
  BrowserWindow: { getFocusedWindow: () => null }
}));
vi.mock('@zana-ai/zcc-server/services/agents/squad-bundle', () => ({
  buildSquadBundle: vi.fn(),
  validateSquadBundle: vi.fn()
}));

describe('registerPersonasIpc plugin contribution bridge', () => {
  beforeEach(() => vi.resetModules());

  it('shares the bounded view assistant across native IPC, the Settings tester and desktop-backed browsers', async () => {
    const { bindIpcCtx } = await import('./ctx.js');
    const { registerPersonasIpc } = await import('./personas.js');
    const { invokeSharedProduct } = await import('./shared-product-registry.js');
    const { ipcMain } = await import('electron');
    const { IPC } = await import('@zana-ai/zcc-desktop-contract');
    const get = vi.fn(() => ({ id: 'builtin:customize-view', provider: 'openai', model: 'gpt-4o' }));
    const run = vi.fn(async () => ({ ok: true, text: '{}', ms: 1, provider: 'openai' }));
    const events = { on: vi.fn() };
    bindIpcCtx({ personas: events, teams: events, quickPrompts: events,
      promptRegistry: { ...events, get }, llmService: { run }, safeSend: vi.fn() } as any);
    registerPersonasIpc();
    const vars = { request: 'Rename', view: JSON.stringify({ name: 'Sales', home: null, destinations: [], bots: [], canEditBots: false, showContext: null }) };
    const testChannel = vi.mocked(ipcMain.handle).mock.calls.findLast(([name]) => name === IPC.llmPrompts.test)!;
    settings.customViewsEnabled = false;
    await expect(testChannel[1]({} as never, 'builtin:customize-view', vars)).resolves.toMatchObject({ ok: true });
    await expect(invokeSharedProduct({ method: 'llmPrompts.customizeView', args: [vars] })).resolves.toMatchObject({ ok: true });
    await expect(invokeSharedProduct({ method: 'llmPrompts.customizeView', args: [{ view: '{}', request: ' ' }] }))
      .resolves.toMatchObject({ ok: false });
    expect(get).toHaveBeenCalledWith('builtin:customize-view');
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-4o' }), vars);
    const ordinary = { id: 'meeting-notes', provider: 'openai', model: 'gpt-4o' };
    get.mockReturnValueOnce(ordinary);
    settings.customViewsEnabled = false;
    await expect(testChannel[1]({} as never, ordinary.id, { notes: 'Review' })).resolves.toMatchObject({ ok: true });
    expect(run).toHaveBeenLastCalledWith(ordinary, { notes: 'Review' });
  });

  it('forwards a plugin persona/team contribution to the host-stamped registry, rejecting a missing pluginId', async () => {
    const { bindIpcCtx } = await import('./ctx.js');
    const { registerPersonasIpc } = await import('./personas.js');
    const { invokeSharedProduct } = await import('./shared-product-registry.js');

    const setPersonas = vi.fn();
    const setTeams = vi.fn();
    bindIpcCtx({
      personas: { on: vi.fn(), list: vi.fn(() => []) },
      teams: { on: vi.fn(), list: vi.fn(() => []) },
      quickPrompts: { on: vi.fn(), list: vi.fn(() => []) },
      promptRegistry: { on: vi.fn(), list: vi.fn(() => []) },
      personaTeamRegistry: { setPersonas, setTeams },
      safeSend: vi.fn()
    } as any);

    registerPersonasIpc();

    await expect(
      invokeSharedProduct({ method: 'personas.contribute', args: ['pr-monitor', [{ id: 'reviewer', name: 'Reviewer' }]] })
    ).resolves.toEqual({ ok: true, value: true });
    expect(setPersonas).toHaveBeenCalledWith('pr-monitor', [{ id: 'reviewer', name: 'Reviewer' }]);

    await expect(
      invokeSharedProduct({ method: 'teams.contribute', args: ['pr-monitor', [{ id: 'squad', name: 'Squad' }]] })
    ).resolves.toEqual({ ok: true, value: true });
    expect(setTeams).toHaveBeenCalledWith('pr-monitor', [{ id: 'squad', name: 'Squad' }]);

    await expect(
      invokeSharedProduct({ method: 'personas.contribute', args: ['', []] })
    ).resolves.toEqual({ ok: false, code: 'INVALID', message: 'pluginId is required' });
    await expect(
      invokeSharedProduct({ method: 'teams.contribute', args: ['  ', []] })
    ).resolves.toEqual({ ok: false, code: 'INVALID', message: 'pluginId is required' });
    expect(setPersonas).toHaveBeenCalledTimes(1);
    expect(setTeams).toHaveBeenCalledTimes(1);
  });
});

describe('registerPersonasIpc load warnings', () => {
  beforeEach(() => vi.resetModules());

  it('returns store warnings, takes no parameters, and degrades to []', async () => {
    const { bindIpcCtx } = await import('./ctx.js');
    const { registerPersonasIpc } = await import('./personas.js');
    const { ipcMain } = await import('electron');
    const { IPC } = await import('@zana-ai/zcc-desktop-contract');
    const warnings = [{ file: 'bad.json', source: 'user', reason: 'malformed_json' }];
    const loadWarnings = vi.fn(() => warnings);
    bindIpcCtx({
      personas: { on: vi.fn(), list: vi.fn(() => []), loadWarnings },
      teams: { on: vi.fn(), list: vi.fn(() => []) },
      quickPrompts: { on: vi.fn(), list: vi.fn(() => []) },
      promptRegistry: { on: vi.fn(), list: vi.fn(() => []) },
      safeSend: vi.fn()
    } as any);
    registerPersonasIpc();
    expect(IPC.personas.loadWarnings).toBe('personas:loadWarnings');

    // Foreign renderer-supplied arguments never reach the store.
    const call = (...args: unknown[]) => {
      const entry = (ipcMain.handle as any).mock.calls.filter((c: unknown[]) => c[0] === IPC.personas.loadWarnings).at(-1);
      return entry[1]({}, ...args);
    };
    await expect(call('../../etc', { projectId: 'x' })).resolves.toEqual(warnings);
    expect(loadWarnings).toHaveBeenCalledTimes(1);
    expect(loadWarnings).toHaveBeenCalledWith();

    loadWarnings.mockImplementationOnce(() => { throw new Error('boom'); });
    await expect(call()).resolves.toEqual([]);
  });

  it('is reachable by a remote host through the shared-product registry with no renderer args', async () => {
    const { bindIpcCtx } = await import('./ctx.js');
    const { registerPersonasIpc } = await import('./personas.js');
    const { invokeSharedProduct } = await import('./shared-product-registry.js');
    const warnings = [{ file: 'bad.json', source: 'user', reason: 'malformed_json' }];
    const loadWarnings = vi.fn(() => warnings);
    bindIpcCtx({
      personas: { on: vi.fn(), list: vi.fn(() => []), loadWarnings },
      teams: { on: vi.fn(), list: vi.fn(() => []) },
      quickPrompts: { on: vi.fn(), list: vi.fn(() => []) },
      promptRegistry: { on: vi.fn(), list: vi.fn(() => []) },
      safeSend: vi.fn()
    } as any);
    registerPersonasIpc();
    await expect(invokeSharedProduct({ method: 'personas.loadWarnings', args: ['../../etc'] })).resolves.toEqual(warnings);
    expect(loadWarnings).toHaveBeenCalledWith();
    loadWarnings.mockImplementationOnce(() => { throw new Error('boom'); });
    await expect(invokeSharedProduct({ method: 'personas.loadWarnings', args: [] })).resolves.toEqual([]);
  });
});

describe('registerPersonasIpc LLM provider statuses', () => {
  beforeEach(() => vi.resetModules());

  it('returns provider statuses and degrades to claude-cli on failure', async () => {
    const { bindIpcCtx } = await import('./ctx.js');
    const { registerPersonasIpc } = await import('./personas.js');
    const { ipcMain } = await import('electron');
    const { IPC } = await import('@zana-ai/zcc-desktop-contract');
    const statuses = [
      { id: 'claude-cli', available: true },
      { id: 'codex', available: false, reason: 'not-signed-in' }
    ];
    const providerStatuses = vi.fn(async () => statuses);
    const events = { on: vi.fn() };
    bindIpcCtx({
      personas: events,
      teams: events,
      quickPrompts: events,
      promptRegistry: events,
      llmService: { providerStatuses },
      safeSend: vi.fn()
    } as any);
    registerPersonasIpc();

    const entry = vi.mocked(ipcMain.handle).mock.calls.findLast(([name]) => name === IPC.llmPrompts.providers)!;
    await expect(entry[1]({} as never)).resolves.toEqual(statuses);
    expect(providerStatuses).toHaveBeenCalledTimes(1);

    providerStatuses.mockRejectedValueOnce(new Error('probe failed'));
    await expect(entry[1]({} as never)).resolves.toEqual([{ id: 'claude-cli', available: true }]);
  });
});

