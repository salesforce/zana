import { useCallback, useEffect, useMemo, useRef, useState, type RefObject, type ReactNode } from 'react';
import { Terminal } from './vendor/xterm.js';
import { FitAddon } from '@xterm/addon-fit';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { TerminalThemePicker } from './TerminalThemePicker';
import { createTerminalTransport, type ProjectShell, type TerminalHandlers } from './transport';
import xtermStyles from './xterm-styles';
import styles from './live-styles';
import { terminalFont, watchTerminalAppearance } from './terminal-appearance';

export type ToolbarContext = {
  sessionId?: string;
  selection(): string;
  focus(): void;
};
type ProjectProps = {
  projectId: string;
  preferredSessionId?: string;
  requirePreferredSession?: boolean;
  compact?: boolean;
  toolbarStart?: ReactNode;
  onReconnectWorkbench?: () => void;
  onBack: (selectedSessionId?: string) => void;
  onBackLabel?: string;
  onVisibleSessionChange?: (sessionId: string | undefined) => void;
  renderToolbarActions?: (context: ToolbarContext) => ReactNode;
};
type Transport = ReturnType<typeof createTerminalTransport>;

function Arrow({ plus = false }: { plus?: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={plus ? 'M5 12h14M12 5v14' : 'M19 12H5m6-6-6 6 6 6'} />
    </svg>
  );
}

function messageOf(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function TerminalScreen({ shell, transport, emulator, onRetry, onUnavailable }: {
  shell: ProjectShell; transport: { connect(shell: ProjectShell, handlers: TerminalHandlers, grid: { cols: number; rows: number }): ReturnType<Transport['connect']> };
  emulator: RefObject<Terminal | null>; onRetry: () => void; onUnavailable?: (error: unknown) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState('');
  const [connecting, setConnecting] = useState(true);

  useEffect(() => {
    const element = host.current!;
    // The host and plugin bundle independent xterms that can generate the same CSS selectors.
    // Keep both the terminal DOM and xterm's generated palette and sizing rules in one shadow tree.
    const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    const sheet = element.ownerDocument.createElement('style');
    sheet.textContent = xtermStyles;
    const mount = element.ownerDocument.createElement('div');
    mount.className = 'terminal-mount';
    root.replaceChildren(sheet, mount);
    let closed = false;
    let attached = false;
    let replaying = 0;
    let needsRedraw = false;
    let failed = false;
    const terminal = new Terminal({
      fontFamily: terminalFont,
      fontSize: 13, lineHeight: 1.19, minimumContrastRatio: 4.5, cursorBlink: true, scrollback: 5000, disableStdin: true,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(mount);
    // Full-screen apps replay cursor positions. Measure the grid before the first bytes arrive.
    fit.fit();
    emulator.current = terminal;
    terminal.textarea?.setAttribute('aria-label', 'Terminal input');

    // Preserve the browser's native clipboard shortcuts and xterm's ordinary Ctrl chords.
    terminal.attachCustomKeyEventHandler(event => {
      const key = event.key.toLowerCase();
      if (event.altKey || (key !== 'c' && key !== 'v')) return true;
      if (event.metaKey || (event.ctrlKey && event.shiftKey)) {
        if (key === 'v') return false;
        if (terminal.hasSelection()) {
          if (event.type === 'keydown') void navigator.clipboard?.writeText(terminal.getSelection()).catch(() => {});
          return false;
        }
      }
      return true;
    });

    const syncInput = () => { terminal.options.disableStdin = closed || failed || !attached || replaying > 0; };
    const fail = (error: unknown) => {
      if (closed || failed) return;
      failed = true;
      syncInput();
      setProblem(messageOf(error, 'The terminal connection closed.'));
      onUnavailable?.(error);
      setConnecting(false);
    };
    const connection = transport.connect(shell, {
      onData(data, historical) {
        if (closed || failed) return;
        // Parsing historical device-status queries must never write replies into today's shell.
        if (historical) { replaying++; syncInput(); }
        terminal.write(data, historical ? () => {
          if (!closed) { replaying--; syncInput(); }
        } : undefined);
      },
      onReset() { if (!closed && !failed) terminal.write('\x1bc'); },
      onIncompleteHistory() {
        needsRedraw = true;
        if (attached) fitToHost();
      },
      onExit(reason) { fail(new Error(reason)); },
    }, { cols: terminal.cols, rows: terminal.rows });
    const input = terminal.onData(data => {
      if (!terminal.options.disableStdin) void connection.write(data).catch(fail);
    });
    const fitToHost = () => {
      if (closed || failed || !attached || !element.clientWidth || !element.clientHeight) return;
      fit.fit();
      if (needsRedraw || terminal.cols !== lastCols || terminal.rows !== lastRows) {
        lastCols = terminal.cols; lastRows = terminal.rows;
        if (needsRedraw) {
          // The ring may start in the middle of a cursor movement, after the initial
          // screen and input modes. A real size change asks the foreground TUI to
          // paint a complete frame. The transport delivers resize operations in order.
          needsRedraw = false;
          void connection.resize(lastCols, lastRows > 1 ? lastRows - 1 : 2).catch(fail);
        }
        void connection.resize(lastCols, lastRows).catch(fail);
      }
    };
    let lastCols = 0, lastRows = 0;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; fitToHost(); });
    });
    observer.observe(element);
    const stopAppearance = watchTerminalAppearance(element.ownerDocument, (fontSize, theme) => {
      terminal.options.theme = theme;
      element.style.setProperty('--terminal-background', theme.background ?? '');
      if (terminal.options.fontSize !== fontSize) {
        terminal.options.fontSize = fontSize;
        fitToHost();
      }
    });
    void connection.ready.then(() => {
      if (closed || failed) return;
      attached = true;
      fitToHost();
      syncInput();
      setConnecting(false);
      // Avoid pulling focus back if the user has already moved to another part of Zana.
      const active = element.ownerDocument.activeElement;
      if (active === element.ownerDocument.body || element.closest('.herdr-project-terminal')?.contains(active)) terminal.focus();
    }).catch(fail);
    return () => {
      closed = true;
      stopAppearance();
      observer.disconnect();
      cancelAnimationFrame(frame);
      input.dispose();
      connection.dispose();
      emulator.current = null;
      terminal.dispose();
      root.replaceChildren();
    };
  }, [shell, transport, emulator, onUnavailable]);

  return (
    <div className="live-screen">
      {connecting && <p className="live-connecting" role="status">Connecting to terminal…</p>}
      <div className="live-xterm" ref={host} />
      {problem && <div className="live-notice"><p role="alert">{problem}</p><button type="button" onClick={onRetry}>Reconnect</button></div>}
    </div>
  );
}

function ProjectSession({ projectId, preferredSessionId, requirePreferredSession, compact, toolbarStart, onReconnectWorkbench,
  onBack, onBackLabel, onVisibleSessionChange, renderToolbarActions }: ProjectProps) {
  const transport = useMemo(() => createTerminalTransport(projectId), [projectId]);
  const [shells, setShells] = useState<ProjectShell[]>([]);
  const [selected, setSelected] = useState<ProjectShell>();
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [disconnected, setDisconnected] = useState(false);
  const markDisconnected = useCallback(() => setDisconnected(true), []);
  const mounted = useRef(false);
  const creatingRef = useRef(false);
  const emulator = useRef<Terminal | null>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const visibleSessionId = loading || disconnected ? undefined : selected?.id;
  useEffect(() => {
    onVisibleSessionChange?.(visibleSessionId);
    return () => onVisibleSessionChange?.(undefined);
  }, [onVisibleSessionChange, visibleSessionId]);
  useEffect(() => {
    const target = newButton.current;
    if (target && !selected && !loading && !problem && target.ownerDocument.activeElement === target.ownerDocument.body) target.focus();
  }, [selected, loading, problem]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setProblem('');
    void transport.list().then(items => {
      if (!active) return;
      setShells(items);
      const preferred = items.find(item => item.id === preferredSessionId);
      setSelected(previous => compact ? preferred : items.find(item => item.id === previous?.id)
        ?? preferred ?? (requirePreferredSession ? undefined : items[0]));
      setLoading(false);
    }).catch(error => {
      if (!active) return;
      setProblem(messageOf(error, 'Could not load project terminals.'));
      setLoading(false);
    });
    return () => { active = false; };
  }, [transport, preferredSessionId, requirePreferredSession, compact, attempt]);

  function reload() {
    setLoading(true);
    setDisconnected(false);
    setAttempt(previous => previous + 1);
  }
  const retry = compact && onReconnectWorkbench ? onReconnectWorkbench : reload;

  async function create() {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setProblem('');
    try {
      const shell = await transport.create();
      if (mounted.current) {
        setShells(previous => [...previous.filter(item => item.id !== shell.id), shell]);
        setSelected(shell);
      }
    } catch (error) {
      if (mounted.current) setProblem(messageOf(error, 'Could not start a terminal.'));
    } finally {
      creatingRef.current = false;
      if (mounted.current) setCreating(false);
    }
  }

  return (
    <section className="herdr-project-terminal" aria-label="Project terminals">
      <style>{styles}</style>
      <div className="live-toolbar">
        {compact ? toolbarStart : <button type="button" className="live-back" aria-label={onBackLabel ?? 'Back to Herdr'} title={onBackLabel ?? 'Back to Herdr'} onClick={() => onBack(selected?.id)}><Arrow /><span>{onBackLabel ?? 'Herdr'}</span></button>}
        {!compact && shells.length > 0 && <div className="live-picker">
          <PopoverPicklist ariaLabel="Choose terminal" title="Choose terminal" value={selected?.id ?? ''}
            options={shells.map(shell => ({ value: shell.id, label: shell.title }))}
            onChange={(id: string) => {
              const next = shells.find(shell => shell.id === id);
              if (next) {
                setSelected(next);
                if (next.id === selected?.id) emulator.current?.focus();
              }
            }} searchable={shells.length > 6} minWidth={190} triggerClassName="live-choose" />
        </div>}
        {renderToolbarActions?.({
          sessionId: visibleSessionId,
          selection: () => emulator.current?.getSelection() ?? '',
          focus: () => emulator.current?.focus(),
        })}
        <TerminalThemePicker onChoose={() => emulator.current?.focus()} />
        {!compact && <button type="button" title="Start a separate project terminal" aria-label="New terminal" className="live-new" ref={newButton} disabled={creating || loading} onClick={create}><Arrow plus /><span>New terminal</span></button>}
      </div>
      {problem && <div className="live-notice"><p role="alert">{problem}</p><button type="button" onClick={retry}>Retry</button></div>}
      {selected && !loading
        ? <TerminalScreen key={selected.source + selected.id + ':' + attempt} transport={transport} shell={selected} emulator={emulator} onRetry={retry} onUnavailable={compact ? markDisconnected : undefined} />
        : compact && !loading && !problem ? <div className="live-notice"><p role="status">The Herdr session has ended.</p><button type="button" onClick={retry}>Reconnect</button></div>
        : <div className="live-empty">{loading ? <p role="status">Loading terminals…</p> : !problem && <p>{shells.length ? 'Choose a running terminal.' : 'No terminals are running in this project.'}</p>}</div>}
    </section>
  );
}

export function ProjectTerminal(props: ProjectProps) {
  return <ProjectSession key={props.projectId + ':' + (props.preferredSessionId ?? '')} {...props} />;
}

export default ProjectTerminal;
