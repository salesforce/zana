import { afterEach, expect, it } from 'vitest';
import { createPluginApi } from './plugin-api.js';
import type { ProductHttpContext } from '../http/product-context.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

it('exposes sdk.cliAgents, which needs a product context', async () => {
  const bare = createPluginApi('bare-cli-agents', '/tmp');
  cleanup.push(() => bare.dispose());
  expect(typeof bare.api.sdk.cliAgents.list).toBe('function');
  await expect(bare.api.sdk.cliAgents.list()).rejects.toThrow('zcc.sdk is not available in this runtime');
});

it('wires sdk.cliAgents to the product context and releases a subscription on dispose', async () => {
  const attached: string[] = [];
  const disposed: string[] = [];
  const context = {
    cliAgentFanout: { attach: ({ pluginId }: { pluginId: string }) => { attached.push(pluginId); return { begin: () => undefined, fail: () => undefined, dispose: () => { disposed.push(pluginId); } }; } },
    cliAgentFeed: { prime: () => undefined },
    cliAgentStateCache: { get: () => undefined },
    db: undefined,
    terminals: undefined
  } as unknown as ProductHttpContext;
  const handle = createPluginApi('wired-cli-agents', '/tmp', { productContext: context });
  cleanup.push(() => handle.dispose());
  // The list read fails against this thin context; the subscription path must still attach and release.
  const sub = handle.api.sdk.cliAgents.subscribe({ onEvent: () => undefined, onError: () => undefined });
  const resolved = await sub;
  expect(attached).toEqual(['wired-cli-agents']);
  await handle.dispose();
  expect(disposed).toEqual(['wired-cli-agents']);
  resolved.dispose();
  expect(disposed).toEqual(['wired-cli-agents']);
});

it('removes its dispose hook when the subscription is disposed first', async () => {
  const disposed: string[] = [];
  const context = {
    cliAgentFanout: { attach: () => ({ begin: () => undefined, fail: () => undefined, dispose: () => { disposed.push('x'); } }) },
    cliAgentFeed: { prime: () => undefined }
  } as unknown as ProductHttpContext;
  const handle = createPluginApi('manual-dispose', '/tmp', { productContext: context });
  cleanup.push(() => handle.dispose());
  const sub = await handle.api.sdk.cliAgents.subscribe({ onEvent: () => undefined, onError: () => undefined });
  sub.dispose();
  await handle.dispose();
  expect(disposed).toEqual(['x']);
});
