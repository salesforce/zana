import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Cursor Squad seat launch (#804): one per-session plugin directory carries the zcc-inbox MCP server, the
 * persona hook and the gate, inside the Zana-owned seat root, and goes away with the session.
 */

interface SpawnCall { command: string; args: string[]; env: Record<string, string>; fireExit: () => void }
const spawns: SpawnCall[] = [];

vi.mock('node-pty', () => ({
  spawn: (command: string, args: string[], opts: { env?: Record<string, string> }) => {
    let onExitCb: ((e: { exitCode: number }) => void) | undefined;
    const call: SpawnCall = { command, args, env: opts?.env ?? {}, fireExit: () => onExitCb?.({ exitCode: 0 }) };
    spawns.push(call);
    return { pid: 9000 + spawns.length, write() {}, onData() {}, onExit(cb: (e: { exitCode: number }) => void) { onExitCb = cb; }, resize() {}, kill() {} };
  }
}));
vi.mock('../mcp-config.js', () => ({
  ensureMcpConfigForProjectSync: (id: string) => `/tmp/${id}/.mcp.json`,
  alwaysOnPluginMcpAllowlist: () => [],
  sessionPluginMcpServers: () => []
}));
vi.mock('../tmux.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tmux.js')>();
  return { ...actual, isTmuxAvailable: () => false, killLocalTmuxSession: async () => undefined };
});

import { PtyManager } from '../pty.js';
import { CursorProvider } from '../harness/cursor/provider.js';
import { providerFor } from '../harness/registry.js';
import type { AppConfig, Persona } from '@zana-ai/zcc-domain/product';

const MCP_BASE = 'http://127.0.0.1:39999';
const config = (): AppConfig => ({ version: 1, theme: 'dark', shell: '/bin/zsh', claudeBinary: 'claude', fontSize: 13, lastProjectId: null, tmuxScope: 'off' }) as AppConfig;
const PERSONA_TEXT = 'PERSONA-ROLE-CONTRACT: "review" only,\nnever $(merge) `ever`.';
const persona = (over: Partial<Persona> = {}): Persona => ({ id: 'p1', name: 'Reviewer', baseProfile: 'cursor-yolo', appendSystemPrompt: PERSONA_TEXT, ...over }) as Persona;

const flagValue = (args: string[], flag: string) => args[args.indexOf(flag) + 1]!;

describe('Cursor Squad seat launch', () => {
  let mgr: PtyManager;
  let versionProbe: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    spawns.length = 0;
    // The engine behind `cursor-agent` is machine state; pin it so these tests do not depend on the install.
    versionProbe = vi.spyOn(CursorProvider.prototype as unknown as { cursorVersionOutput(): string | undefined }, 'cursorVersionOutput').mockReturnValue('2026.12.01-2cce722\n');
    mgr = new PtyManager();
    mgr.setMcpBaseUrl(MCP_BASE);
  });
  afterEach(() => {
    spawns.forEach((call) => call.fireExit());
    versionProbe.mockRestore();
  });

  const create = (p: Persona | undefined, extra: Record<string, unknown> = {}, profile = 'cursor-yolo') =>
    mgr.create({ projectId: 'proj1', profile, cwd: '/tmp/work', cols: 80, rows: 24, config: config(), persona: p, squadSeat: true, ...extra } as never);

  it('loads a fixed-basename plugin dir with --trust and --force, never --approve-mcps, and no --model for auto', () => {
    create(persona(), { harnessRouting: { schemaVersion: 1, byAdapter: { cursor: { modelTargetId: 'auto' } } } });
    const call = spawns[0]!;
    const dir = flagValue(call.args, '--plugin-dir');
    expect(dir).toMatch(/zcc-squad-seats\/zcc-seat-[^/]+\/zcc-seat$/);
    expect(call.args).toContain('--trust');
    expect(call.args).toContain('--force');
    expect(call.args).not.toContain('--approve-mcps');
    expect(call.args).not.toContain('--model');
    // Golden shape of the seat launch argv, with the volatile path and ids normalised.
    expect(call.args.map((arg) => arg === dir ? '<SEAT>/zcc-seat' : arg)).toMatchInlineSnapshot(`
      [
        "--force",
        "--plugin-dir",
        "<SEAT>/zcc-seat",
        "--trust",
      ]
    `);
  });

  it('writes MCP, persona and gate files read-only inside the seat root, and removes them on exit', () => {
    create(persona({ deniedTools: ['Bash(git push:*)'] }));
    const call = spawns[0]!;
    const dir = flagValue(call.args, '--plugin-dir');
    const root = join(dir, '..');
    expect(readdirSync(root).sort()).toEqual(['.owner-session-id', 'zcc-seat']);
    const files = ['.cursor-plugin/plugin.json', 'mcp.json', 'persona.json', 'hooks/hooks.json', 'hooks/persona.sh', 'hooks/gate.sh'];
    for (const file of files) expect((statSync(join(dir, file)).mode & 0o777).toString(8)).toBe('400');
    expect((statSync(dir).mode & 0o777).toString(8)).toBe('500');
    expect((statSync(join(dir, 'hooks')).mode & 0o777).toString(8)).toBe('500');
    const mcp = JSON.parse(readFileSync(join(dir, 'mcp.json'), 'utf8'));
    expect(mcp.mcpServers['zcc-inbox'].url).toMatch(/^http:\/\/127\.0\.0\.1:39999\/mcp\/proj1\/[^/]+\/[0-9a-f]+$/);
    const gate = readFileSync(join(dir, 'hooks/gate.sh'), 'utf8');
    expect(gate).toContain('/hook/nativetool/proj1/');
    call.fireExit();
    expect(existsSync(root)).toBe(false);
  });

  it('keeps the MCP credential out of argv, env and every file but mcp.json', () => {
    create(persona({ deniedTools: ['Bash(git push:*)'] }));
    const call = spawns[0]!;
    const dir = flagValue(call.args, '--plugin-dir');
    const credential = JSON.parse(readFileSync(join(dir, 'mcp.json'), 'utf8')).mcpServers['zcc-inbox'].url.split('/').pop() as string;
    expect(credential.length).toBeGreaterThan(8);
    expect(call.args.join(' ')).not.toContain(credential);
    for (const file of ['.cursor-plugin/plugin.json', 'persona.json', 'hooks/hooks.json', 'hooks/persona.sh', 'hooks/gate.sh']) {
      expect(readFileSync(join(dir, file), 'utf8')).not.toContain(credential);
    }
  });

  it('prints the persona text byte for byte through the sessionStart hook', () => {
    create(persona());
    const dir = flagValue(spawns[0]!.args, '--plugin-dir');
    const hooks = JSON.parse(readFileSync(join(dir, 'hooks/hooks.json'), 'utf8'));
    const command = hooks.hooks.sessionStart[0].command as string;
    expect(command).toContain('"${CURSOR_PLUGIN_ROOT}/hooks/persona.sh"');
    const run = spawnSync('/bin/sh', ['-c', command], { env: { ...process.env, CURSOR_PLUGIN_ROOT: dir }, input: '{"user_email":"a@b.c"}', encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ additional_context: PERSONA_TEXT });
  });

  it('delivers MCP even when the persona has no text or denies, and omits the gate then', () => {
    create(persona({ appendSystemPrompt: undefined }), { nativeToolPolicyRequired: false });
    const dir = flagValue(spawns[0]!.args, '--plugin-dir');
    expect(existsSync(join(dir, 'mcp.json'))).toBe(true);
    expect(existsSync(join(dir, 'persona.json'))).toBe(false);
    expect(existsSync(join(dir, 'hooks/hooks.json'))).toBe(false);
  });

  it('refuses a seat on a restricted profile', () => {
    // The refusal names the profile to use instead, so a restore or restart tells the user what to change.
    expect(() => create(persona({ baseProfile: 'cursor' }), {}, 'cursor')).toThrow(/prompts for every tool call.*Use cursor-yolo for this persona/);
    expect(() => create(persona({ baseProfile: 'cursor-resume' }), {}, 'cursor-resume')).toThrow(/Use cursor-yolo for this persona/);
    expect(spawns).toHaveLength(0);
  });

  it('refuses to launch without the MCP server, and leaves no seat files behind', () => {
    const early = new PtyManager();
    expect(() => early.create({ projectId: 'proj1', profile: 'cursor-yolo', cwd: '/tmp/work', cols: 80, rows: 24, config: config(), persona: persona(), squadSeat: true, nativeToolPolicyRequired: false } as never)).toThrow(/MCP server is not available/);
    expect(spawns).toHaveLength(0);
  });

  it('refuses a deny Cursor cannot express (server-scoped MCP)', () => {
    expect(() => create(persona({ deniedTools: ['mcp__github__create_issue'] }))).toThrow(/MCP server/);
  });

  it('a launch without the seat marker is unchanged: no plugin dir, no --trust', () => {
    mgr.create({ projectId: 'proj1', profile: 'cursor-yolo', cwd: '/tmp/work', cols: 80, rows: 24, config: config(), persona: persona(), nativeToolPolicyRequired: false } as never);
    expect(spawns[0]!.args).not.toContain('--plugin-dir');
    expect(spawns[0]!.args).not.toContain('--trust');
  });

  describe('when the provider cannot deliver the seat', () => {
    const provider = providerFor('cursor-yolo') as { seatPlugin?: unknown; nativeToolGateViaDirectory?: boolean };
    const original = { seatPlugin: provider.seatPlugin, viaDirectory: provider.nativeToolGateViaDirectory };
    afterEach(() => {
      provider.seatPlugin = original.seatPlugin;
      Object.defineProperty(provider, 'nativeToolGateViaDirectory', { value: original.viaDirectory, configurable: true, writable: true });
    });

    it('refuses a seat whose persona has denies when the provider has no way to install a gate', () => {
      provider.seatPlugin = undefined;
      Object.defineProperty(provider, 'nativeToolGateViaDirectory', { value: false, configurable: true, writable: true });
      let error: unknown;
      try { create(persona({ deniedTools: ['Bash(git push:*)'] })); } catch (caught) { error = caught; }
      expect(error).toMatchObject({ code: 'native-tool-policy-unreachable' });
      expect(String((error as Error).message)).toContain('persona denies need a native tool gate');
      expect(spawns).toHaveLength(0);
    });

    it('refuses a seat, and leaves no seat root behind, when the plugin bundle cannot be prepared', () => {
      provider.seatPlugin = () => null;
      expect(() => create(persona())).toThrow(/seat plugin could not be prepared/);
      expect(spawns).toHaveLength(0);
    });
  });

  describe('on the Grok Build engine', () => {
    it('gives the seat its own Grok home, persona on --rules, and no Cursor plugin files', () => {
      versionProbe.mockReturnValue('grok 2.0.6 [unified]\n');
      const realHome = mkdtempSync(join(tmpdir(), 'grok-real-'));
      writeFileSync(join(realHome, 'auth.json'), JSON.stringify({ 'cursor::session': { expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString() } }));
      const prior = process.env.GROK_HOME;
      process.env.GROK_HOME = realHome;
      try {
        create(persona({ deniedTools: ['Bash(git push:*)'] }));
        const call = spawns[0]!;
        const dir = flagValue(call.args, '--plugin-dir');
        expect(flagValue(call.args, '--rules')).toBe(PERSONA_TEXT);
        expect(call.args).toContain('--trust');
        expect(existsSync(join(dir, '.claude-plugin/plugin.json'))).toBe(true);
        expect(existsSync(join(dir, 'mcp.json'))).toBe(false);
        expect(call.env.GROK_HOME).toBe(join(dir, '..', 'grok-home'));
        const config = readFileSync(join(call.env.GROK_HOME!, 'config.toml'), 'utf8');
        expect(config).toMatch(/^\[mcp_servers\.zcc-inbox\]\nurl = "http:\/\/127\.0\.0\.1:39999\/mcp\/proj1\/[^/]+\/[0-9a-f]+"\n$/);
        const credential = config.trim().split('/').pop()!.replace('"', '');
        expect(call.args.join(' ')).not.toContain(credential);
        call.fireExit();
        expect(existsSync(join(dir, '..'))).toBe(false);
      } finally {
        if (prior === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = prior;
        rmSync(realHome, { recursive: true, force: true });
      }
    });
    it('delivers the same seat through the grok-yolo profile and refuses the restricted grok profiles', () => {
      const realHome = mkdtempSync(join(tmpdir(), 'grok-real-'));
      writeFileSync(join(realHome, 'auth.json'), JSON.stringify({ 'cursor::session': { expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString() } }));
      const prior = process.env.GROK_HOME;
      process.env.GROK_HOME = realHome;
      try {
        create(persona({ baseProfile: 'grok-yolo' }), {}, 'grok-yolo');
        const call = spawns[0]!;
        expect(flagValue(call.args, '--rules')).toBe(PERSONA_TEXT);
        expect(call.args).toContain('--plugin-dir');
        expect(call.env.GROK_HOME).toMatch(/grok-home$/);
        expect(() => create(persona({ baseProfile: 'grok' }), {}, 'grok')).toThrow(/grok-yolo/);
        expect(spawns).toHaveLength(1);
      } finally {
        if (prior === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = prior;
        rmSync(realHome, { recursive: true, force: true });
      }
    });
    it('starts a fresh session instead of --resume, because the seat home dies with the seat, and keeps the persona', () => {
      versionProbe.mockReturnValue('grok 2.0.6\n');
      const realHome = mkdtempSync(join(tmpdir(), 'grok-real-'));
      writeFileSync(join(realHome, 'auth.json'), JSON.stringify({ 'cursor::session': { expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString() } }));
      const prior = process.env.GROK_HOME;
      process.env.GROK_HOME = realHome;
      try {
        create(persona(), { resumeSessionId: 'old-session-id' });
        const call = spawns[0]!;
        expect(call.args).not.toContain('--resume');
        expect(call.args.join(' ')).not.toContain('old-session-id');
        expect(flagValue(call.args, '--rules')).toBe(PERSONA_TEXT);
      } finally {
        if (prior === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = prior;
        rmSync(realHome, { recursive: true, force: true });
      }
    });
    it('keeps --resume on the legacy engine, whose sessions survive the seat', () => {
      create(persona(), { resumeSessionId: 'old-session-id' });
      expect(spawns[0]!.args).toContain('old-session-id');
    });
    it('refuses the seat, and starts nothing, when cursor-agent cannot run', () => {
      versionProbe.mockReturnValue(undefined);
      expect(() => create(persona())).toThrow(/Cursor seat cannot start: "cursor-agent" is missing or does not run.*Settings/);
      expect(spawns).toHaveLength(0);
    });
    it('refuses the spawn when the shared Grok login is missing', () => {
      versionProbe.mockReturnValue('grok 2.0.6\n');
      const prior = process.env.GROK_HOME;
      process.env.GROK_HOME = join(tmpdir(), 'grok-no-such-home');
      try { expect(() => create(persona())).toThrow(/not signed in/); }
      finally { if (prior === undefined) delete process.env.GROK_HOME; else process.env.GROK_HOME = prior; }
    });
  });
});
