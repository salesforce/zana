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

it('keeps reply and copy visible while keyboard and pointer access the Bot Home menu', () => {
  const onReply = vi.fn();
  const onCopy = vi.fn();
  const onFork = vi.fn();
  const save = vi.fn();
  render(<MessageActionBar text="Build passed" threadId="home" sourceSeqEnd={7} grouped showFork
    onReply={onReply} onCopy={onCopy} onFork={onFork} extraActions={[
      { id: 'save', label: 'Save to memory', icon: null, run: save }
    ]} />);
  const group = screen.getByRole('group', { name: 'Message actions' });
  fireEvent.click(within(group).getByRole('button', { name: 'Reply in thread' }));
  expect(onReply).toHaveBeenCalledOnce();
  fireEvent.click(within(group).getByRole('button', { name: 'Copy message', exact: true }));
  expect(onCopy).toHaveBeenCalledWith('Build passed');
  expect(screen.queryByText('Save to memory')).toBeNull();

  const more = within(group).getByRole('button', { name: 'More message actions' });
  fireEvent.keyDown(more, { key: 'ArrowDown' });
  expect(more.getAttribute('aria-expanded')).toBe('true');
  const menu = screen.getByRole('menu', { name: 'More message actions' });
  const link = within(menu).getByRole('menuitem', { name: 'Copy message link' });
  const fork = within(menu).getByRole('menuitem', { name: 'Fork from this message' });
  expect(document.activeElement).toBe(link);
  fireEvent.keyDown(link, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(fork);
  fireEvent.keyDown(fork, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(more);

  fireEvent.click(more);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy message link' }));
  expect(onCopy).toHaveBeenLastCalledWith(new URL('/threads/home?message=7', window.location.origin).href);
  fireEvent.click(more);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fork from this message' }));
  expect(onFork).toHaveBeenCalledWith(7);
  fireEvent.click(more);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Save to memory' }));
  expect(save).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(more);
});

it('omits More for bot updates with just copy and reply', () => {
  render(<MessageActionBar text="Build finished" grouped onCopy={vi.fn()} onReply={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Reply in thread' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Copy message' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'More message actions' })).toBeNull();
});
