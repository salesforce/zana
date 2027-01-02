import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import {
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_JSON_RPC_ERRORS as errors,
  BRIDGE_NOTIFICATION_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V3,
  THREAD_DELTA_NOTIFICATION_METHOD,
  ZERO_TOKEN_USAGE,
  addTokenUsage,
  bridgeRequestEnvelopeSchema,
  createBridgeIo,
  createBridgeLineHandler,
  decodeBridgeJsonRpcResponse,
  experimental_defineProviderBridge,
  initializeParamsSchema,
  isStandaloneBuiltinCompactCommand,
  modelListParamsSchema,
  providerMaintenanceParamsSchema,
  providerInstallationStatusParamsSchema,
  providerInstallationRunParamsSchema,
  threadDiscardParamsSchema,
  threadBackgroundTaskStopParamsSchema,
  threadResumeParamsSchema,
  threadStartParamsSchema,
  threadStopParamsSchema,
  turnStartParamsSchema,
  turnSteerParamsSchema,
  type BridgeExecutionOptions,
  type DynamicTool,
  type InitializeResult,
  type ThreadDelta,
  type ThreadEventTokenUsageBreakdown,
} from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import {
  openEngine,
  type EngineEvent,
  type EngineInput,
  type EngineSubmission,
  type EngineUsage,
} from "./engine.js";
import { createAgentModels } from "./models.js";
import { createSessionTools, type JobEvent } from "./tools.js";
import { createWebSearchTool } from "./web-search.js";

const methods = {
  initialize: initializeParamsSchema,
  "model/list": modelListParamsSchema,
  "provider/health": providerMaintenanceParamsSchema,
  "provider/usage": providerMaintenanceParamsSchema,
  "provider/installation/status": providerInstallationStatusParamsSchema,
  "provider/installation/run": providerInstallationRunParamsSchema,
  "thread/start": threadStartParamsSchema,
  "thread/resume": threadResumeParamsSchema.extend({
    abortPending: z.literal(true).optional(),
    abortBackground: z.literal(true).optional(),
  }),
  "thread/stop": threadStopParamsSchema,
  "thread/discard": threadDiscardParamsSchema,
  "thread/backgroundTask/stop": threadBackgroundTaskStopParamsSchema,
  "thread/backgroundTask/ack": threadBackgroundTaskStopParamsSchema,
  "turn/start": turnStartParamsSchema,
  "turn/steer": turnSteerParamsSchema,
};
const handshake: InitializeResult = {
  protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
  capabilities: {
    grammarVersions: [THREAD_DELTA_GRAMMAR_V3, THREAD_DELTA_GRAMMAR_V3],
    sessionRestore: true,
    approvalEnforcedBy: "runtime",
    steerMode: "queue",
    threadArchive: false,
    threadRename: false,
    threadGoalClear: false,
    backgroundTaskStop: true,
    threadSettings: false,
    fork: "none",
    skills: { configure: false },
  },
};
const backgroundReads = new Set(["library_list", "schedule_list", "schedule_runs", "inbox_search"]);
const toolMode = z.enum(["code-only", "both", "direct"]).default("code-only");
type Start = z.infer<typeof threadStartParamsSchema>;
type Turn = z.infer<typeof turnStartParamsSchema>;
type Engine = Awaited<ReturnType<typeof openEngine>>;
type Models = ReturnType<typeof createAgentModels>;
type Selection = ReturnType<Models["settingsFor"]>;
type Resources = Awaited<ReturnType<typeof createSessionTools>>;
type Id = string | number;
type Running = {
  id: string;
  abort: AbortController;
  streaming: boolean;
  items: Map<string, string>;
  lifted: Set<string>;
  usage?: EngineUsage;
  searchUsage?: ThreadEventTokenUsageBreakdown;
  compacting?: boolean;
  accepted?: boolean;
  fallback?:{id:string;label:string;state:'pending'|'accepted'|'refused'|'unknown';retryAt:number|null};
  retryAt?:number|null;
};
type Session = {
  threadId: string;
  providerThreadId: string;
  directory: string;
  db: string;
  tools: DynamicTool[];
  start: Start;
  selection: Selection;
  mode: z.infer<typeof toolMode>;
  engine: Engine;
  resources: Resources;
  total: ThreadEventTokenUsageBreakdown;
  active?: Running;
  closed: boolean;
  lifetime: AbortController;
};

class RequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function promptContent(
  input: Turn["input"],
  enabled: boolean,
  selection: Selection,
  models: Models,
): EngineInput {
  if (input.every((item) => item.type === "text")) {
    const text = input.map((item) => item.text).join("\n");
    if (!text.trim()) throw new RequestError(errors.INVALID_PARAMS, "Missing input text");
    return { text };
  }
  const invalid = () =>
    new RequestError(
      errors.INVALID_PARAMS,
      "Use up to four uploaded PNG, JPEG or WebP images totaling at most 4 MiB.",
    );
  if (input.some((item) => item.type !== "text" && item.type !== "image")) throw invalid();
  if (!enabled)
    throw new RequestError(errors.INVALID_PARAMS, "Enable image input for this provider first.");
  const { provider, modelId } = selection.model;
  if (!models.models.getModel(provider, modelId)?.input.includes("image"))
    throw new RequestError(errors.INVALID_PARAMS, "Choose a model that accepts images.");
  let images = 0;
  let remaining = 4 * 1024 * 1024;
  return {
    parts: input.map((item) => {
      if (item.type === "text") return { type: "text" as const, text: item.text };
      if (item.type !== "image" || ++images > 4 || item.url.length > Math.ceil(remaining / 3) * 4 + 32)
        throw invalid();
      const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/u.exec(item.url);
      if (!match) throw invalid();
      const [, mimeType, data] = match;
      const raw = Buffer.from(data, "base64");
      remaining -= raw.length;
      if (remaining < 0 || raw.toString("base64") !== data) throw invalid();
      const valid =
        mimeType === "image/png"
          ? raw.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : mimeType === "image/jpeg"
            ? raw.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
            : raw.toString("latin1", 0, 4) === "RIFF" && raw.toString("latin1", 8, 12) === "WEBP";
      if (!valid) throw invalid();
      return { type: "image" as const, mimeType, data };
    }),
  };
}

async function safeChild(parent: string, name: string, create: boolean) {
  const path = join(parent, name);
  if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory() || (await realpath(path)) !== path) {
    throw new Error("Unsafe harness storage directory");
  }
  return path;
}

async function databaseFor(
  threadId: string,
  env: Start["options"]["envVars"],
  id: string,
  create: boolean,
) {
  const root = env?.ZCC_THREAD_STORAGE;
  if (
    !root ||
    !isAbsolute(root) ||
    basename(resolve(root)) !== threadId ||
    env?.ZCC_THREAD_ID !== threadId ||
    !/^[a-zA-Z0-9_-]+$/.test(threadId) ||
    !z.uuid().safeParse(id).success
  ) {
    throw new Error("Missing or invalid host thread storage");
  }
  const base = dirname(resolve(root));
  if (create) await mkdir(base, { recursive: true, mode: 0o700 });
  const thread = await safeChild(await realpath(base), threadId, create);
  const parent = await safeChild(thread, ".zana-harness", create);
  const directory = await safeChild(parent, id, create);
  const db = join(directory, "session.sqlite");
  for (const suffix of ["", "-shm", "-wal", "-journal", ".owner", ".owner-journal"]) {
    const stat = await lstat(db + suffix).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") throw err;
      return undefined;
    });
    if (stat && (!stat.isFile() || stat.nlink !== 1 || create))
      throw new Error("Unsafe harness database file");
    if (!create && !suffix && !stat) throw new Error("Harness conversation is missing");
  }
  return { directory, db };
}

export function createHarnessBridge(options: { write?: (line: string) => void } = {}) {
  const { send, sendError, sendResult } = createBridgeIo<Record<string, unknown>>(options);
  const sessions = new Map<string, Session>();
  const lanes = new Map<string, Promise<void>>();
  const replies = new Map<Id, (value: unknown, failure?: Error) => void>();
  let models: Models | undefined;
  let stopping = false;
  const catalog = () => (models ??= createAgentModels(undefined,async(info,signal)=>{
    const session=sessions.size===1?sessions.values().next().value:undefined;
    const run=session?.active;
    if(!session||!run||run.compacting||run.accepted||run.streaming||run.abort.signal.aborted||run.items.size||signal.aborted)return;
    if(info.provider!==session.selection.model.provider||info.model!==session.selection.model.modelId)return;
    run.accepted=true;
    run.retryAt=info.retryAt;
    const id=randomUUID();
    const result=await new Promise<unknown>((resolve)=>{
      const cancel=()=>finish(null);
      const timer=setTimeout(cancel,5000);
      function finish(value:unknown){
        clearTimeout(timer);replies.delete(id);signal.removeEventListener('abort',cancel);run?.abort.signal.removeEventListener('abort',cancel);resolve(value);
      }
      replies.set(id,finish);
      signal.addEventListener('abort',cancel,{once:true});
      run.abort.signal.addEventListener('abort',cancel,{once:true});
      send({jsonrpc:'2.0',id,method:'account/quota',params:{threadId:session.threadId,providerThreadId:session.providerThreadId,turnId:run.id,...info}});
    });
    const parsed=z.object({key:z.string().min(8),label:z.string().max(64)}).safeParse(result);
    if(!parsed.success||signal.aborted||run.abort.signal.aborted||session.active!==run)return;
    const label='Quota refusal · one retry on '+parsed.data.label;
    toolRow(session,id,'account_route',undefined,label);
    run.fallback={id,label:parsed.data.label,state:'pending',retryAt:null};
    return {...parsed.data,turn:{signal:run.abort.signal,current:()=>sessions.size===1&&sessions.get(session.threadId)===session&&session.active===run},onResult(outcome){
      if(session.active!==run||!run.fallback)return;
      Object.assign(run.fallback,outcome);
      if(outcome.state==='accepted'||outcome.state==='unknown')run.retryAt=null;
      else if(outcome.retryAt!==null)run.retryAt=run.retryAt==null?outcome.retryAt:Math.min(run.retryAt,outcome.retryAt);
    }};
  }));
  const explain = (error: unknown) =>
    models?.redact(error instanceof Error ? error.message : String(error)).slice(0, 700) ||
    "Harness request failed";
  const notify = (method: string, params: unknown) => send({ jsonrpc: "2.0", method, params });
  function emit(s: Session, ...deltas: ThreadDelta[]) {
    if (!s.closed && sessions.get(s.threadId) === s && deltas.length) {
      notify(THREAD_DELTA_NOTIFICATION_METHOD, { threadId: s.threadId, deltas });
    }
  }

  function jobEvent(s: Session, job: JobEvent) {
    const key = { providerItemId: `job:${z.uuid().parse(job.id)}` };
    const taskStatus = job.status === "done" ? "completed" : job.status;
    const item = {
      type: "backgroundTask" as const,
      familyId: job.id,
      taskType: "local_script",
      description: job.description,
      taskStatus,
      skipTranscript: false,
      ...(job.summary ? { summary: job.summary } : {}),
    } as const;
    if (job.status === "running") {
      const snapshot = { ...item, status: "pending" as const };
      if (s.active&&!job.summary) emit(s, { kind: "item.open", key, item: snapshot, providerTurnId: s.active.id });
      else emit(s, { kind: "item.progress", key, snapshot, flush: true });
      return;
    }
    const status =
      job.status === "done" ? "completed" : job.status === "stopped" ? "interrupted" : "failed";
    emit(s, { kind: "item.close", key, status, item: { ...item, status } });
  }

  function streamEnd(s: Session, text?: string) {
    const run = s.active!;
    if (!run.streaming && !text) return;
    emit(s, {
      kind: "item.textClose",
      key: { channel: "assistant" },
      channel: "agentMessage",
      providerTurnId: run.id,
      ...(text ? { text } : {}),
    });
    run.streaming = false;
  }
  function toolRow(
    s: Session,
    id: string,
    name: string,
    status?: "completed" | "failed" | "interrupted",
    description?: string,
  ) {
    const run = s.active!;
    const presentation = description
      ? { label: { pending: description, completed: description }, icon: { glyph: "Code" } }
      : s.tools.find((tool) => tool.name === name)?.presentation;
    const props = {
      key: { providerItemId: id },
      providerTurnId: run.id,
      item: { type: "tool" as const, tool: name, server: "zcc" },
      ...(presentation ? { presentation } : {}),
    };
    if (status) {
      if (!run.items.delete(id)) return;
      emit(s, { kind: "item.close", status, ...props });
    } else if (!run.items.has(id)) {
      streamEnd(s);
      run.items.set(id, name);
      emit(s, { kind: "item.open", ...props });
    }
  }
  function event(s: Session, e: EngineEvent) {
    const run = s.active;
    if (!run || run.abort.signal.aborted || s.closed) return;
    if (e.type==='tool-start'||e.type==='text'||e.type==='usage')run.accepted=true;
    switch (e.type) {
      case "text":
        run.streaming = true;
        emit(s, {
          kind: "item.textDelta",
          providerTurnId: run.id,
          key: { channel: "assistant" },
          channel: "agentMessage",
          text: e.delta,
        });
        break;
      case "usage":
        run.usage = e.usage;
        break;
      case "tool-start":
        toolRow(s, e.callId, e.name, undefined, e.description);
        break;
      case "tool-end":
        toolRow(s, e.callId, e.name, e.success ? "completed" : "failed");
        break;
    }
  }

  function finish(
    s: Session,
    run: Running,
    status: "completed" | "failed" | "interrupted",
    text?: string,
    message?: string,
  ) {
    if (s.active !== run) return;
    run.abort.abort();
    if (run.compacting) {
      emit(s, {
        kind: "item.close",
        key: { providerItemId: `compact:${run.id}` },
        providerTurnId: run.id,
        item: { type: "compaction" },
        status,
      });
    }
    if(run.fallback){
      const route=run.fallback;
      const accepted=route.state==='accepted';
      const label=accepted?'Fallback accepted by '+route.label:route.state==='refused'?'Fallback refused by '+route.label:'Fallback unconfirmed for '+route.label;
      const usage=accepted&&run.usage?` · ${run.usage.inputTokens} input, ${run.usage.outputTokens} output tokens`:'';
      toolRow(s,route.id,'account_route',status==='interrupted'?'interrupted':accepted?'completed':'failed',label+usage);
      if(status==='failed'&&(route.state==='unknown'||route.state==='pending')){
        run.retryAt=null;
        message='The fallback outcome is unknown. Inspect usage before retrying.';
      }
    }
    if(status==='failed'&&run.retryAt!=null&&run.retryAt>Date.now()&&run.retryAt<8640000000000000){
      message='Quota refused. Earliest reported retry time '+new Date(run.retryAt).toISOString()+'. No automatic resend.';
    }
    for (const [id, name] of run.items)
      toolRow(
        s,
        id,
        name,
        run.lifted.has(id) ? "completed" : status === "interrupted" ? "interrupted" : "failed",
      );
    streamEnd(s, text);
    if (run.usage || run.searchUsage) {
      const last = addTokenUsage(
        run.searchUsage ?? ZERO_TOKEN_USAGE,
        run.usage ? { ...run.usage, reasoningOutputTokens: 0 } : ZERO_TOKEN_USAGE,
      );
      s.total = addTokenUsage(s.total, last);
      emit(s, {
        kind: "usage",
        providerTurnId: run.id,
        last,
        total: s.total,
        modelContextWindow: catalog().contextWindowOf(s.selection.model),
      });
    }
    emit(s, {
      kind: "turn.boundary",
      providerTurnId: run.id,
      status,
      ...(message ? { error: { message } } : {}),
    });
    s.active = undefined;
  }

  function begin(s: Session, id: string) {
    const run: Running = {
      id,
      abort: new AbortController(),
      streaming: false,
      items: new Map(),
      lifted: new Set(),
    };
    s.active = run;
    emit(
      s,
      { kind: "turn.open", providerTurnId: id },
      { kind: "input.accepted", providerTurnId: id, clientRequestId: id },
    );
    return run;
  }

  function observe(s: Session, run: Running, submission: EngineSubmission) {
    void submission
      .wait()
      .then((answer) => {
        if (answer.usage) run.usage = answer.usage;
        finish(s, run, run.abort.signal.aborted ? "interrupted" : "completed", answer.text);
      })
      .catch((err) => {
        if (run.abort.signal.aborted) finish(s, run, "interrupted");
        else finish(s, run, "failed", undefined, explain(err));
      });
  }

  async function dispatch(
    s: Session,
    name: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    callId: string,
    jobKey?: string,
    attached = false,
  ) {
    const background = jobKey !== undefined;
    const run = background && !attached ? undefined : s.active;
    if (
      s.closed ||
      sessions.get(s.threadId) !== s ||
      signal.aborted ||
      (!background && (!run || run.abort.signal.aborted))
    ) {
      throw new Error("No active harness session");
    }
    const isEnvelope = s.tools.some(
      (t) => t.programNamespace && name === `program.${t.programNamespace}.${t.name}`,
    );
    const direct = s.tools.some((t) => t.name === name);
    const scopes = ["projectId", "threadId", "allProjects"];
    if (
      !(direct || isEnvelope) ||
      ((isEnvelope || background) && scopes.some((k) => Object.hasOwn(input, k)))
    ) {
      throw new Error("Tool unavailable in this thread");
    }
    if (
      background &&
      (!jobKey ||
        jobKey.length > 200 ||
        /[\x00-\x1f]/u.test(jobKey) ||
        !(isEnvelope || backgroundReads.has(name)))
    ) {
      throw new Error("Tool unavailable to a background job");
    }
    const nested = run && !run.items.has(callId);
    if (nested) {
      if (background) run.lifted.add(callId);
      toolRow(s, callId, name);
    }
    const id = randomUUID();
    const combined = AbortSignal.any([
      signal,
      s.lifetime.signal,
      ...(run && !background ? [run.abort.signal] : []),
    ]);
    let success = false;
    try {
      const result = await new Promise<unknown>((accept, reject) => {
        const cancel = () => replies.get(id)?.(null, new Error("Tool cancelled"));
        replies.set(id, (value, error) => {
          replies.delete(id);
          combined.removeEventListener("abort", cancel);
          if (error) reject(error);
          else accept(value);
        });
        combined.addEventListener("abort", cancel, { once: true });
        send({
          jsonrpc: "2.0",
          id,
          method: BRIDGE_INBOUND_REQUEST_METHODS.toolCall,
          params: {
            threadId: s.threadId,
            providerThreadId: s.providerThreadId,
            tool: name,
            arguments: input,
            turnId: background ? `job:${jobKey}` : run!.id,
            callId: background ? `job:${jobKey}:${callId}` : callId,
            providerNativeIds: true,
          },
        });
      });
      success = z.object({ success: z.literal(true) }).safeParse(result).success;
      return result;
    } finally {
      if (nested && s.active === run)
        toolRow(s, callId, name, combined.aborted ? "interrupted" : success ? "completed" : "failed");
    }
  }

  async function closeSession(s: Session) {
    if (s.closed) return;
    s.closed = true;
    s.lifetime.abort();
    if (sessions.get(s.threadId) === s) sessions.delete(s.threadId);
    s.active?.abort.abort();
    try {
      await s.engine.close();
    } finally {
      await s.resources.close();
    }
  }

  async function construct(
    params: Start,
    restoreId?: string,
    reason?: string,
    abortPending = false,
    abortBackground = false,
  ) {
    if (params.sessionKind === "automated")
      throw new Error("Automated sessions are not supported by Zana Harness.");
    const { threadId, options } = params;
    const providerThreadId = restoreId ?? randomUUID();
    const selection = catalog().settingsFor(options);
    const mode = toolMode.parse(options.providerOptions?.toolMode);
    const blocked = new Set(params.disallowedTools ?? []);
    const canView=options.providerOptions?.allowImageInput===true&&catalog().models.getModel(selection.model.provider,selection.model.modelId)?.input.includes('image');
    const tools = (params.dynamicTools ?? []).filter((tool) => !blocked.has(tool.name)&&(tool.name!=='project_image'||canView));
    const previous = sessions.get(threadId);
    if (previous?.active) throw new Error("A turn is still active");
    let storage;
    try {
      storage = await databaseFor(threadId, options.envVars, providerThreadId, !restoreId);
    } catch (error) {
      if (restoreId)
        throw new RequestError(
          errors.SESSION_NOT_RESTORABLE,
          "Cannot restore this thread’s private Zana Harness database.",
        );
      throw error;
    }
    if (previous) await closeSession(previous);
    let session: Session;
    const resources = await createSessionTools({
      dynamicTools: tools,
      discoverActions: options.providerOptions?.discoverActions === true,
      ...(options.providerOptions?.managedPrograms===true&&{
        maxSeconds:z.int().min(60).max(3600).catch(60).parse(options.providerOptions?.maxProgramSeconds),
        capacity:(jobId:string,deadline:number)=>new Promise<boolean>(resolve=>{
          const id=randomUUID();
          const timer=setTimeout(()=>finish(false),4000);
          function finish(value:unknown){clearTimeout(timer);replies.delete(id);resolve(value===true)}
          replies.set(id,finish);
          send({jsonrpc:'2.0',id,method:'program/capacity',params:{threadId,providerThreadId,jobId,deadline}});
        })
      }),
      mode,
      directory: storage.directory,
      dispatch: (name, input, signal, callId, jobKey, attached) =>
        dispatch(session, name, input, signal, callId, jobKey, attached),
      ...(canView&&{onImage(id:string,pic:import('./pictures.js').Picture){
        const run=session?.active;if(!run||session.closed||run.abort.signal.aborted)throw Error('Image no longer available');
        const key={providerItemId:'picture:'+id+':'+pic.meta.path.split('view-').at(-1)};
        const item={type:'imageView' as const,path:pic.meta.path};
        emit(session,{kind:'item.open',key,providerTurnId:run.id,item},{kind:'item.close',key,providerTurnId:run.id,item,status:'completed'});
      }}),
      onJob: (job) => {
        if (session && !session.closed && sessions.get(threadId) === session) jobEvent(session, job);
      },
      onOpenWork: (open) => {
        if (session && !session.closed && sessions.get(threadId) === session)
          notify(BRIDGE_NOTIFICATION_METHODS.threadOpenWork, { threadId, open });
      },
    });
    let engine: Engine | undefined;
    try {
      const search = createWebSearchTool({
        anthropicSearchFallback: options.providerOptions?.anthropicSearchFallback === true,
        anthropic:options.providerOptions?.anthropicSearch===true&&!blocked.has('web_search')&&!tools.some(t=>t.name==='web_search'),
        permitted:(provider,signal)=>new Promise<boolean>(resolve=>{
          const id=randomUUID();
          const cancel=()=>finish(null);
          const timer=setTimeout(cancel,4000);
          function finish(value:unknown){clearTimeout(timer);replies.delete(id);signal.removeEventListener('abort',cancel);resolve(value===true)}
          if(signal.aborted){cancel();return}
          replies.set(id,finish);
          signal.addEventListener('abort',cancel,{once:true});
          send({jsonrpc:'2.0',id,method:'search/permit',params:{threadId,providerThreadId,provider}});
        }),
        enabled:
          options.providerOptions?.webSearch === true && !process.env.ZANA_CHATGPT_MODEL &&
          !blocked.has("web_search") &&
          !tools.some((tool) => tool.name === "web_search"),
        model: selection.model,
        models: catalog().models,
        onUsage(usage) {
          const active = session?.active;
          if (!active || session.closed || active.abort.signal.aborted) return;
          active.searchUsage = addTokenUsage(active.searchUsage ?? ZERO_TOKEN_USAGE, {
            ...usage,
            reasoningOutputTokens: 0,
          });
        },
      });
      {
        const schemas = resources.tools.map(({name, description, inputSchema}) => ({name, description, inputSchema}));
        notify("thread/catalogMetrics", {threadId,mode,count:schemas.length,bytes:Buffer.byteLength(JSON.stringify(schemas))});
      }
      engine = await openEngine({
        databasePath: storage.db,
        delegated:options.providerOptions?.delegated===true,
        ...(restoreId && abortPending ? { abortPending: true } : {}),
        models: catalog().models,
        ...selection,
        instructions: [options.instructions, resources.instructions].filter(Boolean).join("\n\n"),
        tools: search ? [...resources.tools, search] : resources.tools,
        onEvent: (e) => {
          if (session) event(session, e);
        },
      });
      session = {
        threadId,
        providerThreadId,
        ...storage,
        tools,
        selection,
        mode,
        start: params,
        engine,
        resources,
        total: ZERO_TOKEN_USAGE,
        closed: false,
        lifetime: new AbortController(),
      };
      const pending = restoreId ? await engine.attachPending() : undefined;
      if (pending) turnStartParamsSchema.shape.clientRequestId.parse(pending.requestId);
      if (stopping) throw new Error("Bridge is closing");
      sessions.set(threadId, session);
      const identity = {
        providerThreadId,
        sessionRestorable: true,
        ...(restoreId ? { nativeLoaded: true, pendingRequestId: pending?.requestId ?? null } : {}),
      };
      notify(BRIDGE_NOTIFICATION_METHODS.threadIdentity, { threadId, ...identity });
      emit(session, { kind: "session.reset" });
      if (previous || reason) {
        notify(BRIDGE_NOTIFICATION_METHODS.sessionReplaced, {
          threadId,
          providerThreadId,
          reason: reason ?? "Thread session reopened",
          contextLost: previous?.providerThreadId !== providerThreadId,
        });
      }
      await resources.start(abortBackground);
      if (pending) {
        const resumed=begin(session,pending.requestId);
        resumed.accepted=true;
        observe(session,resumed,pending);
      }
      return identity;
    } catch (error) {
      sessions.get(threadId)?.lifetime.abort();
      sessions.delete(threadId);
      try {
        await engine?.close();
      } finally {
        await resources.close();
      }
      throw error;
    }
  }

  function current(ref: { threadId: string; providerThreadId: string }) {
    const s = sessions.get(ref.threadId);
    if (!s || s.closed || s.providerThreadId !== ref.providerThreadId)
      throw new Error("No matching Zana Harness session");
    return s;
  }

  async function turn(params: Turn) {
    let s = current(params);
    if (s.active?.id === params.clientRequestId) return { threadId: s.threadId };
    if (s.active) throw new Error("A turn is still active");
    const combined: BridgeExecutionOptions = {
      ...s.start.options,
      ...params.options,
      providerOptions: params.options.providerOptions ?? s.start.options.providerOptions,
      envVars: s.start.options.envVars,
    };
    const config = catalog().settingsFor(combined, s.selection.model);
    const content = promptContent(
      params.input,
      combined.providerOptions?.allowImageInput === true,
      config,
      catalog(),
    );
    const mode = toolMode.parse(combined.providerOptions?.toolMode);
    if (
      mode !== s.mode ||
      combined.providerOptions?.maxProgramSeconds!==s.start.options.providerOptions?.maxProgramSeconds ||
      combined.providerOptions?.allowImageInput!==s.start.options.providerOptions?.allowImageInput ||
      combined.providerOptions?.anthropicSearch !== s.start.options.providerOptions?.anthropicSearch ||
      combined.providerOptions?.anthropicSearchFallback !== s.start.options.providerOptions?.anthropicSearchFallback ||
      combined.providerOptions?.discoverActions !== s.start.options.providerOptions?.discoverActions ||
      (combined.providerOptions?.webSearch === true) !==
        (s.start.options.providerOptions?.webSearch === true) ||
      JSON.stringify(config) !== JSON.stringify(s.selection) ||
      combined.instructions !== s.start.options.instructions
    ) {
      await construct(
        { ...s.start, options: combined },
        s.providerThreadId,
        "Zana Harness settings changed",
      );
      s = current(params);
      if (s.active) throw new Error("A previous submission is resuming");
    }
    const run = begin(s, params.clientRequestId);
    try {
      if (isStandaloneBuiltinCompactCommand(params.input)) {
        run.compacting = true;
        emit(s, {
          kind: "item.open",
          key: { providerItemId: `compact:${run.id}` },
          providerTurnId: run.id,
          item: { type: "compaction" },
        });
        void s.engine.compact().then(
          () => finish(s, run, "completed"),
          (err) =>
            finish(s, run, run.abort.signal.aborted ? "interrupted" : "failed", undefined, explain(err)),
        );
      } else {
        const submission = await s.engine.submit({ requestId: run.id, ...content });
        observe(s, run, submission);
      }
    } catch (error) {
      finish(s, run, "failed", undefined, explain(error));
    }
    return { threadId: s.threadId };
  }

  async function interrupt(s: Session) {
    const run = s.active;
    if (!run) return;
    run.abort.abort();
    try {
      await s.engine.abort();
    } finally {
      finish(s, run, "interrupted");
    }
  }

  async function handle(method: keyof typeof methods, raw: unknown): Promise<unknown> {
    const parsed = methods[method].safeParse(raw);
    if (!parsed.success) throw new RequestError(errors.INVALID_PARAMS, `Invalid ${method} parameters`);
    switch (method) {
      case "initialize":
        return handshake;
      case "model/list":
        return catalog().listCatalog();
      case "provider/health": {
        const health = catalog().health();
        return {
          supported: true,
          health: {
            status: health.available ? "ready" : "unauthenticated",
            statusMessage: health.message ?? null,
            accountEmail: null,
            planLabel: null,
            installedVersion: null,
            minimumSupportedVersion: null,
            canInstall: false,
            canUpdate: false,
            loginCommand: null,
          },
        };
      }
      case "provider/usage":
        return { supported: false };
      case "provider/installation/run":
        return { available: false, message: "Zana Harness is included with its plugin." };
      case "provider/installation/status":
        return {
          executableName: "Zana Harness",
          executablePath: null,
          installed: true,
          installSource: "external",
          currentVersion: null,
          latestVersion: null,
          minimumSupportedVersion: null,
          npmPackageName: null,
          npmGlobalPackageVersion: null,
          installAction: null,
          needsUpdate: false,
          versionUnsupported: false,
        };
      case "thread/start":
        return construct(parsed.data as Start);
      case "thread/resume": {
        const p = parsed.data as z.infer<(typeof methods)["thread/resume"]>;
        return construct(p, p.providerThreadId, undefined, p.abortPending, p.abortBackground);
      }
      case "turn/start":
        return turn(parsed.data as Turn);
      case "turn/steer": {
        const p = parsed.data as z.infer<typeof turnSteerParamsSchema>;
        const s = current(p);
        if (!s.active || s.active.id !== p.expectedTurnId)
          throw new RequestError(errors.NO_ACTIVE_TURN, "No matching active turn");
        throw new Error(
          "Wait for the current Zana Harness turn to complete before sending another message.",
        );
      }
      case "thread/stop": {
        const p = parsed.data as z.infer<typeof threadStopParamsSchema>;
        if (!sessions.has(p.threadId)) return { ok: true };
        const s = current(p);
        if (p.intent === "release") await closeSession(s);
        else if (p.activeTurnId && s.active?.id === p.activeTurnId) await interrupt(s);
        return { ok: true };
      }
      case "thread/backgroundTask/ack":
      case "thread/backgroundTask/stop": {
        const p = parsed.data as z.infer<typeof threadBackgroundTaskStopParamsSchema>;
        const s = current(p);
        if (method === "thread/backgroundTask/stop" && p.providerItemId === "all") {
          await s.resources.stopAllJobs();
          return { stopped: true };
        }
        const job = z
          .uuid()
          .safeParse(p.providerItemId.startsWith("job:") ? p.providerItemId.slice(4) : null);
        if (!job.success) throw new RequestError(errors.INVALID_PARAMS, "Invalid background program ID");
        if (method === "thread/backgroundTask/stop")
          return { stopped: await s.resources.stopJob(job.data) };
        s.resources.ackJob(job.data);
        return { ok: true };
      }
      case "thread/discard": {
        const p = parsed.data as z.infer<typeof threadDiscardParamsSchema>;
        if (!sessions.has(p.threadId)) return { ok: true };
        const s = current(p);
        await closeSession(s);
        const storage = await databaseFor(
          s.threadId,
          s.start.options.envVars,
          s.providerThreadId,
          false,
        );
        if (storage.directory !== s.directory) throw new Error("Conversation storage changed");
        await rm(s.directory, { recursive: true, force: true });
        return { ok: true };
      }
    }
  }

  const handleLine = createBridgeLineHandler({
    handleParsedMessage(value) {
      const response = decodeBridgeJsonRpcResponse(value);
      if (response) {
        if ("error" in response)
          replies.get(response.id)?.(null, new Error(response.error.message || "Tool failed"));
        else replies.get(response.id)?.(response.result);
        return;
      }
      const envelope = bridgeRequestEnvelopeSchema.safeParse(value);
      if (!envelope.success) {
        const bad = z.object({ id: z.union([z.string(), z.number()]) }).safeParse(value);
        if (bad.success) sendError(bad.data.id, errors.INVALID_PARAMS, "Invalid bridge request");
        return;
      }
      const { id, method, params = {} } = envelope.data;
      if (!Object.hasOwn(methods, method)) {
        sendError(id, errors.METHOD_NOT_FOUND, "Unsupported Zana Harness method");
        return;
      }
      const request = async () => {
        try {
          if (stopping) throw new Error("Bridge is closing");
          sendResult(id, await handle(method as keyof typeof methods, params));
        } catch (error) {
          sendError(
            id,
            error instanceof RequestError ? error.code : errors.BRIDGE_ERROR,
            error instanceof RequestError ? error.message : explain(error),
          );
        }
      };
      if (typeof params.threadId !== "string") {
        void request();
        return;
      }
      const threadId = params.threadId;
      const work = (lanes.get(threadId) ?? Promise.resolve()).then(request);
      lanes.set(threadId, work);
      void work.finally(() => {
        if (lanes.get(threadId) === work) lanes.delete(threadId);
      });
    },
  });
  let closing: Promise<void> | undefined;
  function close() {
    stopping = true;
    return (closing ??= (async () => {
      await Promise.allSettled(lanes.values());
      await Promise.allSettled([...sessions.values()].map(closeSession));
    })());
  }
  return { handleLine, close };
}

const bridge = createHarnessBridge();
const shutdown = () => {
  void bridge.close().finally(() => process.exit(0));
};
export const experimental_providerBridge = experimental_defineProviderBridge({
  handleLine: bridge.handleLine,
  onClose: shutdown,
  onSigterm: shutdown,
  onSigint: shutdown,
});
