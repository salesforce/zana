import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
const { createSessionTools } = await import('../src/tools.ts');
const directory = mkdtempSync(join(tmpdir(), 'zh-long-'));
const slots = new Set();
let reads = 0;
const tools = createSessionTools({
  directory,
  mode: 'code-only',
  maxSeconds: 90,
  capacity: async (id, deadline) => {
    if (deadline) slots.add(id);
    else slots.delete(id);
    return true;
  },
  dynamicTools: [{ name: 'library_list', description: 'read', inputSchema: { type: 'object' } }],
  dispatch: async () => {
    reads++;
    await wait(61500);
    return { success: true, contentItems: [{ type: 'inputText', text: '[]' }] };
  },
});
let peak = 0;
const start = Date.now(),
  ticker = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 100);
try {
  await tools.start();
  const call = (name, input) =>
    tools.tools.find((t) => t.name === name).execute(input, new AbortController().signal, 'test-' + name);
  const job = await call('zana_program', {
    timeout_ms: 80000,
    background: true,
    code: 'return (await tools.library_list({})).length',
  });
  let result;
  do {
    await wait(200);
    result = await call('jobs_output', { id: job.id });
  } while (result.status === 'running' && Date.now() - start < 90000);
  console.log(JSON.stringify({ result, ms: Date.now() - start, reads, peak, leases: slots.size }));
  if (result.status !== 'done' || result.result !== 0 || reads !== 1 || slots.size) process.exitCode = 1;
} finally {
  clearInterval(ticker);
  await tools.close();
  rmSync(directory, { recursive: true, force: true });
}
