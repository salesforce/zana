import { randomUUID } from "node:crypto";
import { posix, win32 } from "node:path";
import type { ZccPluginApi, PluginRpcHandlers } from "@zana-ai/zcc-plugin-sdk";
import { z } from "zod";
import {
  hostContract,
  outputSchema,
  rpcContract,
  runtimeStateSchema,
  sessionSchema,
  type PreviewOutput,
  type RunOutput,
  type Session,
} from "./contracts.js";
import { cliFailure, cliHelp, parseCli, commands } from "./cli.js";
import { previewDirective } from "./preview-directive.js";

const desktopSchema = z
  .object({
    hostId: z.string(),
    instanceId: z.string(),
    generation: z.string(),
    threadId: z.string(),
    leaseId: z.string(),
    tabId: z.string(),
    owned: z.boolean(),
    // Old records contain a profile ID. It was never proof of tab ownership.
    profileId: z.string().nullable().optional(),
    childTabIds: z.array(z.string()).default([]),
  })
  .strict();
const recordSchema = z
  .object({
    session: sessionSchema,
    desktop: desktopSchema.nullable(),
    lastUsed: z.number(),
    cleanupPending: z.boolean(),
  })
  .strict();
type RecordEntry = z.infer<typeof recordSchema>;
const ttlMs = 30 * 60_000;
const idleTimeoutMs = 5 * 60_000;
const previewWaitMs = 5_000;
const keyFor = (threadId: string, sessionId: string) =>
  `sessions/${encodeURIComponent(threadId)}/${sessionId}`;

export default async function browserAutomationPlugin(zcc: ZccPluginApi) {
  // Keep Zod's non-enumerable validators in this worker. Client creation
  // crosses the desktop's plugin worker bridge and may resolve asynchronously.
  const transport = await zcc.host.experimental_client();
  const host = {
    ...transport,
    async call(method: keyof typeof hostContract, input: unknown, options?: Parameters<typeof transport.call>[2]) {
      const descriptor = hostContract[method];
      const parsed = descriptor.input.parse(input);
      return descriptor.output.parse(await transport.call(method, parsed, options));
    },
  };
  const desktop = zcc.sdk.experimental_desktopBrowsers;
  const active = new Map<string, RecordEntry>();
  const busy = new Map<string, number>();
  const pending = new Set<Promise<void>>();
  const cleanup = new Map<string, Promise<Session>>();
  const subscriptions = new Map<string, { dispose(): void }>();
  const lifecycle = new AbortController();
  const threadLifecycles = new Map<string, AbortController>();
  const save = (record: RecordEntry) =>
    zcc.storage.kv.set(
      keyFor(record.session.threadId, record.session.id),
      record,
    );
  function rememberChildren(
    target: z.infer<typeof desktopSchema>,
    tabs: ReadonlyArray<{ tabId: string; control?: { leaseId: string } | null }>,
  ) {
    const children = new Set(target.childTabIds);
    for (const tab of tabs) {
      if (tab.tabId !== target.tabId && tab.control?.leaseId === target.leaseId) {
        children.add(tab.tabId);
      }
    }
    // Discard closed pages but retain the last known children after Take over.
    const remaining = tabs.filter(tab => children.has(tab.tabId) &&
      (!tab.control || tab.control.leaseId === target.leaseId)).map(tab => tab.tabId);
    if (remaining.length === target.childTabIds.length &&
        remaining.every((id, index) => target.childTabIds[index] === id)) return false;
    target.childTabIds = remaining;
    return true;
  }
  async function owned(threadId: string, sessionId: string) {
    const parsed = recordSchema.safeParse(
      await zcc.storage.kv.get(keyFor(threadId, sessionId)),
    );
    if (!parsed.success)
      throw new Error("Session does not belong to this thread or has expired");
    const record = parsed.data;
    if (record.session.threadId !== threadId || record.session.id !== sessionId)
      throw new Error("Session does not belong to this thread");
    return active.get(sessionId) ?? record;
  }
  async function finish(record: RecordEntry, state: "stopped" | "closed") {
    const existing = cleanup.get(record.session.id);
    if (existing) {
      await existing;
      return finish(record, state);
    }
    const previous = recordSchema.safeParse(
      await zcc.storage.kv.get(
        keyFor(record.session.threadId, record.session.id),
      ),
    );
    const concurrent = cleanup.get(record.session.id);
    if (concurrent) {
      await concurrent;
      return finish(record, state);
    }
    if (
      previous.success &&
      previous.data.session.state === "closed" &&
      !previous.data.cleanupPending
    )
      return previous.data.session;
    const work = (async () => {
      const { session } = record;
      if (state === "closed") active.delete(session.id);
      else active.set(session.id, record);
      subscriptions.get(session.id)?.dispose();
      subscriptions.delete(session.id);
      session.state = state;
      record.cleanupPending = true;
      await save(record);
      const target = record.desktop;
      const scope = target
        ? {
            hostId: target.hostId,
            instanceId: target.instanceId,
            generation: target.generation,
            threadId: target.threadId,
          }
        : null;
      // Record newly created pages before releasing control clears the lease.
      if (target && scope) {
        const snapshot = await desktop.listTabs(scope).catch(() => null);
        if (snapshot && rememberChildren(target, snapshot.tabs)) await save(record);
      }
      const results = await Promise.allSettled([
        host.call(
          "close",
          { sessionId: session.id },
          { hostId: session.hostId, signal: AbortSignal.timeout(10_000) },
        ),
        ...(target && scope
          ? [desktop.releaseControl({ ...scope, leaseId: target.leaseId })]
          : []),
      ]);
      if (state === "closed" && target && scope) {
        const created = new Set(target.childTabIds);
        if (target.owned) created.add(target.tabId);
        else created.delete(target.tabId);
        const { tabs } = await desktop.listTabs(scope);
        const ownedTabs = tabs.filter(tab => created.has(tab.tabId) &&
          (!tab.control || tab.control.leaseId === target.leaseId));
        results.push(
          ...(await Promise.allSettled(
            ownedTabs.map((tab) =>
              desktop.closeTab({ ...scope, tabId: tab.tabId }),
            ),
          )),
        );
      }
      record.cleanupPending = results.some(
        (result) => result.status === "rejected",
      );
      await save(record);
      if (record.cleanupPending)
        zcc.log.warn(
          `Browser Automation cleanup on host ${session.hostId} incomplete; host expiry and lease revocation remain active.`,
        );
      return session;
    })();
    cleanup.set(record.session.id, work);
    try {
      return await work;
    } finally {
      cleanup.delete(record.session.id);
    }
  }
  for (const key of await zcc.storage.kv.list("sessions/")) {
    const parsed = recordSchema.safeParse(await zcc.storage.kv.get(key));
    if (!parsed.success) continue;
    if (parsed.data.session.state === "closed" && !parsed.data.cleanupPending)
      continue;
    await finish(parsed.data, "closed").catch(() =>
      zcc.log.warn(
        "Browser Automation restart cleanup will need the owning desktop to reconnect",
      ),
    );
  }
  async function open(
    input: z.output<typeof rpcContract.open.input>,
    signal: AbortSignal,
  ): Promise<Session> {
    let threadLifecycle = threadLifecycles.get(input.threadId);
    if (!threadLifecycle) {
      threadLifecycle = new AbortController();
      threadLifecycles.set(input.threadId, threadLifecycle);
    }
    signal = AbortSignal.any([signal, threadLifecycle.signal]);
    signal.throwIfAborted();
    await zcc.sdk.threads.get({ threadId: input.threadId });
    if (active.size >= 64)
      throw new Error(
        "Browser session limit reached; close an existing session",
      );
    const now = Date.now();
    const session: Session = {
      id: randomUUID(),
      threadId: input.threadId,
      hostId: input.selection.hostId,
      backend: input.selection.backend,
      state: "ready",
      createdAt: now,
      expiresAt: now + ttlMs,
    };
    const record: RecordEntry = {
      session,
      desktop: null,
      lastUsed: now,
      cleanupPending: false,
    };
    let connectionUrl: string | undefined;
    let created: {
      hostId: string;
      instanceId: string;
      generation: string;
      threadId: string;
      tabId: string;
    } | null = null;
    try {
      if (input.selection.backend === "desktop") {
        const selection = input.selection;
        const { instances } = await desktop.listInstances({
          hostId: selection.hostId,
        });
        const instance = instances.find(
          (candidate) => candidate.instanceId === selection.instanceId,
        );
        if (!instance)
          throw new Error(
            "Selected desktop is unavailable; choose a connected instance explicitly",
          );
        const scope = {
          hostId: selection.hostId,
          instanceId: instance.instanceId,
          generation: instance.generation,
          threadId: input.threadId,
        };
        let tabId = selection.tabId;
        if (!tabId) {
          const result = await desktop.createTab({
            ...scope,
            url: "about:blank",
            presentation: "hidden",
          });
          tabId = result.tab.tabId;
          created = { ...scope, tabId };
        }
        const lease = await desktop.acquireControl({
          ...scope,
          tabIds: [tabId],
          controllerLabel: "Browser Automation",
          ttlMs,
          allowPersonal: selection.tabId !== undefined,
        });
        record.desktop = {
          ...scope,
          leaseId: lease.leaseId,
          tabId,
          owned: selection.tabId === undefined,
          childTabIds: [],
        };
        const connection = await desktop.openConnection({
          ...scope,
          leaseId: lease.leaseId,
        });
        if (connection.hostId !== scope.hostId)
          throw new Error(
            "Desktop connection returned a different execution host",
          );
        connectionUrl = connection.wsEndpoint;
        session.expiresAt = Math.min(
          session.expiresAt,
          lease.expiresAt,
          connection.expiresAt,
        );
      }
      await save(record);
      active.set(session.id, record);
      while (true) {
        const runtime = runtimeStateSchema.parse(
          await host.call(
            "prepare",
            {},
            { hostId: session.hostId, signal },
          ),
        );
        if (runtime.status === "ready") break;
        zcc.log.info(
          `DevBrowser runtime on host ${session.hostId}: ${runtime.detail}`,
        );
      }
      await host.call(
        "open",
        {
          sessionId: session.id,
          ...(connectionUrl === undefined ? {} : { connectionUrl }),
          expiresAt: session.expiresAt,
          idleTimeoutMs,
        },
        { hostId: session.hostId, signal, timeoutMs: 45_000 },
      );
      signal.throwIfAborted();
      if (record.desktop) {
        const target = record.desktop;
        const subscription = await desktop.subscribe({
            hostId: target.hostId,
            instanceId: target.instanceId,
            generation: target.generation,
            threadId: target.threadId,
            onChange(result) {
              if (rememberChildren(target, result.tabs)) void save(record).catch(() => {});
              if (
                !result.tabs.some(
                  (tab) => tab.control?.leaseId === target.leaseId,
                )
              )
                void finish(record, "stopped").catch(() => {});
            },
            onError() {
              void finish(record, "stopped").catch(() => {});
            },
          });
        if (signal.aborted || session.state !== "ready") {
          subscription.dispose();
          signal.throwIfAborted();
          throw new Error("Desktop control was released while opening this session");
        }
        subscriptions.set(session.id, subscription);
      }
      return session;
    } catch (error) {
      await finish(record, "closed").catch(() => {});
      if (created && !record.desktop)
        await desktop.closeTab(created).catch(() => {});
      throw error;
    }
  }
  async function run(
    input: z.output<typeof rpcContract.run.input>,
    signal: AbortSignal,
  ): Promise<RunOutput> {
    const record = await owned(input.threadId, input.sessionId);
    if (
      record.session.state !== "ready" ||
      Date.now() >= record.session.expiresAt
    )
      throw new Error("Session stopped or expired; open a new session");
    busy.set(input.sessionId, (busy.get(input.sessionId) ?? 0) + 1);
    try {
      const result = outputSchema.parse(
        await host.call(
          "run",
          {
            sessionId: input.sessionId,
            script: input.script,
            timeoutMs: input.timeoutMs,
          },
          { hostId: record.session.hostId, signal, timeoutMs: input.timeoutMs + 10_000 },
        ),
      );
      if (result.exitCode === 124) await finish(record, "stopped");
      return result;
    } catch (error) {
      await finish(record, "stopped");
      throw error;
    } finally {
      const remaining = (busy.get(input.sessionId) ?? 1) - 1;
      if (remaining > 0) busy.set(input.sessionId, remaining);
      else busy.delete(input.sessionId);
      const current = active.get(input.sessionId);
      if (current) {
        current.lastUsed = Date.now();
        try {
          await save(current);
        } catch (error) {
          zcc.log.warn(`Could not persist browser activity: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }
  async function preview(
    input: z.output<typeof rpcContract.preview.input>,
    signal: AbortSignal,
  ): Promise<PreviewOutput> {
    const { session } = await owned(input.threadId, input.sessionId);
    if (
      session.backend !== "local" ||
      session.state !== "ready" ||
      Date.now() >= session.expiresAt
    )
      return { session, frame: null };
    const { frame } = hostContract.preview.output.parse(
      await host.call(
        "preview",
        {
          sessionId: session.id,
          afterSequence: input.afterSequence,
          waitMs: previewWaitMs,
          size: input.size,
        },
        { hostId: session.hostId, signal },
      ),
    );
    return { session, frame };
  }
  function handlers(
    signal: AbortSignal,
  ): PluginRpcHandlers<typeof rpcContract> {
    return {
      open: (input) => open(input, signal),
      async list({ threadId }) {
        const records = await Promise.all(
          (
            await zcc.storage.kv.list(
              `sessions/${encodeURIComponent(threadId)}/`,
            )
          )
            .slice(-64)
            .map(
              async (key) =>
                recordSchema.parse(await zcc.storage.kv.get(key)).session,
            ),
        );
        return records;
      },
      run: (input) => run(input, signal),
      pages: (input) =>
        run(
          { ...input, script: "await browser.listPages()", timeoutMs: 30_000 },
          signal,
        ),
      screenshot: (input) =>
        run(
          {
            ...input,
            script: `const page = await browser.getPage(${JSON.stringify(input.page)}); await page.shot({ type: "jpeg", maxEdge: 960, quality: 70 }); undefined`,
            timeoutMs: 30_000,
          },
          signal,
        ),
      preview: (input) => preview(input, signal),
      stop: async (input) =>
        finish(await owned(input.threadId, input.sessionId), "stopped"),
      close: async (input) =>
        finish(await owned(input.threadId, input.sessionId), "closed"),
    };
  }
  const rpcHandlers = handlers(lifecycle.signal);
  zcc.rpc.register(rpcContract, {
    open: input => rpcHandlers.open(rpcContract.open.input.parse(input)),
    list: input => rpcHandlers.list(rpcContract.list.input.parse(input)),
    run: input => rpcHandlers.run(rpcContract.run.input.parse(input)),
    pages: input => rpcHandlers.pages(rpcContract.pages.input.parse(input)),
    screenshot: input => rpcHandlers.screenshot(rpcContract.screenshot.input.parse(input)),
    preview: input => rpcHandlers.preview(rpcContract.preview.input.parse(input)),
    stop: input => rpcHandlers.stop(rpcContract.stop.input.parse(input)),
    close: input => rpcHandlers.close(rpcContract.close.input.parse(input)),
  });
  function dispatch(
    method: keyof typeof rpcContract,
    input: unknown,
    signal: AbortSignal,
  ) {
    const h = handlers(signal);
    switch (method) {
      case "open":
        return h.open(rpcContract.open.input.parse(input));
      case "list":
        return h.list(rpcContract.list.input.parse(input));
      case "run":
        return h.run(rpcContract.run.input.parse(input));
      case "pages":
        return h.pages(rpcContract.pages.input.parse(input));
      case "screenshot":
        return h.screenshot(rpcContract.screenshot.input.parse(input));
      case "preview":
        return h.preview(rpcContract.preview.input.parse(input));
      case "stop":
        return h.stop(rpcContract.stop.input.parse(input));
      case "close":
        return h.close(rpcContract.close.input.parse(input));
    }
  }
  zcc.agents.configure(() => ({
    tools: [],
    skills: ["browser-automation"],
    instructions:
      "When `zcc browser-automation open` returns a previewDirective, copy it into your next response exactly once as a standalone line before you continue working. Do not wrap it in backticks or a code fence, and do not invent or edit the session ID. The directive shows the user a live view of that headless browser in ZCC chat. Desktop sessions return no directive.",
  }));
  zcc.cli.register({
    name: "browser-automation",
    summary: "Persistent DevBrowser desktop and headless sessions",
    commands,
    async run(argv, context) {
      try {
        const help = cliHelp(argv);
        if (help !== undefined) return { exitCode: 0, stdout: help };
        const parsed = parseCli(argv, context.threadId);
        if (parsed.method === "open" && parsed.input.selection) {
          const target = parsed.input.selection.hostId.trim();
          const hosts = await zcc.sdk.hosts.list({ signal: context.signal });
          const idMatch = hosts.find((candidate) => candidate.id === target);
          const matches = idMatch
            ? [idMatch]
            : hosts.filter((candidate) => candidate.name === target);
          if (matches.length === 0)
            throw new Error(`Machine '${target}' was not found`);
          if (matches.length > 1)
            throw new Error(`Machine name '${target}' is ambiguous; use an exact host ID`);
          parsed.input.selection = { ...parsed.input.selection, hostId: matches[0]!.id };
        }
        if (parsed.scriptFile) {
          if (!parsed.scriptHost)
            throw new Error("Script file requires an explicit source host");
          const pathApi =
            context.cwd && win32.isAbsolute(context.cwd) ? win32 : posix;
          const path =
            win32.isAbsolute(parsed.scriptFile) ||
            posix.isAbsolute(parsed.scriptFile)
              ? parsed.scriptFile
              : pathApi.resolve(context.cwd ?? ".", parsed.scriptFile);
          if (
            !context.cwd &&
            !posix.isAbsolute(parsed.scriptFile) &&
            !win32.isAbsolute(parsed.scriptFile)
          )
            throw new Error(
              "Relative script files require the invoking CLI working directory",
            );
          const file = await zcc.sdk.files.read({
            hostId: parsed.scriptHost,
            path,
            signal: context.signal,
          });
          if (file.contentEncoding !== "utf8")
            throw new Error("Script file must be UTF-8 text");
          parsed.input.script = file.content;
        }
        const result = await dispatch(
          parsed.method,
          parsed.input,
          AbortSignal.any([
            context.signal ?? new AbortController().signal,
            lifecycle.signal,
          ]),
        );
        const output = rpcContract.run.output.safeParse(result);
        const previewed = rpcContract.preview.output.safeParse(result);
        const opened =
          parsed.method === "open"
            ? rpcContract.open.output.safeParse(result)
            : null;
        const printable = opened?.success
          ? {
              ...opened.data,
              ...(opened.data.backend === "local"
                ? { previewDirective: previewDirective(opened.data.id) }
                : {}),
            }
          : output.success
            ? {
                ...output.data,
                hostId: (
                  await owned(parsed.input.threadId!, parsed.input.sessionId!)
                ).session.hostId,
              }
            : previewed.success
              ? {
                  session: previewed.data.session,
                  frame: previewed.data.frame && {
                    sequence: previewed.data.frame.sequence,
                    mimeType: previewed.data.frame.mimeType,
                    width: previewed.data.frame.width,
                    height: previewed.data.frame.height,
                    url: previewed.data.frame.url,
                    title: previewed.data.frame.title,
                    bytes: Buffer.byteLength(previewed.data.frame.data, "base64"),
                  },
                }
              : result;
        return {
          exitCode: output.success ? output.data.exitCode : 0,
          stdout: JSON.stringify(printable),
        };
      } catch (error) {
        return cliFailure(error, argv.includes("--json"));
      }
    },
  });
  for (const event of [
    "thread.archived",
    "thread.deleted",
    "thread.failed",
  ] as const) {
    zcc.events.on(event, async (payload) => {
      const id = payload.thread?.id ?? payload.threadId;
      if (!id) return;
      threadLifecycles.get(id)?.abort();
      threadLifecycles.delete(id);
      const results = await Promise.allSettled(
        [...active.values()]
          .filter((record) => record.session.threadId === id)
          .map((record) => finish(record, "closed")),
      );
      if (results.some((result) => result.status === "rejected")) {
        zcc.log.warn(
          `Browser Automation cleanup for thread ${id} needs its host to reconnect`,
        );
      }
    });
  }
  const timer = setInterval(() => {
    for (const record of active.values()) {
      if (
        Date.now() < record.session.expiresAt &&
        (busy.get(record.session.id) ||
          Date.now() - record.lastUsed < idleTimeoutMs)
      )
        continue;
      const work = finish(record, "closed").then(
        () => {},
        () => {},
      );
      pending.add(work);
      void work.finally(() => pending.delete(work));
    }
  }, 1000);
  timer.unref();
  host.experimental_onWorkerExit(async ({ hostId }) => {
    await Promise.all(
      [...active.values()]
        .filter((record) => record.session.hostId === hostId)
        .map((record) => finish(record, "closed")),
    );
  });
  zcc.onDispose(async () => {
    lifecycle.abort();
    clearInterval(timer);
    await Promise.allSettled(
      [...active.values()].map((record) => finish(record, "closed")),
    );
    await Promise.allSettled(pending);
  });
}
