import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import type { LibraryDoc } from '@zana-ai/zcc-domain/product';
import { useCompactLayout } from '../../../hooks/useCompactLayout.js';
import './mobile-library.css';
import { useUi } from '../../../store.js';
import type { DocumentLink } from '../../../components/document-links.js';
import { findLinkedLibraryDocument } from './library-document-link.js';

/** Keep both panes mounted so switching layouts preserves filters, folders and edits. */
export function useLibraryNavigation(docs: readonly LibraryDoc[] = []) {
  const pushToast = useUi(s => s.pushToast);
  const mobile = useCompactLayout();
  const [panelWidth, setPanelWidth] = useState(0);
  // Show the tree first until the host is measured. A desktop dock can be
  // narrower than a phone even when the outer window is wide.
  const compact = mobile || panelWidth < 640;
  const treeWidthLimit = Math.max(240, panelWidth - 400);
  const [selectedDoc, setSelection] = useState<LibraryDoc | null>(null);
  const [readerOpen, setReaderOpen] = useState(false);
  const [listCollapsed, setListCollapsed] = useState(false);
  const listId = useId();
  const singlePane = compact || listCollapsed;
  const listHidden = compact ? readerOpen : listCollapsed;
  const [fragment, setFragment] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const listButtonRef = useRef<HTMLButtonElement>(null);
  const treeScroll = useRef(0);
  const restoringTree = useRef(false);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const width = root.clientWidth;
      // A retained tab has no width while hidden. Keep its last layout.
      if (width > 0) setPanelWidth(width);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const rememberTreeScroll = useCallback(() => {
    const tree = rootRef.current?.querySelector<HTMLElement>('.library-tree');
    if (tree && !tree.closest('[hidden]')) treeScroll.current = tree.scrollTop;
  }, []);

  const setSelectedDoc = useCallback((doc: LibraryDoc | null, openReader = true) => {
    rememberTreeScroll();
    setSelection(doc);
    setFragment('');
    setReaderOpen(openReader && doc !== null);
    if (!doc) setListCollapsed(false);
  }, [rememberTreeScroll]);

  const openDocumentLink = (link: DocumentLink) => {
    const target = selectedDoc && findLinkedLibraryDocument(docs, selectedDoc, link);
    if (!target) {
      pushToast('Linked document was not found in this library', 'error');
      return false;
    }
    setSelectedDoc(target);
    setFragment(link.fragment);
    return true;
  };

  const toggleList = () => {
    if (!listHidden) {
      rememberTreeScroll();
      // An auto-selected document should stay open if the panel then narrows.
      setReaderOpen(true);
      setListCollapsed(true);
    } else {
      restoringTree.current = true;
      setListCollapsed(false);
      if (compact) setReaderOpen(false);
    }
  };

  useLayoutEffect(() => {
    if (compact && listHidden) {
      listButtonRef.current?.focus({ preventScroll: true });
    } else if (restoringTree.current) {
      const tree = rootRef.current?.querySelector<HTMLElement>('.library-tree');
      if (tree) tree.scrollTop = treeScroll.current;
      if (compact) rootRef.current?.querySelector<HTMLElement>('.tree-row.file.active')?.focus({ preventScroll: true });
      restoringTree.current = false;
    }
  }, [compact, listHidden]);

  return {
    compact, mobile, treeWidthLimit, selectedDoc, setSelectedDoc, rootRef, fragment, openDocumentLink,
    panelProps: (width: number) => ({
      ref: rootRef,
      'data-mobile': mobile || undefined,
      'data-mobile-pane': compact ? (readerOpen ? 'document' : 'documents') : undefined,
      'data-list-collapsed': (!compact && listCollapsed) || undefined,
      style: { gridTemplateColumns: singlePane ? 'minmax(0, 1fr)' : `${width}px minmax(0, 1fr)` },
    }),
    singlePane, readerHidden: compact && !readerOpen,
    listProps: { id: listId, hidden: listHidden },
    listButton: { ref: listButtonRef, listId, compact, listHidden, onClick: toggleList },
  };
}
