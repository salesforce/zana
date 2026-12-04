import { useLayoutEffect, useRef, useState } from 'react';
import { useZccContext, useZccDeepLinks, useZccNavigate, type PluginThreadPanelProps } from '@zana-ai/zcc-plugin-sdk/app';
import { draftPane, nativePane, paneName, problem, request, type Overview, type Source } from './workbench-client';
import { useRead } from './workbench-read';
import { PaneOutput } from './PaneOutput';
import { Glyph } from './workbench-icons';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { TerminalThemePicker } from './TerminalThemePicker';
import styles from './styles';

export function FollowPane(props: PluginThreadPanelProps) {
  const context = useZccContext();
  const params = props.params && typeof props.params === 'object' && !Array.isArray(props.params) ? props.params : {};
  const requestedProject = typeof params.projectId === 'string' ? params.projectId : undefined;
  const projectId = props.projectId || context.projectId || requestedProject;
  const crossProject = !!(projectId && requestedProject && projectId !== requestedProject);
  const terminalId = typeof params.terminalId === 'string' ? params.terminalId : undefined;
  const initial = typeof params.paneId === 'string' ? params.paneId : undefined;
  const workspaceKind = params.workspaceKind === 'demo' || params.workspaceKind === 'named' ? params.workspaceKind : undefined;
  return <Follower key={[props.pluginId, projectId, workspaceKind, props.threadId, initial, terminalId].join('/')} pluginId={props.pluginId} projectId={projectId || undefined} workspaceKind={workspaceKind} initial={initial} terminalId={terminalId} active={!crossProject && props.active !== false} crossProject={crossProject} />;
}

export function Follower({ pluginId, projectId, workspaceKind, initial, terminalId, active = true, crossProject = false, back }: Source & {
  initial?: string; terminalId?: string; active?: boolean; crossProject?: boolean; back?: () => void;
}) {
  const source = { pluginId, projectId, workspaceKind };
  const key = [pluginId, projectId, workspaceKind].join('/');
  const nav = useZccNavigate();
  const links = useZccDeepLinks();
  const [choice, setChoice] = useState(initial);
  const [revision, setRevision] = useState(0);
  const [issue, setIssue] = useState('');
  const [selection, setSelection] = useState('');
  const list = useRead(key, () => request<Overview>(source, 'overview'), active, revision);
  const selected = choice ?? nativePane(list.value).pane?.id ?? list.value?.panes[0]?.id;
  const pane = list.value?.panes.find(row => row.id === selected && (!terminalId || choice !== initial || terminalId === row.terminalId));
  const output = useRead(key + '/' + selected, () => request<{text: string}>(source, 'pane', { id: selected, terminalId: pane?.terminalId }), active && !!pane, revision, 1000);
  const draftVersion = useRef(0);
  useLayoutEffect(() => () => { draftVersion.current++; }, [active, key, pane?.id, pane?.terminalId]);
  function change(id: string) { setSelection(''); setIssue(''); setChoice(id); }
  async function useInChat() {
    const sourceProject = list.value?.terminalProjectId;
    if (!active || !sourceProject || !pane) return;
    const attempt = ++draftVersion.current;
    const current = () => draftVersion.current === attempt;
    setIssue('');
    try {
      await draftPane(source, { projectId: sourceProject, paneId: pane.id }, pane, selection, nav, links.base(), current);
    } catch (error) { if (current()) setIssue(problem(error)); }
  }
  return <section className="herdr-live" aria-label="Follow pane"><style>{styles}</style><header className="page-head follow-head">
    {back && <button type="button" onClick={back} className="workbench-link">Back</button>}
    {list.value?.panes.length ? <PopoverPicklist ariaLabel="Choose pane to follow" title="Choose pane to follow" value={selected || ''} options={list.value.panes.map(row => ({ value: row.id, label: paneName(row) }))}
      onChange={change} searchable={list.value.panes.length > 6} triggerIcon={<Glyph name="follow" />} triggerClassName="follow-choose" /> : <h3>Follow pane</h3>}
    <span className="read-label">Read only</span>
    <TerminalThemePicker />
    <button type="button" title="Refresh panes" aria-label="Refresh panes" className="icon-button" onClick={() => setRevision(n => n + 1)}><Glyph name="refresh" /></button>
    {pane && list.value?.terminalProjectId && <button type="button" className="icon-button" title="Use in chat" aria-label="Use in chat"
      onClick={() => void useInChat()}><Glyph name="chat" /></button>}
  </header>
    {issue && <p role="alert" className="workbench-error">{issue}</p>}
    {crossProject ? <p className="empty-state">This pane belongs to another project.</p>
      : list.error ? <p role="alert" className="empty-state">{list.error}</p>
      : !list.value ? <p className="empty-state" role="status">Connecting to Herdr…</p>
      : !pane ? <p className="empty-state" role="status">{selected ? 'This pane is no longer available.' : 'No panes are open.'}</p>
      : <PaneOutput key={pane.id} label={paneName(pane)} text={output.value?.text} error={output.error} onSelect={setSelection} />}
  </section>;
}
