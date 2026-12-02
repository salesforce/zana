import { describe, expect, it, vi } from 'vitest';
import type { Persona } from '@zana-ai/zcc-domain/product';
import { createNativeToolPolicyHook } from '../runtime/native-tool-policy.js';
import { providerFor } from '@zana-ai/zcc-host-daemon/harness/registry';
import { seatDenyForCall } from '../squad-seat-launch.js';

const persona = (over: Partial<Persona>) => ({ id: 'p', name: 'p', baseProfile: 'codex', ...over }) as Persona;
const seatSession = (over: Record<string, unknown> = {}) => ({
  profile: 'codex', personaId: 'p', cohort: { cohortId: 'c', teamId: 't', teamName: 'T', role: 'worker', slotId: '0:p:0' }, ...over
}) as never;
// The real providers' vocabulary with the gate capability forced on, so these cases hold whichever harness has it.
const gated = ((profile: never) => Object.create(providerFor(profile), {
  squadSeat: { value: { instructions: true, commandDeny: 'gate', executionTools: true, foldPersonaIntoGuidance: false } }
})) as typeof providerFor;
const lookup = (session: unknown, personas: Persona[]) => ({ getSession: () => session as never, personas: () => personas, providerFor: gated });
const run = (l: ReturnType<typeof lookup>, toolName: string, input: Record<string, unknown> = {}) => seatDenyForCall(l, 's1', { toolName, input });

describe('seatDenyForCall', () => {
  it('is null for an unknown session, a non-seat session and an orchestrator-child', () => {
    expect(run(lookup(null, []), 'exec_command')).toBeNull();
    expect(run(lookup(seatSession({ cohort: undefined }), [persona({ deniedTools: ['Bash'] })]), 'exec_command', { cmd: 'ls' })).toBeNull();
    const child = seatSession({ cohort: { cohortId: 'c', teamId: 't', teamName: 'T', role: 'worker', slotId: 'orchestrator-child:1' } });
    expect(run(lookup(child, [persona({ deniedTools: ['Bash'] })]), 'exec_command', { cmd: 'ls' })).toBeNull();
  });

  it('is null on a harness that does not use the gate (native)', () => {
    const l = { ...lookup(seatSession({ profile: 'claude', personaId: 'p' }), [persona({ baseProfile: 'claude', deniedTools: ['Bash'] })]), providerFor };
    expect(run(l, 'Bash', { command: 'ls' })).toBeNull();
  });

  it('denies a matching call and passes a clean one on a gate harness', () => {
    const l = lookup(seatSession({ profile: 'opencode' }), [persona({ baseProfile: 'opencode', deniedTools: ['Bash(git push:*)'] })]);
    expect(run(l, 'bash', { command: 'a && git push' })).toEqual({ reason: 'persona denies Bash(git push:*)' });
    expect(run(l, 'bash', { command: 'git status' })).toBeNull();
  });

  it('judges by the harness the seat runs on, not the persona base profile', () => {
    // A persona whose base profile is claude, placed on an OpenCode seat, still has its denies enforced.
    const l = lookup(seatSession({ profile: 'opencode' }), [persona({ baseProfile: 'claude', deniedTools: ['Bash(git push:*)'] })]);
    expect(run(l, 'bash', { command: 'git push' })).toEqual({ reason: 'persona denies Bash(git push:*)' });
  });

  it('fails closed when the seat persona cannot be resolved, but not when it never had one', () => {
    expect(run(lookup(seatSession(), []), 'exec_command')?.reason).toContain('could not be found');
    expect(run(lookup(seatSession({ personaId: undefined }), []), 'exec_command')).toBeNull();
  });

  it('passes the persona MCP allowlist as context', () => {
    const l = lookup(seatSession({ profile: 'opencode' }), [persona({ baseProfile: 'opencode', deniedTools: ['mcp__extra'], mcpServers: ['extra'] })]);
    expect(run(l, 'extra_do')).not.toBeNull();
  });
});

describe('createNativeToolPolicyHook with seatDeny', () => {
  const body = (toolName: string) => JSON.stringify({ tool_use_id: 't1', tool_name: toolName, tool_input: {} });
  const session = { id: 's1', projectId: 'p1', profile: 'codex', status: 'running' };
  const decider = () => vi.fn(async () => ({ action: 'allow' }));

  it('denies before the plugin policy and never calls onAllowed', async () => {
    const decide = decider();
    const onAllowed = vi.fn();
    const hook = createNativeToolPolicyHook({ getSession: () => session, decider: () => decide, onAllowed, seatDeny: () => ({ reason: 'nope' }) });
    expect(await hook('p1', 's1', body('x'))).toEqual({ decision: 'deny', reason: 'nope' });
    expect(decide).not.toHaveBeenCalled();
    expect(onAllowed).not.toHaveBeenCalled();
  });

  it('is byte-identical to today when seatDeny is absent or returns null', async () => {
    for (const seatDeny of [undefined, () => null]) {
      const decide = decider();
      const onAllowed = vi.fn();
      const hook = createNativeToolPolicyHook({ getSession: () => session, decider: () => decide, onAllowed, ...(seatDeny ? { seatDeny } : {}) });
      expect(await hook('p1', 's1', body('x'))).toEqual({ decision: 'allow', reason: 'allowed' });
      expect(decide).toHaveBeenCalledOnce();
      expect(onAllowed).toHaveBeenCalledOnce();
    }
  });

  it('denies when the seat check throws', async () => {
    const log = vi.fn();
    const hook = createNativeToolPolicyHook({ getSession: () => session, decider: decider, log, seatDeny: () => { throw new Error('boom'); } });
    const reply = await hook('p1', 's1', body('x'));
    expect(reply?.decision).toBe('deny');
    expect(log).toHaveBeenCalled();
  });

  it('does not consult the seat check for a malformed event or unknown session', async () => {
    const seatDeny = vi.fn(() => ({ reason: 'x' }));
    const hook = createNativeToolPolicyHook({ getSession: (id) => (id === 's1' ? session : null), decider, seatDeny });
    expect(await hook('p1', 's1', 'not json')).toBeNull();
    expect(await hook('p1', 'other', body('x'))).toBeNull();
    expect(seatDeny).not.toHaveBeenCalled();
  });
});
