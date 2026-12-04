import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { makeFakeAgentBinary, makeFakeGenericHoldBinary, makeFakeOpenCodeBinary } from './index.js';

const posix = process.platform !== 'win32';

function run(path: string, args: string[]) {
  return spawnSync(path, args, { encoding: 'utf8', input: '', shell: !posix, timeout: 10_000 });
}

describe('fake harness binaries', () => {
  it('writes a Node launcher, not a shell script', () => {
    const binary = makeFakeAgentBinary({ sequence: 'work-then-idle' });
    try {
      const body = readFileSync(binary.path, 'utf8');
      expect(body).not.toContain('/bin/sh');
      expect(body).toContain('setTimeout');
      expect(body).toContain(JSON.stringify('\u001b]2;⠉ Cooking\u0007'));
    } finally {
      binary.cleanup();
    }
    expect(existsSync(binary.dir)).toBe(false);
  });

  it('escapes title and exit-code values embedded in the generated stub', () => {
    const binary = makeFakeAgentBinary({
      sequence: 'work-then-exit',
      workingTitle: '</script>\u2028"x',
      exitCode: '1); process.exit(9' as unknown as number
    });
    try {
      const body = readFileSync(binary.path, 'utf8');
      expect(body).not.toContain('</script>');
      expect(body).not.toContain('\u2028');
      expect(body).toContain('process.exit(0)');
      expect(body).not.toContain('process.exit(9');
    } finally {
      binary.cleanup();
    }
  });

  it('answers --version for the claude profile', () => {
    const binary = makeFakeAgentBinary();
    try {
      expect(run(binary.path, ['--version']).stdout).toContain('2.1.220 (Claude Code)');
    } finally {
      binary.cleanup();
    }
  });

  it.each([
    ['working-hold', 0],
    ['work-then-idle', 0],
    ['work-then-exit', 3],
    ['plain-hold', 0],
    ['plain-exit', 4]
  ] as const)('sequence %s runs to completion with closed stdin', (sequence, exitCode) => {
    const binary = makeFakeAgentBinary({ sequence, exitCode, profile: sequence.startsWith('plain') ? 'generic' : 'claude' });
    try {
      const r = run(binary.path, []);
      expect(r.status).toBe(sequence.endsWith('exit') ? exitCode : 0);
      if (sequence.startsWith('work')) expect(r.stdout).toContain('⠉ Cooking');
      if (sequence === 'work-then-idle') expect(r.stdout).toContain('✳ ready');
      if (sequence.startsWith('plain')) expect(r.stdout).toContain('generic agent running');
    } finally {
      binary.cleanup();
    }
  });

  it('defaults to a plain hold for the generic profile and honours custom titles', () => {
    const binary = makeFakeAgentBinary({ profile: 'generic' });
    const titled = makeFakeAgentBinary({ sequence: 'work-then-idle', workingTitle: 'W', idleTitle: 'I' });
    try {
      expect(run(binary.path, []).stdout).toContain('generic agent running');
      const out = run(titled.path, []).stdout;
      expect(out).toContain('⠉ W');
      expect(out).toContain('✳ I');
    } finally {
      binary.cleanup();
      titled.cleanup();
    }
  });

  it('runs a custom Node script with args', () => {
    const binary = makeFakeAgentBinary({ nodeScript: 'console.log(args.join("|"));' });
    try {
      expect(run(binary.path, ['a', 'b']).stdout.trim()).toBe('a|b');
    } finally {
      binary.cleanup();
    }
  });

  it.skipIf(!posix)('keeps `script` as a POSIX shell body', () => {
    const binary = makeFakeAgentBinary({ script: 'echo "sh:$1"' });
    try {
      expect(readFileSync(binary.path, 'utf8')).toContain('#!/bin/sh');
      expect(run(binary.path, ['x']).stdout.trim()).toBe('sh:x');
    } finally {
      binary.cleanup();
    }
  });

  it('emits a .cmd shim on win32 that invokes the current node', () => {
    const binary = makeFakeAgentBinary({ profile: 'generic' }, 'win32');
    try {
      expect(binary.path.endsWith('generic-stub.cmd')).toBe(true);
      const shim = readFileSync(binary.path, 'utf8');
      expect(shim).toContain(process.execPath);
      expect(shim).toContain('%~dp0generic-stub.cjs');
      expect(existsSync(`${binary.dir}/generic-stub.cjs`)).toBe(true);
    } finally {
      binary.cleanup();
    }
  });

  it('OpenCode fixture exits 64 when --model rides with --agent, serves the catalog otherwise', () => {
    const binary = makeFakeOpenCodeBinary();
    try {
      expect(run(binary.path, ['--version']).stdout.trim()).toBe('1.18.10');
      expect(run(binary.path, ['agent', 'list']).stdout).toContain('worker (subagent)');
      expect(JSON.parse(run(binary.path, ['debug', 'agent', 'hidden-system']).stdout).hidden).toBe(true);
      expect(JSON.parse(run(binary.path, ['debug', 'agent', 'build']).stdout).tools).toEqual({ bash: true });
      const bad = run(binary.path, ['--agent', 'x', '--model', 'y']);
      expect(bad.status).toBe(64);
      expect(bad.stderr).toContain('role XOR model');
      expect(run(binary.path, ['whatever']).status).toBe(64);
    } finally {
      binary.cleanup();
    }
  });

  it('generic hold answers probes, then holds until stdin closes', () => {
    const binary = makeFakeGenericHoldBinary('9.9');
    try {
      expect(run(binary.path, ['--version']).stdout.trim()).toBe('9.9');
      expect(run(binary.path, ['agent', 'list']).stdout).toContain('plan (primary)');
      expect(JSON.parse(run(binary.path, ['debug', 'agent', 'x']).stdout).name).toBe('x');
      expect(run(binary.path, ['acp']).status).toBe(0);
      expect(run(binary.path, []).stdout).toContain('generic agent running');
    } finally {
      binary.cleanup();
    }
  });
});
