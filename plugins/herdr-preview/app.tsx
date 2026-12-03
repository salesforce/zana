import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { definePluginApp, experimental_useProjects, useZccContext, useZccDeepLinks, useZccNavigate, type PluginAgentsViewProps, type PluginNavPanelProps } from '@zana-ai/zcc-plugin-sdk/app';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { TerminalThemePicker } from './TerminalThemePicker';
import { NativeFleetView } from './NativeFleetView';
import { AgentTerminal } from './AgentTerminal';
import { ProjectTerminal } from './ProjectTerminal';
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
  const [visibleShell, setVisibleShell] = useState<{ id?: string; visit: number }>({ visit: 0 });
  const reportVisibleShell = useCallback((id: string | undefined) => {
    setVisibleShell(previous => previous.id === id ? previous : { id, visit: previous.visit + 1 });
  }, []);
  const [revision, setRevision] = useState(0);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [followed, setFollowed] = useState<Pane>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [started, setStarted] = useState<Target>();
  const working = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const connectionKey = [key, address?.paneId, address?.terminalId, connectionAttempt].join('/');
  const targetRead = useRead(connectionKey, async isCurrent => {
    const target = await request<Target>(source, 'terminalTarget');
    const resolved = { ...target, terminalSessionId: await resolveSession(source, target) };
    if (!address || !isCurrent()) return resolved;

    const snapshot = await request<Overview>(source, 'overview');
    const pane = snapshot.panes.find(row => row.id === address.paneId && (!address.terminalId || row.terminalId === address.terminalId));
    if (!pane) throw new Error('This pane is no longer available.');
    if (!isCurrent()) return resolved;
    const attached = resolved.terminalSessionId ? resolved : await startSession(source, target.terminalProjectId, 'shell');
    if (isCurrent()) await request(source, 'desktop.paneAction', { action: 'focus', id: pane.id, terminalId: pane.terminalId });
    return attached;
  });
  const coldProject = compact && !targetRead.value?.terminalSessionId ? targetRead.value?.terminalProjectId : undefined;
  const compactStart = useRead(connectionKey + '/start', () => startSession(source, coldProject!, 'shell'), !!coldProject);
  const target = started ?? compactStart.value ?? targetRead.value;
  const sessionId = target?.terminalSessionId;
  useEffect(() => {
    if (!target?.terminalProjectId) return;
    navigate.setPanelScope?.({ id: target.terminalProjectId + '/Herdr workbench', projectId: target.terminalProjectId });
    return () => navigate.setPanelScope?.(null);
  }, [navigate, target?.terminalProjectId]);
  const liveWorkbench = !followed && !!sessionId && sessionId === visibleShell.id;
  const overview = useRead(key + '/overview/' + visibleShell.visit, () => request<Overview>(source, 'overview'), liveWorkbench, revision, 3500);
  const data = overview.value;
  const native = nativePane(data);
  const pagePane = followed ?? native.pane;
  useEffect(() => {
    if (!target?.terminalProjectId || !pagePane) return;
    const resourceId = paneLocation(target.terminalProjectId, pagePane.id, pagePane.terminalId, workspaceKind);
    navigate.setPageContext?.({ title: paneName(pagePane).replace(/[\r\n\0]/g, ' ').slice(0, 160), resourceId, view: resourceId });
    return () => navigate.setPageContext?.(null);
  }, [navigate, target?.terminalProjectId, pagePane?.id, pagePane?.terminalId, pagePane?.label, workspaceKind]);
  async function perform(op: () => Promise<void>) {
    if (working.current) return;
    working.current = true; setBusy(true); setIssue('');
    try { await op(); } catch (e) { if (mounted.current) setIssue(problem(e)); }
    finally { working.current = false; if (mounted.current) setBusy(false); }
  }
  function refresh() { setIssue(''); setRevision(n => n + 1); }
  function reconnect() { setIssue(''); setStarted(undefined); setConnectionAttempt(previous => previous + 1); }
  function control(action: Action, focus: () => void) {
    void perform(async () => {
      await request(source, 'desktop.paneAction', { action });
      if (mounted.current) { refresh(); focus(); }
    });
  }
  async function currentPane() {
    const now = await request<Overview>(source, 'overview');
    const focused = nativePane(now).pane;
    if (!focused) throw new Error('Choose a pane in the workbench first.');
    return focused;
  }
  function chat(selected: string) {
    if (!target) return;
    void perform(async () => {
      const row = await currentPane();
      if (mounted.current) await draftPane(source, { projectId: target.terminalProjectId, paneId: row.id }, row, selected, navigate, links.base(), () => mounted.current);
    });
  }
  function follow() {
    if (!target) return;
    void perform(async () => {
      const row = await currentPane();
      if (!mounted.current) return;
      const params = { projectId: target.terminalProjectId, paneId: row.id, ...(row.terminalId ? { terminalId: row.terminalId } : {}), ...(workspaceKind && { workspaceKind }) };
      if (navigate.openPanelTool?.({ actionId: 'follow-pane', title: 'Follow pane', params })) return;
      setFollowed(row);
    });
  }
  function start(preset: Preset) {
    if (!target?.terminalProjectId) return;
    void perform(async () => {
      const result = await startSession(source, target.terminalProjectId, preset);
      if (mounted.current) { setStarted(result); refresh(); }
    });
  }
  const chooseProject = !projectId && !address && !target && !!targetRead.error;
  const requiresProject = chooseProject && targetRead.error?.includes('Choose a registered Zana project');
  const activeProblem = issue || compactStart.error || (requiresProject ? undefined : targetRead.error);
  const showSetup = !!target && !sessionId && !address;
  return <section className={compact ? 'herdr-live herdr-compact' : 'herdr-live'} aria-label={compact ? 'Herdr agent workspace' : 'Herdr'}>
    <style>{styles}</style>
    {compact && !sessionId && <div className="page-head">{toolbarStart}<div className="session-actions"><TerminalThemePicker /></div></div>}
    {activeProblem && <div className="workbench-error" role="alert"><span>{activeProblem}</span><button type="button" onClick={targetRead.error || compactStart.error ? reconnect : refresh}>Retry</button></div>}
    {compact && !sessionId ? !activeProblem && <p role="status" className="empty-state">{requiresProject ? 'Choose a local project to open Herdr.' : coldProject ? 'Opening Herdr…' : 'Connecting to Herdr…'}</p>
    : chooseProject ? <ProjectChooser pluginId={pluginId} />
    : followed && target ? <Follower {...source} projectId={target.terminalProjectId} initial={followed.id} terminalId={followed.terminalId} back={() => { setIssue(''); setFollowed(undefined); }} />
    : target && sessionId ? <ProjectTerminal key={sessionId} projectId={target.terminalProjectId} sessionId={sessionId} onVisibleSessionChange={reportVisibleShell}
        toolbarStart={toolbarStart} onReconnectWorkbench={reconnect}
        renderToolbarActions={({ sessionId: visible, selection, focus }) => {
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
              <button type="button" aria-label="Use in chat" title="Use in chat" disabled={busy} onClick={() => chat(selection())}><Glyph name="chat" /><span>Use in chat</span></button>
              <button type="button" aria-label="Follow pane" title="Follow pane" disabled={busy} onClick={() => follow()}><Glyph name="follow" /></button>
            </div>}
          </>;
        }} />
    : showSetup ? <WorkbenchStart>
        <div><button className="primary-action" type="button" disabled={busy} onClick={() => start('pi-shell')}>SF Pi + shell</button>
          <button className="workbench-link" type="button" disabled={busy} onClick={() => start('shell')}>Shell only</button></div></WorkbenchStart>
    : !activeProblem && <p role="status" className="empty-state">Connecting to Herdr…</p>}
    {liveWorkbench && overview.error && <div role="alert" className="workbench-error"><span>{overview.error}</span><button type="button" onClick={refresh}>Reconnect</button></div>}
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
