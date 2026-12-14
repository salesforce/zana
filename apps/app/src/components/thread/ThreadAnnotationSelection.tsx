import { useEffect, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  addThreadContext,
  focusThreadComposer,
} from '../../plugins/thread-context-target.js';
import { readThreadAnnotation } from './thread-annotation-selection.js';
import './thread-annotations.css';

/** True once the selection has scrolled fully out of the thread pane or the window. */
function isScrolledOutOfView(rect: DOMRect, root: HTMLElement): boolean {
  const pane = root.getBoundingClientRect();
  const top = pane.height > 0 ? Math.max(0, pane.top) : 0;
  const bottom =
    pane.height > 0 ? Math.min(window.innerHeight, pane.bottom) : window.innerHeight;
  return rect.bottom < top || rect.top > bottom;
}

export function ThreadAnnotationSelection({
  rootRef,
  threadId,
}: {
  rootRef: RefObject<HTMLElement | null>;
  threadId: string;
}) {
  const [selection, setSelection] =
    useState<ReturnType<typeof readThreadAnnotation>>(null);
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
        const next = root
          ? readThreadAnnotation(root, threadId, window.getSelection())
          : null;
        setSelection(next && !isScrolledOutOfView(next.rect, root!) ? next : null);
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
        // Selections below the viewport are hidden, so no bottom clamp is needed.
        top: Math.max(8, selection.rect.top - 48),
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
