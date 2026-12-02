import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GROK_AUTH_MIN_REMAINING_MS, grokAuthRefusal, grokNativeToolGateCommand, grokSeatPlugin, grokSeatPluginFiles, prepareGrokSeatHome } from '../seat-delivery.js';
import { grokSeatToolCall } from '../seat-tools.js';

const NOW = Date.parse('2026-12-01T00:00:00Z');
const auth = (expires: string) => JSON.stringify({ 'cursor::session': { key: 'k', expires_at: expires } });

describe('grokSeatToolCall (#804)', () => {
  it('maps the shell tool', () => {
    expect(grokSeatToolCall('run_terminal_command', { command: 'git push' })).toEqual({ kind: 'shell', command: 'git push' });
    expect(grokSeatToolCall('run_terminal_command', {})).toBeUndefined();
  });
  it('maps file changes to writes with their paths', () => {
    expect(grokSeatToolCall('write', { file_path: '/p/a.txt' })).toEqual({ kind: 'write', paths: ['/p/a.txt'] });
    expect(grokSeatToolCall('search_replace', { file_path: '/p/a.txt' })).toEqual({ kind: 'write', paths: ['/p/a.txt'] });
    expect(grokSeatToolCall('apply_patch', {})).toEqual({ kind: 'write', paths: undefined });
  });
  it('maps reads to safe and an MCP call to server and tool', () => {
    expect(grokSeatToolCall('read_file', { target_file: '/p/a' })).toEqual({ kind: 'safe' });
    expect(grokSeatToolCall('GetDynamicTools', {})).toEqual({ kind: 'safe' });
    expect(grokSeatToolCall('zcc-inbox__execution_snapshot', {})).toEqual({ kind: 'mcp', server: 'zcc-inbox', tool: 'execution_snapshot' });
  });
  it('leaves an unknown name unmapped so the gate denies it', () => {
    expect(grokSeatToolCall('mystery_tool', {})).toBeUndefined();
  });
});

describe('grokAuthRefusal', () => {
  it('refuses a missing, unreadable or near-expiry login', () => {
    expect(grokAuthRefusal(undefined, NOW)).toContain('not signed in');
    expect(grokAuthRefusal('{nope', NOW)).toContain('unreadable');
    expect(grokAuthRefusal(auth(new Date(NOW + GROK_AUTH_MIN_REMAINING_MS - 1000).toISOString()), NOW)).toContain('48 hours');
  });
  it('accepts a login with time left, or one with no expiry', () => {
    expect(grokAuthRefusal(auth(new Date(NOW + GROK_AUTH_MIN_REMAINING_MS + 60_000).toISOString()), NOW)).toBeUndefined();
    expect(grokAuthRefusal('{}', NOW)).toBeUndefined();
  });
});

describe('prepareGrokSeatHome', () => {
  it('writes the zcc-inbox config and links the shared login', () => {
    const base = mkdtempSync(join(tmpdir(), 'grok-seat-'));
    try {
      const real = join(base, 'real'); const root = join(base, 'root');
      for (const d of [real, root]) spawnSync('mkdir', ['-p', d]);
      writeFileSync(join(real, 'auth.json'), auth(new Date(NOW + 30 * 86_400_000).toISOString()));
      const { env } = prepareGrokSeatHome(root, { mcpUrl: 'http://127.0.0.1:1/mcp/p/s/CRED' }, { GROK_HOME: real }, NOW);
      expect(env.GROK_HOME).toBe(join(root, 'grok-home'));
      expect(readFileSync(join(env.GROK_HOME!, 'config.toml'), 'utf8')).toBe('[mcp_servers.zcc-inbox]\nurl = "http://127.0.0.1:1/mcp/p/s/CRED"\n');
      for (const name of ['auth.json', 'auth.json.lock', 'auth.json.commit.lock']) {
        expect(lstatSync(join(env.GROK_HOME!, name)).isSymbolicLink()).toBe(true);
        expect(readlinkSync(join(env.GROK_HOME!, name))).toBe(join(real, name));
      }
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
  it('refuses when the real login is missing', () => {
    const base = mkdtempSync(join(tmpdir(), 'grok-seat-'));
    try { expect(() => prepareGrokSeatHome(base, {}, { GROK_HOME: join(base, 'none') }, NOW)).toThrow(/not signed in/); }
    finally { rmSync(base, { recursive: true, force: true }); }
  });
  it('writes no config when there is no MCP url', () => {
    const base = mkdtempSync(join(tmpdir(), 'grok-seat-'));
    try {
      const real = join(base, 'real'); const root = join(base, 'root');
      for (const d of [real, root]) spawnSync('mkdir', ['-p', d]);
      writeFileSync(join(real, 'auth.json'), '{}');
      const { env } = prepareGrokSeatHome(root, {}, { GROK_HOME: real }, NOW);
      expect(() => readFileSync(join(env.GROK_HOME!, 'config.toml'))).toThrow();
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
});

describe('grokSeatPlugin', () => {
  it('is null with nothing to deliver, and builds a Claude-shaped gate otherwise', () => {
    expect(grokSeatPlugin({ profile: 'grok-yolo' as never })).toBeNull();
    const bundle = grokSeatPlugin({ profile: 'grok-yolo' as never, nativeToolUrl: 'http://127.0.0.1:1/hook/nativetool/p/s', mcpUrl: 'http://x/m', personaText: 'be a zebra' })!;
    expect(bundle.args('/seat/zcc-seat')).toEqual(['--plugin-dir', '/seat/zcc-seat', '--trust', '--rules', 'be a zebra']);
    const hooks = JSON.parse(bundle.files.find((f) => f.path === 'hooks/hooks.json')!.contents);
    expect(hooks.hooks.PreToolUse[0]).toMatchObject({ matcher: '.*', hooks: [{ type: 'command', failClosed: true }] });
    expect(grokSeatPluginFiles({}).map((f) => f.path)).toEqual(['.claude-plugin/plugin.json']);
  });
  it('omits --rules without persona text', () => {
    const bundle = grokSeatPlugin({ profile: 'grok-yolo' as never, mcpUrl: 'http://x/m' })!;
    expect(bundle.args('/d')).toEqual(['--plugin-dir', '/d', '--trust']);
  });
});

describe('gate command', () => {
  const run = (curl: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'grok-gate-'));
    try {
      writeFileSync(join(dir, 'curl'), `#!/bin/sh\n${curl}\n`, { mode: 0o755 });
      return spawnSync('sh', ['-c', grokNativeToolGateCommand('http://127.0.0.1:1/hook/nativetool/p/s')], { input: '{"tool_name":"x"}', encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin` } });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  it('prints {} on allow, relays the route deny, and denies when unreachable', () => {
    const allow = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"ok"}}';
    const deny = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no push"}}';
    expect(run(`printf '%s' '${allow}'`).stdout).toBe('{}');
    expect(run(`printf '%s' '${deny}'`).stdout).toBe(deny);
    expect(run('exit 7').stdout).toContain('"permissionDecision":"deny"');
    expect(run('printf garbage').stdout).toContain('native tool policy unreachable');
  });
});
