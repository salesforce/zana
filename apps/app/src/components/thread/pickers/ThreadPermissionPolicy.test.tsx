// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThreadPermissionPicker, ThreadPermissionPolicyNotice, PermissionPolicyChip } from './ThreadPermissionPolicy.js';
import { PERMISSION_MODE_OPTIONS } from './permission-mode-options.js';
import type { ThreadPermissionPolicyState } from './useThreadPermissionMode.js';

afterEach(cleanup);
const state = (over: Partial<ThreadPermissionPolicyState['description']> = {}, rest: Partial<ThreadPermissionPolicyState> = {}): ThreadPermissionPolicyState => ({
  description: { displayMode: 'accept-edits', chip: null, detail: null, quiet: false, error: null, actions: [], applying: false, ...over },
  confirm: null, runAction: vi.fn(), confirmOk: vi.fn(), confirmCancel: vi.fn(), ...rest
});

describe('ThreadPermissionPicker', () => {
  it('opens the listbox and reports a choice; long labels; no combobox', () => {
    const onChange = vi.fn();
    render(<ThreadPermissionPicker options={PERMISSION_MODE_OPTIONS} policy={state()} onChange={onChange} />);
    expect(screen.queryByRole('combobox')).toBeNull();
    const trigger = screen.getByRole('button', { name: 'Permission mode' });
    expect(trigger.textContent).toContain('Accept Edits');
    fireEvent.click(trigger);
    expect(screen.getByRole('option', { name: /Approve for me/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /Same Project sandbox/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: /Full Access/ }));
    expect(onChange).toHaveBeenCalledWith('full');
  });
  it('shows the placeholder and Unconfirmed chip when no mode is known', () => {
    render(<ThreadPermissionPicker compact options={PERMISSION_MODE_OPTIONS} policy={state({ displayMode: null, chip: { label: 'Unconfirmed', tone: 'neutral' } })} onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Permission mode' }).textContent).toContain('Permissions');
    expect(screen.getByTestId('permission-policy-chip').textContent).toContain('Unconfirmed');
  });
  it('is disabled while applying but keeps focus, then re-enables', () => {
    const onChange = vi.fn();
    const { rerender } = render(<ThreadPermissionPicker options={PERMISSION_MODE_OPTIONS} policy={state({ applying: true })} onChange={onChange} />);
    const trigger = screen.getByRole('button', { name: 'Permission mode' });
    trigger.focus();
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
    expect((trigger as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.keyDown(trigger, { key: 'Tab' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    rerender(<ThreadPermissionPicker options={PERMISSION_MODE_OPTIONS} policy={state()} onChange={onChange} />);
    expect(trigger.hasAttribute('aria-disabled')).toBe(false);
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeTruthy();
  });
});

describe('ThreadPermissionPolicyNotice', () => {
  it('keeps one polite live region mounted and fills it', () => {
    const { rerender } = render(<ThreadPermissionPolicyNotice policy={state()} />);
    const live = screen.getByRole('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('');
    rerender(<ThreadPermissionPolicyNotice policy={state({ detail: 'Permissions changed to Full Access.' })} />);
    expect(screen.getByRole('status')).toBe(live);
    expect(live.textContent).toContain('Permissions changed to Full Access.');
  });
  it('renders the error slot with actions and routes clicks', () => {
    const policy = state({ error: 'Offline', actions: [{ id: 'retry', label: 'Try again', primary: true }, { id: 'dismiss', label: 'Dismiss' }] });
    render(<ThreadPermissionPolicyNotice policy={policy} />);
    const slot = screen.getByTestId('permission-policy-error');
    fireEvent.click(within(slot).getByText('Try again'));
    expect(policy.runAction).toHaveBeenCalledWith('retry');
    fireEvent.click(screen.getByTestId('permission-policy-action-dismiss'));
    expect(policy.runAction).toHaveBeenCalledWith('dismiss');
    expect(screen.getByTestId('permission-policy-action-retry').className).toBe('btn primary');
    expect(screen.getByTestId('permission-policy-action-dismiss').className).toBe('btn');
    expect(slot.className).toContain('permission-policy-error');
  });
  it('styles plain-row actions and the status line as shared buttons and an icon row', () => {
    render(<ThreadPermissionPolicyNotice policy={state({ detail: 'Takes effect at the next turn.', actions: [{ id: 'dismiss', label: 'OK' }] })} />);
    expect(screen.getByRole('button', { name: 'OK' }).className).toBe('btn');
    expect(screen.getByTestId('permission-policy-status').querySelector('svg')).toBeTruthy();
  });
  it('keeps a quiet detail for screen readers only, without the icon', () => {
    render(<ThreadPermissionPolicyNotice policy={state({ detail: 'Takes effect at the next turn.', quiet: true })} />);
    const status = screen.getByTestId('permission-policy-status');
    expect(status.textContent).toBe('Takes effect at the next turn.');
    expect(status.className).toBe('permission-policy-status sr-only');
    expect(status.querySelector('svg')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('renders actions without an error as a plain row', () => {
    render(<ThreadPermissionPolicyNotice policy={state({ actions: [{ id: 'dismiss', label: 'OK' }] })} />);
    expect(screen.getByTestId('permission-policy-actions')).toBeTruthy();
    expect(screen.queryByTestId('permission-policy-error')).toBeNull();
  });
  it('renders the confirm and focuses the confirm button', () => {
    const confirm = { kind: 'restart' as const, mode: 'full' as const, title: 'Switch?', okLabel: 'Restart and apply', cancelLabel: 'Cancel' };
    const policy = state({}, { confirm });
    render(<ThreadPermissionPolicyNotice policy={policy} />);
    expect(screen.getByRole('alertdialog').textContent).toContain('Switch?');
    expect(document.activeElement).toBe(screen.getByTestId('permission-policy-confirm-ok'));
    fireEvent.click(screen.getByTestId('permission-policy-confirm-ok'));
    fireEvent.click(screen.getByTestId('permission-policy-confirm-cancel'));
    expect(policy.confirmOk).toHaveBeenCalled();
    expect(policy.confirmCancel).toHaveBeenCalled();
  });
  it('shows one question: the confirm card hides the error row and its buttons', () => {
    const confirm = { kind: 'restart' as const, mode: 'full' as const, title: 'This stops the current step.', okLabel: 'Restart and apply', cancelLabel: 'Cancel' };
    const policy = state({ error: 'Full Access needs the agent to restart.', actions: [{ id: 'restart', label: 'Restart and apply', primary: true }, { id: 'dismiss', label: 'Not now' }] }, { confirm });
    render(<ThreadPermissionPolicyNotice policy={policy} />);
    expect(screen.queryByTestId('permission-policy-error')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Restart and apply' })).toHaveLength(1);
    expect(screen.queryByTestId('permission-policy-action-restart')).toBeNull();
    expect(screen.queryByTestId('permission-policy-action-dismiss')).toBeNull();
  });
  it('hides plain-row actions while a confirm is up', () => {
    const confirm = { kind: 'restart' as const, mode: 'full' as const, title: 'Sure?', okLabel: 'Restart and apply', cancelLabel: 'Cancel' };
    render(<ThreadPermissionPolicyNotice policy={state({ actions: [{ id: 'dismiss', label: 'OK' }] }, { confirm })} />);
    expect(screen.queryByTestId('permission-policy-actions')).toBeNull();
  });
  it('chip renders nothing without a chip', () => {
    const { container } = render(<PermissionPolicyChip chip={null} />);
    expect(container.innerHTML).toBe('');
  });
});
