import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { jsonSchemaAgentToolRecord, normalizeRegisteredAgentTool } from '@zana-ai/zcc-plugin-sdk/internal/host-policy';
import {
  GENERIC_AGENT_TOOL_GLYPH,
  HOST_SESSION_INSTRUCTIONS_MAX,
  HOST_SESSION_TOOLS_MAX,
  invokePluginAgentTool,
  mcpInputSchema,
  LIVE_INSTRUCTION_MAX,
  panelAgentGrounding,
  packHostSessionTooling,
  resolvePluginSessionTools,
  safePackPluginSession,
  toDynamicTool,
  type PluginAgentToolSource
} from './plugin-agent-tools.js';

function tool(
  name: string,
  execute: Parameters<typeof jsonSchemaAgentToolRecord>[0]['execute'] = async (input) => input
) {
  return jsonSchemaAgentToolRecord({
    name,
    description: `${name} tool`,
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    execute
  });
}

function source(partial: Partial<PluginAgentToolSource> & { pluginId: string }): PluginAgentToolSource {
  return {
    tools: [],
    ...partial
  };
}

describe('toDynamicTool', () => {
  it('fills an empty object schema and default presentation when they are omitted', () => {
    expect(toDynamicTool(jsonSchemaAgentToolRecord({
      name: 'bare',
      description: 'Bare',
      execute: async () => undefined
    }))).toEqual({
      name: 'bare',
      description: 'Bare',
      inputSchema: { type: 'object', properties: {} },
      presentation: {
        label: { pending: 'Running bare', completed: 'Ran bare' },
        icon: { glyph: GENERIC_AGENT_TOOL_GLYPH }
      }
    });
  });
});

describe('resolvePluginSessionTools', () => {
  it('attributes per-tool instructions into the session prompt', async () => {
    const record = jsonSchemaAgentToolRecord({
      name: 'note_search',
      description: 'Search',
      instructions: 'Prefer exact titles.',
      execute: async () => 'ok'
    });
    const session = await resolvePluginSessionTools([
      source({ pluginId: 'notes', tools: [record] })
    ], { threadId: 'thr-1', projectId: 'proj-1' });
    expect(session.instructions).toBe(
      'The following instructions come from the ZCC plugin "notes" for its tool "note_search":\n\nPrefer exact titles.'
    );
  });

  it('includes every registered tool when a plugin has no configure()', async () => {
    const session = await resolvePluginSessionTools([
      source({
        pluginId: 'notes',
        tools: [tool('note_search'), tool('note_read')],
        extraInstructions: ['  Keep notes short.  ']
      })
    ], { threadId: 'thr-1', projectId: 'proj-1' });
    expect(session.tools.map((row) => row.name)).toEqual(['note_search', 'note_read']);
    expect(session.instructions).toBe('Keep notes short.');
  });

  it('evaluates live instruction providers, caps them, and swallows throws', async () => {
    const session = await resolvePluginSessionTools([
      source({
        pluginId: 'tunnel',
        extraInstructionProviders: [
          (ctx) => `Tunnel for ${ctx.threadId} in ${ctx.projectId} ${'x'.repeat(5000)}`,
          () => {
            throw new Error('boom');
          },
          () => null
        ]
      })
    ], { threadId: 'thr-1', projectId: 'proj-1' });
    expect(session.instructions?.startsWith('Tunnel for thr-1 in proj-1 ')).toBe(true);
    expect(session.instructions?.length).toBe(LIVE_INSTRUCTION_MAX);
  });

  it('omits tools when configure() returns an empty object', async () => {
    const session = await resolvePluginSessionTools([
      source({
        pluginId: 'salesforce',
        tools: [tool('sf_soql'), tool('sf_apex')],
        configurers: [() => ({})]
      })
    ], { threadId: 'thr-1', projectId: 'proj-1' });
    expect(session.tools).toEqual([]);
    expect(session.instructions).toBeUndefined();
  });

  it('keeps only the names configure() listed and appends its instructions', async () => {
    const session = await resolvePluginSessionTools([
      source({
        pluginId: 'salesforce',
        tools: [tool('sf_soql'), tool('sf_apex'), tool('sf_hidden')],
        extraInstructions: ['Always confirm writes.'],
        configurers: [() => ({
          tools: ['sf_soql', 'sf_apex'],
          instructions: 'Use Salesforce tools.'
        })]
      })
    ], { threadId: 'thr-1', projectId: 'proj-1' });
    expect(session.tools.map((row) => row.name)).toEqual(['sf_soql', 'sf_apex']);
    expect(session.instructions).toBe('Always confirm writes.\n\nUse Salesforce tools.');
  });

  it('drops a plugin that throws from configure() without blocking later plugins', async () => {
    const session = await resolvePluginSessionTools([
      source({
        pluginId: 'broken',
        tools: [tool('boom')],
        configurers: [() => {
          throw new Error('configure failed');
        }]
      }),
      source({
        pluginId: 'ok',
        tools: [tool('echo')]
      })
    ], { threadId: 'thr-1', projectId: 'proj-1' });
    expect(session.tools.map((row) => row.name)).toEqual(['echo']);
  });

  it('keeps the first plugin when two register the same tool name', async () => {
    const session = await resolvePluginSessionTools([
      source({ pluginId: 'a', tools: [tool('shared')] }),
      source({ pluginId: 'b', tools: [tool('shared')] })
    ], { threadId: 'thr-1', projectId: 'proj-1' });
    expect(session.tools).toHaveLength(1);
    expect(session.tools[0]?.description).toBe('shared tool');
  });

  it('appends per-tool instructions attributed to the plugin', async () => {
    const session = await resolvePluginSessionTools([
      source({
        pluginId: 'notes',
        tools: [jsonSchemaAgentToolRecord({
          name: 'note_search',
          description: 'Search notes',
          instructions: 'Prefer recent notes.',
          execute: async () => undefined
        })]
      })
    ], { threadId: 'thr-1', projectId: 'proj-1' });
    expect(session.instructions).toContain('ZCC plugin "notes"');
    expect(session.instructions).toContain('note_search');
    expect(session.instructions).toContain('Prefer recent notes.');
  });

  it('treats configure() tools: [] as no tools from that plugin', async () => {
    const session = await resolvePluginSessionTools([
      source({
        pluginId: 'gated',
        tools: [tool('hidden')],
        configurers: [() => ({ tools: [] })]
      })
    ], { threadId: 'thr-1', projectId: 'proj-1' });
    expect(session.tools).toEqual([]);
  });

  it('passes frozen plugin metadata into configure()', async () => {
    const seen: Array<unknown> = [];
    const session = await resolvePluginSessionTools([
      source({
        pluginId: 'notes',
        tools: [tool('echo')],
        pluginMetadata: { ticket: 'W-1' },
        configurers: [(ctx) => {
          seen.push(ctx.pluginMetadata);
          expect(Object.isFrozen(ctx.pluginMetadata)).toBe(true);
          expect(() => {
            (ctx.pluginMetadata as { extra?: string }).extra = 'no';
          }).toThrow();
          return { tools: ['echo'], instructions: String((ctx.pluginMetadata as { ticket?: string })?.ticket) };
        }]
      })
    ], { threadId: 'thr-1', projectId: 'proj-1' });
    expect(seen).toEqual([{ ticket: 'W-1' }]);
    expect(session.instructions).toBe('W-1');
  });

  it('applies per-tool parameter overrides from configure()', async () => {
    const session = await resolvePluginSessionTools([
      source({
        pluginId: 'workflows',
        tools: [tool('zcc_workflow_result')],
        configurers: [() => ({
          tools: [{
            name: 'zcc_workflow_result',
            parameters: {
              type: 'object',
              properties: { value: { type: 'string' } },
              required: ['value']
            }
          }]
        })]
      })
    ], { threadId: 'thr-worker', projectId: 'proj-1' });
    expect(session.tools).toEqual([
      expect.objectContaining({
        name: 'zcc_workflow_result',
        inputSchema: {
          type: 'object',
          properties: { value: { type: 'string' } },
          required: ['value']
        }
      })
    ]);
  });
});

describe('panel agent grounding', () => {
  const panelCtx = { threadId: 'thr-1', projectId: 'proj-1', origin: { kind: null, pluginId: 'tasks' } };

  it('grounds the origin plugin\'s panel thread first, naming its page, view and selected tools', async () => {
    const session = await resolvePluginSessionTools([
      source({ pluginId: 'notes', tools: [tool('note_search')], extraInstructions: ['Notes rule.'] }),
      source({
        pluginId: 'tasks',
        name: 'Tasks',
        description: 'Track work\n  items.',
        tools: [tool('task_list'), tool('task_update')],
        pluginMetadata: { panelAgent: { panel: 'board', view: 'ABC-12' } },
        configurers: [() => ({ tools: ['task_list'], instructions: 'Tasks rule.' })]
      })
    ], panelCtx);
    const parts = session.instructions!.split('\n\n');
    expect(parts[0]).toBe(
      'You are the assistant in the side panel next to the "Tasks" plugin page in Zana '
      + '(plugin id `tasks`, panel `board`, view `ABC-12` when this conversation started). '
      + 'Tasks: Track work items. '
      + 'The user is looking at that page while talking to you, so read their questions in its context. '
      + 'Prefer Tasks\'s own tools over guessing: task_list. '
      + 'Use the current page identity attached to each message. When it includes a read reference, use `page_context_read` or the plugin\'s read tools for content you need; reuse content already read. Ask the user only for information unavailable through these tools.'
    );
    expect(parts.slice(1)).toEqual(['Notes rule.', 'Tasks rule.']);
  });

  it('still grounds a panel thread when the plugin selects no tools', async () => {
    const session = await resolvePluginSessionTools([
      source({
        pluginId: 'tasks',
        tools: [tool('task_list')],
        pluginMetadata: { panelAgent: { panel: 'board' } },
        configurers: [() => ({ tools: [] })]
      })
    ], panelCtx);
    expect(session.tools).toEqual([]);
    expect(session.instructions).toContain('next to the "tasks" plugin page in Zana (plugin id `tasks`, panel `board`).');
    expect(session.instructions).toContain('tasks gives you no tools of its own');
  });

  it('does not ground threads from other plugins or without a panel binding', async () => {
    const otherOrigin = await resolvePluginSessionTools([
      source({ pluginId: 'tasks', tools: [tool('task_list')], pluginMetadata: { panelAgent: { panel: 'board' } } })
    ], { ...panelCtx, origin: { kind: null, pluginId: 'notes' } });
    expect(otherOrigin.instructions).toBeUndefined();
    const unbound = await resolvePluginSessionTools([
      source({ pluginId: 'tasks', tools: [tool('task_list')], pluginMetadata: {} })
    ], panelCtx);
    expect(unbound.instructions).toBeUndefined();
  });

  it.each([null, 'board', ['board']])('ignores a malformed panelAgent binding: %j', (panelAgent) => {
    expect(panelAgentGrounding({ pluginId: 'tasks', pluginMetadata: { panelAgent } }, [])).toBeNull();
  });

  it('omits fields the binding lacks and caps the manifest description', () => {
    const text = panelAgentGrounding({
      pluginId: 'tasks',
      name: 'Tasks',
      description: 'd'.repeat(900),
      pluginMetadata: { panelAgent: { panel: 7 } }
    }, ['task_list'])!;
    expect(text).toContain('(plugin id `tasks`)');
    expect(text).toContain(`Tasks: ${'d'.repeat(500)} The user`);
  });
});

describe('invokePluginAgentTool', () => {
  it('attaches screenshots as inputImage and prefers result text', async () => {
    const result = await invokePluginAgentTool(
      [source({
        pluginId: 'example',
        tools: [tool('capture_page', async () => ({
          ok: true,
          output: 'title',
          result: '"ok"',
          text: 'title\n\n1 screenshot(s) attached.',
          screenshots: [{ mime: 'image/png', base64: 'aaaa' }]
        }))]
      })],
      'capture_page',
      {},
      { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    );
    expect(result.success).toBe(true);
    expect(result.contentItems).toEqual([
      { type: 'inputText', text: 'title\n\n1 screenshot(s) attached.' },
      { type: 'inputImage', imageUrl: 'data:image/png;base64,aaaa' }
    ]);
  });

  it('maps MCP image content parts to inputImage', async () => {
    const result = await invokePluginAgentTool(
      [source({
        pluginId: 'example',
        tools: [tool('capture_page', async () => ({
          content: [
            { type: 'text', text: 'ok' },
            { type: 'image', mimeType: 'image/jpeg', data: 'bbbb' }
          ]
        }))]
      })],
      'capture_page',
      {},
      { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    );
    expect(result.success).toBe(true);
    expect(result.contentItems).toEqual([
      { type: 'inputText', text: 'ok' },
      { type: 'inputImage', imageUrl: 'data:image/jpeg;base64,bbbb' }
    ]);
  });

  it('stringifies a successful object result', async () => {
    const result = await invokePluginAgentTool(
      [source({ pluginId: 'sf', tools: [tool('sf_soql', async (input) => ({ ok: true, input }))] })],
      'sf_soql',
      { query: 'SELECT Id FROM Account' },
      { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    );
    expect(result.success).toBe(true);
    expect(result.contentItems).toEqual([{
      type: 'inputText',
      text: JSON.stringify({ ok: true, input: { query: 'SELECT Id FROM Account' } })
    }]);
  });

  it('marks { ok: false } results as unsuccessful', async () => {
    const result = await invokePluginAgentTool(
      [source({ pluginId: 'sf', tools: [tool('sf_apex', async () => ({ ok: false, error: 'timeout' }))] })],
      'sf_apex',
      {},
      { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    );
    expect(result.success).toBe(false);
    expect(result.contentItems[0]).toMatchObject({ type: 'inputText', text: expect.stringContaining('timeout') });
  });

  it('marks { isError: true } results as unsuccessful and joins content text', async () => {
    const result = await invokePluginAgentTool(
      [source({
        pluginId: 'workflows',
        tools: [tool('zcc_workflow_run', async () => ({
          content: [{ type: 'text', text: 'Exactly one workflow source is required' }],
          isError: true
        }))]
      })],
      'zcc_workflow_run',
      {},
      { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    );
    expect(result.success).toBe(false);
    expect(result.contentItems[0]?.text).toBe('Exactly one workflow source is required');
  });

  it('returns a string result as-is', async () => {
    const result = await invokePluginAgentTool(
      [source({ pluginId: 'notes', tools: [tool('echo', async () => 'pong')] })],
      'echo',
      {},
      { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    );
    expect(result).toEqual({
      success: true,
      contentItems: [{ type: 'inputText', text: 'pong' }]
    });
  });

  it('catches execute() throws', async () => {
    const result = await invokePluginAgentTool(
      [source({
        pluginId: 'sf',
        tools: [tool('sf_lwc', async () => {
          throw new Error('no org');
        })]
      })],
      'sf_lwc',
      {},
      { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    );
    expect(result.success).toBe(false);
    expect(result.contentItems[0]?.text).toMatch(/no org/);
  });

  it('rejects invalid arguments before execute when parameters are a zod schema', async () => {
    const record = normalizeRegisteredAgentTool({
      pluginId: 'notes',
      tool: {
        name: 'note_search',
        description: 'Search',
        parameters: z.object({ q: z.string().min(1) }),
        execute: async () => 'ok'
      }
    });
    const result = await invokePluginAgentTool(
      [source({ pluginId: 'notes', tools: [record] })],
      'note_search',
      { q: '' },
      { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    );
    expect(result.success).toBe(false);
    expect(result.contentItems[0]?.text).toMatch(/Invalid arguments/);
  });

  it('reports unsupported tools', async () => {
    const result = await invokePluginAgentTool(
      [source({ pluginId: 'sf', tools: [tool('sf_soql')] })],
      'sf_missing',
      {},
      { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    );
    expect(result).toEqual({
      success: false,
      contentItems: [{ type: 'inputText', text: 'Unsupported tool: sf_missing' }]
    });
  });

  it('stringifies circular results without throwing', async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const result = await invokePluginAgentTool(
      [source({ pluginId: 'x', tools: [tool('circ', async () => circular)] })],
      'circ',
      {},
      { threadId: 'thr-1', projectId: 'proj-1', signal: new AbortController().signal }
    );
    expect(result.success).toBe(true);
    expect(result.contentItems[0]?.text).toBe('[object Object]');
  });
});

describe('packHostSessionTooling', () => {
  it('omits empty sessions', () => {
    expect(packHostSessionTooling(undefined)).toEqual({});
    expect(packHostSessionTooling({ tools: [] })).toEqual({});
  });

  it('caps tools and instructions', () => {
    const packed = packHostSessionTooling({
      tools: Array.from({ length: HOST_SESSION_TOOLS_MAX + 3 }, (_, index) => ({
        name: `t${index}`,
        description: 'd',
        inputSchema: {}
      })),
      instructions: `${'x'.repeat(HOST_SESSION_INSTRUCTIONS_MAX)}extra`
    });
    expect(packed.dynamicTools).toHaveLength(HOST_SESSION_TOOLS_MAX);
    expect(packed.instructions).toHaveLength(HOST_SESSION_INSTRUCTIONS_MAX);
  });
});

describe('safePackPluginSession', () => {
  const ids = { threadId: 'thr-1', projectId: 'proj-1' };

  it('returns an empty object when there is no loader', async () => {
    await expect(safePackPluginSession(undefined, ids)).resolves.toEqual({});
  });

  it('returns an empty object and logs the ids when loading throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(safePackPluginSession(async () => {
        throw new Error('down');
      }, ids)).resolves.toEqual({});
      await expect(safePackPluginSession(async () => {
        throw 'plain';
      }, ids)).resolves.toEqual({});
      expect(warn.mock.calls).toEqual([
        ['[plugins] session tools failed for thread thr-1 (project proj-1); starting without plugin tools:', 'down'],
        ['[plugins] session tools failed for thread thr-1 (project proj-1); starting without plugin tools:', 'plain']
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('packs a successful session', async () => {
    await expect(safePackPluginSession(async () => ({
      tools: [{ name: 'sf_soql', description: 'SOQL', inputSchema: { type: 'object' } }],
      instructions: 'Use sf_soql.'
    }), ids)).resolves.toEqual({
      dynamicTools: [{ name: 'sf_soql', description: 'SOQL', inputSchema: { type: 'object' } }],
      instructions: 'Use sf_soql.'
    });
  });
});


it('hides desktop-only tools and rejects stale calls while retaining non-UI actions', async () => {
  const execute = vi.fn(async () => ({ ok: true }));
  const desktop = normalizeRegisteredAgentTool({ pluginId: 'fixture', tool: { name: 'show_panel', description: 'Panel', parameters: {}, desktopOnly: true, execute } });
  const mixed = normalizeRegisteredAgentTool({ pluginId: 'fixture', tool: { name: 'workbench', description: 'Workbench', parameters: {}, desktopOnly: ['ui.command'], execute } });
  const sources = [{ pluginId: 'fixture', tools: [desktop, mixed] }];
  const ctx = { threadId: 't1', projectId: 'p1', desktopPresentation: false, signal: new AbortController().signal };
  const packed = await resolvePluginSessionTools(sources, ctx);
  expect(packed.tools.map(t => t.name)).toEqual(['workbench']);
  for (const [name, input] of [['show_panel', {}], ['workbench', { action: 'ui.command' }]] as const) {
    expect(await invokePluginAgentTool(sources, name, input, ctx)).toMatchObject({ success: false });
  }
  expect(execute).not.toHaveBeenCalled();
  const defaultAction = { ...mixed, parse: () => ({ ok: true as const, value: { action: 'ui.command' } }) };
  expect(await invokePluginAgentTool([{ pluginId: 'fixture', tools: [defaultAction] }], 'workbench', {}, ctx)).toMatchObject({ success: false });
  expect(execute).not.toHaveBeenCalled();
  expect(await invokePluginAgentTool(sources, 'workbench', { action: 'query' }, ctx)).toMatchObject({ success: true });
  expect(await invokePluginAgentTool(sources, 'show_panel', {}, { ...ctx, desktopPresentation: true })).toMatchObject({ success: true });
  for (const desktopOnly of [42, {}, [''], Array(65).fill('action')]) {
    expect(() => normalizeRegisteredAgentTool({ pluginId: 'fixture', tool: { name: 'invalid', description: 'test', desktopOnly, execute } })).toThrow('desktopOnly');
  }
});

describe('mcpInputSchema', () => {
  it('declares type object on a union schema so strict MCP clients accept the tool list', () => {
    const union = { anyOf: [{ type: 'object', properties: { a: { type: 'string' } } }, { type: 'object', properties: { b: { type: 'string' } } }] };
    expect(mcpInputSchema(union)).toEqual({ type: 'object', ...union });
  });

  it('keeps an object schema untouched', () => {
    const schema = { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] };
    expect(mcpInputSchema(schema)).toBe(schema);
  });

  it('replaces a missing, non-object, or non-object-typed schema with an empty object schema', () => {
    for (const bad of [undefined, null, 'x', [], { type: 'string' }]) {
      expect(mcpInputSchema(bad)).toEqual({ type: 'object', properties: {} });
    }
  });

  it('applies to every dynamic tool built from a registration', () => {
    const dynamic = toDynamicTool({ name: 'u', description: 'd', inputSchema: { oneOf: [{ type: 'object' }] } } as never);
    expect(dynamic.inputSchema).toEqual({ type: 'object', oneOf: [{ type: 'object' }] });
  });
});

describe('program read authority', () => {
  const ctx = {threadId: 'thread', projectId: 'project', signal: new AbortController().signal};
  const program = {namespace: 'analytics', configuration: {threadId: 'thread', projectId: 'project'}};
  const register = (extra: object = {}) => normalizeRegisteredAgentTool({
    pluginId: 'demo',
    tool: {name: 'stats', description: 'Read totals', parameters: z.object({}), execute: vi.fn(() => ({ count: 3 })), ...extra}
  });

  it('carries explicit visibility and namespace through normalization and selection', async () => {
    const record = register({alwaysListed: true, programNamespace: 'analytics'});
    const sources = [source({pluginId: 'demo', tools: [record]})];
    const packed = await resolvePluginSessionTools(sources, program.configuration);
    expect(packed.tools[0]).toMatchObject({alwaysListed: true, programNamespace: 'analytics'});
    expect((await invokePluginAgentTool(sources, 'stats', {}, ctx, program)).success).toBe(true);
    expect(toDynamicTool(register())).not.toHaveProperty('programNamespace');
  });

  it.each([{alwaysListed: 'yes'}, {programNamespace: 'Hi there'}, {programNamespace: 'x', desktopOnly: true},
    {programNamespace: 42}, {programNamespace: 'foo.bar'}])('rejects unsafe metadata %j', metadata => {
    expect(() => register(metadata)).toThrow(/programNamespace|alwaysListed/);
  });

  it('binds server calls to the selected registration and rechecks its owner after waiting', async () => {
    const execute = vi.fn(() => ({count: 3}));
    const reg = register({execute, programNamespace:'analytics'});
    const sources = [source({pluginId:'demo', tools:[reg]})];
    const replacement = [source({pluginId:'second', tools:[register({execute, programNamespace:'analytics'})]})];
    const tool = (await resolvePluginSessionTools(sources,program.configuration)).tools[0]!;
    const binding = {tool,configuration:program.configuration,current:()=>sources};
    expect((await invokePluginAgentTool(sources,'stats',{},ctx,undefined,binding)).success).toBe(true);
    expect((await invokePluginAgentTool(replacement,'stats',{},ctx,program,binding)).success).toBe(false);
    expect((await invokePluginAgentTool(sources,'stats',{},ctx,program,{...binding,current:()=>replacement})).success).toBe(false);
    expect((await invokePluginAgentTool(sources,'stats',{},ctx,undefined,{...binding,tool:{...tool}})).success).toBe(false);
    expect(execute).toHaveBeenCalledOnce();
  });

  it('checks live selection and abort, and never promotes direct tools or accepts scope from code', async () => {
    const execute = vi.fn(() => ({ok:true}));
    const record = register({programNamespace: 'analytics', execute});
    const sources = [source({pluginId: 'demo', tools: [record]})];
    for (const args of [{allProjects: true}, {projectId: 'other'}, {threadId: 'other'}, [], null, 'bad']) {
      expect((await invokePluginAgentTool(sources, 'stats', args, ctx, program)).success).toBe(false);
    }
    for (const configurer of [() => ({tools: []}), () => ({tools: ['elsewhere']}), () => { throw Error('gone'); }]) {
      expect((await invokePluginAgentTool([{...sources[0]!, configurers: [configurer]}], 'stats', {}, ctx, program)).success).toBe(false);
    }
    expect((await invokePluginAgentTool(sources, 'stats', {}, {...ctx, signal: AbortSignal.abort()}, program)).success).toBe(false);
    expect((await invokePluginAgentTool(sources, 'stats', {}, ctx, {...program, namespace: 'wrong'})).success).toBe(false);
    expect((await invokePluginAgentTool([source({pluginId:'demo', tools:[register({execute})]})], 'stats', {}, ctx, program)).success).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect((await invokePluginAgentTool(sources, 'stats', {}, ctx)).success).toBe(true);
  });
});
