import { afterEach, expect, it, vi } from 'vitest';
import { forward } from './upstream.mjs';

const { responses } = vi.hoisted(() => ({ responses: vi.fn() }));
vi.mock('@earendil-works/pi-ai/providers/faux', async (original) => {
  const faux = await original();
  return {
    ...faux,
    fauxProvider: (options) => ({ ...faux.fauxProvider(options), setResponses: responses }),
  };
});

const catalog = ['library_list', 'schedule_list', 'schedule_runs', 'forbidden'].map((name) => ({
  name,
  description: name,
  inputSchema: { type: 'object' },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock('./fixture.mjs');
  vi.clearAllMocks();
});

async function setup(plain = false) {
  const closeServer = vi.fn();
  const closeCodeMode = vi.fn();
  const submit = vi.fn();
  const offered = { name: 'codemode', description: 'Execute', parameters: { type: 'object' } };
  const configure = vi.fn();
  let tools;
  // Redirect the external bundle import to a local, mocked module.
  vi.stubEnv('ZANA_BB_BUNDLE', './fixture.mjs');
  vi.doMock('./fixture.mjs', () => ({
    createScriptLedger: () => ({}),
    createCodeMode: () => ({
      agentChange: (mode, [extension]) => {
        expect(mode).toBe('code-only');
        tools = extension.tools;
        return { modelTools: [offered] };
      },
      extensions: [],
      close: closeCodeMode,
    }),
    createServerHarness: ({ resolveModels }) => {
      expect(resolveModels()).toBeDefined();
      return { close: closeServer, ensureConversation: () => ({ configure, submit }) };
    },
    PI_CONTEXT: 'ctx',
    renderCodemodeBuiltinsSection: (items) => items.map((t) => t.name).join(','),
  }));
  const dispatch = vi.fn(async () => ({
    contentItems: [{ text: plain ? 'text only' : '[{"title":"doc"}]' }],
  }));
  const resource = await forward('fixture', catalog, dispatch, plain);
  resource.start();
  expect(configure).toHaveBeenCalledWith(expect.objectContaining({ modelTools: [offered] }), 'ctx');
  return { resource, tools, dispatch, closeServer, closeCodeMode, submit };
}

it('exposes only approved reads and returns both serialized and typed results', async () => {
  const { resource, tools, dispatch, closeServer, closeCodeMode } = await setup();
  expect(resource.instructions).toBe('library_list,schedule_list,schedule_runs');
  expect(resource.tools).toMatchObject([{ name: 'codemode', inputSchema: { type: 'object' } }]);
  expect(tools.map((tool) => tool.structuredOutputSchema.type)).toEqual(['array', 'object', 'object']);
  expect(await tools[0].execute({})).toEqual({
    output: [{ type: 'text', text: '[{"title":"doc"}]' }],
    structuredOutput: [{ title: 'doc' }],
  });
  expect(dispatch).toHaveBeenCalledWith('library_list', {});
  await resource.close();
  expect(closeServer).toHaveBeenCalledOnce();
  expect(closeCodeMode).toHaveBeenCalledOnce();
});

it('keeps the plain text control free of JSON parsing and structured schemas', async () => {
  const { resource, tools } = await setup(true);
  expect(tools.every((tool) => tool.structuredOutputSchema === undefined)).toBe(true);
  expect(await tools[1].execute({})).toEqual({
    output: [{ type: 'text', text: 'text only' }],
    structuredOutput: undefined,
  });
  await resource.close();
});

it('serializes submissions and recovers after an incomplete turn without reusing its response', async () => {
  const { resource, submit } = await setup();
  const scripts = [];
  submit.mockImplementation(({ requestId, whenBusy }) => ({
    wait: async () => {
      const [first, last] = responses.mock.lastCall[0];
      const [call] = first().content;
      expect(call).toMatchObject({ name: 'codemode', id: requestId });
      expect(whenBusy).toBe('reject');
      scripts.push(call.arguments.code);
      if (requestId === 'req1') return { status: 'failed' };
      if (requestId === 'req2') return { status: 'done' };
      last({
        messages: [
          { role: 'toolResult', content: [{ type: 'text', text: 'old' }] },
          { role: 'assistant' },
          {
            role: 'toolResult',
            isError: requestId === 'req3',
            content: [{ type: 'text', text: 'first' }, { type: 'image' }, { type: 'text', text: 'last' }],
          },
        ],
      });
      return { status: 'done' };
    },
  }));
  const results = await Promise.allSettled(
    ['a', 'b', 'c', 'd'].map((code) => resource.tools[0].execute({ code })),
  );
  expect(scripts).toEqual(['a', 'b', 'c', 'd']);
  expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'fulfilled', 'fulfilled']);
  expect(results[2].value.success).toBe(false);
  expect(results[3].value).toEqual({
    success: true,
    contentItems: [{ type: 'inputText', text: 'first\nlast' }],
  });
  await resource.close();
});
