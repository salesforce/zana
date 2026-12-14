import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  addThreadContext,
  focusThreadComposer,
} from '../../plugins/thread-context-target.js';
import { readThreadAnnotation } from './thread-annotation-selection.js';
import './thread-annotations.css';

/** The visible vertical span of the thread pane, clipped to the window. */
function paneBounds(root: HTMLElement): { top: number; bottom: number } {
  const pane = root.getBoundingClientRect();
  if (pane.height <= 0) return { top: 0, bottom: window.innerHeight };
  return {
    top: Math.max(0, pane.top),
    bottom: Math.min(window.innerHeight, pane.bottom),
  };
}

type PositionedSelection = NonNullable<ReturnType<typeof readThreadAnnotation>> & {
  paneTop: number;
};

/** Same text, position and pane, so a repeated scroll read need not re-render. */
function samePosition(
  a: PositionedSelection | null,
  b: PositionedSelection | null,
): boolean {
  return (
    !!a &&
    !!b &&
    a.paneTop === b.paneTop &&
    a.rect.left === b.rect.left &&
    a.rect.top === b.rect.top &&
    JSON.stringify(a.reference) === JSON.stringify(b.reference)
  );
}

/** Read the selection with the pane's top; null once it scrolled fully out of view. */
function readVisibleSelection(
  root: HTMLElement,
  threadId: string,
): PositionedSelection | null {
  const next = readThreadAnnotation(root, threadId, window.getSelection());
  if (!next) return null;
  const { top, bottom } = paneBounds(root);
  if (next.rect.bottom < top || next.rect.top > bottom) return null;
  return { ...next, paneTop: top };
}

export function ThreadAnnotationSelection({
  rootRef,
  threadId,
}: {
  rootRef: RefObject<HTMLElement | null>;
  threadId: string;
}) {
  const [selection, setSelection] =
    useState<PositionedSelection | null>(null);
  const [error, setError] = useState('');
  const shown = useRef(selection);
  useEffect(() => {
    shown.current = selection;
  }, [selection]);
  useEffect(() => {
    let frame = 0;
    // The range the user dismissed with Escape or a resize: scrolling must not
    // bring the button back for the same highlighted text.
    let dismissed: Range | null = null;
    const hide = () => {
      cancelAnimationFrame(frame);
      const live = window.getSelection();
      dismissed = live?.rangeCount ? live.getRangeAt(0).cloneRange() : null;
      setSelection(null);
      setError('');
    };
    const stillDismissed = () => {
      const live = window.getSelection();
      const same =
        !!dismissed &&
        !!live?.rangeCount &&
        dismissed.compareBoundaryPoints(Range.START_TO_START, live.getRangeAt(0)) === 0 &&
        dismissed.compareBoundaryPoints(Range.END_TO_END, live.getRangeAt(0)) === 0;
      if (!same) dismissed = null;
      return same;
    };
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const root = rootRef.current;
        const next =
          root && !stillDismissed() ? readVisibleSelection(root, threadId) : null;
        if (next !== shown.current && !samePosition(shown.current, next))
          setSelection(next);
      });
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    document.addEventListener('selectionchange', read);
    document.addEventListener('keydown', escape);
    // Follow the selection while the chat scrolls instead of dropping the button.
    window.addEventListener('scroll', read, true);
    window.addEventListener('resize', hide);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', read);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('scroll', read, true);
      window.removeEventListener('resize', hide);
    };
  }, [rootRef, threadId]);
  useEffect(() => {
    setSelection(null);
    setError('');
  }, [threadId]);

  if (!selection) return null;
  return createPortal(
    <div
      role="toolbar"
      aria-label="Selected passage"
      className="thread-annotation-menu"
      style={{
        left: Math.max(
          8,
          Math.min(selection.rect.left, window.innerWidth - (error ? 296 : 128)),
        ),
        // Stay inside the pane: a selection scrolled partly above it must not
        // put the button over the header. Selections below it are hidden.
        top: Math.max(8, selection.paneTop, selection.rect.top - 48),
      }}
      onPointerDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        onClick={() => {
          if (!addThreadContext(threadId, selection.reference)) {
            setError(
              'The composer is unavailable or full. Try again after making room.',
            );
            return;
          }
          setSelection(null);
          setError('');
          window.getSelection()?.removeAllRanges();
          focusThreadComposer(threadId);
        }}
      >
        Ask Zana
      </button>
      {error && <span role="alert">{error}</span>}
    </div>,
    document.body,
  );
}
