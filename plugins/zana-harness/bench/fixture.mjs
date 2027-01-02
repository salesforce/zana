import { readFileSync } from 'node:fs';
import { createSessionTools } from '../src/tools.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { forward } from './upstream.mjs';
export const revision = 'ac5d62512f369d487caca0da3648238f9300bcac';
export const schemaVersion = 1;
export const catalog = ['schedule_list', 'schedule_runs', 'library_list'].map((name, i) => ({
  name,
  description: [
    'All schedules with id, name and enabled.',
    'Unresolved runs. Every row is open. Count by scheduleId. Request limit 100 and check truncated.',
    'List Library documents with title, relPath, summary and tags.',
  ][i],
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: i === 1 ? { limit: { type: 'integer', minimum: 1, maximum: 100 } } : {},
  },
}));
export function fixture(seed, n = 190) {
  const schedules = Array.from({ length: 20 + seed }, (_, i) => ({
    id: String(i),
    name: 'Job' + i,
    enabled: (i + seed) % 3 !== 1,
  }));
  const rows = Array.from({ length: 96 }, (_, i) => ({
    scheduleId: String(i < 60 ? (i * 7 + seed) % 20 : i < 81 ? 1 + seed * 3 : 6 + seed * 2),
    runId: 'R' + i,
    reason: i % 3 === 0 ? 'timeout' : 'no-report',
    outcome: 'incomplete',
    open: true,
    message: 'No result was delivered before the scheduled completion deadline.',
  }));
  const docs = Array.from({ length: n }, (_, i) => ({
    title: 'Study ' + i,
    relPath: 'notes/study-' + i + '.md',
    summary: 'Project research on resource use and accuracy for subject number ' + i + '.',
    tags: [
      i === 99 + seed ? 'orchid' : 'other',
      i % 7 === seed % 7 ? 'review' : 'draft',
      i % (4 + (seed % 2)) === 0 ? 'performance' : 'analysis',
    ],
  }));
  if (seed % 2) {
    schedules.reverse();
    rows.reverse();
    docs.reverse();
  }
  const enabled = schedules.filter((s) => s.enabled);
  const [name, count] = enabled
    .map((s) => [s.name, rows.filter((r) => r.scheduleId === s.id).length])
    .sort((a, b) => b[1] - a[1])[0];
  return {
    schedules,
    rows,
    docs,
    expected: {
      simple: String(enabled.length),
      join: name + '=' + count,
      intersect: String(
        docs.filter((d) => d.tags.includes('review') && d.tags.includes('performance')).length,
      ),
    },
  };
}
export const reply = (text, success = true) => ({ success, contentItems: [{ type: 'inputText', text }] });
export async function session(directory, arm, seed, emit, n = 190) {
  const { rows, schedules, docs, expected } = fixture(seed, n);
  const context = new AsyncLocalStorage();
  const dispatch = async (name, input) => {
    if (
      !catalog.some((t) => t.name === name) ||
      Object.keys(input).some((k) => name !== 'schedule_runs' || !['state', 'limit'].includes(k)) ||
      ('state' in input && input.state !== 'open')
    )
      throw Error('Outside fixture');
    const part = rows.slice(0, Math.min(100, input.limit ?? 50));
    const data =
      name === 'schedule_list'
        ? { count: schedules.length, schedules }
        : name === 'library_list'
          ? docs
          : { rows: part, total: rows.length, truncated: part.length < rows.length };
    context.getStore()?.push(data.truncated ? 'partial' : name);
    return reply(JSON.stringify(data));
  };
  const resource = arm.startsWith('bb')
    ? await forward(directory, catalog, dispatch, arm === 'bb-text')
    : createSessionTools({
        directory,
        mode: ['direct', 'read-control'].includes(arm) ? 'direct' : 'code-only',
        dynamicTools: process.env.ZANA_BENCH_CATALOG
          ? JSON.parse(readFileSync(process.env.ZANA_BENCH_CATALOG, 'utf8'))
          : catalog,
        discoverActions: arm === 'discover',
        dispatch,
      });
  await resource.start();
  const dynamicTools = resource.tools
    .filter((t) => arm !== 'reduced' || t.name === 'zana_program')
    .map(({ name, description, inputSchema }) => ({ type: 'function', name, description, inputSchema }));
  async function call(a) {
    const reads = [];
    return context.run(reads, async () => {
      let result;
      try {
        if (!dynamicTools.some((t) => t.name === a.tool)) throw Error();
        const tool = resource.tools.find((t) => t.name === a.tool);
        const v = await tool.execute(a.arguments || {}, new AbortController().signal, a.callId);
        result = v?.contentItems ? v : reply(JSON.stringify(v));
      } catch {
        result = reply('Unavailable in this read-only fixture', false);
      }
      emit({
        tool: dynamicTools.some((t) => t.name === a.tool) ? a.tool : 'unknown',
        reads,
        success: result.success,
        bytes: Buffer.byteLength(result.contentItems[0].text),
        at: Date.now(),
      });
      return result;
    });
  }
  return { dynamicTools, call, resource, expected, docs };
}
