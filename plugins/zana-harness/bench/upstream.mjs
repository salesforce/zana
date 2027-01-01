import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxToolCall, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
export async function forward(directory, catalog, dispatch, plain = false) {
  const {
    createCodeMode,
    createScriptLedger,
    createServerHarness,
    PI_CONTEXT: ctx,
    renderCodemodeBuiltinsSection,
  } = await import(process.env.ZANA_BB_BUNDLE);
  const model = { provider: 'bench', modelId: 'fixture' },
    models = createModels();
  const provider = fauxProvider({
    provider: 'bench',
    api: 'bench-api',
    models: [{ id: 'fixture', contextWindow: 128000 }],
  });
  models.setProvider(provider.provider);
  const cm = createCodeMode({ hooks: [], scripts: createScriptLedger() });
  const tools = catalog
    .filter((t) => ['library_list', 'schedule_list', 'schedule_runs'].includes(t.name))
    .map(({ name, description, inputSchema }) => ({
      name,
      description,
      parameters: inputSchema,
      replay: 'unsafe',
      structuredOutputSchema: plain
        ? undefined
        : name === 'library_list'
          ? { type: 'array', items: { type: 'object' } }
          : { type: 'object' },
      execute: async (input) => {
        const text = (await dispatch(name, input)).contentItems[0].text;
        return { output: [{ type: 'text', text }], structuredOutput: plain ? undefined : JSON.parse(text) };
      },
    }));
  const extension = { name: 'fixture', tools },
    change = cm.agentChange('code-only', [extension]);
  const h = createServerHarness({
    directory,
    extensions: [extension, ...cm.extensions],
    resolveModels: () => models,
    onReport: () => {},
    onReopenedLate: () => {},
    log: () => {},
  });
  const c = await h.ensureConversation('thread', model);
  await c.configure({ model, ...change }, ctx);
  const instructions = renderCodemodeBuiltinsSection(tools, [extension]);
  let ordinal = 0,
    queue = Promise.resolve();
  const offered = change.modelTools[0];
  function execute(args) {
    const p = queue.then(async () => {
      const key = 'req' + ++ordinal;
      let raw,
        success = false;
      provider.setResponses([
        () =>
          fauxAssistantMessage([fauxToolCall('codemode', args, { id: key })], { stopReason: 'toolUse' }),
        (context) => {
          const r = context.messages.filter((m) => m.role === 'toolResult').at(-1);
          raw = r.content
            .filter((v) => v.type === 'text')
            .map((v) => v.text)
            .join('\n');
          success = !r.isError;
          return fauxAssistantMessage('Complete');
        },
      ]);
      const submission = await c.submit(
        { type: 'input', content: 'Run the provided script once.', requestId: key, whenBusy: 'reject' },
        ctx,
      );
      const settled = await submission.wait(ctx);
      if (settled.status !== 'done' || raw === undefined) throw Error('failed');
      return { success, contentItems: [{ type: 'inputText', text: raw }] };
    });
    queue = p.catch(() => {});
    return p;
  }
  return {
    tools: [
      { name: offered.name, description: offered.description, inputSchema: offered.parameters, execute },
    ],
    instructions,
    start() {},
    async close() {
      await h.close();
      await cm.close();
    },
  };
}
