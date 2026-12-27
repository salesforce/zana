// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { getHistoryRoutePath, HISTORY_ROUTE_PATH, PROJECT_HISTORY_ROUTE_PATH } from '../../lib/route-paths.js';
import { isSplitWorkspacePath } from '../../lib/split-layout/splitThreadNavigation.js';
import { HistoryPage } from './HistoryPage.js';

const mocks = vi.hoisted(() => ({ history: vi.fn(async () => ({ rows: [] })) }));
vi.mock('../../lib/product-client.js', () => ({ product: { threads: { history: mocks.history } } }));
vi.mock('../../lib/app-surface.js', () => ({ hasDesktopBridge: () => false }));
vi.mock('../../store.js', () => ({ useData: (select: (s: unknown) => unknown) => select({ projects: [{ id: 'p 1', name: 'Atlas' }] }) }));
vi.mock('./HistoryContext.js', () => ({ HistoryContext: () => null }));

afterEach(cleanup);

function Shell() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  return <>
    <button onClick={() => navigate('/inbox')}>Inbox</button>
    <button onClick={() => navigate(-1)}>Back</button>
    <output data-testid="location">{pathname + search}</output>
    <Routes>
      <Route path={HISTORY_ROUTE_PATH} element={<HistoryPage />} />
      <Route path={PROJECT_HISTORY_ROUTE_PATH} element={<HistoryPage />} />
      <Route path="*" element={null} />
    </Routes>
  </>;
}

it('opens project CLI history as a full page and returns to the filtered thread list with Back', async () => {
  const project = getHistoryRoutePath('p 1');
  expect(project).toBe('/projects/p%201/history');
  expect(isSplitWorkspacePath(project)).toBe(false);
  render(<MemoryRouter initialEntries={['/', project + '?tab=cli']}><Shell /></MemoryRouter>);
  expect(screen.getByRole('region', { name: 'Conversation history' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByLabelText('History project').textContent).toBe('Atlas');
  expect(screen.getByText('CLI Agents').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByText('Threads'));
  await screen.findByText('No conversations match these filters.');
  fireEvent.change(screen.getByLabelText('Search conversation history'), { target: { value: 'release' } });
  await waitFor(() => expect(mocks.history).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p 1', query: 'release' })));
  expect(screen.getByTestId('location').textContent).toBe(project);
  fireEvent.click(screen.getByText('Inbox'));
  await waitFor(() => expect(screen.queryByLabelText('Conversation history')).toBeNull());
  fireEvent.click(screen.getByText('Back'));
  expect((await screen.findByLabelText('Search conversation history') as HTMLInputElement).value).toBe('release');
  fireEvent.click(screen.getByText('Back'));
  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/'));
});

it('switches the global page to CLI history while preserving unrelated route parameters', async () => {
  render(<MemoryRouter initialEntries={[getHistoryRoutePath() + '?view=wide']}><Shell /></MemoryRouter>);
  expect(screen.getByLabelText('History project').textContent).toBe('All projects');
  fireEvent.click(screen.getByText('CLI Agents'));
  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/history?view=wide&tab=cli'));
});
