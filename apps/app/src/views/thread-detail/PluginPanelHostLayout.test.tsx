// @vitest-environment jsdom

import { useEffect, useLayoutEffect } from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const attention = vi.hoisted(() => vi.fn());
vi.mock('../../lib/view-profiles.js', () => ({ rememberProfileAttention: attention }));
vi.mock('../../thread-store.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../thread-store.js')>(),
  useThreads: Object.assign(vi.fn(), { getState: () => ({ threads: [{ id: 't-new', projectId: 'chosen-project' }] }) }),
}));

const desktop = vi.hoisted(() => ({
  api: null as object | null,
  compact: false
}));
const botPanels = vi.hoisted(() => [] as import('@zana-ai/zcc-plugin-sdk').PluginNavPanelRegistration[]);
const emptyActions = vi.hoisted(() => [] as never[]);
const pageActions = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock('../../hooks/useCompactLayout.js', () => ({ useCompactLayout: () => desktop.compact }));
vi.mock('../../lib/desktop-browser.js', () => ({
  getDesktopBrowserApi: () => desktop.api
}));
vi.mock('../../lib/product-client.js', () => ({
  product: { fs: { walkFiles: async () => [] } }
}));
vi.mock('../../store.js', () => ({
  useData: (selector: (s: { projects: unknown[] }) => unknown) => selector({ projects: [] })
}));
vi.mock('../../plugins/plugin-slots.js', () => ({
  listNavPanels: () => botPanels,
  listBrowserToolbarActions: () => emptyActions,
  subscribePluginSlots: () => () => undefined,
  listThreadPanelActions: () => pageActions,
  listNewThreadPanelActions: () => emptyActions
}));
vi.mock('../../components/thread/secondary-panel/PanelAgentTab.js', () => ({
  PanelAgentTab: ({ threadId, draft, draftProjectId, projectId, pluginPanel, resourceLabel, capturePageContext, onCreated, onOpenConversation }: {
    threadId?: string;
    draft?: string;
    draftProjectId?: string;
    projectId?: string;
    pluginPanel?: { pluginId: string; panel: string; view?: string };
    resourceLabel?: string;
    capturePageContext?: () => unknown;
    onCreated: (threadId: string) => void;
    onOpenConversation?: (conversation: { id: string; title: string | null; updatedAt: number }) => void;
  }) => (<>
    <button data-testid="capture-page" onClick={event => { event.currentTarget.dataset.context = JSON.stringify(capturePageContext?.()); }}>Capture page</button>
    {
    threadId
      ? <div data-testid="agent-chat">{threadId}</div>
      : (
        <>
          <button
            type="button"
            data-testid="agent-composer"
            data-resource-label={resourceLabel}
            data-binding={`${pluginPanel?.pluginId}/${pluginPanel?.panel}/${pluginPanel?.view ?? '-'}`}
            data-draft={draft ?? ''}
            data-draft-project={draftProjectId ?? ''}
            data-project={projectId ?? ''}
            onClick={() => onCreated('t-new')}
          >Send</button>
          <button type="button" data-testid="agent-reopen-old" onClick={() => onOpenConversation?.({ id: 'old', title: 'Old chat', updatedAt: 1 })}>old</button>
          <button type="button" data-testid="agent-reopen-new" onClick={() => onOpenConversation?.({ id: 't-new', title: null, updatedAt: 1 })}>new</button>
        </>
      )}
  </>)
}));
vi.mock('../../components/thread/secondary-panel/ThreadPluginTab.js', () => ({
  ThreadPluginTab: ({ moduleId, actionId, params, layout, surface, projectId, tabId, page, active, tabState, onTabStateChange }: {
    moduleId: string;
    actionId?: string;
    params?: unknown;
    layout?: string;
    surface?: string;
    projectId: string | null;
    tabId?: string;
    page?: { pluginId: string; page: string };
    active?: boolean;
    tabState?: unknown;
    onTabStateChange?: (state: unknown) => void;
  }) => (
    <div
      data-testid="plugin-tool"
      data-active={String(active)}
      data-state={JSON.stringify(tabState ?? null)}
      onClick={() => onTabStateChange?.({ saved: tabId })}
      data-tool={`${moduleId}/${actionId}`}
      data-params={JSON.stringify(params ?? null)}
      data-layout={layout ?? ''}
      data-surface={surface ?? ''}
      data-project={projectId ?? ''}
      data-tab={tabId ?? ''}
      data-page={page ? `${page.pluginId}/${page.page}` : ''}
    />
  )
}));
vi.mock('../../lib/app-surface.js', () => ({
  hasDesktopBridge: () => desktop.api !== null,
  getAppSurface: () => 'desktop'
}));

import { pluginPanelOwnerId, PluginPanelHostLayout } from './PluginPanelHostLayout.js';
import { parsePanelAgentTarget, requestPluginPanelAgent } from '../../plugins/plugin-panel-agent.js';
import { requestPluginPageContext, requestPluginPanelScope, requestPluginPanelTool, usePluginPagePanel, usePluginPagePanelOpen, usePluginPagePublicationScope } from '../../plugins/plugin-page-panel.js';
import { addClosableTab, loadSecondaryPanelState, persistSecondaryPanelState } from '../../components/thread/secondary-panel/threadSecondaryPanelState.js';
import { ProfileBinding } from '../../components/work-modes/profile-binding.js';
import { setBasicUiMode } from '../../lib/basic-ui.js';

beforeEach(() => {
  class ResizeObserverStub {
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
});

afterEach(() => {
  cleanup();
  setBasicUiMode('advanced');
  desktop.compact = false;
  vi.unstubAllGlobals();
  localStorage.clear();
  pageActions.length = 0;
  botPanels.length = 0;
});

const desktopApi = () => ({
  attach: vi.fn(),
  detach: vi.fn(),
  navigate: vi.fn(),
  goBack: vi.fn(),
  goForward: vi.fn(),
  reload: vi.fn(),
  stop: vi.fn(),
  setBounds: vi.fn(),
  setVisible: vi.fn(),
  onState: () => () => undefined,
  onOpenTab: () => () => undefined
});

describe('pluginPanelOwnerId', () => {
  it('namespaces the secondary-panel owner by plugin and path', () => {
    expect(pluginPanelOwnerId('docs', 'panel')).toBe('plugin-panel:docs:panel');
  });
});

const tabLabels = () => screen.getAllByRole('button', { name: /^Close / }).map((row) => row.getAttribute('aria-label'));

describe('PluginPanelHostLayout', () => {
  it('hides the native browser in Basic without replacing its host or saved tab', () => {
    const api = desktopApi();
    desktop.api = api;
    const ownerId = pluginPanelOwnerId('docs', 'panel');
    persistSecondaryPanelState(ownerId, {
      version: 1, isOpen: true, isMaximized: false, widthPx: 352, activeId: 'preview',
      tabs: [{ id: 'preview', kind: 'browser', title: 'Preview', url: 'https://example.com' }]
    });
    render(<PluginPanelHostLayout pluginId="docs" panelPath="panel"><div>editor</div></PluginPanelHostLayout>);
    const host = screen.getByTestId('thread-browser-tab');
    const saved = loadSecondaryPanelState(ownerId);
    expect(api.setVisible).toHaveBeenLastCalledWith({ tabId: 'preview', visible: true });
    expect(api.attach).toHaveBeenCalledOnce();
    act(() => setBasicUiMode('basic'));
    expect(api.setVisible).toHaveBeenLastCalledWith({ tabId: 'preview', visible: false });
    expect(screen.getByTestId('thread-browser-tab')).toBe(host);
    expect(loadSecondaryPanelState(ownerId)).toEqual(saved);
    act(() => setBasicUiMode('advanced'));
    expect(api.setVisible).toHaveBeenLastCalledWith({ tabId: 'preview', visible: true });
    expect(api.attach).toHaveBeenCalledOnce();
    expect(api.detach).not.toHaveBeenCalled();
  });

  it('keeps the shared panel available without the native browser', () => {
    desktop.api = null;
    const view = render(
      <PluginPanelHostLayout pluginId="docs" panelPath="panel">
        <div>slot:docs</div>
      </PluginPanelHostLayout>
    );
    expect(view.getByText('slot:docs')).toBeTruthy();
    expect(view.getByTestId('plugin-panel-host-layout')).toBeTruthy();
    fireEvent.click(screen.getByTestId('plugin-panel-secondary-show'));
    expect(screen.getByTestId('thread-new-tab-page')).toBeTruthy();
    expect(screen.queryByTestId('thread-new-tab-browser')).toBeNull();
    fireEvent.click(screen.getByTestId('thread-new-tab-agent'));
    expect(screen.getByTestId('agent-composer')).toBeTruthy();
    view.unmount();
  });

  it('tells the page whether its side panel is showing', () => {
    function Probe() {
      return <output data-testid="panel-open">{String(usePluginPagePanelOpen())}</output>;
    }
    const view = render(
      <PluginPanelHostLayout pluginId="docs" panelPath="panel">
        <Probe />
      </PluginPanelHostLayout>
    );
    expect(screen.getByTestId('panel-open').textContent).toBe('false');
    fireEvent.click(screen.getByTestId('plugin-panel-secondary-show'));
    expect(screen.getByTestId('panel-open').textContent).toBe('true');
    fireEvent.click(screen.getByTestId('thread-secondary-hide'));
    expect(screen.getByTestId('panel-open').textContent).toBe('false');
    view.unmount();
  });

  it('opens a Browser tab from the host launcher when the desktop browser exists', () => {
    desktop.api = {
      attach: vi.fn(),
      detach: vi.fn(),
      navigate: vi.fn(),
      goBack: vi.fn(),
      goForward: vi.fn(),
      reload: vi.fn(),
      stop: vi.fn(),
      setBounds: vi.fn(),
      setVisible: vi.fn(),
      onState: () => () => undefined,
      onOpenTab: () => () => undefined
    };
    const view = render(
      <PluginPanelHostLayout pluginId="docs" panelPath="panel">
        <div>slot:docs</div>
      </PluginPanelHostLayout>
    );
    fireEvent.click(screen.getByTestId('plugin-panel-secondary-show'));
    fireEvent.click(screen.getByTestId('thread-secondary-new-tab'));
    fireEvent.click(screen.getByTestId('thread-new-tab-browser'));
    expect(screen.getByTestId('thread-browser-tab')).toBeTruthy();
    view.unmount();
    desktop.api = null;
  });

  it.each([false, true])('opens a conversation and attributes it only to an active view (enabled=%s)', enabled => {
    desktop.api = desktopApi();
    attention.mockClear();
    const view = render(
      <ProfileBinding.Provider value={enabled ? { provider: 'engineering', binding: { id: 'my-profile', showContext: true, setConnection: () => {} } } : undefined}>
        <PluginPanelHostLayout pluginId="pr-monitor" panelPath="panel">
          <div>slot:pr</div>
        </PluginPanelHostLayout>
      </ProfileBinding.Provider>
    );
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').getAttribute('data-binding')).toBe('pr-monitor/panel/-');
    fireEvent.click(screen.getByTestId('agent-composer'));
    if (enabled) expect(attention).toHaveBeenCalledWith('thread:t-new', 'chosen-project', 'my-profile');
    else expect(attention).not.toHaveBeenCalled();
    expect(screen.getByTestId('agent-chat').textContent).toBe('t-new');
    fireEvent.click(screen.getByTestId('thread-secondary-hide'));
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('t-new');
    view.unmount();
    desktop.api = null;
  });

  it('binds the agent to the page\'s current view', () => {
    desktop.api = desktopApi();
    const view = render(
      <PluginPanelHostLayout pluginId="pr-monitor" panelPath="panel" subPath="pr/acme/app/12">
        <div>slot:pr</div>
      </PluginPanelHostLayout>
    );
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').getAttribute('data-binding')).toBe('pr-monitor/panel/pr/acme/app/12');
    view.unmount();
    desktop.api = null;
  });

  it('reopens a recent conversation in the composer tab, or focuses the tab that has it', () => {
    desktop.api = desktopApi();
    const view = render(
      <PluginPanelHostLayout pluginId="pr-monitor" panelPath="panel">
        <div>slot:pr</div>
      </PluginPanelHostLayout>
    );
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    fireEvent.click(screen.getByTestId('agent-composer'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('t-new');
    // A second, blank composer tab.
    fireEvent.click(screen.getByTestId('thread-secondary-new-tab'));
    fireEvent.click(screen.getByTestId('thread-new-tab-agent'));
    fireEvent.click(screen.getByTestId('agent-reopen-new'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('t-new');
    expect(tabLabels()).toEqual(['Close Agent', 'Close Agent']);
    // Back on the blank composer, an older conversation takes over that tab.
    fireEvent.click(screen.getAllByTitle('Agent')[1]!);
    fireEvent.click(screen.getByTestId('agent-reopen-old'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('old');
    expect(tabLabels()).toEqual(['Close Agent', 'Close Old chat']);
    view.unmount();
    desktop.api = null;
  });

  it('starts a new agent from the New Tab page', () => {
    desktop.api = desktopApi();
    const view = render(
      <PluginPanelHostLayout pluginId="gus" panelPath="panel">
        <div>slot:gus</div>
      </PluginPanelHostLayout>
    );
    fireEvent.click(screen.getByTestId('plugin-panel-secondary-show'));
    fireEvent.click(screen.getByTestId('thread-secondary-new-tab'));
    fireEvent.click(screen.getByTestId('thread-new-tab-agent'));
    expect(screen.getByTestId('agent-composer')).toBeTruthy();
    view.unmount();
    desktop.api = null;
  });
  it('shows a conversation the page asks for, focusing its tab when already open', () => {
    desktop.api = desktopApi();
    const view = render(
      <PluginPanelHostLayout pluginId="design-docs" panelPath="design-docs" subPath="dd_1">
        <div>slot:docs</div>
      </PluginPanelHostLayout>
    );
    const tabLabels = () => screen.getAllByRole('button', { name: /^Close / }).map((button) => button.getAttribute('aria-label'));
    // Another plugin's request is not this page's.
    expect(requestPluginPanelAgent({ pluginId: 'gus', threadId: 't-1' })).toBe(false);
    expect(screen.queryByTestId('agent-chat')).toBeNull();

    let shown = false;
    act(() => {
      shown = requestPluginPanelAgent({ pluginId: 'design-docs', threadId: 't-1', title: 'Review · Doc' });
    });
    expect(shown).toBe(true);
    expect(screen.getByTestId('agent-chat').textContent).toBe('t-1');
    act(() => {
      requestPluginPanelAgent({ pluginId: 'design-docs', threadId: 't-2' });
    });
    expect(screen.getByTestId('agent-chat').textContent).toBe('t-2');
    act(() => {
      requestPluginPanelAgent({ pluginId: 'design-docs', threadId: 't-1' });
    });
    expect(screen.getByTestId('agent-chat').textContent).toBe('t-1');
    expect(tabLabels()).toEqual(['Close Review · Doc', 'Close Agent']);

    view.unmount();
    // Unmounted, nothing answers.
    expect(requestPluginPanelAgent({ pluginId: 'design-docs', threadId: 't-3' })).toBe(false);
    desktop.api = null;
  });

  it('refuses an empty thread id', () => {
    expect(requestPluginPanelAgent({ pluginId: 'design-docs', threadId: '' })).toBe(false);
  });

  it('prefills one blank composer with the draft a page asks for, then starts its thread on send', () => {
    desktop.api = desktopApi();
    const view = render(
      <PluginPanelHostLayout pluginId="design-docs" panelPath="design-docs" subPath="dd_1">
        <div>slot:docs</div>
      </PluginPanelHostLayout>
    );
    let shown = false;
    act(() => {
      shown = requestPluginPanelAgent({ pluginId: 'design-docs', draft: { prompt: 'Review dd_1', projectId: 'p1', view: 'dd_1' }, title: 'Doc' });
    });
    expect(shown).toBe(true);
    const composer = () => screen.getByTestId('agent-composer');
    expect(composer().dataset.resourceLabel).toBe('Doc');
    expect(composer().getAttribute('data-draft')).toBe('Review dd_1');
    expect(composer().getAttribute('data-draft-project')).toBe('p1');
    // A second request re-seeds the same blank composer instead of stacking tabs.
    act(() => {
      requestPluginPanelAgent({ pluginId: 'design-docs', draft: { prompt: 'Fill the gaps' } });
    });
    expect(composer().getAttribute('data-draft')).toBe('Fill the gaps');
    expect(composer().getAttribute('data-draft-project')).toBe('');
    expect(tabLabels()).toEqual(['Close Agent']);

    fireEvent.click(composer());
    expect(screen.getByTestId('agent-chat').textContent).toBe('t-new');
    // The started conversation keeps its tab; the next draft gets a fresh composer.
    act(() => {
      requestPluginPanelAgent({ pluginId: 'design-docs', draft: { prompt: 'Another' }, title: 'Doc' });
    });
    expect(composer().getAttribute('data-draft')).toBe('Another');
    expect(tabLabels()).toEqual(['Close Agent', 'Close Doc']);
    view.unmount();
    desktop.api = null;
  });

  it('keeps the same launchers and a separate panel per project', () => {
    desktop.api = desktopApi();
    const mount = (scopeId: string) => render(
      <PluginPanelHostLayout pluginId="design-docs" panelPath="design-docs" scopeId={scopeId}>
        <div>slot:docs</div>
      </PluginPanelHostLayout>
    );
    let view = mount('p1');
    expect(screen.getByTestId('plugin-panel-secondary-show')).toBeTruthy();
    expect(screen.getByTestId('plugin-panel-agent-show')).toBeTruthy();
    act(() => {
      requestPluginPanelAgent({ pluginId: 'design-docs', draft: { prompt: 'Review dd_1' }, title: 'Doc' });
    });
    expect(screen.getByTestId('agent-composer').getAttribute('data-binding')).toBe('design-docs/design-docs/-');
    // A page without routes names the view in the draft; it wins over the page route.
    act(() => {
      requestPluginPanelAgent({ pluginId: 'design-docs', draft: { prompt: 'Review dd_2', view: ' dd_2 ' }, title: 'Doc' });
    });
    expect(screen.getByTestId('agent-composer').getAttribute('data-binding')).toBe('design-docs/design-docs/dd_2');
    fireEvent.click(screen.getByTestId('agent-composer'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('t-new');
    view.unmount();
    // Another project's tab starts without that panel.
    view = mount('p2');
    expect(screen.queryByTestId('agent-composer')).toBeNull();
    view.unmount();
    desktop.api = null;
  });

  it('opens the page\'s own tools from the page and from the New Tab page', () => {
    desktop.api = desktopApi();
    pageActions.push(
      { pluginId: 'salesforce', id: 'studio-graph', title: 'Graph view', scopes: ['plugin-page'], pages: ['salesforce'], layout: 'flush' },
      { pluginId: 'salesforce', id: 'studio-test', title: 'Test', scopes: ['plugin-page'] },
      { pluginId: 'salesforce', id: 'thread-only', title: 'Thread tool' },
      { pluginId: 'gus', id: 'gus-tool', title: 'Gus tool', scopes: ['plugin-page'] }
    );
    function Page() {
      return <div data-testid="page-panel">{JSON.stringify(usePluginPagePanel())}</div>;
    }
    const view = render(
      <PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="p1">
        <Page />
      </PluginPanelHostLayout>
    );
    expect(JSON.parse(screen.getByTestId('page-panel').textContent!)).toEqual({ pluginId: 'salesforce', page: 'salesforce', projectId: 'p1' });
    expect(requestPluginPanelTool('salesforce', { actionId: 'thread-only' })).toBe(false);
    expect(requestPluginPanelTool('gus', { actionId: 'gus-tool' })).toBe(false);
    expect(screen.queryByTestId('plugin-tool')).toBeNull();

    let shown = false;
    act(() => {
      shown = requestPluginPanelTool('salesforce', { actionId: 'studio-graph', params: { node: 'n1' } });
    });
    expect(shown).toBe(true);
    // Opened tabs stay mounted while hidden; the shown tool is the one in the visible slot.
    const tool = () => screen.getAllByTestId('plugin-tool').find((el) => !el.closest('[hidden]'))!;
    expect(tool().dataset).toMatchObject({ tool: 'salesforce/studio-graph', params: '{"node":"n1"}', layout: 'flush', surface: 'plugin-page', project: 'p1' });
    // Asking again focuses the same tab with the new params.
    act(() => {
      requestPluginPanelTool('salesforce', { actionId: 'studio-graph', params: { node: 'n2' } });
    });
    expect(tabLabels()).toEqual(['Close Graph view']);
    expect(tool().dataset.params).toBe('{"node":"n2"}');
    // The plugin saves its place; it comes back through the same tab and the hidden tab learns it is inactive.
    expect(tool().dataset.active).toBe('true');
    expect(tool().dataset.state).toBe('null');
    fireEvent.click(tool());
    expect(tool().dataset.state).toBe(JSON.stringify({ saved: tool().dataset.tab }));

    // The New Tab page lists only this page's tools.
    fireEvent.click(screen.getByTestId('thread-secondary-new-tab'));
    expect(screen.getByTestId('thread-new-tab-plugin-salesforce-studio-test')).toBeTruthy();
    expect(screen.queryByTestId('thread-new-tab-plugin-salesforce-thread-only')).toBeNull();
    expect(screen.queryByTestId('thread-new-tab-plugin-gus-gus-tool')).toBeNull();
    fireEvent.click(screen.getByTestId('thread-new-tab-plugin-salesforce-studio-test'));
    expect(tool().dataset.tool).toBe('salesforce/studio-test');
    expect(tabLabels()).toEqual(['Close Graph view', 'Close Test']);

    // Closing the shown tab shows the last one left (this panel has no Info pin to fall back to).
    fireEvent.click(screen.getByRole('button', { name: 'Close Test' }));
    expect(tabLabels()).toEqual(['Close Graph view']);
    expect(tool().dataset.tool).toBe('salesforce/studio-graph');
    expect(tool().dataset.tab).toMatch(/\S/);
    // The closed tab is unmounted, not just hidden.
    expect(screen.getAllByTestId('plugin-tool')).toHaveLength(1);

    view.unmount();
    expect(requestPluginPanelTool('salesforce', { actionId: 'studio-graph' })).toBe(false);
    desktop.api = null;
  });

  it('keeps a separate saved panel for the page in its own window', () => {
    desktop.api = desktopApi();
    pageActions.push({ pluginId: 'salesforce', id: 'studio-graph', title: 'Graph view', scopes: ['plugin-page'] });
    const mount = (separateWindow: boolean) => render(
      <PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="p1" separateWindow={separateWindow}>
        <div>slot</div>
      </PluginPanelHostLayout>
    );
    let view = mount(false);
    act(() => { requestPluginPanelTool('salesforce', { actionId: 'studio-graph' }); });
    expect(screen.getByTestId('plugin-tool').dataset.tool).toBe('salesforce/studio-graph');
    view.unmount();
    // The detached window starts without the main window's tabs, and what it does stays out of the main window's panel.
    view = mount(true);
    expect(screen.queryByTestId('plugin-tool')).toBeNull();
    act(() => { requestPluginPanelAgent({ pluginId: 'salesforce', threadId: 't-window' }); });
    expect(tabLabels()).toEqual(['Close Agent']);
    view.unmount();
    view = mount(false);
    expect(tabLabels()).toEqual(['Close Graph view']);
    view.unmount();
    desktop.api = null;
  });

  it('passes its page to a stored tool tab so the tab can check it opens here', () => {
    desktop.api = desktopApi();
    const owner = pluginPanelOwnerId('salesforce', 'salesforce@p1');
    persistSecondaryPanelState(owner, addClosableTab(loadSecondaryPanelState(owner), { kind: 'plugin', title: 'Graph', moduleId: 'salesforce', actionId: 'studio-graph', params: null }));
    const view = render(
      <PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="p1">
        <div>slot</div>
      </PluginPanelHostLayout>
    );
    expect(screen.getByTestId('plugin-tool').dataset).toMatchObject({ surface: 'plugin-page', page: 'salesforce/salesforce' });
    view.unmount();
    desktop.api = null;
  });

  it('answers only its own page in split panes', () => {
    desktop.api = desktopApi();
    pageActions.push({ pluginId: 'salesforce', id: 'studio-graph', title: 'Graph view', scopes: ['plugin-page'] });
    const asks: Record<string, () => void> = {};
    function Page({ name }: { name: string }) {
      const sidePanel = usePluginPagePanel() ?? undefined;
      asks[name] = () => {
        requestPluginPanelTool('salesforce', { actionId: 'studio-graph' }, sidePanel);
        requestPluginPanelAgent({ pluginId: 'salesforce', threadId: `t-${name}` }, sidePanel);
      };
      return null;
    }
    const view = render(<>
      <div data-testid="pane-a"><PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="pa"><Page name="a" /></PluginPanelHostLayout></div>
      <div data-testid="pane-b"><PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="pb"><Page name="b" /></PluginPanelHostLayout></div>
    </>);
    act(() => asks.b());
    const paneA = screen.getByTestId('pane-a');
    const paneB = screen.getByTestId('pane-b');
    expect(paneA.querySelector('[data-testid="agent-chat"], [data-testid="plugin-tool"]')).toBeNull();
    expect(paneB.querySelector('[data-testid="agent-chat"]')?.textContent).toBe('t-b');
    expect(within(paneB).getAllByRole('button', { name: /^Close / }).map((button) => button.getAttribute('aria-label'))).toEqual(['Close Graph view', 'Close Agent']);
    view.unmount();
    desktop.api = null;
  });

  it('gives a browserless page a shared panel for tools and agents', () => {
    desktop.api = null;
    function Page() {
      return <div data-testid="page-panel">{String(usePluginPagePanel()?.pluginId)}</div>;
    }
    render(<PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce"><Page /></PluginPanelHostLayout>);
    expect(screen.getByTestId('page-panel').textContent).toBe('salesforce');
    pageActions.push({ pluginId: 'salesforce', id: 'studio-graph', title: 'Graph', scopes: ['plugin-page'] });
    act(() => { expect(requestPluginPanelTool('salesforce', { actionId: 'studio-graph' })).toBe(true); });
    expect(screen.getByTestId('plugin-tool').dataset.tool).toBe('salesforce/studio-graph');
    act(() => { expect(requestPluginPanelAgent({ pluginId: 'salesforce', threadId: 'browserless' })).toBe(true); });
    expect(screen.getByTestId('agent-chat').textContent).toBe('browserless');
  });

  it('maximizes and restores the shared host, and resets maximization on hide', () => {
    desktop.api = null;
    render(<PluginPanelHostLayout pluginId="docs" panelPath="panel"><div>page</div></PluginPanelHostLayout>);
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    const host = screen.getByTestId('plugin-panel-host-layout');
    fireEvent.click(screen.getByTestId('thread-secondary-maximize'));
    expect(host.classList.contains('is-secondary-maximized')).toBe(true);
    fireEvent.click(screen.getByTestId('thread-secondary-maximize'));
    expect(host.classList.contains('is-secondary-maximized')).toBe(false);
    fireEvent.click(screen.getByTestId('thread-secondary-maximize'));
    fireEvent.click(screen.getByTestId('thread-secondary-hide'));
    expect(host.classList.contains('is-secondary-maximized')).toBe(false);
    expect(screen.getByRole('toolbar', { name: 'Side panel' })).toBeTruthy();
  });

  it('shows the New Tab picker after closing the final tab', () => {
    desktop.api = null;
    render(<PluginPanelHostLayout pluginId="docs" panelPath="panel"><div>page</div></PluginPanelHostLayout>);
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    fireEvent.click(screen.getByRole('button', { name: 'Close Agent' }));
    expect(screen.getByTestId('thread-new-tab-page')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close New Tab' }));
    expect(screen.getByTestId('thread-new-tab-page')).toBeTruthy();
  });

  it('uses the shared compact navigation and returns to the page on close', () => {
    desktop.api = null;
    desktop.compact = true;
    render(<PluginPanelHostLayout pluginId="docs" panelPath="panel"><div>page</div></PluginPanelHostLayout>);
    expect(screen.getByTestId('plugin-panel-host-layout').classList.contains('is-compact')).toBe(true);
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('thread-secondary-panel').dataset.mobilePanel).toBe('true');
    expect(screen.getByTestId('agent-composer')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(screen.queryByTestId('thread-secondary-panel')).toBeNull();
    expect(screen.getByTestId('plugin-panel-secondary-show')).toBeTruthy();
  });

  it('restores each project when its scope changes in place without copying tabs', () => {
    desktop.api = null;
    const page = (scopeId: string) => <PluginPanelHostLayout pluginId="docs" panelPath="panel" scopeId={scopeId}><div>{scopeId}</div></PluginPanelHostLayout>;
    const view = render(page('p1'));
    act(() => { requestPluginPanelAgent({ pluginId: 'docs', threadId: 'project-one' }); });
    view.rerender(page('p2'));
    expect(screen.queryByTestId('agent-chat')).toBeNull();
    act(() => { requestPluginPanelAgent({ pluginId: 'docs', threadId: 'project-two' }); });
    view.rerender(page('p1'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('project-one');
    view.rerender(page('p2'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('project-two');
  });


  it('captures an internally selected page on every message without retargeting an explicit task draft', () => {
    let publish!: (title: string) => void;
    function Page() {
      const page = usePluginPagePanel()!;
      const publicationScope = usePluginPagePublicationScope();
      publish = title => { requestPluginPageContext('notes', { title, resourceId: title }, page, publicationScope); };
      return null;
    }
    render(<PluginPanelHostLayout pluginId="notes" panelPath="main" scopeId="p" subPath="old-route"><Page /></PluginPanelHostLayout>);
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    act(() => requestPluginPanelAgent({ pluginId: 'notes', draft: { prompt: 'Finish A', view: 'task-a' } }));
    expect(screen.getByTestId('agent-composer').dataset.binding).toBe('notes/main/task-a');
    const capture = () => {
      fireEvent.click(screen.getByTestId('capture-page'));
      return JSON.parse(screen.getByTestId('capture-page').dataset.context!);
    };
    publish('A');
    expect(capture()).toEqual({ pluginId: 'notes', panel: 'main', projectId: 'p', page: { title: 'A', resourceId: 'A' } });
    publish('B');
    expect(capture().page.title).toBe('B');
    expect(screen.getByTestId('agent-composer').dataset.binding).toBe('notes/main/task-a');
  });

  it('keeps older plugins and long resource windows grounded without a page publication', () => {
    const id = 'resource/'.repeat(100);
    render(<PluginPanelHostLayout pluginId="future-plugin" panelPath="editor" scopeId="p" resourceId={id} separateWindow><div /></PluginPanelHostLayout>);
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    fireEvent.click(screen.getByTestId('capture-page'));
    expect(JSON.parse(screen.getByTestId('capture-page').dataset.context!)).toEqual({ pluginId: 'future-plugin', panel: 'editor', projectId: 'p', view: id });
  });

  it.each([
    { name: 'a page without a selected resource', scope: undefined, expectedView: undefined },
    { name: 'a selected resource view', scope: { id: 'resource-a', view: 'details' }, expectedView: 'details' },
    { name: 'an id-only selected resource', scope: { id: 'resource-a' }, expectedView: 'resource-a' }
  ])('captures global context for $name without inventing a project', ({ scope, expectedView }) => {
    function Page() {
      const page = usePluginPagePanel()!;
      useLayoutEffect(() => { if (scope) requestPluginPanelScope('notes', scope, page); }, [page]);
      return null;
    }
    render(<PluginPanelHostLayout pluginId="notes" panelPath="main"><Page /></PluginPanelHostLayout>);
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    fireEvent.click(screen.getByTestId('capture-page'));
    expect(JSON.parse(screen.getByTestId('capture-page').dataset.context!)).toEqual({
      pluginId: 'notes', panel: 'main', ...(expectedView ? { view: expectedView } : {})
    });
  });

  it('invalidates a publication without cleanup on host route changes while preserving the task and resource scope', () => {
    const pages: object[] = [];
    function Page() {
      const page = usePluginPagePanel()!;
      const publicationScope = usePluginPagePublicationScope();
      pages.push(page);
      useLayoutEffect(() => {
        requestPluginPanelScope('notes', { id: 'scope-a', view: 'task-a' }, page);
        requestPluginPageContext('notes', { title: 'Document A', resourceId: 'a' }, page, publicationScope);
      }, []);
      return null;
    }
    const ui = (subPath: string) => <PluginPanelHostLayout pluginId="notes" panelPath="main" scopeId="p" subPath={subPath}><Page /></PluginPanelHostLayout>;
    const view = render(ui('route-a'));
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    act(() => requestPluginPanelAgent({ pluginId: 'notes', draft: { prompt: 'Finish A', view: 'task-a' } }, pages[0]));
    const capture = () => {
      fireEvent.click(screen.getByTestId('capture-page'));
      return JSON.parse(screen.getByTestId('capture-page').dataset.context!);
    };
    expect(capture().page.resourceId).toBe('a');
    view.rerender(ui('route-b'));
    expect(capture()).toEqual({ pluginId: 'notes', panel: 'main', projectId: 'p', view: 'route-b' });
    expect(screen.getByTestId('agent-composer').dataset.binding).toBe('notes/main/task-a');
    expect(screen.getByTestId('plugin-panel-host-layout').dataset.panelResource).toBe('scope-a');
    expect(new Set(pages).size).toBe(1);
    view.rerender(ui(''));
    expect(capture()).toEqual({ pluginId: 'notes', panel: 'main', projectId: 'p' });
    act(() => requestPluginPanelAgent({ pluginId: 'notes', threadId: 'same-panel' }, pages[0]));
    expect(screen.getByTestId('agent-chat').textContent).toBe('same-panel');
  });

  it('invalidates an uncleaned publication when a dedicated window changes its host resource', () => {
    function Page() {
      const page = usePluginPagePanel()!;
      const publicationScope = usePluginPagePublicationScope();
      useLayoutEffect(() => { requestPluginPageContext('notes', { title: 'Document A', resourceId: 'a' }, page, publicationScope); }, []);
      return null;
    }
    const ui = (resourceId: string) => <PluginPanelHostLayout pluginId="notes" panelPath="main" scopeId="p" resourceId={resourceId} separateWindow><Page /></PluginPanelHostLayout>;
    const view = render(ui('a'));
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    fireEvent.click(screen.getByTestId('capture-page'));
    expect(JSON.parse(screen.getByTestId('capture-page').dataset.context!).page.resourceId).toBe('a');
    view.rerender(ui('b'));
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    fireEvent.click(screen.getByTestId('capture-page'));
    expect(JSON.parse(screen.getByTestId('capture-page').dataset.context!)).toEqual({ pluginId: 'notes', panel: 'main', projectId: 'p', view: 'b' });
  });

  it('preserves new publications and split-pane scopes when an older route publishes or clears late', () => {
    const publishers: Record<string, (title: string | null) => void> = {};
    function Page({ name, title }: { name: string; title: string }) {
      const page = usePluginPagePanel()!;
      const publicationScope = usePluginPagePublicationScope();
      publishers[name] = value => { requestPluginPageContext('notes', value === null ? null : { title: value }, page, publicationScope); };
      useLayoutEffect(() => { requestPluginPanelScope('notes', { id: `scope-${name}` }, page); }, [page, name]);
      useLayoutEffect(() => { requestPluginPageContext('notes', { title }, page, publicationScope); }, [page, publicationScope, title]);
      return null;
    }
    const ui = (route: string, title: string) => <>
      <div data-testid="pane-a"><PluginPanelHostLayout pluginId="notes" panelPath="main" scopeId="pa" subPath={route}><Page name="a" title={title} /></PluginPanelHostLayout></div>
      <div data-testid="pane-b"><PluginPanelHostLayout pluginId="notes" panelPath="main" scopeId="pb" subPath="route-b"><Page name="b" title="Pane B" /></PluginPanelHostLayout></div>
    </>;
    const view = render(ui('route-a', 'Pane A'));
    const oldPublisher = publishers.a!;
    for (const name of ['a', 'b']) fireEvent.click(within(screen.getByTestId(`pane-${name}`)).getByTestId('plugin-panel-agent-show'));
    view.rerender(ui('route-a-next', 'Pane A next'));
    oldPublisher('Late old page');
    oldPublisher(null);
    for (const [name, title] of [['a', 'Pane A next'], ['b', 'Pane B']]) {
      const pane = within(screen.getByTestId(`pane-${name}`));
      fireEvent.click(pane.getByTestId('capture-page'));
      expect(JSON.parse(pane.getByTestId('capture-page').dataset.context!).page).toEqual({ title });
      expect(pane.getByTestId('plugin-panel-host-layout').dataset.panelResource).toBe(`scope-${name}`);
    }
  });

  it('switches resource panels without remounting the editor or copying tools and assistant selection', () => {
    pageActions.push({ pluginId: 'salesforce', id: 'studio-graph', title: 'Graph', scopes: ['plugin-page'] });
    const mounted = vi.fn();
    const unmounted = vi.fn();
    let select!: (id: string | null) => void;
    function Editor() {
      const page = usePluginPagePanel()!;
      useEffect(() => { mounted(); return () => { unmounted(); }; }, []);
      select = id => { requestPluginPanelScope('salesforce', id ? { id, view: id } : null, page); };
      return <input aria-label="Script text" defaultValue="unsaved source" />;
    }
    render(<PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="project"><Editor /></PluginPanelHostLayout>);
    act(() => select('agents/a.agent'));
    expect(screen.getByTestId('plugin-panel-host-layout').dataset.panelResource).toBe('agents/a.agent');
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset).toMatchObject({ binding: 'salesforce/salesforce/agents/a.agent', project: 'project' });
    act(() => requestPluginPanelAgent({ pluginId: 'salesforce', threadId: 'thread-a' }));
    fireEvent.click(screen.getByTestId('thread-secondary-maximize'));
    act(() => select('agents/b.agent'));
    expect(screen.queryByTestId('agent-chat')).toBeNull();
    expect(screen.getByTestId('plugin-panel-host-layout').classList.contains('is-secondary-maximized')).toBe(false);
    act(() => requestPluginPanelTool('salesforce', { actionId: 'studio-graph', params: { path: 'agents/b.agent' } }));
    expect(screen.getByTestId('plugin-tool').dataset.project).toBe('project');
    act(() => select('agents/a.agent'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('thread-a');
    expect(screen.getByTestId('plugin-panel-host-layout').classList.contains('is-secondary-maximized')).toBe(true);
    act(() => select('agents/b.agent'));
    expect(screen.getByTestId('plugin-tool').dataset.params).toBe('{"path":"agents/b.agent"}');
    expect(mounted).toHaveBeenCalledTimes(1);
    expect(unmounted).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Script text') as HTMLInputElement).value).toBe('unsaved source');
    act(() => select(null));
    expect(screen.getByTestId('plugin-panel-host-layout').dataset.panelResource).toBe('');
    expect(screen.queryByTestId('plugin-tool')).toBeNull();
    expect(screen.getByTestId('plugin-panel-agent-show')).toBeTruthy();
  });

  it('routes commands sent in the same update as a scope switch to the new resource', () => {
    pageActions.push({ pluginId: 'salesforce', id: 'studio-graph', title: 'Graph', scopes: ['plugin-page'] });
    let select!: (id: string) => void;
    let openFor!: (id: string) => void;
    function Editor() {
      const page = usePluginPagePanel()!;
      select = id => { requestPluginPanelScope('salesforce', { id, view: id }, page); };
      openFor = id => {
        select(id);
        expect(requestPluginPanelTool('salesforce', { actionId: 'studio-graph', params: { path: id } }, page)).toBe(true);
        expect(requestPluginPanelAgent({ pluginId: 'salesforce', threadId: `thread-${id}` }, page)).toBe(true);
      };
      return null;
    }
    render(<PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="p"><Editor /></PluginPanelHostLayout>);
    act(() => openFor('a'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('thread-a');
    act(() => openFor('b'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('thread-b');
    act(() => select('a'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('thread-a');
    expect(tabLabels()).toEqual(['Close Graph', 'Close Agent']);
    act(() => select('b'));
    expect(screen.getByTestId('agent-chat').textContent).toBe('thread-b');
    expect(tabLabels()).toEqual(['Close Graph', 'Close Agent']);
  });

  it('restores independent widths and binds id-only resources to their own assistant view', () => {
    for (const [id, widthPx] of [['a', 420], ['b', 600]] as const) {
      const owner = pluginPanelOwnerId('salesforce', JSON.stringify(['salesforce', 'p', id]));
      persistSecondaryPanelState(owner, { ...loadSecondaryPanelState(owner), widthPx });
    }
    let select!: (id: string) => void;
    function Editor() {
      const page = usePluginPagePanel()!;
      select = id => { requestPluginPanelScope('salesforce', { id }, page); };
      return null;
    }
    render(<PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="p"><Editor /></PluginPanelHostLayout>);
    act(() => select('a'));
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset.binding).toBe('salesforce/salesforce/a');
    expect(screen.getByTestId('plugin-panel-host-layout').style.getPropertyValue('--thread-secondary-width')).toBe('560px');
    act(() => select('b'));
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset.binding).toBe('salesforce/salesforce/b');
    expect(screen.getByTestId('plugin-panel-host-layout').style.getPropertyValue('--thread-secondary-width')).toBe('600px');
    act(() => select('a'));
    expect(screen.getByTestId('plugin-panel-host-layout').style.getPropertyValue('--thread-secondary-width')).toBe('560px');
  });

  it('runs a global page panel in the project its selected resource names', () => {
    pageActions.push({ pluginId: 'salesforce', id: 'studio-graph', title: 'Graph', scopes: ['plugin-page'] });
    let select!: (scope: { id: string; view?: string; projectId?: string } | null) => void;
    function Editor() {
      const page = usePluginPagePanel()!;
      select = scope => { requestPluginPanelScope('salesforce', scope, page); };
      return null;
    }
    render(<PluginPanelHostLayout pluginId="salesforce" panelPath="orgs"><Editor /></PluginPanelHostLayout>);
    act(() => select({ id: '["dx","agents/a.agent"]', view: 'agents/a.agent', projectId: 'dx' }));
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset).toMatchObject({ binding: 'salesforce/orgs/agents/a.agent', project: 'dx' });
    act(() => requestPluginPanelTool('salesforce', { actionId: 'studio-graph' }));
    expect(screen.getByTestId('plugin-tool').dataset.project).toBe('dx');
    // Another project's resource gets its own panel in that project.
    act(() => select({ id: '["other","agents/a.agent"]', view: 'agents/a.agent', projectId: 'other' }));
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset.project).toBe('other');
    // Without a named project the composer falls back to the user's own pick.
    act(() => select({ id: 'plain' }));
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset.project).toBe('');
  });

  it('keeps a project tab in its own project whatever the selection names', () => {
    function Editor() {
      const page = usePluginPagePanel()!;
      useLayoutEffect(() => { requestPluginPanelScope('salesforce', { id: 'a', view: 'a', projectId: 'elsewhere' }, page); }, [page]);
      return null;
    }
    render(<PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="tab-project"><Editor /></PluginPanelHostLayout>);
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset.project).toBe('tab-project');
  });

  it('keeps a dedicated resource window off a project named by another selection', () => {
    function Editor() {
      const page = usePluginPagePanel()!;
      useLayoutEffect(() => { requestPluginPanelScope('salesforce', { id: 'other', projectId: 'elsewhere' }, page); }, [page]);
      return null;
    }
    render(<PluginPanelHostLayout pluginId="salesforce" panelPath="orgs" resourceId="locked" separateWindow><Editor /></PluginPanelHostLayout>);
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset.project).toBe('');
  });

  it('keeps a long generic resource identity without sending an oversized assistant view', () => {
    render(<PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="p" resourceId={'x'.repeat(501)} separateWindow><div /></PluginPanelHostLayout>);
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset.binding).toBe('salesforce/salesforce/-');
  });

  it('receives an initial resource selection from the editor layout effect before host subscription', () => {
    function Editor() {
      const page = usePluginPagePanel()!;
      useLayoutEffect(() => { requestPluginPanelScope('salesforce', { id: 'a', view: 'a' }, page); }, [page]);
      return null;
    }
    render(<PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="p"><Editor /></PluginPanelHostLayout>);
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset.binding).toBe('salesforce/salesforce/a');
  });

  it('restores a resource workspace when moved into its own window and keeps other resources separate', () => {
    const ui = (resourceId: string, separateWindow: boolean) => <PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="project" resourceId={resourceId} separateWindow={separateWindow}><div>editor</div></PluginPanelHostLayout>;
    let view = render(ui('agents/a.agent', false));
    act(() => requestPluginPanelAgent({ pluginId: 'salesforce', threadId: 'thread-a' }));
    view.unmount();
    view = render(ui('agents/a.agent', true));
    expect(screen.getByTestId('agent-chat').textContent).toBe('thread-a');
    view.unmount();
    view = render(ui('agents/b.agent', true));
    expect(screen.queryByTestId('agent-chat')).toBeNull();
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset.binding).toBe('salesforce/salesforce/agents/b.agent');
    view.unmount();
    view = render(ui('agents/a.agent', false));
    expect(screen.getByTestId('agent-chat').textContent).toBe('thread-a');
  });

  it('does not let a different selection retarget the assistant of a dedicated resource window', () => {
    function Editor() {
      const page = usePluginPagePanel()!;
      useEffect(() => { requestPluginPanelScope('salesforce', { id: 'other', view: 'other' }, page); }, [page]);
      return null;
    }
    render(<PluginPanelHostLayout pluginId="salesforce" panelPath="salesforce" scopeId="p" resourceId="locked" separateWindow><Editor /></PluginPanelHostLayout>);
    fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
    expect(screen.getByTestId('agent-composer').dataset.binding).toBe('salesforce/salesforce/locked');
  });
  it('refuses an empty or oversized draft', () => {
    expect(requestPluginPanelAgent({ pluginId: 'design-docs', draft: { prompt: '   ' } })).toBe(false);
    expect(requestPluginPanelAgent({ pluginId: 'design-docs', draft: { prompt: 'x'.repeat(20_001) } })).toBe(false);
    expect(requestPluginPanelAgent({ pluginId: 'design-docs', draft: 'text' })).toBe(false);
  });

  it('keeps a draft but drops a view it cannot record', () => {
    expect(parsePanelAgentTarget({ draft: { prompt: 'p', view: 'v'.repeat(501) } })).toEqual({ draft: 'p' });
    expect(parsePanelAgentTarget({ draft: { prompt: 'p', view: 42 } })).toEqual({ draft: 'p' });
    expect(parsePanelAgentTarget({ draft: { prompt: 'p', view: '  ' } })).toEqual({ draft: 'p' });
    expect(parsePanelAgentTarget({ draft: { prompt: 'p', view: 'dd_1/a.md' } })).toEqual({ draft: 'p', view: 'dd_1/a.md' });
  });
});

it('publishes a stable record draft, starts the selected bot and reuses its existing tab', async () => {
  desktop.api = desktopApi();
  const recordThread = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('case-thread').mockResolvedValueOnce('case-thread');
  botPanels.push({ id: 'helpers', pluginId: 'helpers', title: 'Helpers', experimental_profileBots: { recordThread } } as unknown as typeof botPanels[number]);
  const bot = { contributorId: 'helpers', botId: 'local', recordKind: 'crm/Case', connectionLabel: 'Test org' };
  function Record() {
    const page = usePluginPagePanel()!;
    const publication = usePluginPagePublicationScope();
    useLayoutEffect(() => {
      requestPluginPageContext('crm', { title: 'Original case', view: 'case-a', mention: { providerId: 'case', itemId: 'org-a/id' } }, page, publication);
    }, [page, publication]);
    return null;
  }
  render(<ProfileBinding.Provider value={{ provider: 'crm/support', binding: { id: 'service', showContext: true, setConnection: () => {},
    pinnedBots: [{ contributorId: 'helpers', botId: 'local', name: 'Triage', projectId: 'project-a', recordKinds: ['crm/Case'] }] } }}>
    <PluginPanelHostLayout pluginId="crm" panelPath="support" scopeId="project-a" subPath="case-a"><Record /></PluginPanelHostLayout>
  </ProfileBinding.Provider>);
  const draft = (view: string) => requestPluginPanelAgent({ pluginId: 'crm', title: 'Triage', draft: { prompt: 'Please triage', view, bot } });
  act(() => { draft('case-b'); });
  expect(screen.getByRole('alert').textContent).toContain('unavailable');
  expect(recordThread).not.toHaveBeenCalled();
  act(() => { draft('case-a'); });
  await screen.findByRole('textbox', { name: 'Message about this record' });
  expect(recordThread.mock.calls[0]![2]).toMatchObject({ pluginId: 'crm', panel: 'support', projectId: 'project-a', view: 'case-a',
    page: { mention: { providerId: 'case', itemId: 'org-a/id' } } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  expect((await screen.findByTestId('agent-chat')).textContent).toBe('case-thread');
  expect(attention).toHaveBeenCalledWith('thread:case-thread', 'project-a', 'service');
  act(() => { draft('case-a'); });
  expect((await screen.findByTestId('agent-chat')).textContent).toBe('case-thread');
  expect(tabLabels().filter(label => label === 'Close Triage')).toHaveLength(1);
});

it('allows reading pages to keep a smaller agent while preserving custom widths', () => {
  desktop.api = null;
  const view = render(<PluginPanelHostLayout pluginId="notes" panelPath="reader"><div data-panel-layout="reading" /></PluginPanelHostLayout>);
  const host = screen.getByTestId('plugin-panel-host-layout');
  Object.defineProperty(host, 'clientWidth', { value: 1400 });
  fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
  expect(host.style.getPropertyValue('--thread-secondary-width')).toBe('420px');
  fireEvent.click(screen.getByTestId('thread-secondary-hide'));
  fireEvent.click(screen.getByTestId('plugin-panel-agent-show'));
  expect(host.style.getPropertyValue('--thread-secondary-width')).toBe('420px');
  view.unmount();
});
