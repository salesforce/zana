import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { childProcessPort, parentProcessPort, PLUGIN_WORKER_PROCESS_FLAG } from './plugin-process-port';

function endpoint(overrides: Record<string, unknown> = {}) {
  return Object.assign(new EventEmitter(), { connected: true, send: vi.fn(() => true) }, overrides) as any;
}

it('names the worker flag', () => { expect(PLUGIN_WORKER_PROCESS_FLAG).toBe('--zcc-plugin-worker'); });

it.each([['child', childProcessPort], ['parent', parentProcessPort]] as const)('%s port sends over IPC and maps close to disconnect', (_name, make) => {
  const ep = endpoint(); const port = (make as any)(ep);
  expect(port.postMessage({ a: 1 })).toBe(true);
  expect(ep.send).toHaveBeenCalledWith({ a: 1 }, expect.any(Function));
  const message = vi.fn(), close = vi.fn(), once = vi.fn();
  port.on('message', message); port.on('close', close); port.once('message', once);
  ep.emit('message', 'm'); ep.emit('disconnect');
  expect(message).toHaveBeenCalledWith('m'); expect(once).toHaveBeenCalledWith('m'); expect(close).toHaveBeenCalledOnce();
  port.off('message', message); ep.emit('message', 'again');
  expect(message).toHaveBeenCalledTimes(1);
  port.off('close', close); ep.emit('disconnect'); expect(close).toHaveBeenCalledOnce();
});

it('drops sends to a disconnected or send-less endpoint and swallows a throwing send', () => {
  expect(childProcessPort(endpoint({ connected: false })).postMessage('x')).toBe(false);
  expect(childProcessPort(endpoint({ send: undefined })).postMessage('x')).toBe(false);
  expect(childProcessPort(endpoint({ send: () => { throw new Error('EPIPE'); } })).postMessage('x')).toBe(false);
});
