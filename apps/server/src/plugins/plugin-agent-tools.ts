import type {
  PluginAgentConfigureContext,
  PluginAgentConfigureResult,
  PluginAgentToolContext,
  PluginAgentToolRecord
} from '@zana-ai/zcc-plugin-sdk/server';
import type { DynamicTool, ToolCallResponse } from '@zana-ai/zcc-domain/thread-runtime';
import { deepFreezePluginMetadata } from '@zana-ai/zcc-domain/thread-runtime';

export const GENERIC_AGENT_TOOL_GLYPH = 'Toolbox';

export interface PluginAgentToolSource {
  pluginId: string;
  /** Manifest name and description, for grounding the plugin's side-panel threads. */
  name?: string;
  description?: string;
  tools: readonly PluginAgentToolRecord[];
  configurers?: ReadonlyArray<
    (
      ctx: PluginAgentConfigureContext
    ) => PluginAgentConfigureResult | void | Promise<PluginAgentConfigureResult | void>
  >;
  extraInstructions?: readonly string[];
  extraInstructionProviders?: ReadonlyArray<(ctx: { threadId: string; projectId: string }) => string | null | Promise<string | null>>;
  pluginMetadata?: import('@zana-ai/zcc-domain/thread-runtime').JsonObject;
  /** Told when this plugin's `configure()` throws, so the failure reaches the plugin log. */
  onConfigureError?: (error: unknown) => void;
}

export interface PluginSessionTools {
  tools: DynamicTool[];
  instructions?: string;
}

export const HOST_SESSION_TOOLS_MAX = 128;
export const HOST_SESSION_INSTRUCTIONS_MAX = 100_000;
export const LIVE_INSTRUCTION_MAX = 4_096;

export function packHostSessionTooling(
  session: PluginSessionTools | undefined | null
): { dynamicTools?: DynamicTool[]; instructions?: string } {
  if (!session) return {};
  const tools = session.tools.slice(0, HOST_SESSION_TOOLS_MAX);
  const instructions = session.instructions?.slice(0, HOST_SESSION_INSTRUCTIONS_MAX).trim();
  return {
    ...(tools.length > 0 ? { dynamicTools: tools } : {}),
    ...(instructions ? { instructions } : {})
  };
}

/** A failed load still starts the session, without plugin tools; the failure is logged with its ids. */
export async function safePackPluginSession(
  load: (() => Promise<PluginSessionTools | undefined>) | undefined,
  ids: { threadId: string; projectId: string }
): Promise<{ dynamicTools?: DynamicTool[]; instructions?: string }> {
  if (!load) return {};
  try {
    return packHostSessionTooling(await load());
  } catch (error) {
    console.warn(
      `[plugins] session tools failed for thread ${ids.threadId} (project ${ids.projectId}); starting without plugin tools:`,
      error instanceof Error ? error.message : error
    );
    return {};
  }
}

/**
 * MCP requires every tool `inputSchema` to be a JSON Schema with
 * `type: "object"`. A union (`anyOf`/`oneOf`) schema has no top-level type, and
 * strict MCP clients (OpenCode) reject the whole `tools/list` over one such
 * tool, so the agent sees none of the host tools. Declare the type; keep the rest.
 */
export function mcpInputSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return { type: 'object', properties: {} };
  const record = schema as Record<string, unknown>;
  if (record.type === 'object') return record;
  if (record.type !== undefined) return { type: 'object', properties: {} };
  return { type: 'object', ...record };
}

export function toDynamicTool(registration: PluginAgentToolRecord): DynamicTool {
  const declared = registration.presentation;
  return {
    name: registration.name,
    description: registration.description,
    inputSchema: mcpInputSchema(registration.inputSchema),
    ...(registration.alwaysListed ? { alwaysListed: true } : {}),
    ...(registration.programNamespace ? { programNamespace: registration.programNamespace } : {}),
    presentation: {
      label: declared?.label ?? {
        pending: `Running ${registration.name}`,
        completed: `Ran ${registration.name}`
      },
      icon: { glyph: declared?.icon?.glyph ?? GENERIC_AGENT_TOOL_GLYPH },
      ...(declared?.suppress !== undefined ? { suppress: declared.suppress } : {}),
      ...(declared?.tint ? { tint: declared.tint } : {})
    }
  };
}

const MAX_PLUGIN_TOOL_IMAGES = 8;

export function pluginToolResultToResponse(name: string, value: unknown): ToolCallResponse {
  const text = stringifyToolResult(value);
  const failed = isFailedToolResult(value);
  const images = collectToolImages(value);
  return {
    success: !failed,
    contentItems: [
      { type: 'inputText', text: text || (failed ? `Tool "${name}" failed` : '') },
      ...images
    ]
  };
}

const GROUNDING_DESCRIPTION_MAX = 500;

function oneLine(text: string, max: number): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Host-authored grounding for a thread started from a plugin page's side panel.
 * Every plugin gets it, so a panel agent knows where it is even when the plugin
 * contributes no instructions of its own. The binding fields were validated
 * when main wrote them; the name and description come from the manifest.
 */
export function panelAgentGrounding(
  source: Pick<PluginAgentToolSource, 'pluginId' | 'name' | 'description' | 'pluginMetadata'>,
  toolNames: readonly string[]
): string | null {
  const binding = source.pluginMetadata?.panelAgent;
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return null;
  const panel = typeof binding.panel === 'string' ? binding.panel : null;
  const view = typeof binding.view === 'string' ? binding.view : null;
  const name = oneLine(source.name || source.pluginId, 80);
  const description = source.description ? oneLine(source.description, GROUNDING_DESCRIPTION_MAX) : '';
  const where = [
    `plugin id \`${source.pluginId}\``,
    ...(panel ? [`panel \`${panel}\``] : []),
    ...(view ? [`view \`${view}\` when this conversation started`] : [])
  ].join(', ');
  return [
    `You are the assistant in the side panel next to the "${name}" plugin page in Zana (${where}).`,
    ...(description ? [`${name}: ${description}`] : []),
    'The user is looking at that page while talking to you, so read their questions in its context.',
    toolNames.length > 0
      ? `Prefer ${name}'s own tools over guessing: ${toolNames.join(', ')}.`
      : `${name} gives you no tools of its own, so answer from what the user tells you and Zana's general tools.`,
    'Use the current page identity attached to each message. When it includes a read reference, use `page_context_read` or the plugin\'s read tools for content you need; reuse content already read. Ask the user only for information unavailable through these tools.'
  ].join(' ');
}

// Keep registration identity private to the server. Replacing a plugin with
// one exporting the same name must not inherit an existing conversation grant.
const registrationOf = new WeakMap<DynamicTool, PluginAgentToolRecord>();

export async function resolvePluginSessionTools(
  sources: readonly PluginAgentToolSource[],
  ctx: PluginAgentConfigureContext
): Promise<PluginSessionTools> {
  const tools: DynamicTool[] = [];
  const seen = new Set<string>();
  const instructionParts: string[] = [];
  let grounding: string | null = null;

  for (const source of sources) {
    const bound = Boolean(ctx.origin?.pluginId) && source.pluginId === ctx.origin?.pluginId;
    const boundToolNames: string[] = [];
    const extra = (source.extraInstructions ?? []).map((row) => row.trim()).filter(Boolean);
    instructionParts.push(...extra);
    for (const provider of source.extraInstructionProviders ?? []) {
      try {
        const raw = await provider({
          threadId: ctx.threadId ?? '',
          projectId: ctx.projectId ?? ''
        });
        const trimmed = typeof raw === 'string' ? raw.trim().slice(0, LIVE_INSTRUCTION_MAX) : '';
        if (trimmed) instructionParts.push(trimmed);
      } catch {
        /* a throwing provider contributes nothing */
      }
    }

    const configured = await configurePlugin(source, ctx);
    instructionParts.push(...configured.instructions);
    if (configured.selected === 'none') {
      if (bound) grounding = panelAgentGrounding(source, boundToolNames);
      continue;
    }

    for (const registration of source.tools) {
      if (ctx.desktopPresentation === false && registration.desktopOnly === true) continue;
      if (configured.selected !== 'all' && !configured.selected.has(registration.name)) continue;
      if (seen.has(registration.name)) continue;
      seen.add(registration.name);
      if (bound) boundToolNames.push(registration.name);
      const override = configured.parameterOverrides.get(registration.name);
      const packed = toDynamicTool(registration);
      const offered = override === undefined ? packed : { ...packed, inputSchema: override };
      registrationOf.set(offered, registration);
      tools.push(offered);
      if (registration.instructions) {
        instructionParts.push(
          `The following instructions come from the ZCC plugin "${source.pluginId}" for its tool "${registration.name}":`,
          registration.instructions
        );
      }
    }
    if (bound) grounding = panelAgentGrounding(source, boundToolNames);
  }

  // Grounding frames everything else the plugins contribute, so it goes first.
  const instructions = [...(grounding ? [grounding] : []), ...instructionParts].join('\n\n').trim();
  return {
    tools,
    ...(instructions ? { instructions } : {})
  };
}

export async function invokePluginAgentTool(
  sources: readonly PluginAgentToolSource[],
  name: string,
  input: unknown,
  ctx: PluginAgentToolContext,
  program?: { namespace: string; configuration: PluginAgentConfigureContext },
  binding?: { tool: DynamicTool; configuration: PluginAgentConfigureContext; current: () => readonly PluginAgentToolSource[] }
): Promise<ToolCallResponse> {
  for (const source of sources) {
    const registration = source.tools.find((tool) => tool.name === name);
    if (!registration) continue;
    if (program) {
      const deny = () => pluginToolResultToResponse(name, { ok: false, error: 'Read unavailable for this program' });
      if (registration.programNamespace !== program.namespace || registration.desktopOnly !== undefined ||
          ctx.signal.aborted || !input || typeof input !== 'object' || Array.isArray(input) ||
          ['allProjects', 'threadId', 'projectId'].some(key => Object.hasOwn(input, key))) return deny();
      const { selected } = await configurePlugin(source, program.configuration);
      if (ctx.signal.aborted || selected === 'none' || (selected !== 'all' && !selected.has(name))) return deny();
    }
    if (binding) {
      const deny = () => pluginToolResultToResponse(name, { ok: false, error: 'Tool selection changed. Refresh the conversation tools.' });
      if (binding.tool.name !== name || registrationOf.get(binding.tool) !== registration) return deny();
      if (!program) {
        const { selected } = await configurePlugin(source, binding.configuration);
        if (selected === 'none' || (selected !== 'all' && !selected.has(name))) return deny();
      }
      const live = binding.current().find(row => row.tools.some(tool => tool.name === name));
      if (ctx.signal.aborted || live?.pluginId !== source.pluginId || !live.tools.includes(registration)) return deny();
    }
    const parsed = registration.parse(input);
    if (!parsed.ok) {
      return {
        success: false,
        contentItems: [{
          type: 'inputText',
          text: `Invalid arguments for tool "${name}": ${parsed.error}`
        }]
      };
    }
    // Check the effective action after schema defaults/transforms, using only
    // host-stamped context. Tool arguments cannot grant presentation access.
    const action = parsed.value && typeof parsed.value === 'object' ? (parsed.value as { action?: unknown }).action : undefined;
    if (ctx.desktopPresentation === false && (registration.desktopOnly === true
      || (Array.isArray(registration.desktopOnly) && registration.desktopOnly.includes(action)))) {
      return pluginToolResultToResponse(name, { ok: false, code: 'presentation_unavailable',
        error: 'Desktop UI is unavailable to the user controlling this remote conversation. Return data or a supported remote preview instead.' });
    }
    try {
      const value = await registration.execute(parsed.value, ctx);
      return pluginToolResultToResponse(name, value);
    } catch (error) {
      return {
        success: false,
        contentItems: [{
          type: 'inputText',
          text: `Tool "${name}" failed: ${error instanceof Error ? error.message : String(error)}`
        }]
      };
    }
  }
  return {
    success: false,
    contentItems: [{ type: 'inputText', text: `Unsupported tool: ${name}` }]
  };
}

async function configurePlugin(
  source: PluginAgentToolSource,
  ctx: PluginAgentConfigureContext
): Promise<{
  selected: 'all' | 'none' | Set<string>;
  instructions: string[];
  parameterOverrides: Map<string, unknown>;
}> {
  const configurers = source.configurers ?? [];
  if (configurers.length === 0) {
    return { selected: 'all', instructions: [], parameterOverrides: new Map() };
  }

  let selected: Set<string> | null = null;
  const instructions: string[] = [];
  const parameterOverrides = new Map<string, unknown>();
  for (const configure of configurers) {
    try {
      const result = await configure({
        ...ctx,
        pluginMetadata: deepFreezePluginMetadata(structuredClone(source.pluginMetadata ?? {}))
      });
      if (!result) continue;
      if (Array.isArray(result.tools)) {
        const names = new Set<string>();
        for (const tool of result.tools) {
          if (typeof tool === 'string') {
            names.add(tool);
            continue;
          }
          if (tool && typeof tool === 'object' && typeof tool.name === 'string') {
            names.add(tool.name);
            if (tool.parameters !== undefined) parameterOverrides.set(tool.name, tool.parameters);
          }
        }
        selected = names;
      }
      const text = result.instructions?.trim();
      if (text) instructions.push(text);
    } catch (error) {
      try { source.onConfigureError?.(error); } catch { /* logging must not change the outcome */ }
      return { selected: 'none', instructions, parameterOverrides };
    }
  }
  return { selected: selected ?? 'none', instructions, parameterOverrides };
}

function collectToolImages(value: unknown): Array<{ type: 'inputImage'; imageUrl: string }> {
  if (!value || typeof value !== 'object') return [];
  const items: Array<{ type: 'inputImage'; imageUrl: string }> = [];
  const screenshots = (value as { screenshots?: unknown }).screenshots;
  if (Array.isArray(screenshots)) {
    for (const shot of screenshots) {
      if (!shot || typeof shot !== 'object') continue;
      const mime = typeof (shot as { mime?: unknown }).mime === 'string'
        ? (shot as { mime: string }).mime
        : 'image/png';
      const base64 = typeof (shot as { base64?: unknown }).base64 === 'string'
        ? (shot as { base64: string }).base64
        : '';
      if (!base64 || !mime.startsWith('image/')) continue;
      items.push({ type: 'inputImage', imageUrl: `data:${mime};base64,${base64}` });
      if (items.length >= MAX_PLUGIN_TOOL_IMAGES) return items;
    }
  }
  const content = (value as { content?: unknown }).content;
  if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      const type = (part as { type?: unknown }).type;
      if (type !== 'image' && type !== 'inputImage') continue;
      const mime = typeof (part as { mimeType?: unknown }).mimeType === 'string'
        ? (part as { mimeType: string }).mimeType
        : 'image/png';
      const data = typeof (part as { data?: unknown }).data === 'string'
        ? (part as { data: string }).data
        : '';
      const imageUrl = typeof (part as { imageUrl?: unknown }).imageUrl === 'string'
        ? (part as { imageUrl: string }).imageUrl
        : data
          ? `data:${mime};base64,${data}`
          : '';
      if (!imageUrl.startsWith('data:image/')) continue;
      items.push({ type: 'inputImage', imageUrl });
      if (items.length >= MAX_PLUGIN_TOOL_IMAGES) return items;
    }
  }
  return items;
}

function stringifyToolResult(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  if (value && typeof value === 'object' && typeof (value as { text?: unknown }).text === 'string') {
    return (value as { text: string }).text;
  }
  if (value && typeof value === 'object' && 'content' in value && Array.isArray((value as { content: unknown }).content)) {
    return (value as { content: Array<{ text?: unknown }> }).content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  try {
    if (value && typeof value === 'object' && 'screenshots' in value) {
      const { screenshots: _screenshots, ...rest } = value as { screenshots?: unknown } & Record<string, unknown>;
      return JSON.stringify(rest);
    }
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function isFailedToolResult(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if ('ok' in value && (value as { ok: unknown }).ok === false) return true;
  return 'isError' in value && (value as { isError: unknown }).isError === true;
}
