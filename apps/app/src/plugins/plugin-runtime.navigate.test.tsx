import { listRecordConversations } from '../lib/record-conversations.js';
vi.mock('../lib/record-conversations.js', async (original) => ({
  ...await original<typeof import('../lib/record-conversations.js')>(), listRecordConversations: vi.fn(async () => [])
}));
import { registerThreadContextTarget } from './thread-context-target.js';
import { ComposerApiContext, setActiveComposerApi } from './plugin-composer-api.js';
import { ThreadPanelOwnerProvider } from './thread-panel-owner.js';
/**
 * @vitest-environment happy-dom
 */
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginSdkApp, ZccContext, ZccNavigate } from '@zana-ai/zcc-plugin-sdk/app';
import type { ReactNode } from 'react';

const pageActions = vi.hoisted(() => [{ pluginId: 'notes', id: 'outline', title: 'Outline', scopes: ['plugin-page'] }]);
vi.mock('./plugin-slots.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./plugin-slots.js')>()),
  listThreadPanelActions: () => pageActions
}));

import { registerAppNavigate } from '@/lib/app-navigate';
import { installPluginRuntime, openPluginSettings } from './plugin-runtime.js';
import { PluginRuntimeContext } from './PluginSlotBoundary.js';
import { onPluginPanelAgentRequest } from './plugin-panel-agent.js';
import { parsePanelAgentTarget } from './plugin-panel-agent.js';
import { getPluginPageContext, onPluginPanelToolRequest, PluginPagePanelProvider } from './plugin-page-panel.js';
import { OPEN_IN_APP_BROWSER_EVENT } from '../lib/in-app-browser-link-preference.js';

afterEach(cleanup);

function renderRuntime(pluginId: string, wrap: (children: ReactNode) => ReactNode = (children) => children) {
  installPluginRuntime();
  const runtime = (globalThis as { __ZCC_PLUGIN_RUNTIME__?: PluginSdkApp }).__ZCC_PLUGIN_RUNTIME__!;
  let navigate: ZccNavigate | null = null;
  let context: ZccContext | null = null;
  function Probe() {
    navigate = runtime.useZccNavigate();
    context = runtime.useZccContext();
    return null;
  }
  render(
    <MemoryRouter initialEntries={['/']}>
      {wrap(
        <PluginRuntimeContext.Provider value={{ pluginId, generation: 0 }}>
          <Probe />
        </PluginRuntimeContext.Provider>
      )}
    </MemoryRouter>
  );
  return { navigate: navigate!, context: context! };
}

function renderNavigate(pluginId: string): ZccNavigate {
  return renderRuntime(pluginId).navigate;
}

it('requests a browser only from the plugin that owns the page panel', () => {
  const page = { pluginId: 'notes', page: 'main' };
  const beside = (children: ReactNode) => <PluginPagePanelProvider page={page} browserOwnerId="plugin-panel:notes:main">
    {children}
  </PluginPagePanelProvider>;
  const url = 'https://example.com/docs';
  const open = vi.fn((event: Event) => { event.preventDefault(); });
  Object.assign(window, { cc: { browser: {} } });
  window.addEventListener(OPEN_IN_APP_BROWSER_EVENT, open);
  try {
    expect(renderNavigate('notes').openPanelBrowser?.(url)).toBe(false);
    expect(renderRuntime('other', beside).navigate.openPanelBrowser?.(url)).toBe(false);
    expect(renderRuntime('notes', beside).navigate.openPanelBrowser?.(url)).toBe(true);
    expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      detail: { url, ownerId: 'plugin-panel:notes:main' }
    }));
  } finally {
    window.removeEventListener(OPEN_IN_APP_BROWSER_EVENT, open);
    Reflect.deleteProperty(window, 'cc');
  }
});

describe('navigate.openPanelAgent', () => {
  it('publishes current page context only for the enclosing plugin page', () => {
    const page = { pluginId: 'notes', page: 'main' };
    const beside = (children: ReactNode) => <PluginPagePanelProvider page={page}>{children}</PluginPagePanelProvider>;
    const context = { title: 'Current document', resourceId: 'doc-a', mention: { providerId: 'doc', itemId: 'doc-a' } };
    const owner = renderRuntime('notes', beside).navigate;
    owner.setPageContext?.(context);
    expect(getPluginPageContext(page)).toEqual(context);
    cleanup();
    renderRuntime('other', beside).navigate.setPageContext?.({ title: 'Wrong plugin' });
    expect(getPluginPageContext(page)).toEqual(context);
    owner.setPageContext?.(null);
    expect(getPluginPageContext(page)).toBeNull();
    cleanup();
    renderNavigate('notes').setPageContext?.({ title: 'No enclosing page' });
    expect(getPluginPageContext(page)).toBeNull();
  });

  it('accepts bounded selection snapshots and drops malformed metadata', () => {
    const selection = { version: 1, path: 'README.md', text: 'Selected passage' };
    expect(parsePanelAgentTarget({ draft: { prompt: 'Explain', selection } })).toEqual({ draft: 'Explain', selection });
    expect(parsePanelAgentTarget({ draft: { prompt: 'Explain', selection: { ...selection, startLine: -1 } } })).toEqual({ draft: 'Explain' });
    expect(parsePanelAgentTarget({ draft: { prompt: 'Explain', selection: { ...selection, text: 'x'.repeat(100001) } } })).toEqual({ draft: 'Explain' });
    const reference = { version: 1, label: 'Log', text: 'snapshot' };
    expect(parsePanelAgentTarget({ draft: { prompt: 'Explain', selection, references: [reference] } })).toEqual({ draft: 'Explain', selection, references: [reference] });
    expect(parsePanelAgentTarget({ draft: { prompt: 'Explain', selection, references: Array(24).fill(reference) } })).toBeNull();
    expect(parsePanelAgentTarget({ draft: { prompt: 'Explain', selection, references: Array(4).fill({ ...reference, text: 'x'.repeat(100000) }) } })).toBeNull();
  });
  it('reports false when no side panel listens for the plugin', () => {
    expect(renderNavigate('notes').openPanelAgent({ threadId: 'thread-1', title: 'Doc' })).toBe(false);
  });

  it("asks the plugin's own layout to show the conversation", () => {
    const show = vi.fn();
    const other = vi.fn();
    const offOther = onPluginPanelAgentRequest('tasks', other);
    const off = onPluginPanelAgentRequest('notes', show);
    try {
      expect(renderNavigate('notes').openPanelAgent({ threadId: 'thread-1', title: 'Doc' })).toBe(true);
      expect(show).toHaveBeenCalledWith({ threadId: 'thread-1', title: 'Doc' });
      expect(other).not.toHaveBeenCalled();
    } finally {
      off();
      offOther();
    }
  });

  it('passes a well-formed draft and drops untrusted extras', () => {
    const show = vi.fn();
    const off = onPluginPanelAgentRequest('notes', show);
    try {
      const navigate = renderNavigate('notes');
      expect(navigate.openPanelAgent({ draft: { prompt: 'Summarise', projectId: 'p1' }, title: '  Doc  ' })).toBe(true);
      expect(show).toHaveBeenLastCalledWith({ draft: 'Summarise', projectId: 'p1', title: 'Doc' });
      expect(navigate.openPanelAgent({ draft: { prompt: 'Again', projectId: 7 } } as never)).toBe(true);
      expect(show).toHaveBeenLastCalledWith({ draft: 'Again' });
      expect(navigate.openPanelAgent(null as never)).toBe(false);
      expect(show).toHaveBeenCalledTimes(2);
    } finally {
      off();
    }
  });
});

describe('navigate.openPanelTool', () => {
  const page = { pluginId: 'notes', page: 'notes' };
  const besidePage = (children: ReactNode) => <PluginPagePanelProvider page={page}>{children}</PluginPagePanelProvider>;

  it('marks only the page owner as having a side panel', () => {
    expect(renderRuntime('notes').context.sidePanel).toBeUndefined();
    cleanup();
    expect(renderRuntime('notes', besidePage).context.sidePanel).toBe(true);
    cleanup();
    expect(renderRuntime('other', besidePage).context.sidePanel).toBeUndefined();
  });

  it('tells the page owner whether its side panel is showing, when the layout says', () => {
    expect(renderRuntime('notes', besidePage).context).not.toHaveProperty('sidePanelOpen');
    cleanup();
    const beside = (open: boolean) => (children: ReactNode) => <PluginPagePanelProvider page={page} open={open}>{children}</PluginPagePanelProvider>;
    expect(renderRuntime('notes', beside(true)).context.sidePanelOpen).toBe(true);
    cleanup();
    expect(renderRuntime('notes', beside(false)).context.sidePanelOpen).toBe(false);
    cleanup();
    expect(renderRuntime('other', beside(true)).context).not.toHaveProperty('sidePanelOpen');
  });

  it("asks the page's layout to open one of the plugin's own tools", () => {
    const navigate = renderRuntime('notes', besidePage).navigate;
    expect(navigate.openPanelTool?.({ actionId: 'outline' })).toBe(false);
    const show = vi.fn();
    const off = onPluginPanelToolRequest(page, show);
    try {
      expect(navigate.openPanelTool?.({ actionId: 'outline', params: { at: 1 } })).toBe(true);
      expect(show).toHaveBeenCalledWith({ actionId: 'outline', title: 'Outline', params: { at: 1 } });
      expect(renderNavigate('other').openPanelTool?.({ actionId: 'outline' })).toBe(false);
    } finally {
      off();
    }
  });
});

it('validates and carries immutable context in panel drafts',()=>{
 const show=vi.fn();const off=onPluginPanelAgentRequest('notes',show);
 try {
  const navigate=renderNavigate('notes');const reference={version:1 as const,label:'Passage',text:'copied'};
  expect(navigate.supportsContextReferences).toBe(true);
  expect(navigate.openPanelAgent({draft:{prompt:'Explain',references:[reference]}})).toBe(true);
  expect(show).toHaveBeenLastCalledWith({draft:'Explain',references:[reference]});
  expect(navigate.openPanelAgent({draft:{prompt:'Explain',references:[{...reference,version:2}]}} as never)).toBe(false);
  expect(navigate.addThreadContext?.(reference)).toBe(false);
 } finally {off();}
});

it('adds context to the visible panel owner and rejects unrelated page assistants',()=>{
 const reference={version:1 as const,label:'Record',text:'copied'};const insert=vi.fn(()=>true);
 const off=registerThreadContextTarget('visible-thread',insert);
 try {
  const host=renderRuntime('notes',children=><ThreadPanelOwnerProvider ownerId="visible-thread">{children}</ThreadPanelOwnerProvider>);
  expect(host.context.threadId).toBe('visible-thread');expect(host.navigate.addThreadContext?.(reference)).toBe(true);
  expect(insert).toHaveBeenCalledWith(reference);cleanup();
  const page={pluginId:'notes',page:'notes'};
  const other=renderRuntime('notes',children=><PluginPagePanelProvider page={page}>{children}</PluginPagePanelProvider>);
  expect(other.navigate.addThreadContext?.(reference)).toBe(false);
 } finally {off();}
});

it('exposes context insertion only through a scoped composer and preserves legacy global text access', () => {
  installPluginRuntime();
  const runtime = (globalThis as { __ZCC_PLUGIN_RUNTIME__?: PluginSdkApp }).__ZCC_PLUGIN_RUNTIME__!;
  const insert = vi.fn(() => true);
  const globalApi = { text: 'global draft', insertContextReference: insert } as any;
  const scopedApi = { text: 'owned draft', insertContextReference: insert } as any;
  let api: ReturnType<PluginSdkApp['useComposer']>;
  function Probe() { api = runtime.useComposer(); return null; }
  const element = (scoped: any) => <PluginRuntimeContext.Provider value={{ pluginId: 'notes', generation: 0 }}>
    <ComposerApiContext.Provider value={scoped}><Probe /></ComposerApiContext.Provider>
  </PluginRuntimeContext.Provider>;
  setActiveComposerApi(globalApi);
  const view = render(element(null));
  expect(api!.text).toBe('global draft');
  expect(api!.insertContextReference).toBeUndefined();
  view.rerender(element(scopedApi));
  expect(api!.text).toBe('owned draft');
  expect(api!.insertContextReference).toBe(insert);
  setActiveComposerApi(null);
  view.rerender(element(null));
  expect(api!.insertContextReference).toBeUndefined();
});

it('opens plugin settings through the canonical Settings route', () => {
  const navigate = vi.fn(); registerAppNavigate(navigate);
  try { openPluginSettings('sample'); expect(navigate).toHaveBeenCalledWith('/settings/plugins/sample', undefined); }
  finally { registerAppNavigate(null); }
});

describe('navigate pin API', () => {
  const page = { pluginId: 'test-plugin', page: 'main' };
  const beside = (children: ReactNode) => <PluginPagePanelProvider page={page}>{children}</PluginPagePanelProvider>;
  const gesture = (isActive: boolean) =>
    Object.defineProperty(navigator, 'userActivation', { value: { isActive }, configurable: true });

  beforeEach(async () => {
    const { useData, useUi } = await import('../store.js');
    const { useApplicationTabs } = await import('../lib/application-tabs.js');
    useApplicationTabs.setState({ open: [], closed: [] });
    useData.setState({ projects: [{ id: 'p1' }] as never });
    useUi.setState({ selectedProjectId: 'p1' });
    gesture(true);
  });

  it('binds the caller, resolves the page, and round-trips pin, isPinned and unpin', async () => {
    const { useApplicationTabs } = await import('../lib/application-tabs.js');
    const { navigate } = renderRuntime('test-plugin', beside);
    expect(navigate.pinTab?.({ itemKey: 'a', title: 'A' })).toBe(true);
    expect(useApplicationTabs.getState().open).toEqual([
      { kind: 'plugin', pluginId: 'test-plugin', pageId: 'main', itemKey: 'a', title: 'A', projectId: 'p1' }
    ]);
    expect(navigate.isPinned?.('a')).toBe(true);
    navigate.unpinTab?.('a');
    expect(navigate.isPinned?.('a')).toBe(false);
  });

  it('refuses a pin without a gesture or without a calling page', async () => {
    const { useApplicationTabs } = await import('../lib/application-tabs.js');
    gesture(false);
    expect(renderRuntime('test-plugin', beside).navigate.pinTab?.({ itemKey: 'a', title: 'A' })).toBe(false);
    cleanup();
    gesture(true);
    expect(renderRuntime('test-plugin').navigate.pinTab?.({ itemKey: 'a', title: 'A' })).toBe(false);
    cleanup();
    expect(renderRuntime('other-plugin', beside).navigate.pinTab?.({ itemKey: 'a', title: 'A' })).toBe(false);
    expect(useApplicationTabs.getState().open).toEqual([]);
  });

  it('refuses in a plugin view window', async () => {
    const view = await import('../lib/pluginViewSurface.js');
    const spy = vi.spyOn(view, 'getPluginViewTarget').mockReturnValue({ pluginId: 'test-plugin', tabId: 't', projectId: 'p1' } as never);
    expect(renderRuntime('test-plugin', beside).navigate.pinTab?.({ itemKey: 'a', title: 'A' })).toBe(false);
    spy.mockRestore();
  });

  it('keeps another plugin from unpinning or updating, and releases onPinnedChange on unmount', async () => {
    const { useApplicationTabs } = await import('../lib/application-tabs.js');
    const owner = renderRuntime('test-plugin', beside).navigate;
    owner.pinTab?.({ itemKey: 'a', title: 'A' });
    const intruder = renderRuntime('other-plugin', beside).navigate;
    intruder.unpinTab?.('a');
    intruder.updatePinnedItem?.('a', { title: 'Hijack', available: false });
    const { usePinnedItemOverrides } = await import('./plugin-pinned-tabs.js');
    expect(usePinnedItemOverrides.getState().byId).toEqual({});
    expect(useApplicationTabs.getState().open).toHaveLength(1);
    const changed = vi.fn();
    const off = owner.onPinnedChange?.(changed);
    owner.updatePinnedItem?.('a', { title: 'Renamed' });
    expect(Object.values(usePinnedItemOverrides.getState().byId)).toEqual([{ title: 'Renamed' }]);
    owner.unpinTab?.('a');
    expect(changed).toHaveBeenCalledTimes(1);
    off?.();
    owner.pinTab?.({ itemKey: 'b', title: 'B' });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

it('lists record threads through the enclosing page and its published resource and Project', async () => {
  const page = { pluginId: 'notes', page: 'main', projectId: 'fixed' };
  const wrap = (children: ReactNode) => <PluginPagePanelProvider page={page}>{children}</PluginPagePanelProvider>;
  const { navigate } = renderRuntime('notes', wrap);
  const published = { title: 'Report', view: 'report/1', mention: { providerId: 'reports', itemId: 'report-1' } };
  navigate.setPageContext?.(published);
  navigate.setPanelScope?.({ id: 'report-1', projectId: 'p1' });
  vi.mocked(listRecordConversations).mockClear();
  await expect(navigate.recordConversations?.('wrong')).resolves.toEqual([]);
  await expect(renderRuntime('another-plugin', wrap).navigate.recordConversations?.('report/1')).resolves.toEqual([]);
  expect(listRecordConversations).not.toHaveBeenCalled();
  await navigate.recordConversations?.('report/1');
  expect(listRecordConversations).toHaveBeenCalledWith({ pluginId: 'notes', panel: 'main', view: 'report/1', projectId: 'fixed', page: published });
});

it('validates bot requests and requires a record view', () => {
  const bot = { contributorId: 'assistants', botId: 'local', recordKind: 'crm/Case', connectionLabel: 'Customer support' };
  const draft = { prompt: 'Triage', bot, view: 'case-1' };
  expect(parsePanelAgentTarget({ draft })).toEqual({ draft: 'Triage', bot, view: 'case-1' });
  expect(parsePanelAgentTarget({ draft: { ...draft, view: undefined } })).toBeNull();
  for (const invalid of [null, { ...bot, contributorId: ' ' }, { ...bot, connectionLabel: '\n' }]) {
    expect(parsePanelAgentTarget({ draft: { ...draft, bot: invalid } })).toBeNull();
  }
});
