import { useEffect, useState, type RefObject } from 'react';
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
  useEffect(() => {
    let frame = 0;
    const hide = () => {
      cancelAnimationFrame(frame);
      setSelection(null);
      setError('');
    };
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const root = rootRef.current;
        setSelection(root ? readVisibleSelection(root, threadId) : null);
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
