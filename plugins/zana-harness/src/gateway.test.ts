import { z } from 'zod';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSessionTools } from './tools.js';
import { it, expect, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { createPluginServicesRegistry } from '@zana-ai/zcc-plugin-sdk/server';
import { installGateway } from './gateway.js';
const ctx = { threadId: 'thread', projectId: 'project' };
const one = {
  server: 'A',
  name: 'list',
  transport: 'http',
  handle: 'ha',
  generation: 'one',
  description: 'test',
  parameters: {},
  access: 'read',
};
const two = { ...one, server: 'B', transport: 'stdio', handle: 'hb', access: 'review' };
const args = { handle: 'ha', generation: 'one', input: {} };
function setup() {
  const services = createPluginServicesRegistry();
  const { zcc, harness } = createFakePluginHost({ pluginId: 'zana-harness', services });
  installGateway(zcc);
  const list = vi.fn(async () => ({ tools: [one, two], nextCursor: 'page2' }));
  const describe = vi.fn(async ({ handle }: { handle: string }) => (handle === 'ha' ? one : two));
  const invoke = vi.fn(async () => ({
    ok: true,
    structuredContent: [{ name: 'first' }],
    text: 'clipped',
    secret: 'not-returned',
  }));
  const cancel = vi.fn(async () => {});
  const enable = () => services.provide('zana-mcp-gateway', { list, describe, invoke, cancel });
  return { harness, enable, list, describe, invoke, cancel };
}
it('keeps discovery scoped, preserves structured data, and prevents action promotion', async () => {
  const { harness, enable, invoke, list } = setup();
  try {
    const configure = harness.agentConfigurers[0]!;
    const config = { ...ctx, provider: { id: 'zana-harness' } };
    expect(await configure(config)).toEqual({ tools: [] });
    const disable = enable();
    expect(await configure({ ...config, provider: { id: 'codex' } })).toEqual({ tools: [] });
    expect(await configure(config)).toEqual({ tools: ['mcp_catalog', 'mcp_read', 'mcp_action'] });
    expect(await harness.callAgentTool('mcp_catalog', {}, ctx)).toMatchObject({
      tools: [one, two],
      nextCursor: 'page2',
    });
    expect(list).toHaveBeenCalledWith(expect.objectContaining(ctx));
    expect(await harness.callAgentTool('mcp_read', args, ctx)).toEqual({
      ok: true,
      value: [{ name: 'first' }],
    });
    expect(await harness.callAgentTool('mcp_read', { ...args, handle: 'hb' }, ctx)).toMatchObject({
      ok: false,
    });
    expect(await harness.callAgentTool('mcp_action', { ...args, handle: 'hb' }, ctx)).toMatchObject({
      ok: true,
    });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...ctx, access: 'review', handle: 'hb' }),
    );
    expect(await harness.callAgentTool('mcp_read', { ...args, generation: 'stale' }, ctx)).toMatchObject({
      ok: false,
    });
    list.mockResolvedValueOnce({ tools: [one, one], nextCursor: 'more' });
    expect(await harness.callAgentTool('mcp_catalog', {}, ctx)).toMatchObject({ ok: false });
    disable();
    expect(await harness.callAgentTool('mcp_read', args, ctx)).toMatchObject({ ok: false });
    expect(
      harness.registrations.agentTools.find((t) => t.name === 'mcp_action')?.programNamespace,
    ).toBeUndefined();
  } finally {
    await harness.dispose();
  }
});
it('cancels the matching downstream request and rejects large or ambiguous responses', async () => {
  const { harness, enable, invoke, cancel } = setup();
  const disable = enable();
  try {
    const tool = harness.registrations.agentTools.find((t) => t.name === 'mcp_read')!;
    const controller = new AbortController();
    invoke.mockImplementationOnce(() => new Promise(() => {}));
    const waiting = tool.execute(args, { ...ctx, signal: controller.signal });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
    controller.abort();
    expect(await waiting).toMatchObject({ ok: false });
    expect(cancel).toHaveBeenCalledOnce();
    const huge = { ...args, input: { value: 'x'.repeat(1100000) } };
    expect(await harness.callAgentTool('mcp_read', huge, ctx)).toMatchObject({ ok: false });
    invoke.mockRejectedValueOnce(Error('private transport error'));
    expect(await harness.callAgentTool('mcp_action', { ...args, handle: 'hb' }, ctx)).toMatchObject({
      ok: false,
      error: expect.stringContaining('unconfirmed'),
    });
    expect(invoke).toHaveBeenCalledTimes(2);
  } finally {
    disable();
    await harness.dispose();
  }
});

it.each(['direct', 'both', 'code-only'] as const)(
  'routes the same approved read in %s and denies a stale generation',
  async (mode) => {
    const directory = await mkdtemp(join(tmpdir(), 'zh-gateway-'));
    const { harness, enable, invoke, describe } = setup();
    const disable = enable();
    const session = createSessionTools({
      mode,
      directory,
      dynamicTools: harness.registrations.agentTools.map((t) => ({
        name: t.name,
        inputSchema: z.record(z.string(), z.unknown()).parse(t.inputSchema),
        description: t.description,
        alwaysListed: t.alwaysListed,
        programNamespace: t.programNamespace,
      })),
      dispatch: async (name, input) => {
        const value = await harness.callAgentTool(name.replace(/^program\.mcp\./, ''), input, ctx);
        return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] };
      },
    });
    const run = (name: string, input: Record<string, unknown>) =>
      session.tools
        .find((t) => t.name === name)!
        .execute(input, new AbortController().signal, crypto.randomUUID());
    try {
      await session.start();
      expect(session.tools.some((t) => t.name === 'mcp_action')).toBe(true);
      if (mode !== 'code-only') {
        expect(await run('mcp_read', args)).toEqual({
          success: true,
          contentItems: [
            { type: 'inputText', text: JSON.stringify({ ok: true, value: [{ name: 'first' }] }) },
          ],
        });
      }
      if (mode !== 'direct') {
        const code = 'return (await tools.mcp_read(' + JSON.stringify(args) + ')).value';
        expect(await run('zana_program', { code })).toEqual([{ name: 'first' }]);
        expect(await run('zana_program', { code: 'return tools.mcp_action({})' })).toMatchObject({
          success: false,
        });
        invoke.mockResolvedValueOnce({
          ok: true,
          structuredContent: Array.from({ length: 1000 }, (_, i) => ({
            name: 'row-' + i + '-'.repeat(150),
          })),
          text: 'clipped',
          secret: 'omitted',
        });
        expect(await run('zana_program', { code: code + '.length' })).toBe(1000);
      }
      const before = invoke.mock.calls.length;
      describe.mockResolvedValueOnce({ ...one, generation: 'replacement' });
      expect(await harness.callAgentTool('mcp_read', args, ctx)).toMatchObject({ ok: false });
      expect(invoke.mock.calls).toHaveLength(before);
    } finally {
      await session.close();
      disable();
      await harness.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
