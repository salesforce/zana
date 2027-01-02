// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
const config = vi.hoisted(() => ({ value: {} as Record<string, unknown>, changed: null as null | ((value: any) => void), set: null as null | ((patch: unknown) => Promise<unknown>) }));
const inbox = vi.hoisted(() => ({ desktop: true, append: vi.fn() }));
vi.mock('../lib/app-surface.js', () => ({ hasDesktopBridge: () => inbox.desktop }));
vi.mock('../lib/product-client.js', () => ({ product: new Proxy({}, { get: (_target, group) => new Proxy({}, {
  get: (_target, method) => {
    if (group === 'inbox' && method === 'onAppended') return inbox.append;
    if (method === 'groups') return { list: async () => [], onChanged: () => () => {} };
    if (group === 'config' && method === 'get') return async () => config.value;
    if (group === 'config' && method === 'set') return (patch: unknown) => config.set ? config.set(patch) : Promise.resolve();
    if (group === 'config' && method === 'onChanged') return (listener: any) => { config.changed = listener; return () => {}; };
    if (String(method).startsWith('on')) return () => () => {};
    if (method === 'history') return async () => ({ entries: [] });
    if (method === 'getReadState') return async () => ({ readIds: {}, migratedFromLocalStorage: true });
    if (method === 'consumeWhatsNew') return async () => null;
    return async () => [];
  }
}) }) }));
import { useData, useUi } from '../store.js';
afterEach(() => vi.restoreAllMocks());

it.each([true, false])('restores terminal sessions only in the primary window (secondary=%s)', async secondary => {
  const original = useData.getState().restoreSessions;
  const restoreSessions = vi.fn(async () => {});
  vi.stubGlobal('cc', { windows: { secondary } });
  useData.setState({ restoreSessions });
  try {
    await useData.getState().init();
    expect(restoreSessions).toHaveBeenCalledTimes(secondary ? 0 : 1);
  } finally {
    useData.setState({ restoreSessions: original });
    vi.unstubAllGlobals();
  }
});

it.each(['board', 'list', 'flow', 'plugin:city/world', 'invalid', undefined])('hydrates only valid saved Agents views: %s', async preferred => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  config.value = { agentsBoardView: preferred, walkthroughCompleted: true, setupDismissed: true };
  useUi.setState({ agentsBoardView: 'board' });
  await useData.getState().init();
  expect(useData.getState().configLoaded).toBe(true);
  expect(useUi.getState().agentsBoardView).toBe(['board', 'list', 'flow', 'plugin:city/world'].includes(preferred ?? '') ? preferred : 'board');
});


it.each([undefined, true, false])('hydrates thread tabs with default enabled: %s', async enabled => {
  config.value = { threadTabsEnabled: enabled, walkthroughCompleted: true, setupDismissed: true };
  await useData.getState().init();
  expect(useData.getState().threadTabsEnabled).toBe(enabled ?? true);
  config.changed?.({ ...config.value, threadTabsEnabled: false });
  expect(useData.getState().threadTabsEnabled).toBe(false);
  config.changed?.({ ...config.value, threadTabsEnabled: true });
  expect(useData.getState().threadTabsEnabled).toBe(true);
  useData.getState().setThreadTabsEnabled(false);
  expect(useData.getState().threadTabsEnabled).toBe(false);
});


it.each([undefined, true, false])('hydrates dockable thread tools with default enabled: %s', async enabled => {
  config.value = { dockableThreadToolsEnabled: enabled, walkthroughCompleted: true, setupDismissed: true };
  await useData.getState().init();
  expect(useData.getState().dockableThreadToolsEnabled).toBe(enabled ?? true);
  config.changed?.({ ...config.value, dockableThreadToolsEnabled: false });
  expect(useData.getState().dockableThreadToolsEnabled).toBe(false);
  config.changed?.({ ...config.value, dockableThreadToolsEnabled: true });
  expect(useData.getState().dockableThreadToolsEnabled).toBe(true);
  useData.getState().setDockableThreadToolsEnabled(false);
  expect(useData.getState().dockableThreadToolsEnabled).toBe(false);
});

it.each(['glassModeEnabled'] as const)('defaults %s to off and mirrors config changes from other windows', async key => {
  config.value = { walkthroughCompleted: true, setupDismissed: true };
  await useData.getState().init();
  expect(useData.getState()[key]).toBe(false);
  config.changed?.({ ...config.value, [key]: true });
  expect(useData.getState()[key]).toBe(true);
  config.changed?.({ ...config.value, [key]: false });
  expect(useData.getState()[key]).toBe(false);
  config.value = { ...config.value, [key]: true };
  await useData.getState().init();
  expect(useData.getState()[key]).toBe(true);
});
it('hydrates and live-syncs projectExpanded and collapsedSections from config', async () => {
  config.value = {
    collapsedSections: { 'sidebar:machine:local': true },
    projectExpanded: { 'proj-1': false, 'local:default': false },
    walkthroughCompleted: true,
    setupDismissed: true
  };
  await useData.getState().init();
  expect(useUi.getState().collapsedSections).toEqual({ 'sidebar:machine:local': true });
  expect(useUi.getState().projectExpanded).toEqual({ 'proj-1': false, 'local:default': false });

  config.changed?.({
    ...config.value,
    collapsedSections: {},
    projectExpanded: { 'proj-1': true }
  });
  expect(useUi.getState().collapsedSections).toEqual({});
  expect(useUi.getState().projectExpanded).toEqual({ 'proj-1': true });
});

it('migrates a legacy collapse key once, letting an existing new key win', () => {
  useUi.setState({ collapsedSections: { 'sidebar:machine:host-1': true } });
  const before = useUi.getState();
  useUi.getState().migrateSectionKey('sidebar:machine:absent', 'sidebar:machine:local');
  useUi.getState().migrateSectionKey('sidebar:machine:host-1', 'sidebar:machine:host-1');
  expect(useUi.getState()).toBe(before);
  useUi.getState().migrateSectionKey('sidebar:machine:host-1', 'sidebar:machine:local');
  expect(useUi.getState().collapsedSections).toEqual({ 'sidebar:machine:local': true });
  useUi.setState({ collapsedSections: { 'sidebar:machine:host-1': true, 'sidebar:machine:local': false } });
  useUi.getState().migrateSectionKey('sidebar:machine:host-1', 'sidebar:machine:local');
  expect(useUi.getState().collapsedSections).toEqual({ 'sidebar:machine:local': false });
});

it('keeps local disclosure maps while a debounced write is pending', async () => {
  // Let debounced writes from earlier tests land so init hydrates from config.
  await new Promise(resolve => setTimeout(resolve, 250));
  config.value = { collapsedSections: {}, projectExpanded: {}, walkthroughCompleted: true, setupDismissed: true };
  await useData.getState().init();
  vi.useFakeTimers();
  try {
    useUi.getState().setProjectExpanded('proj-a', true);
    useUi.getState().toggleSection('sec-a');
    config.changed?.({ ...config.value, hideIdleProjects: true });
    expect(useUi.getState().projectExpanded).toEqual({ 'proj-a': true });
    expect(useUi.getState().collapsedSections).toEqual({ 'sec-a': true });
    expect(useUi.getState().hideIdleProjects).toBe(true);
    vi.advanceTimersByTime(250);
    await vi.waitFor(() => {
      config.changed?.({ ...config.value, projectExpanded: { 'proj-b': false }, collapsedSections: {} });
      expect(useUi.getState().projectExpanded).toEqual({ 'proj-b': false });
      expect(useUi.getState().collapsedSections).toEqual({});
    });
  } finally {
    vi.useRealTimers();
  }
});

it('keeps local disclosure maps while the config write is still in flight', async () => {
  await new Promise(resolve => setTimeout(resolve, 250));
  config.value = { collapsedSections: {}, projectExpanded: {}, walkthroughCompleted: true, setupDismissed: true };
  await useData.getState().init();
  const settle: Array<(ok: boolean) => void> = [];
  const patches: unknown[] = [];
  config.set = patch => { patches.push(patch); return new Promise((resolve, reject) => settle.push(ok => ok ? resolve(undefined) : reject(new Error('write failed')))); };
  vi.useFakeTimers();
  try {
    useUi.getState().setProjectExpanded('proj-a', true);
    useUi.getState().toggleSection('sec-a');
    vi.advanceTimersByTime(250);
    await vi.waitFor(() => expect(settle).toHaveLength(2));
    // Debounce has fired but neither write has settled: a stale broadcast must not win.
    config.changed?.({ ...config.value, projectExpanded: {}, collapsedSections: {} });
    expect(useUi.getState().projectExpanded).toEqual({ 'proj-a': true });
    expect(useUi.getState().collapsedSections).toEqual({ 'sec-a': true });
    useUi.getState().setProjectExpanded('proj-b', false);
    vi.advanceTimersByTime(250);
    await vi.waitFor(() => expect(patches.at(-1)).toEqual({ projectExpanded: { 'proj-a': true, 'proj-b': false } }));
    settle.forEach((done, index) => done(index !== 1));
    await vi.waitFor(() => {
      config.changed?.({ ...config.value, projectExpanded: { 'proj-c': true }, collapsedSections: { 'sec-b': true } });
      expect(useUi.getState().projectExpanded).toEqual({ 'proj-c': true });
      expect(useUi.getState().collapsedSections).toEqual({ 'sec-b': true });
    });
  } finally {
    config.set = null;
    vi.useRealTimers();
  }
});

it('moves the latest projectExpanded toggle to the end and caps the map', () => {
  const seeded: Record<string, boolean> = {};
  for (let i = 0; i < 200; i += 1) seeded[`p${i}`] = true;
  useUi.setState({ projectExpanded: seeded });
  useUi.getState().setProjectExpanded('p0', false);
  expect(Object.keys(useUi.getState().projectExpanded).at(-1)).toBe('p0');
  useUi.getState().toggleProjectExpanded('fresh');
  const keys = Object.keys(useUi.getState().projectExpanded);
  expect(keys).toHaveLength(200);
  expect(keys.at(-1)).toBe('fresh');
  expect(useUi.getState().projectExpanded.p1).toBeUndefined();
});


it.each(['accept-edits', 'auto', 'full', null, undefined])('hydrates and synchronizes shared thread permissions: %s', async mode => {
  config.value = { defaultThreadPermissionMode: mode, walkthroughCompleted: true, setupDismissed: true };
  await useData.getState().init();
  expect(useData.getState().defaultThreadPermissionMode).toBe(mode ?? null);
  config.changed?.({ ...config.value, defaultThreadPermissionMode: 'full' });
  expect(useData.getState().defaultThreadPermissionMode).toBe('full');
  config.changed?.({ ...config.value, defaultThreadPermissionMode: null });
  expect(useData.getState().defaultThreadPermissionMode).toBeNull();
});

it('hydrates dismissed worker exits, dropping non-string entries, and ignores a missing list', async () => {
  config.value = { dismissedWorkerExits: ['w1', 5, 'w2'], walkthroughCompleted: true, setupDismissed: true };
  await useData.getState().init();
  expect(useUi.getState().dismissedWorkerExits).toEqual(['w1', 'w2']);
  config.value = { walkthroughCompleted: true, setupDismissed: true };
  await useData.getState().init();
  expect(useUi.getState().dismissedWorkerExits).toEqual(['w1', 'w2']);
});

it('leaves loud alerts to Electron while preserving background notifications on the web', async () => {
  const notify = vi.fn();
  vi.stubGlobal('Notification', class { constructor(...args: unknown[]) { notify(...args); } });
  vi.stubGlobal('cc', { windows: { secondary: true } });
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  try {
    await useData.getState().init();
    const [append] = inbox.append.mock.lastCall!;
    const entry = { projectId: 'project', ts: 1, docs: [], notify: 'loud', subject: 'Ready', comments: 'Review' };
    append({ ...entry, id: 'desktop' });
    expect(notify).not.toHaveBeenCalled();
    inbox.desktop = false;
    append({ ...entry, id: 'quiet', notify: 'quiet' });
    visibility.mockReturnValue('visible');
    append({ ...entry, id: 'visible' });
    expect(notify).not.toHaveBeenCalled();
    visibility.mockReturnValue('hidden');
    append({ ...entry, id: 'web' });
    expect(notify).toHaveBeenCalledExactlyOnceWith('Ready', { body: 'Review' });
  } finally {
    inbox.desktop = true;
    vi.unstubAllGlobals();
  }
});

it('saves, hydrates and live-syncs the pinned-only sections', async () => {
  await new Promise(resolve => setTimeout(resolve, 250));
  config.value = { pinnedOnlySections: { 'view-a': true }, walkthroughCompleted: true, setupDismissed: true };
  await useData.getState().init();
  expect(useUi.getState().pinnedOnlySections).toEqual({ 'view-a': true });
  const patches: unknown[] = [];
  config.set = async patch => { patches.push(patch); };
  vi.useFakeTimers();
  try {
    const before = useUi.getState().pinnedOnlySections;
    useUi.getState().setSectionPinnedOnly('view-a', true);
    expect(useUi.getState().pinnedOnlySections).toBe(before);
    useUi.getState().setSectionPinnedOnly('view-b', true);
    useUi.getState().setSectionPinnedOnly('view-a', false);
    config.changed?.({ ...config.value, pinnedOnlySections: {} });
    expect(useUi.getState().pinnedOnlySections).toEqual({ 'view-b': true });
    vi.advanceTimersByTime(250);
    await vi.waitFor(() => expect(patches).toEqual([{ pinnedOnlySections: { 'view-b': true } }]));
    await vi.waitFor(() => {
      config.changed?.({ ...config.value, pinnedOnlySections: { 'view-c': true } });
      expect(useUi.getState().pinnedOnlySections).toEqual({ 'view-c': true });
    });
    config.changed?.({ ...config.value, pinnedOnlySections: undefined });
    expect(useUi.getState().pinnedOnlySections).toEqual({});
  } finally {
    config.set = null;
    vi.useRealTimers();
  }
});

it('sets a section collapsed only when that changes it, and caps the pinned-only map', () => {
  useUi.setState({ collapsedSections: {}, pinnedOnlySections: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`p${i}`, true])) });
  const before = useUi.getState().collapsedSections;
  useUi.getState().setSectionCollapsed('sec', false);
  expect(useUi.getState().collapsedSections).toBe(before);
  useUi.getState().setSectionCollapsed('sec', true);
  expect(useUi.getState().collapsedSections).toEqual({ sec: true });
  useUi.getState().setSectionPinnedOnly('fresh', true);
  const keys = Object.keys(useUi.getState().pinnedOnlySections);
  expect(keys).toHaveLength(200);
  expect(keys.at(-1)).toBe('fresh');
  expect(keys).not.toContain('p0');
});
