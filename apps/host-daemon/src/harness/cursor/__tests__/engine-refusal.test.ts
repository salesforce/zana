import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CursorProvider, cursorEngineRefusal } from '../provider.js';
import { describeRemoteSeatFailure } from '../../../remote-seat-delivery.js';

describe('cursorEngineRefusal (#804)', () => {
  it('accepts the legacy date version', () => {
    expect(cursorEngineRefusal('2026.12.01-2cce722\n')).toBeUndefined();
  });
  it('refuses Grok Build, which ignores the seat plugin gate', () => {
    expect(cursorEngineRefusal('grok 2.0.6 (945b2101f8a1, public 1.0.97) [unified]\n')).toContain('not the legacy Cursor CLI');
  });
  it('refuses empty or unknown output, naming it', () => {
    expect(cursorEngineRefusal('')).toContain('unknown');
    expect(cursorEngineRefusal('weird 9')).toContain('weird 9');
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
    const msg = describeRemoteSeatFailure({ status: 25, stdout: 'ZCC_SEAT_ERR=engine', stderr: '' } as never, { host: 'box', binary: 'cursor-agent', reversePort: 1 });
    expect(msg).toContain('cursor-agent on box is not the legacy Cursor CLI');
  });
});
