import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { SERVER_RUNTIME_PROTOCOL_VERSION } from '@zana-ai/zcc-contracts/runtime';

const h = vi.hoisted(() => ({ context: vi.fn(), codex: vi.fn() }));
vi.mock('./services/threads/thread-reads.js', () => ({ prepareThreadReads: async () => undefined }));
vi.mock('./services/prompts/codex-prompts.js', () => ({ llmCodexOperation: h.codex }));
vi.mock('./http/product-context.js', async original => ({
  ...await original<typeof import('./http/product-context.js')>(),
  createProductHttpContext: h.context
}));
vi.mock('./http/product-plugins.js', async original => ({
  ...await original<typeof import('./http/product-plugins.js')>(),
  createAttachedProductPluginService: () => ({ stop() {} }),
  startAttachedProductPluginService: async () => undefined
}));
vi.mock('./static-host.js', () => ({ startStaticHost: async () => ({ url: 'http://127.0.0.1:0/', close: async () => undefined }) }));
vi.mock('./runtime-database.js', () => ({ createRuntimeDatabase: () => ({ close() {} }) }));
vi.mock('./terminal-execution-service.js', () => ({ createTerminalExecutionService: () => ({ binding: { hostId: 'test-host' } }) }));
vi.mock('./terminal-session-service.js', () => ({ TerminalSessionService: class {
  refreshHostConnection() { return Promise.resolve(); }
} }));
vi.mock('@zana-ai/zcc-process-utils', async original => ({
  ...await original<typeof import('@zana-ai/zcc-process-utils')>(),
  installRuntimeLog() {}
}));

it('rejects llm-codex before startup and delegates once productContext is ready', async () => {
  const root = await mkdtemp(join(tmpdir(), 'utility-llm-codex-'));
  const parent = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
  const descriptor = Object.getOwnPropertyDescriptor(process, 'parentPort');
  Object.defineProperty(process, 'parentPort', { configurable: true, value: parent });
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  const send = async (request: unknown) => {
    const id = randomUUID();
    parent.emit('message', {
      data: {
        type: 'request',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        deadlineAt: new Date(Date.now() + 20_000).toISOString(),
        id,
        operation: 'llm-codex',
        request
      }
    });
    await vi.waitFor(() => expect(parent.postMessage.mock.calls.some(([m]) => m.id === id)).toBe(true));
    return parent.postMessage.mock.calls.find(([m]) => m.id === id)![0];
  };
  try {
    await import('./utility-entry.js');

    await expect(send({ action: 'status' })).resolves.toMatchObject({
      type: 'error',
      message: 'Codex prompt runtime is unavailable'
    });
    expect(h.codex).not.toHaveBeenCalled();

    const fakeContext = { hub: { subscribe: () => () => undefined }, db: {}, origins: {}, dispose() {} };
    h.context.mockReturnValue(fakeContext);
    parent.emit('message', {
      data: {
        type: 'start',
        protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
        dataDir: root,
        rendererRoot: root,
        version: '0.0.0-test',
        hostUrl: 'http://127.0.0.1:1',
        hostToken: 't'.repeat(32),
        hostSigningKey: 's'.repeat(32),
        hostBinding: { hostId: randomUUID(), instanceId: randomUUID() }
      }
    });
    await vi.waitFor(() => expect(parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ready' })));

    h.codex.mockResolvedValueOnce({ action: 'status', available: true });
    await expect(send({ action: 'status' })).resolves.toMatchObject({
      type: 'result',
      protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION,
      value: { action: 'status', available: true }
    });
    expect(h.codex).toHaveBeenCalledWith(fakeContext, { action: 'status' });
  } finally {
    parent.emit('message', { data: { type: 'stop', protocolVersion: SERVER_RUNTIME_PROTOCOL_VERSION } });
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    exit.mockRestore();
    if (descriptor) Object.defineProperty(process, 'parentPort', descriptor);
    else Reflect.deleteProperty(process, 'parentPort');
    await rm(root, { recursive: true, force: true });
  }
});
