import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Cursor Squad seat on a remote (ssh) Project (#804, OD5): the plugin is delivered by one non-interactive
 * ssh call whose stdin carries the files, the interactive session loads it from the remote directory, and
 * the reverse tunnel is wired for a seat only.
 */

interface SpawnCall { command: string; args: string[]; fireExit: () => void }
const spawns: SpawnCall[] = [];
vi.mock('node-pty', () => ({
  spawn: (command: string, args: string[]) => {
    let onExitCb: ((e: { exitCode: number }) => void) | undefined;
    spawns.push({ command, args, fireExit: () => onExitCb?.({ exitCode: 0 }) });
    return { pid: 7000 + spawns.length, write() {}, onData() {}, onExit(cb: (e: { exitCode: number }) => void) { onExitCb = cb; }, resize() {}, kill() {} };
  }
}));
vi.mock('../mcp-config.js', () => ({
  ensureMcpConfigForProjectSync: (id: string) => `/tmp/${id}/.mcp.json`,
  alwaysOnPluginMcpAllowlist: () => [],
  sessionPluginMcpServers: () => []
}));
vi.mock('../tmux.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tmux.js')>();
  return { ...actual, isTmuxAvailable: () => true };
});

import { PtyManager } from '../pty.js';
import { providerFor } from '../harness/registry.js';
import type { RemoteSeatInstaller } from '../remote-seat-delivery.js';
import type { AppConfig, Persona } from '@zana-ai/zcc-domain/product';

const config = (): AppConfig => ({ version: 1, theme: 'dark', shell: '/bin/zsh', claudeBinary: 'claude', fontSize: 13, lastProjectId: null, tmuxScope: 'all' }) as AppConfig;
const PERSONA_TEXT = 'REMOTE-PERSONA "text" $(x)';
const persona = (over: Partial<Persona> = {}): Persona => ({ id: 'p1', name: 'Reviewer', baseProfile: 'cursor-yolo', appendSystemPrompt: PERSONA_TEXT, ...over }) as Persona;
const REMOTE_DIR = '/home/dev/.zcc-seats/sid/zcc-seat';

describe('Cursor Squad seat on a remote Project', () => {
  let installs: Array<{ args: string[]; input: Buffer }>;
  let installer: RemoteSeatInstaller;
  let mgr: PtyManager;
  const make = () => {
    mgr = new PtyManager({ installRemoteSeatPlugin: (cmd, env) => installer(cmd, env) });
    mgr.setMcpBaseUrl('http://127.0.0.1:39999');
  };
  beforeEach(() => {
    spawns.length = 0;
    installs = [];
    installer = (cmd) => { installs.push(cmd); return { status: 0, stdout: `ZCC_SEAT_DIR=${REMOTE_DIR}\n`, stderr: '' }; };
    make();
  });
  afterEach(() => { spawns.forEach((call) => call.fireExit()); });

  const create = (p: Persona | undefined = persona(), extra: Record<string, unknown> = {}, profile = 'cursor-yolo') =>
    mgr.create({ projectId: 'proj1', profile, cwd: '/tmp/x', cols: 80, rows: 24, config: config(), persona: p, squadSeat: true, remote: { host: 'devbox', user: 'dev', remotePath: '/work/p1' }, ...extra } as never);

  it('delivers the plugin over stdin, loads it from the remote directory and opens the tunnel with ExitOnForwardFailure', () => {
    const session = create();
    expect(installs).toHaveLength(1);
    const install = installs[0]!;
    const body = install.input.toString();
    expect(body).toContain(PERSONA_TEXT.replace(/"/g, '\\"'));
    expect(body).toMatch(/\/mcp\/proj1\/[0-9a-f-]+\/[A-Za-z0-9_-]+/);
    expect(body).toContain('/hook/nativetool/proj1/');
    expect(body).toContain('touch "$(dirname "$0")/.."');
    const credential = /\/mcp\/proj1\/[0-9a-f-]+\/([A-Za-z0-9_-]+)/.exec(body)![1]!;
    expect(install.args.join(' ')).not.toContain(credential);
    const ssh = spawns[0]!;
    expect(ssh.command).toBe('ssh');
    expect(ssh.args.join(' ')).not.toContain(credential);
    expect(ssh.args.join(' ')).not.toContain('PERSONA');
    const reverse = ssh.args[ssh.args.indexOf('-R') + 1]!;
    expect(install.args[install.args.indexOf('-R') + 1]).toBe(reverse);
    expect(ssh.args.join(' ')).toContain('ExitOnForwardFailure=yes');
    const remoteCmd = ssh.args.at(-1)!;
    expect(remoteCmd).toContain(REMOTE_DIR);
    expect(remoteCmd).toContain('--plugin-dir');
    expect(remoteCmd).toContain('--trust');
    expect(remoteCmd).not.toContain('--approve-mcps');
    expect(remoteCmd).toContain('cursor-agent');
    expect(session.remoteTunnel).toEqual({ ok: true });
  });

  it('keys the remote port and directory on the tmux id so a reconnect reuses them', () => {
    const tmuxId = '99999999-8888-7777-6666-555555555555';
    create(persona(), { reconnectTmuxId: tmuxId });
    expect(installs[0]!.args.join(' ')).toContain(tmuxId);
    expect(installs[0]!.args.join(' ')).toContain('.zcc-seats');
  });

  it('refuses the seat with the specific message when the install cannot confirm the reverse bind', () => {
    installer = () => ({ status: 255, stdout: '', stderr: 'Error: remote port forwarding failed for listen port 49500' });
    expect(() => create()).toThrow(/could not bind remote port \d+ on devbox/);
    expect(spawns).toHaveLength(0);
  });

  it.each([
    ['binary', /cursor-agent is not on the PATH of devbox/],
    ['auth', /cursor-agent on devbox is logged out/],
    ['tar', /no tar command/],
    ['home', /no writable home directory/]
  ])('refuses the seat naming the missing %s', (marker, re) => {
    installer = () => ({ status: 1, stdout: `ZCC_SEAT_ERR=${marker}\n`, stderr: '' });
    expect(() => create()).toThrow(re);
    expect(spawns).toHaveLength(0);
  });

  it('refuses a seat when the local MCP server is not up, before any ssh', () => {
    mgr = new PtyManager({ installRemoteSeatPlugin: installer });
    expect(() => create()).toThrow(/MCP server is not available yet/);
    expect(installs).toHaveLength(0);
    expect(spawns).toHaveLength(0);
  });

  it('refuses a restricted profile and an unmappable deny on a remote seat', () => {
    expect(() => create(persona({ baseProfile: 'cursor' as never }), {}, 'cursor')).toThrow(/prompts for every tool call/);
    expect(installs).toHaveLength(0);
  });

  it('leaves a non-seat remote Cursor launch alone: no install, no tunnel, no ExitOnForwardFailure', () => {
    mgr.create({ projectId: 'proj1', profile: 'cursor-yolo', cwd: '/tmp/x', cols: 80, rows: 24, config: config(), nativeToolPolicyRequired: false, remote: { host: 'devbox', remotePath: '/work/p1' } } as never);
    expect(installs).toHaveLength(0);
    expect(spawns[0]!.args).not.toContain('-R');
    expect(spawns[0]!.args.join(' ')).not.toContain('--plugin-dir');
  });

  it('keeps Codex and OpenCode remote seats refused when they have text or denies they cannot deliver', () => {
    for (const profile of ['codex-yolo', 'opencode']) {
      expect(() => mgr.create({ projectId: 'proj1', profile, cwd: '/tmp/x', cols: 80, rows: 24, config: config(), persona: persona({ baseProfile: profile as never }), squadSeat: true, remote: { host: 'devbox', remotePath: '/w' } } as never)).toThrow(/Squad seat contract can't be delivered/);
    }
    expect(installs).toHaveLength(0);
  });

  it('refuses a seat with persona denies when the gate endpoint is unreachable, even if the tool policy is optional', () => {
    const bare = new PtyManager({ installRemoteSeatPlugin: (cmd, env) => installer(cmd, env) });
    expect(() => bare.create({ projectId: 'proj1', profile: 'cursor-yolo', cwd: '/tmp/x', cols: 80, rows: 24, config: config(), persona: persona({ deniedTools: ['Shell'] as never }), squadSeat: true, nativeToolPolicyRequired: false, remote: { host: 'devbox', remotePath: '/work/p1' } } as never)).toThrow(/native tool hook endpoint|Squad seat contract/);
  });
});
