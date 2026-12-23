import { AppWindow, Maximize2, X } from 'lucide-react';
import { useState } from 'react';
import { useThreads } from '../thread-store.js';
import { FavoriteStar } from './FavoriteStar.js';
import { InspectorResizeHandles } from './InspectorResizeHandles.js';
import { inspectorModalClassName, stopInspectorDialogClick } from './inspector-window.js';
import { useInspectorWindow } from './useInspectorWindow.js';
import { ThreadDetail } from '../views/threads/DeferredThreadDetail.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';

export function threadModalLabel(title: string | null | undefined): string {
  return title?.trim() || 'Agent';
}

export {
  applyInspectorFullScreen,
  focusInspectorDialog,
  inspectorModalClassName,
  releaseInspectorFullScreen,
  stopInspectorDialogClick,
  toggleInspectorFullScreen
} from './inspector-window.js';

/**
 * Thread-inspector modal: the same overlay chrome as the CLI agent
 * inspector, hosting the conversation ThreadDetail surface. Opened from the
 * Agents kanban so a card click peeks the thread without navigating away.
 */
export function ThreadModal({
  threadId,
  onClose,
  onOpenFullView
}: {
  threadId: string;
  onClose: () => void;
  onOpenFullView?: () => boolean;
}) {
  const fromSplit = onOpenFullView !== undefined;
  const windowState = useInspectorWindow({ focusOnMount: !fromSplit });
  const [expanded, setExpanded] = useState(false);
  useDialogFocusTrap(windowState.ref, onClose, fromSplit);
  const thread = useThreads((s) => s.threads.find((item) => item.id === threadId));
  const title = threadModalLabel(thread?.title);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={windowState.ref}
        data-testid="thread-modal"
        className={expanded ? inspectorModalClassName(true) : windowState.className}
        style={expanded ? undefined : windowState.style}
        onClick={stopInspectorDialogClick}
        role="dialog"
        aria-label={title}
        aria-modal={fromSplit || undefined}
        tabIndex={-1}
      >
        <header className="modal-header agent-modal-header thread-modal-header" data-testid="thread-modal-header">
          <FavoriteStar session={{ id: threadId, kind: 'thread' }} size={16} className="agent-modal-fav" />
          <div className="agent-modal-window-controls">
            {onOpenFullView ? (
              <button
                type="button"
                className="agent-modal-fullscreen-button"
                onClick={() => {
                  if (expanded) setExpanded(false);
                  else if (!onOpenFullView()) setExpanded(true);
                }}
              >
                <Maximize2 size={14} aria-hidden="true" />
                <span>{expanded ? 'Restore preview' : 'Open full view'}</span>
              </button>
            ) : (
              <button
                type="button"
                className="agent-modal-fullscreen-button"
                onClick={windowState.toggleFullScreen}
                aria-label={windowState.fullScreen ? 'Exit full screen' : 'Full screen'}
                title={windowState.fullScreen ? 'Exit full screen for the agent window' : 'Show the entire agent window in full screen'}
                data-testid="thread-modal-fullscreen"
              >
                <AppWindow size={14} aria-hidden="true" />
                <span>{windowState.fullScreen ? 'Exit full screen' : 'Full screen'}</span>
              </button>
            )}
            <span className="agent-modal-window-divider" aria-hidden="true" />
            <button
              type="button"
              className="icon-button"
              onClick={onClose}
              aria-label="Close"
              title="Close agent window"
              data-testid="thread-modal-close"
            >
              <X size={16} />
            </button>
          </div>
        </header>
        <div className="agent-modal-body">
          <ThreadDetail threadId={threadId} modal autoFocusComposer={!fromSplit} />
        </div>
        <InspectorResizeHandles
          hidden={expanded || windowState.fullScreen}
          onBegin={windowState.beginResize}
          onMove={windowState.moveResize}
          onEnd={windowState.endResize}
          onReset={windowState.resetFrame}
          onKey={windowState.keyResize}
        />
      </div>
    </div>
  );
}
