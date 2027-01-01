import { describe, expect, it, vi } from 'vitest';
import { runProgram, type ProgramOptions } from './index.js';

const tools = [
  {
    name: 'jobs',
    namespace: 'scheduler',
    description: 'List jobs',
    inputSchema: { type: 'object' },
    outputSchema: { type: 'array' }
  },
  { name: 'notes.list', namespace: 'library' },
  { name: 'runs', namespace: 'scheduler' }
];

const run = (code: string, options: Partial<ProgramOptions> = {}) => runProgram({ code, tools, ...options });

describe('Code Mode programs', () => {
  it('discovers ordered namespaces and only the requested descriptors', async () => {
    const result = await run('return [api(), api("scheduler"), api("library")]');
    expect(result).toEqual({
      calls: 0,
      store: {},
      value: [
        ['library', 'scheduler'],
        [tools[0], { ...tools[2], description: '', inputSchema: {}, outputSchema: {} }],
        [{ ...tools[1], description: '', inputSchema: {}, outputSchema: {} }]
      ]
    });
    expect((await run('return api()', { tools: [{ name: 'hello' }] })).value).toEqual(['project']);
  });

  it('composes dependent calls and keeps JSON and nested data isolated', async () => {
    const rows = [{ id: 'a' }, { id: 'b' }];
    const call = vi.fn(async (name: string, args: Record<string, unknown>) =>
      name === 'jobs' ? rows : { name, id: args.id, note: "'; delete globalThis.tools; //" }
    );
    const result = await run(
      `
      const jobs = await tools.jobs();
      jobs[0].changed = true;
      return await tools["notes.list"]({ id: jobs[1].id });
    `,
      { call }
    );
    expect(call.mock.calls).toMatchObject([
      ['jobs', {}, expect.any(AbortSignal)],
      ['notes.list', { id: 'b' }, expect.any(AbortSignal)]
    ]);
    expect(result).toEqual({
      calls: 2,
      store: {},
      value: { name: 'notes.list', id: 'b', note: "'; delete globalThis.tools; //" }
    });
    expect(rows).toEqual([{ id: 'a' }, { id: 'b' }]);
  });

  it('throttles concurrent tool calls and preserves Promise.all result ordering', async () => {
    let active = 0;
    let most = 0;
    const result = await run('return await Promise.all([1,2,3,4].map(i => tools.runs({i})))', {
      limits: { maxConcurrent: 2 },
      async call(_name, args) {
        most = Math.max(most, ++active);
        await new Promise((resolve) => setTimeout(resolve, args.i === 1 ? 20 : 1));
        active--;
        return args.i;
      }
    });
    expect(most).toBe(2);
    expect(result).toMatchObject({ calls: 4, value: [1, 2, 3, 4] });
  });

  it('never falls through to live callbacks for missing, inherited or null fixtures', async () => {
    const call = vi.fn();
    const answer = await run('return tools.jobs()', { fixtures: { jobs: null }, call });
    expect(answer.value).toBeNull();
    await expect(run('return tools.jobs()', { fixtures: {}, call })).rejects.toThrow(
      'Missing fixture for jobs'
    );
    await expect(run('return tools.jobs()', { fixtures: Object.create({ jobs: 3 }), call })).rejects.toThrow(
      'Missing fixture'
    );
    await expect(run('return tools.runs()')).rejects.toThrow('No live tool dispatcher');
    expect(call).not.toHaveBeenCalled();
  });

  it('limits calls before dispatch and refuses invalid arguments', async () => {
    const call = vi.fn(async () => 1);
    await expect(
      run('await tools.jobs(); return tools.jobs()', { limits: { maxCalls: 1 }, call })
    ).rejects.toThrow('call limit');
    expect(call).toHaveBeenCalledTimes(1);
    await expect(run('return tools.jobs([])', { call })).rejects.toThrow('must be an object');
    await expect(run('return tools.jobs({s:"x".repeat(65537)})', { call })).rejects.toThrow('Tool arguments');
    await expect(
      run('return tools.jobs({s:"x".repeat(50)})', { call, limits: { maxInputBytes: 48 } })
    ).rejects.toThrow('input limit');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('rejects incomplete work without invoking unawaited calls or committing state', async () => {
    const call = vi.fn(async () => 1);
    const store = { checked: false };
    await expect(run('store("checked",true); tools.jobs(); return 1', { call, store })).rejects.toThrow(
      'Await all'
    );
    expect(store).toEqual({ checked: false });
    expect(call).not.toHaveBeenCalled();
  });

  it('keeps state local to the program and commits JSON snapshots only on success', async () => {
    const store = { last: { rank: 3 } };
    const results = await Promise.all(
      [1, 2, 3].map((i) =>
        run(
          `
      globalThis.id = ${i};
      const old = load("last");
      old.rank++;
      store("current", old);
      old.rank++;
      return [id, load("last").rank, load("missing") === undefined];
    `,
          { store }
        )
      )
    );
    expect(store).toEqual({ last: { rank: 3 } });
    for (const [i, result] of results.entries()) {
      expect(result.value).toEqual([i + 1, 3, true]);
      expect(result.store).toEqual({ last: { rank: 3 }, current: { rank: 4 } });
    }
    expect(await run('store("key","data")')).toEqual({ value: null, store: { key: 'data' }, calls: 0 });
    expect((await run('return typeof id')).value).toBe('undefined');
  });

  it('exposes no host process, bridge, modules, file or network capabilities', async () => {
    expect(
      (
        await run(
          'return [typeof process,typeof require,typeof fetch,typeof __dispatch,typeof __input,typeof WebAssembly]'
        )
      ).value
    ).toEqual(Array(6).fill('undefined'));
    await expect(run('return tools.unauthorized()')).rejects.toThrow('Unknown tool');
    await expect(run('return api("unknown")')).rejects.toThrow('Unknown namespace');
    await expect(run('return import("node:fs")')).rejects.toThrow();
  });

  it('handles host failures without leaking error details', async () => {
    await expect(
      run('return tools.jobs()', {
        call: async () => {
          throw Error('sensitive');
        }
      })
    ).rejects.toThrow(/^Error: Tool failed or returned invalid JSON: jobs$/);
    await expect(run('return tools.jobs()', { call: async () => undefined })).rejects.toThrow('invalid JSON');
    await expect(run('return tools.jobs()', { fixtures: { jobs: 2n } })).rejects.toThrow('invalid JSON');
  });

  it('enforces byte limits on tool results, returned values and persistent state', async () => {
    await expect(
      run('return tools.jobs()', { limits: { maxInputBytes: 25 }, fixtures: { jobs: '界界界' } })
    ).rejects.toThrow('input limit');
    await expect(run('return "界界"', { limits: { maxOutputBytes: 6 } })).rejects.toThrow('Program result');
    await expect(run('store("state","abc")', { limits: { maxStoreBytes: 3 } })).rejects.toThrow(
      'Program store'
    );
    await expect(run('return 0', { store: { key: 1 }, limits: { maxStoreBytes: 4 } })).rejects.toThrow(
      'Program store'
    );
    await expect(run('store("",true)')).rejects.toThrow('non-empty string key');
    await expect(run('return NaN')).rejects.toThrow('Expected a JSON value');
    await expect(run('return undefined', { store: { bad: NaN } })).rejects.toThrow('Expected a JSON value');
  });

  it('rejects a malformed program, duplicate tools, invalid limits and guest syntax errors', async () => {
    await expect(run(' ')).rejects.toThrow('function body');
    await expect(run('x'.repeat(65537))).rejects.toThrow('Program exceeds');
    await expect(run('return api()', { tools: [tools[0]!, tools[0]!] })).rejects.toThrow('unique');
    await expect(run('return 1', { limits: { maxConcurrent: 0 } })).rejects.toThrow(
      'Invalid Code Mode limit'
    );
    await expect(run('return 1', { limits: { maxCalls: 101 } })).rejects.toThrow('Invalid Code Mode limit');
    await expect(run('return 1', { limits: { memoryBytes: 12 } })).rejects.toThrow('Invalid Code Mode limit');
    await expect(run('return (')).rejects.toThrow('SyntaxError');
    await expect(run('return library')).rejects.toThrow(/library.*not defined/);
    await expect(run('return new Promise(() => {})')).rejects.toThrow('unresolved promise');
  });

  it('terminates CPU loops, guest job loops, and stalled host work', async () => {
    await expect(run('while (true) {}')).rejects.toThrow(/interrupt|execution limit/);
    await expect(run('while (true) await 0', { limits: { timeoutMs: 80 } })).rejects.toThrow('timed out');
    await expect(
      run('return tools.jobs()', { call: () => new Promise(() => {}), limits: { timeoutMs: 100 } })
    ).rejects.toThrow('timed out');
    expect((await run('return true')).value).toBe(true);
  });

  it('keeps the short default VM burst and caps the isolated host override independently of wall time', async () => {
    const code = 'const start=Date.now(); while(Date.now()-start<190){}; return 42';
    await expect(run(code)).rejects.toThrow(/interrupt|execution limit/);
    expect((await run(code, { limits: { cpuBurstMs: 400 } })).value).toBe(42);
    for (const cpuBurstMs of [0, -1, 0.5, 401, Number.NaN]) {
      await expect(run('return 0', {limits:{cpuBurstMs}})).rejects.toThrow(/cpuBurstMs/);
    }
    await expect(run('while(true) {}', {limits:{cpuBurstMs:400,timeoutMs:50}})).rejects.toThrow(/timed out|interrupt|execution limit/);
  });

  it('contains an allocation failure in the guest and leaves later runs usable', async () => {
    await expect(
      run('return new Array(500000).fill(1)', { limits: { memoryBytes: 1024 * 1024 } })
    ).rejects.toThrow(/memory|execution limit/);
    expect((await run('return 42')).value).toBe(42);
  });

  it('refuses more than sixteen simultaneous programs and frees every slot on cancellation', async () => {
    const abort = new AbortController();
    const running = Array.from({ length: 16 }, () =>
      run('return tools.jobs()', {
        signal: abort.signal,
        call: async () => new Promise(() => {})
      })
    );
    const finished = Promise.allSettled(running);
    try {
      await expect(run('return 1')).rejects.toThrow('Code Mode is busy');
    } finally {
      abort.abort();
    }
    expect((await finished).every((outcome) => outcome.status === 'rejected')).toBe(true);
    expect((await run('return 1')).value).toBe(1);
  });

  it('aborts in-flight work, drops queued calls, and ignores later results', async () => {
    const abort = new AbortController();
    let notify!: () => void;
    let resolve!: (value: number) => void;
    const started = new Promise<void>((done) => {
      notify = done;
    });
    const late = new Promise<number>((done) => {
      resolve = done;
    });
    const signals: AbortSignal[] = [];
    const result = run('return Promise.all([tools.jobs(),tools.runs()])', {
      signal: abort.signal,
      limits: { maxConcurrent: 1 },
      call: async (_name, _args, signal) => {
        signals.push(signal);
        notify();
        return late;
      }
    });
    await started;
    abort.abort();
    await expect(result).rejects.toThrow('cancelled');
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
    resolve(2);
    await expect(run('return 1', { signal: abort.signal })).rejects.toThrow('cancelled');
  });
});
