import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Terminal } from './vendor/xterm.js';
import { TerminalScreen } from './ProjectTerminal';
import { TerminalThemePicker } from './TerminalThemePicker';
import { createAgentTransport } from './agent-transport';
import { Glyph } from './workbench-icons';
import styles from './styles';
import liveStyles from './live-styles';

type Props = { pluginId: string; projectId: string; sessionId: string; attachmentId: string; title: string; profile: string; active: boolean; showTitle?: boolean; onUnavailable(): void };

export function AgentTerminal({ pluginId, projectId, sessionId, attachmentId, title, active, showTitle, onUnavailable }: Props) {
  const surface = useRef<HTMLElement>(null);
  const previouslyActive = useRef(active);
  const emulator = useRef<Terminal | null>(null);
  const visible = useRef(active);
  visible.current = active;
  const [viewId, setViewId] = useState<string>();
  const [issue, setIssue] = useState('');
  const running = useRef(false);
  const fallback = useCallback((error: unknown) => {
    // Only report bounded diagnostic categories. RPC exceptions can carry host
    // paths, so never print raw input, attachment metadata or exception objects.
    const message = error instanceof Error ? error.message : '';
    const stage = /^Herdr (start|read|send) failed/.exec(message)?.[1] ?? 'screen';
    const reason = ['dimensions are unavailable', 'attachment has ended', 'agent relay pane', 'pane has closed',
      'could not attach', 'did not respond', 'could not identify', 'disconnected or busy', 'input is unavailable',
      'attachment is closed', 'operation queue exceeded', 'input buffer exceeded', 'Missing view handle',
      'registered local project', 'Install Herdr', 'Install Python', 'ENOENT', 'EACCES', 'not found'].find(value => message.includes(value));
    console.warn('[Herdr] Restoring the Zana terminal', stage, reason ?? 'connection ended');
    onUnavailable();
  }, [onUnavailable]);
  useEffect(() => {
    const node = surface.current;
    const wasActive = previouslyActive.current;
    previouslyActive.current = active;
    if (!active || wasActive || !node) return;
    const focused = node.ownerDocument.activeElement;
    if (focused === node.ownerDocument.body || node.contains(focused)) emulator.current?.focus();
  }, [active]);
  const transport = useMemo(() => createAgentTransport({ pluginId, projectId, sessionId, attachmentId }, () => visible.current, setViewId), [pluginId, projectId, sessionId, attachmentId]);
  const shell = useMemo(() => ({ id: sessionId, title: 'Agent', source: 'desktop' as const }), [sessionId]);
  async function control(action: string) {
    if (!viewId || running.current) return;
    running.current = true;
    try {
      const changed = transport.action(viewId, action);
      // The transport already queued the focus change. Capture typing on this
      // click while the new shell starts and release it when the pane is ready.
      emulator.current?.focus();
      await changed;
      setIssue('');
    }
    catch (error) { setIssue(error instanceof Error ? error.message : 'Could not change the pane layout.'); }
    finally { running.current = false; }
  }
  return <section ref={surface} className="herdr-live" aria-label="Herdr agent terminal">
    <style>{styles}{liveStyles}</style>
    <div className="herdr-project-terminal">
      <div className="live-toolbar" role="toolbar" aria-label="Herdr pane controls">
        <span className="agent-workbench-label" title={title}>{showTitle ? title : 'Herdr'}</span>
        <div className="pane-actions" role="group" aria-label="Pane controls">
          <button type="button" disabled={!viewId} aria-label="Split right" title="Split right" onClick={() => control('splitRight')}><Glyph name="right" /></button>
          <button type="button" disabled={!viewId} aria-label="Split below" title="Split below" onClick={() => control('splitBelow')}><Glyph name="below" /></button>
          <button type="button" disabled={!viewId} aria-label="Toggle pane zoom" title="Toggle pane zoom" onClick={() => control('toggleZoom')}><Glyph name="zoom" /></button>
        </div>
        <TerminalThemePicker />
      </div>
      {issue && <p className="live-notice" role="alert">{issue}</p>}
      <TerminalScreen transport={transport} shell={shell} emulator={emulator} onRetry={onUnavailable} onUnavailable={fallback} />
    </div>
  </section>;
}
