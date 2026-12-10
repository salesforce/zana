// @vitest-environment happy-dom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Root } from 'react-dom/client';

const preview = vi.hoisted(() => ({ root: undefined as Root | undefined }));
vi.mock('react-dom/client', async (importOriginal) => {
  const { createRoot } = await importOriginal<typeof import('react-dom/client')>();
  return {
    createRoot: (container: Parameters<typeof createRoot>[0]) => {
      const root = createRoot(container);
      preview.root = root;
      return root;
    },
  };
});

it('previews loaded and loading content in the scaffold without moving the card controls', async () => {
  const container = document.createElement('div');
  container.id = 'root';
  document.body.append(container);
  try {
    await act(async () => { await import('./builtin-skills/create-cockpit/assets/template/preview.js'); });
    const work = screen.getByRole('region', { name: 'Work queue' });
    expect(within(work).getAllByRole('listitem')).toHaveLength(8);
    fireEvent.click(within(work).getByRole('button', { name: 'Blocked' }));
    expect(within(work).getAllByRole('listitem')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Show loading view' }));
    expect(screen.getByText('Loading open work count').closest('[role="status"]')?.getAttribute('data-variant')).toBe('metric');
    expect(within(work).getByRole('status').textContent).toContain('Loading work queue');
    expect(await screen.findByText('Loading Demo calendar…')).toBeTruthy();
    expect(within(work).getByRole('button', { name: 'Blocked' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(work).queryByRole('list')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show loaded view' }));
    expect(within(work).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByText('Loading open work count')).toBeNull();
  } finally {
    act(() => preview.root?.unmount());
    container.remove();
  }
});
