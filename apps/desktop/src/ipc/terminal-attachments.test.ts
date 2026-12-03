import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { IPC } from '@zana-ai/zcc-desktop-contract';
import { expect, it, vi } from 'vitest';
import { registerTerminalAttachmentIpc } from './terminal-attachments.js';

const relay = vi.hoisted(() => ({
  open: vi.fn(async () => ({ id: 'lease' })), close: vi.fn(), closeWindow: vi.fn(), dispose: vi.fn()
}));
vi.mock('../terminal-attachments.js', () => ({ TerminalAttachments: class {
  open = relay.open;
  close = relay.close;
  closeWindow = relay.closeWindow;
  dispose = relay.dispose;
} }));

it('uses the sender window for every lease and invalidates in-flight requests when its document changes', async () => {
  const handlers = new Map<string, (win: BrowserWindow, ...args: any[]) => any>();
  let fail: (err: unknown) => unknown = () => {};
  const dispose = registerTerminalAttachmentIpc((name, handler, fallback) => {
    handlers.set(name, handler);
    fail = fallback;
  }, {} as never);
  const contents = new EventEmitter();
  const win = { id: 17, webContents: contents } as unknown as BrowserWindow;
  const open = () => handlers.get(IPC.terminals.openAttachment)!(win, 'project', 'agent');
  const lastSignal = () => (relay.open.mock.lastCall as unknown as [unknown, unknown, unknown, AbortSignal])[3];
  expect(await open()).toEqual({ id: 'lease' });
  const first = lastSignal();
  expect(relay.open).toHaveBeenCalledWith(17, 'project', 'agent', first);
  await open();
  expect(lastSignal()).toBe(first);
  expect(contents.listenerCount('did-start-navigation')).toBe(1);
  handlers.get(IPC.terminals.closeAttachment)!(win, 'lease');
  expect(relay.close).toHaveBeenCalledWith(17, 'lease');
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  expect(first.aborted).toBe(false);
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  expect(first.aborted).toBe(true);
  expect(contents.listenerCount('did-start-navigation')).toBe(0);
  for (const event of ['render-process-gone', 'destroyed']) {
    await open();
    const signal = lastSignal();
    contents.emit(event);
    expect(signal.aborted).toBe(true);
    expect(relay.closeWindow).toHaveBeenLastCalledWith(17);
  }
  await open();
  dispose();
  expect(lastSignal().aborted).toBe(true);
  expect(relay.dispose).toHaveBeenCalledOnce();
  expect(() => fail(new Error('denied'))).toThrow('denied');
});
