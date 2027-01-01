import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { expect, it, vi } from 'vitest';
import { openEngine } from './engine.js';
import { createSessionTools } from './tools.js';

it('returns valid JSON above 50 KiB, retrieves its tail through Pi, then replays without a tool call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zana-large-tool-'));
  const model = { provider: 'oversized', modelId: 'local' };
  const provider = fauxProvider({
    provider: model.provider,
    api: 'fixture',
    models: [{ id: model.modelId, contextWindow: 128000 }],
  });
  const models = createModels();
  models.setProvider(provider.provider);
  const text = JSON.stringify([{ padding: 'z'.repeat(262145), tail: 'tail-marker:ready' }]);
  const dispatch = vi.fn(async () => ({ success: true, contentItems: [{ type: 'inputText', text }] }));
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1], id: string) =>
    fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: 'toolUse' });
  provider.setResponses([
    call('library_list', {}, 'large-read'),
    (ctx) => {
      const item = ctx.messages.filter((m) => m.role === 'toolResult').at(-1)?.content[0];
      if (item?.type !== 'text') throw Error('Missing oversized result');
      expect(Buffer.byteLength(item.text)).toBeLessThan(51200);
      const body = JSON.parse(item.text);
      expect(body).toMatchObject({ truncated: true, bytes: Buffer.byteLength(text) });
      expect(body.preview).not.toContain('tail-marker');
      return call('script_output', { id: body.outputId, search: 'tail-marker' }, 'read-tail');
    },
    (ctx) => {
      const item = ctx.messages.filter((m) => m.role === 'toolResult').at(-1)?.content[0];
      if (item?.type !== 'text') throw Error('Missing page');
      expect(JSON.parse(item.text)).toMatchObject({ text: 'tail-marker:ready"}]', nextOffset: null });
      return fauxAssistantMessage('ready');
    },
  ]);
  try {
    for (let i = 0; i < 2; i++) {
      const resources = createSessionTools({
        directory: dir,
        mode: 'direct',
        dispatch,
        dynamicTools: [
          {
            name: 'library_list',
            description: 'Read documents',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      });
      await resources.start();
      const engine = await openEngine({
        databasePath: join(dir, 'session.sqlite'),
        models,
        model,
        tools: resources.tools,
      });
      try {
        const result = await (await engine.submit({ requestId: 'once', text: 'Find the marker.' })).wait();
        expect(result.text).toBe('ready');
        expect(dispatch).toHaveBeenCalledOnce();
        expect(provider.state.callCount).toBe(3);
      } finally {
        await engine.close();
        await resources.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
