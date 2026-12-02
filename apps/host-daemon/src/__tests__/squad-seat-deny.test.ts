import { describe, expect, it } from 'vitest';
import { providerFor } from '../harness/registry.js';
import type { LaunchProvider } from '../harness/launch-provider.js';
import { deliversRemotely } from '../squad-seat-contract.js';
import {
  decideSeatDeny,
  parseSeatDenyEntries,
  sanitizeMcpName,
  seatDenyRefusal,
  shellCommandMatches,
  simpleCommands
} from '../squad-seat-deny.js';
import { assertRemoteSeatContract, prepareSeatSpawn } from '../squad-seat-spawn.js';

describe('parseSeatDenyEntries', () => {
  it('reads each Claude-style entry kind', () => {
    const entries = parseSeatDenyEntries(['Bash', 'Bash(git push:*)', 'Bash(git push *)', 'Write', 'Edit', 'mcp__srv', 'mcp__srv__tool', 'mcp__srv__*']);
    expect(entries.map((entry) => entry.kind)).toEqual(['shell', 'shell', 'shell', 'write', 'write', 'mcp', 'mcp', 'mcp']);
    expect(entries[1]).toMatchObject({ words: ['git', 'push'] });
    expect(entries[6]).toMatchObject({ server: 'srv', tool: 'tool' });
    expect(entries[7]).not.toHaveProperty('tool');
  });

  it('marks what no harness can express as unsupported', () => {
    const kinds = parseSeatDenyEntries(['Bash(rm *-rf:*)', 'Bash(:*)', 'Edit(src/**)', 'WebFetch', undefined as never].filter(Boolean) as string[]);
    expect(kinds.every((entry) => entry.kind === 'unsupported')).toBe(true);
    expect(parseSeatDenyEntries(undefined)).toEqual([]);
  });
});

describe('seatDenyRefusal', () => {
  it('names the entry and the harness for an unsupported entry', () => {
    expect(seatDenyRefusal(['Edit(src/**)'], {}, 'Codex')).toBe('its persona denies "Edit(src/**)" and Codex cannot enforce that (a path-scoped file deny is not supported)');
  });
  it('asks the provider about a supported entry', () => {
    const provider = { unmappableSeatDeny: () => 'no server name' };
    expect(seatDenyRefusal(['mcp__a__b'], provider, 'Cursor')).toContain('Cursor cannot enforce that (no server name)');
    expect(seatDenyRefusal(['Bash'], {}, 'X')).toBeUndefined();
  });
});

describe('shell matching (a guardrail, not a sandbox)', () => {
  const push = ['git', 'push'];
  it.each([
    'git push',
    'git push origin main',
    'FOO=1 git push',
    'git -C . push',
    'git -c a=b push',
    'a && git push',
    'a; git push',
    'a || git push',
    'a | git push',
    'echo hi\ngit push',
    '/usr/bin/git push',
    "sh -c 'git push'",
    'bash -lc "git push origin"',
    'env GIT_X=1 git push',
    'sudo -u me git push',
    'timeout 5 git push',
    'eval "git push"',
    'echo $(git push)',
    'echo `git push`',
    '(cd x && git push)',
    'if true; then git push; fi',
    'sh -c "sh -c \'git push\'"',
    'git "push"',
    'nohup git push &'
  ])('catches %s', (command) => {
    expect(shellCommandMatches(command, push)).toBe(true);
  });

  it.each(['git status', 'echo git push', "echo 'git push'", 'git pull', 'gitpush', 'ls'])('lets %s through', (command) => {
    expect(shellCommandMatches(command, push)).toBe(false);
  });

  it('matches any command for a bare Bash entry and bounds nesting', () => {
    expect(shellCommandMatches('ls', [])).toBe(true);
    const deep = `sh -c '${'sh -c \\\''.repeat(1)}ls'`;
    expect(simpleCommands(deep).length).toBeGreaterThan(0);
    expect(simpleCommands('')).toEqual([]);
  });
});

describe('commands too long or too deep to read in full', () => {
  const push = ['git', 'push'];
  it('denies a denied command that follows 256 harmless ones', () => {
    expect(shellCommandMatches(`${'true; '.repeat(256)}git push`, push)).toBe(true);
    expect(shellCommandMatches(`${'true; '.repeat(40)}git push`, push)).toBe(true);
    expect(shellCommandMatches(`${'true; '.repeat(40)}git status`, push)).toBe(false);
  });
  it('denies a shell nested past the limit', () => {
    const nested = (n: number, inner: string): string => (n === 0 ? inner : `sh -c ${JSON.stringify(nested(n - 1, inner))}`);
    expect(shellCommandMatches(nested(2, 'git push'), push)).toBe(true);
    expect(shellCommandMatches(nested(8, 'git push'), push)).toBe(true);
    expect(shellCommandMatches(nested(8, 'ls'), push)).toBe(true);
  });
  it('sees a wrapped push in a Codex argv list', () => {
    expect(shellCommandMatches("'bash' '-lc' 'git push origin main'", push)).toBe(true);
  });
});

const call = (provider: LaunchProvider, deniedTools: string[], toolName: string, input: Record<string, unknown> = {}, mcpServers?: string[]) =>
  decideSeatDeny({ provider, deniedTools, toolName, input, ...(mcpServers ? { context: { mcpServers } } : {}) });

describe('decideSeatDeny per harness vocabulary', () => {
  const codex = providerFor('codex');
  const opencode = providerFor('opencode');
  const cursor = providerFor('cursor');

  it('never gates a persona with no denies', () => {
    expect(call(codex, [], 'anything')).toBeNull();
  });

  it('denies an unknown tool name and names it', () => {
    for (const provider of [codex, opencode, cursor]) {
      expect(call(provider, ['Write'], 'mystery_tool')?.reason).toContain('"mystery_tool"');
    }
  });

  it('denies when the provider has no vocabulary at all', () => {
    expect(call({} as LaunchProvider, ['Write'], 'x')?.reason).toContain('not a tool the gate recognises');
  });

  it('Codex: shell, patch, mcp, safe', () => {
    expect(call(codex, ['Bash(git push:*)'], 'exec_command', { cmd: 'a && git push' })).toEqual({ reason: 'persona denies Bash(git push:*)' });
    expect(call(codex, ['Bash(git push:*)'], 'exec_command', { cmd: 'git status' })).toBeNull();
    expect(call(codex, ['Bash(git push:*)'], 'exec_command', {})?.reason).toContain('exec_command');
    expect(call(codex, ['Write'], 'apply_patch', { input: '*** Add File: a.txt\n+x' })).toEqual({ reason: 'persona denies Write' });
    expect(call(codex, ['Write'], 'apply_patch', {})).toEqual({ reason: 'persona denies Write' });
    expect(call(codex, ['mcp__srv__tool'], 'mcp__srv__tool')).toEqual({ reason: 'persona denies mcp__srv__tool' });
    expect(call(codex, ['mcp__srv'], 'mcp__srv__other')).not.toBeNull();
    expect(call(codex, ['mcp__srv__tool'], 'mcp__srv__other')).toBeNull();
    expect(call(codex, ['Write'], 'view_image')).toBeNull();
    expect(call(codex, ['Write'], 'spawn_agent')?.reason).toContain('spawn_agent');
  });

  it('OpenCode: bash, write family, prefixed mcp only', () => {
    expect(call(opencode, ['Bash(git push:*)'], 'bash', { command: '/usr/bin/git push' })).not.toBeNull();
    expect(call(opencode, ['Bash'], 'bash', { command: ['ls', '-la'] })).not.toBeNull();
    for (const name of ['write', 'edit', 'patch', 'apply_patch', 'multiedit']) expect(call(opencode, ['Edit'], name, { filePath: 'a' })).not.toBeNull();
    expect(call(opencode, ['Edit'], 'read')).toBeNull();
    expect(call(opencode, ['mcp__zcc-inbox'], 'zcc-inbox_inbox_push')).not.toBeNull();
    expect(call(opencode, ['mcp__zcc-inbox__inbox_push'], 'zcc-inbox_inbox_search')).toBeNull();
    expect(call(opencode, ['mcp__my.srv'], 'my_srv_do', {}, ['my.srv'])).not.toBeNull();
    expect(call(opencode, ['mcp__my.srv'], 'my_srv_do')?.reason).toContain('my_srv_do');
  });

  it('Cursor: Shell, Write family, MCP:<tool> with no server', () => {
    expect(call(cursor, ['Bash(git push:*)'], 'Shell', { command: 'git push', cwd: '/', timeout: 1 })).not.toBeNull();
    expect(call(cursor, ['Write'], 'Write', { file_path: 'a' })).not.toBeNull();
    expect(call(cursor, ['Write'], 'Delete', { path: 'a' })).not.toBeNull();
    expect(call(cursor, ['Write'], 'Read')).toBeNull();
    expect(call(cursor, ['Write'], 'MCP:foo')).toBeNull();
    expect(call(cursor, ['Write'], 'MCP:')?.reason).toContain('MCP:');
    expect(call(cursor, ['mcp__srv__tool'], 'MCP:foo')).not.toBeNull();
  });

  it('an unsupported entry denies every non-safe call', () => {
    expect(call(opencode, ['Edit(src/**)'], 'bash', { command: 'ls' })).not.toBeNull();
    expect(call(opencode, ['Edit(src/**)'], 'read')).toBeNull();
  });

  it('sanitizes MCP names', () => {
    expect(sanitizeMcpName('a.b c')).toBe('a_b_c');
  });
});

describe('unmappable entries refuse (OD9)', () => {
  it('Cursor refuses an MCP deny; Codex and OpenCode accept every parsed kind', () => {
    expect(providerFor('cursor').unmappableSeatDeny?.(parseSeatDenyEntries(['mcp__a__b'])[0]!)).toContain('MCP server');
    expect(seatDenyRefusal(['Bash(git push:*)', 'Write', 'mcp__a__b'], providerFor('codex'), 'Codex')).toBeUndefined();
    expect(seatDenyRefusal(['Bash(git push:*)', 'Write', 'mcp__a__b'], providerFor('opencode'), 'OpenCode')).toBeUndefined();
  });
});

describe('deliversRemotely', () => {
  const base = { instructions: true, executionTools: true, foldPersonaIntoGuidance: false };
  it('is true for native and for a gate that reaches a remote project only', () => {
    expect(deliversRemotely({ ...base, commandDeny: 'native' })).toBe(true);
    expect(deliversRemotely({ ...base, commandDeny: 'gate' })).toBe(false);
    expect(deliversRemotely({ ...base, commandDeny: 'gate', remoteGate: true })).toBe(true);
    expect(deliversRemotely({ ...base, commandDeny: 'shim' })).toBe(false);
    expect(deliversRemotely(undefined)).toBe(false);
  });
});

describe('spawn and restore refuse an unenforceable gate deny', () => {
  const capability = { instructions: true, commandDeny: 'gate' as const, executionTools: true, foldPersonaIntoGuidance: false };
  const unmappable = () => 'no server name';

  it('prepareSeatSpawn throws naming the entry and harness', () => {
    expect(() => prepareSeatSpawn({
      capability, persona: { deniedTools: ['mcp__a__b'] }, harnessCommand: 'cursor-agent', unmappableSeatDeny: unmappable, harnessLabel: 'Cursor'
    })).toThrow(/"mcp__a__b" and Cursor cannot enforce that/);
    expect(() => prepareSeatSpawn({ capability, persona: { deniedTools: ['Edit(a)'] }, harnessCommand: 'x' })).toThrow(/Edit\(a\)/);
  });

  it('requires the gate and writes no advisory lines for enforceable denies', () => {
    const plan = prepareSeatSpawn({ capability, persona: { deniedTools: ['Bash(git push:*)'] }, harnessCommand: 'codex' });
    expect(plan).toMatchObject({ requiresGate: true, instructionsText: '', foldIntoGuidance: false });
    plan?.release();
  });

  it('keeps persona text and the gate requirement together', () => {
    const plan = prepareSeatSpawn({ capability, persona: { appendSystemPrompt: 'be brief', deniedTools: ['Write'] }, harnessCommand: 'codex' });
    expect(plan?.instructionsText).toBe('be brief');
    expect(plan?.instructionsText).not.toContain('Write');
    expect(plan?.requiresGate).toBe(true);
    plan?.release();
  });

  it('needs no gate for a persona with no denies', () => {
    expect(prepareSeatSpawn({ capability, persona: { deniedTools: [] }, harnessCommand: 'codex' })).toBeUndefined();
  });

  it('assertRemoteSeatContract refuses a remote-capable gate with an unmappable entry, and a non-remote gate with denies', () => {
    expect(() => assertRemoteSeatContract({
      capability: { ...capability, remoteGate: true }, persona: { deniedTools: ['mcp__a__b'] }, unmappableSeatDeny: unmappable, harnessLabel: 'Cursor'
    })).toThrow(/Cursor cannot enforce/);
    expect(() => assertRemoteSeatContract({ capability: { ...capability, remoteGate: true }, persona: { deniedTools: ['Write'] } })).not.toThrow();
    expect(() => assertRemoteSeatContract({ capability, persona: { appendSystemPrompt: 'x' } })).toThrow(/remote project/);
    expect(() => assertRemoteSeatContract({ capability, persona: undefined })).not.toThrow();
  });
});
