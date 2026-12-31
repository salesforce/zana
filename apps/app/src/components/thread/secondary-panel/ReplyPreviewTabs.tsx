import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { FileText, MessageSquare, X } from 'lucide-react';
import type { ClosableSecondaryTab } from './threadSecondaryPanelState.js';
import {
  FilePreviewScrollPositionContext, filePreviewScrollPositionFor, pruneFilePreviewScrollPositions,
  type FilePreviewScrollPositions
} from './filePreviewScrollPositionContext.js';
import { ThreadToolMenu } from './ThreadToolMenu.js';
import { tabCloseActions } from './tabCloseActions.js';
import './reply-preview-tabs.css';

export function isReplyFile(tab: ClosableSecondaryTab): boolean {
  return Boolean(tab.path) && (tab.kind === 'file-preview' || tab.kind === 'storage-preview');
}

export function ReplyPreviewTabs({ tabs, active, onCount, onChat, onSelect, onClose, onCloseTabs, children }: {
  tabs: readonly ClosableSecondaryTab[];
  active: ClosableSecondaryTab | null;
  onCount: (count: number) => void;
  onChat: () => void;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onCloseTabs: (ids: string[]) => void;
  children: ReactNode;
}) {
  const files = tabs.filter(isReplyFile);
  const [menu, setMenu] = useState<{ id: string | null; anchor: HTMLButtonElement } | null>(null);
  const target = files.find(file => file.id === menu?.id);
  const closeMenu = useCallback((restore: boolean) => {
    if (restore && menu?.anchor.isConnected) menu.anchor.focus({ preventScroll: true });
    setMenu(null);
  }, [menu]);
  useEffect(() => { setMenu(null); }, [active?.id]);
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
  const openMenu = (event: React.MouseEvent | React.KeyboardEvent) => {
    const element = event.target as Element;
    const anchor = element.closest<HTMLButtonElement>('button[aria-pressed]')
      ?? element.closest('.reply-preview-tab')?.querySelector<HTMLButtonElement>('button[aria-pressed]');
    if (!anchor) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu({ id: anchor.dataset.fileId ?? null, anchor });
  };
  return <>
    <div className="reply-preview-tabs" role="toolbar" aria-label="Reply files" onContextMenu={openMenu} onKeyDown={event => {
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) return openMenu(event);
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
      <button type="button" aria-haspopup="menu" ref={!active ? selected : undefined} aria-pressed={!active} onClick={onChat}>
        <MessageSquare size={14} aria-hidden />Chat
      </button>
      {files.map(file => <span key={file.id} className="reply-preview-tab">
        <button type="button" ref={active?.id === file.id ? selected : undefined}
          data-file-id={file.id} aria-haspopup="menu" title={file.path} aria-pressed={active?.id === file.id} onClick={() => onSelect(file.id)}>
          <FileText size={14} aria-hidden /><span>{file.title}</span>
        </button>
        <button type="button" aria-label={`Close ${file.title}`} onClick={() => onClose(file.id)}><X size={13} aria-hidden /></button>
      </span>)}
    </div>
    {menu && (target || menu.id === null) && <ThreadToolMenu
      anchor={menu.anchor} label={target?.title ?? 'Chat'} onClose={closeMenu}
      items={[
        ...(target ? [{ id: 'close', label: 'Close tab', icon: <X />, run: () => onClose(target.id) }] : []),
        ...tabCloseActions(files, menu.id, !target).map(action => ({
          id: action.id, label: action.label, icon: <X />, disabled: !action.tabs.length,
          run: () => onCloseTabs(action.tabs.map(file => file.id))
        }))
      ]}
    />}
    {active && <div className="reply-preview-content">
      <FilePreviewScrollPositionContext.Provider value={filePreviewScrollPositionFor(positions.current, active.id)}>
        {children}
      </FilePreviewScrollPositionContext.Provider>
    </div>}
  </>;
}
