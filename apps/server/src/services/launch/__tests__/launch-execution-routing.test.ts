import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { preflightTerminalExecution } from '../execution-routing.js';
import { CursorProvider } from '@zana-ai/zcc-host-daemon/harness/cursor/provider';
import { GrokProvider } from '@zana-ai/zcc-host-daemon/harness/grok/provider';
import { PiProvider } from '@zana-ai/zcc-host-daemon/harness/pi/provider';
import { CodexProvider } from '@zana-ai/zcc-host-daemon/harness/codex/provider';
import { OpenCodeProvider } from '@zana-ai/zcc-host-daemon/harness/opencode/provider';

const config = (executionState?: 'plan' | 'interactive' | 'accept-edits' | 'autonomous'): AppConfig => ({
  version: 1,
  theme: 'dark',
  harnessOpenCodeEnabled: true,
  nativeAgentDiscoveryEnabled: true,
  harnessRouting: executionState ? { schemaVersion: 1, byAdapter: { opencode: { executionState } } } : undefined
} as AppConfig);

describe('production execution routing preflight', () => {
  it('authorizes roles and models using the supplied machine discovery without running a local probe', async () => {
    const provider = new OpenCodeProvider();
    provider.discoverRoleTargets = vi.fn(async () => { throw new Error('wrong machine'); });
    provider.discoverModelTargets = vi.fn(async () => { throw new Error('wrong machine'); });
    const discovery = { roles: vi.fn(async () => [{ id: 'selected-role', label: 'Selected role', scope: ['local' as const] }]), models: vi.fn(async () => ['selected/model']) };
    const services = { consentStore: { reserve: vi.fn() }, installedVersion: vi.fn(async () => '1.18.10'), provider, discovery };
    const base = { config: config(), profile: 'opencode' as const, projectId: 'p', projectPath: '/selected/source', scope: 'local' as const, mode: 'interactive' as const, idempotencyKey: 'selected' };
    for (const selection of [{ roleTargetId: 'selected-role' }, { modelTargetId: 'selected/model' }]) {
      await expect(preflightTerminalExecution({ ...base, harnessRouting: { schemaVersion: 1, byAdapter: { opencode: selection } } }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
    }
    discovery.roles.mockResolvedValueOnce([]);
    await expect(preflightTerminalExecution({ ...base, harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { roleTargetId: 'build' } } } }, services)).resolves.toEqual({ decision: 'blocked', reason: 'role target unavailable' });
    discovery.models.mockRejectedValueOnce(new Error('selected machine offline'));
    await expect(preflightTerminalExecution({ ...base, harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'selected/model' } } } }, services)).rejects.toThrow('selected machine offline');
    expect(provider.discoverRoleTargets).not.toHaveBeenCalled(); expect(provider.discoverModelTargets).not.toHaveBeenCalled();
  });

  it('starts the version and role probes together (max, not sum) and asks only for the picked role', async () => {
    const provider = new OpenCodeProvider();
    const gates: Array<() => void> = [];
    const started: string[] = [];
    const slow = <T,>(name: string, value: T) => vi.fn((..._args: unknown[]) => new Promise<T>(resolve => {
      started.push(name); gates.push(() => resolve(value));
    }));
    const discovery = {
      roles: slow('roles', [{ id: 'build', label: 'build', scope: ['local' as const] }]),
      models: slow('models', ['fixture/model'])
    };
    const installedVersion = slow('version', '1.18.10');
    const run = preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p', projectPath: '/owned/checkout', scope: 'local',
      mode: 'interactive', idempotencyKey: 'concurrent-probes', persona: { id: 'p', name: 'P', modelLevel: 'low' as const },
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { roleTargetId: 'build' } } }
    }, { consentStore: { reserve: vi.fn() }, installedVersion, provider, discovery });
    await vi.waitFor(() => expect(started).toContain('roles'));
    await vi.waitFor(() => expect(started).toContain('version'));
    expect(discovery.roles).toHaveBeenCalledExactlyOnceWith('build');
    gates.splice(0).forEach(done => done());
    await expect(run).resolves.toEqual({ decision: 'allowed', scope: 'local' });
    expect(discovery.roles).toHaveBeenCalledTimes(1);
  });

  it('starts the version probe while a portable-level model probe is still pending', async () => {
    const provider = new OpenCodeProvider();
    let releaseModels!: () => void;
    const discovery = {
      roles: vi.fn(async () => []),
      models: vi.fn(() => new Promise<string[]>(resolve => { releaseModels = () => resolve(['fixture/model']); }))
    };
    const installedVersion = vi.fn(async () => '1.18.10');
    const run = preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p', projectPath: '/owned/checkout', scope: 'local',
      mode: 'interactive', idempotencyKey: 'level-concurrent', persona: { id: 'p', name: 'P', modelLevel: 'low' as const }
    }, { consentStore: { reserve: vi.fn() }, installedVersion, provider, discovery });
    await vi.waitFor(() => expect(discovery.models).toHaveBeenCalledTimes(1));
    expect(installedVersion).toHaveBeenCalledTimes(1);
    releaseModels();
    await run.catch(() => undefined);
    expect(installedVersion).toHaveBeenCalledTimes(1);
  });

  it('passes roleId to the in-process provider and lets a rejected early probe surface exactly once', async () => {
    const provider = new OpenCodeProvider();
    provider.discoverRoleTargets = vi.fn(async () => { throw new Error('role probe exploded'); });
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p', projectPath: '/owned/checkout', scope: 'local',
      mode: 'interactive', idempotencyKey: 'role-probe-rejects',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { roleTargetId: 'build' } } }
    }, { ...deps(), provider })).rejects.toThrow('role probe exploded');
    expect(provider.discoverRoleTargets).toHaveBeenCalledExactlyOnceWith(
      { cwd: '/owned/checkout', config: expect.any(Object), roleId: 'build' }
    );
  });

  it('does not start the early role probe when role discovery is unavailable (no project path)', async () => {
    const provider = new OpenCodeProvider();
    const discovery = { roles: vi.fn(async () => []), models: vi.fn(async () => []) };
    await preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p', scope: 'local',
      mode: 'interactive', idempotencyKey: 'role-probe-unavailable',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { roleTargetId: 'build' } } }
    }, { ...deps(), provider, discovery }).catch(() => undefined);
    expect(discovery.roles).not.toHaveBeenCalled();
  });

  it('does not leave an unhandled rejection when a blocked launch abandons its early probes', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const provider = new OpenCodeProvider();
      provider.discoverRoleTargets = vi.fn(async () => { throw new Error('abandoned role probe'); });
      const decision = await preflightTerminalExecution({
        config: config(), profile: 'opencode', projectId: 'p', projectPath: '/owned/checkout', scope: 'local',
        mode: 'interactive', idempotencyKey: 'abandoned-probe',
        harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { roleTargetId: 'build', providerTargetId: 'x' } } }
      }, { ...deps(), installedVersion: vi.fn(async () => { throw new Error('abandoned version probe'); }), provider }).catch(error => error);
      expect(decision).toBeDefined();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally { process.off('unhandledRejection', unhandled); }
  });

  it('maps an OpenCode portable level through the seeded name rules, not a static table', async () => {
    const provider = new OpenCodeProvider();
    const discovery = { roles: vi.fn(async () => []), models: vi.fn(async () => [
      'fixture-provider/gpt-7-luna', 'fixture-provider/gpt-7-terra', 'fixture-provider/gpt-7-sol'
    ]) };
    const services = { ...deps(), provider, discovery };
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p', projectPath: '/selected/source', scope: 'local',
      mode: 'interactive', idempotencyKey: 'live-level', persona: { id: 'p', name: 'P', modelLevel: 'low' }
    }, services)).resolves.toEqual({
      decision: 'allowed', scope: 'local',
      modelPin: { adapterId: 'opencode', level: 'low', targetId: 'fixture-provider/gpt-7-luna' }
    });
    expect(discovery.models).toHaveBeenCalled();
    expect(provider.adapter.descriptor.targets?.modelLevelMapping?.low).toBeUndefined();
  });
  const deps = () => ({
    consentStore: { reserve: vi.fn(async () => ({ outcome: 'denied' as const })) },
    installedVersion: vi.fn(async () => '1.18.10')
  });

  it.each(['local', 'remote'] as const)('allows ACP Agent default without probing a synthetic model on %s launches', async (scope) => {
    const provider = new OpenCodeProvider();
    const discovery = { roles: vi.fn(async () => []), models: vi.fn(async () => ['fixture-provider/real-model']) };
    const services = { ...deps(), provider, discovery };
    await expect(preflightTerminalExecution({
      config: { ...config(), harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'obsolete/model' } } } },
      profile: 'opencode', projectId: 'p', projectPath: '/selected/source', scope,
      mode: 'interactive', idempotencyKey: `agent-default-${scope}`,
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'acp-default' } } }
    }, services)).resolves.toEqual({ decision: 'allowed', scope });
    expect(discovery.models).not.toHaveBeenCalled();
    expect(services.installedVersion).not.toHaveBeenCalled();
  });

  it('still validates native roles when ACP Agent default is selected', async () => {
    const services = { ...deps(), discovery: { roles: vi.fn(async () => []), models: vi.fn(async () => []) } };
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p', projectPath: '/remote', scope: 'remote',
      mode: 'interactive', idempotencyKey: 'agent-default-missing-role',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'acp-default', roleTargetId: 'missing-role' } } }
    }, services)).resolves.toEqual({ decision: 'blocked', reason: 'role target unavailable' });
    expect(services.discovery.roles).toHaveBeenCalledOnce();
    expect(services.discovery.models).not.toHaveBeenCalled();
  });

  it('preserves native behavior when no structured execution target wins', async () => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', scope: 'local', mode: 'interactive', idempotencyKey: 'one'
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
    expect(services.installedVersion).not.toHaveBeenCalled();
  });

  it('auto-activates structured OpenCode routing when the enable flag is unset', async () => {
    const services = deps();
    const unset = { version: 1, theme: 'dark' } as AppConfig;
    await expect(preflightTerminalExecution({
      config: unset, profile: 'opencode', projectId: 'p1', scope: 'local', mode: 'interactive',
      idempotencyKey: 'auto-on', harnessRouting: {
        schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'fixture-provider/gpt-6.1-sol' } }
      }
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it('blocks structured OpenCode routing when the operator explicitly hid the harness', async () => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: { ...config(), harnessOpenCodeEnabled: false }, profile: 'opencode', projectId: 'p1',
      scope: 'local', mode: 'interactive', idempotencyKey: 'hidden',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'fixture-provider/gpt-6.1-sol' } } }
    }, services)).resolves.toEqual({ decision: 'blocked', reason: 'selected harness is disabled' });
  });
  it('uses remote enablement and version without borrowing the coordinator installation', async () => {
    const services = { ...deps(), discovery: { roles: vi.fn(async () => []), models: vi.fn(async () => ['remote/model']) } };
    const input = { config: { ...config(), harnessOpenCodeEnabled: false }, profile: 'opencode' as const, projectId: 'p1',
      projectPath: '/remote', scope: 'remote' as const, mode: 'interactive' as const, idempotencyKey: 'remote-enabled',
      harnessRouting: { schemaVersion: 1 as const, byAdapter: { opencode: { modelTargetId: 'remote/model' } } } };
    await expect(preflightTerminalExecution(input, services)).resolves.toEqual({ decision: 'allowed', scope: 'remote' });
    services.installedVersion.mockResolvedValueOnce(undefined as never);
    await expect(preflightTerminalExecution(input, services)).resolves.toEqual({ decision: 'blocked', reason: 'selected harness is unavailable or has no verifiable version' });
  });

  it('allows approved exact OpenCode Plan routing', async () => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: config('plan'), profile: 'opencode', projectId: 'p1', scope: 'local', mode: 'interactive', idempotencyKey: 'one'
    }, services)).resolves.toMatchObject({ decision: 'allowed', scope: 'local', evidenceDigest: expect.any(String) });
    expect(services.consentStore.reserve).not.toHaveBeenCalled();
  });

  it('allows approved Persona facet and model target evidence', async () => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', scope: 'local', mode: 'interactive',
      idempotencyKey: 'facet', persona: { id: 'p', name: 'P', initialPrompt: 'start' }
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', scope: 'local', mode: 'interactive',
      idempotencyKey: 'model', harnessRouting: {
        schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'fixture-provider/gpt-6.1-sol' } }
      }
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  describe('persona MCP allowlist is advisory (plan D7)', () => {
    const noMcp = { id: 'p', name: 'P' };
    const cases = [
      ['cursor', () => new CursorProvider()], ['grok', () => new GrokProvider()], ['pi', () => new PiProvider()],
      ['codex', () => new CodexProvider()], ['opencode', () => new OpenCodeProvider()]
    ] as const;
    const values = [['unset', undefined], ['empty', []], ['listed', ['zcc-inbox', 'github']]] as const;
    for (const [profile, make] of cases) {
      for (const scope of ['local', 'remote'] as const) {
        it.each(values)(`never blocks ${profile} ${scope} with %s allowlist and matches a persona without the field`, async (key, mcpServers) => {
          const input = { config: config(), profile, projectId: 'p1', scope, mode: 'interactive' as const };
          const services = { ...deps(), provider: make() };
          const withList = await preflightTerminalExecution({
            ...input, idempotencyKey: key, persona: { ...noMcp, ...(mcpServers ? { mcpServers: [...mcpServers] } : {}) }
          }, services);
          const without = await preflightTerminalExecution({ ...input, idempotencyKey: `${key}-base`, persona: noMcp }, { ...deps(), provider: make() });
          expect(withList).toEqual(without);
          expect(withList).not.toMatchObject({ decision: 'blocked' });
        });
      }
    }

    it('keeps other facets blocking on a harness lacking them, even alongside an allowlist', async () => {
      const persona = { ...noMcp, mcpServers: ['github'], allowedTools: ['Read'] };
      const blocked = await preflightTerminalExecution({
        config: config(), profile: 'cursor', projectId: 'p1', scope: 'local', mode: 'interactive', idempotencyKey: 'tools', persona
      }, { ...deps(), provider: new CursorProvider() });
      const baseline = await preflightTerminalExecution({
        config: config(), profile: 'cursor', projectId: 'p1', scope: 'local', mode: 'interactive', idempotencyKey: 'tools-base',
        persona: { ...noMcp, allowedTools: ['Read'] }
      }, { ...deps(), provider: new CursorProvider() });
      expect(blocked).toEqual(baseline);
      expect(blocked).toMatchObject({ decision: 'blocked', reason: expect.stringContaining('tool-allowlist') });
    });

    it('keeps a context-directories persona blocking on a harness lacking it', async () => {
      const services = { ...deps(), provider: new CursorProvider() };
      const input = { config: config(), profile: 'cursor' as const, projectId: 'p1', scope: 'local' as const, mode: 'interactive' as const };
      const withDirs = await preflightTerminalExecution({ ...input, idempotencyKey: 'dirs', persona: { ...noMcp, addDirs: ['/extra'] } }, services);
      const without = await preflightTerminalExecution({ ...input, idempotencyKey: 'dirs-none', persona: { ...noMcp, addDirs: [] } }, services);
      expect(withDirs).toMatchObject({ decision: 'blocked', reason: expect.stringContaining('context-directories') });
      expect(without).not.toMatchObject({ reason: expect.stringContaining('context-directories') });
    });

    it('keeps a skills-only persona decision unchanged', async () => {
      const services = { ...deps(), provider: new CursorProvider() };
      const input = { config: config(), profile: 'cursor' as const, projectId: 'p1', scope: 'local' as const, mode: 'interactive' as const };
      const a = await preflightTerminalExecution({ ...input, idempotencyKey: 's1', persona: { ...noMcp, skills: ['x'] } }, services);
      const b = await preflightTerminalExecution({ ...input, idempotencyKey: 's2', persona: noMcp }, services);
      expect(a).toEqual(b);
    });
  });

  it('preserves legacy Team persona facets without weakening explicit routing evidence', async () => {
    const services = deps();
    const persona = { id: 'p', name: 'P', initialPrompt: 'start', appendSystemPrompt: 'existing instructions' };
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', scope: 'local', mode: 'headless',
      idempotencyKey: 'legacy-team', persona, legacyPersonaFacetCompatibility: true
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });

    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', scope: 'local', mode: 'headless',
      idempotencyKey: 'legacy-team-explicit', persona, legacyPersonaFacetCompatibility: true,
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { executionState: 'plan' } } }
    }, services)).resolves.toMatchObject({ decision: 'allowed', scope: 'local', evidenceDigest: expect.any(String) });
  });

  it('allows an explicit native target with approved evidence', async () => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: config(),
      profile: 'opencode',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'one',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { executionTargetId: 'opencode.execution.plan' } } }
    }, services)).resolves.toMatchObject({ decision: 'allowed', scope: 'local', evidenceDigest: expect.any(String) });
  });

  it('uses main-derived remote scope for OpenCode execution authorization', async () => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', scope: 'remote',
      mode: 'interactive', idempotencyKey: 'one',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { executionTargetId: 'opencode.execution.plan' } } }
    }, services)).resolves.toMatchObject({ decision: 'allowed', scope: 'remote', evidenceDigest: expect.any(String) });
  });

  it('allows an approved OpenCode model target on remote launches', async () => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', scope: 'remote',
      mode: 'interactive', idempotencyKey: 'remote-model',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'fixture-provider/gpt-6.1-sol' } } }
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'remote' });
  });

  it('blocks competing OpenCode native role and execution selectors', async () => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', projectPath: '/tmp/p1', scope: 'local',
      mode: 'interactive', idempotencyKey: 'role-execution',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { roleTargetId: 'build', executionState: 'plan' } } }
    }, services)).resolves.toEqual({
      decision: 'blocked',
      reason: 'OpenCode native role and execution state require one compatible role policy; clear one selection'
    });
  });

  it('allows an OpenCode native role with the unrestricted yolo profile', async () => {
    const services = deps();
    const provider = new OpenCodeProvider();
    provider.discoverAgentDescriptors = vi.fn(async () => ({ status: 'success' as const, descriptors: [
      { id: 'build', label: 'build', mode: 'primary' as const, hidden: false, directLaunchAllowed: true }
    ] }));
    await expect(preflightTerminalExecution({
      config: config(),
      profile: 'opencode-yolo',
      projectId: 'p1',
      projectPath: '/tmp/p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'yolo-role',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { roleTargetId: 'build' } } }
    }, { ...services, provider })).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it.each(['local', 'remote'] as const)('validates the native role while ignoring its unused inherited tier on %s', async scope => {
    const provider = new OpenCodeProvider();
    const discovery = {
      roles: vi.fn(async () => [{ id: 'reviewer', label: 'Reviewer', scope: ['local' as const, 'remote' as const] }]),
      models: vi.fn(async () => ['fixture/model'])
    };
    const input = { config: config(), profile: 'opencode' as const, projectId: 'p', projectPath: '/owned/checkout',
      persona: { id: 'p', name: 'P', modelLevel: 'low' as const }, scope, mode: 'interactive' as const,
      idempotencyKey: `native-role-tier-${scope}`,
      harnessRouting: { schemaVersion: 1 as const, byAdapter: { opencode: { roleTargetId: 'reviewer' } } } };
    await expect(preflightTerminalExecution(input, { ...deps(), provider, discovery }))
      .resolves.toEqual({ decision: 'allowed', scope });
    expect(discovery.roles).toHaveBeenCalledTimes(1); expect(discovery.models).not.toHaveBeenCalled();
    discovery.roles.mockResolvedValueOnce([]);
    await expect(preflightTerminalExecution(input, { ...deps(), provider, discovery }))
      .resolves.toEqual({ decision: 'blocked', reason: 'role target unavailable' });
  });

  it('uses fresh authoritative direct-role discovery and rejects a subagent sharing a static id', async () => {
    const services = deps();
    const provider = new OpenCodeProvider();
    provider.discoverAgentDescriptors = vi.fn(async () => ({ status: 'success' as const, descriptors: [
      { id: 'build', label: 'build', mode: 'subagent' as const, hidden: false, directLaunchAllowed: false }
    ] }));
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', projectPath: '/tmp/p1', scope: 'local',
      mode: 'interactive', idempotencyKey: 'subagent-static-collision',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { roleTargetId: 'build' } } }
    }, { ...services, provider })).resolves.toEqual({ decision: 'blocked', reason: 'role target unavailable' });
    expect(provider.discoverAgentDescriptors).toHaveBeenCalledWith(
      { cwd: '/tmp/p1', config: expect.any(Object), roleId: 'build' }
    );
  });

  it('allows a freshly discovered direct OpenCode agent above the reviewed evidence floor', async () => {
    const services = deps();
    const provider = new OpenCodeProvider();
    provider.discoverAgentDescriptors = vi.fn(async () => ({ status: 'success' as const, descriptors: [
      { id: 'custom-reviewer', label: 'custom-reviewer', mode: 'primary' as const, hidden: false, directLaunchAllowed: true }
    ] }));
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', projectPath: '/tmp/p1', scope: 'local',
      mode: 'interactive', idempotencyKey: 'dynamic-direct-agent',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { roleTargetId: 'custom-reviewer' } } }
    }, { ...services, provider })).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it('allows a discovered OpenCode role on Remote host (ssh -t) launches', async () => {
    const services = deps();
    const provider = new OpenCodeProvider();
    provider.discoverAgentDescriptors = vi.fn(async () => ({ status: 'success' as const, descriptors: [
      { id: 'general', label: 'general', mode: 'primary' as const, hidden: false, directLaunchAllowed: true }
    ] }));
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', projectPath: '/tmp/p1', scope: 'remote',
      mode: 'interactive', idempotencyKey: 'dynamic-direct-agent-remote',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { roleTargetId: 'general' } } }
    }, { ...services, provider })).resolves.toEqual({ decision: 'allowed', scope: 'remote' });
  });

  it.each([
    ['build', { decision: 'allowed', scope: 'local' }],
    ['custom-reviewer', { decision: 'blocked', reason: 'role target unavailable' }]
  ] as const)('falls back to static roles but rejects unavailable %s when authoritative OpenCode role discovery fails', async (roleTargetId, expected) => {
    const services = deps();
    const provider = new OpenCodeProvider();
    provider.discoverAgentDescriptors = vi.fn(async () => ({ status: 'failure' as const }));
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', projectPath: '/tmp/p1', scope: 'local',
      mode: 'interactive', idempotencyKey: `failed-discovery-${roleTargetId}`,
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { roleTargetId } } }
    }, { ...services, provider })).resolves.toEqual(expected);
  });

  it('allows a live Codex model/list id after catalog overlay stamps evidence', async () => {
    const services = deps();
    services.installedVersion = vi.fn(async () => '0.140.0');
    const provider = new CodexProvider();
    provider.setDiscoveredModels([
      { id: 'gpt-5.5', label: 'GPT-5.5', scope: ['local'] }
    ]);
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark', harnessCodexEnabled: true } as AppConfig,
      profile: 'codex',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'codex-live-model',
      harnessRouting: { schemaVersion: 1, byAdapter: { codex: { modelTargetId: 'gpt-5.5' } } }
    }, { ...services, provider })).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it('allows a live Cursor --list-models id after catalog overlay stamps evidence', async () => {
    const services = deps();
    services.installedVersion = vi.fn(async () => '2026.08.15');
    const provider = new CursorProvider();
    provider.setDiscoveredModels([
      { id: 'auto', label: 'Auto', scope: ['local'] }
    ]);
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark', harnessCursorEnabled: true } as AppConfig,
      profile: 'cursor',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'cursor-live-model',
      harnessRouting: { schemaVersion: 1, byAdapter: { cursor: { modelTargetId: 'auto' } } }
    }, { ...services, provider })).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it('allows a Codex thread-catalog id without waiting for model/list overlay', async () => {
    const services = deps();
    services.installedVersion = vi.fn(async () => '0.140.0');
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark', harnessCodexEnabled: true } as AppConfig,
      profile: 'codex',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'codex-thread-model',
      harnessRouting: { schemaVersion: 1, byAdapter: { codex: { modelTargetId: 'gpt-5.5' } } }
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it('allows a Cursor thread-catalog id without waiting for --list-models overlay', async () => {
    const services = deps();
    services.installedVersion = vi.fn(async () => '2026.08.15');
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark', harnessCursorEnabled: true } as AppConfig,
      profile: 'cursor',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'cursor-thread-model',
      harnessRouting: { schemaVersion: 1, byAdapter: { cursor: { modelTargetId: 'default' } } }
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark', harnessCursorEnabled: true } as AppConfig,
      profile: 'cursor',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'cursor-thread-grok',
      harnessRouting: { schemaVersion: 1, byAdapter: { cursor: { modelTargetId: 'grok-4.6' } } }
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it('blocks a Cursor model target on Remote host launches and allows it on local scope', async () => {
    const services = deps();
    services.installedVersion = vi.fn(async () => '2026.08.15');
    const provider = new CursorProvider();
    provider.setDiscoveredModels([
      { id: 'auto', label: 'Auto', scope: ['local'] }
    ]);
    const routing = { schemaVersion: 1 as const, byAdapter: { cursor: { modelTargetId: 'auto' } } };
    const base = {
      config: { version: 1, theme: 'dark', harnessCursorEnabled: true } as AppConfig,
      profile: 'cursor' as const,
      projectId: 'p1',
      mode: 'interactive' as const,
      harnessRouting: routing
    };
    await expect(preflightTerminalExecution({
      ...base, scope: 'remote', idempotencyKey: 'cursor-remote-host'
    }, { ...services, provider })).resolves.toEqual({
      decision: 'blocked',
      reason: 'Cursor model target is unavailable for remote launches.'
    });
    await expect(preflightTerminalExecution({
      ...base, scope: 'local', idempotencyKey: 'cursor-remote-tools'
    }, { ...services, provider })).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it('allows a live-listed Pi model when the static adapter catalog is empty', async () => {
    const services = deps();
    services.installedVersion = vi.fn(async () => '0.52.12');
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark', harnessPiEnabled: true } as AppConfig,
      profile: 'pi',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'pi-live-model',
      harnessRouting: { schemaVersion: 1, byAdapter: { pi: { modelTargetId: 'openai/gpt-5.2' } } }
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it('delegates an explicit OpenCode model to the CLI when no live probe is possible', async () => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: config(),
      profile: 'opencode',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'unknown-catalog-model',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'openai/gpt-5.2' } } }
    }, services)).resolves.toEqual({
      decision: 'allowed', scope: 'local'
    });
  });

  it('allows an explicit OpenCode model listed in the live inventory', async () => {
    const services = deps();
    const provider = new OpenCodeProvider();
    provider.discoverModelTargets = vi.fn(async () => ['fixture-provider/gpt-6.0-nova-1M', 'fixture-provider/grok-5']);
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', projectPath: '/tmp/p1', scope: 'local',
      mode: 'interactive', idempotencyKey: 'drift-forward',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'fixture-provider/gpt-6.0-nova-1M' } } }
    }, { ...services, provider })).resolves.toEqual({ decision: 'allowed', scope: 'local' });
    expect(provider.discoverModelTargets).toHaveBeenCalledWith({ cwd: '/tmp/p1', config: expect.any(Object) });
  });

  it.each(['local', 'remote'] as const)('checks exact live membership for an explicit provider/model pair on %s', async scope => {
    const provider = new OpenCodeProvider();
    const discovery = { roles: vi.fn(async () => []), models: vi.fn(async () => ['new-install-provider/model-v2']) };
    const input = { config: config(), profile: 'opencode' as const, projectId: 'p', projectPath: '/owned/project',
      scope, mode: 'interactive' as const, idempotencyKey: `provider-model-${scope}`,
      harnessRouting: { schemaVersion: 1 as const, byAdapter: { opencode: {
        providerTargetId: 'new-install-provider', modelTargetId: 'new-install-provider/model-v2'
      } } } };
    await expect(preflightTerminalExecution(input, { ...deps(), provider, discovery }))
      .resolves.toEqual({ decision: 'allowed', scope });
    expect(discovery.models).toHaveBeenCalledTimes(1);
    discovery.models.mockResolvedValueOnce(['new-install-provider/different-model']);
    await expect(preflightTerminalExecution(input, { ...deps(), provider, discovery }))
      .resolves.toEqual({ decision: 'blocked', reason: 'model target unavailable' });
  });

  it.each([
    { providerTargetId: 'new-install-provider' },
    { providerTargetId: 'different-provider', modelTargetId: 'new-install-provider/model-v2' },
    { providerTargetId: 'new-install-provider', modelTargetId: 'bad model' }
  ])('blocks invalid provider/model intent before probing (%j)', async intent => {
    const discovery = { roles: vi.fn(async () => []), models: vi.fn(async () => ['new-install-provider/model-v2']) };
    const decision = await preflightTerminalExecution({ config: config(), profile: 'opencode', projectId: 'p',
      projectPath: '/owned/project', scope: 'local', mode: 'interactive', idempotencyKey: 'invalid-provider-model',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: intent } }
    }, { ...deps(), provider: new OpenCodeProvider(), discovery });
    expect(decision.decision).toBe('blocked');
    expect(discovery.models).not.toHaveBeenCalled();
  });

  it('blocks an explicit OpenCode model absent from the available live inventory', async () => {
    const services = deps();
    const provider = new OpenCodeProvider();
    provider.discoverModelTargets = vi.fn(async () => ['fixture-provider/grok-4.6']);
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', projectPath: '/tmp/p1', scope: 'local',
      mode: 'interactive', idempotencyKey: 'drift-gone',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'fixture-provider/gpt-6.1-sol' } } }
    }, { ...services, provider })).resolves.toEqual({ decision: 'blocked', reason: 'model target unavailable' });
  });

  it('does not classify an explicit model as retired when the live probe is unavailable', async () => {
    const provider = new OpenCodeProvider();
    provider.discoverModelTargets = vi.fn(async () => undefined);
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', projectPath: '/tmp/p1', scope: 'local',
      mode: 'interactive', idempotencyKey: 'retired-model',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'fixture-provider/gpt-5.6-sol-1M' } } }
    }, { ...deps(), provider })).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it('preserves an explicit model when the live probe is unavailable', async () => {
    const services = deps();
    const provider = new OpenCodeProvider();
    provider.discoverModelTargets = vi.fn(async () => undefined);
    await expect(preflightTerminalExecution({
      config: config(), profile: 'opencode', projectId: 'p1', projectPath: '/tmp/p1', scope: 'local',
      mode: 'interactive', idempotencyKey: 'probe-unavailable',
      harnessRouting: { schemaVersion: 1, byAdapter: { opencode: { modelTargetId: 'fixture-provider/gpt-6.1-sol' } } }
    }, { ...services, provider })).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it('allows launching an unrestricted (yolo) profile without a per-tab execution target', async () => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: config(), profile: 'claude-yolo', projectId: 'p1', scope: 'local',
      mode: 'interactive', idempotencyKey: 'yolo'
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
    expect(services.installedVersion).not.toHaveBeenCalled();
  });

  it('allows a thread-catalog Claude model id absent from the 4-alias snapshot', async () => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark' } as AppConfig,
      profile: 'claude',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'claude-thread-model',
      harnessRouting: { schemaVersion: 1, byAdapter: { claude: { modelTargetId: 'claude-opus-5[1m]' } } }
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark' } as AppConfig,
      profile: 'claude',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'claude-sonnet-5',
      harnessRouting: { schemaVersion: 1, byAdapter: { claude: { modelTargetId: 'claude-sonnet-5' } } }
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
  });

  it.each(['claude', 'cursor', 'codex', 'grok', 'mastracode'] as const)('allows default CLI Agent (Agent mode) for %s without structured routing', async (profile) => {
    const services = deps();
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark' } as AppConfig,
      profile,
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: `cli-agent-${profile}`
    }, services)).resolves.toEqual({ decision: 'allowed', scope: 'local' });
    expect(services.installedVersion).not.toHaveBeenCalled();
  });

  it.each([
    ['claude', '2.1.220', { claude: { executionState: 'plan' as const } }],
    ['cursor', '2026.01.23', { cursor: { executionState: 'plan' as const } }],
    ['codex', '0.140.0', { codex: { executionState: 'plan' as const } }]
  ] as const)('allows CLI Agent Plan routing for %s without blocking', async (profile, version, byAdapter) => {
    const services = {
      consentStore: { reserve: vi.fn(async () => ({ outcome: 'denied' as const })) },
      installedVersion: vi.fn(async () => version)
    };
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark' } as AppConfig,
      profile,
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: `cli-plan-${profile}`,
      harnessRouting: { schemaVersion: 1, byAdapter }
    }, services)).resolves.toMatchObject({ decision: 'allowed', scope: 'local' });
  });

  it('allows CLI Agent Edits routing for Cursor without --force or consent', async () => {
    const services = {
      consentStore: { reserve: vi.fn(async () => ({ outcome: 'denied' as const })) },
      installedVersion: vi.fn(async () => '2026.01.23')
    };
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark' } as AppConfig,
      profile: 'cursor',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'cli-edits-cursor',
      harnessRouting: { schemaVersion: 1, byAdapter: { cursor: { executionState: 'accept-edits' } } }
    }, services)).resolves.toMatchObject({ decision: 'allowed', scope: 'local' });
    expect(services.consentStore.reserve).not.toHaveBeenCalled();
  });

  it('allows CLI Agent Edits for Mastra Code when --help has no semver', async () => {
    const services = {
      consentStore: { reserve: vi.fn(async () => ({ outcome: 'denied' as const })) },
      installedVersion: vi.fn(async () => 'Usage: mastracode --prompt <text> [options]\n--help, -h')
    };
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark' } as AppConfig,
      profile: 'mastracode',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'cli-edits-mastracode-help',
      harnessRouting: { schemaVersion: 1, byAdapter: { mastracode: { executionState: 'accept-edits' } } }
    }, services)).resolves.toMatchObject({ decision: 'allowed', scope: 'local' });
  });

  it('allows CLI Agent Edits routing for Grok as the native TUI', async () => {
    const services = {
      consentStore: { reserve: vi.fn(async () => ({ outcome: 'denied' as const })) },
      installedVersion: vi.fn(async () => '1.0.24')
    };
    await expect(preflightTerminalExecution({
      config: { version: 1, theme: 'dark' } as AppConfig,
      profile: 'grok',
      projectId: 'p1',
      scope: 'local',
      mode: 'interactive',
      idempotencyKey: 'cli-edits-grok',
      harnessRouting: { schemaVersion: 1, byAdapter: { grok: { executionState: 'accept-edits' } } }
    }, services)).resolves.toMatchObject({ decision: 'allowed', scope: 'local' });
    expect(services.consentStore.reserve).not.toHaveBeenCalled();
  });

  describe('portable model level on a Cursor binary that is Grok Build', () => {
    const levelInput = (level: 'low' | 'medium' | 'high') => ({
      config: { version: 1, theme: 'dark', harnessCursorEnabled: true } as AppConfig,
      profile: 'cursor' as const, projectId: 'p1', scope: 'local' as const, mode: 'interactive' as const,
      idempotencyKey: `cursor-level-${level}`, persona: { id: 'p', name: 'P', modelLevel: level }
    });

    it.each(['low', 'medium', 'high'] as const)('runs level %s on the engine default instead of denying a static Cursor id', async (level) => {
      const services = deps();
      services.installedVersion = vi.fn(async () => 'grok-engine:2.0.21');
      const decision = await preflightTerminalExecution(levelInput(level), { ...services, provider: new CursorProvider() });
      expect(decision).toEqual({ decision: 'allowed', scope: 'local' });
      expect(decision).not.toHaveProperty('modelPin');
    });

    it('keeps the legacy Cursor level mapping byte-identical (pins the static id)', async () => {
      const services = deps();
      services.installedVersion = vi.fn(async () => '2026.08.15');
      await expect(preflightTerminalExecution(levelInput('medium'), { ...services, provider: new CursorProvider() }))
        .resolves.toMatchObject({ decision: 'allowed', modelPin: { adapterId: 'cursor', level: 'medium', targetId: 'gpt-5.6-terra-medium' } });
    });

    it('pins a level to a live-listed Grok model whose id carries the tier', async () => {
      const services = deps();
      services.installedVersion = vi.fn(async () => 'grok-engine:2.0.21');
      const provider = new CursorProvider();
      provider.setDiscoveredModels([{ id: 'grok-build-high', label: 'Grok Build High', scope: ['local'] }]);
      await expect(preflightTerminalExecution(levelInput('high'), { ...services, provider }))
        .resolves.toMatchObject({ decision: 'allowed', modelPin: { adapterId: 'cursor', level: 'high', targetId: 'grok-build-high' } });
    });

    const explicitInput = (modelTargetId: string) => ({
      ...levelInput('medium'), persona: undefined,
      harnessRouting: { schemaVersion: 1 as const, byAdapter: { cursor: { modelTargetId } } }
    });
    const grokDeps = (models: readonly string[] | undefined | Error) => {
      const services = deps();
      services.installedVersion = vi.fn(async () => 'grok-engine:2.0.21');
      const discovery = { roles: vi.fn(async () => []), models: vi.fn(async () => { if (models instanceof Error) throw models; return models; }) };
      return { ...services, discovery, provider: new CursorProvider() };
    };

    it.each(['claude-opus-5-high', 'gpt-5.6-terra-medium', 'cursor-grok-4.6-high'])('refuses explicit static id %s with the shared wording', async (id) => {
      await expect(preflightTerminalExecution(explicitInput(id), grokDeps(['grok-build-high']))).resolves.toEqual({
        decision: 'blocked',
        reason: `Grok Build 2.0.21 does not offer model ${id}; available: auto, default, grok-build-high. `
          + "Pick one of those, or choose a level (low, medium, high) to launch on Grok Build's default model."
      });
    });

    it('does not refuse the sentinels or a live-listed id on that ground', async () => {
      for (const id of ['default', 'grok-build-high']) {
        const decision = await preflightTerminalExecution(explicitInput(id), grokDeps(['grok-build-high']));
        expect(JSON.stringify(decision)).not.toContain('does not offer model');
      }
    });

    it('keeps the evidence gate when the engine listing is unavailable or fails (probe-failed behaviour)', async () => {
      for (const models of [undefined, [] as string[], new Error('host offline')]) {
        const decision = await preflightTerminalExecution(explicitInput('claude-opus-5-high'), grokDeps(models));
        expect(JSON.stringify(decision)).not.toContain('does not offer model');
      }
    });

    it('reads the listing in process when no host discovery is supplied', async () => {
      const provider = new CursorProvider();
      vi.spyOn(provider, 'discoverEngineModelTargets').mockResolvedValue(['grok-build-high']);
      const services = deps();
      services.installedVersion = vi.fn(async () => 'grok-engine:2.0.21');
      await expect(preflightTerminalExecution({ ...explicitInput('claude-opus-5-high'), projectPath: '/repo' }, { ...services, provider }))
        .resolves.toMatchObject({ decision: 'blocked', reason: expect.stringContaining('does not offer model claude-opus-5-high') });
      expect(provider.discoverEngineModelTargets).toHaveBeenCalledWith({ cwd: '/repo', config: expect.anything() });
      // No project path: nothing to list in, so the pre-engine behaviour stands.
      await expect(preflightTerminalExecution(explicitInput('claude-opus-5-high'), { ...services, provider }))
        .resolves.not.toMatchObject({ reason: expect.stringContaining('does not offer model') });
    });

    it('leaves an explicit static id on legacy Cursor to the existing gates', async () => {
      const services = deps();
      services.installedVersion = vi.fn(async () => '2026.08.15');
      const discovery = { roles: vi.fn(async () => []), models: vi.fn(async () => ['grok-build-high']) };
      const decision = await preflightTerminalExecution(explicitInput('claude-opus-5-high'), { ...services, discovery, provider: new CursorProvider() });
      expect(JSON.stringify(decision)).not.toContain('does not offer model');
      expect(discovery.models).not.toHaveBeenCalled();
    });

    describe('with the shared Cursor inventory already filled by a Grok --list-models refresh', () => {
      // `registration.refreshCatalog` lands the binary's listing on the shared provider via `setDiscoveredModels`.
      const filled = () => {
        const provider = new CursorProvider();
        provider.setDiscoveredModels([
          { id: 'grok-4.6', label: 'Grok 4.6', scope: ['local'] },
          { id: 'grok-build-high', label: 'Grok Build High', scope: ['local'] }
        ]);
        return provider;
      };
      const withShared = (models: readonly string[]) => {
        const services = deps();
        services.installedVersion = vi.fn(async () => 'grok-engine:2.0.21');
        const discovery = { roles: vi.fn(async () => []), models: vi.fn(async () => models) };
        return { ...services, discovery, provider: filled() };
      };

      it('allows an explicit Grok-listed model (no "no reviewed evidence for Grok Build")', async () => {
        await expect(preflightTerminalExecution(explicitInput('grok-4.6'), withShared(['grok-4.6', 'grok-build-high'])))
          .resolves.toEqual({ decision: 'allowed', scope: 'local' });
      });

      it('allows an explicit Grok-listed model when the listing is read in process (no host discovery)', async () => {
        const services = deps();
        services.installedVersion = vi.fn(async () => 'grok-engine:2.0.21');
        const provider = filled();
        vi.spyOn(provider, 'discoverEngineModelTargets').mockResolvedValue(['grok-4.6']);
        await expect(preflightTerminalExecution({ ...explicitInput('grok-4.6'), projectPath: '/repo' }, { ...services, provider }))
          .resolves.toEqual({ decision: 'allowed', scope: 'local' });
      });

      it('still allows a level, pinned to the listed Grok model that carries the tier', async () => {
        await expect(preflightTerminalExecution(levelInput('high'), withShared(['grok-4.6', 'grok-build-high'])))
          .resolves.toMatchObject({ decision: 'allowed', modelPin: { adapterId: 'cursor', level: 'high', targetId: 'grok-build-high' } });
      });

      it('does not widen: an id the engine does not list is still refused, and the shared provider is not mutated', async () => {
        const services = withShared(['grok-build-high']);
        await expect(preflightTerminalExecution(explicitInput('grok-4.6'), services))
          .resolves.toMatchObject({ decision: 'blocked', reason: expect.stringContaining('does not offer model grok-4.6') });
        expect(services.provider.adapter.descriptor.targets!.models.some(({ id }) => id === 'grok-4.6')).toBe(true);
      });

      it('remote launches keep the shared catalog: no engine refusal and no engine listing read', async () => {
        const services = withShared(['grok-build-high']);
        const decision = await preflightTerminalExecution({ ...explicitInput('claude-opus-5-high'), scope: 'remote' }, services);
        expect(JSON.stringify(decision)).not.toContain('does not offer model');
        expect(services.discovery.models).not.toHaveBeenCalled();
      });
    });

    it('falls back to the shared catalog when the version probe fails', async () => {
      const services = deps();
      services.installedVersion = vi.fn(async () => { throw new Error('host offline'); });
      await expect(preflightTerminalExecution(levelInput('medium'), { ...services, provider: new CursorProvider() }))
        .rejects.toThrow('host offline');
    });
  });
});
