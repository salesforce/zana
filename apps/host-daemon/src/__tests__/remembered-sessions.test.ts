import { describe, expect, it } from 'vitest';
import type { RestoreCapability } from '@zana-ai/zcc-server/services/launch/restore-capability-store';
import {
  capabilityConversationKey,
  isRememberedCapability,
  listKeptTombstones,
  listRememberedTombstones,
  olderKeptSameConversation,
  tombstoneFromCapability
} from '../remembered-sessions.js';

function cap(over: Partial<RestoreCapability> & Pick<RestoreCapability, 'id' | 'request'>): RestoreCapability {
  return {
    createdAt: 10,
    ...over
  };
}

const ctx = {
  liveTmuxIds: new Set<string>(),
  livePtyIds: new Set<string>(),
  knownProjectIds: new Set(['p1'])
};

describe('isRememberedCapability', () => {
  it('keeps a user-opened agent for a known project', () => {
    expect(isRememberedCapability(cap({
      id: 'c1',
      request: { projectId: 'p1', profile: 'pi', cols: 80, rows: 24 },
      sessionId: 's1'
    }), ctx)).toBe(true);
  });

  it('drops scheduled, generic headless, shell, missing project, live pty, and live tmux', () => {
    const base = cap({
      id: 'c1',
      request: { projectId: 'p1', profile: 'claude', cols: 80, rows: 24 },
      sessionId: 's1'
    });
    expect(isRememberedCapability({
      ...base, request: { ...base.request, scheduled: true }
    }, ctx)).toBe(false);
    expect(isRememberedCapability({
      ...base, request: { ...base.request, headless: true }
    }, ctx)).toBe(false);
    expect(isRememberedCapability({
      ...base, request: { ...base.request, profile: 'shell' }
    }, ctx)).toBe(false);
    expect(isRememberedCapability(base, { ...ctx, knownProjectIds: new Set() })).toBe(false);
    expect(isRememberedCapability(base, { ...ctx, livePtyIds: new Set(['s1']) })).toBe(false);
    expect(isRememberedCapability(base, { ...ctx, liveTmuxIds: new Set(['s1']) })).toBe(false);
  });

  it('keeps a headless team worker', () => {
    expect(isRememberedCapability(cap({
      id: 'c1',
      request: {
        projectId: 'p1',
        profile: 'claude',
        cols: 80,
        rows: 24,
        headless: true,
        cohort: { cohortId: 'x', teamId: 't', teamName: 'T', role: 'worker' }
      },
      sessionId: 's1'
    }), ctx)).toBe(true);
  });
});

describe('tombstoneFromCapability', () => {
  it('paints an exited remembered card with restoreCapabilityId', () => {
    const session = tombstoneFromCapability(cap({
      id: 'cap-1',
      sessionId: 'sess-1',
      sessionTitle: 'Review',
      sessionProfile: 'pi',
      request: {
        projectId: 'p1',
        profile: 'pi',
        cols: 80,
        rows: 24,
        cwd: '/tmp/p',
        resumeSessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
      },
      createdAt: 5,
      exitedAt: 9
    }));
    expect(session).toMatchObject({
      id: 'sess-1',
      restoreCapabilityId: 'cap-1',
      title: 'Review',
      profile: 'pi',
      status: 'exited',
      remembered: true,
      finishedAt: 9,
      nativeConversationId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    });
  });

  it('does not invent a native conversation id for mastracode', () => {
    const session = tombstoneFromCapability(cap({
      id: 'cap-m',
      sessionId: 'sess-m',
      sessionProfile: 'mastracode',
      request: {
        projectId: 'p1',
        profile: 'mastracode',
        cols: 80,
        rows: 24,
        cwd: '/tmp/p'
      }
    }));
    expect(session.nativeConversationId).toBeUndefined();
    expect(session.claudeSessionId).toBeUndefined();
    expect(session.profile).toBe('mastracode');
    expect(session.remembered).toBe(true);
  });
});

describe('listRememberedTombstones', () => {
  it('filters then maps', () => {
    const listed = listRememberedTombstones([
      cap({
        id: 'keep',
        sessionId: 's-keep',
        request: { projectId: 'p1', profile: 'grok', cols: 80, rows: 24, cwd: '/tmp' }
      }),
      cap({
        id: 'drop',
        sessionId: 's-drop',
        request: { projectId: 'p1', profile: 'shell', cols: 80, rows: 24 }
      })
    ], ctx);
    expect(listed.map((row) => row.restoreCapabilityId)).toEqual(['keep']);
    expect(listed[0].remembered).toBe(true);
  });
});

describe('kept finished entries (#853)', () => {
  const keptCap = (id: string, over: Partial<RestoreCapability> = {}, request: Partial<RestoreCapability['request']> = {}) =>
    cap({
      id,
      sessionId: `s-${id}`,
      kept: true,
      exitedAt: 100,
      request: { projectId: 'p1', profile: 'claude', cols: 80, rows: 24, resumeSessionId: 'conv-1', ...request },
      ...over
    });

  it('lists only kept, exited, user-visible entries newest first', () => {
    const entries = [
      keptCap('old', { exitedAt: 100 }),
      keptCap('new', { exitedAt: 300 }, { resumeSessionId: 'conv-2' }),
      keptCap('not-kept', { kept: undefined }),
      keptCap('live', { exitedAt: undefined }),
      keptCap('claimed', { followUpExecutionId: 'exec-1' }),
      keptCap('worker', {}, { cohort: { role: 'worker', executionId: 'e', cohortId: 'c' } as never }),
      keptCap('other-project', {}, { projectId: 'nope' }),
      keptCap('shell', {}, { profile: 'shell' })
    ];
    expect(listKeptTombstones(entries, ctx).map((t) => t.restoreCapabilityId)).toEqual(['new', 'old']);
  });

  it('skips an entry whose session is live, and returns exited remembered tombstones', () => {
    const [tombstone] = listKeptTombstones([keptCap('a')], ctx);
    expect(tombstone).toMatchObject({ status: 'exited', remembered: true, finishedAt: 100, id: 's-a' });
    expect(listKeptTombstones([keptCap('a')], { ...ctx, livePtyIds: new Set(['s-a']) })).toEqual([]);
  });

  it('keys a conversation by project and native id; no id means no key', () => {
    expect(capabilityConversationKey(keptCap('a'))).toBe(capabilityConversationKey(keptCap('b')));
    expect(capabilityConversationKey(keptCap('a'))).not.toBe(capabilityConversationKey(keptCap('c', {}, { projectId: 'p2' })));
    expect(capabilityConversationKey(keptCap('a'))).toBe(capabilityConversationKey(keptCap('d', {}, { profile: 'codex-resume' })));
    expect(capabilityConversationKey(keptCap('e', {}, { resumeSessionId: undefined }))).toBeUndefined();
    expect(capabilityConversationKey({ id: 'x', createdAt: 1, request: {} as never })).toBeUndefined();
  });

  it('finds older kept entries of the same conversation only', () => {
    const entries = [
      keptCap('a'),
      keptCap('b'),
      keptCap('unkept', { kept: undefined }),
      keptCap('claimed', { followUpExecutionId: 'x' }),
      keptCap('other-conv', {}, { resumeSessionId: 'conv-9' }),
      keptCap('other-project', {}, { projectId: 'p2' }),
      keptCap('no-id-1', {}, { resumeSessionId: undefined }),
      keptCap('no-id-2', {}, { resumeSessionId: undefined })
    ];
    expect(olderKeptSameConversation(entries, 's-b')).toEqual(['a']);
    expect(olderKeptSameConversation(entries, 's-no-id-1')).toEqual([]);
    expect(olderKeptSameConversation(entries, 'missing')).toEqual([]);
  });
});
