import { describe, expect, it } from 'vitest';
import type { ThreadListItem } from '../../thread-store.js';
import { primaryAssistantStatus } from './primary-assistant-status.js';

function thread(id: string, extra: Partial<ThreadListItem> = {}): ThreadListItem {
  return {
    id, projectId: 'p', hostId: 'local', environmentId: null, providerId: 'claude', status: 'idle', title: id,
    createdAt: 1, cwd: null, branchName: null, isWorktree: false, lastReadSeq: 5, maxSeq: 5, ...extra
  };
}

const home = new Set(['home', 'reply']);

describe('primaryAssistantStatus', () => {
  it('stays idle when every conversation is read and quiet', () => {
    expect(primaryAssistantStatus([thread('home'), thread('reply')], home, null))
      .toEqual({ kind: 'idle', label: 'Your super agent' });
  });

  it('ignores threads that do not belong to the assistant', () => {
    const other = [thread('x', { status: 'active' }), thread('y', { maxSeq: 9 }), thread('z', { parentThreadId: 'x', status: 'active' })];
    expect(primaryAssistantStatus(other, home, null).kind).toBe('idle');
  });

  it('reports unseen replies and counts them', () => {
    expect(primaryAssistantStatus([thread('home', { maxSeq: 7 })], home, null)).toEqual({ kind: 'unread', label: 'Unread' });
    expect(primaryAssistantStatus([thread('home', { maxSeq: 7 }), thread('reply', { maxSeq: 6 })], home, null).label).toBe('2 unread');
  });

  it('does not mark the open conversation unread', () => {
    expect(primaryAssistantStatus([thread('home', { maxSeq: 7 })], home, 'home').kind).toBe('idle');
  });

  it('does not count unread job threads, whose output returns to the conversation', () => {
    expect(primaryAssistantStatus([thread('job', { parentThreadId: 'home', visibility: 'hidden', maxSeq: 9 })], home, null).kind).toBe('idle');
  });

  it('reports the conversation and its background jobs while they work', () => {
    expect(primaryAssistantStatus([thread('home', { status: 'active' })], home, 'home')).toEqual({ kind: 'working', label: 'Working' });
    const jobs = [thread('home', { maxSeq: 9 }), thread('j1', { parentThreadId: 'home', status: 'active' }), thread('j2', { parentThreadId: 'reply', status: 'starting' })];
    expect(primaryAssistantStatus(jobs, home, null)).toEqual({ kind: 'working', label: '2 working' });
  });

  it('puts attention ahead of work', () => {
    const rows = [thread('home', { status: 'active' }), thread('job', { parentThreadId: 'home', hasPendingInteraction: true })];
    expect(primaryAssistantStatus(rows, home, null)).toEqual({ kind: 'attention', label: 'Needs review' });
    expect(primaryAssistantStatus([thread('reply', { status: 'error' })], home, null).kind).toBe('attention');
  });

  it('skips archived threads', () => {
    expect(primaryAssistantStatus([thread('home', { status: 'active', archivedAt: 3 })], home, null).kind).toBe('idle');
  });
});
