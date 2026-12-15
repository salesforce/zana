import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { SERVER_RUNTIME_PROTOCOL_VERSION } from '@zana-ai/zcc-contracts/runtime';

const h = vi.hoisted(() => ({
  config: { pluginSafeMode: true }, emit: vi.fn(), refresh: vi.fn(async () => undefined), development: vi.fn(async () => undefined), legacyEnv: vi.fn(async () => undefined),
  context: null as any, close: vi.fn(async () => undefined), databaseClose: vi.fn()
}));
vi.mock('./services/threads/thread-reads.js', async original => ({
  ...await original<typeof import('./services/threads/thread-reads.js')>(), prepareThreadReads: async () => undefined
}));
vi.mock('./http/product-context.js', async original => ({
  ...await original<typeof import('./http/product-context.js')>(), createProductHttpContext: () => h.context
}));
vi.mock('./http/product-plugins.js', async original => ({
  ...await original<typeof import('./http/product-plugins.js')>(),
  createAttachedProductPluginService: (ctx: any) => {
    ctx.plugins = { refreshSafeMode: h.refresh, refreshDevelopmentMode: h.development, refreshLegacyEnv: h.legacyEnv, stop() {} };
    return ctx.plugins;
  },
  startAttachedProductPluginService: async () => undefined
}));
vi.mock('./static-host.js', () => ({ startStaticHost: async () => ({ url: 'http://127.0.0.1:0/', close: h.close }) }));
vi.mock('./runtime-database.js', () => ({ createRuntimeDatabase: () => ({ close: h.databaseClose }) }));
vi.mock('./terminal-execution-service.js', () => ({ createTerminalExecutionService: () => ({ binding: { hostId: 'test-host' } }) }));
vi.mock('./terminal-session-service.js', () => ({ TerminalSessionService: class {
  refreshHostConnection() { return Promise.resolve(); }
} }));
vi.mock('@zana-ai/zcc-process-utils', async original => ({
  ...await original<typeof import('@zana-ai/zcc-process-utils')>(), installRuntimeLog() {}
}));
vi.mock('./runtime-request-boundary.js', () => ({
  dispatchRuntimeMessage: async (data: any, reply: (data: unknown) => void, handler: (data: unknown) => Promise<void>) => {
    try { await handler(data); }
    catch (error) { reply({ type: 'error', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: data.id, message: (error as Error).message }); }
  }
}));

it('refreshes plugin policy and publishes the owner config through utility-process messages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'utility-config-'));
  const parent = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
  const descriptor = Object.getOwnPropertyDescriptor(process, 'parentPort');
  Object.defineProperty(process, 'parentPort', { configurable: true, value: parent });
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  h.context = { enrollToken: 'e'.repeat(64), dataDir: root, productInstanceId: '33333333-3333-4333-8333-333333333333',
    db: {}, hub: { emit: h.emit, subscribe: () => () => undefined }, config: { getConfig: () => h.config } };
  let id = 0;
  let stopped = false;
  const publish = async (channel: string, args: unknown[] = []) => {
    const requestId = `config-event-${++id}`;
    parent.emit('message', { data: { type: 'request', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
      id: requestId, deadlineAt: new Date(Date.now() + 20_000).toISOString(), operation: 'product-event', channel, args } });
    await vi.waitFor(() => expect(parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'result', id: requestId, value: true })));
  };
  try {
    await import('./utility-entry.js');
    parent.emit('message', { data: { type: 'request', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: 'unavailable-enrollment', deadlineAt: new Date(Date.now() + 20_000).toISOString(), operation: 'desktop-host-enrollment' } });
    await vi.waitFor(() => expect(parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 'unavailable-enrollment', type: 'error', message: 'Desktop server is unavailable' })));
    parent.emit('message', { data: { type: 'request', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: 'unavailable-token', deadlineAt: new Date(Date.now() + 20_000).toISOString(), operation: 'host-enroll-token' } });
    await vi.waitFor(() => expect(parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 'unavailable-token', type: 'error', message: 'Desktop server is unavailable' })));
    parent.emit('message', { data: { type: 'request', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION, id: 'unavailable-checks', deadlineAt: new Date(Date.now() + 20_000).toISOString(), operation: 'named-checks-get', scope: { kind: 'global' } } });
    await vi.waitFor(() => expect(parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 'unavailable-checks', type: 'error', message: 'named checks storage is unavailable' })));
    await publish('config:onChanged', [{ pluginSafeMode: false }]);
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.development).not.toHaveBeenCalled();
    expect(h.legacyEnv).not.toHaveBeenCalled();
    expect(h.emit).not.toHaveBeenCalled();
    parent.emit('message', { data: { type: 'start', dataDir: root, rendererRoot: root,
      hostBinding: { hostId: 'test-host', instanceId: 'test-instance' } } });
    await vi.waitFor(() => expect(parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ready' })));

    const command = async (operation: string, fields: Record<string, unknown>) => {
      const requestId = `checks-${++id}`;
      parent.emit('message', { data: { type: 'request', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        id: requestId, deadlineAt: new Date(Date.now() + 20_000).toISOString(), operation, ...fields } });
      await vi.waitFor(() => expect(parent.postMessage.mock.calls.some(([reply]) => reply.id === requestId)).toBe(true));
      return parent.postMessage.mock.calls.find(([reply]) => reply.id === requestId)![0];
    };
    expect(await command('desktop-host-enrollment', {})).toMatchObject({ type: 'result', value: {
      serverInstanceId: h.context.productInstanceId, serverUrl: 'http://127.0.0.1:0/', host: null
    } });
    expect(await command('host-enroll-token', {})).toMatchObject({ type: 'result', value: h.context.enrollToken });
    const globalChecks = [{ name: 'test', command: 'printf global' }];
    expect(await command('named-checks-set', { scope: { kind: 'global' }, checks: globalChecks })).toMatchObject({ type: 'result', value: globalChecks });
    expect(await command('named-checks-get', { scope: { kind: 'global' } })).toMatchObject({ type: 'result', value: globalChecks });
    expect(await command('named-checks-get', { scope: { kind: 'project', projectId: 'missing' } })).toMatchObject({ type: 'error', message: 'named checks project is not registered' });
    const project = (await command('projects-add', { path: root })).value;
    const projectChecks = [{ name: 'test', command: 'printf project' }];
    expect(await command('named-checks-set', { scope: { kind: 'project', projectId: project.id }, checks: projectChecks })).toMatchObject({ type: 'result', value: projectChecks });
    expect(await command('named-checks-get', { scope: { kind: 'project', projectId: project.id } })).toMatchObject({ type: 'result', value: projectChecks });
    expect(await command('project-settings-get', { projectId: project.id })).not.toHaveProperty('value.namedChecks');

    await publish('config:onChanged', [{ pluginSafeMode: false }]);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.development).toHaveBeenCalledTimes(1);
    expect(h.legacyEnv).toHaveBeenCalledTimes(1);
    expect(h.emit).toHaveBeenCalledWith('config:changed', { pluginSafeMode: true });
    h.config = { pluginSafeMode: false };
    await publish('product:reset', [{ pluginSafeMode: true }]);
    expect(h.refresh).toHaveBeenCalledTimes(2);
    expect(h.development).toHaveBeenCalledTimes(2);
    expect(h.legacyEnv).toHaveBeenCalledTimes(2);
    expect(h.emit).toHaveBeenCalledWith('config:changed', { pluginSafeMode: false });
    expect(h.emit).toHaveBeenCalledWith('library:changed', {});
    await publish('goals:onChanged');
    expect(h.refresh).toHaveBeenCalledTimes(2);
    expect(h.development).toHaveBeenCalledTimes(2);
    expect(h.legacyEnv).toHaveBeenCalledTimes(2);

    delete h.context.plugins;
    await publish('config:onChanged');
    expect(h.refresh).toHaveBeenCalledTimes(2);
    expect(h.development).toHaveBeenCalledTimes(2);
    expect(h.legacyEnv).toHaveBeenCalledTimes(2);
    parent.emit('message', { data: { type: 'stop' } });
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    stopped = true;
    expect(h.close).toHaveBeenCalledOnce();
    expect(h.databaseClose).toHaveBeenCalledOnce();
  } finally {
    if (!stopped) {
      parent.emit('message', { data: { type: 'stop' } });
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    }
    exit.mockRestore();
    if (descriptor) Object.defineProperty(process, 'parentPort', descriptor);
    else Reflect.deleteProperty(process, 'parentPort');
    await rm(root, { recursive: true, force: true });
  }
});
