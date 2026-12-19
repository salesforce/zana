// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
const h = vi.hoisted(() => ({ preview: undefined as undefined | ((p: unknown) => Promise<number>) }));
vi.mock('@/lib/product-client', () => ({ product: { config: { previewCliFinishedRetention: (p: unknown) => (h.preview ? h.preview(p) : Promise.reject(new Error('none'))) } } }));
import { CliFinishedRetentionSettings, isTighter, keepForOptions, keepLastOptions } from './CliFinishedRetentionSettings';

afterEach(() => {
  cleanup();
  h.preview = undefined;
});

const base: AppConfig = { version: 1, theme: 'system', shell: '/bin/zsh', claudeBinary: 'claude', fontSize: 13, lastProjectId: null, cliFriendlyModeEnabled: true } as AppConfig;
const withPolicy = (maxCount: number, maxAgeDays?: number): AppConfig => ({ ...base, cliFinishedRetention: { maxCount, ...(maxAgeDays ? { maxAgeDays } : {}) } });
const setPreview = (fn: unknown) => { h.preview = fn as typeof h.preview; };

async function pick(trigger: string, option: string) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${trigger}`) }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

describe('helpers', () => {
  it('adds a custom entry outside the presets, sorted', () => {
    expect(keepLastOptions(12).map((o) => o.label)).toEqual(['None', '5', '10', '12 (custom)', '20', '50']);
    expect(keepLastOptions(20).map((o) => o.label)).toEqual(['None', '5', '10', '20', '50']);
    expect(keepForOptions(10).map((o) => o.label)).toEqual(['1 day', '3 days', '7 days', '10 days (custom)', '14 days', '30 days', 'No age limit']);
    expect(keepForOptions(undefined).at(-1)?.label).toBe('No age limit');
  });
  it('detects tightening', () => {
    expect(isTighter({ maxCount: 50 }, { maxCount: 20 })).toBe(true);
    expect(isTighter({ maxCount: 20 }, { maxCount: 50 })).toBe(false);
    expect(isTighter({ maxCount: 20 }, { maxCount: 20, maxAgeDays: 7 })).toBe(true);
    expect(isTighter({ maxCount: 20, maxAgeDays: 7 }, { maxCount: 20, maxAgeDays: 14 })).toBe(false);
    expect(isTighter({ maxCount: 20, maxAgeDays: 7 }, { maxCount: 20 })).toBe(false);
    expect(isTighter({ maxCount: 0 }, { maxCount: 0, maxAgeDays: 1 })).toBe(false);
  });
});

describe('CliFinishedRetentionSettings', () => {
  it('shows legacy effective values when no policy is stored', () => {
    render(<CliFinishedRetentionSettings config={base} enabled onUpdate={vi.fn()} />);
    expect(screen.getByRole('button', { name: /^Keep last/ }).textContent).toContain('50');
    expect(screen.getByRole('button', { name: /^Keep for/ }).textContent).toContain('No age limit');
  });

  it('loosening applies without preview or confirmation', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const preview = vi.fn();
    setPreview(preview);
    render(<CliFinishedRetentionSettings config={withPolicy(20, 7)} enabled onUpdate={onUpdate} />);
    await pick('Keep last', '50');
    expect(onUpdate).toHaveBeenCalledWith({ cliFinishedRetention: { maxCount: 50, maxAgeDays: 7 } });
    expect(preview).not.toHaveBeenCalled();
  });

  it('picks an age and clears it with No age limit', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<CliFinishedRetentionSettings config={withPolicy(20)} enabled onUpdate={onUpdate} />);
    setPreview(vi.fn().mockResolvedValue(0));
    await pick('Keep for', '14 days');
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ cliFinishedRetention: { maxCount: 20, maxAgeDays: 14 } }));
    rerender(<CliFinishedRetentionSettings config={withPolicy(20, 14)} enabled onUpdate={onUpdate} />);
    await pick('Keep for', 'No age limit');
    expect(onUpdate).toHaveBeenLastCalledWith({ cliFinishedRetention: { maxCount: 20 } });
  });

  it('tightening with zero removals applies silently', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    setPreview(vi.fn().mockResolvedValue(0));
    render(<CliFinishedRetentionSettings config={withPolicy(50)} enabled onUpdate={onUpdate} />);
    await pick('Keep last', '10');
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ cliFinishedRetention: { maxCount: 10 } }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('confirmation shows the main-computed count; cancel leaves config unchanged', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const preview = vi.fn().mockResolvedValue(3);
    setPreview(preview);
    render(<CliFinishedRetentionSettings config={withPolicy(50)} enabled onUpdate={onUpdate} />);
    await pick('Keep last', '10');
    const dialog = await screen.findByRole('alertdialog');
    expect(preview).toHaveBeenCalledWith({ maxCount: 10 });
    expect(dialog.textContent).toContain('3 finished agents');
    expect(dialog.textContent).toContain('History');
    expect(dialog.textContent).not.toMatch(/resume/i);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('confirming applies the policy; singular wording for one card', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    setPreview(vi.fn().mockResolvedValue(1));
    render(<CliFinishedRetentionSettings config={withPolicy(50)} enabled onUpdate={onUpdate} />);
    await pick('Keep last', 'None');
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('1 finished agent will');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove from board' }));
    expect(onUpdate).toHaveBeenCalledWith({ cliFinishedRetention: { maxCount: 0 } });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('asks for confirmation without a count when preview is unavailable or fails', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(<CliFinishedRetentionSettings config={withPolicy(50)} enabled onUpdate={onUpdate} />);
    await pick('Keep last', '5');
    expect((await screen.findByRole('alertdialog')).textContent).toContain('Some finished agents');
    unmount();
    setPreview(vi.fn().mockRejectedValue(new Error('x')));
    render(<CliFinishedRetentionSettings config={withPolicy(50)} enabled onUpdate={onUpdate} />);
    await pick('Keep last', '5');
    expect((await screen.findByRole('alertdialog')).textContent).toContain('Some finished agents');
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('disables both pickers while the master toggle is off', () => {
    render(<CliFinishedRetentionSettings config={{ ...base, cliFriendlyModeEnabled: false }} enabled={false} onUpdate={vi.fn()} />);
    expect((screen.getByRole('button', { name: /^Keep last/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /^Keep for/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('disables Keep for with help text while Keep last is None', () => {
    render(<CliFinishedRetentionSettings config={withPolicy(0, 7)} enabled onUpdate={vi.fn()} />);
    expect((screen.getByRole('button', { name: /^Keep last/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: /^Keep for/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Age does not matter while Keep last is None/)).toBeTruthy();
  });

  it('shows a stored value outside the presets as a custom entry', async () => {
    render(<CliFinishedRetentionSettings config={withPolicy(12, 10)} enabled onUpdate={vi.fn()} />);
    expect(screen.getByRole('button', { name: /^Keep last/ }).textContent).toContain('12 (custom)');
    expect(screen.getByRole('button', { name: /^Keep for/ }).textContent).toContain('10 days (custom)');
  });

  it('locks both pickers while a preview is pending so edits cannot overlap', async () => {
    let resolve!: (n: number) => void;
    setPreview(() => new Promise<number>((r) => { resolve = r; }));
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<CliFinishedRetentionSettings config={base} enabled onUpdate={onUpdate} />);
    await pick('Keep last', '10');
    expect((screen.getByRole('button', { name: /^Keep last/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /^Keep for/ }) as HTMLButtonElement).disabled).toBe(true);
    resolve(0);
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ cliFinishedRetention: { maxCount: 10 } }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });
});
