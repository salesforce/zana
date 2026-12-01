// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it } from 'vitest';
import { useData, useUi } from '../../store.js';
import { useThreads, type ThreadListItem } from '../../thread-store.js';
import { ThreadParentLink } from './ThreadParentLink.js';

const parent = { id: 'parent', projectId: 'p', title: 'Original title' };

function Location() {
  return <output>{useLocation().pathname}</output>;
}

function setup(props: { inModal?: boolean; inCard?: boolean } = {}) {
  render(
    <MemoryRouter initialEntries={['/threads/child']}>
      <ThreadParentLink parent={parent} {...props} />
      <Location />
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  useThreads.setState({ threads: [] });
  useUi.getState().closeThreadModal();
});

it('links directly to the parent from the child header and updates when its title changes', () => {
  setup();
  expect(screen.getByRole('link', { name: 'Parent: Original title' }).getAttribute('href')).toBe('/threads/parent');
  act(() => useThreads.setState({ threads: [{ ...parent, title: 'Renamed parent' } as ThreadListItem] }));
  fireEvent.click(screen.getByRole('link', { name: 'Parent: Renamed parent' }));
  expect(screen.getByRole('status').textContent).toBe('/threads/parent');
});

it('uses the normal Kanban inspector without leaving the board', () => {
  useData.setState({ classicSessionViewEnabled: false, threadTabsEnabled: false });
  setup({ inCard: true });
  fireEvent.click(screen.getByRole('link', { name: 'Parent: Original title' }));
  expect(useUi.getState().threadModal).toEqual({ threadId: parent.id });
  expect(screen.getByRole('status').textContent).toBe('/threads/child');
});

it('closes a child inspector when navigating to its parent', () => {
  useUi.getState().openThreadModal('child');
  setup({ inModal: true });
  const link = screen.getByRole('link', { name: 'Parent: Original title' });
  fireEvent.click(link, { metaKey: true });
  expect(useUi.getState().threadModal).toEqual({ threadId: 'child' });
  fireEvent.click(link);
  expect(useUi.getState().threadModal).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('/threads/parent');
});

it('provides an accessible label for an untitled parent', () => {
  useThreads.setState({ threads: [{ ...parent, title: null } as ThreadListItem] });
  setup();
  expect(screen.getByRole('link', { name: 'Parent: Untitled thread' }).getAttribute('href')).toBe('/threads/parent');
});
