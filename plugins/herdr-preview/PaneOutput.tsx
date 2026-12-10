import { useEffect, useLayoutEffect, useRef } from 'react';
import { styleTerminalOutput, watchTerminalAppearance } from './terminal-appearance';

export function PaneOutput({ text, error, label, onSelect }: { text?: string; error?: string; label: string; onSelect?: (value: string) => void }) {
  const surface = useRef<HTMLDivElement>(null);
  const pre = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const element = surface.current!;
    return watchTerminalAppearance(element.ownerDocument, (size, theme) => styleTerminalOutput(element, size, theme));
  }, []);
  const atBottom = useRef(true);
  useEffect(() => {
    if (atBottom.current && pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [text]);
  function selection() {
    const selected = pre.current?.ownerDocument.getSelection();
    onSelect?.(selected?.anchorNode && selected.focusNode && pre.current?.contains(selected.anchorNode) && pre.current.contains(selected.focusNode) ? selected.toString() : '');
  }
  return <div className="terminal-content" ref={surface}>
    {error ? <p role="alert" className="loading">{error}</p> : <pre tabIndex={0} ref={pre} aria-label={label + ' terminal output'}
      onPointerUp={selection} onKeyUp={selection} onScroll={event => { const element = event.currentTarget; atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 8; }}>
      {text === undefined ? 'Reading pane…' : text.trim() ? text.trimEnd().split('\n').map((line, index) =>
        <span className="terminal-line" key={index}>{line || '\u00a0'}</span>) : 'This pane has no output yet.'}
    </pre>}
  </div>;
}
