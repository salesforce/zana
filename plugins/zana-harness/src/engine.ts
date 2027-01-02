import { ToolPictures } from './pictures.js';
import { lstat, mkdir } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import type {
  AssistantMessage,
  ImageContent,
  ModelThinkingLevel,
  TextContent,
  Usage,
} from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import {
  AssistantEntry,
  Harness,
  createRegistry,
  defineExtension,
  type Conversation,
  type ConversationView,
  type Cursor,
  type EntryId,
  type LiveState,
  type ModelRef,
  type Submission,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

export interface EngineTool {
  displayName?(args: Record<string,unknown>):string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute(args: Record<string, unknown>, signal: AbortSignal, callId: string): Promise<unknown>;
}

export interface EngineUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  totalTokens: number;
}

export type EngineEvent =
  | { type: "text"; delta: string }
  | { type: "usage"; usage: EngineUsage }
  | { type: "tool-start"; callId: string; name: string; description?: string }
  | { type: "tool-end"; callId: string; name: string; success: boolean };

export interface EngineOptions {
  /** Dedicated file in a trusted, host-selected private directory. */
  databasePath: string;
  models: Models;
  model: ModelRef;
  thinkingLevel?: ModelThinkingLevel;
  instructions?: string;
  tools?: readonly EngineTool[];
  /** Set only when a persisted stop survived the process that owned the session. */
  abortPending?: boolean;
  delegated?: boolean;
  onEvent?(event: EngineEvent): void;
}

export interface EngineAnswer {
  text: string;
  usage?: EngineUsage;
}

export interface EngineSubmission {
  requestId: string;
  wait(): Promise<EngineAnswer>;
}

export type EngineInput = { text: string } | { parts: (ImageContent | TextContent)[] };

export interface Engine {
  submit(input: EngineInput & { requestId: string }): Promise<EngineSubmission>;
  attachPending(): Promise<EngineSubmission | undefined>;
  compact(instructions?: string): Promise<void>;
  abort(): Promise<void>;
  close(): Promise<void>;
}

// Pi Durable expects one scheduler per database. A separate SQLite writer lease
// survives an ordinary thread reload and automatically unlocks on process death.
async function acquireWriter(file: string): Promise<DatabaseSync> {
  if (!isAbsolute(file)) throw new Error("Expected an absolute conversation database path");
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  for (const suffix of ["", "-wal", "-shm", "-journal", ".owner", ".owner-journal"]) {
    const info = await lstat(file + suffix).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (info && (!info.isFile() || info.nlink !== 1))
      throw new Error("Unexpected conversation database file");
  }
  const lease = new DatabaseSync(file + ".owner");
  try {
    lease.exec("BEGIN IMMEDIATE");
    return lease;
  } catch {
    lease.close();
    throw new Error("Conversation database already in use");
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolOutput(value: unknown): ToolExecutionResult {
  if(value instanceof ToolPictures){
    const result=toolOutput(value.value);
    if(result.isError)return result;
    return {...result,output:[...(result.output??[]),...value.items.map(({mimeType,data})=>({type:'image' as const,mimeType,data}))]};
  }
  const response =
    record(value) && typeof value.success === "boolean" && Array.isArray(value.contentItems)
      ? value
      : undefined;
  const text = response
    ? (response.contentItems as unknown[])
        .map((item) =>
          record(item) && item.type === "inputText" && typeof item.text === "string"
            ? item.text
            : "[non-text result]",
        )
        .join("\n")
    : typeof value === "string"
      ? value
      : JSON.stringify(value ?? null);
  if (Buffer.byteLength(text) > 256 * 1024) throw new Error("Tool result exceeds 256 KiB");
  return { output: [{ type: "text", text }], isError: response?.success === false };
}

function registration(tool: EngineTool, emit: (event: EngineEvent) => void): ToolRegistration {
  return {
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
    replay: "unsafe",
    async execute(args, api, context) {
      const signal = context.abortSignal ?? new AbortController().signal;
      const callId = api.callId;
      const name = record(args) ? tool.displayName?.(args) ?? tool.name : tool.name;
      let success = false;
      const description =
        name === "zana_program" && record(args) && typeof args.description === "string"
          ? args.description.replace(/\s+/gu, " ").trim().slice(0, 80)
          : undefined;
      emit({ type: "tool-start", callId, name, ...(description ? { description } : {}) });
      let stop!: () => void;
      const aborted = new Promise<never>((_, reject) => {
        stop = () => reject(new Error("Tool cancelled"));
      });
      signal.addEventListener("abort", stop, { once: true });
      try {
        if (signal.aborted || !record(args)) throw new Error("Tool unavailable");
        const value = await Promise.race([tool.execute(args, signal, callId), aborted]);
        const result = toolOutput(value);
        success = !result.isError;
        return result;
      } catch {
        return {
          isError: true,
          output: [{ type: "text", text: signal.aborted ? "Tool cancelled" : "Tool failed" }],
        };
      } finally {
        signal.removeEventListener("abort", stop);
        emit({ type: "tool-end", callId, name, success });
      }
    },
  };
}

function textOf(message: AssistantMessage): string {
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
}

function emptyUsage(): EngineUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    totalTokens: 0,
  };
}

function accumulate(sum: EngineUsage, usage: Usage) {
  sum.inputTokens += usage.input + usage.cacheRead + usage.cacheWrite;
  sum.cachedInputTokens += usage.cacheRead;
  sum.cacheWriteInputTokens += usage.cacheWrite;
  sum.outputTokens += usage.output;
  sum.totalTokens += usage.totalTokens;
}

// Progress is a replacement snapshot. Emit only newly committed text and usage,
// including the final suffix when the last partial was throttled.
function observe(emit: (event: EngineEvent) => void) {
  let previous = "";
  let lastEntry = 0;
  let usage = emptyUsage();
  function stream(text: string) {
    const delta = text.startsWith(previous) ? text.slice(previous.length) : text;
    if (delta) emit({ type: "text", delta });
    previous = text;
  }
  return {
    initialize(view: ConversationView) {
      lastEntry = view.entries.at(-1)?.id ?? 0;
    },
    advance(view: ConversationView) {
      for (const entry of view.entries) {
        if (entry.id <= lastEntry) continue;
        lastEntry = entry.id;
        if (entry.kind === "pi.user") {
          previous = "";
          usage = emptyUsage();
        }
        if (!AssistantEntry.is(entry)) continue;
        for (const message of entry.model ?? []) {
          if (message.role !== "assistant") continue;
          if (message.stopReason !== "error" && message.stopReason !== "aborted")
            stream(textOf(message));
          previous = "";
          accumulate(usage, message.usage);
          emit({ type: "usage", usage: { ...usage } });
        }
      }
      const current = (view.docs["pi.live"] as LiveState | undefined)?.generation?.message;
      if (current) stream(textOf(current));
    },
  };
}

// Read only this admission's span, including earlier tool rounds if reopened.
async function answerOf(root: Conversation, first: EntryId, last: EntryId): Promise<EngineAnswer> {
  let cursor: Cursor | undefined;
  const usage = emptyUsage();
  let text: string | undefined;
  do {
    const page = await root.entries(
      { minEntryId: first, maxEntryId: last, order: "ascending" },
      32,
      cursor,
      ctx,
    );
    for (const entry of page.items) {
      if (!AssistantEntry.is(entry)) continue;
      for (const message of entry.model ?? []) {
        if (message.role !== "assistant") continue;
        accumulate(usage, message.usage);
        if (entry.id === last) text = textOf(message);
      }
    }
    cursor = page.next;
  } while (cursor);
  if (text === undefined) throw new Error("Stored answer is unavailable");
  return { text, usage };
}

function handle(root: Conversation, requestId: string, submission: Submission): EngineSubmission {
  return {
    requestId,
    async wait() {
      const settled = await submission.wait(ctx);
      if (settled.type !== "input" || settled.status !== "done") {
        const reason = settled.status === "unanswered" ? settled.reason : "unavailable";
        throw new Error("Conversation ended without an answer (" + reason + ")");
      }
      return answerOf(root, settled.entry, settled.answer);
    },
  };
}

export async function openEngine(options: EngineOptions): Promise<Engine> {
  const emit = (event: EngineEvent) => {
    try {
      options.onEvent?.(event);
    } catch {
      /* UI failure must never repeat a tool action. */
    }
  };
  const registry = createRegistry();
  const tools = [...(options.tools ?? [])].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  registry.install(
    defineExtension({ name: "project-tools", tools: tools.map((tool) => registration(tool, emit)) }),
  );
  const lease = await acquireWriter(options.databasePath);
  let harness: Harness | undefined;
  try {
    const session = await Harness.open(
      await openNodeSqliteStorage(options.databasePath),
      {
        models: options.models,
        registry,
        settings: {
          stream: { cacheRetention: "long", maxRetries: 0 },
          retry: {enabled:false},
          compaction: { enabled: true },
          progress: { partialIntervalMs: 50 },
          afterFailedRun: "withdraw",
        },
      },
      ctx,
    );
    harness = session;
    const root = await session.root(ctx);
    await root.configure(
      {
        model: options.model,
        thinkingLevel: options.thinkingLevel ?? null,
        instructions: options.instructions ?? null,
        maxTurns: options.delegated ? 4 : 64,
      },
      ctx,
    );
    if (options.abortPending) {
      // abort() starts Pi's scheduler. First mark every task and withdraw the
      // queue on the still-paused session so no model or tool can run first.
      const pending = await session.inspect(ctx);
      for (const submission of pending.submissions) {
        if (submission.status === "queued") await session.abortSubmission(submission.id, ctx);
      }
      for (const task of pending.tasks) await session.abortTask(task.record.id, ctx);
      await root.abort(ctx, { background: true });
    }
    const projection = observe(emit);
    const observation = await session.observeConversation(
      root.id,
      {
        advance(call) {
          if (call.kind === "value") projection.advance(call.value);
        },
        end() {},
      },
      ctx,
      { min: 2, max: 16 },
    );
    projection.initialize(observation.value);
    let closing: Promise<void> | undefined;
    return {
      async submit(input) {
        const { requestId } = input;
        const content = "text" in input ? input.text : input.parts;
        if (!requestId.trim() || !(typeof content === "string" ? content.trim() : content.length))
          throw new Error("A request ID and content are required");
        const submitted = await root.submit(
          { type: "input", content, requestId, whenBusy: "reject" },
          ctx,
        );
        return handle(root, requestId, submitted);
      },
      async attachPending() {
        const pending = (await session.inspect(ctx)).submissions.find(
          (row) => row.conversationId === root.id && row.type === "input",
        );
        if (!pending?.requestId) return undefined;
        const submission = await session.submission(pending.id, ctx);
        return submission ? handle(root, pending.requestId, submission) : undefined;
      },
      async compact(instructions) {
        const id = await root.compact(instructions, ctx);
        const { outcome } = (await session.waitForTask(id, ctx)).state;
        if (outcome.status !== "completed") throw new Error("Compaction " + outcome.status);
        if (outcome.result.submissionId !== undefined) {
          const summary = await session.submission(outcome.result.submissionId, ctx);
          if (!summary || (await summary.wait(ctx)).status !== "done")
            throw new Error("Compaction summary was not applied");
        }
      },
      async abort() {
        await root.abort(ctx, { background: true });
      },
      close() {
        if (!closing) {
          observation.detach();
          closing = session.close(ctx).finally(() => lease.close());
        }
        return closing;
      },
    };
  } catch (error) {
    try {
      await harness?.close(ctx);
    } finally {
      lease.close();
    }
    throw error;
  }
}
