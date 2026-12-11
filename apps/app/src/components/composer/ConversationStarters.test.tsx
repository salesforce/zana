// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiJson: vi.fn(),
  listeners: [] as Array<() => void>
}));

vi.mock('../../lib/fetch-with-app-surface.js', () => ({ apiJson: mocks.apiJson }));
vi.mock('../../lib/product-client.js', () => ({
  product: {
    pluginApps: {
      onChanged: (listener: () => void) => {
        mocks.listeners.push(listener);
        return () => { mocks.listeners = mocks.listeners.filter(row => row !== listener); };
      }
    }
  }
}));

import {
  arrangeStarters, BUILTIN_STARTERS, ConversationStarters, resetConversationStartersCache, updatedLabel,
  type ConversationStarter
} from './ConversationStarters.js';

const row = (key: string, signal: ConversationStarter['signal'] = null, extra: Partial<ConversationStarter> = {}): ConversationStarter => ({
  key, title: `Title ${key}`, prompt: `Prompt ${key}`, sources: [], signal, ...extra
});

beforeEach(() => {
  resetConversationStartersCache();
  mocks.apiJson.mockReset();
  mocks.listeners = [];
});
afterEach(cleanup);

describe('arrangeStarters', () => {
  it('turns at most three signalled starters into cards and the rest into chips', () => {
    const rows = [row('a', { value: '1', label: 'x' }), row('b'), row('c', { value: '2', label: 'y' }),
      row('d', { value: '3', label: 'z' }), row('e', { value: '4', label: 'w' })];
    const { cards, chips } = arrangeStarters(rows);
    expect(cards.map(card => card.key)).toEqual(['a', 'c', 'd']);
    expect(chips.map(chip => chip.key)).toEqual(['b', 'e', ...BUILTIN_STARTERS.map(item => item.key)]);
  });
});

describe('updatedLabel', () => {
  it.each([[10_000, 'updated just now'], [5 * 60_000, 'updated 5 min ago'], [125 * 60_000, 'updated 2 h ago']])(
    'after %i ms says %s', (elapsed, label) => {
      expect(updatedLabel(0, elapsed)).toBe(label);
    });
});

describe('ConversationStarters', () => {
  it('shows signal cards, attention, sources and chips, and picks without sending', async () => {
    mocks.apiJson.mockResolvedValue({
      updatedAt: Date.now(),
      starters: [
        row('github:reviews', { value: '5', label: 'waiting on you', attention: true }, { sources: ['GitHub'], title: 'Catch up on my reviews', icon: 'GitPullRequest', logo: 'data:image/svg+xml;base64,PHN2Zy8+' }),
        row('x:plain', null, { description: 'No live data' }),
        row('x:remote', { value: '1', label: 'remote logo' }, { sources: ['Mail'], logo: 'https://example.com/logo.svg' })
      ]
    });
    const onPick = vi.fn();
    render(<ConversationStarters projectId="p1" onPick={onPick} />);

    expect(mocks.apiJson).toHaveBeenCalledWith('/starters?projectId=p1');
    const card = await screen.findByRole('button', { name: /Catch up on my reviews/ });
    expect(card.textContent).toContain('5');
    expect(card.textContent).toContain('waiting on you');
    expect(card.textContent).toContain('GitHub');
    expect(card.querySelector('img.conversation-starter-logo')?.getAttribute('src')).toBe('data:image/svg+xml;base64,PHN2Zy8+');
    expect(screen.getByRole('button', { name: /Title x:remote/ }).querySelector('img')).toBeNull();
    expect(screen.getByRole('img', { name: 'Needs you' })).toBeTruthy();
    expect(screen.getByText(/updated just now/)).toBeTruthy();

    fireEvent.click(card);
    expect(onPick).toHaveBeenCalledWith('Prompt github:reviews');
    fireEvent.click(screen.getByRole('button', { name: 'Title x:plain' }));
    expect(onPick).toHaveBeenLastCalledWith('Prompt x:plain');
    fireEvent.click(screen.getByRole('button', { name: 'Plan my day' }));
    expect(onPick).toHaveBeenLastCalledWith(BUILTIN_STARTERS[0]!.prompt);
  });

  it('shows skeletons while loading, then only built-ins when no plugin contributes', async () => {
    let resolve!: (value: unknown) => void;
    mocks.apiJson.mockReturnValue(new Promise(done => { resolve = done; }));
    const { container } = render(<ConversationStarters projectId={null} onPick={vi.fn()} />);
    expect(mocks.apiJson).toHaveBeenCalledWith('/starters');
    expect(container.querySelectorAll('.is-skeleton')).toHaveLength(3);

    await act(async () => { resolve({ starters: [], updatedAt: Date.now() }); });
    expect(container.querySelectorAll('.is-skeleton')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Refresh starters' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Think through an idea' })).toBeTruthy();
  });

  it('falls back to built-ins when the request fails', async () => {
    mocks.apiJson.mockRejectedValue(new Error('offline'));
    const { container } = render(<ConversationStarters projectId={null} onPick={vi.fn()} />);
    await waitFor(() => expect(container.querySelectorAll('.is-skeleton')).toHaveLength(0));
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(BUILTIN_STARTERS.map(item => item.title));
  });

  it('refreshes on demand, when plugins change, and reuses the last response on remount', async () => {
    mocks.apiJson.mockResolvedValue({ updatedAt: Date.now(), starters: [row('a', { value: '1', label: 'one' })] });
    const first = render(<ConversationStarters projectId="p1" onPick={vi.fn()} />);
    const refresh = await screen.findByRole('button', { name: 'Refresh starters' });
    await waitFor(() => expect((refresh as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(refresh);
    expect(mocks.apiJson).toHaveBeenLastCalledWith('/starters?projectId=p1&refresh=1');
    await waitFor(() => expect((refresh as HTMLButtonElement).disabled).toBe(false));

    await act(async () => { mocks.listeners.forEach(listener => listener()); });
    expect(mocks.apiJson).toHaveBeenCalledTimes(3);
    first.unmount();
    expect(mocks.listeners).toHaveLength(0);

    mocks.apiJson.mockReturnValue(new Promise(() => undefined));
    const { container } = render(<ConversationStarters projectId="p1" onPick={vi.fn()} />);
    expect(container.querySelectorAll('.is-skeleton')).toHaveLength(0);
    expect(screen.getByRole('button', { name: /Title a/ })).toBeTruthy();
  });

  it('picks up starters that appear later, on focus and once a minute while visible', async () => {
    vi.useFakeTimers();
    try {
      mocks.apiJson.mockResolvedValue({ updatedAt: Date.now(), starters: [] });
      const { unmount } = render(<ConversationStarters projectId={null} onPick={vi.fn()} />);
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByRole('button', { name: /Late starter/ })).toBeNull();

      mocks.apiJson.mockResolvedValue({ updatedAt: Date.now(), starters: [row('late', { value: '3', label: 'new' }, { title: 'Late starter' })] });
      await act(async () => { window.dispatchEvent(new Event('focus')); await Promise.resolve(); });
      expect(screen.getByRole('button', { name: /Late starter/ })).toBeTruthy();
      expect(mocks.apiJson).toHaveBeenCalledTimes(2);

      // A 30 s tick only re-reads once the last load is a minute old.
      await act(async () => { vi.advanceTimersByTime(30_000); await Promise.resolve(); });
      expect(mocks.apiJson).toHaveBeenCalledTimes(2);
      await act(async () => { vi.advanceTimersByTime(30_000); await Promise.resolve(); });
      expect(mocks.apiJson).toHaveBeenCalledTimes(3);

      // Hidden windows do not poll.
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      await act(async () => { vi.advanceTimersByTime(120_000); document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve(); });
      expect(mocks.apiJson).toHaveBeenCalledTimes(3);
      visibility.mockRestore();

      unmount();
      window.dispatchEvent(new Event('focus'));
      expect(mocks.apiJson).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
