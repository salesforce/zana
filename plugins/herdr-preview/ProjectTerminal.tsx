import { useCallback, useEffect, useMemo, useRef, useState, type RefObject, type ReactNode } from 'react';
import { Terminal } from './vendor/xterm.js';
import { FitAddon } from '@xterm/addon-fit';
import { TerminalThemePicker } from './TerminalThemePicker';
import { createTerminalTransport, type ProjectShell, type TerminalHandlers } from './transport';
import xtermStyles from './xterm-styles';
import styles from './live-styles';
import { useRead } from './workbench-read';
import { terminalFont, watchTerminalAppearance } from './terminal-appearance';

export type ToolbarContext = {
  sessionId?: string;
  selection(): string;
  focus(): void;
};
type ProjectProps = {
  projectId: string;
  sessionId: string;
  toolbarStart?: ReactNode;
  onReconnectWorkbench?: () => void;
  onVisibleSessionChange?: (sessionId: string | undefined) => void;
  renderToolbarActions?: (context: ToolbarContext) => ReactNode;
};
type Transport = ReturnType<typeof createTerminalTransport>;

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

function ProjectSession({ projectId, sessionId, toolbarStart, onReconnectWorkbench, onVisibleSessionChange, renderToolbarActions }: ProjectProps) {
  const transport = useMemo(() => createTerminalTransport(projectId), [projectId]);
  const [attempt, setAttempt] = useState(0);
  const [disconnected, setDisconnected] = useState(false);
  const markDisconnected = useCallback(() => setDisconnected(true), []);
  const emulator = useRef<Terminal | null>(null);
  const { value: shell, error } = useRead('session/' + attempt, async () => {
    const sessions = await transport.list();
    return sessions.find(item => item.id === sessionId) ?? null;
  });
  const visibleSessionId = disconnected ? undefined : shell?.id;
  useEffect(() => {
    onVisibleSessionChange?.(visibleSessionId);
    return () => onVisibleSessionChange?.(undefined);
  }, [onVisibleSessionChange, visibleSessionId]);

  function reconnect() {
    setDisconnected(false);
    setAttempt(previous => previous + 1);
    onReconnectWorkbench?.();
  }

  return (
    <section className="herdr-project-terminal" aria-label="Herdr project terminal">
      <style>{styles}</style>
      <div className="live-toolbar">
        {toolbarStart}
        {renderToolbarActions?.({
          sessionId: visibleSessionId,
          selection: () => emulator.current?.getSelection() ?? '',
          focus: () => emulator.current?.focus(),
        })}
        <TerminalThemePicker onChoose={() => emulator.current?.focus()} />
      </div>
      {error ? <div className="live-notice"><p role="alert">{error}</p><button type="button" onClick={reconnect}>Retry</button></div>
        : shell ? <TerminalScreen transport={transport} shell={shell} emulator={emulator} onRetry={reconnect} onUnavailable={markDisconnected} />
        : shell === null ? <div className="live-notice"><p role="status">The Herdr session has ended.</p><button type="button" onClick={reconnect}>Reconnect</button></div>
        : <div className="live-empty"><p role="status">Connecting to Herdr…</p></div>}
    </section>
  );
}

export function ProjectTerminal(props: ProjectProps) {
  return <ProjectSession key={props.projectId + ':' + props.sessionId} {...props} />;
}

export default ProjectTerminal;
