import { describe, expect, it } from 'vitest';
import { buildForkDenySeccomp, CLONE_THREAD, SECCOMP_FILTER_UNSUPPORTED } from './plugin-sandbox-seccomp';

const ALLOW = 0x7fff0000;
const EPERM = 0x00050001;
const ENOSYS = 0x00050000 | 38;
const AUDIT = { x64: 0xc000003e, arm64: 0xc00000b7 } as const;
const NR = { x64: { fork: 57, vfork: 58, clone: 56, clone3: 435, read: 0, execve: 59, ptrace: 101, process_vm_readv: 310, process_vm_writev: 311 }, arm64: { clone: 220, clone3: 435, read: 63, execve: 221, ptrace: 117, process_vm_readv: 270, process_vm_writev: 271 } } as const;

/** Minimal classic-BPF interpreter for the opcodes the filter uses, over a `seccomp_data` of (arch, nr, args[0]). */
function evaluate(program: Buffer, data: { arch: number; nr: number; arg0?: number }): number {
  const word = (offset: number): number => {
    if (offset === 0) return data.nr >>> 0;
    if (offset === 4) return data.arch >>> 0;
    if (offset === 16) return (data.arg0 ?? 0) >>> 0;
    throw new Error(`unexpected load at ${offset}`);
  };
  let acc = 0;
  for (let pc = 0; pc < program.length / 8;) {
    const code = program.readUInt16LE(pc * 8);
    const jt = program.readUInt8(pc * 8 + 2);
    const jf = program.readUInt8(pc * 8 + 3);
    const k = program.readUInt32LE(pc * 8 + 4);
    if (code === 0x20) { acc = word(k); pc += 1; }
    else if (code === 0x15) pc += 1 + (acc === k ? jt : jf);
    else if (code === 0x35) pc += 1 + (acc >= k ? jt : jf);
    else if (code === 0x45) pc += 1 + ((acc & k) !== 0 ? jt : jf);
    else if (code === 0x06) return k;
    else throw new Error(`unexpected opcode ${code}`);
  }
  throw new Error('program fell off the end');
}

describe('fork-deny seccomp program', () => {
  it('returns nothing for an architecture it has no numbers for, and for a big-endian host', () => {
    expect(buildForkDenySeccomp('riscv64', 'LE')).toBeUndefined();
    expect(buildForkDenySeccomp('x64', 'BE')).toBeUndefined();
    expect(SECCOMP_FILTER_UNSUPPORTED).toMatch(/architecture/);
  });

  it('defaults to the host architecture', () => {
    const host = buildForkDenySeccomp();
    expect(host === undefined || host.length % 8 === 0).toBe(true);
  });

  for (const arch of ['x64', 'arm64'] as const) {
    describe(arch, () => {
      const program = buildForkDenySeccomp(arch, 'LE')!;
      const audit = AUDIT[arch];
      const nr = NR[arch] as Record<string, number>;
      const run = (call: number, arg0?: number, archValue = audit) => evaluate(program, { arch: archValue, nr: call, arg0 });

      it('is a whole number of 8-byte sock_filter entries', () => {
        expect(program.length % 8).toBe(0);
        expect(program.length / 8).toBeLessThanOrEqual(255);
      });

      it('allows ordinary syscalls, including execve (bubblewrap runs the worker with the filter loaded)', () => {
        expect(run(nr.read)).toBe(ALLOW);
        expect(run(nr.execve)).toBe(ALLOW);
      });

      it('denies a process clone with EPERM and allows a thread clone', () => {
        expect(run(nr.clone, 0x00000011)).toBe(EPERM); // SIGCHLD, as fork() issues it
        expect(run(nr.clone, 0x00004111)).toBe(EPERM); // CLONE_VM | CLONE_VFORK | SIGCHLD, as posix_spawn issues it
        expect(run(nr.clone, CLONE_THREAD | 0x0f00)).toBe(ALLOW);
      });

      it('denies ptrace and process_vm_readv/writev, so the worker cannot drive another process in its namespace', () => {
        for (const call of [nr.ptrace, nr.process_vm_readv, nr.process_vm_writev]) expect(run(call)).toBe(EPERM);
      });

      it('answers clone3 with ENOSYS so glibc falls back to clone (EPERM would break thread creation)', () => {
        expect(run(nr.clone3)).toBe(ENOSYS);
      });

      it('denies every call from any other architecture', () => {
        expect(run(nr.read, 0, 0x40000003)).toBe(EPERM); // AUDIT_ARCH_I386, the int 0x80 route
        expect(run(nr.read, 0, 0)).toBe(EPERM);
      });
    });
  }

  it('x86_64: denies fork and vfork, and the whole x32 syscall range', () => {
    const program = buildForkDenySeccomp('x64', 'LE')!;
    const run = (call: number) => evaluate(program, { arch: AUDIT.x64, nr: call });
    expect(run(NR.x64.fork)).toBe(EPERM);
    expect(run(NR.x64.vfork)).toBe(EPERM);
    expect(run(0x40000000 | NR.x64.clone)).toBe(EPERM);
    expect(run(0x40000000 | NR.x64.read)).toBe(EPERM);
  });
});
