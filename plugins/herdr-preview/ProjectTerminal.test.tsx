// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from './vendor/xterm.js';
import { createTerminalTransport } from './transport';
import ProjectTerminal from './ProjectTerminal';

type Shell = { id: string; title: string; source: 'product' | 'desktop' };
type Events = {
  onData(data: string, replayed?: boolean): void;
  onExit(reason: string): void;
  onReset(): void;
  onIncompleteHistory?(): void;
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const calls = vi.hoisted(() => ({
  connect: vi.fn(), list: vi.fn(), create: vi.fn(), focus: vi.fn(), write: vi.fn(), dispose: vi.fn(), fit: vi.fn(),
}));
vi.mock('./transport', () => ({ createTerminalTransport: vi.fn(() => ({ list: calls.list, connect: calls.connect, create: calls.create })) }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: vi.fn(class { fit = calls.fit; }) }));
vi.mock('./vendor/xterm.js', () => ({
  Terminal: vi.fn(class {
    options: { disableStdin: boolean };
    constructor(options: {disableStdin: boolean}) { this.options = options; }
    textarea?: HTMLTextAreaElement;
    cols = 80; rows = 22;
    hasSelection = vi.fn(() => false);
    getSelection = vi.fn(() => 'selected text');
    write = calls.write;
    focus = calls.focus;
    dispose = calls.dispose;
    attachCustomKeyEventHandler = vi.fn();
    loadAddon = vi.fn();
    open = (host: HTMLElement) => { this.textarea = host.appendChild(document.createElement('textarea')); };
    onData = vi.fn(() => ({ dispose: vi.fn() }));
  }),
}));

const main: Shell = { id: 'main', title: 'Shell', source: 'product' };
const demo: Shell = { id: 'demo', title: 'Herdr demo', source: 'desktop' };
let ready: ReturnType<typeof deferred<void>>;
let events: Events;
let observer: () => void;
const inputWrite = vi.fn();
const resize = vi.fn();
const detach = vi.fn();
const disconnect = vi.fn();
const back = vi.fn();
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const start = (preferredSessionId?: string) => render(<ProjectTerminal projectId="p1" preferredSessionId={preferredSessionId} onBack={back} />);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ config: {} }) })));
  ready = deferred<void>();
  inputWrite.mockReset().mockResolvedValue(undefined);
  resize.mockReset().mockResolvedValue(undefined);
  calls.list.mockReset().mockResolvedValue([main, demo]);
  calls.create.mockReset().mockResolvedValue({ id: 'other', title: 'New shell', source: 'product' });
  calls.connect.mockReset().mockImplementation((_shell: Shell, callbacks: Events) => {
    events = callbacks;
    return { ready: ready.promise, write: inputWrite, resize, dispose: detach };
  });
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { observer = callback; } observe() {} disconnect = disconnect; });
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { callback(); return 1; });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function connected() {
  await waitFor(() => expect(calls.connect).toHaveBeenCalled());
  await act(async () => ready.resolve());
}

it('attaches to the requested project shell, focuses, resizes, writes data, and detaches without ending it', async () => {
  const panel = start(demo.id);
  await waitFor(() => expect(calls.connect).toHaveBeenCalledWith(demo, expect.any(Object), { cols: 80, rows: 22 }));
  const terminal = vi.mocked(Terminal).mock.instances.at(-1)! as unknown as {
    onData: ReturnType<typeof vi.fn>; options: { disableStdin: boolean }; cols: number;
  };
  const type = terminal.onData.mock.calls[0][0];
  expect(calls.fit.mock.invocationCallOrder[0]).toBeLessThan(calls.connect.mock.invocationCallOrder[0]);
  const field = panel.container.querySelector('.live-xterm')!.shadowRoot!.querySelector('textarea')!;
  expect(field.getAttribute('aria-label')).toBe('Terminal input');
  const root = field.getRootNode() as ShadowRoot;
  expect(root.querySelector('style')?.textContent).toContain('.terminal-mount');
  expect(vi.mocked(Terminal)).toHaveBeenCalledWith(expect.objectContaining({ minimumContrastRatio: 4.5 }));
  const host = root.host;
  Object.defineProperties(host, { clientWidth:{value:600}, clientHeight:{value:400} });
  type('before');
  expect(inputWrite).not.toHaveBeenCalled();
  events.onReset();
  expect(calls.write).toHaveBeenCalledWith('\x1bc');
  events.onData('prior input query', true);
  const parsed = calls.write.mock.calls.at(-1)![1];
  await connected();
  expect(terminal.options.disableStdin).toBe(true);
  type('\x1b[?1;2c');
  expect(inputWrite).not.toHaveBeenCalled();
  parsed();
  expect(terminal.options.disableStdin).toBe(false);
  expect(calls.focus).toHaveBeenCalled();
  expect(vi.mocked(FitAddon)).toHaveBeenCalledTimes(1);
  expect(resize.mock.calls).toEqual([[80, 22]]);
  terminal.cols = 112;
  observer();
  expect(resize).toHaveBeenCalledWith(112, 22);
  type('multiline λ\r\npaste\x03');
  expect(inputWrite).toHaveBeenCalledWith('multiline λ\r\npaste\x03');
  events.onData('live output');
  expect(calls.write).toHaveBeenCalledWith('live output', undefined);
  click('Back to Herdr');
  expect(back).toHaveBeenCalledWith(demo.id);
  panel.unmount();
  expect(detach).toHaveBeenCalledOnce();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(calls.dispose).toHaveBeenCalledOnce();
  events.onData('stale output');
  expect(calls.write).not.toHaveBeenCalledWith('stale output', undefined);
});

it('recolors an ordinary project shell and returns keyboard input to the same terminal connection', async () => {
  const set = vi.fn(async patch => patch);
  vi.stubGlobal('cc', { config: { get: async () => ({ terminalTheme: 'auto' }), set, onChanged: () => () => {} } });
  const view = start(main.id);
  await connected();
  const host = view.container.querySelector<HTMLElement>('.live-xterm')!;
  const input = host.shadowRoot!.querySelector('textarea');
  const initialColor = host.style.getPropertyValue('--terminal-background');
  calls.focus.mockClear();
  click('Terminal theme');
  expect(set).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Nord' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Terminal theme' }).title).toContain('Nord'));
  expect(set).toHaveBeenCalledExactlyOnceWith({ terminalTheme: 'nord' });
  expect(host.style.getPropertyValue('--terminal-background')).not.toBe(initialColor);
  expect(view.container.querySelector('.live-xterm')?.shadowRoot?.querySelector('textarea')).toBe(input);
  expect(calls.focus).toHaveBeenCalledOnce();
  expect(calls.connect).toHaveBeenCalledExactlyOnceWith(main, expect.any(Object), { cols: 80, rows: 22 });
  expect(calls.dispose).not.toHaveBeenCalled();
});

it('requests a full redraw after a clipped replay and restores the visible grid without sending input', async () => {
  const panel = start(demo.id);
  await waitFor(() => expect(calls.connect).toHaveBeenCalledWith(demo, expect.any(Object), { cols: 80, rows: 22 }));
  const host = panel.container.querySelector('.live-xterm')!;
  Object.defineProperties(host, { clientWidth: { value: 600 }, clientHeight: { value: 400 } });

  // The output ring can start halfway through a cursor movement. It has no original sidebar frame.
  events.onData('59;28Hpartial pane', true);
  const finishReplay = calls.write.mock.calls.at(-1)![1];
  events.onIncompleteHistory?.();
  await connected();
  act(() => finishReplay());

  await waitFor(() => {
    const sizes = resize.mock.calls;
    const changed = sizes.findIndex(([cols, rows]) => cols === 80 && rows !== 22 && rows > 0);
    expect(changed).toBeGreaterThanOrEqual(0);
    expect(sizes.slice(changed + 1).at(-1)).toEqual([80, 22]);
  });
  expect(inputWrite).not.toHaveBeenCalled();
});

it('falls back to the first running shell, switches with the shared picker and reattaches to a new project', async () => {
  const panel = start('gone');
  await connected();
  expect(calls.connect.mock.calls[0][0]).toEqual(main);
  click('Choose terminal');
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', {name:'Herdr demo'}));
  await waitFor(() => expect(calls.connect).toHaveBeenCalledWith(demo, expect.any(Object), { cols: 80, rows: 22 }));
  expect(detach).toHaveBeenCalledTimes(1);
  click('Choose terminal');
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', {name:'Herdr demo'}));
  expect(calls.connect).toHaveBeenCalledTimes(2);
  expect(calls.focus).toHaveBeenCalled();
  panel.rerender(<ProjectTerminal projectId="p2" onBack={back} />);
  await waitFor(() => expect(calls.connect).toHaveBeenCalledTimes(3));
  expect(createTerminalTransport).toHaveBeenLastCalledWith('p2');
});

it('creates a terminal only on request in an empty project and blocks repeated clicks while creating', async () => {
  calls.list.mockResolvedValue([]);
  const newShell = deferred<Shell>();
  calls.create.mockReturnValue(newShell.promise);
  start();
  await screen.findByText('No terminals are running in this project.');
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', {name:'New terminal'})));
  expect(calls.create).not.toHaveBeenCalled();
  click('Back to Herdr');
  expect(back).toHaveBeenCalledWith(undefined);
  click('New terminal'); click('New terminal');
  expect(calls.create).toHaveBeenCalledTimes(1);
  await act(async () => newShell.resolve(main));
  await connected();
  expect(calls.connect).toHaveBeenCalledWith(main, expect.any(Object), { cols: 80, rows: 22 });
});

it('recovers from listing and creation failures and leaves the selected shell attached', async () => {
  calls.list.mockRejectedValueOnce('bad list');
  calls.create.mockRejectedValueOnce(Error('Shell could not start'));
  start();
  expect((await screen.findByRole('alert')).textContent).toBe('Could not load project terminals.');
  click('Retry');
  await connected();
  click('New terminal');
  expect((await screen.findByRole('alert')).textContent).toBe('Shell could not start');
  expect(detach).not.toHaveBeenCalled();
  click('New terminal');
  await waitFor(() => expect(calls.connect.mock.calls.at(-1)![0].title).toBe('New shell'));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('preserves output on exit, disables writes, then rechecks which shells still exist', async () => {
  start();
  await connected();
  act(() => events.onExit('Shell finished'));
  expect(screen.getByRole('alert').textContent).toBe('Shell finished');
  click('Reconnect');
  await waitFor(() => expect(calls.connect).toHaveBeenCalledTimes(2));
  expect(calls.list).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows attach and write errors, ignores stale promises after leaving', async () => {
  const panel = start();
  await waitFor(() => expect(calls.connect).toHaveBeenCalled());
  await act(async () => ready.reject(Error('Terminal unavailable')));
  expect(screen.getByRole('alert').textContent).toBe('Terminal unavailable');
  ready = deferred<void>(); ready.resolve();
  click('Reconnect');
  await waitFor(() => expect(calls.connect).toHaveBeenCalledTimes(2));
  inputWrite.mockRejectedValueOnce('failed');
  const terminal = vi.mocked(Terminal).mock.instances.at(-1)! as unknown as {onData: ReturnType<typeof vi.fn>};
  await act(async () => terminal.onData.mock.calls[0][0]('x'));
  expect(screen.getByRole('alert').textContent).toBe('The terminal connection closed.');
  const creating = deferred<Shell>();
  calls.create.mockReturnValueOnce(creating.promise);
  click('New terminal'); panel.unmount();
  await act(async () => creating.resolve(demo));
  expect(calls.connect).toHaveBeenCalledTimes(2);
});

it('keeps clipboard shortcuts available while passing normal Ctrl and Alt keys to the PTY', async () => {
  start(); await connected();
  const writer = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', {clipboard:{writeText:writer}});
  const terminal = vi.mocked(Terminal).mock.instances.at(-1)! as unknown as { attachCustomKeyEventHandler: ReturnType<typeof vi.fn>; hasSelection: ReturnType<typeof vi.fn> };
  const handler = terminal.attachCustomKeyEventHandler.mock.calls[0][0];
  const key = (key: string, options: KeyboardEventInit) => handler(new KeyboardEvent('keydown', {key, ...options}));
  expect(key('v', {metaKey:true})).toBe(false);
  expect(key('v', {ctrlKey:true, shiftKey:true})).toBe(false);
  expect(key('c', {ctrlKey:true})).toBe(true);
  expect(key('c', {altKey:true})).toBe(true);
  expect(key('a', {metaKey:true})).toBe(true);
  expect(key('c', {metaKey:true})).toBe(true);
  terminal.hasSelection.mockReturnValue(true);
  expect(key('c', {metaKey:true})).toBe(false);
  expect(writer).toHaveBeenCalledWith('selected text');
});

it('drops stale list responses after the project changes', async () => {
  const old = deferred<Shell[]>();
  calls.list.mockReturnValueOnce(old.promise);
  const view = start();
  view.rerender(<ProjectTerminal projectId="other" onBack={back}/>);
  await connected();
  await act(async () => old.resolve([demo]));
  expect(calls.connect).toHaveBeenCalledTimes(1);
});

it('places workbench actions on the selected terminal and reads its selection without remounting', async () => {
  const { rerender } = render(<ProjectTerminal projectId="p1" preferredSessionId="demo" onBack={back} onBackLabel="Pane browser"
    renderToolbarActions={({ sessionId, selection, focus }) => <button onClick={() => { back(selection()); focus(); }}>{sessionId}</button>} />);
  await connected();
  click('demo');
  expect(back).toHaveBeenCalledWith('selected text');
  click('Pane browser');
  expect(back).toHaveBeenCalledWith('demo');
  rerender(<ProjectTerminal projectId="p1" preferredSessionId="main" onBack={back} />);
  await waitFor(() => expect(calls.connect).toHaveBeenLastCalledWith(main, expect.anything(), { cols: 80, rows: 22 }));
});

it('waits for a choice when a required workbench session is missing', async () => {
  render(<ProjectTerminal projectId="p1" preferredSessionId="stale" requirePreferredSession onBack={back} />);
  expect(await screen.findByText('Choose a running terminal.')).toBeTruthy();
  expect(calls.connect).not.toHaveBeenCalled();
  click('Choose terminal');
  fireEvent.click(screen.getByRole('option', {name: 'Shell'}));
  await connected();
});

it('keeps an unrelated shell out of the compact view when the bound Herdr PTY disappears or listing fails', async () => {
  const retry = vi.fn();
  const props = {compact:true, projectId:'p1', onBack:back, onReconnectWorkbench:retry};
  const view = render(<ProjectTerminal {...props} preferredSessionId="missing" />);
  expect(await screen.findByText('The Herdr session has ended.')).toBeTruthy();
  expect(calls.connect).not.toHaveBeenCalled();
  for (const name of ['Choose terminal','New terminal','Back to Herdr']) {
    expect(screen.queryByRole('button',{name})).toBeNull();
  }
  click('Reconnect');
  expect(retry).toHaveBeenCalledOnce();
  calls.list.mockRejectedValueOnce(new Error('Shell list unavailable'));
  view.rerender(<ProjectTerminal {...props} preferredSessionId="replacement" />);
  expect((await screen.findByRole('alert')).textContent).toBe('Shell list unavailable');
  click('Retry');
  expect(retry).toHaveBeenCalledTimes(2);
  expect(calls.create).not.toHaveBeenCalled();
});
