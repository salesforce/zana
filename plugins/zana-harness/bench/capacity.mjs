import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
const { createSessionTools } = await import('../src/tools.ts');
const { ProgramCapacity } =
  await import('../../../apps/server/src/services/providers/server-program-capacity.ts');
const pool = new ProgramCapacity(),
  sessions = [],
  leases = new Set();
const tally = {
  attempted: 0,
  admitted: 0,
  denied: 0,
  successful: 0,
  stopped: 0,
  reads: 0,
  peak: 0,
  rss: 0,
  byThread: Array(8).fill(0),
  leaks: 0,
  ms: 0,
  p95ms: 0,
};
const dir = mkdtempSync(join(tmpdir(), 'zh-capacity-'));
const monitor = monitorEventLoopDelay({ resolution: 10 });
monitor.enable();
const started = performance.now();
try {
  for (let i = 0; i < 8; i++) {
    const owner = { i };
    const tools = createSessionTools({
      directory: mkdtempSync(join(dir, 'thread-')),
      mode: 'code-only',
      maxSeconds: 120,
      capacity: async (id, deadline) => {
        const yes = pool.change(owner, id, deadline, 4);
        if (deadline) {
          if (yes) {
            leases.add(id);
            tally.admitted++;
            tally.byThread[i]++;
          } else tally.denied++;
        } else leases.delete(id);
        tally.peak = Math.max(tally.peak, leases.size);
        return yes;
      },
      dynamicTools: [{ name: 'library_list', description: 'fixture', inputSchema: { type: 'object' } }],
      dispatch: async (_name, _args, signal) => {
        tally.reads++;
        await wait(165, undefined, { signal });
        return { success: true, contentItems: [{ type: 'inputText', text: '[]' }] };
      },
    });
    await tools.start();
    sessions.push(tools);
  }
  for (let round = 0; round < (process.argv.includes('--soak') ? 360 : 12); round++) {
    const ordered = [...sessions.slice(round % 8), ...sessions.slice(0, round % 8)];
    await Promise.all(
      ordered.map(async (s, i) => {
        const call = (n, args) =>
          s.tools
            .find((t) => t.name === n)
            .execute(args, new AbortController().signal, 'q' + round + '-' + i);
        tally.attempted++;
        const job = await call('zana_program', {
          background: true,
          timeout_ms: 90000,
          code: 'return (await tools.library_list({})).length',
        });
        if (round % 3 === 0 && i === 0) await call('jobs_stop', { id: job.id });
        const r = await call('jobs_output', { id: job.id, wait_ms: 4000 });
        if (r.status === 'done' && r.result === 0) tally.successful++;
        else if (r.status === 'stopped') tally.stopped++;
        else if (r.status !== 'failed') throw Error(r.status);
      }),
    );
    tally.rss = Math.max(tally.rss, process.memoryUsage().rss);
  }
  tally.leaks = leases.size;
  tally.ms = Math.round(performance.now() - started);
  tally.p95ms = Math.round(monitor.percentile(95) / 1e6);
  console.log(JSON.stringify(tally));
  if (
    tally.peak > 4 ||
    tally.leaks ||
    tally.successful + tally.stopped + tally.denied !== tally.attempted ||
    tally.byThread.includes(0)
  )
    process.exitCode = 1;
} finally {
  monitor.disable();
  await Promise.all(sessions.map((s) => s.close()));
  rmSync(dir, { recursive: true, force: true });
}
