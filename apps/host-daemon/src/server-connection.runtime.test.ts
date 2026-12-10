import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  commandOptions: undefined as any,
  adapter: { stopBackgroundTask: vi.fn(), cancelPlan: vi.fn() } as Record<string, any>
}));

vi.mock('./runtime-manager.js', () => ({ createRuntimeManager: () => mocks.adapter }));
vi.mock('./command-dispatch.js', () => ({
  createCommandRuntime: (options: unknown) => {
    mocks.commandOptions = options;
    return { dataDir: '/test/isolated-daemon', terminals: new Map(), emit: () => {} };
  }
}));
vi.mock('./plugin-host-manager.js', () => ({ PluginHostManager: class {} }));
vi.mock('./workspace-fs-watch.js', () => ({ hostFsWatcher: () => ({}) }));
vi.mock('./enrolled-pty.js', () => ({ createEnrolledPty: () => ({}) }));
vi.mock('./preview-tunnel.js', () => ({ HostPreviewTunnel: class { close() {} } }));
vi.mock('./server-socket.js', () => ({
  createHostServerSocket: () => ({ connected: false, ready: new Promise(() => {}), close: async () => {}, reconnect: () => {}, send: () => false })
}));

import { startEnrolledHostConnection } from './server-connection.js';

afterEach(() => { mocks.adapter.stopBackgroundTask = vi.fn(); mocks.adapter.retainThread = vi.fn(); delete mocks.adapter.updateThreadSettings; });

function start() {
  startEnrolledHostConnection({ serverUrl: 'http://127.0.0.1:1/t/zcrs_abcdefghijklmnop', hostId: 'host', hostKey: 'key' });
  return mocks.commandOptions as { stopBackgroundTask: (input: unknown) => Promise<boolean>; retainThread: (input: unknown) => Promise<void> };
}

it('forwards background task stops to the thread runtime', async () => {
  const runtime = start();
  const input = { threadId: 't', providerThreadId: 'p', itemId: 'i' };
  mocks.adapter.stopBackgroundTask.mockResolvedValueOnce(true);
  await expect(runtime.stopBackgroundTask(input)).resolves.toBe(true);
  expect(mocks.adapter.stopBackgroundTask).toHaveBeenCalledWith(input);
});

it('reports a background stop as unsupported when the runtime has no stop', async () => {
  delete mocks.adapter.stopBackgroundTask;
  const runtime = start();
  await expect(runtime.stopBackgroundTask({ threadId: 't', providerThreadId: 'p', itemId: 'i' })).resolves.toBe(false);
});

it('forwards thread retain holds to the thread runtime', async () => {
  const runtime = start();
  const input = { threadId: 't', retainUntilMs: 5 };
  mocks.adapter.retainThread = vi.fn().mockResolvedValueOnce(undefined);
  await expect(runtime.retainThread(input)).resolves.toBeUndefined();
  expect(mocks.adapter.retainThread).toHaveBeenCalledWith(input);
});

it('accepts a thread retain as a no-op when the runtime has no retain', async () => {
  delete mocks.adapter.retainThread;
  const runtime = start();
  await expect(runtime.retainThread({ threadId: 't', retainUntilMs: 0 })).resolves.toBeUndefined();
});

it('forwards thread settings updates to the thread runtime verbatim', async () => {
  const runtime = start() as unknown as { updateThreadSettings: (input: unknown) => Promise<unknown> };
  const input = { threadId: 't', revision: 2, options: { permissionMode: 'full' } };
  const result = { status: 'applied', revision: 2, interrupted: false, cancelledRequestIds: [] };
  mocks.adapter.updateThreadSettings = vi.fn().mockResolvedValueOnce(result);
  await expect(runtime.updateThreadSettings(input)).resolves.toBe(result);
  expect(mocks.adapter.updateThreadSettings).toHaveBeenCalledWith(input);
});

it('answers thread settings updates as unsupported (never success) when the runtime lacks them', async () => {
  delete mocks.adapter.updateThreadSettings;
  const runtime = start() as unknown as { updateThreadSettings: (input: unknown) => Promise<unknown> };
  await expect(runtime.updateThreadSettings({ threadId: 't', revision: 1, options: {} })).resolves.toEqual({
    status: 'unsupported',
    reason: 'thread settings are not available on this host'
  });
});
