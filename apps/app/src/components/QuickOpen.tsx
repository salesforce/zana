import { useEffect, useRef, useState } from 'react';
import { FileIcon } from './FileIcon.js';
import type { Project, WalkedFile } from '@zana-ai/zcc-domain/product';
import { useUi } from '../store.js';
import { useFileSearch } from '../lib/useFileSearch.js';
import { highlightMatches } from './palette/highlight.js';
import { FairyEmpty } from './fairy/ZanaSpinner.js';

interface Props {
  project: Project;
  onClose: () => void;
}

export function QuickOpen({ project, onClose }: Props) {
  const setExplorerFile = useUi((s) => s.setExplorerFile);
  const setProjectView = useUi((s) => s.setProjectView);
  const recents = useUi((s) => s.recentFiles[project.id]);

  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Set only by a user dismissal (Esc, backdrop click). Choosing a file hands
  // focus to the explorer, and an unmount for any other reason (project
  // removed or deselected) must not pull focus back to an element left behind.
  const restoreFocusRef = useRef(false);

  // Focus the input on open and hand focus back to the opener on dismiss.
  // The input stays enabled while indexing so the first open in a session
  // focuses too, and typing ahead isn't lost.
  useEffect(() => {
    const opener = document.activeElement;
    inputRef.current?.focus();
    return () => {
      if (restoreFocusRef.current && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  // Keep the highlighted row in view when arrow-keying past the visible
  // window. Same pattern as CommandPalette.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const el = list.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  const { files, rows: results, searching, navigate, enter } = useFileSearch(project, query.trim(), recents);

  useEffect(() => {
    if (activeIdx >= results.length) setActiveIdx(0);
  }, [results, activeIdx]);

  const dismiss = () => {
    restoreFocusRef.current = true;
    onClose();
  };

  const choose = (file: WalkedFile) => {
    setProjectView(project.id, 'explorer');
    setExplorerFile(project.id, file.path);
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Esc clears a typed query first, then closes. stopPropagation keeps it
    // from bubbling to window listeners; capture-phase listeners still see it.
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (query) {
        setQuery('');
        setActiveIdx(0);
        return;
      }
      dismiss();
      return;
    }
    if (navigate(e.key, false, setActiveIdx)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      enter(activeIdx, choose);
    }
  };

  return (
    <div className="palette-backdrop" onMouseDown={dismiss}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          aria-label={`Find file in ${project.name}`}
          placeholder={
            files === null
              ? `Indexing ${project.name}…`
              : `Find file in ${project.name} (${files.length}${
                  files.length >= 8000 ? '+' : ''
                })`
          }
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="palette-list" ref={listRef}>
          {files === null || searching ? (
            <div className="palette-empty">Indexing project files…</div>
          ) : results.length === 0 ? (
            <div className="palette-empty"><FairyEmpty title="No matches" hint="Try part of a file name or path." /></div>
          ) : (
            results.map((r, i) => (
              <button
                key={r.file.path}
                data-idx={i}
                className={`palette-item ${i === activeIdx ? 'active' : ''}`}
                onMouseEnter={() => setActiveIdx(i)}
                onClick={() => choose(r.file)}
              >
                <span className="palette-icon">
                  <FileIcon name={r.file.rel} size={14} />
                </span>
                <span className="palette-label">{highlightMatches(r.file.rel, r.matchIdx)}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}


