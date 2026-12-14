import { beforeEach, expect, it, vi } from 'vitest';
const run = vi.hoisted(() => vi.fn());
const primary = vi.hoisted(() => vi.fn());
vi.mock('@zana-ai/zcc-db', () => ({ getPrimaryHost: primary }));
vi.mock('@zana-ai/zcc-llm', () => ({
  ClaudeCliProvider: class {
    run = run;
  }
}));
import { completePluginAssistant } from './plugin-assistant.js';
const ctx = () =>
  ({
    config: {
      getConfig: () => ({ harnesses: { byId: { claude: { binary: '/configured/claude' } } } })
    }
  }) as any;
const input = { instructions: 'Return a decision', prompt: 'Which Project?' };
beforeEach(() => {
  primary.mockReset().mockReturnValue({ id: 'primary' });
  run.mockReset().mockResolvedValue({ ok: true, text: 'answer' });
});
it('pins mini to the primary machine without tools, fallback or caller-supplied routes', async () => {
  const model = 'gpt-5.4-mini';
  const callHostOnlineRpc = vi.fn().mockResolvedValue({ model, value: { text: 'RUN' } });
  const context = { ...ctx(), hostHub: { callHostOnlineRpc } };
  expect(await completePluginAssistant(context, { ...input, model })).toEqual({ text: 'RUN' });
  expect(callHostOnlineRpc).toHaveBeenCalledWith({hostId:'primary',timeoutMs:30000,command:{
    type:'codex.inference.complete',model,reasoningEffort:'none',timeoutMs:30000,
    prompt:expect.stringContaining(input.prompt),outputSchema:expect.objectContaining({required:['text'],additionalProperties:false})
  }});
  expect(callHostOnlineRpc.mock.calls[0]![0].command.prompt).toContain(input.instructions);
  for (const extra of [{model:'opus'}, {model:'gpt-5'}, {model,hostId:'other'}, {model, harness:'claude'}]) {
    await expect(completePluginAssistant(context, { ...input, ...extra } as never)).rejects.toThrow();
  }
  primary.mockReturnValueOnce(null);
  await expect(completePluginAssistant(context,{...input,model})).rejects.toThrow(/primary machine/);
  expect(callHostOnlineRpc).toHaveBeenCalledOnce();
  for (const result of [{model:'other',value:{text:'RUN'}}, ...[undefined,' ', 'a'.repeat(6001)].map(text=>({model,value:{text}}))]) {
    callHostOnlineRpc.mockResolvedValueOnce(result);
    await expect(completePluginAssistant(context,{...input,model})).rejects.toThrow(/Invalid/);
  }
  callHostOnlineRpc.mockRejectedValueOnce(new Error('sensitive error'));
  await expect(completePluginAssistant(context,{...input,model})).rejects.toThrow(/Codex login/);
  expect(run).not.toHaveBeenCalled();
});
it('shares the admission limit with Haiku and discards canceled Codex answers', async () => {
  const controller = new AbortController();
  const model = 'gpt-5.4-mini';
  const callHostOnlineRpc = vi.fn(async () => ({model, value:{text:'RUN'}}));
  const context = { ...ctx(), hostHub: { callHostOnlineRpc } };
  const pending = [1,2].map(() => completePluginAssistant(context,{...input,model,signal:controller.signal}));
  const blocked = completePluginAssistant(context,input);
  controller.abort();
  await Promise.all([expect(blocked).rejects.toThrow(/busy/), ...pending.map(task=>expect(task).rejects.toThrow(/abort/i))]);
  expect(await completePluginAssistant(context,{...input,model:'haiku'})).toEqual({text:'answer'});
});
it('uses text-only inference with hard timeout and output cap', async () => {
  expect(await completePluginAssistant(ctx(), input)).toEqual({ text: 'answer' });
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      model: 'haiku',
      timeoutMs: 30000,
      maxOutputChars: 6000,
      system: input.instructions,
      user: input.prompt
    })
  );
});
it('limits concurrent inference and releases capacity after failures', async () => {
  const context = ctx();
  const resolves: Array<(v: unknown) => void> = [];
  run.mockImplementation(
    () =>
      new Promise((r) => {
        resolves.push(r);
      })
  );
  const one = completePluginAssistant(context, input),
    two = completePluginAssistant(context, input);
  await expect(completePluginAssistant(context, input)).rejects.toThrow(/busy/);
  resolves[0]({ ok: true, text: 'first' });
  resolves[1]({ ok: true, text: 'second' });
  await Promise.all([one, two]);
  run.mockRejectedValueOnce(new Error('error'));
  await expect(completePluginAssistant(context, input)).rejects.toThrow('error');
  run.mockResolvedValueOnce({ ok: true, text: 'third' });
  expect(await completePluginAssistant(context, input)).toEqual({ text: 'third' });
});
it.each([
  { ok: false, text: '' },
  { ok: true, text: ' ' }
])('rejects unavailable or empty output %j', async (result) => {
  run.mockResolvedValue(result);
  await expect(
    completePluginAssistant({ config: { getConfig: () => ({}) } } as any, input)
  ).rejects.toThrow(/unavailable/);
});
it('rejects invalid/oversized input and honors cancellation before and after inference', async () => {
  await expect(
    completePluginAssistant(ctx(), { ...input, prompt: 'a'.repeat(60001) })
  ).rejects.toThrow();
  const controller = new AbortController();
  controller.abort();
  await expect(
    completePluginAssistant(ctx(), { ...input, signal: controller.signal })
  ).rejects.toThrow();
  const later = new AbortController();
  run.mockImplementationOnce(async () => {
    later.abort();
    return { ok: true, text: 'late' };
  });
  await expect(
    completePluginAssistant(ctx(), { ...input, signal: later.signal })
  ).rejects.toThrow();
});
