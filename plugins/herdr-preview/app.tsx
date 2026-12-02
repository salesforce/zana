import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { definePluginApp, experimental_useProjects, useZccContext, useZccDeepLinks, useZccNavigate, type PluginAgentsViewProps, type PluginNavPanelProps } from '@zana-ai/zcc-plugin-sdk/app';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { TerminalThemePicker } from './TerminalThemePicker';
import { NativeFleetView } from './NativeFleetView';
import { AgentTerminal } from './AgentTerminal';
import { ProjectTerminal } from './ProjectTerminal';
import { PaneBrowser } from './PaneBrowser';
import { Follower, FollowPane } from './FollowPane';
import { Glyph } from './workbench-icons';
import { useRead } from './workbench-read';
import { draftPane, nativePane, paneLocation, paneName, parseLocation, problem, request, resolveSession, startSession,
  type Action, type Location, type Overview, type Pane, type Preset, type Source, type Target } from './workbench-client';
import styles from './styles';

function WorkbenchStart({ children }: { children: ReactNode }) {
  return <>
    <div className="workbench-appearance"><TerminalThemePicker /></div>
    <div className="workbench-start"><Glyph name="terminal" /><h2>Open a project workbench</h2>{children}</div>
  </>;
}

function ProjectChooser({ pluginId }: { pluginId: string }) {
  const { projects, status } = experimental_useProjects();
  const navigate = useZccNavigate();
  const [checking, setChecking] = useState('');
  const [error, setError] = useState('');
  const current = useRef(0);
  useEffect(() => () => { current.current++; }, []);
  async function choose(projectId: string) {
    const attempt = ++current.current;
    setChecking(projectId);
    setError('');
    try {
      // The host's project display list intentionally omits paths and connection details.
      // The server checks the project's registered execution host before we open its tab.
      await request({ pluginId, projectId }, 'terminalTarget');
      if (attempt === current.current) navigate.toProject(projectId, { tabId: 'herdr-workbench' });
    } catch (cause) {
      if (attempt === current.current) setError(problem(cause));
    } finally {
      if (attempt === current.current) setChecking('');
    }
  }
  return <WorkbenchStart>
    {status === 'loading' ? <p role="status">Loading projects…</p>
      : projects.length ? <PopoverPicklist ariaLabel="Choose a local project" title="Choose a local project" value={checking} placeholder="Choose a local project"
        options={projects.map(project => ({ value: project.id, label: project.name }))} onChange={choose} searchable={projects.length > 6}
        minWidth={220} triggerClassName="follow-choose project-choose" />
      : <p>Add a local project in the Zana sidebar to open its workbench.</p>}
    {error && <p role="alert">{error}</p>}
  </WorkbenchStart>;
}

const pluginId = 'herdr-preview';

function AgentsWorkbench(props: PluginAgentsViewProps) {
  return <NativeFleetView {...props} pluginId={pluginId} />;
}

function HerdrPage({ pluginId, projectId, subPath }: { pluginId: string; projectId?: string; subPath?: string }) {
  const context = useZccContext();
  const navigate = useZccNavigate();
  const links = useZccDeepLinks();
  const address = parseLocation(subPath || context.resourceId);
  const scope = projectId || address?.projectId;
  const mismatch = !!(projectId && address && address.projectId !== projectId);
  useEffect(() => links.on('pane', payload => {
    const location = parseLocation(payload);
    if (location) navigate.toPluginPanel('herdr', { subPath: paneLocation(location.projectId, location.paneId, location.terminalId, location.workspaceKind) });
  }), [links, navigate]);
  return <Workbench key={[pluginId, scope, address?.workspaceKind, address?.paneId, address?.terminalId, context.resourceRequestId].join('/')}
    pluginId={pluginId} projectId={scope} workspaceKind={mismatch ? undefined : address?.workspaceKind} address={mismatch ? undefined : address} />;
}

export function Workbench({ pluginId, projectId, workspaceKind, address, compact = false, toolbarStart }: Source & {
  address?: Location;
  compact?: boolean;
  toolbarStart?: ReactNode;
}) {
  const source = { pluginId, projectId, workspaceKind };
  const key = [pluginId, projectId, workspaceKind].join('/');
  const navigate = useZccNavigate();
  const links = useZccDeepLinks();
  const [view, setView] = useState<'live' | 'browse' | 'follow'>(address ? 'browse' : 'live');
  const [visibleShell, setVisibleShell] = useState<{ id?: string; visit: number }>({ visit: 0 });
  const reportVisibleShell = useCallback((id: string | undefined) => {
    setVisibleShell(previous => previous.id === id ? previous : { id, visit: previous.visit + 1 });
  }, []);
  const [revision, setRevision] = useState(0);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [chosenId, setChosenId] = useState<string | undefined>(address?.paneId);
  const [addressed, setAddressed] = useState(address?.paneId);
  const [followed, setFollowed] = useState<Pane>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [started, setStarted] = useState<Target>();
  const working = useRef(false);
  const mounted = useRef(true);
  const chosenText = useRef('');
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const connectionKey = key + '/target' + (compact ? '/' + connectionAttempt : '');
  const targetRead = useRead(connectionKey, async () => {
    const target = await request<Target>(source, 'terminalTarget');
    return { ...target, terminalSessionId: await resolveSession(source, target) };
  }, true, compact ? 0 : revision);
  const coldProject = compact && !targetRead.value?.terminalSessionId ? targetRead.value?.terminalProjectId : undefined;
  const compactStart = useRead(connectionKey + '/start', () => startSession(source, coldProject!, 'shell'), !!coldProject);
  const target = started ?? compactStart.value ?? targetRead.value;
  const sessionId = target?.terminalSessionId;
  useEffect(() => {
    if (!target?.terminalProjectId) return;
    navigate.setPanelScope?.({ id: target.terminalProjectId + '/Herdr workbench', projectId: target.terminalProjectId });
    return () => navigate.setPanelScope?.(null);
  }, [navigate, target?.terminalProjectId]);
  const liveWorkbench = view === 'live' && !!sessionId && sessionId === visibleShell.id;
  // Selecting Herdr again must resolve its current focus before publishing a
  // pane. The previous view may belong to a different shell or an earlier visit.
  const overviewKey = key + '/overview' + (view === 'live' ? '/' + visibleShell.visit : '');
  const overview = useRead(overviewKey, () => request<Overview>(source, 'overview'),
    view === 'live' ? liveWorkbench : !!sessionId || !!address || view === 'browse', revision, liveWorkbench ? 3500 : undefined);
  const data = overview.value;
  const native = nativePane(data);
  const selectedId = chosenId ?? native.pane?.id ?? data?.panes[0]?.id;
  const selectedRow = data?.panes.find(row => row.id === selectedId);
  const staleAddress = !!(addressed && address?.terminalId && selectedRow?.terminalId !== address.terminalId);
  const pagePane = view === 'live' ? native.pane : view === 'follow' ? followed : staleAddress ? undefined : selectedRow;
  useEffect(() => {
    if (!target?.terminalProjectId || !pagePane) return;
    const resourceId = paneLocation(target.terminalProjectId, pagePane.id, pagePane.terminalId, workspaceKind);
    navigate.setPageContext?.({ title: paneName(pagePane).replace(/[\r\n\0]/g, ' ').slice(0, 160), resourceId, view: resourceId });
    return () => navigate.setPageContext?.(null);
  }, [navigate, target?.terminalProjectId, pagePane?.id, pagePane?.terminalId, pagePane?.label, workspaceKind]);
  const output = useRead(key + '/' + selectedId + '/' + (selectedRow?.terminalId || ''), () => request<{text: string}>(source, 'pane', { id: selectedId, terminalId: selectedRow?.terminalId }), view === 'browse' && !!selectedRow && !staleAddress, revision);
  const select = useCallback((id?: string) => { chosenText.current = ''; setAddressed(undefined); setChosenId(id); setIssue(''); }, []);
  async function perform(op: () => Promise<void>) {
    if (working.current) return;
    working.current = true; setBusy(true); setIssue('');
    try { await op(); } catch (e) { if (mounted.current) setIssue(problem(e)); }
    finally { working.current = false; if (mounted.current) setBusy(false); }
  }
  function refresh() { setIssue(''); setRevision(n => n + 1); }
  function reconnect() { setIssue(''); setConnectionAttempt(previous => previous + 1); }
  function browse() { setChosenId(undefined); setAddressed(undefined); chosenText.current = ''; setIssue(''); setView('browse'); }
  const mutate = (action: Action, id?: string, terminalId?: string) => request(source, 'desktop.paneAction', { action, ...(id ? { id } : {}), ...(terminalId ? { terminalId } : {}) });
  function control(action: Action, focus: () => void) {
    void perform(async () => { await mutate(action); if (mounted.current) { refresh(); focus(); } });
  }
  function openPane(pane: Pane) {
    if (!target) return;
    void perform(async () => {
      if (!sessionId) {
        const attached = await startSession(source, target.terminalProjectId, 'shell');
        if (!mounted.current) return;
        setStarted(attached);
      }
      await mutate('focus', pane.id, pane.terminalId);
      if (mounted.current) { refresh(); setView('live'); }
    });
  }
  async function currentPane() {
    const now = await request<Overview>(source, 'overview');
    const focused = nativePane(now).pane;
    if (!focused) throw new Error('Choose a pane in the workbench first.');
    return focused;
  }
  function chat(pane: Pane | undefined, selected: string) {
    if (!target) return;
    void perform(async () => {
      const row = pane || await currentPane();
      if (mounted.current) await draftPane(source, { projectId: target.terminalProjectId, paneId: row.id }, row, selected, navigate, links.base(), () => mounted.current);
    });
  }
  function follow(pane?: Pane) {
    if (!target) return;
    void perform(async () => {
      const row = pane || await currentPane();
      if (!mounted.current) return;
      const params = { projectId: target.terminalProjectId, paneId: row.id, ...(row.terminalId ? { terminalId: row.terminalId } : {}), ...(workspaceKind && { workspaceKind }) };
      if (navigate.openPanelTool?.({ actionId: 'follow-pane', title: 'Follow pane', params })) return;
      setFollowed(row); setView('follow');
    });
  }
  function start(preset: Preset) {
    if (!target?.terminalProjectId) return;
    void perform(async () => {
      const result = await startSession(source, target.terminalProjectId, preset);
      if (mounted.current) { setStarted(result); refresh(); setView('live'); }
    });
  }
  const chooseProject = !projectId && !address && !target && !!targetRead.error;
  const requiresProject = chooseProject && targetRead.error?.includes('Choose a registered Zana project');
  const activeProblem = issue || compactStart.error || (requiresProject ? undefined : targetRead.error);
  const showSetup = !!target && !sessionId && !address && view !== 'browse';
  return <section className={compact ? 'herdr-live herdr-compact' : 'herdr-live'} aria-label={compact ? 'Herdr agent workspace' : 'Herdr'}>
    <style>{styles}</style>
    {compact && !sessionId && <div className="page-head">{toolbarStart}<div className="session-actions"><TerminalThemePicker /></div></div>}
    {activeProblem && <div className="workbench-error" role="alert"><span>{activeProblem}</span><button type="button" onClick={compact && !sessionId ? reconnect : refresh}>Retry</button></div>}
    {compact && !sessionId ? !activeProblem && <p role="status" className="empty-state">{requiresProject ? 'Choose a local project to open Herdr.' : coldProject ? 'Opening Herdr…' : 'Connecting to Herdr…'}</p>
    : chooseProject ? <ProjectChooser pluginId={pluginId} />
    : view === 'follow' && followed && target ? <Follower {...source} projectId={target.terminalProjectId} initial={followed.id} terminalId={followed.terminalId} back={() => { setIssue(''); setView('browse'); }} />
    : view === 'live' && target && sessionId ? <ProjectTerminal key={sessionId} projectId={target.terminalProjectId} preferredSessionId={sessionId} requirePreferredSession onVisibleSessionChange={reportVisibleShell}
        compact={compact} toolbarStart={toolbarStart} onReconnectWorkbench={reconnect}
        onBackLabel="Pane browser" onBack={browse} renderToolbarActions={({ sessionId: visible, selection, focus }) => {
          const ready = visible === sessionId && !!data;
          if (!compact && !ready) return null;
          return <>
            <div className="pane-actions" role="group" aria-label="Pane controls">
              <button type="button" title="Split right (Ctrl+B, v)" aria-label="Split right" disabled={busy || !ready} onClick={() => control('splitRight', focus)}><Glyph name="right" /></button>
              <button type="button" title="Split below (Ctrl+B, -)" aria-label="Split below" disabled={busy || !ready} onClick={() => control('splitBelow', focus)}><Glyph name="below" /></button>
              <button type="button" title={native.layout?.zoomed ? 'Restore panes' : 'Zoom pane'} aria-label={native.layout?.zoomed ? 'Restore panes' : 'Zoom pane'} aria-pressed={!!native.layout?.zoomed} disabled={busy || !ready}
                onClick={() => control('toggleZoom', focus)}><Glyph name={native.layout?.zoomed ? 'restore' : 'zoom'} /></button>
            </div>
            {!compact && <div className="pane-context" role="group" aria-label="Pane context">
              <button type="button" aria-label="Use in chat" title="Use in chat" disabled={busy} onClick={() => chat(undefined, selection())}><Glyph name="chat" /><span>Use in chat</span></button>
              <button type="button" aria-label="Follow pane" title="Follow pane" disabled={busy} onClick={() => follow()}><Glyph name="follow" /></button>
            </div>}
          </>;
        }} />
    : showSetup ? <WorkbenchStart>
        <div><button className="primary-action" type="button" disabled={busy} onClick={() => start('pi-shell')}>SF Pi + shell</button>
          <button className="workbench-link" type="button" disabled={busy} onClick={() => start('shell')}>Shell only</button></div></WorkbenchStart>
    : view === 'browse' ? <>
      <header className="page-head browser-head"><div className="title"><Glyph name="terminal" /><h2>Pane browser</h2></div>
        <div className="session-actions">
          {target?.terminalProjectId && !targetRead.error && <button type="button" className="workbench-link starter-link" disabled={busy} onClick={() => start('pi-shell')}>SF Pi + shell</button>}
          <TerminalThemePicker />
          <button type="button" aria-label="Refresh" title="Refresh" className="icon-button" onClick={refresh}><Glyph name="refresh" /></button>
          {sessionId && <button type="button" className="workbench-link" onClick={() => { setIssue(''); setView('live'); }}>Terminal<Glyph name="arrow" /></button>}
        </div>
      </header>
      {data ? <PaneBrowser data={data} selectedId={staleAddress ? undefined : selectedId} onSelect={select} text={output.value?.text} error={output.error} disabled={busy || !target} addressed={addressed}
          onTextSelection={value => { chosenText.current = value; }} onOpen={openPane} onChat={pane => chat(pane, chosenText.current)} onFollow={follow} />
        : <p className="empty-state" role={overview.error ? 'alert' : 'status'}>{overview.error || 'Reading panes…'}</p>}
    </> : !activeProblem && <p role="status" className="empty-state">Connecting to Herdr…</p>}
    {view === 'live' && sessionId && overview.error && <div role="alert" className="workbench-error"><span>{overview.error}</span><button type="button" onClick={refresh}>Reconnect</button></div>}
  </section>;
}

export default definePluginApp(app => {
  app.slots.experimental_agentsView?.({ id: 'workbench', title: 'Herdr', icon: 'PanelsTopLeft', component: AgentsWorkbench });
  app.slots.experimental_cliAgentTerminal?.({ id: 'agent-workbench', component: AgentTerminal });
  app.slots.navPanel({ id: 'herdr', path: 'herdr', title: 'Herdr', icon: 'Terminal', component: (props: PluginNavPanelProps) => <HerdrPage {...props} /> });
  app.slots.projectTab({ id: 'herdr-workbench', label: 'Herdr', icon: 'Terminal', statusbar: 'hidden', component: HerdrPage });
  app.slots.threadPanelAction({ id: 'follow-pane', title: 'Follow Herdr pane', icon: 'Eye', layout: 'flush', scopes: ['thread', 'agent-session', 'plugin-page'], component: FollowPane });
  app.slots.commandPaletteAction({ id: 'open-herdr-workbench', title: 'Open project in Herdr', isAvailable: context => !!context.projectId,
    run: context => { if (context.projectId) context.toProject(context.projectId, { tabId: 'herdr-workbench' }); } });
});
