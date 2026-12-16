// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPicklist } from '../../../../../scripts/testing/picklist.js';

const mocks = vi.hoisted(() => ({ descriptors: vi.fn() }));
vi.mock('../../lib/product-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/product-client.js')>();
  return {
    ...actual,
    product: { ...actual.product, harness: { ...actual.product.harness, descriptors: mocks.descriptors } }
  };
});

import { PersonaEditor } from '../PersonaEditor.js';

// cursor-agent runs the Grok engine: cursor is relabelled Grok Build and the standalone grok family is hidden.
const grokBuild = [
  { id: 'cursor', label: 'Grok Build', agentDefaultEligible: true },
  { id: 'grok', label: 'Grok Build', agentDefaultEligible: true, supersededBy: 'cursor' }
];
const persona = { id: 'p', name: 'P', source: 'user' as const };

beforeEach(() => {
  (globalThis as any).CSS ??= { escape: (value: string) => value };
  Element.prototype.scrollIntoView ??= () => {};
  mocks.descriptors.mockReset();
});
afterEach(cleanup);

describe('PersonaEditor harness presentation', () => {
  it('shows one Grok Build entry in the profile picker and maps a saved grok profile onto it', async () => {
    mocks.descriptors.mockResolvedValue(grokBuild);
    render(<PersonaEditor persona={{ ...persona, baseProfile: 'grok-yolo' }} mode="edit" onClose={vi.fn()} />);
    const picker = screen.getByRole('button', { name: 'Harness profile' });
    await waitFor(() => expect(picker.textContent).toContain('Grok Build'));
    const labels = [...openPicklist(picker).querySelectorAll('[role="option"]')].map((o) => o.textContent ?? '');
    expect(labels.some((l) => l.includes('Grok Build'))).toBe(true);
    expect(labels.filter((l) => l === 'Grok Build')).toHaveLength(1);
    expect(labels.filter((l) => /^Grok(?! Build)/.test(l))).toEqual([]);
  });

  it('names the shown profile in the Cursor Squad seat hint', async () => {
    mocks.descriptors.mockResolvedValue(grokBuild);
    render(<PersonaEditor persona={{ ...persona, baseProfile: 'cursor' }} mode="edit" onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('persona-cursor-seat-hint').textContent).toContain('Choose Grok Build YOLO'));
    expect(screen.getByTestId('persona-cursor-seat-hint').textContent).toContain('Grok Build asks for approval');
  });

  it('falls back to raw profile names when descriptors fail to load (edit and view)', async () => {
    mocks.descriptors.mockRejectedValue(new Error('offline'));
    render(<PersonaEditor persona={{ ...persona, baseProfile: 'cursor' }} mode="edit" onClose={vi.fn()} />);
    await waitFor(() => expect(mocks.descriptors).toHaveBeenCalled());
    expect(screen.getByTestId('persona-cursor-seat-hint').textContent).toContain('Cursor asks for approval');
    cleanup();
    render(<PersonaEditor persona={{ ...persona, baseProfile: 'cursor' }} mode="view" onClose={vi.fn()} />);
    await waitFor(() => expect(mocks.descriptors).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Cursor')).toBeTruthy();
  });

  it('detail view shows the product name, and the neutral label without a profile', async () => {
    mocks.descriptors.mockResolvedValue(grokBuild);
    render(<PersonaEditor persona={{ ...persona, baseProfile: 'grok' }} mode="view" onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Grok Build')).toBeTruthy());
    cleanup();
    render(<PersonaEditor persona={persona} mode="view" onClose={vi.fn()} />);
    expect(screen.getByText('Use launch harness (neutral)')).toBeTruthy();
  });

  it('ignores a descriptor result that arrives after unmount, success or failure', async () => {
    let resolve!: (v: unknown) => void;
    let reject!: (e: Error) => void;
    mocks.descriptors.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    render(<PersonaEditor persona={persona} mode="view" onClose={vi.fn()} />);
    cleanup();
    resolve(grokBuild);
    mocks.descriptors.mockReturnValueOnce(new Promise((_, r) => { reject = r; }));
    render(<PersonaEditor persona={persona} mode="view" onClose={vi.fn()} />);
    cleanup();
    reject(new Error('late'));
    await Promise.resolve();
    expect(mocks.descriptors).toHaveBeenCalledTimes(2);
  });
});
