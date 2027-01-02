import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createSessionTools, type SessionToolsOptions } from './tools.js';

const rows = [{ title: 'Note', relPath: 'n.md', tags: ['first'], private: 'sensitive' }];
const reply = (data: unknown) => ({
  success: true,
  contentItems: [{ type: 'inputText', text: JSON.stringify(data) }],
});
const declarations = [
  'schedule_list',
  'schedule_runs',
  'library_list',
  'inbox_search',
  'schedule_retry',
  'reviews',
  'ask_user_question',
].map((name) => ({
  name,
  inputSchema: { type: 'object' },
  description: name,
  ...(name === 'reviews' ? { programNamespace: 'review' } : {}),
}));
const dispatch = vi.fn<SessionToolsOptions['dispatch']>(async (name) => {
  if (name === 'library_list') return reply(rows);
  if (name === 'program.review.reviews') return reply({ matching: true });
  if (name === 'schedule_list')
    return reply({ count: 1, schedules: [{ id: '1', enabled: true, name: 'Morning' }] });
  if (name === 'inbox_search')
    return reply({ hasMore: true, entries: [{ id: 'i', ts: 3, comments: 'secret' }] });
  return reply({ total: 1, truncated: false, rows: [{ scheduleId: '1', runId: 'a', outcome: 'error' }] });
});
let dir: string;
let resource: ReturnType<typeof createSessionTools>;
const open = (mode: SessionToolsOptions['mode'] = 'code-only', onOpenWork?: (v: boolean) => void) => {
  resource = createSessionTools({ dynamicTools: declarations, directory: dir, mode, dispatch, onOpenWork });
  return resource.start();
};
const call = (name: string, input: Record<string, unknown>, id: string = randomUUID()) =>
  resource.tools.find((t) => t.name === name)!.execute(input, new AbortController().signal, id);
const program = (code: string) => call('zana_program', { code });
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'zh-program-'));
  dispatch.mockClear();
  await open();
});
afterEach(async () => {
  await resource.close();
  rmSync(dir, { recursive: true, force: true });
});
it('hides authorized reads only and scopes namespaced calls through host policy', async () => {
  expect(resource.tools.map((t) => t.name)).not.toContain('reviews');
  expect(resource.tools.map((t) => t.name)).toContain('schedule_retry');
  expect(await program('return api()')).toEqual(['inbox', 'library', 'review', 'scheduler']);
  expect(await program('return api("scheduler").map(t=>t.name)')).toEqual([
    'schedule_list',
    'schedule_runs',
  ]);
  const result = await program(
    'const [docs,review]=await Promise.all([tools.library_list({}),tools.reviews({})]);return [docs[0].title,!!docs[0].private,review.matching]',
  );
  expect(result).toEqual(['Note', false, true]);
  expect(dispatch.mock.calls.map((c) => c[0])).toEqual(['library_list', 'program.review.reviews']);
  expect(await program('return (await tools.schedule_runs({limit:10})).rows.length')).toBe(1);
  expect(dispatch.mock.calls.at(-1)?.[1]).toEqual({ state: 'open', limit: 10 });
});
it('preserves mixed/direct modes and handles normal tool results', async () => {
  await resource.close();
  await open('both');
  expect(await call('library_list', {})).toEqual(reply(rows));
  expect(await program('return 7')).toBe(7);
  await resource.close();
  await open('direct');
  expect(resource.tools.map((t) => t.name)).toEqual([...declarations.map((t) => t.name), 'script_output']);
});
it('rejects unsupported tools, scope escalation, input errors and caught failed reads', async () => {
  for (const code of [
    'return tools.schedule_retry({})',
    'return tools.reviews({threadId:"other"})',
    'return tools.schedule_list({allProjects:true})',
    'try{await tools.library_list({projectId:"other"})}catch{}return 0',
    'return tools.inbox_search({limit:200})',
  ])
    expect(await program(code)).toMatchObject({ success: false });
  expect(await call('zana_program', { code: '', hidden: true })).toMatchObject({ success: false });
  expect(dispatch).not.toHaveBeenCalled();
  dispatch.mockResolvedValueOnce(reply({ count: 2, schedules: [] }));
  expect(await program('return tools.schedule_list({})')).toMatchObject({ success: false });
});
it('persists per-thread state and rolls back partial or failed programs', async () => {
  await program('store("a",42);return 1');
  expect(await program('store("a",10);return (await tools.inbox_search({})).entries')).toEqual({
    partial: true,
    value: [{ id: 'i', ts: 3 }],
  });
  expect(await program('store("a",1);throw Error("rollback")')).toMatchObject({ success: false });
  await resource.close();
  await open();
  expect(await program('return load("a")')).toBe(42);
});
it('saves, searches and expires outputs without re-running tools', async () => {
  const value = (await program('await tools.library_list({});return "z".repeat(9200)+"needle"')) as {
    outputId: string;
  };
  await resource.close();
  await open();
  expect(await call('script_output', { id: value.outputId, search: 'needle' })).toMatchObject({
    text: 'needle"',
    nextOffset: null,
  });
  expect(await call('script_output', { id: value.outputId, search: 'absent' })).toEqual({ found: false });
  expect(await call('script_output', { id: value.outputId })).toMatchObject({
    offset: 0,
    nextOffset: 2048,
  });
  expect(await call('script_output', { id: '../../secret' })).toMatchObject({ success: false });
  for (let i = 0; i < 20; i++) await program('return "y".repeat(9000)');
  expect(await call('script_output', { id: value.outputId })).toMatchObject({ success: false });
  expect(dispatch).toHaveBeenCalledOnce();
});
it('admits idempotent background work, signals open work and supports stop', async () => {
  await resource.close();
  const updates = vi.fn();
  await open('code-only', updates);
  const input = { code: 'return (await tools.library_list({})).length', background: true };
  const job = (await call('zana_program', input, 'first')) as { id: string };
  await vi.waitFor(async () =>
    expect(await call('jobs_output', { id: job.id })).toMatchObject({ status: 'done', result: 1 }),
  );
  expect(await call('zana_program', input, 'first')).toEqual({ id: job.id, status: 'done' });
  expect(dispatch).toHaveBeenCalledOnce();
  expect(dispatch.mock.calls[0]?.[4]).toBe(job.id);
  expect(updates.mock.calls).toEqual([[true], [false]]);
  dispatch.mockImplementationOnce(async () => new Promise(() => {}));
  const next = (await call('zana_program', input)) as { id: string };
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
  expect(await call('jobs_stop', { id: next.id })).toMatchObject({ status: 'stopped' });
  expect(await call('jobs_list', {})).toHaveLength(2);
  expect(await call('jobs_output', { id: randomUUID() })).toMatchObject({ success: false });
});
it('replays journaled reads, rejects uncertain calls and expires overdue jobs on startup', async () => {
  await resource.close();
  const db = new DatabaseSync(join(dir, 'programs.sqlite'));
  const cases = ['done', 'failed', 'failed'].map((status, i) => {
    const id = randomUUID();
    db.prepare("INSERT INTO jobs VALUES(?,?,?,'{}',0,?,'running',NULL)").run(
      id,
      id,
      'return (await tools.library_list({})).length',
      i === 2 ? 0 : Date.now() + 20000,
    );
    db.prepare('INSERT INTO reads VALUES(?,0,?,?)').run(
      id,
      JSON.stringify(['library_list', {}]),
      i === 1 ? null : JSON.stringify(rows),
    );
    return { id, status };
  });
  db.close();
  await open();
  for (const c of cases)
    await vi.waitFor(async () => expect(await call('jobs_output', { id: c.id })).toMatchObject(c));
  expect(dispatch).not.toHaveBeenCalled();
});
it('refuses a link to a database outside the session', async () => {
  await resource.close();
  const db = join(dir, 'programs.sqlite');
  rmSync(db);
  writeFileSync(join(dir, 'other'), '');
  symlinkSync(join(dir, 'other'), db);
  expect(() => open()).toThrow('Unsafe program database');
});

it('does not overwrite state when a restored read was partial', async () => {
  await resource.close();
  const db = new DatabaseSync(join(dir, 'programs.sqlite'));
  const id = randomUUID();
  db.prepare("INSERT INTO jobs VALUES(?,?,?,'{}',0,?,'running',NULL)").run(
    id,
    id,
    'await tools.inbox_search({});store("dirty",true);return 0',
    Date.now() + 20000,
  );
  db.prepare('INSERT INTO reads VALUES(?,0,?,?)').run(
    id,
    JSON.stringify(['inbox_search', {}]),
    JSON.stringify({ entries: [], hasMore: true }),
  );
  db.close();
  await open();
  await vi.waitFor(async () =>
    expect(await call('jobs_output', { id })).toMatchObject({
      status: 'done',
      result: { partial: true, value: 0 },
    }),
  );
  expect(await program('return load("dirty") ?? false')).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
});

it.each([51199, 51200, 51201, 262144, 262145, 1048576, 2097153])(
  'preserves a %i-byte direct JSON reply across the Pi cutoff',
  async (bytes) => {
    await resource.close();
    await open('direct');
    const data = { padding: '', tail: '[.*] exact marker' };
    data.padding = 'z'.repeat(bytes - Buffer.byteLength(JSON.stringify(data)));
    const raw = reply(data);
    dispatch.mockResolvedValueOnce(raw);
    const result = (await call('library_list', {})) as typeof raw;
    const text = result.contentItems[0]!.text;
    const parsed = JSON.parse(text);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(51200);
    if (bytes <= 51200) expect(parsed).toEqual(data);
    else {
      expect(parsed).toMatchObject({ truncated: true, bytes, outputId: expect.any(String) });
      expect(parsed.preview).not.toContain(data.tail);
      await resource.close();
      await open('direct');
      expect(await call('script_output', { id: parsed.outputId, grep: data.tail })).toMatchObject({
        found: true,
        text: data.tail + '"}',
      });
      expect(await call('script_output', { id: parsed.outputId, search: 'z.*marker' })).toEqual({
        found: false,
      });
    }
    expect(dispatch).toHaveBeenCalledOnce();
  },
);

it('keeps literal-search and UTF-8 pages bounded, reconstructs full JSON and isolates threads', async () => {
  const raw = reply([{ text: '文🎉'.repeat(9600), tail: 'literal+?' }]);
  dispatch.mockResolvedValueOnce(raw);
  const result = (await call('schedule_retry', {})) as typeof raw;
  const { outputId: id } = JSON.parse(result.contentItems[0]!.text);
  const otherDir = mkdtempSync(join(tmpdir(), 'zh-other-'));
  const other = createSessionTools({
    directory: otherDir,
    dynamicTools: declarations,
    mode: 'direct',
    dispatch,
  });
  try {
    await other.start();
    const read = other.tools.find((tool) => tool.name === 'script_output')!;
    expect(await read.execute({ id }, new AbortController().signal, 'other')).toMatchObject({
      success: false,
    });
  } finally {
    await other.close();
    rmSync(otherDir, { recursive: true, force: true });
  }
  let offset: number | null = 0;
  let full = '';
  while (offset !== null) {
    const part = (await call('script_output', { id, offset, max_bytes: 8191 })) as {
      text: string;
      nextOffset: number | null;
    };
    expect(Buffer.byteLength(part.text)).toBeLessThanOrEqual(8191);
    expect(part.text.length).toBeGreaterThan(0);
    expect(part.text).not.toContain('�');
    full += part.text;
    offset = part.nextOffset;
  }
  expect(full).toEqual(raw.contentItems[0]?.text);
  expect(await call('script_output', { id, search: 'literal+?' })).toMatchObject({ found: true });
  expect(await call('script_output', { id, grep: 'a', search: 'b' })).toMatchObject({ success: false });
  for (const invalid of [
    { max_bytes: 3 },
    { max_bytes: 32769 },
    { offset: -1 },
    { search: 'a'.repeat(257) },
  ]) {
    expect(await call('script_output', { id, ...invalid })).toMatchObject({ success: false });
  }
  expect(dispatch).toHaveBeenCalledOnce();
});

it('respects line limits and preserves failed replies while bounding retained data', async () => {
  await resource.close();
  await open('direct');
  const text = 'a\n'.repeat(2100) + '⚙';
  dispatch.mockResolvedValueOnce({ success: false, contentItems: [{ type: 'inputText', text }] });
  const failure = (await call('library_list', {})) as ReturnType<typeof reply>;
  expect(failure.success).toBe(false);
  const { outputId: id } = JSON.parse(failure.contentItems[0]!.text);
  expect(await call('script_output', { id, search: '⚙' })).toMatchObject({ text: '⚙' });
  dispatch.mockResolvedValueOnce('x'.repeat(16 * 1024 * 1024 + 1));
  expect(await call('library_list', {})).toMatchObject({ success: false });
});

it('detaches an in-flight program without reissuing its nested call and retains completion until acknowledged', async () => {
  await resource.close();
  const events = vi.fn();
  const onOpenWork = vi.fn();
  const reopen = async () => {
    resource = createSessionTools({
      dynamicTools: declarations,
      directory: dir,
      mode: 'code-only',
      dispatch,
      onJob: events,
      onOpenWork,
    });
    await resource.start();
  };
  await reopen();
  let resume!: (value: unknown) => void;
  dispatch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resume = resolve;
      }),
  );
  const result = (await call(
    'zana_program',
    {
      code: 'return (await tools.library_list()).length',
      description: 'Reading the Library',
      yield_after_ms: 60,
    },
    'yield1',
  )) as { id: string };
  expect(result.id).toEqual(expect.any(String));
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce());
  expect(dispatch.mock.calls[0]?.[4]).toBe(result.id);
  expect(events).toHaveBeenCalledWith({
    id: result.id,
    description: 'Reading the Library',
    status: 'running',
  });
  resume(reply(rows));
  await vi.waitFor(() =>
    expect(events).toHaveBeenCalledWith(expect.objectContaining({ id: result.id, status: 'done' })),
  );
  expect(onOpenWork.mock.calls).toEqual([[false], [true]]);
  expect(await call('jobs_output', { id: result.id })).toMatchObject({ status: 'done', result: 1 });
  expect(await resource.stopJob(result.id)).toBe(false);
  expect(await resource.stopJob(randomUUID())).toBe(false);
  await resource.close();
  events.mockClear();
  await reopen();
  expect(events).toHaveBeenCalledOnce();
  expect(events).toHaveBeenCalledWith(expect.objectContaining({ status: 'done', id: result.id }));
  resource.ackJob(result.id);
  expect(onOpenWork).toHaveBeenLastCalledWith(false);
  await resource.close();
  events.mockClear();
  await reopen();
  expect(events).not.toHaveBeenCalled();
  expect(dispatch).toHaveBeenCalledOnce();
});

it('supports foreground-only execution, immediate yield, and an explicit stop', async () => {
  const result = await call('zana_program', {
    code: 'return (await tools.library_list()).length',
    yield_after_ms: null,
  });
  expect(result).toBe(1);
  expect(dispatch.mock.calls[0]?.[4]).toBeUndefined();
  expect(await call('jobs_list', {})).toEqual([]);
  dispatch.mockImplementationOnce(async () => new Promise(() => {}));
  const job = (await call('zana_program', {
    code: 'return await tools.library_list()',
    yield_after_ms: 0,
    description: 'Reading notes',
  })) as { id: string };
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
  expect(await resource.stopJob(job.id)).toBe(true);
  expect(await resource.stopJob(job.id)).toBe(false);
  expect(await call('jobs_output', { id: job.id })).toMatchObject({ status: 'stopped' });
  for (const extra of [
    { description: 'x'.repeat(81) },
    { description: 'bad\nline' },
    { yield_after_ms: 60001 },
    { yield_after_ms: -1 },
  ]) {
    expect(await call('zana_program', { code: 'return 1', ...extra })).toMatchObject({ success: false });
  }
});

it('does not promote an interrupted foreground program or re-run unknown calls', async () => {
  await resource.close();
  const db = new DatabaseSync(join(dir, 'programs.sqlite'));
  const id = randomUUID();
  db.prepare("INSERT INTO jobs VALUES(?,?,?,'{}',0,?,'running',NULL)").run(
    id,
    id,
    'return tools.library_list()',
    Date.now() + 60000,
  );
  db.prepare('INSERT INTO job_meta VALUES (?, ?, 1, 0)').run(id, 'Still attached');
  db.close();
  await open();
  expect(await call('jobs_list', {})).toEqual([]);
  expect(dispatch).not.toHaveBeenCalled();
  const hint = await program('return library');
  expect(hint).toMatchObject({
    success: false,
    contentItems: [{ text: expect.stringMatching(/api.*tools.*load/) }],
  });
});

it.each(['direct', 'code-only'] as const)(
  'stops persisted jobs before any read on %s recovery and replays pending events',
  async (mode) => {
    await resource.close();
    const db = new DatabaseSync(join(dir, 'programs.sqlite'));
    const id = randomUUID();
    db.prepare("INSERT INTO jobs VALUES(?,?,?,'{}',0,?,'running',NULL)").run(
      id,
      id,
      'return tools.library_list()',
      Date.now() + 50000,
    );
    db.close();
    const onJob = vi.fn();
    resource = createSessionTools({ dynamicTools: declarations, mode, directory: dir, dispatch, onJob });
    await resource.start(mode !== 'direct');
    expect(onJob).toHaveBeenCalledWith(expect.objectContaining({ id, status: 'stopped' }));
    await resource.close();
    onJob.mockClear();
    resource = createSessionTools({
      dynamicTools: declarations,
      mode: 'direct',
      directory: dir,
      dispatch,
      onJob,
    });
    await resource.start();
    expect(onJob).toHaveBeenCalledWith(expect.objectContaining({ id, status: 'stopped' }));
    resource.ackJob(id);
    await resource.stopAllJobs();
    expect(dispatch).not.toHaveBeenCalled();
  },
);

it('stops all active jobs and publishes each outcome before resolving', async () => {
  await resource.close();
  const onJob = vi.fn();
  resource = createSessionTools({
    dynamicTools: declarations,
    mode: 'code-only',
    directory: dir,
    dispatch,
    onJob,
  });
  await resource.start();
  dispatch
    .mockImplementationOnce(async () => new Promise(() => {}))
    .mockImplementationOnce(async () => new Promise(() => {}));
  const input = { code: 'return tools.library_list()', background: true };
  const jobs = (await Promise.all([call('zana_program', input), call('zana_program', input)])) as {
    id: string;
  }[];
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
  await resource.stopAllJobs();
  for (const job of jobs) {
    expect(onJob).toHaveBeenCalledWith(expect.objectContaining({ id: job.id, status: 'stopped' }));
    expect(await call('jobs_output', { id: job.id })).toMatchObject({ status: 'stopped' });
    resource.ackJob(job.id);
  }
});

it('distinguishes already-open runs from their execution outcomes', async () => {
  expect(await program('return (await tools.schedule_runs({})).rows.map(r => [r.open,r.outcome])')).toEqual(
    [[true, 'error']],
  );
  expect(resource.tools.find((t) => t.name === 'zana_program')?.description).toContain('already open');
  dispatch.mockResolvedValueOnce(
    reply({
      total: 1,
      truncated: false,
      rows: [{ scheduleId: '1', runId: '2', outcome: 'error', open: false }],
    }),
  );
  expect(await program('return tools.schedule_runs({})')).toMatchObject({ success: false });
});

it('uses server leases for extended programs and merges independent writes with conflict detection', async () => {
  await resource.close();
  let unblock!: () => void;
  let entered!: () => void;
  let wait = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const capacity = vi.fn(async () => true);
  resource = createSessionTools({
    dynamicTools: declarations,
    directory: dir,
    mode: 'code-only',
    capacity,
    maxSeconds: 180,
    dispatch: async () => {
      entered();
      await wait;
      return reply(rows);
    },
  });
  await resource.start();
  const first = call('zana_program', {
    timeout_ms: 90000,
    code: 'await tools.library_list({});store("left",1);return 1',
  });
  await started;
  await program('store("right",2);return 2');
  unblock();
  expect(await first).toBe(1);
  expect(await program('return [load("left"),load("right")]')).toEqual([1, 2]);
  expect(capacity.mock.calls).toHaveLength(6);
  wait = new Promise((resolve) => {
    unblock = resolve;
  });
  started = new Promise((resolve) => {
    entered = resolve;
  });
  const conflict = program('await tools.library_list({});store("right",3);return 3');
  await started;
  await program('store("right",4);return 4');
  unblock();
  expect(await conflict).toMatchObject({ success: false });
  expect(await program('return load("right")')).toBe(4);
  expect(await call('zana_program', { timeout_ms: 180001, code: 'return 1' })).toMatchObject({
    success: false,
  });
  capacity.mockResolvedValueOnce(false);
  expect(await program('return 3')).toMatchObject({ success: false });
});

it('yields the current program explicitly, rate-limits notices and pages Unicode without a second read', async () => {
  await resource.close();
  const onJob = vi.fn();
  resource = createSessionTools({
    directory: dir,
    dynamicTools: declarations,
    mode: 'code-only',
    dispatch,
    onJob,
  });
  await resource.start();
  const job = (await program(
    'await yieldControl();await notify("Started 🌍");const second=await notify("too soon");const x=await tools.library_list({});return {count:x.length,sent:second.sent}',
  )) as { id: string };
  expect(job.id).toBeTruthy();
  let text = '',
    offset: number | null = 0;
  for (let i = 0; offset !== null && i < 50; i++) {
    const page = (await call('jobs_output', { id: job.id, offset, max_bytes: 5, wait_ms: 500 })) as {
      text: string;
      nextOffset: number | null;
    };
    text += page.text;
    offset = page.nextOffset;
  }
  expect(text).toBe('"Started 🌍"\n{"count":1,"sent":false}');
  expect(dispatch).toHaveBeenCalledOnce();
  expect(onJob.mock.calls.filter(([j]) => j.summary?.startsWith('Update '))).toHaveLength(1);
  expect(onJob.mock.calls.filter(([j]) => j.status === 'done')).toHaveLength(1);
  await resource.close();
  await open();
  const recovered = (await call('jobs_output', { id: job.id, offset: 0, max_bytes: 900 })) as {
    text: string;
  };
  expect(recovered.text).toBe(text);
  expect(dispatch).toHaveBeenCalledOnce();
});
it('refuses oversized notices and refuses progress controls in inline-only scripts', async () => {
  expect(await program('await notify("x".repeat(1025))')).toMatchObject({ success: false });
  expect(await call('zana_program', { code: 'await yieldControl()', yield_after_ms: null })).toMatchObject({
    success: false,
  });
  expect(dispatch).not.toHaveBeenCalled();
});

it('shares capacity with inline programs, including cancellation during admission and time spent waiting', async () => {
  await resource.close();
  const capacity = vi.fn(async (_id: string, _deadline: number) => true);
  resource = createSessionTools({
    directory: dir,
    dynamicTools: declarations,
    mode: 'code-only',
    dispatch,
    capacity,
  });
  await resource.start();
  const inline = () => call('zana_program', { yield_after_ms: null, code: 'return 9', timeout_ms: 3000 });
  capacity.mockResolvedValueOnce(false);
  expect(JSON.stringify(await inline())).toContain('capacity reached');
  const before = Date.now();
  expect(await inline()).toBe(9);
  const [id, deadline] = capacity.mock.calls[2]!;
  expect(deadline).toBeGreaterThanOrEqual(before + 3000);
  expect(deadline).toBeLessThanOrEqual(Date.now() + 3000);
  expect(capacity.mock.calls[3]).toEqual([id, 0]);
  const clock = vi.spyOn(Date, 'now');
  try {
    capacity.mockImplementationOnce(async (_, end) => {
      clock.mockReturnValue(end + 1);
      return true;
    });
    expect(JSON.stringify(await inline())).toContain('Expired');
  } finally {
    clock.mockRestore();
  }
  let release!: (ok: boolean) => void;
  const waiting = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  capacity.mockImplementation(async (_, deadline) => (deadline ? waiting : true));
  const pending = Array.from({ length: 4 }, inline);
  expect(JSON.stringify(await inline())).toContain('Four programs');
  expect(JSON.stringify(await program('return 1'))).toContain('Four programs');
  await resource.close();
  release(true);
  for (const result of await Promise.all(pending)) expect(result).toMatchObject({ success: false });
  expect(capacity.mock.calls.filter(([, end]) => end === 0)).toHaveLength(7);
});
