/** @vitest-environment happy-dom */
import { choosePicklistValue } from '../../../../../scripts/testing/picklist.js';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { Project } from '@zana-ai/zcc-domain/product';
import { ProjectSourcesSettings } from './ProjectSourcesSettings.js';

const mocks = vi.hoisted(() => ({
  apiJson: vi.fn(),
  hosts: [
    { id: 'h1', name: 'laptop', status: 'connected' },
    { id: 'h2', name: 'devbox', status: 'connected' },
    { id: 'h3', name: 'old-mac', status: 'offline' }
  ] as Array<{ id: string; name: string; status: string }>
}));
vi.mock('../../lib/fetch-with-app-surface.js', () => ({ apiJson: mocks.apiJson }));
vi.mock('../../hooks/useHosts.js', () => ({ useHosts: () => mocks.hosts }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const project = { id: 'p1' } as Project;
const sources = [
  { id: 'original:p1', hostId: 'h1', path: '/Users/me/zcc' },
  { id: 's2', hostId: 'h2', path: '/home/me/zcc' }
];

it('selects a verified default and keeps shared metadata on the original machine', async () => {
  const rows = [sources[0], { ...sources[1], verification: 'matched' }];
  mocks.apiJson.mockResolvedValueOnce({ sources: rows, defaultSourceId: 'original:p1' })
    .mockResolvedValueOnce({ projectId: 'p1', defaultSourceId: 's2' });
  const onSaved = vi.fn();
  const view = render(<ProjectSourcesSettings project={project} onSaved={onSaved} />);
  const picker = await view.findByRole('button', { name: 'Default for new work' });
  choosePicklistValue(picker, 's2');
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  expect(mocks.apiJson).toHaveBeenCalledWith('/projects/p1/sources/default', {
    method: 'POST', body: JSON.stringify({ sourceId: 's2' })
  });
  expect(picker.textContent).toContain('devbox');
  expect(view.getByText('Shared metadata').closest('li')?.textContent).toContain('laptop');
});

it('shows an unavailable default when another client removes the checkout while settings are open', async () => {
  const extra = { ...sources[1], createdAt: 1, verification: 'matched' as const };
  const selected = { ...project, defaultSourceId: extra.id };
  mocks.apiJson.mockResolvedValueOnce({ sources: [sources[0], extra], defaultSourceId: extra.id })
    .mockResolvedValueOnce({ sources: [sources[0]], defaultSourceId: extra.id });
  const view = render(<ProjectSourcesSettings project={{ ...selected, sources: [extra] }} onSaved={vi.fn()} />);
  const picker = await view.findByRole('button', { name: 'Default for new work' });
  expect(picker.textContent).toContain('devbox');
  view.rerender(<ProjectSourcesSettings project={{ ...selected, sources: [] }} onSaved={vi.fn()} />);
  expect((await view.findByRole('alert')).textContent).toContain('Default unavailable');
  expect(view.queryByText(extra.path)).toBeNull();
});

it.each(['offline', 'removed'])('keeps an %s selection blocked until a new choice is confirmed', async state => {
  const rows = state === 'offline' ? [sources[0], { ...sources[1], hostId: 'h3', verification: 'matched' }] : [sources[0]];
  mocks.apiJson.mockResolvedValueOnce({ sources: rows, defaultSourceId: 's2' })
    .mockRejectedValueOnce(new Error('Machine disconnected'));
  const view = render(<ProjectSourcesSettings project={project} onSaved={vi.fn()} />);
  const picker = await view.findByRole('button', { name: 'Default for new work' });
  expect(view.getByRole('alert').textContent).toContain('Default unavailable');
  choosePicklistValue(picker, 'original:p1');
  await view.findByText('Machine disconnected');
  expect(picker.textContent).not.toContain('laptop');
});

it('lists checkouts as rows with the original marked and others removable', async () => {
  mocks.apiJson.mockResolvedValue({ sources });
  const onSaved = vi.fn();
  const view = render(<ProjectSourcesSettings project={project} onSaved={onSaved} />);
  await view.findByText('/Users/me/zcc');
  const rows = view.container.querySelectorAll('.project-checkout-row');
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toContain('laptop');
  expect(rows[0].querySelector('.settings-badge')?.textContent).toBe('Shared metadata');
  expect(rows[0].querySelector('.machine-status-dot--on')).not.toBeNull();
  expect(rows[1].querySelector('.settings-badge')).toBeNull();

  fireEvent.click(view.getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(mocks.apiJson).toHaveBeenCalledWith('/projects/p1/sources/s2', { method: 'DELETE', body: '{}' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
});

it('offers only machines without a checkout and adds a new one', async () => {
  mocks.apiJson.mockResolvedValue({ sources });
  const view = render(<ProjectSourcesSettings project={project} onSaved={vi.fn()} />);
  await view.findByText('/home/me/zcc');
  const select = view.getByRole('button', { name: 'Checkout machine' }) as HTMLButtonElement;
  fireEvent.click(select);
  expect(view.getAllByRole('option').map(option => option.textContent)).toEqual(['Choose a machine', 'old-mac (offline)']);
  const add = view.getByRole('button', { name: 'Add checkout' }) as HTMLButtonElement;
  expect(add.disabled).toBe(true);

  mocks.hosts.push({ id: 'h4', name: 'server', status: 'connected' });
  view.rerender(<ProjectSourcesSettings project={project} onSaved={vi.fn()} />);
  choosePicklistValue(select, 'h4');
  fireEvent.change(view.getByLabelText('Checkout folder'), { target: { value: '/srv/zcc' } });
  expect(add.disabled).toBe(false);
  fireEvent.click(add);
  await waitFor(() => expect(mocks.apiJson).toHaveBeenCalledWith('/projects/p1/sources', {
    method: 'POST', body: JSON.stringify({ hostId: 'h4', path: '/srv/zcc' })
  }));
  mocks.hosts.pop();
});

it('disables the machine picker when every machine already has a checkout', async () => {
  mocks.apiJson.mockResolvedValue({ sources: [...sources, { id: 's3', hostId: 'h3', path: '/x' }] });
  const view = render(<ProjectSourcesSettings project={project} onSaved={vi.fn()} />);
  await view.findByText('/x');
  const select = view.getByRole('button', { name: 'Checkout machine' }) as HTMLButtonElement;
  expect(select.disabled).toBe(true);
  expect(select.textContent).toBe('No other machines');
});

it('surfaces load and mutation errors', async () => {
  mocks.apiJson.mockRejectedValueOnce(new Error('boom'));
  const view = render(<ProjectSourcesSettings project={project} onSaved={vi.fn()} />);
  expect((await view.findByRole('alert')).textContent).toBe('boom');
});

const promptReview = (token: string) => Object.assign(new Error('Review this checkout'), {
  code: 'checkout-review', review: { token, original: 'example.org/team/repo', candidate: null, path: '/canonical/repo' }
});

async function openReview() {
  const onSaved = vi.fn();
  mocks.apiJson.mockResolvedValue({ sources: [sources[0]] }).mockResolvedValueOnce({ sources: [sources[0]] })
    .mockRejectedValueOnce(promptReview('a'.repeat(64)));
  const view = render(<ProjectSourcesSettings project={project} onSaved={onSaved} />);
  await view.findByText('/Users/me/zcc');
  choosePicklistValue(view.getByRole('button', { name: 'Checkout machine' }) as HTMLButtonElement, 'h2');
  fireEvent.change(view.getByLabelText('Checkout folder'), { target: { value: '/link' } });
  fireEvent.click(view.getByRole('button', { name: 'Add checkout' }));
  await view.findByText('/canonical/repo');
  return { view, onSaved };
}

it('requires explicit confirmation again if a checkout changes during review', async () => {
  const { view, onSaved } = await openReview();
  expect(view.getByText('example.org/team/repo')).toBeTruthy();
  expect(view.getByText('No comparable Git origin')).toBeTruthy();
  expect(onSaved).not.toHaveBeenCalled();
  mocks.apiJson.mockRejectedValueOnce(promptReview('b'.repeat(64)));
  fireEvent.click(view.getByText('Confirm checkout'));
  expect((await view.findByRole('alert')).textContent).toContain('changed');
  expect(onSaved).not.toHaveBeenCalled();
  fireEvent.click(view.getByText('Confirm checkout'));
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  expect(mocks.apiJson).toHaveBeenCalledWith('/projects/p1/sources', {
    method: 'POST', body: JSON.stringify({ hostId: 'h2', path: '/link', reviewToken: 'b'.repeat(64) })
  });
  expect(view.queryByText('Confirm checkout')).toBeNull();
});

it.each(['cancel', 'path', 'project'])('discards the pending review on %s', async change => {
  const { view, onSaved } = await openReview();
  if (change === 'cancel') fireEvent.click(view.getByText('Cancel'));
  if (change === 'path') fireEvent.change(view.getByLabelText('Checkout folder'), { target: { value: '/elsewhere' } });
  if (change === 'project') view.rerender(<ProjectSourcesSettings project={{ ...project, id: 'p2' }} onSaved={onSaved} />);
  expect(view.queryByText('Confirm checkout')).toBeNull();
  expect(onSaved).not.toHaveBeenCalled();
});
