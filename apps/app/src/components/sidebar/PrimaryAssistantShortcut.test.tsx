// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ThreadListItem } from '../../thread-store.js';

const data = vi.hoisted(() => ({ threads: [] as ThreadListItem[] }));
vi.mock('../../thread-store.js', () => ({
  useThreads: (selector: (state: { threads: ThreadListItem[] }) => unknown) => selector({ threads: data.threads })
}));

const { PrimaryAssistantShortcut } = await import('./PrimaryAssistantShortcut.js');

function row(id: string, extra: Partial<ThreadListItem> = {}): ThreadListItem {
  return {
    id, projectId: 'p', hostId: 'local', environmentId: null, providerId: 'claude', status: 'idle', title: id,
    createdAt: 1, cwd: null, branchName: null, isWorktree: false, lastReadSeq: 1, maxSeq: 1, ...extra
  };
}

function renderShortcut(path = '/') {
  const bot = { id: 'assistant', name: 'Helper', projectId: 'p', contributorId: 'bots', mainThreadId: 'home', conversationThreadIds: ['home'] };
  return render(<MemoryRouter initialEntries={[path]}><PrimaryAssistantShortcut bot={bot} open={vi.fn()} /></MemoryRouter>);
}

afterEach(() => { cleanup(); data.threads = []; });

describe('PrimaryAssistantShortcut status', () => {
  it('keeps the tagline and no dot while idle', () => {
    data.threads = [row('home')];
    renderShortcut();
    const button = screen.getByRole('button', { name: 'Helper' });
    expect(button.getAttribute('data-status')).toBe('idle');
    expect(screen.getByTestId('primary-assistant-status').textContent).toBe('Your super agent');
    expect(button.querySelector('.primary-assistant-shortcut-dot')).toBeNull();
  });

  it('announces background jobs as working', () => {
    data.threads = [row('home'), row('job', { parentThreadId: 'home', visibility: 'hidden', status: 'active' })];
    renderShortcut();
    const button = screen.getByRole('button', { name: 'Helper', description: 'Working' });
    expect(button.getAttribute('data-status')).toBe('working');
    expect(button.querySelector('.primary-assistant-shortcut-dot')).not.toBeNull();
  });

  it('shows unread replies until the conversation is open', () => {
    data.threads = [row('home', { maxSeq: 4 })];
    renderShortcut();
    expect(screen.getByRole('button', { name: 'Helper', description: 'Unread' })).toBeTruthy();
    cleanup();
    renderShortcut('/threads/home');
    expect(screen.getByTestId('primary-assistant-status').textContent).toBe('Your super agent');
  });
});
