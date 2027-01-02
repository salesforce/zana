import { expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionTools } from './tools.js';

const list = [
  'library_list',
  'library_read',
  'library_write',
  'library_remove',
  'schedule_get',
  'schedule_dismiss',
  'schedule_update',
  'schedule_retry',
  'schedule_reload',
  'goal_create',
  'goal_list',
  'list_projects',
  'ask_user_question',
  'required',
  'schedule_run_now',
  'external',
  'external',
];
const declarations = list.map((name) => ({
  name,
  description: name + ' ' + 'Read the required arguments before invoking this action. '.repeat(6),
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  ...(name === 'schedule_run_now' || name === 'required' ? { alwaysListed: true as const } : {}),
  ...(name === 'external' ? { programNamespace: 'extra' } : {}),
}));
const signal = new AbortController().signal;
async function setup(
  fn: (
    tools: ReturnType<typeof createSessionTools>['tools'],
    dispatch: ReturnType<typeof vi.fn>,
  ) => Promise<void>,
  mode: 'code-only' | 'both' | 'direct' = 'code-only',
  dynamicTools = declarations,
) {
  const directory = mkdtempSync(join(tmpdir(), 'zh-discovery-'));
  const dispatch = vi.fn(async () => ({
    success: true,
    contentItems: [{ type: 'inputText', text: 'ok' }],
  }));
  const session = createSessionTools({ mode, dynamicTools, dispatch, directory, discoverActions: true });
  try {
    await session.start();
    await fn(session.tools, dispatch);
  } finally {
    await session.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
it('discovers bounded pages, preserves required actions and dispatches exactly one original name', () =>
  setup(async (tools, dispatch) => {
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'jobs_stop',
        'script_output',
        'ask_user_question',
        'required',
        'schedule_run_now',
        'zana_program',
      ]),
    );
    expect(names).not.toContain('library_write');
    const discover = tools.find((t) => t.name === 'zana_discover')!;
    const invoke = tools.find((t) => t.name === 'zana_action')!;
    const describe = (q: Record<string, unknown>) => discover.execute(q, signal, 'd');
    const first = (await describe({})) as { nextOffset: number; actions: { name: string }[] };
    expect(first.actions).toHaveLength(8);
    expect(first.nextOffset).toBe(8);
    expect(await describe({ offset: 8 })).toMatchObject({ nextOffset: null });
    expect(await describe({ group: 'absent' })).toEqual({ actions: [], nextOffset: null });
    expect(await describe({ group: 'library', name: 'library_write' })).toMatchObject({
      inputSchema: { type: 'object' },
    });
    for (const args of [
      { group: 'agents', name: 'library_write' },
      { name: 'required' },
      { offset: -1 },
      { name: 'external' },
    ])
      expect(await describe(args)).toMatchObject({ success: false });
    for (const args of [
      { name: '__proto__', input: {} },
      { name: 'library_write' },
      { name: 'required', input: {} },
    ])
      expect(await invoke.execute(args, signal, 'bad')).toMatchObject({ success: false });
    expect(dispatch).not.toHaveBeenCalled();
    expect(invoke.displayName!({ name: 'library_write' })).toBe('library_write');
    expect(invoke.displayName!({ name: 'unknown' })).toBe('zana_action');
    await invoke.execute({ name: 'library_write', input: { id: 'item' } }, signal, 'c');
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('library_write', { id: 'item' }, signal, 'c');
    dispatch.mockRejectedValueOnce(new Error('permission revoked'));
    await expect(invoke.execute({ name: 'library_write', input: {} }, signal, 'd')).rejects.toThrow(
      'permission revoked',
    );
    await expect(discover.execute({}, AbortSignal.abort(), 'x')).rejects.toThrow();
  }));
it('preserves mixed and direct modes and avoids collisions', async () => {
  for (const mode of ['both', 'direct'] as const)
    await setup(async (tools) => expect(tools.some((t) => t.name === 'library_write')).toBe(true), mode);
  await setup(
    async (tools) => expect(tools.some((t) => t.name === 'library_write')).toBe(true),
    'code-only',
    [...declarations, { ...declarations[0]!, name: 'zana_action' }],
  );
  await setup(
    async (tools) => expect(tools.some((t) => t.name === 'zana_action')).toBe(false),
    'code-only',
    declarations.slice(0, 2),
  );
});
it('keeps actions out of programs and returns an identical index for the same set', async () => {
  const results: unknown[] = [];
  for (const entries of [declarations, [...declarations].reverse()])
    await setup(
      async (tools, dispatch) => {
        results.push(await tools.find((t) => t.name === 'zana_discover')!.execute({}, signal, 'd'));
        expect(
          await tools
            .find((t) => t.name === 'zana_program')!
            .execute({ code: 'return typeof tools.zana_action' }, signal, 'p'),
        ).toMatchObject({success:false,contentItems:[{text:expect.stringContaining('Unknown tool')}]});
        expect(dispatch).not.toHaveBeenCalled();
      },
      'code-only',
      entries,
    );
  expect(results[0]).toEqual(results[1]);
});
