// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createTerminalTransport, type ProjectShell } from './transport';

const project = 'first-project';
const remote = { id: 'machine', projectId: project, title: 'Shell', status: 'running', profile: 'shell' };
const local = { ...remote, id: 'owner', title: 'Desktop' };
const productShell: ProjectShell = { id: remote.id, title: remote.title, source: 'product' };
const desktopShell: ProjectShell = { id: local.id, title: local.title, source: 'desktop' };
const handlers = () => ({ onData: vi.fn(), onReset: vi.fn(), onIncompleteHistory: vi.fn(), onExit: vi.fn() });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function setup() {
  const offData = vi.fn(), offExit = vi.fn();
  const native = {
    list: vi.fn(async () => [local]),
    backlog: vi.fn(async () => 'desktop history'),
    write: vi.fn(async () => undefined), resize: vi.fn(async () => undefined),
    onData: vi.fn((_cb: (id: string, data: string) => void) => offData),
    onExit: vi.fn((_cb: (id: string, code: number) => void) => offExit),
  };
  const state = {
    rows: [remote], capture: { text: 'hello', startOffset: 0, endOffset: 5 },
    nextCapture: undefined as undefined | { text: string; startOffset: number; endOffset: number },
    session: remote, created: remote, status: 200, error: '',
  };
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body && JSON.parse(init.body.toString());
    let result;
    if (state.status !== 200) result = { message: state.error };
    else if (url === '/api/v1/terminals') result = body ? { ok: true, value: state.created } : { sessions: state.rows };
    else if (url.includes('/output')) result = url.endsWith('262144') && state.nextCapture ? state.nextCapture : state.capture;
    else if (body) result = { ok: true };
    else result = { session: state.session };
    return { ok: state.status === 200, status: state.status, json: async () => result };
  });
  const host = { location: { protocol: 'http:' }, cc: { terminals: native } };
  vi.stubGlobal('window', host);
  vi.stubGlobal('fetch', fetcher);
  return { native, offData, offExit, state, host, fetcher, transport: createTerminalTransport(project) };
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('connects an existing CLI session using its registered project and desktop session ID', async () => {
  const { native, transport, fetcher } = setup();
  native.list.mockResolvedValue([{ ...local, profile: 'codex' }]);
  const callbacks = { onData: vi.fn(), onExit: vi.fn(), onReset: vi.fn(), onIncompleteHistory: vi.fn() };
  const conn = transport.connectAgent({ id: local.id, source: 'desktop', title: 'Review' }, callbacks);
  await conn.ready; await conn.write('hello'); await conn.resize(96, 28);
  expect(native.list).toHaveBeenCalledWith(project);
  expect(native.write).toHaveBeenCalledWith(local.id, 'hello');
  expect(callbacks.onData).toHaveBeenCalledWith('desktop history', true);
  expect(fetcher).not.toHaveBeenCalled();
  conn.dispose();
  await expect(conn.write('late')).rejects.toThrow('disconnected');
});
it('rejects shells, threads, cross-project and product session IDs on the desktop CLI channel', async () => {
  const { native, transport, fetcher } = setup();
  native.list.mockResolvedValue([local, { ...local, profile: 'pi', projectId: 'other' },
    { ...local, profile: 'pi', capabilitySurface: { surface: 'modern' } } as typeof local]);
  const callbacks = { onData: vi.fn(), onExit: vi.fn(), onReset: vi.fn(), onIncompleteHistory: vi.fn() };
  await expect(transport.connectAgent({id: local.id, title:'Fake', source:'desktop'},callbacks).ready).rejects.toThrow('no longer running');
  await expect(transport.connectAgent(productShell,callbacks).ready).rejects.toThrow('desktop CLI agent');
  expect(native.backlog).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
});

it('lists running shells only, combines sources by ownership, and reuses the registered project when launching', async () => {
  const { state, fetcher, native, transport } = setup();
  state.rows = [remote, { ...remote, id: 'other', projectId: 'second-project' }, { ...remote, id: 'done', status: 'exited' },
    { ...remote, id: 'thread', profile: 'codex' }, { ...remote, id: '' }, { ...remote, id: 'auth', providerSignIn: { providerId: 'auth' } } as typeof remote];
  native.list.mockResolvedValueOnce([local, { ...remote, title: 'Duplicate' }]);
  expect(await transport.list()).toEqual([desktopShell, productShell]);
  expect(await transport.create()).toEqual(productShell);
  expect(fetcher).toHaveBeenLastCalledWith('/api/v1/terminals', expect.objectContaining({
    body: JSON.stringify({ projectId: project, profile: 'shell', cols: 80, rows: 24 }), mode: 'same-origin', redirect: 'error',
  }));
  state.created = { ...remote, projectId: 'second-project' };
  await expect(transport.create()).rejects.toThrow('could not open');
  state.rows = [{ ...remote, title: '' }];
  expect((await transport.list()).at(-1)?.title).toBe('Terminal');
});

it('refuses unknown projects, origins, owners, sessions and service errors', async () => {
  const { host, state, transport, fetcher } = setup();
  await expect(createTerminalTransport('').list()).rejects.toThrow('Choose');
  host.location.protocol = 'file:';
  await expect(transport.list()).rejects.toThrow('Open this terminal in Zana');
  expect(fetcher).not.toHaveBeenCalled();
  host.location.protocol = 'https:';
  state.session = { ...remote, projectId: 'elsewhere' };
  await expect(transport.connect(productShell, handlers()).ready).rejects.toThrow('no longer running');
  await expect(transport.connect({ ...desktopShell, id: 'elsewhere' }, handlers()).ready).rejects.toThrow('no longer running');
  delete (host as { cc?: object }).cc;
  await expect(transport.connect(desktopShell, handlers()).ready).rejects.toThrow('unavailable');
  expect(await transport.list()).toEqual([productShell]);
  state.status = 403; state.error = 'Access denied';
  await expect(transport.list()).rejects.toThrow('Access denied');
});

it('streams cursor-based deltas, skips repeats, recovers an overlap and resets only after a real gap', async () => {
  vi.useFakeTimers();
  const { transport, state, fetcher } = setup();
  const ui = handlers();
  const conn = transport.connect(productShell, ui);
  await conn.ready;
  expect(ui.onData).toHaveBeenLastCalledWith('hello', true);
  expect(ui.onIncompleteHistory).not.toHaveBeenCalled();
  state.capture = { text: 'lo world', startOffset: 3, endOffset: 11 };
  await vi.advanceTimersByTimeAsync(100);
  expect(ui.onData).toHaveBeenLastCalledWith(' world', false);
  await vi.advanceTimersByTimeAsync(100);
  expect(ui.onData).toHaveBeenCalledTimes(2);
  state.capture = { text: 'p', startOffset: 15, endOffset: 16 };
  state.nextCapture = { text: 'klmnop', startOffset: 10, endOffset: 16 };
  await vi.advanceTimersByTimeAsync(500);
  expect(ui.onData).toHaveBeenLastCalledWith('lmnop', false);
  expect(ui.onIncompleteHistory).not.toHaveBeenCalled();
  state.capture = { text: 'late', startOffset: 50, endOffset: 54 };
  state.nextCapture = undefined;
  await vi.advanceTimersByTimeAsync(100);
  expect(ui.onData).toHaveBeenLastCalledWith('late', true);
  expect(ui.onReset).toHaveBeenCalledTimes(1);
  expect(ui.onIncompleteHistory).toHaveBeenCalledTimes(1);
  expect(ui.onIncompleteHistory.mock.invocationCallOrder[0]).toBeGreaterThan(ui.onData.mock.invocationCallOrder.at(-1)!);
  conn.dispose(); conn.dispose();
  const n = fetcher.mock.calls.length;
  await vi.advanceTimersByTimeAsync(4000);
  expect(fetcher).toHaveBeenCalledTimes(n);
});

it('signals an incomplete initial product history even when its retained text is short', async () => {
  const { transport, state } = setup();
  state.capture = { text: '59;28H', startOffset: 500000, endOffset: 500006 };
  const ui = handlers();
  const connection = transport.connect(productShell, ui);
  try {
    await connection.ready;
    expect(ui.onData).toHaveBeenCalledWith('59;28H', true);
    expect(ui.onIncompleteHistory).toHaveBeenCalledOnce();
    expect(ui.onIncompleteHistory.mock.invocationCallOrder[0]).toBeGreaterThan(ui.onData.mock.invocationCallOrder[0]);
  } finally {
    connection.dispose();
  }
});

it('delivers intermediate output during a continuous mouse drag', async () => {
  vi.useFakeTimers();
  const { transport, state } = setup();
  const ui = handlers();
  const conn = transport.connect(productShell, ui);
  try {
    await conn.ready;
    for (let col = 10; col < 22; col++) {
      await conn.write(`\x1b[<32;${col};1M`);
      state.capture.text += '.';
      state.capture.endOffset++;
      await vi.advanceTimersByTimeAsync(10);
    }
    const updates = ui.onData.mock.calls.filter(([, history]) => !history);
    expect(updates.length).toBeGreaterThanOrEqual(3);
    expect(updates.length).toBeLessThanOrEqual(5);
    expect(updates.map(([text]) => text).join('')).toBe('............');
  } finally {
    conn.dispose();
  }
});

it.each([false, true])('coalesces input received during a slow output poll (disposed=%s)', async (disposed) => {
  vi.useFakeTimers();
  const { transport, fetcher, state } = setup();
  const ui = handlers();
  const conn = transport.connect(productShell, ui);
  const reads = () => fetcher.mock.calls.filter(([url]) => url.includes('/output')).length;
  try {
    await conn.ready;
    const previous = { ...state.capture };
    const delayed = deferred<Awaited<ReturnType<typeof fetcher>>>();
    fetcher.mockImplementationOnce(() => delayed.promise);
    await vi.advanceTimersByTimeAsync(100);
    expect(reads()).toBe(2);
    await conn.write('\x1b[<32;8;1M');
    await conn.write('\x1b[<32;9;1M');
    await vi.advanceTimersByTimeAsync(75);
    expect(reads()).toBe(2);
    state.capture = { text: 'hello!', startOffset: 0, endOffset: 6 };
    if (disposed) conn.dispose();
    delayed.resolve({ ok: true, status: 200, json: async () => previous });
    await vi.advanceTimersByTimeAsync(5);
    expect(reads()).toBe(disposed ? 2 : 3);
    expect(ui.onData).toHaveBeenCalledTimes(disposed ? 1 : 2);
    if (!disposed) expect(ui.onData).toHaveBeenLastCalledWith('!', false);
  } finally {
    conn.dispose();
  }
});

it('checks size, queued bytes, delivery order and never reroutes ambiguous input', async () => {
  vi.useFakeTimers();
  const { transport, state, fetcher, native } = setup();
  const ui = handlers();
  const conn = transport.connect(productShell, ui);
  await conn.ready;
  const delayed = deferred<{ ok: boolean; status: number; json: () => Promise<any> }>();
  fetcher.mockImplementationOnce(() => delayed.promise);
  const a = conn.write('echo'), b = conn.write('\r'), c = conn.resize(85, 20);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetcher.mock.calls.at(-1)?.[1].body).toBe('{"data":"echo"}');
  delayed.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  await Promise.all([a,b,c]);
  expect(fetcher.mock.calls.slice(-2).map(([url,init]) => [url,init.body])).toEqual([
    ['/api/v1/terminals/machine/input','{"data":"\\r"}'], ['/api/v1/terminals/machine/resize','{"cols":85,"rows":20}'],
  ]);
  await expect(conn.resize(0, 20)).rejects.toThrow('Invalid');
  await expect(conn.write('x'.repeat(300000))).rejects.toThrow('full');
  await conn.write('');
  state.status = 502; state.error = 'Machine disconnected';
  await expect(conn.write('unconfirmed')).rejects.toThrow('Machine disconnected');
  await expect(conn.write('more')).rejects.toThrow('disconnected');
  expect(native.write).not.toHaveBeenCalled();
  expect(ui.onExit).toHaveBeenCalledOnce();
});

it('closes on malformed snapshots or a stopped session and never delivers late reads after detach', async () => {
  vi.useFakeTimers();
  const { transport, state, fetcher } = setup();
  const ui = handlers();
  const conn = transport.connect(productShell, ui);
  await conn.ready;
  state.capture = { text: 'invalid', startOffset: 0, endOffset: 3 };
  await vi.advanceTimersByTimeAsync(100);
  expect(ui.onExit).toHaveBeenCalledWith('Zana returned an invalid terminal snapshot.');
  state.capture = { text: '', startOffset: 2, endOffset: 2 };
  const next = transport.connect(productShell, ui);
  await next.ready;
  state.session = { ...remote, status: 'exited' };
  await vi.advanceTimersByTimeAsync(4000);
  expect(ui.onExit).toHaveBeenLastCalledWith('This shell is no longer running in this project.');
  const pending = deferred<any>();
  fetcher.mockImplementationOnce(() => pending.promise);
  const closing = transport.connect(productShell, ui);
  closing.dispose();
  pending.resolve({ ok: true, json: async () => ({ session: remote }) });
  await expect(closing.ready).rejects.toThrow('disconnected');
});

it('renders the desktop backlog and de-duplicates concurrent IPC chunks; routes native keyboard and dimensions', async () => {
  const { transport, native, offExit, offData, fetcher } = setup();
  const queue = deferred<string>();
  native.backlog.mockReturnValue(queue.promise);
  const ui = handlers();
  const conn = transport.connect(desktopShell, ui);
  await vi.waitFor(() => expect(native.onData).toHaveBeenCalled());
  const onData = native.onData.mock.calls[0][0], onExit = native.onExit.mock.calls[0][0];
  onData('different','ignored'); onData(local.id, 'ababac'); onData(local.id, 'aba!');
  queue.resolve('history ababxababac');
  await conn.ready;
  expect(ui.onData.mock.calls).toEqual([['history ababxababac', true], ['aba!']]);
  onData(local.id, 'continued');
  expect(ui.onData).toHaveBeenLastCalledWith('continued');
  await conn.resize(100, 25); await conn.write('whoami\r');
  expect(native.resize).toHaveBeenCalledWith(local.id,100,25);
  expect(native.write).toHaveBeenCalledWith(local.id,'whoami\r');
  onExit('different',8);
  expect(ui.onExit).not.toHaveBeenCalled();
  onExit(local.id,0);
  expect(ui.onExit).toHaveBeenCalledWith('Terminal exited with code 0.');
  onData(local.id, 'late'); conn.dispose();
  expect(ui.onData).toHaveBeenCalledTimes(3);
  expect(offExit).toHaveBeenCalledTimes(1); expect(offData).toHaveBeenCalledTimes(1);
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  [256 * 1024 - 1, false],
  [256 * 1024, true],
  [256 * 1024 + 1, true],
] as const)('recognizes the desktop replay retention boundary at %i characters', async (length, incomplete) => {
  const { transport, native } = setup();
  native.backlog.mockResolvedValueOnce('x'.repeat(length));
  const ui = handlers();
  const connection = transport.connect(desktopShell, ui);
  try {
    await connection.ready;
    expect(ui.onData.mock.calls[0][0].length).toBe(Math.min(length, 256 * 1024));
    expect(ui.onIncompleteHistory).toHaveBeenCalledTimes(incomplete ? 1 : 0);
    if (incomplete) {
      expect(ui.onIncompleteHistory.mock.invocationCallOrder[0]).toBeGreaterThan(ui.onData.mock.invocationCallOrder[0]);
    }
  } finally {
    connection.dispose();
  }
});

it('bounds an early desktop stream, and follows IPC after an empty backlog', async () => {
  const { transport, native } = setup();
  const queue = deferred<string>();
  native.backlog.mockReturnValueOnce(queue.promise);
  const ui = handlers();
  const conn = transport.connect(desktopShell, ui);
  await vi.waitFor(() => expect(native.onData).toHaveBeenCalled());
  native.onData.mock.calls[0][0](local.id,'x'.repeat(300000));
  queue.resolve('data');
  await expect(conn.ready).rejects.toThrow('disconnected');
  expect(ui.onExit).toHaveBeenCalledWith(expect.stringContaining('too much output'));
  native.backlog.mockResolvedValueOnce('');
  const next = transport.connect(desktopShell, ui);
  await next.ready; next.dispose();
  expect(ui.onData).not.toHaveBeenCalled();
});

it('submits a fixed workbench command in the registered project', async () => {
  const {fetcher, transport, state} = setup();
  Object.assign(state.created, {launchCommand: 'herdr'});
  const spec = { command: 'herdr', title: 'Herdr workbench' };
  expect(await transport.create(spec)).toEqual({...productShell, launchCommand: 'herdr'});
  expect(JSON.parse(fetcher.mock.calls.at(-1)![1].body as string)).toEqual({
    projectId: project, profile: 'shell', cols: 80, rows: 24, command: 'herdr', title: spec.title,
  });
});
