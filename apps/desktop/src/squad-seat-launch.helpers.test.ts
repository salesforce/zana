import { describe, expect, it, vi } from 'vitest';
import type { Persona } from '@zana-ai/zcc-domain/product';
import { restoreSpawnOptions, SQUAD_SEAT_MARKER, squadSeatMarkerFor, squadSeatRefusal } from './squad-seat-launch.js';

const persona = (id: string, over: Partial<Persona> = {}) => ({ id, name: id, baseProfile: 'claude', ...over }) as Persona;
const base = (over: Record<string, unknown> = {}) => {
  const revoke = vi.fn();
  return {
    revoke,
    input: {
      transport: 'CLI' as string | undefined,
      expectedSlots: [{ slotId: '0:a:0', personaId: 'a' }],
      personas: [persona('a')],
      profileFor: (id: string) => ((id === 'a' ? 'claude' : id) as never),
      personaName: (id: string) => id.toUpperCase(),
      coordinationMode: 'structured' as string | undefined,
      project: {} as { remote?: unknown },
      platform: 'darwin' as NodeJS.Platform,
      revoke,
      ...over
    }
  };
};

describe('squadSeatRefusal', () => {
  it('returns nothing for a Claude seat and does not revoke', () => {
    const { input, revoke } = base();
    expect(squadSeatRefusal(input as never)).toBeUndefined();
    expect(revoke).not.toHaveBeenCalled();
  });

  it('skips the Modern transport entirely (REQ-14)', () => {
    const { input, revoke } = base({ transport: 'MODERN', profileFor: () => 'cursor' });
    expect(squadSeatRefusal(input as never)).toBeUndefined();
    expect(revoke).not.toHaveBeenCalled();
  });

  it('returns the finished refusal and revokes the request authorizations', () => {
    const { input, revoke } = base({ profileFor: () => 'grok' });
    const refused = squadSeatRefusal(input as never);
    expect(refused).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect(refused?.message).toMatch(/A can't run on .*execution tools/);
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('marks a Codex seat with persona instructions on a remote project as refused, but not locally', () => {
    const personas = [persona('a', { baseProfile: 'codex', appendSystemPrompt: 'role' })];
    const local = base({ personas, profileFor: () => 'codex' });
    expect(squadSeatRefusal(local.input as never)).toBeUndefined();
    const remote = base({ personas, profileFor: () => 'codex', project: { remote: { host: 'h' } } });
    expect(squadSeatRefusal(remote.input as never)?.message).toMatch(/persona instructions on a remote project/);
  });

  it('treats a missing persona as having neither instructions nor denies', () => {
    const { input } = base({ personas: [] });
    expect(squadSeatRefusal(input as never)).toBeUndefined();
  });
});

describe('squadSeatMarkerFor and restoreSpawnOptions', () => {
  const cohort = (slotId: string | undefined) => ({ cohortId: 'c', teamId: 't', teamName: 'T', role: 'worker' as const, slotId });

  it('marks a team cohort seat, including an orchestrator', () => {
    expect(squadSeatMarkerFor({ cohort: cohort('0:a:0') })).toEqual(SQUAD_SEAT_MARKER);
    expect(squadSeatMarkerFor({ cohort: { ...cohort('orchestrator:o'), role: 'orchestrator' } })).toEqual(SQUAD_SEAT_MARKER);
    expect(squadSeatMarkerFor({ cohort: cohort(undefined) })).toEqual(SQUAD_SEAT_MARKER);
  });

  it('does not mark an orchestrator-child or a launch with no cohort', () => {
    expect(squadSeatMarkerFor({ cohort: cohort('orchestrator-child:abc') })).toEqual({});
    expect(squadSeatMarkerFor({})).toEqual({});
  });

  it('adds the marker to existing options, creates options when none, and leaves unmarked options alone', () => {
    expect(restoreSpawnOptions({ preallocatedSessionId: 's' }, { cohort: cohort('0:a:0') })).toEqual({ preallocatedSessionId: 's', squadSeat: true });
    expect(restoreSpawnOptions(undefined, { cohort: cohort('0:a:0') })).toEqual({ squadSeat: true });
    const opts = { preallocatedSessionId: 's' };
    expect(restoreSpawnOptions(opts, {})).toBe(opts);
    expect(restoreSpawnOptions(undefined, {})).toBeUndefined();
  });
});

describe('squadSeatRefusal decision B and D7 (F1, Q3, Q4)', () => {
  it('lets a pre-#675 Codex persona with a Bash deny launch (existing users unaffected)', () => {
    const { input, revoke } = base({
      personas: [persona('a', { baseProfile: 'codex', appendSystemPrompt: 'Review only.', deniedTools: ['Bash(gh:*)'] })],
      profileFor: () => 'codex'
    });
    expect(squadSeatRefusal(input as never)).toBeUndefined();
    expect(revoke).not.toHaveBeenCalled();
  });

  it('refuses a grok seat even when the launch is not durable (D7)', () => {
    const { input } = base({ profileFor: () => 'grok', coordinationMode: 'interactive-team' });
    expect(squadSeatRefusal(input as never)?.message).toMatch(/can't run on/);
  });

  it('counts advisory-only denies as instructions, so a harness that cannot carry them refuses (Q4)', () => {
    const { input } = base({
      personas: [persona('a', { baseProfile: 'pi', deniedTools: ['Bash(/usr/bin/gh:*)'] })],
      profileFor: () => 'pi', coordinationMode: 'interactive-team'
    });
    expect(squadSeatRefusal(input as never)?.message).toMatch(/instructions/);
  });
});

describe('squadSeatRefusal with gate-enforced denies (#804)', () => {
  const denied = (profile: string, deniedTools: string[], over: Record<string, unknown> = {}) =>
    base({ personas: [persona('a', { baseProfile: profile as never, deniedTools })], profileFor: () => profile, ...over });

  it.each(['codex', 'opencode'])('lets a local %s seat with expressible denies launch', (profile) => {
    expect(squadSeatRefusal(denied(profile, ['Bash(git push:*)', 'Write', 'mcp__srv__tool']).input as never)).toBeUndefined();
  });

  it.each([['codex', 'codex'], ['opencode', 'opencode']])('refuses a remote %s seat with denies (no remoteGate)', (profile, label) => {
    const { input, revoke } = denied(profile, ['Bash(git push:*)'], { project: { remote: { host: 'h' } } });
    const refused = squadSeatRefusal(input as never);
    expect(refused?.message).toContain(label);
    expect(refused?.message).toContain('cannot be enforced on a remote project');
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('refuses a deny the gate cannot express, naming the entry', () => {
    const refused = squadSeatRefusal(denied('codex', ['Edit(src/**)']).input as never);
    expect(refused?.message).toContain('"Edit(src/**)"');
    expect(refused?.message).toContain('codex cannot enforce that');
  });

  it('does not turn denies into advisory instructions on a gate harness', () => {
    // Denies alone give a gate harness nothing to carry, so a harness-level instruction gap cannot refuse it.
    expect(squadSeatRefusal(denied('opencode', ['Bash']).input as never)).toBeUndefined();
  });
});

describe('squadSeatRefusal for Cursor seats (#804)', () => {
  const cursor = (profile: string, over: Record<string, unknown> = {}, persona_: Partial<Persona> = {}) =>
    base({ personas: [persona('a', { baseProfile: profile as never, appendSystemPrompt: 'Review only.', deniedTools: ['Bash(git push:*)', 'Write'], ...persona_ })], profileFor: () => profile, ...over });

  it.each([['local', {}], ['remote', { project: { remote: { host: 'h' } } }]])('lets a %s cursor-yolo seat with text and denies launch', (_name, over) => {
    const { input, revoke } = cursor('cursor-yolo', over);
    expect(squadSeatRefusal(input as never)).toBeUndefined();
    expect(revoke).not.toHaveBeenCalled();
  });

  it.each(['cursor', 'cursor-resume'])('refuses a %s seat: only the unrestricted profile can run unattended', (profile) => {
    const { input, revoke } = cursor(profile);
    const refused = squadSeatRefusal(input as never);
    expect(refused?.message).toContain('prompts for every tool call');
    expect(refused?.message).toContain(`(profile ${profile})`);
    expect(refused?.message).toContain('use cursor-yolo instead');
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('refuses a deny the Cursor gate cannot express, locally and remotely', () => {
    for (const over of [{}, { project: { remote: { host: 'h' } } }]) {
      const refused = squadSeatRefusal(cursor('cursor-yolo', over, { deniedTools: ['Edit(src/**)'] }).input as never);
      expect(refused?.message).toContain('"Edit(src/**)"');
    }
  });

  it('refuses a server-scoped MCP deny by quoting the entry, and lists it next to a refused profile in one message', () => {
    const refused = squadSeatRefusal(cursor('cursor-yolo', {}, { deniedTools: ['mcp__github', 'Write'] }).input as never);
    expect(refused?.message).toContain('"mcp__github"');
    expect(refused?.message).not.toContain('"Write"');
    const mixed = squadSeatRefusal(base({
      personas: [persona('a', { baseProfile: 'cursor' as never }), persona('b', { baseProfile: 'cursor-yolo' as never, deniedTools: ['mcp__github'] })],
      profileFor: (id: string) => (id === 'a' ? 'cursor' : 'cursor-yolo'),
      expectedSlots: [{ slotId: 's-a', personaId: 'a', role: 'worker' }, { slotId: 's-b', personaId: 'b', role: 'worker' }]
    } as never).input as never);
    expect(mixed?.message).toContain('use cursor-yolo instead');
    expect(mixed?.message).toContain('"mcp__github"');
  });
});
