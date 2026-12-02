import { useLayoutEffect, useRef, useState } from 'react';
import { saveTerminalTheme, terminalThemeOptions, watchTerminalTheme } from './terminal-appearance';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { Glyph } from './workbench-icons';

const choices = terminalThemeOptions.map(option => ({
  ...option, compactLabel: 'Theme', group: 'All Zana terminals',
}));

export function TerminalThemePicker({ onChoose }: { onChoose?: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(0);
  const [theme, setTheme] = useState('auto');
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const stop = watchTerminalTheme(host.current!.ownerDocument, setTheme);
    return () => { latest.current++; stop(); };
  }, []);

  function choose(value: string) {
    const doc = host.current!.ownerDocument;
    const attempt = ++latest.current;
    setFailed(false);
    onChoose?.();
    void saveTerminalTheme(doc, value).catch(() => {
      if (attempt === latest.current) setFailed(true);
    });
  }

  const label = choices.find(option => option.value === theme)?.label ?? 'Auto';
  return <div className="terminal-theme-picker" ref={host}>
    <PopoverPicklist ariaLabel="Terminal theme" title={`Terminal theme for all Zana terminals · ${label}`}
      value={theme} options={choices} onChange={choose} searchPlaceholder="Search themes…" minWidth={218}
      triggerIcon={<Glyph name="palette" />} triggerClassName="icon-button terminal-theme-trigger" />
    {failed && <div className="terminal-theme-error" role="alert">
      <span>Couldn’t save the terminal theme. Choose it again to retry.</span>
      <button type="button" onClick={() => {
        setFailed(false);
        host.current?.querySelector<HTMLElement>('[aria-haspopup="listbox"]')?.focus();
      }}>Dismiss</button>
    </div>}
  </div>;
}
