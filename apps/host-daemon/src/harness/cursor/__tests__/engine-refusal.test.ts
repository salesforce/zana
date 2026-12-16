import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CursorProvider, cursorEngineOf, cursorEngineRefusal } from '../provider.js';
import { cursorHarness } from '../registration.js';
import { describeRemoteSeatFailure } from '../../../remote-seat-delivery.js';

describe('cursor engine detection (#804)', () => {
  it('tells the legacy CLI, Grok Build and anything else apart', () => {
    expect(cursorEngineOf('2026.12.01-2cce722\n')).toBe('legacy');
    expect(cursorEngineOf('grok 2.0.6 (945b2101f8a1, public 1.0.97) [unified]\n')).toBe('grok');
    expect(cursorEngineOf('')).toBe('unknown');
    expect(cursorEngineOf('weird 9')).toBe('unknown');
  });
  it('refuses only an engine it cannot deliver to, naming it', () => {
    expect(cursorEngineRefusal('2026.12.01-x')).toBeUndefined();
    expect(cursorEngineRefusal('grok 2.0.6')).toBeUndefined();
    expect(cursorEngineRefusal('')).toContain('unknown');
    expect(cursorEngineRefusal('weird 9')).toContain('weird 9');
  });
  it('registers Grok Build as the probe engine behind cursor-agent and nothing else', () => {
    const probe = cursorHarness.probeEngine!;
    expect(probe('grok 2.0.21 (87734434fd21, public 1.0.112) [unified]')).toBe('grok');
    expect(probe('2026.11.22-e9042b2')).toBeUndefined();
    expect(probe('weird 9.9.9')).toBeUndefined();
  });
  it('does not record the probed engine on the shared provider', () => {
    const shared = cursorHarness.implementation as CursorProvider;
    const ids = () => shared.adapter.descriptor.targets!.models.map(({ id }) => id);
    expect(shared).not.toHaveProperty('setEngine');
    cursorHarness.probeEngine!('grok 2.0.21 (x) [unified]');
    expect(ids()).toContain('claude-sonnet-5-high');
  });
});

class StubCursor extends CursorProvider {
  constructor(private readonly version: string | undefined) { super(); }
  protected override cursorVersionOutput(): string | undefined { return this.version; }
}
const seatInput = { profile: 'cursor-yolo' as never, mcpUrl: 'http://x/m', nativeToolUrl: 'http://x/h', personaText: 'p' };

describe('engine-aware seat plugin', () => {
  it('builds the legacy plugin on the legacy CLI and the Grok seat home on Grok Build', () => {
    const legacy = new StubCursor('2026.12.01-x').seatPlugin(seatInput)!;
    expect(legacy.files.some((f) => f.path === '.cursor-plugin/plugin.json')).toBe(true);
    expect(legacy.prepare).toBeUndefined();
    const grok = new StubCursor("grok 2.0.6").seatPlugin(seatInput)!;
    expect(grok.files.some((f) => f.path === '.claude-plugin/plugin.json')).toBe(true);
    expect(grok.prepare).toBeTypeOf('function');
  });
  it('always builds the legacy plugin for a remote seat, whatever runs locally', () => {
    const remote = new StubCursor('grok 2.0.6').seatPlugin({ ...seatInput, remote: true })!;
    expect(remote.files.some((f) => f.path === '.cursor-plugin/plugin.json')).toBe(true);
  });
  it('refuses a local seat for an unknown engine and for a CLI that cannot run', () => {
    expect(new StubCursor('weird').seatLocalRefusal()).toContain('weird');
    expect(new StubCursor('grok 2.0.6').seatLocalRefusal()).toBeUndefined();
    expect(new StubCursor(undefined).seatLocalRefusal()).toContain('missing or does not run');
  });
  it('reads either engine tool vocabulary', () => {
    const p = new StubCursor(undefined);
    expect(p.canonicalToolName('Shell', { command: 'ls' })).toEqual({ kind: 'shell', command: 'ls' });
    expect(p.canonicalToolName('run_terminal_command', { command: 'ls' })).toEqual({ kind: 'shell', command: 'ls' });
  });
});

describe('the binary that is probed', () => {
  class Recording extends CursorProvider {
    probed: Array<string | undefined> = [];
    protected override cursorVersionOutput(binary?: string): string | undefined { this.probed.push(binary); return 'grok 2.0.6'; }
  }
  it('is the configured cursorBinary, and cursor-agent from PATH without a config', () => {
    const provider = new Recording();
    provider.seatLocalRefusal({ ...seatInput, config: { cursorBinary: '/opt/cursor/cursor-agent' } as never });
    provider.seatPlugin({ ...seatInput, config: { cursorBinary: '/opt/cursor/cursor-agent' } as never });
    provider.seatLocalRefusal(seatInput);
    expect(provider.probed).toEqual(['/opt/cursor/cursor-agent', '/opt/cursor/cursor-agent', 'cursor-agent']);
  });
});

describe('the real version probe', () => {
  class Exposed extends CursorProvider {
    probe(binary?: string) { return this.cursorVersionOutput(binary); }
  }
  it('runs the binary it is given, and reports nothing when it cannot run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cursor-probe-'));
    try {
      const fake = join(dir, 'fake-agent');
      writeFileSync(fake, '#!/bin/sh\necho "grok 2.0.6 [probe]"\n', { mode: 0o755 });
      expect(new Exposed().probe(fake)).toContain('grok 2.0.6');
      expect(new Exposed().probe(join(dir, 'missing'))).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('runs the binary once for the several questions one launch asks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cursor-probe-'));
    try {
      const fake = join(dir, 'fake-agent');
      const log = join(dir, 'runs');
      writeFileSync(fake, `#!/bin/sh\necho x >> '${log}'\necho "grok 2.0.6"\n`, { mode: 0o755 });
      const provider = new Exposed();
      provider.probe(fake); provider.probe(fake); provider.probe(fake);
      expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('remote engine check', () => {
  const authCheck = new CursorProvider().seatRemoteRequirements().authCheck!;
  const run = (versionLine: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'engine-check-'));
    try {
      const bin = join(dir, 'cursor-agent');
      writeFileSync(bin, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo '${versionLine}'; else echo 'Logged in'; fi\n`);
      chmodSync(bin, 0o755);
      return spawnSync('sh', ['-c', authCheck], { encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin` } });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  it('passes the legacy CLI', () => { expect(run('2026.12.01-2cce722').status).toBe(0); });
  it('fails Grok Build with the engine marker', () => {
    const res = run('grok 2.0.6 [unified]');
    expect(res.status).toBe(25);
    expect(res.stdout).toContain('ZCC_SEAT_ERR=engine');
  });
  it('turns the marker into a refusal naming the host', () => {
    const msg = describeRemoteSeatFailure({ status: 25, stdout: 'ZCC_SEAT_ERR=engine', stderr: '' } as never, { host: 'box', binary: 'cursor-agent', reversePort: 1, engineRefusal: new CursorProvider().seatRemoteRequirements().engineRefusal });
    expect(msg).toContain('cursor-agent on box is not the legacy Cursor CLI');
  });
});
