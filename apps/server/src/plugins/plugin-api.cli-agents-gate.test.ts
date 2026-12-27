import { afterEach, expect, it, vi } from 'vitest';
import { createPluginApi } from './plugin-api.js';
import { cliAgentsGrantGate } from './plugin-cli-agents.js';
import type { ProductHttpContext } from '../http/product-context.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const ctx = (insertText: ReturnType<typeof vi.fn>) => ({ cliAgentOps: { insertText, submitText: vi.fn() } }) as unknown as ProductHttpContext;

it('denies insertText through sdk.cliAgents when createPluginApi gets no authorizeCliAgents (unset means deny)', async () => {
  const insertText = vi.fn();
  const handle = createPluginApi('gate-unset', '/tmp', { productContext: ctx(insertText) });
  cleanup.push(() => handle.dispose());
  await expect(handle.api.sdk.cliAgents.insertText('s', 'hi', { projectId: 'p' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  await expect(handle.api.sdk.cliAgents.submitText('s', 'hi', { projectId: 'p' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(handle.api.sdk.cliAgents.canSubmit()).toBe(false);
  expect(insertText).not.toHaveBeenCalled();
});

it('passes authorizeCliAgents and the kill switch through to the write path', async () => {
  const insertText = vi.fn(async () => ({ ok: true, value: { inserted: true, draftWasPending: false } }));
  let enabled = true;
  const handle = createPluginApi('gate-wired', '/tmp', { productContext: ctx(insertText), authorizeCliAgents: cliAgentsGrantGate(new Set(['insert'])), cliAgentWritesEnabled: () => enabled });
  cleanup.push(() => handle.dispose());
  expect(await handle.api.sdk.cliAgents.insertText('s', 'hi', { projectId: 'p' })).toEqual({ inserted: true, draftWasPending: false });
  await expect(handle.api.sdk.cliAgents.submitText('s', 'hi', { projectId: 'p' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  enabled = false;
  await expect(handle.api.sdk.cliAgents.insertText('s', 'hi', { projectId: 'p' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
});
