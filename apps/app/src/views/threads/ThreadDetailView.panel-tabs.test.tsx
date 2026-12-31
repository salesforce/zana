// @vitest-environment happy-dom
import { act,cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach,expect,it,vi } from 'vitest';
import type { BotReplySource } from '../../components/thread/secondary-panel/BotReplyDraft.js';
import { buildOptimisticUserTimelineRow } from '../../components/thread/timeline/optimistic-timeline-row.js';
const actions = vi.hoisted(() => ({
  timeline: vi.fn(),
  fork: vi.fn(),
  copy: vi.fn(),
  focusedProjectId: null as string | null
}));
vi.mock('../../lib/copy-text.js', () => ({ copyText: actions.copy }));
const h=vi.hoisted(() => ({botHome:false,primaryAssistant:false,botSend:vi.fn(),openBotReply:null as ((id: string | undefined, title: string, source?: BotReplySource) => void) | null,resolveBotReply:vi.fn(),patchTab:vi.fn(),close:vi.fn(),closeTabs:vi.fn(),closeTab:vi.fn(async () => {}),event:(_:any) => {},updated:(_:any) => {},reconnect:() => {},off:vi.fn(),get:vi.fn(),createTerminal:vi.fn(),addTab:vi.fn(),selectPin:vi.fn(),closeChanges:vi.fn(),panelProps:null as any,bottomProps:null as any,diffProps:null as any,newTabProps:null as any,browserProps:[] as any[],activateTab:vi.fn(),setTabState:vi.fn(),dockEnabled:false,basicCompact:false,compact:false,open:vi.fn(),timeline:vi.fn(),upsert:vi.fn(),state:{tabs:[] as any[],isOpen:true,isMaximized:false,activeId:'info' as string | null,widthPx:320}}));
vi.mock('../../hooks/useHosts.js', () => ({ useHosts: () => [] }));
vi.mock('../../lib/product-client.js',() => ({product:{environments:{status:vi.fn(async () => ({branchName:null})),pullRequest:vi.fn(async () => ({pullRequest:null}))},terminals:{create:h.createTerminal},threads:{get:h.get,fork:actions.fork,timeline:h.timeline,onEvent:(fn:any) => {h.event=fn;return h.off;},onUpdated:(fn:any) => {h.updated=fn;return h.off;}}}}));
vi.mock('../../lib/product-ws.js',() => ({subscribeProductReconnect:(fn:any) => {h.reconnect=fn;return h.off;}}));
vi.mock('../../thread-store.js',async original => ({...await original<any>(),useThreads:Object.assign((pick:any) => pick({threads:[],upsert:h.upsert}),{getState:() => ({threads:[],upsert:h.upsert})})}));
vi.mock('../../store.js',() => ({useData:(pick:any) => pick({projects:[],dockableThreadToolsEnabled:h.dockEnabled})}));
vi.mock('../../hooks/useRouteState.js',() => ({useRouteState:() => ({threadId:'a',isProjectFocused:Boolean(actions.focusedProjectId), focusedProjectId:actions.focusedProjectId})}));
vi.mock('../../hooks/useBasicPanelLayout.js', () => ({useBasicPanelLayout: (_ref:any, basic:boolean) => basic && h.basicCompact}));
vi.mock('../../hooks/useCompactLayout.js',() => ({useCompactLayout:() => h.compact}));
vi.mock('../../components/useMobileThreadTitleTarget.js',() => ({useMobileThreadTitleTarget:() => null,useMobileThreadActionsTarget:() => null,useMobileThreadControlsTarget:() => null}));
vi.mock('../../components/thread/secondary-panel/useThreadSecondaryPanel.js',() => ({useThreadSecondaryPanel:() => ({state:h.state,open:h.open,close:h.close,closeTab:h.closeTab,closeTabs:h.closeTabs,addTab:h.addTab,selectPin:h.selectPin,closeChanges:h.closeChanges,activateTab:h.activateTab,patchTab:h.patchTab,setTabState:h.setTabState})}));
vi.mock('../../components/thread/secondary-panel/ThreadSecondaryPanel.js',() => ({ThreadSecondaryPanel:(props:any) => { if (props.dock?.side !== 'bottom') h.panelProps=props; else h.bottomProps=props; return <aside data-testid="secondary-panel">{props.children}</aside>; }}));
vi.mock('../../components/thread/secondary-panel/BrowserTabDeck.js',() => ({BrowserTabDeck:(props:any) => {h.browserProps.push(props);return null;}}));
vi.mock('../../components/thread/secondary-panel/useInAppBrowserPanel.js',() => ({useInAppBrowserPanel:() => {}}));
vi.mock('../../lib/use-desktop-browser-reveal.js',() => ({useDesktopBrowserReveal:() => {}}));
vi.mock('../../components/thread/secondary-panel/useThreadOpenFileSignal.js',() => ({useThreadOpenFileSignal:() => {},dispatchThreadOpenFile:() => {}}));
vi.mock('../../components/thread/secondary-panel/useThreadOpenTerminalSignal.js',() => ({useThreadOpenTerminalSignal:() => {}}));
vi.mock('../thread-detail/PaneContext.js',() => ({useOptionalPaneContext:() => null,usePaneSecondaryPanelRegistration:() => {}}));
vi.mock('../../components/thread/pending-interactions/useOpenPendingInteractions.js',async original => ({...await original<any>(),useOpenPendingInteractions:() => []}));
vi.mock('../../components/ThreadCommandComposer.js', () => ({
  ThreadCommandComposer: ({ serviceTier, draftReply, onCreated, starters, adaptive }: import('../../components/ThreadCommandComposer.js').ThreadCommandComposerProps) =>
    draftReply ? <button onClick={() => void draftReply.prepare().then(id => onCreated?.(id))}>Send to thread</button>
      : <div data-testid="composer-tier" data-adaptive={String(Boolean(adaptive))} data-starters={String(Boolean(starters))}>{serviceTier ?? 'default'}</div>
}));
vi.mock('../../components/thread/ThreadTimeline.js',() => ({ThreadTimeline:(props:any) => {
  actions.timeline(props);
  const {rows,hasOlder,loadingOlder,onLoadOlder,searchHitRowId,forceExpandedRowIds,loadError,onOpenDiff,onWelcomeChange}=props;
  return <div><button onClick={() => onOpenDiff?.('a.ts')}>Open changed file</button><button onClick={() => onWelcomeChange?.(true)}>Show welcome</button>{rows.length} rows{rows.filter((row: any) => row.id === 'reply-source').map((row: any) => <article key={row.id} data-row-id={row.id}><button aria-label="Reply in thread" data-testid="bot-reply-in-thread" /></article>)}<div data-testid="selected-message">{searchHitRowId}</div><div data-testid="expanded-messages">{[...(forceExpandedRowIds ?? [])].join(',')}</div>{loadError && <div role="alert">{loadError}</div>}{hasOlder && <button disabled={loadingOlder} onClick={onLoadOlder}>Load older</button>}</div>;
}}));
vi.mock('../../components/thread/timeline/PeerMessageReviews.js', () => ({ PeerMessageReviews: () => null }));
vi.mock('../../components/thread/ThreadWorkspaceBanner.js',() => ({ThreadWorkspaceBanner:() => null}));
vi.mock('../../components/thread/ThreadDetailOverflow.js',() => ({ThreadDetailOverflow:({onOpenTools}: { onOpenTools?: () => void }) => onOpenTools ? <button onClick={onOpenTools}>Open tools from agent actions</button> : null}));
vi.mock('../../components/thread/ThreadDetailSearch.js',() => ({ThreadDetailSearch:() => null}));
vi.mock('../../components/thread/timeline/ThreadBanners.js',() => ({ThreadDetailHeading:({title, metadata}:any) => <><h1>{title}</h1>{metadata}</>,ThreadDetailActions:({children}:any) => children,ThreadPromptModeCard:() => null,ThreadStatusBadge:() => null,ThreadTodoCard:() => null}));
vi.mock('../../components/thread/timeline/ComposerStackCards.js',() => ({BackgroundCommandsCard:() => null,ModelFallbackCard:() => null,PromptContextBanner:() => null,QueuedMessagesCard:() => null}));
vi.mock('../../components/thread/pending-interactions/ChildThreadPendingBanners.js',() => ({ChildThreadPendingBanners:() => null}));
vi.mock('../../plugins/PluginThreadHeaderActions.js',() => ({PluginThreadHeaderActions:() => null, PluginOwnedThreadTitle:() => null}));
vi.mock('../../plugins/thread-panel-owner.js',() => ({ThreadPanelOwnerProvider:({children}:any) => children}));
vi.mock('../../components/thread/secondary-panel/ThreadInfoContent.js',() => ({ThreadInfoContent:(props:any) => <div data-testid="tab-ThreadInfoContent" data-props={JSON.stringify(props,(_k,v) => typeof v === 'function' ? undefined : v)}/>}));
vi.mock('../../components/thread/ThreadDiffPanel.js',() => ({ThreadDiffPanel:(props:any) => {h.diffProps=props;return <div data-testid="tab-ThreadDiffPanel" data-props={JSON.stringify(props,(_k,v) => typeof v === 'function' ? undefined : v)}/>;}}));
vi.mock('../../components/thread/secondary-panel/ThreadNewTabPage.js',() => ({ThreadNewTabPage:(props:any) => {h.newTabProps=props;return <div data-testid="tab-ThreadNewTabPage" data-props={JSON.stringify(props,(_k,v) => typeof v === 'function' ? undefined : v)}/>;}}));
vi.mock('../../components/thread/secondary-panel/ThreadFilePreviewTab.js',() => ({ThreadFilePreviewTab:(props:any) => <div data-testid="tab-ThreadFilePreviewTab" data-props={JSON.stringify(props,(_k,v) => typeof v === 'function' ? undefined : v)}/>}));
vi.mock('../../components/thread/secondary-panel/ThreadTerminalTab.js',() => ({ThreadTerminalTab:(props:any) => <div data-testid="tab-ThreadTerminalTab" data-props={JSON.stringify(props,(_k,v) => typeof v === 'function' ? undefined : v)}/>}));
vi.mock('../../components/thread/secondary-panel/ThreadPluginTab.js',() => ({ThreadPluginTab:(props:any) => <div data-testid="tab-ThreadPluginTab" data-props={JSON.stringify(props,(_k,v) => typeof v === 'function' ? undefined : v)} onClick={() => props.onTabStateChange({ place: 3 })}/>}));
vi.mock('../../components/thread/secondary-panel/ThreadExplorerTab.js',() => ({ThreadExplorerTab:(props:any) => <div data-testid="tab-ThreadExplorerTab" data-props={JSON.stringify(props,(_k,v) => typeof v === 'function' ? undefined : v)}/>}));
vi.mock('../../components/thread/secondary-panel/ThreadInboxTab.js',() => ({ThreadInboxTab:(props:any) => <div data-testid="tab-ThreadInboxTab" data-props={JSON.stringify(props,(_k,v) => typeof v === 'function' ? undefined : v)}/>}));
vi.mock('../../lib/bot-reply-notifications.js', () => ({ resolveBotReply: h.resolveBotReply }));
vi.mock('./useBotConversation.js', async original => ({
  ...await original<typeof import('./useBotConversation.js')>(),
  useBotConversation: (_threadId: string, _owner: string, open: NonNullable<typeof h.openBotReply>) => {
    h.openBotReply = open;
    return { bot: h.botHome ? { home: true } : null, isPrimaryAssistant: h.primaryAssistant, feed: { posts: [] }, prepareReply: h.botSend };
  }
}));
vi.mock('../../components/thread/secondary-panel/PanelAgentTab.js', () => ({
  PanelAgentTab: ({ threadId, onCreated, leadingContent, onReplyFileCount }: {
    threadId: string; onCreated(id: string): void; leadingContent?: React.ReactNode; onReplyFileCount?: (count: number) => void;
  }) => <>{leadingContent}<button onClick={() => onCreated('replacement')}>Reply chat {threadId}</button>
    {onReplyFileCount && <button onClick={() => onReplyFileCount(2)}>Report files</button>}</>
}));
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';
import { clearPluginSlots, interpretPluginApp } from '../../plugins/plugin-slots.js';
import { loadSecondaryPanelState } from '../../components/thread/secondary-panel/threadSecondaryPanelState.js';
import { readThreadRecentItems } from '../../components/thread/secondary-panel/threadRecentItems.js';
import { ThreadDetail } from './ThreadDetailView.js';
import { getBasicUiMode, setBasicUiMode } from '../../lib/basic-ui.js';
afterEach(() => {actions.focusedProjectId = null;cleanup();setBasicUiMode('advanced');vi.clearAllMocks();h.botHome=false;h.primaryAssistant=false;h.openBotReply=null;h.dockEnabled=false;h.basicCompact=false;h.compact=false;h.bottomProps=null;h.browserProps=[];localStorage.clear();});

const tabs = [
  { id: 't-new', kind: 'new-tab', title: 'New Tab' },
  { id: 't-file', kind: 'file-preview', title: 'a.ts', path: 'a.ts' },
  { id: 't-browser', kind: 'browser', title: 'Browser', url: '' },
  { id: 't-term', kind: 'terminal', title: 'Terminal', sessionId: 's1' },
  { id: 't-explorer', kind: 'explorer', title: 'Explorer' },
  { id: 't-inbox', kind: 'inbox', title: 'Inbox' },
  { id: 't-plugin', kind: 'plugin', title: 'Graph', moduleId: 'salesforce', actionId: 'graph', params: { node: 'n1' }, layout: 'flush' }
];
const expected: Record<string, string | null> = {
  info: 'ThreadInfoContent', 't-new': 'ThreadNewTabPage', 't-file': 'ThreadFilePreviewTab', 't-browser': null,
  't-term': null, 't-explorer': 'ThreadExplorerTab', 't-inbox': 'ThreadInboxTab', 't-plugin': 'ThreadPluginTab'
};

it('shows each side-panel tab kind and tells a plugin tab its surface and tab id', async () => {
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Panel thread', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  h.state.tabs = tabs;
  const content = () => <MemoryRouter><ThreadDetail threadId="a"/></MemoryRouter>;
  const view = render(content());
  await act(async () => {});
  for (const [activeId, component] of Object.entries(expected)) {
    h.state = { ...h.state, activeId };
    view.rerender(content());
    const shown = Object.values(expected).filter(Boolean).map(name => screen.queryByTestId(`tab-${name}`)).filter(Boolean);
    // A terminal needs a project; a browser tab draws through the native deck.
    expect(shown.map(node => node!.dataset.testid)).toEqual(component ? [`tab-${component}`] : []);
  }
  h.state = { ...h.state, activeId: 't-plugin' };
  view.rerender(content());
  expect(JSON.parse(screen.getByTestId('tab-ThreadPluginTab').dataset.props!)).toMatchObject({
    moduleId: 'salesforce', threadId: 'a', actionId: 'graph', params: { node: 'n1' }, layout: 'flush', surface: 'thread', tabId: 't-plugin'
  });
  // A plugin tab saves its place through the panel.
  fireEvent.click(screen.getByTestId('tab-ThreadPluginTab'));
  expect(h.setTabState).toHaveBeenCalledWith('t-plugin', { place: 3 });
  // Diff and Plan pins without an environment or plan fall back to their empty states.
  h.state = { ...h.state, activeId: 'diff' };
  view.rerender(content());
  expect(screen.getByText('No environment is attached to this agent.')).toBeTruthy();
});


it('omits project metadata for the built-in Zana conversation', async () => {
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Bot chat', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  setBasicUiMode('basic');
  const content = () => <MemoryRouter><ThreadDetail threadId="a" /></MemoryRouter>;
  const view = render(content());
  await screen.findByRole('heading', { name: 'Bot chat' });
  expect(screen.getByTestId('thread-detail').classList.contains('bot-chat-home')).toBe(false);
  expect(view.container.querySelector('.basic-thread-project')?.textContent).toBe('Conversation');
  h.primaryAssistant = true;
  view.rerender(content());
  expect(view.container.querySelector('.basic-thread-project')).toBeNull();
});

it('offers conversation starters in the Zana assistant welcome but not in other bot chats', async () => {
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Bot chat', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  h.botHome = true;
  const content = () => <MemoryRouter><ThreadDetail threadId="a" /></MemoryRouter>;
  const view = render(content());
  await screen.findByRole('heading', { name: 'Bot chat' });
  expect(screen.getByTestId('thread-detail').classList.contains('bot-chat-home')).toBe(true);
  expect(screen.getByTestId('composer-tier').dataset.adaptive).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Show welcome' }));
  expect(screen.getByTestId('composer-tier').dataset.adaptive).toBe('false');
  expect(screen.getByTestId('composer-tier').dataset.starters).toBe('false');
  h.primaryAssistant = true;
  view.rerender(content());
  expect(screen.getByTestId('composer-tier').dataset.starters).toBe('true');
});

it('quick-add appends tools to the chosen dock and reports terminal creation failures', async () => {
  h.dockEnabled = true;
  h.state = { tabs: [], isOpen: true, isMaximized: false, activeId: 'info', widthPx: 320 };
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Dock thread', status: 'idle', createdAt: 1, projectId: 'p', hostId: 'host', environmentId: 'env', cwd: '/checkout' } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  render(<MemoryRouter><ThreadDetail threadId="a"/></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Dock thread' })).toBeTruthy());
  expect(h.panelProps.onAddTool).toBeTypeOf('function');
  act(() => h.panelProps.onAddTool('browser'));
  expect(h.addTab).toHaveBeenLastCalledWith({ kind: 'browser', title: 'Browser', url: '', id: expect.stringMatching(/^browser:/) });
  act(() => h.panelProps.onAddTool('explorer'));
  expect(h.addTab).toHaveBeenLastCalledWith({ kind: 'explorer', title: 'Explorer', id: expect.stringMatching(/^explorer:/) });
  expect(h.selectPin).toHaveBeenLastCalledWith('info');
  h.createTerminal.mockResolvedValueOnce({ ok: true, value: { id: 'shell', title: 'Shell' } });
  await act(async () => h.panelProps.onAddTool('terminal'));
  expect(h.createTerminal).toHaveBeenCalledWith({ projectId: 'p', profile: 'shell', hostId: 'host', workspace: { kind: 'reuse', environmentId: 'env' }, cwd: '/checkout', cols: 80, rows: 24, prompt: undefined, title: 'Terminal' });
  expect(h.addTab).toHaveBeenLastCalledWith({ kind: 'terminal', title: 'Shell', sessionId: 'shell', id: expect.stringMatching(/^terminal:/) });
  const added = h.addTab.mock.calls.length;
  h.createTerminal.mockResolvedValueOnce({ ok: false, message: 'Host unavailable' });
  await act(async () => h.panelProps.onAddTool('terminal'));
  expect(screen.getByRole('alert').textContent).toContain('Host unavailable');
  expect(h.addTab).toHaveBeenCalledTimes(added);
  h.createTerminal.mockRejectedValueOnce(new Error('Connection lost'));
  await act(async () => h.panelProps.onAddTool('terminal'));
  expect(screen.getByRole('alert').textContent).toContain('Connection lost');
  expect(h.addTab).toHaveBeenCalledTimes(added);
});

it('hides Changes until it is opened, then lets it close again', async () => {
  h.dockEnabled = true;
  h.state = { tabs: [], isOpen: true, isMaximized: false, activeId: 'info', widthPx: 320 };
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Closed changes', status: 'idle', createdAt: 1, projectId: 'p', hostId: 'host', environmentId: 'env' } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  const content = () => <MemoryRouter><ThreadDetail threadId="a"/></MemoryRouter>;
  const view = render(content());
  await waitFor(() => expect(h.panelProps.onOpenDiff).toBeTypeOf('function'));
  expect(h.panelProps.showDiffPin).toBe(false);
  act(() => h.panelProps.onOpenDiff());
  expect(h.selectPin).toHaveBeenLastCalledWith('diff');
  h.state = { ...h.state, activeId: 'diff', changesOpen: true } as typeof h.state;
  view.rerender(content());
  expect(h.panelProps.showDiffPin).toBe(true);
  act(() => h.panelProps.onCloseDiff());
  expect(h.closeChanges).toHaveBeenCalled();
});

it('moves pinned views between panes and keeps independent selections without closable tool tabs', async () => {
  h.dockEnabled = true;
  h.state = { tabs: [], isOpen: true, isMaximized: false, activeId: 'info', widthPx: 320, changesOpen: true } as typeof h.state;
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Pinned tabs', status: 'idle', createdAt: 1, projectId: 'p', hostId: 'host', environmentId: 'env' } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  const content = () => <MemoryRouter><ThreadDetail threadId="a"/></MemoryRouter>;
  const view = render(content());
  await waitFor(() => expect(h.panelProps.showDiffPin).toBe(true));
  act(() => h.panelProps.dock.onMove('info'));
  expect(h.panelProps.showInfoPin).toBe(false);
  expect(h.bottomProps.showInfoPin).toBe(true);
  expect(h.bottomProps.state).toMatchObject({ activeId: 'info', tabs: [], isOpen: true });
  act(() => h.panelProps.onSelectDiff());
  expect(h.selectPin).toHaveBeenLastCalledWith('diff');
  expect(h.panelProps.state.activeId).toBe('diff');
  act(() => h.bottomProps.onSelectInfo());
  expect(h.selectPin).toHaveBeenLastCalledWith('info');
  expect(h.panelProps.state.activeId).toBe('diff');
  expect(h.bottomProps.state.activeId).toBe('info');
  act(() => h.diffProps.onClose());
  expect(h.closeChanges).toHaveBeenCalledTimes(1);
  expect(h.bottomProps.state.activeId).toBe('info');
  expect(h.panelProps.state.activeId).toBe('diff');
  act(() => h.bottomProps.dock.onToggleCollapsed());
  expect(h.bottomProps.dock.collapsed).toBe(true);
  act(() => h.bottomProps.onSelectInfo());
  expect(h.bottomProps.dock.collapsed).toBe(false);
  h.state = { ...h.state, activeId: 'diff' };
  view.rerender(content());
  act(() => h.panelProps.dock.onMove('diff'));
  expect(h.bottomProps.showDiffPin).toBe(true);
  expect(h.panelProps.showDiffPin).toBe(false);
  act(() => h.bottomProps.dock.onToggleCollapsed());
  act(() => screen.getByRole('button', { name: 'Open changed file' }).click());
  expect(h.bottomProps.dock.collapsed).toBe(false);
  expect(h.bottomProps.state.activeId).toBe('diff');
  act(() => h.bottomProps.dock.onMove('diff'));
  expect(h.panelProps.showDiffPin).toBe(true);
  expect(h.selectPin).toHaveBeenLastCalledWith('diff');
  expect(h.activateTab).not.toHaveBeenCalled();
  expect(h.addTab).not.toHaveBeenCalled();
  act(() => screen.getByRole('button', { name: 'Open changed file' }).click());
  expect(h.panelProps.state.activeId).toBe('diff');
  h.state = { ...h.state, tabs: [{ id: 'browser', kind: 'browser', title: 'Browser' }] };
  view.rerender(content());
  act(() => h.panelProps.onActivateTab('browser'));
  expect(h.activateTab).toHaveBeenLastCalledWith('browser');
  act(() => h.panelProps.dock.onMove('browser'));
  act(() => h.bottomProps.onActivateTab('browser'));
  expect(h.bottomProps.state.activeId).toBe('browser');
  act(() => h.bottomProps.dock.onMove('browser'));
  expect(h.panelProps.state.activeId).toBe('browser');
  const event = { dataTransfer: { setData: vi.fn(), effectAllowed: '', dropEffect: '' }, preventDefault: vi.fn() };
  act(() => { h.panelProps.dock.onDragOver(event); h.panelProps.dock.onDrop(event); });
  expect(event.preventDefault).not.toHaveBeenCalled();
  act(() => h.panelProps.dock.onDragStart(event, 'browser'));
  expect(event.dataTransfer.setData).toHaveBeenCalledWith('application/x-zcc-thread-tool', 'browser');
  expect(event.dataTransfer.effectAllowed).toBe('move');
  act(() => h.bottomProps.dock.onDragOver(event));
  expect(event.dataTransfer.dropEffect).toBe('move');
  act(() => h.bottomProps.dock.onDrop(event));
  expect(h.bottomProps.state.activeId).toBe('browser');
  act(() => h.bottomProps.dock.onDragStart(event, 'info'));
  act(() => h.panelProps.dock.onDrop(event));
  expect(h.panelProps.showInfoPin).toBe(true);
  expect(h.panelProps.state.activeId).toBe('info');
  act(() => h.panelProps.dock.onDragEnd());
  act(() => h.panelProps.onNewTab());
  expect(h.addTab).toHaveBeenLastCalledWith({ id: expect.stringMatching(/^new-tab:/), kind: 'new-tab', title: 'New Tab' });
  act(() => h.bottomProps.onNewTab());
  const newTab = h.addTab.mock.calls.at(-1)![0];
  h.state = { ...h.state, activeId: newTab.id, tabs: [...h.state.tabs, newTab] };
  view.rerender(content());
  expect(h.bottomProps.state.activeId).toBe(newTab.id);
});

it('keeps the native composer and selected document mounted across Basic and Advanced', async () => {
  h.state = { tabs, isOpen: true, isMaximized: false, activeId: 't-file', widthPx: 320 };
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Document chat', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  render(<MemoryRouter initialEntries={['/thread/a']}><ThreadDetail threadId="a"/></MemoryRouter>);
  await screen.findByRole('heading', { name: 'Document chat' });
  const composer = screen.getByTestId('composer-tier');
  const document = screen.getByTestId('tab-ThreadFilePreviewTab');
  const state = h.state;
  act(() => setBasicUiMode('basic'));
  expect(h.panelProps.basic).toBe(true);
  expect(screen.getByTestId('composer-tier')).toBe(composer);
  expect(screen.getByTestId('tab-ThreadFilePreviewTab')).toBe(document);
  expect(h.panelProps.state).toBe(state);
  act(() => h.panelProps.onOpenAdvanced());
  expect(getBasicUiMode()).toBe('advanced');
  expect(h.panelProps.basic).toBe(false);
  expect(screen.getByTestId('composer-tier')).toBe(composer);
  expect(screen.getByTestId('tab-ThreadFilePreviewTab')).toBe(document);
  expect(h.setTabState).not.toHaveBeenCalled();
  expect(h.activateTab).not.toHaveBeenCalled();
});

it('hides native browser views on retained unsupported routes in Basic and restores them in Advanced', async () => {
  h.state = { tabs, isOpen: true, isMaximized: false, activeId: 't-browser', widthPx: 320 };
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Browser chat', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  render(<MemoryRouter initialEntries={['/settings']}><ThreadDetail threadId="a"/></MemoryRouter>);
  await screen.findByRole('heading', { name: 'Browser chat' });
  expect(h.browserProps.at(-1).canShowNativeBrowserView).toBe(true);
  act(() => setBasicUiMode('basic'));
  expect(h.browserProps.at(-1).canShowNativeBrowserView).toBe(false);
  expect(h.state.activeId).toBe('t-browser');
  act(() => setBasicUiMode('advanced'));
  expect(h.browserProps.at(-1).canShowNativeBrowserView).toBe(true);
});

it('retains the saved bottom browser dock while only the right browser is visible in Basic', async () => {
  h.dockEnabled = true;
  h.state = { tabs, isOpen: true, isMaximized: false, activeId: 't-browser', widthPx: 320 };
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Dock browser chat', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  render(<MemoryRouter initialEntries={['/thread/a']}><ThreadDetail threadId="a"/></MemoryRouter>);
  await screen.findByRole('heading', { name: 'Dock browser chat' });
  act(() => h.panelProps.dock.onMove('t-browser'));
  expect(h.bottomProps.state.activeId).toBe('t-browser');
  expect(h.browserProps.at(-1).canShowNativeBrowserView).toBe(true);
  act(() => setBasicUiMode('basic'));
  expect(h.bottomProps.state.activeId).toBe('t-browser');
  expect(h.bottomProps.basic).toBe(true);
  expect(h.browserProps.at(-1).canShowNativeBrowserView).toBe(false);
  act(() => setBasicUiMode('advanced'));
  expect(h.bottomProps.state.activeId).toBe('t-browser');
  expect(h.browserProps.at(-1).canShowNativeBrowserView).toBe(true);
});

it('makes a narrow Basic result exclusive and restores the same composer on return', async () => {
  h.basicCompact = true;
  h.state = { tabs, isOpen: true, isMaximized: false, activeId: 't-file', widthPx: 320 };
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Narrow chat', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  const ui = () => <MemoryRouter initialEntries={['/thread/a']}><ThreadDetail threadId="a"/></MemoryRouter>;
  const view = render(ui());
  await screen.findByRole('heading', { name: 'Narrow chat' });
  const composer = screen.getByTestId('composer-tier');
  const main = composer.closest<HTMLElement>('.thread-detail-main')!;
  act(() => setBasicUiMode('basic'));
  expect(h.panelProps.basicCompact).toBe(true);
  expect(main.hidden).toBe(true);
  expect(main.hasAttribute('inert')).toBe(true);
  expect(screen.queryByRole('heading', { name: 'Narrow chat' })).toBeNull();
  h.state = { ...h.state, isOpen: false };
  view.rerender(ui());
  expect(main.hidden).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show right panel' }));
  expect(main.hasAttribute('inert')).toBe(false);
  expect(screen.getByTestId('composer-tier')).toBe(composer);
  act(() => setBasicUiMode('advanced'));
  expect(screen.getByTestId('thread-detail').hasAttribute('data-basic-panel-compact')).toBe(false);
});

it('opens compact tools in both views and keeps the covered conversation inert', async () => {
  h.compact = true;
  h.basicCompact = true;
  h.state = { tabs, isOpen: false, isMaximized: false, activeId: 'info', widthPx: 320 };
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Mobile chat', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  const ui = () => <MemoryRouter><ThreadDetail threadId="a" /></MemoryRouter>;
  const view = render(ui());
  await screen.findByRole('heading', { name: 'Mobile chat' });

  fireEvent.click(screen.getByRole('button', { name: 'Open tools from agent actions' }));
  expect(h.open).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'Show right panel' })).toBeNull();
  const chat = screen.getByTestId('composer-tier').closest<HTMLElement>('.thread-detail-main')!;
  h.state = { ...h.state, isOpen: true };
  view.rerender(ui());
  expect(chat.hidden).toBe(false);
  expect(chat.hasAttribute('inert')).toBe(true);
  expect(screen.queryByRole('button', { name: 'Open tools from agent actions' })).toBeNull();

  h.state = { ...h.state, isOpen: false };
  act(() => setBasicUiMode('basic'));
  expect(chat.hasAttribute('inert')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Conversation actions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Thread tools' }));
  expect(h.open).toHaveBeenCalledTimes(2);
});

it('opens new-tab thread-storage matches as storage previews and records them as recents', async () => {
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Storage thread', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  h.state = { tabs: [{ id: 't-new', kind: 'new-tab', title: 'New Tab' }], isOpen: true, isMaximized: false, activeId: 't-new', widthPx: 320 };
  render(<MemoryRouter><ThreadDetail threadId="a"/></MemoryRouter>);
  await waitFor(() => expect(h.newTabProps?.onOpenStorageFile).toBeTypeOf('function'));
  act(() => h.newTabProps.onOpenStorageFile('out/report.html', 'report.html'));
  expect(h.addTab).toHaveBeenLastCalledWith({ kind: 'storage-preview', title: 'report.html', path: 'out/report.html' });
  expect(readThreadRecentItems('a')).toEqual([
    expect.objectContaining({ kind: 'file', source: 'thread-storage', path: 'out/report.html' })
  ]);
});

it('quick-add shows registered project shortcuts for threads and reuses the tab in its dock', async () => {
  h.dockEnabled = true;
  h.state = { tabs: [], isOpen: true, isMaximized: false, activeId: 'info', widthPx: 320 };
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Project shortcuts', status: 'idle', projectId: 'p' } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  const component = () => null;
  interpretPluginApp('example', definePluginApp(app => {
    app.slots.threadPanelAction({ id: 'browse', title: 'Documents', component, projectTabShortcut: true });
    app.slots.threadPanelAction({ id: 'other', title: 'Other', component });
    app.slots.threadPanelAction({ id: 'cli', title: 'CLI', component, projectTabShortcut: true, scopes: ['agent-session'] });
  }));
  const content = () => <MemoryRouter><ThreadDetail threadId="a" /></MemoryRouter>;
  const view = render(content());
  try {
    await waitFor(() => expect(h.panelProps.projectShortcuts.map((item: { label: string }) => item.label)).toEqual(['Documents']));
    act(() => h.panelProps.projectShortcuts[0].run());
    const added = h.addTab.mock.lastCall?.[0];
    expect(added).toMatchObject({ kind: 'plugin', moduleId: 'example', actionId: 'browse', title: 'Documents' });
    h.state = { ...h.state, tabs: [added], activeId: added.id };
    view.rerender(content());
    act(() => h.panelProps.projectShortcuts[0].run());
    expect(h.addTab).toHaveBeenCalledOnce();
    expect(h.activateTab).toHaveBeenLastCalledWith(added.id);
  } finally {
    view.unmount();
    clearPluginSlots('example');
  }
});


it.each(['empty', 'preview', 'plan', 'unavailable'] as const)('preserves the right destination when opening Basic bot tools (%s)', async mode => {
  setBasicUiMode('basic');
  h.botHome = true;
  h.state = { tabs: mode === 'preview' ? [tabs[1]] : [], isOpen: false, isMaximized: false,
    activeId: mode === 'preview' ? 't-file' : mode === 'plan' ? 'plan' : 'info', widthPx: 320 };
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Research', status: 'idle', originPluginId: 'example' } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  interpretPluginApp('example', definePluginApp(app => {
    app.slots.threadPanelAction({ id: 'other', title: 'Other', component: () => null });
    if (mode !== 'unavailable') app.slots.threadPanelAction({
      id: 'profile', title: 'Profile', component: () => null, experimental_ownedThreadTitle: () => null
    });
  }));
  const view = render(<MemoryRouter><ThreadDetail threadId="a" /></MemoryRouter>);
  try {
    await screen.findByRole('heading', { name: 'Research' });
    fireEvent.click(screen.getByRole('button', { name: 'Show right panel' }));
    if (mode === 'empty') {
      expect(h.open).not.toHaveBeenCalled();
      expect(loadSecondaryPanelState('a').tabs).toContainEqual(expect.objectContaining({
        kind: 'plugin', moduleId: 'example', actionId: 'profile'
      }));
    } else {
      expect(h.open).toHaveBeenCalledOnce();
      expect(loadSecondaryPanelState('a').tabs).toHaveLength(0);
    }
  } finally {
    view.unmount();
    clearPluginSlots('example');
  }
});

function CurrentLocation() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="current-location">{pathname + search + hash}</output>;
}

it.each([false, true])('removes bot inspector pins and falls back to the discussion (dock: %s)', async dock => {
  h.botHome = true;
  h.dockEnabled = dock;
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Home', status: 'idle', environmentId: 'env' } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  h.state = { ...h.state, isOpen: true, activeId: 'diff', tabs: [] };
  const content = () => <MemoryRouter><ThreadDetail threadId="a" /></MemoryRouter>;
  const view = render(content());
  await screen.findByText('Open a reply or a file from the conversation.');
  expect(h.panelProps.showInfoPin).toBe(false);
  expect(h.panelProps.showDiffPin).toBe(false);
  expect(screen.queryByTestId('tab-ThreadInfoContent')).toBeNull();
  h.state = { ...h.state, tabs: [{ kind: 'agent', title: 'Discussion', id: 'topic', threadId: 'child', botDiscussion: true }] };
  view.rerender(content());
  fireEvent.click(screen.getByText('Report files'));
  expect(h.patchTab).toHaveBeenCalledWith('topic', { replyFileCount: 2 });
  expect(h.panelProps.state.activeId).toBe('topic');
  fireEvent.click(screen.getByText('Open changed file'));
  expect(h.selectPin).not.toHaveBeenCalledWith('diff');
});

it('targets the clicked reply file, preserves Chat and excludes non-file tools from bulk closes', async () => {
  h.get.mockResolvedValue({ thread: { id: 'child', title: 'Checkout', status: 'idle', projectId: 'checkout' } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  const files = ['one', 'two', 'three'].map(id => ({ id, kind: 'file-preview', path: id, title: id }));
  h.state = { ...h.state, isOpen: true, activeId: 'one', tabs: [...files, tabs[2]] };
  render(<MemoryRouter><ThreadDetail threadId="child" embedded onReplyFileCount={vi.fn()} /></MemoryRouter>);
  const middle = await screen.findByRole('button', { name: 'two' });
  const item = (name: string) => screen.getByRole('menuitem', { name });
  fireEvent.contextMenu(middle);
  fireEvent.keyDown(item('Close tab'), { key: 'Escape' });
  expect(document.activeElement).toBe(middle);
  expect(h.closeTab).not.toHaveBeenCalled();
  fireEvent.keyDown(middle, { key: 'F10', shiftKey: true });
  fireEvent.click(item('Close tab'));
  expect(h.closeTab).toHaveBeenCalledWith('two');
  expect(h.activateTab).not.toHaveBeenCalled();
  for (const [label, ids] of [
    ['Close tabs to the left', ['one']], ['Close tabs to the right', ['three']],
    ['Close other tabs', ['one', 'three']], ['Close all tabs', ['one', 'two', 'three']]
  ] as const) {
    fireEvent.contextMenu(middle);
    fireEvent.click(item(label));
    expect(h.closeTabs).toHaveBeenLastCalledWith(ids);
  }
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Chat' }));
  expect(screen.queryByRole('menuitem', { name: 'Close tab' })).toBeNull();
  expect(item('Close tabs to the left').hasAttribute('disabled')).toBe(true);
  fireEvent.click(item('Close tabs to the right'));
  expect(h.closeTabs).toHaveBeenLastCalledWith(['one', 'two', 'three']);
});

it('renders reply previews in the child scope without replacing the composer or mounting a third column', async () => {
  h.get.mockResolvedValue({ thread: { id: 'child', title: 'Checkout', status: 'idle', projectId: 'checkout' } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  const count = vi.fn();
  const project = { id: 'project', kind: 'file-preview', title: 'report.ts', path: 'src/report.ts', lineNumber: 12 };
  const storage = { id: 'stored', kind: 'storage-preview', title: 'report.html', path: 'report.html' };
  h.state = { ...h.state, isOpen: true, activeId: 'stored', tabs: [project, storage, tabs[2]] };
  const content = () => <MemoryRouter><ThreadDetail threadId="child" embedded onReplyFileCount={count} /></MemoryRouter>;
  const view = render(content());
  await screen.findByText('Checkout');
  expect(screen.getByTestId('thread-detail').classList.contains('bot-chat-reply')).toBe(true);
  expect(screen.getByTestId('composer-tier').dataset.adaptive).toBe('true');
  const composer = screen.getByTestId('composer-tier');
  const preview = () => JSON.parse(screen.getByTestId('tab-ThreadFilePreviewTab').dataset.props!);
  expect(preview()).toMatchObject({ threadId: 'child', projectId: 'checkout', storage: true, path: 'report.html' });
  const selected = screen.getByRole('button', { name: 'report.html' });
  expect(document.activeElement).toBe(selected);
  fireEvent.keyDown(selected, { key: 'Escape' });
  expect(h.closeTab).toHaveBeenCalledWith('stored');
  expect(screen.queryByTestId('secondary-panel')).toBeNull();
  expect(count).toHaveBeenLastCalledWith(2);
  expect(composer.closest<HTMLElement>('.thread-detail-split')?.hidden).toBe(true);
  const file = screen.getByRole('button', { name: 'report.ts' });
  fireEvent.click(file);
  expect(h.activateTab).toHaveBeenCalledWith('project');
  h.state = { ...h.state, activeId: 'project' };
  view.rerender(content());
  expect(preview()).toMatchObject({ threadId: 'child', projectId: 'checkout', storage: false, lineNumber: 12 });
  fireEvent.keyDown(file, { key: 'End' });
  expect(h.activateTab).toHaveBeenLastCalledWith('stored');
  fireEvent.keyDown(file, { key: 'ArrowLeft' });
  expect(h.close).toHaveBeenCalledOnce();
  fireEvent.keyDown(file, { key: 'ArrowRight', ctrlKey: true });
  fireEvent.keyDown(file, { key: 'Enter' });
  expect(h.activateTab).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: 'Close report.ts' }));
  expect(h.closeTab).toHaveBeenCalledWith('project');
  h.state = { ...h.state, activeId: 'info', tabs: [storage] };
  view.rerender(content());
  expect(screen.getByTestId('composer-tier')).toBe(composer);
  expect(composer.closest<HTMLElement>('.thread-detail-split')?.hidden).toBe(false);
  expect(screen.getByRole('button', { name: 'Chat' }).getAttribute('aria-pressed')).toBe('true');
  h.state = { ...h.state, tabs: [] };
  view.rerender(content());
  expect(screen.queryByRole('toolbar', { name: 'Reply files' })).toBeNull();
  expect(count).toHaveBeenLastCalledWith(0);
});

it('opens the exact notification reply on Bot Home and consumes its URL parameter', async () => {
  h.botHome = true;
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Helper Home', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  h.resolveBotReply.mockResolvedValueOnce({ homeId: 'a', threadId: 'reply', name: 'Helper', title: 'Daily update', sourceSeq: 27 });
  render(<MemoryRouter initialEntries={['/threads/a?replyThread=reply&view=home#latest']}>
    <CurrentLocation/><ThreadDetail threadId="a"/>
  </MemoryRouter>);
  await waitFor(() => expect(h.addTab).toHaveBeenCalledWith({
    kind: 'agent', id: 'bot-reply:27', threadId: 'reply', title: 'Helper · Daily update', botReplySourceSeq: 27
  }));
  // The URL is consumed by a router update that can land a render after addTab; wait for it instead of racing it.
  await waitFor(() => expect(screen.getByTestId('current-location').textContent).toBe('/threads/a?view=home#latest'));
  act(() => h.openBotReply?.('another', 'Explicit reply'));
  expect(h.addTab).toHaveBeenCalledWith({ kind: 'agent', threadId: 'another', title: 'Explicit reply', botDiscussion: true });
});

it('ignores a notification belonging to a different bot Home', async () => {
  h.botHome = true;
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Helper Home', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  h.resolveBotReply.mockResolvedValueOnce({ homeId: 'different', threadId: 'reply', name: 'Other Bot', title: 'Other post' });
  await act(async () => {
    render(<MemoryRouter initialEntries={['/threads/a?replyThread=reply']}><ThreadDetail threadId="a"/></MemoryRouter>);
  });
  expect(h.resolveBotReply).toHaveBeenCalledWith('reply');
  expect(h.addTab).not.toHaveBeenCalled();
});

it('opens a local draft, submits to its source, and returns focus to the Home message', async () => {
  const source = { sourceSeq: 27, text: 'Daily update' };
  const original = buildOptimisticUserTimelineRow({ threadId: 'a', text: source.text });
  const row = { ...original, id: 'reply-source', sourceSeqStart: 27, sourceSeqEnd: 27, role: 'assistant', turnRequest: null };
  h.botHome = true;
  h.compact = true;
  h.botSend.mockResolvedValue('reply');
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Helper Home', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [row], maxSeq: 27, status: 'idle' });
  h.state = { ...h.state, tabs: [], activeId: 'info' };
  const content = () => <MemoryRouter><ThreadDetail threadId="a" /></MemoryRouter>;
  const view = render(content());
  await screen.findByRole('button', { name: 'Reply in thread' });
  act(() => h.openBotReply?.(undefined, 'Daily update', source));
  expect(h.addTab).toHaveBeenCalledWith({
    kind: 'agent', id: 'bot-reply:27', title: 'Daily update', botReplySourceSeq: 27, draftBotReply: source
  });
  const draftTab = { ...h.addTab.mock.lastCall?.[0], draft: 'Follow up' };
  h.state = { ...h.state, tabs: [draftTab], activeId: draftTab.id };
  view.rerender(content());
  fireEvent.click(screen.getByRole('button', { name: 'Send to thread' }));
  await waitFor(() => expect(h.patchTab).toHaveBeenCalledWith(draftTab.id, {
    threadId: 'reply', draft: undefined, draftBotReply: undefined
  }));
  expect(h.botSend).toHaveBeenCalledWith(27);
  h.state = { ...h.state, tabs: [{ ...draftTab, threadId: 'reply', draftBotReply: undefined }] };
  view.rerender(content());
  fireEvent.click(screen.getByRole('button', { name: 'Jump to source message' }));
  expect(h.close).toHaveBeenCalled();
  h.state = { ...h.state, isOpen: false };
  view.rerender(content());
  const shortcut = screen.getByRole('button', { name: 'Reply in thread' });
  await waitFor(() => expect(document.activeElement).toBe(shortcut));
  act(() => h.panelProps.onHide());
  await act(async () => h.panelProps.onCloseTab(draftTab.id));
  expect(h.closeTab).toHaveBeenCalledWith(draftTab.id);
});

it('uses the Home message link when the source row is outside the loaded timeline', async () => {
  const tab = { id: 'bot-reply:27', kind: 'agent', threadId: 'reply', botReplySourceSeq: 27, title: 'Daily update' };
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Helper Home', status: 'idle', createdAt: 1 } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  h.state = { ...h.state, isOpen: true, tabs: [tab], activeId: tab.id };
  render(<MemoryRouter initialEntries={['/threads/a?view=home']}><CurrentLocation/><ThreadDetail threadId="a" /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Jump to source message' }));
  await waitFor(() => expect(screen.getByTestId('current-location').textContent).toBe('/threads/a?view=home&message=27'));
});

it('renders a native agent tab and persists its replacement reply thread', async () => {
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Helper Home', status: 'idle', createdAt: 1, projectId: 'project' } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  const tab = { id: 'reply-tab', kind: 'agent', title: 'Daily update', threadId: 'reply' };
  h.state = { ...h.state, tabs: [tab], activeId: tab.id, isOpen: true };
  render(<MemoryRouter><ThreadDetail threadId="a"/></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Reply chat reply' }));
  expect(h.patchTab).toHaveBeenCalledWith('reply-tab', { threadId: 'replacement' });
});

it('keeps message actions stable on refresh and forks into the current Project', async () => {
  h.get.mockResolvedValue({ thread: { id: 'a', title: 'Action thread', status: 'idle', projectId: 'local' } });
  h.timeline.mockResolvedValue({ rows: [], maxSeq: 0, status: 'idle' });
  const content = () => <MemoryRouter><ThreadDetail threadId="a" embedded /><CurrentLocation /></MemoryRouter>;
  const view = render(content());
  await act(async () => {});
  const previous = actions.timeline.mock.lastCall![0];
  actions.timeline.mockClear();
  view.rerender(content());
  const refreshed = actions.timeline.mock.lastCall![0];
  expect(refreshed.onCopy).toBe(previous.onCopy);
  expect(refreshed.onFork).toBe(previous.onFork);
  refreshed.onCopy('message contents');
  expect(actions.copy).toHaveBeenCalledExactlyOnceWith('message contents');
  actions.fork.mockResolvedValueOnce({ ok: false });
  await act(async () => refreshed.onFork());
  expect(actions.fork).toHaveBeenLastCalledWith('a', undefined);
  expect(screen.getByTestId('current-location').textContent).toBe('/');
  actions.fork.mockResolvedValueOnce({ ok: true, value: { id: 'first' } });
  await act(async () => refreshed.onFork(42));
  expect(actions.fork).toHaveBeenLastCalledWith('a', { sourceSeqEnd: 42 });
  expect(screen.getByTestId('current-location').textContent).toBe('/projects/local/threads/first');
  actions.focusedProjectId = 'focus';
  view.rerender(content());
  actions.fork.mockResolvedValueOnce({ ok: true, value: { id: 'other' } });
  await act(async () => actions.timeline.mock.lastCall![0].onFork(0));
  expect(actions.fork).toHaveBeenLastCalledWith('a', { sourceSeqEnd: 0 });
  expect(screen.getByTestId('current-location').textContent).toBe('/projects/focus/threads/other');
});
