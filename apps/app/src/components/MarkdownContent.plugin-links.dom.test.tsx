// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEEP_LINK_KNOWN_SCHEMES } from '@zana-ai/zcc-desktop-contract';
import { MarkdownContent } from './MarkdownContent.js';

const open = vi.hoisted(() => vi.fn());
vi.mock('../plugins/plugin-deep-links.js', () => ({ openDeepLink: open }));
afterEach(() => { cleanup(); open.mockReset(); });

it.each(DEEP_LINK_KNOWN_SCHEMES)('routes a %s plugin link through main only after a click', async scheme => {
  const href = scheme + '://plugin/notes/open?d=project%2Fnote';
  open.mockResolvedValue({ ok: true });
  render(<MarkdownContent text={'[Open note](' + href + ')'} />);
  const link = screen.getByRole('link', { name: 'Open note' });
  expect(link.getAttribute('href')).toBe(href);
  expect(open).not.toHaveBeenCalled();
  expect(fireEvent.click(link)).toBe(false);
  expect(open).toHaveBeenCalledWith(href);
});

it('exposes an unavailable desktop route and keeps malformed links out of the handler', async () => {
  open.mockResolvedValue({ ok: false, reason: 'unavailable' });
  render(<MarkdownContent text={'[Valid](zana://plugin/notes/open) [Invalid](zana://plugin/notes/open?other=value)'} />);
  expect(screen.getByText('Invalid').getAttribute('href')).toBe('');
  fireEvent.click(screen.getByText('Invalid'));
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Valid'));
  expect((await screen.findByRole('status')).textContent).toMatch(/unavailable/);
});
