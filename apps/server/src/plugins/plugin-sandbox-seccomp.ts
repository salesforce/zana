import { arch as osArch, endianness } from 'node:os';

/**
 * seccomp filter for the Linux plugin worker (#1214 PR 3). bubblewrap loads it with `--seccomp <fd>` just before it
 * executes the worker, so the worker's own `execve` is not affected.
 *
 * What it does: the Seatbelt profile's `(deny process-fork)` for a plugin with no exec grant. `fork`, `vfork` and
 * `clone` without CLONE_THREAD fail with EPERM, so the worker cannot start a child process and keep running. Threads
 * (`clone` with CLONE_THREAD: libuv's pool, `worker_threads`) stay allowed. `ptrace` and `process_vm_readv/writev` fail
 * too: bubblewrap's pid-1 init shares the worker's user namespace and uid, and a worker that could drive it would make
 * it fork without this filter.
 *
 * What it cannot do: filter by program path. A seccomp program sees syscall numbers and integer arguments, never the
 * string `execve` is given. A worker can still `execve` over itself; with no fork it cannot keep running next to the
 * program it started. Per-path exec filtering needs Landlock (design doc, plugin-sandbox/plan.md).
 *
 * Fail closed: any other architecture, and the x32 syscall range on x86_64, is denied outright. An architecture this
 * module has no numbers for gets no filter (`undefined`), and the launcher refuses the plugin instead of starting it
 * unfiltered.
 */

const BPF_LD_W_ABS = 0x20; // BPF_LD | BPF_W | BPF_ABS
const BPF_JMP_JEQ_K = 0x15; // BPF_JMP | BPF_JEQ | BPF_K
const BPF_JMP_JGE_K = 0x35; // BPF_JMP | BPF_JGE | BPF_K
const BPF_JMP_JSET_K = 0x45; // BPF_JMP | BPF_JSET | BPF_K
const BPF_RET_K = 0x06; // BPF_RET | BPF_K

const SECCOMP_RET_ALLOW = 0x7fff0000;
const SECCOMP_RET_ERRNO = 0x00050000;
const EPERM = 1;
const ENOSYS = 38;

const OFFSET_NR = 0;
const OFFSET_ARCH = 4;
const OFFSET_ARG0_LOW = 16; // seccomp_data.args[0], low 32 bits (little endian)

/** `clone` flag that makes a new thread instead of a new process. */
export const CLONE_THREAD = 0x00010000;
/** x86_64 only: syscalls with this bit set are the x32 ABI, whose numbers the filter does not list. */
const X32_SYSCALL_BIT = 0x40000000;

interface SeccompArch {
  /** AUDIT_ARCH_* value of `seccomp_data.arch`. */
  audit: number;
  /** Syscalls that always fail with EPERM: process creation (`fork`, `vfork`) and ways to drive another process. */
  denied: readonly number[];
  clone: number;
  clone3: number;
  x32?: boolean;
}

const ARCHES: Readonly<Record<string, SeccompArch>> = {
  // fork 57, vfork 58, ptrace 101, process_vm_readv 310, process_vm_writev 311
  x64: { audit: 0xc000003e, denied: [57, 58, 101, 310, 311], clone: 56, clone3: 435, x32: true },
  // no fork or vfork; ptrace 117, process_vm_readv 270, process_vm_writev 271
  arm64: { audit: 0xc00000b7, denied: [117, 270, 271], clone: 220, clone3: 435 }
};

type Target = 'allow' | 'eperm' | 'enosys' | 'clone-flags';

interface Instruction {
  code: number;
  k: number;
  /** Where to continue when the test is true / false; `next` falls through to the following instruction. */
  yes?: Target | 'next';
  no?: Target | 'next';
}

export const SECCOMP_FILTER_UNSUPPORTED = 'seccomp filter is not available for this CPU architecture';

/** The filter for `arch` (a Node `os.arch()` name), as the raw `struct sock_filter[]` bubblewrap reads. */
export function buildForkDenySeccomp(arch: string = osArch(), byteOrder: 'LE' | 'BE' = endianness()): Buffer | undefined {
  const spec = ARCHES[arch];
  if (!spec || byteOrder !== 'LE') return undefined;
  const program: Instruction[] = [
    { code: BPF_LD_W_ABS, k: OFFSET_ARCH },
    { code: BPF_JMP_JEQ_K, k: spec.audit, yes: 'next', no: 'eperm' },
    { code: BPF_LD_W_ABS, k: OFFSET_NR },
    ...(spec.x32 ? [{ code: BPF_JMP_JGE_K, k: X32_SYSCALL_BIT, yes: 'eperm', no: 'next' } as Instruction] : []),
    ...spec.denied
      .map((nr): Instruction => ({ code: BPF_JMP_JEQ_K, k: nr, yes: 'eperm', no: 'next' })),
    // glibc 2.34+ tries clone3 first and falls back to clone only on ENOSYS, so EPERM here would break thread creation.
    { code: BPF_JMP_JEQ_K, k: spec.clone3, yes: 'enosys', no: 'next' },
    { code: BPF_JMP_JEQ_K, k: spec.clone, yes: 'clone-flags', no: 'allow' }
  ];
  // Epilogue, in a fixed order the labels below point at.
  const epilogue: Array<{ label: Target; code: number; k: number }> = [
    { label: 'allow', code: BPF_RET_K, k: SECCOMP_RET_ALLOW },
    { label: 'eperm', code: BPF_RET_K, k: SECCOMP_RET_ERRNO | EPERM },
    { label: 'enosys', code: BPF_RET_K, k: SECCOMP_RET_ERRNO | ENOSYS }
  ];
  // clone-flags: allowed when CLONE_THREAD is set, EPERM otherwise.
  const cloneFlags: Instruction[] = [
    { code: BPF_LD_W_ABS, k: OFFSET_ARG0_LOW },
    { code: BPF_JMP_JSET_K, k: CLONE_THREAD, yes: 'allow', no: 'eperm' }
  ];
  const all: Instruction[] = [...program, ...cloneFlags, ...epilogue.map((entry) => ({ code: entry.code, k: entry.k }))];
  const labelIndex: Record<Target, number> = {
    'clone-flags': program.length,
    allow: program.length + cloneFlags.length,
    eperm: program.length + cloneFlags.length + 1,
    enosys: program.length + cloneFlags.length + 2
  };
  const out = Buffer.alloc(all.length * 8);
  all.forEach((instruction, index) => {
    const offsetOf = (target: Target | 'next' | undefined): number => {
      if (target === undefined || target === 'next') return 0;
      return labelIndex[target] - index - 1;
    };
    out.writeUInt16LE(instruction.code, index * 8);
    out.writeUInt8(offsetOf(instruction.yes), index * 8 + 2);
    out.writeUInt8(offsetOf(instruction.no), index * 8 + 3);
    out.writeUInt32LE(instruction.k >>> 0, index * 8 + 4);
  });
  return out;
}
