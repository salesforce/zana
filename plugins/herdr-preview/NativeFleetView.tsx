import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { PluginAgentsViewProps } from '@zana-ai/zcc-plugin-sdk/app';
import type { Terminal } from './vendor/xterm.js';
import { TerminalScreen } from './ProjectTerminal';
import { TerminalThemePicker } from './TerminalThemePicker';
import { createFleetTransport, type FleetScope } from './fleet-transport';
import { useDesktopSessions } from './useDesktopSessions';
import { problem } from './workbench-client';
import { Glyph } from './workbench-icons';
import styles from './styles';
import liveStyles from './live-styles';

type Props = Pick<PluginAgentsViewProps, 'projects' | 'projectId' | 'includeScheduled' | 'searchQuery'> & { pluginId: string };
const workbench = { id: 'herdr-fleet', source: 'desktop' as const, title: 'Herdr' };

export function NativeFleetView({ pluginId, projectId, projects, includeScheduled, searchQuery }: Props) {
  const projectIds = projects.filter(project => !projectId || project.id === projectId).map(project => project.id).sort();
  return <ProjectSessions key={JSON.stringify([pluginId, projectId])} pluginId={pluginId} projectId={projectId}
    projectIds={JSON.stringify(projectIds)} includeScheduled={includeScheduled} searchQuery={searchQuery} />;
}

function ProjectSessions({ pluginId, projectId, projectIds, includeScheduled, searchQuery }: Omit<Props, 'projects'> & { projectIds: string }) {
  const [revision, refresh] = useReducer(n => n + 1, 0);
  const { available, snapshot } = useDesktopSessions(projectIds, revision);
  const desktop = useMemo(() => (snapshot?.sessions ?? []).map(session => ({
    projectId: session.projectId, sessionId: session.id, title: session.title || session.profile, profile: session.profile,
    ...(session.scheduled && { scheduled: true }),
  })), [snapshot]);
  const incomplete = available && (!snapshot || snapshot.incomplete);
  const scope = useMemo<FleetScope>(() => ({ projectId: projectId ?? undefined, desktop, searchQuery, includeScheduled, incomplete }),
    [projectId, desktop, includeScheduled, searchQuery, incomplete]);
  const [attempt, reconnect] = useReducer(n => n + 1, 0);
  const [opened, setOpened] = useState(false);
  useEffect(() => { if (snapshot || !available) setOpened(true); }, [snapshot, available]);
  return <section className="herdr-live herdr-compact herdr-fleet" aria-label="Herdr project spaces">
    <style>{styles}{liveStyles}</style>
    {projectIds === '[]' ? <p className="empty-state" role="status">{projectId ? 'This project is unavailable.' : 'Add a project in Zana to open Herdr.'}</p>
      : !opened ? <p className="empty-state" role="status">Finding CLI agents…</p>
      : <FleetSession key={attempt} pluginId={pluginId} scope={scope} refresh={refresh} reconnect={reconnect}
          incomplete={!!snapshot?.incomplete} hasDesktopList={available} />}
  </section>;
}

function FleetSession({ pluginId, scope, refresh, reconnect, incomplete, hasDesktopList }: {
  pluginId: string; scope: FleetScope; refresh(): void; reconnect(): void; incomplete: boolean; hasDesktopList: boolean;
}) {
  const latest = useRef(scope);
  latest.current = scope;
  const emulator = useRef<Terminal | null>(null);
  const [viewId, setViewId] = useState<string>();
  const [nativeIncomplete, setNativeIncomplete] = useState(false);
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const transport = useMemo(() => createFleetTransport(pluginId, {
    scope: () => latest.current,
    visible: () => !document.hidden,
    onReady: setViewId,
    onBridgeExit: refresh,
    onDiscovery: setNativeIncomplete,
  }), [pluginId, refresh]);
  useEffect(() => {
    let active = true;
    const update = () => {
      if (!document.hidden) void transport.sync().then(() => { if (active) setIssue(''); },
        error => { if (active) setIssue(problem(error)); });
    };
    // The native workspace stays mounted while the monitor's search or inventory changes.
    const settle = setTimeout(update, 100);
    const timer = hasDesktopList ? undefined : setInterval(update, 8000);
    document.addEventListener('visibilitychange', update);
    return () => {
      active = false;
      clearTimeout(settle);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [transport, scope, hasDesktopList]);
  const retryInventory = () => {
    refresh();
    void transport.sync().then(() => setIssue(''), err => setIssue(problem(err)));
  };
  const control = useCallback(async (action: 'splitRight' | 'splitBelow' | 'toggleZoom') => {
    setBusy(true);
    try {
      const result = transport.action(action);
      emulator.current?.focus();
      await result;
      setIssue('');
    } catch (error) { setIssue(problem(error)); }
    finally { setBusy(false); }
  }, [transport]);
  return <div className="herdr-project-terminal">
    <div className="live-toolbar" role="toolbar" aria-label="Herdr pane controls">
      <div className="pane-actions" role="group" aria-label="Pane controls">
        <button type="button" disabled={!viewId || busy} aria-label="Split right" title="Split right" onClick={() => void control('splitRight')}><Glyph name="right" /></button>
        <button type="button" disabled={!viewId || busy} aria-label="Split below" title="Split below" onClick={() => void control('splitBelow')}><Glyph name="below" /></button>
        <button type="button" disabled={!viewId || busy} aria-label="Toggle pane zoom" title="Zoom or restore the focused pane" onClick={() => void control('toggleZoom')}><Glyph name="zoom" /></button>
      </div>
      <TerminalThemePicker />
    </div>
    {(issue || incomplete || nativeIncomplete) && <div className="live-notice" role="status"><span>{issue || 'Some CLI agents are unavailable.'}</span>
      <button type="button" onClick={retryInventory}>Retry</button></div>}
    <TerminalScreen transport={transport} shell={workbench} emulator={emulator} onRetry={reconnect} />
  </div>;
}
