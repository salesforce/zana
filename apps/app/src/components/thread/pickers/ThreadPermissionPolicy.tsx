import { CircleAlert, Info } from 'lucide-react';
import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { PopoverPicklist } from '../../ui/PopoverPicklist.js';
import type { PermissionModeOption } from './permission-mode-options.js';
import type { ThreadPermissionPolicyState } from './useThreadPermissionMode.js';
import type { PolicyDescription } from '../../../lib/thread-permission-policy.js';
import './thread-permission-policy.css';

export function PermissionPolicyChip({ chip }: { chip: PolicyDescription['chip'] }) {
  if (!chip) return null;
  return (
    <span className="permission-policy-chip" data-tone={chip.tone} data-testid="permission-policy-chip">{chip.label}</span>
  );
}

const BLOCKED_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Enter', ' ']);

/**
 * The permission picker of an existing thread: the shared PopoverPicklist bound to the server's
 * policy view. While a change applies it is disabled with `aria-disabled` (not `disabled`) so
 * keyboard focus stays on the trigger (G9).
 */
export function ThreadPermissionPicker({ options, policy, onChange, compact }: {
  options: readonly PermissionModeOption[];
  policy: ThreadPermissionPolicyState;
  onChange: (value: string) => void;
  compact?: boolean;
}) {
  const { description } = policy;
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const trigger = ref.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
    if (!trigger) return;
    if (description.applying) {
      trigger.setAttribute('aria-disabled', 'true');
      trigger.title = 'Applying your change...';
    } else {
      trigger.removeAttribute('aria-disabled');
      trigger.removeAttribute('title');
    }
  }, [description.applying]);
  const block = (event: ReactMouseEvent | ReactKeyboardEvent) => { event.preventDefault(); event.stopPropagation(); };
  return (
    <span
      ref={ref}
      className="permission-policy-picker"
      data-testid="permission-policy-picker"
      data-applying={description.applying ? 'true' : undefined}
      onClickCapture={description.applying ? block : undefined}
      onKeyDownCapture={description.applying ? (event) => { if (BLOCKED_KEYS.has(event.key)) block(event); } : undefined}
    >
      <PopoverPicklist
        value={description.displayMode ?? ''}
        placeholder="Permissions"
        options={options.map((row) => ({
          value: row.value,
          label: row.label,
          compactLabel: row.label,
          description: row.description,
          ...(row.tone ? { tone: row.tone } : {})
        }))}
        onChange={onChange}
        ariaLabel="Permission mode"
        triggerTestId="thread-permission-picker"
        searchable={false}
        minWidth={280}
      />
      {compact ? <PermissionPolicyChip chip={description.chip} /> : null}
    </span>
  );
}

/**
 * One persistent polite live region (always mounted so screen readers announce the first change),
 * plus the confirm panel and the error slot with its actions.
 */
export function ThreadPermissionPolicyNotice({ policy }: { policy: ThreadPermissionPolicyState }) {
  const { description, confirm } = policy;
  const titleId = useId();
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirm) okRef.current?.focus(); }, [confirm]);
  const actions = description.actions.map((action) => (
    <button
      key={action.id}
      type="button"
      data-preserve-composer-focus
      data-testid={`permission-policy-action-${action.id}`}
      className={action.primary ? 'btn primary' : 'btn'}
      onClick={() => policy.runAction(action.id)}
    >{action.label}</button>
  ));
  return (
    <div className="permission-policy-notice">
      <p className={description.quiet ? 'permission-policy-status sr-only' : 'permission-policy-status'} role="status" aria-live="polite" data-testid="permission-policy-status">
        {description.detail && !description.quiet ? <Info size={14} aria-hidden="true" /> : null}
        {description.detail ?? ''}
      </p>
      {/* While the confirm card is up it is the only question: the error row and its buttons wait. */}
      {confirm ? (
        <div className="permission-policy-confirm" role="alertdialog" aria-labelledby={titleId} data-testid="permission-policy-confirm" data-kind={confirm.kind}>
          <p id={titleId}>{confirm.title}</p>
          <div className="permission-policy-buttons">
            <button ref={okRef} type="button" data-preserve-composer-focus className="btn primary"
              data-testid="permission-policy-confirm-ok" onClick={policy.confirmOk}>{confirm.okLabel}</button>
            <button type="button" data-preserve-composer-focus className="btn" data-testid="permission-policy-confirm-cancel" onClick={policy.confirmCancel}>{confirm.cancelLabel}</button>
          </div>
        </div>
      ) : null}
      {description.error && !confirm ? (
        <div className="thread-command-error permission-policy-error" role="alert" data-testid="permission-policy-error">
          <CircleAlert size={14} aria-hidden="true" />
          <span className="permission-policy-error-text">{description.error}</span>
          <span className="permission-policy-buttons">{actions}</span>
        </div>
      ) : description.actions.length > 0 && !confirm ? (
        <span className="permission-policy-buttons" data-testid="permission-policy-actions">{actions}</span>
      ) : null}
    </div>
  );
}

