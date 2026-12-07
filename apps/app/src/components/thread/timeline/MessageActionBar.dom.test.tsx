// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MessageActionBar } from './MessageActionBar.js';

vi.mock('../../../lib/product-client.js', () => ({
  product: { threads: { fork: vi.fn() } }
}));

afterEach(cleanup);

it('copies a link to the selected message, encoding the thread id and preserving sequence zero', () => {
  const onCopy = vi.fn();
  const view = render(<MessageActionBar text="Done" threadId="thread/with spaces" sourceSeqEnd={0} onCopy={onCopy} />);
  fireEvent.click(screen.getByRole('button', { name: 'Copy message link' }));
  expect(onCopy).toHaveBeenCalledWith(new URL('/threads/thread%2Fwith%20spaces?message=0', window.location.origin).href);
  fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));
  expect(onCopy).toHaveBeenLastCalledWith('Done');
  view.rerender(<MessageActionBar text="Done" threadId="t1" onCopy={onCopy} />);
  expect(screen.queryByRole('button', { name: 'Copy message link' })).toBeNull();
});


it('labels each 16px message action for its hover and keyboard tooltip', () => {
  render(<MessageActionBar text="Done" threadId="child" sourceSeqEnd={1} onCopy={vi.fn()}
    onEdit={vi.fn()} onSendToMain={vi.fn()} showFork />);
  const group = screen.getByRole('group', { name: 'Message actions' });
  for (const label of ['Copy message', 'Copy message link', 'Edit message', 'Send to main thread', 'Fork from this message']) {
    const button = within(group).getByRole('button', { name: label });
    expect(button.getAttribute('data-tooltip')).toBe(label);
    expect(button.querySelector('svg')?.getAttribute('width')).toBe('16');
  }
  expect(within(group).queryByRole('button', { name: 'Reply in thread' })).toBeNull();
});
