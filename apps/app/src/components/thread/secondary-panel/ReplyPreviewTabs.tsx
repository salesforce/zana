import { useEffect, useRef, type ReactNode } from 'react';
import { FileText, MessageSquare, X } from 'lucide-react';
import type { ClosableSecondaryTab } from './threadSecondaryPanelState.js';
import {
  FilePreviewScrollPositionContext, filePreviewScrollPositionFor, pruneFilePreviewScrollPositions,
  type FilePreviewScrollPositions
} from './filePreviewScrollPositionContext.js';
import './reply-preview-tabs.css';

export function isReplyFile(tab: ClosableSecondaryTab): boolean {
  return Boolean(tab.path) && (tab.kind === 'file-preview' || tab.kind === 'storage-preview');
}

export function ReplyPreviewTabs({ tabs, active, onCount, onChat, onSelect, onClose, children }: {
  tabs: readonly ClosableSecondaryTab[];
  active: ClosableSecondaryTab | null;
  onCount: (count: number) => void;
  onChat: () => void;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  children: ReactNode;
}) {
  const files = tabs.filter(isReplyFile);
  const selected = useRef<HTMLButtonElement>(null);
  const positions = useRef<FilePreviewScrollPositions>(new Map());
  useEffect(() => { onCount(files.length); }, [files.length, onCount]);
  useEffect(() => {
    pruneFilePreviewScrollPositions(positions.current, tabs.map(tab => tab.id));
  }, [tabs]);
  useEffect(() => {
    const button = selected.current;
    if (!button) return;
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const document = button.ownerDocument;
    if (document.activeElement === document.body || button.closest('.panel-agent-tab')?.contains(document.activeElement)) {
      button.focus({ preventScroll: true });
    }
  }, [active?.id]);
  if (!files.length) return null;
  return <>
    <div className="reply-preview-tabs" role="toolbar" aria-label="Reply files" onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[aria-pressed]'));
      const index = controls.indexOf(event.target as HTMLButtonElement);
      if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + controls.length) % controls.length;
      event.preventDefault();
      controls[next]?.focus();
      controls[next]?.click();
    }}>
      <button type="button" ref={!active ? selected : undefined} aria-pressed={!active} onClick={onChat}>
        <MessageSquare size={14} aria-hidden />Chat
      </button>
      {files.map(file => <span key={file.id} className="reply-preview-tab">
        <button type="button" ref={active?.id === file.id ? selected : undefined}
          title={file.path} aria-pressed={active?.id === file.id} onClick={() => onSelect(file.id)}>
          <FileText size={14} aria-hidden /><span>{file.title}</span>
        </button>
        <button type="button" aria-label={`Close ${file.title}`} onClick={() => onClose(file.id)}><X size={13} aria-hidden /></button>
      </span>)}
    </div>
    {active && <div className="reply-preview-content">
      <FilePreviewScrollPositionContext.Provider value={filePreviewScrollPositionFor(positions.current, active.id)}>
        {children}
      </FilePreviewScrollPositionContext.Provider>
    </div>}
  </>;
}
