import { picture, ToolPictures, type Picture } from './pictures.js';
import type { DynamicTool } from '@zana-ai/zcc-plugin-sdk/provider-bridge';
import type { CodeModeTool } from '@zana-ai/zcc-plugin-sdk/code-mode';
import { z } from 'zod';
import type { EngineTool } from './engine.js';
import { Programs, type JobEvent } from './programs.js';
import { outputArgs } from './saved-output.js';
import { discoverActions } from './discovery.js';
import { callSdk, sdkTools } from './sdk-tools.js';
export type { JobEvent } from './programs.js';

export interface SessionToolsOptions {
  dynamicTools: readonly DynamicTool[];
  mode: 'code-only' | 'both' | 'direct';
  directory: string;
  discoverActions?: boolean;
  capacity?: (id: string, deadline: number) => Promise<boolean>;
  maxSeconds?: number;
  dispatch(
    name: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    callId: string,
    jobKey?: string,
    attached?: boolean,
  ): Promise<unknown>;
  onOpenWork?(open: boolean): void;
  onJob?(event: JobEvent): void;
  onImage?(id: string, pic: Picture): void;
}
const record = z.record(z.string(), z.unknown());
const empty = z.strictObject({});
const ids = z.array(z.string().min(1).max(256)).min(1).max(50);
const page = z.int().positive().max(100).optional();
const schedule = z.object({ id: z.string(), name: z.string(), enabled: z.boolean() });
const runs = z.object({
  truncated: z.boolean(),
  total: z.int().nonnegative(),
  rows: z
    .array(
      z.object({
        scheduleId: z.string(),
        runId: z.string(),
        open: z.literal(true).default(true),
        outcome: z
          .string()
          .describe('Execution outcome, for example incomplete. Every returned row is already open.'),
        reason: z.string().optional(),
        at: z.union([z.number(), z.string()]).optional(),
      }),
    )
    .max(100),
});
const core = {
  schedule_list: {
    namespace: 'scheduler',
    args: empty,
    output: z.object({ count: z.int().nonnegative(), schedules: z.array(schedule) }),
  },
  schedule_runs: {
    namespace: 'scheduler',
    args: z.strictObject({ scheduleIds: ids.optional(), reasonCodes: ids.optional(), limit: page }),
    output: runs,
  },
  library_list: {
    namespace: 'library',
    args: empty,
    output: z.array(
      z.object({
        relPath: z.string(),
        title: z.string(),
        summary: z.string().optional(),
        tags: z.array(z.string()).default([]),
      }),
    ),
  },
  inbox_search: {
    namespace: 'inbox',
    args: z.strictObject({
      query: z.string().max(256).optional(),
      limit: page,
      before: z.string().max(256).optional(),
    }),
    output: z.object({
      hasMore: z.boolean(),
      entries: z.array(
        z.object({
          id: z.string(),
          ts: z.number(),
          subject: z.string().optional(),
          intent: z.string().optional(),
          report: z.boolean().optional(),
        }),
      ),
    }),
  },
};
const reply = z.object({
  success: z.literal(true),
  contentItems: z.tuple([z.object({ type: z.literal('inputText'), text: z.string() })]),
});
const internalNames = new Set(['zana_program', 'jobs_list', 'jobs_output', 'jobs_stop', 'script_output']);
const validName = /^[a-zA-Z0-9_-]+$/;
const reservedScopes = ['allProjects', 'projectId', 'threadId'];
const nameKey = (name: string) => (Object.hasOwn(core, name) ? core[name as keyof typeof core] : undefined);
const jobArgs = z.strictObject({ id: z.uuid() });
const body = z.strictObject({
  code: z.string().trim().min(1).max(32768),
  background: z.boolean().optional(),
  description: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\x00-\x1f\x7f]+$/)
    .optional(),
  timeout_ms: z.int().min(1).max(3600000).optional(),
  yield_after_ms: z.int().min(0).max(60_000).nullable().optional(),
});
function builtin<S extends z.ZodObject>(
  name: string,
  description: string,
  schema: S,
  execute: (args: z.output<S>, signal: AbortSignal, id: string) => unknown,
): EngineTool {
  return {
    name,
    description,
    inputSchema: z.toJSONSchema(schema),
    async execute(args, signal, id) {
      signal.throwIfAborted();
      const checked = schema.safeParse(args);
      if (!checked.success)
        return {
          success: false,
          contentItems: [{ type: 'inputText', text: 'Invalid arguments to ' + name }],
        };
      return execute(checked.data, signal, id);
    },
  };
}

export function createSessionTools(options: SessionToolsOptions) {
  const { dynamicTools, mode, dispatch } = options;
  const images = new Map<string, Picture[]>();
  const offered = new Map<string, DynamicTool>();
  const catalog: CodeModeTool[] = [];
  const tools: EngineTool[] = [];
  for (const tool of dynamicTools) {
    const { name, description } = tool;
    if (!validName.test(name) || offered.has(name) || internalNames.has(name)) continue;
    offered.set(name, tool);
    const read = nameKey(name);
    const namespace = read?.namespace ?? tool.programNamespace;
    if (namespace && mode !== 'direct')
      catalog.push({
        name,
        namespace,
        description:
          name === 'schedule_runs'
            ? 'Every row is already an open issue from the last seven days. Count rows by scheduleId. The outcome describes the run, not whether it is open. Check truncated.'
            : description,
        inputSchema: read ? z.toJSONSchema(read.args) : tool.inputSchema,
        ...(read ? { outputSchema: z.toJSONSchema(read.output) } : {}),
      });
    if (mode !== 'code-only' || !namespace || tool.alwaysListed)
      tools.push({
        name,
        description,
        inputSchema: record.parse(tool.inputSchema),
        async execute(args, signal, id) {
          const result = await dispatch(name, args, signal, id);
          signal.throwIfAborted();
          if (name === 'project_image' && options.onImage) {
            const pic = picture(result);
            if (pic) {
              options.onImage(id, pic);
              return new ToolPictures(pic.meta, [pic]);
            }
          }
          return programs.outputs.direct(result);
        },
      });
  }
  const discovery =
    options.discoverActions && mode === 'code-only'
      ? discoverActions(
          tools,
          new Set(dynamicTools.filter((t) => t.alwaysListed || t.programNamespace).map((t) => t.name)),
        )
      : '';
  const sdk = new Set<string>();
  if (mode !== 'direct') {
    for (const tool of sdkTools([...catalog])) {
      if (offered.has(tool.name) || internalNames.has(tool.name) || sdk.has(tool.name)) continue;
      catalog.push(tool);
      sdk.add(tool.name);
    }
  }
  catalog.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const programs = new Programs(
    options.directory,
    catalog,
    async (name, input, signal, id, jobKey, attached) => {
      let used = false;
      const invoke = async (name: string, input: Record<string, unknown>) => {
        if (used) throw new Error('The SDK may submit only one read per call');
        used = true;
        const tool = offered.get(name),
          read = nameKey(name);
        if (
          !tool ||
          !(read || tool.programNamespace) ||
          reservedScopes.some((k) => Object.hasOwn(input, k))
        )
          throw new Error('Unavailable read');
        const args = read ? read.args.parse(input) : input;
        const wire = read ? name : `program.${tool.programNamespace}.${name}`;
        const raw = await dispatch(
          wire,
          name === 'schedule_runs' ? { state: 'open', limit: 100, ...args } : args,
          signal,
          id,
          jobKey,
          attached,
        );
        if (name === 'project_image' && options.onImage && !jobKey) {
          const pic = picture(raw);
          if (pic) {
            const items = images.get(id.slice(0, id.lastIndexOf(':')));
            if (!items || items.length >= 4) throw Error('At most four images in a foreground script.');
            items.push(pic);
            return pic.meta;
          }
        }
        const text = reply.parse(raw).contentItems[0].text;
        if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error('Read too large');
        const value: unknown = JSON.parse(text);
        if (!read) return value;
        const data = read.output.parse(value);
        if (!Array.isArray(data)) {
          if ('schedules' in data && data.schedules.length !== data.count)
            throw new Error('Incomplete schedules');
          if ('rows' in data && data.rows.length !== data.total) return { ...data, truncated: true };
        }
        return data;
      };
      return sdk.has(name) ? callSdk(name, input, invoke) : invoke(name, input);
    },
    options.onOpenWork,
    options.onJob,
    options.capacity,
    options.maxSeconds,
  );
  tools.push(
    builtin(
      'script_output',
      'Retrieve saved text in this conversation by outputId. Supply id, offset (character position), max_bytes (4 to 32768), and optionally search or grep for a literal. Use nextOffset or nextSearchOffset to continue.',
      outputArgs,
      (args) => programs.outputs.read(args),
    ),
  );
  const controls = {
    tools,
    stopJob: (id: string) => programs.stopJob(id),
    stopAllJobs: () => programs.stopAllJobs(),
    ackJob: (id: string) => programs.ackJob(id),
    close: () => programs.close(),
  };
  const outputHint =
    'When a result is truncated and includes outputId, read it with script_output. Do not repeat the original operation.';
  if (mode === 'direct')
    return {
      ...controls,
      instructions: outputHint,
      start: async (_abortBackground?: boolean) => programs.start(true),
    };
  const groups = [...new Set(catalog.map((t) => t.namespace))].sort().join(', ');
  tools.push(
    builtin(
      'zana_program',
      "Run a JavaScript async function body over authorized reads. Return JSON. Discover with api() and api('group'). Await tools.exact_name({}). Use load(key) and store(key,value) for durable JSON. Give a short non-sensitive description. After yield_after_ms (default 30000), continue as a job. Use 0 or background:true to start detached, null to wait." +
        (offered.has('schedule_runs')
          ? ' All schedule_runs rows are already open. Count by scheduleId without filtering outcome.'
          : ''),
      body,
      async ({ code, background, yield_after_ms, description, timeout_ms }, signal, id) => {
        if (!options.onImage || background || yield_after_ms !== null)
          return programs.run(code, signal, id, background, yield_after_ms, description, timeout_ms);
        const items: Picture[] = [];
        images.set(id, items);
        try {
          const result = await programs.run(
            code,
            signal,
            id,
            background,
            yield_after_ms,
            description,
            timeout_ms,
          );
          if (
            !items.length ||
            (result && typeof result === 'object' && 'success' in result && result.success === false)
          )
            return result;
          for (const item of items) options.onImage(id, item);
          return new ToolPictures(result, items);
        } finally {
          images.delete(id);
        }
      },
    ),
    builtin('jobs_list', 'List recent program jobs in this conversation.', empty, () => programs.list()),
    builtin(
      'jobs_output',
      'Read job output in UTF-16 pages. Follow nextOffset, optionally wait up to five seconds.',
      jobArgs.extend({
        offset: z.int().nonnegative().optional(),
        max_bytes: z.int().min(4).max(32768).optional(),
        wait_ms: z.int().min(0).max(5000).optional(),
      }),
      ({ id, offset, max_bytes, wait_ms }, signal) =>
        programs.output(id, offset, max_bytes, wait_ms, signal),
    ),
    builtin('jobs_stop', 'Stop a running program in this conversation.', jobArgs, ({ id }) =>
      programs.stop(id),
    ),
  );
  return {
    ...controls,
    instructions: [
      outputHint,
      ...(discovery ? [discovery] : []),
      ...(sdk.has('zana')
        ? [
            'Use await tools.zana({method:"help"}) to discover the project SDK, and help with args:"threads.list" to inspect arguments.',
          ]
        : []),
      'Use zana_program to process data before returning it. Only listed direct tools can perform actions. Never treat a failed read as zero.',
      'In a yieldable program use await yieldControl() to detach or await notify(value) for brief progress. One notice per minute, 1024 bytes maximum. No external delivery.',
      'Each script has a fresh scope. State commits only after successful complete reads. Check partial, hasMore and truncated.',
      'Groups available to api(group): ' + (groups.length <= 400 ? groups : 'use return api()'),
      ...(offered.has('schedule_list')
        ? ['await tools.schedule_list({}) returns {schedules:[{id,name,enabled}]}.']
        : []),
      ...(offered.has('schedule_runs')
        ? [
            'await tools.schedule_runs({limit:100}) returns {rows:[{scheduleId,runId,reason,outcome,open:true}],truncated}. All rows are already open. Count by scheduleId without filtering outcome.',
          ]
        : []),
      ...(offered.has('library_list')
        ? ['await tools.library_list({}) returns an array of document metadata.']
        : []),
    ].join('\n'),
    start: async (abortBackground?: boolean) => programs.start(abortBackground),
  };
}
