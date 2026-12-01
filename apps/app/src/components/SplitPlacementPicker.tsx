import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Plus, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useData, useScheduler } from '../store.js';
import { useThreads } from '../thread-store.js';
import { zoneBox } from '../lib/split-drag/zones.js';
import { computePaneRects, type PaneRect } from '../lib/split-layout/computePaneRects.js';
import { listPanes, MAX_PANES } from '../lib/split-layout/ops.js';
import type { SplitPlacement } from '../lib/split-layout/splitPlacement.js';
import type { SplitLayout } from '../lib/split-layout/types.js';
import { paneBarTitle } from '../views/thread-detail/split-pane-bar-title.js';
import './split-placement-picker.css';

const sides = [
  { side: 'left', text: 'Left of', icon: ArrowLeft },
  { side: 'right', text: 'Right of', icon: ArrowRight },
  { side: 'top', text: 'Above', icon: ArrowUp },
  { side: 'bottom', text: 'Below', icon: ArrowDown }
] as const;

function rectStyle(rect: PaneRect): CSSProperties {
  return {
    left: `${rect.x * 100}%`,
    top: `${rect.y * 100}%`,
    width: `${rect.w * 100}%`,
    height: `${rect.h * 100}%`
  };
}

type Destination = SplitPlacement & { label: string };

export function SplitPlacementPicker({
  layout, title, x, y, onChoose, onDismiss
}: {
  layout: SplitLayout;
  title: string;
  x: number;
  y: number;
  onChoose: (placement: SplitPlacement) => void;
  onDismiss: () => void;
}) {
  const headingId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [hover, setHover] = useState<Destination | null>(null);
  const [focus, setFocus] = useState<Destination | null>(null);
  const [workspacePreview, setWorkspacePreview] = useState<ReturnType<typeof zoneBox> | null>(null);
  const preview = hover ?? focus;
  const threads = useThreads((s) => s.threads);
  const terminals = useData((s) => s.terminals);
  const schedules = useScheduler((s) => s.tasks);
  const panes = listPanes(layout.root);
  const bounds = computePaneRects(layout.root);
  const full = panes.length >= MAX_PANES;
  const canFill = panes.some((pane) => pane.content.kind === 'empty');

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const position = () => {
      node.style.left = `${Math.max(8, Math.min(x, window.innerWidth - node.offsetWidth - 8))}px`;
      node.style.top = `${Math.max(8, Math.min(y, window.innerHeight - node.offsetHeight - 8))}px`;
    };
    position();
    close.current?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [x, y]);

  useEffect(() => {
    if (!preview) return;
    const update = () => {
      const panes = Array.from(document.querySelectorAll<HTMLElement>('[data-split-pane-id]'));
      const target = panes.find((pane) => pane.dataset.splitPaneId === preview.paneId && pane.getClientRects().length > 0);
      const rect = target?.getBoundingClientRect();
      setWorkspacePreview(rect ? zoneBox(rect, preview.side) : null);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [preview, layout]);

  const handlers = (destination: Destination) => ({
    onMouseEnter: () => setHover(destination),
    onMouseLeave: () => setHover(null),
    onFocus: () => setFocus(destination),
    onBlur: () => setFocus(null),
    onClick: () => onChoose(destination)
  });

  return (
    <div
      ref={ref}
      className="tab-context-menu split-placement-picker"
      role="group"
      aria-labelledby={headingId}
      data-testid="thread-context-menu"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          onDismiss();
        }
      }}
    >
      <header className="split-placement-header">
        <strong id={headingId}>Open in split</strong>
        <button ref={close} type="button" aria-label="Close split picker" onClick={onDismiss}><X size={15} /></button>
      </header>
      <p className="split-placement-title" title={title}>{title}</p>
      <div className="split-placement-map" aria-label="Workspace layout" role="group">
        {panes.map(({ paneId, content }) => {
          const label = content.kind === 'thread'
            ? threads.find(({ id }) => id === content.threadId)?.title?.trim() || 'Thread'
            : content.kind === 'agent-session'
              ? (content.projectId ? terminals[content.projectId] : Object.values(terminals).flat())
                ?.find(({ id }) => id === content.sessionId)?.title?.trim() || 'Agent'
              : content.kind === 'schedule'
                ? schedules.find(({ id }) => id === content.scheduleId)?.name || 'Schedule'
                : paneBarTitle(content);
          return (
            <div className="split-placement-tile" data-focused={paneId === layout.focusedPaneId} key={paneId} style={rectStyle(bounds.get(paneId)!)}>
              {preview?.paneId === paneId && (
                <div aria-hidden="true" className="split-placement-highlight" data-side={preview.side} />
              )}
              {content.kind === 'empty' ? (
                <button type="button" className="split-placement-fill" title="Fill empty pane" aria-label="Fill empty pane" {...handlers({ paneId, side: 'center', label: 'Fill empty pane' })}>
                  <Plus size={14} aria-hidden="true" />
                  <span>Empty pane</span>
                </button>
              ) : (
                <>
                  <span className="split-placement-label" title={label}>{label}</span>
                  {sides.map(({ side, text, icon: Icon }) => {
                    const destination = { paneId, side, label: `${text} ${label}` };
                    return (
                      <button
                        key={side}
                        type="button"
                        className={`split-placement-edge split-placement-${side}`}
                        aria-label={destination.label}
                        title={destination.label}
                        disabled={full}
                        {...handlers(destination)}
                      >
                        <Icon size={13} aria-hidden="true" />
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          );
        })}
      </div>
      <p className="split-placement-instruction">
        {preview?.label ?? (full && !canFill ? 'Close a pane to make room' : 'Choose a pane edge or an empty pane')}
      </p>
      {preview && workspacePreview && createPortal(
        <div className="split-drag-overlay split-placement-preview" aria-hidden="true" style={workspacePreview}>
          <span className="split-drag-overlay-label">{preview.label}</span>
        </div>,
        document.body
      )}
    </div>
  );
}
