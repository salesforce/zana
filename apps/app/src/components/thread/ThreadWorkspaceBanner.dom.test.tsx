// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ThreadWorkspaceBannerView } from './ThreadWorkspaceBanner.js';

afterEach(cleanup);

const files = [{ path: 'src/one.ts', kind: 'modified' as const, staged: false, additions: 2, deletions: 0 }];

it('opens the full diff or an individual file and closes only the inline disclosure', () => {
  const open = vi.fn();
  const view = render(<ThreadWorkspaceBannerView files={files} inline onOpenDiff={open} />);
  const toggle = screen.getByRole('button', { name: '1 File' });
  fireEvent.click(toggle);
  fireEvent.click(screen.getByTitle('src/one.ts'));
  expect(open).toHaveBeenCalledWith('src/one.ts');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  expect(open).toHaveBeenLastCalledWith();
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  view.rerender(<ThreadWorkspaceBannerView files={files} onOpenDiff={open} />);
  fireEvent.click(toggle);
  fireEvent.click(screen.getByTitle('src/one.ts'));
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
});

it('keeps a partial file list available for keyboard navigation and dismisses it on blur or Escape', () => {
  render(<ThreadWorkspaceBannerView files={files} inline filesTruncated untrackedNote="Scanning…" onOpenDiff={vi.fn()} />);
  const toggle = screen.getByRole('button', { name: '1+ Files' });
  fireEvent.click(toggle);
  const file = screen.getByTitle('src/one.ts');
  fireEvent.focusOut(toggle, { relatedTarget: file });
  fireEvent.keyDown(file, { key: 'Tab' });
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText('Scanning…')).toBeTruthy();
  fireEvent.keyDown(file, { key: 'Escape' });
  expect(document.activeElement).toBe(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  fireEvent.focusOut(toggle, { relatedTarget: document.body });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
});
