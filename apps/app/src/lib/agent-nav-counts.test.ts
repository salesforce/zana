import { describe, expect, it } from 'vitest';
import type { TerminalSession } from '@zana-ai/zcc-domain/product';
import { agentNavCounts } from './agent-nav-counts.js';

function session(over: Partial<TerminalSession> & Pick<TerminalSession, 'id'>): TerminalSession {
  return {
    title: over.id,
    status: 'running',
    profile: 'claude',
    createdAt: 1,
    ...over
  } as TerminalSession;
}

describe('agentNavCounts', () => {
  it('counts working and blocked agents, ignoring shells', () => {
    expect(agentNavCounts({
      terminals: {
        p1: [
          session({ id: 'a', profile: 'claude' }),
          session({ id: 'b', profile: 'claude' }),
          session({ id: 'sh', profile: 'shell' })
        ]
      },
      agentStateById: { a: 'working', b: 'blocked', sh: 'working' }
    })).toEqual({ active: 2, blocked: 1 });
  });

  it('counts live agent processes before status arrives and while idle', () => {
    expect(agentNavCounts({
      terminals: {
        p1: [
          session({ id: 'unknown', status: 'running' }),
          session({ id: 'idle', status: 'running' }),
          session({ id: 'starting', status: 'starting' }),
          session({ id: 'done', status: 'running' }),
          session({ id: 'exited', status: 'exited' }),
          session({ id: 'sh', profile: 'shell', status: 'running' })
        ]
      },
      agentStateById: { idle: 'idle', done: 'done' }
    })).toEqual({ active: 3, blocked: 0 });
  });

  it('includes pending threads in the Agents badge, matching blocked agents', () => {
    expect(agentNavCounts({
      terminals: { p1: [session({ id: 'a' })] },
      agentStateById: { a: 'working' },
      threads: [
        { projectId: 'p1', status: 'active', hasPendingInteraction: true },
        { projectId: 'p1', status: 'idle', hasPendingPeerReview: true },
        { projectId: 'p1', status: 'active' },
        { projectId: 'p2', status: 'error' },
        { projectId: 'p1', status: 'active', hasPendingInteraction: true, archivedAt: 9 }
      ]
    })).toEqual({ active: 4, blocked: 2 });
  });

  it('counts idle threads with leftover background commands as active', () => {
    expect(agentNavCounts({
      terminals: {},
      agentStateById: {},
      threads: [
        {
          projectId: 'p1',
          status: 'idle',
          activity: { activeBackgroundCommandCount: 1 }
        },
        { projectId: 'p1', status: 'idle' }
      ]
    })).toEqual({ active: 1, blocked: 0 });
  });

  it('does not treat a failed thread as Needs you', () => {
    expect(agentNavCounts({
      terminals: {},
      agentStateById: {},
      threads: [
        { projectId: 'p1', status: 'error' },
        { projectId: 'p1', status: 'error', hasPendingInteraction: true },
        { projectId: 'p1', status: 'active', hasPendingInteraction: true }
      ]
    })).toEqual({ active: 1, blocked: 1 });
  });

  it('does not treat a blocked scheduled or headless agent as Needs you', () => {
    expect(agentNavCounts({
      terminals: {
        p1: [
          session({ id: 'sched', scheduled: true }),
          session({ id: 'hidden', headless: true }),
          session({ id: 'fg' })
        ]
      },
      agentStateById: { sched: 'blocked', hidden: 'blocked', fg: 'blocked' }
    })).toEqual({ active: 3, blocked: 1 });
  });

  it('still counts a blocked scheduled agent as active', () => {
    expect(agentNavCounts({
      terminals: { p1: [session({ id: 'sched', scheduled: true })] },
      agentStateById: { sched: 'blocked' }
    })).toEqual({ active: 1, blocked: 0 });
  });

  it('scopes threads and agents to one project', () => {
    expect(agentNavCounts({
      terminals: {
        p1: [session({ id: 'a' })],
        p2: [session({ id: 'b' })]
      },
      agentStateById: { a: 'blocked', b: 'blocked' },
      threads: [
        { projectId: 'p1', status: 'active', hasPendingInteraction: true },
        { projectId: 'p2', status: 'active', hasPendingInteraction: true }
      ],
      scopeProjectId: 'p1'
    })).toEqual({ active: 2, blocked: 2 });
  });
});
