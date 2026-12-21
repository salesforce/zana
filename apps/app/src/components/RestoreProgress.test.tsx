// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useData } from '@/store';
import { RestoreBanner, RestoreChip, restoreReasonText, restoreSummary } from './RestoreProgress';
import { ApplicationTabBar } from './ApplicationTabBar';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const base = { total: 8, done: 0, failed: 0, stay: 0, skipped: {} };
const set = (restoringAgents: ReturnType<typeof useData.getState>['restoringAgents']) => act(() => { useData.setState({ restoringAgents }); });

beforeEach(() => set(null));
afterEach(cleanup);

describe('RestoreBanner', () => {
  it('renders nothing when not restoring (cleared on throw)', () => {
    const { container } = render(<RestoreBanner />);
    expect(container.firstChild).toBeNull();
  });

  it('shows indeterminate loading with one live region', () => {
    set({ phase: 'loading', ...base, total: 0 });
    const { container } = render(<RestoreBanner />);
    expect(screen.getByText('Restoring agents…')).toBeTruthy();
    expect(container.querySelector('.restore-bar--indeterminate')).toBeTruthy();
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(1);
    expect(screen.getByTestId('restore-live').textContent).toBe('Restoring agents');
  });

  it('shows N of M with progress bar; live text stays constant while counting', () => {
    set({ phase: 'running', ...base, done: 2, failed: 1 });
    const { container } = render(<RestoreBanner />);
    expect(screen.getByText('Restoring 3 of 8')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('3');
    expect(container.querySelector<HTMLElement>('.restore-bar > i')!.style.width).toBe('38%');
    expect(screen.getByTestId('restore-live').textContent).toBe('Restoring agents');
    set({ phase: 'running', ...base, done: 4 });
    expect(screen.getByTestId('restore-live').textContent).toBe('Restoring agents');
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(1);
  });

  it('handles zero total without NaN', () => {
    set({ phase: 'running', ...base, total: 0 });
    const { container } = render(<RestoreBanner />);
    expect(container.querySelector<HTMLElement>('.restore-bar > i')!.style.width).toBe('0%');
  });

  it('summarizes partial failure and announces the end once', () => {
    set({ phase: 'done', ...base, done: 5, failed: 1, stay: 2 });
    const { container } = render(<RestoreBanner />);
    const text = 'Restored 5 agents. 2 stay in Done (no saved conversation, over the limit of 20, or needs approval). 1 failed to start.';
    expect(screen.getByTestId('restore-live').textContent).toBe(text);
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(1);
    expect(container.querySelector('.restore-banner--warn')).toBeTruthy();
  });

  it('shows success summary and dismisses', () => {
    set({ phase: 'done', ...base, done: 1 });
    const { container } = render(<RestoreBanner />);
    expect(container.querySelector('.restore-banner--ok')).toBeTruthy();
    expect(screen.getByTestId('restore-live').textContent).toBe('Restored 1 agent.');
    act(() => { fireEvent.click(screen.getByRole('button', { name: /dismiss/i })); });
    expect(useData.getState().restoringAgents).toBeNull();
    expect(container.firstChild).toBeNull();
  });
});

describe('restore helpers', () => {
  it('maps card reasons', () => {
    expect(restoreReasonText(undefined)).toBeNull();
    expect(restoreReasonText({ kind: 'failed', message: 'boom' })).toBe('boom');
    expect(restoreReasonText({ kind: 'skipped', reason: 'no-session' })).toBe('no saved conversation');
    expect(restoreReasonText({ kind: 'skipped', reason: 'permissions-broader' })).toBe('project permissions are now broader than when this agent was open');
    expect(restoreReasonText({ kind: 'skipped', reason: 'needs-approval' })).toBe('this project asks for approval before launching agents');
    expect(restoreReasonText({ kind: 'skipped', reason: 'folder-unavailable' })).toBe('its working folder is no longer available');
    expect(restoreReasonText({ kind: 'skipped', reason: 'unavailable' })).toBe("couldn't be reopened");
    expect(restoreReasonText({ kind: 'skipped', reason: 'bogus' as never })).toBeNull();
  });

  it('summary pluralizes', () => {
    expect(restoreSummary(0, 0, 0)).toBe('Restored 0 agents.');
  });
});

describe('RestoreChip and tab bar slot', () => {
  it('hides when null or done, shows count when running, opens board', () => {
    const open = vi.fn();
    const { container } = render(<RestoreChip onOpen={open} />);
    expect(container.firstChild).toBeNull();
    set({ phase: 'done', ...base });
    expect(container.firstChild).toBeNull();
    set({ phase: 'loading', ...base });
    expect(screen.getByTestId('restore-chip').textContent).toBe('Restoring agents…');
    set({ phase: 'running', ...base, done: 3 });
    const chip = screen.getByTestId('restore-chip');
    expect(chip.textContent).toBe('Restoring 3 of 8');
    expect(chip.getAttribute('title')).toContain('Restoring 3 of 8');
    fireEvent.click(chip);
    expect(open).toHaveBeenCalledOnce();
  });

  it('collapses text to a spinner at narrow width via CSS, keeping tooltip', () => {
    const css = readFileSync(join(__dirname, 'RestoreProgress.css'), 'utf8');
    expect(css).toMatch(/@media \(max-width: 900px\)[\s\S]*\.restore-chip-text \{ display: none; \}/);
    expect(css).toContain('prefers-reduced-motion');
  });

  const props = { tabs: [], onSelect() {}, onClose() {}, onMove() {}, onBeginPaneDrag: () => undefined, locationKey: 'k' };
  it('renders status after the new-thread action, nothing when absent', () => {
    const { container, rerender } = render(<ApplicationTabBar {...props} onNewThread={() => {}} />);
    expect(container.querySelector('.titlebar-threads-status')).toBeNull();
    rerender(<ApplicationTabBar {...props} onNewThread={() => {}} status={<span data-testid="s">x</span>} />);
    const add = container.querySelector('[aria-label="New thread"]')!;
    const slot = container.querySelector('.titlebar-threads-status')!;
    expect(add.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('s')).toBeTruthy();
  });
});

describe('wiring', () => {
  const src = (f: string) => readFileSync(join(__dirname, f), 'utf8');
  it('Done cards render the reason from restoreCardReasons only in the done lane', () => {
    const board = src('AgentBoard.tsx');
    expect(board).toContain("laneKey === 'done' && restoreReason");
    expect(board).toContain('restoreCardReasons[t.restoreCapabilityId');
  });
  it('banner mounts on the Agents board and chip fills the tab bar status slot', () => {
    expect(src('../views/agents/AgentsBoard.tsx')).toContain('<RestoreBanner />');
    expect(src('ApplicationTabs.tsx')).toContain('status={<RestoreChip');
  });
});
