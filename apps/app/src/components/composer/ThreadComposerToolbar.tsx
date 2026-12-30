import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import './thread-composer-toolbar.css';

/** Presentation only: keep each control mounted, including across viewport changes. */
export function ThreadComposerToolbar({
  mode,
  model,
  permission,
  location,
  reasoning,
  speed,
  sendMode,
  review,
  primaryActions,
  secondaryActions,
  stop,
  send,
  settings
}: {
  mode: ReactNode;
  model: ReactNode;
  permission?: ReactNode;
  location?: ReactNode;
  reasoning: ReactNode;
  speed?: ReactNode;
  sendMode: ReactNode;
  review?: ReactNode;
  primaryActions?: ReactNode;
  secondaryActions: ReactNode;
  stop: ReactNode;
  send: ReactNode;
  /**
   * Desktop model-first layout: the model owns the row and one settings pill
   * holds mode, thinking, permissions and send mode. Omit on compact layouts,
   * which keep the options disclosure.
   */
  settings?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const options = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!expanded) return;
    options.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const composer = options.current?.closest('.thread-command-composer');
    const writing = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.thread-command-editor')) {
        setExpanded(false);
      }
    };
    composer?.addEventListener('focusin', writing);
    return () => composer?.removeEventListener('focusin', writing);
  }, [expanded]);
  return (
    <div
      className="ui-command-composer-toolbar thread-command-toolbar"
      data-options-expanded={expanded}
      onKeyDown={(event) => {
        // Portalled settings and pickers own Escape even though React bubbles
        // their events through the toolbar that contains their trigger.
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (event.key !== 'Escape' || event.defaultPrevented || !expanded) return;
        event.stopPropagation();
        setExpanded(false);
        toggle.current?.focus();
      }}
    >
      {settings ? (
        <div className="thread-command-footer-start">
          <div className="thread-command-model">{model}</div>
        </div>
      ) : <div className="thread-command-footer-start">
        <div
          ref={options}
          id={`${id}-options`}
          className="thread-command-options"
          role="group"
          aria-label="Additional composer controls"
        >
          <div className="thread-command-option thread-command-option--mode">
            <span className="thread-command-option-label">Mode</span>
            {mode}
          </div>
          <div className="thread-command-option thread-command-option--reasoning">
            <span className="thread-command-option-label">Thinking</span>
            {reasoning}
          </div>
          {speed && <div className="thread-command-option thread-command-option--speed">
            <span className="thread-command-option-label">Speed</span>
            {speed}
          </div>}
          <div className="thread-command-option thread-command-option--send-mode">
            <span className="thread-command-option-label">While running</span>
            {sendMode}
          </div>
          {location && <div className="thread-command-option thread-command-option--location">
            <span className="thread-command-option-label">Location</span>
            {location}
          </div>}
        </div>
        <div className="thread-command-model">{model}</div>
        {permission && <div className="thread-command-permission">{permission}</div>}
      </div>}
      <div className="thread-command-footer-end">
        {review}
        {primaryActions ? (
          <div className="thread-command-primary-actions">
            {primaryActions}
          </div>
        ) : null}
        <div id={`${id}-actions`} className="thread-command-secondary-actions">
          {secondaryActions}
        </div>
        {settings ? <div className="thread-command-settings">{settings}</div> : <button
          ref={toggle}
          type="button"
          className="ui-command-icon-button thread-command-options-toggle"
          aria-label="Composer options"
          aria-expanded={expanded}
          aria-controls={`${id}-options ${id}-actions`}
          onClick={() => setExpanded((current) => !current)}
        >
          <SlidersHorizontal size={20} aria-hidden="true" />
        </button>}
        {stop}
        {send}
      </div>
    </div>
  );
}
