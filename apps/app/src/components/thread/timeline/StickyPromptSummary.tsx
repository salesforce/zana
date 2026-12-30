import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Paperclip } from 'lucide-react';

/** The original message stays in flow so opening it never shifts the reply. */
export function StickyPromptSummary({ text, attachments }: { text: string; attachments: number }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const trigger = button.current;
    const item = trigger?.closest('.thread-timeline-item');
    if (!open || !trigger || !item) return;
    const doc = trigger.ownerDocument;
    const pane = item.closest('.thread-detail-timeline');
    const close = () => setOpen(false);
    const outside = (event: Event) => { if (!item.contains(event.target as Node)) close(); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      trigger.focus({ preventScroll: true });
    };
    pane?.addEventListener('scroll', close);
    doc.addEventListener('pointerdown', outside, true);
    doc.addEventListener('focusin', outside);
    doc.addEventListener('keydown', escape);
    return () => {
      pane?.removeEventListener('scroll', close);
      doc.removeEventListener('pointerdown', outside, true);
      doc.removeEventListener('focusin', outside);
      doc.removeEventListener('keydown', escape);
    };
  }, [open]);

  const excerpt = text.slice(0, 300) || 'Attachments';
  return <div className="thread-prompt-summary">
    <button type="button" ref={button} aria-expanded={open}
      aria-label={open ? 'Collapse prompt' : `Show prompt — ${excerpt}${attachments ? `, ${attachments} attachment${attachments === 1 ? '' : 's'}` : ''}`}
      onClick={() => setOpen(value => !value)}>
      <strong>{open ? 'Collapse prompt' : 'You'}</strong>
      {!open && <span data-excerpt={excerpt} />}
      {!open && attachments > 0 && <span className="thread-prompt-attachments">
        <Paperclip size={13} aria-hidden />{attachments}
      </span>}
      <ChevronDown size={14} aria-hidden />
    </button>
  </div>;
}
