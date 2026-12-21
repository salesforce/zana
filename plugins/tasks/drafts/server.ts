import type { z } from "zod";
import type { ZccPluginApi } from "@zana-ai/zcc-plugin-sdk";
import { publishTasksChanged, type TasksApiStore } from "../api";
import type { BbPluginApi } from "../compat/server";
import { proposeTaskDraftSchema, taskDraftRpcContract, type taskDraftScopeSchema, type decideTaskDraftSchema } from "./contract";
import type { Workers } from "../workers";
import { createTaskDraftStore } from "./store";

const TOOL_NAME = "tasks_propose";
const DRAFTS_CHANGED_EVENT = "task-drafts:changed";

export function registerTaskDrafts(zcc: ZccPluginApi, bb: BbPluginApi, store: TasksApiStore, workers: Pick<Workers, "catalogForProject" | "dispatch">): void {
  const drafts = createTaskDraftStore(bb.storage.database(), store.tasks);

  async function requireScope({ projectId, threadId }: { projectId: string; threadId: string }) {
    const [thread, projects] = await Promise.all([
      bb.sdk.threads.get({ threadId }),
      bb.sdk.projects.list(),
    ]);
    if (
      thread.id !== threadId || thread.projectId !== projectId || thread.deletedAt !== null || thread.archivedAt
      || thread.visibility !== "visible"
      || !projects.some(project => project.id === projectId)
    ) {
      throw new Error("A visible thread in this registered Zana project is required");
    }
  }

  zcc.agents.configure(({ projectId }) => ({ tools: projectId ? [TOOL_NAME] : [] }));
  zcc.agents.registerTool({
    name: TOOL_NAME,
    desktopOnly: true,
    description: "Propose a task for the user to review in this Zana project. A proposal creates no task and starts no work. After a successful call, show the returned directive exactly once on its own line without a code fence.",
    parameters: proposeTaskDraftSchema,
    presentation: {
      label: { pending: "Proposing task", completed: "Proposed task" },
      icon: { glyph: "ListTodo" },
    },
    async execute(raw, ctx) {
      if (ctx.desktopPresentation !== true) throw new Error("Task drafts require Zana desktop");
      const input = proposeTaskDraftSchema.parse(raw);
      const { projectId, threadId } = ctx;
      const scope = { projectId, threadId };
      await requireScope(scope);
      ctx.signal.throwIfAborted();
      const { id: draftId, changed } = drafts.propose(scope, input);
      if (changed) bb.realtime.publish(DRAFTS_CHANGED_EVENT, scope);
      return { draftId, directive: `::task-draft{id="${draftId}"}` };
    },
  });

  bb.rpc.register(taskDraftRpcContract, {
    async "desktop.taskDrafts.workers"(scope: z.infer<typeof taskDraftScopeSchema>) {
      await requireScope(scope);
      return workers.catalogForProject(scope.projectId);
    },
    async "desktop.taskDrafts.list"(scope: z.infer<typeof taskDraftScopeSchema>) {
      await requireScope(scope);
      return drafts.list(scope);
    },
    async "desktop.taskDrafts.decide"(input: z.infer<typeof decideTaskDraftSchema>) {
      const { projectId, threadId } = input;
      await requireScope({ projectId, threadId });
      const { draft, changed } = drafts.decide(input);
      if (changed) {
        bb.realtime.publish(DRAFTS_CHANGED_EVENT, { projectId, threadId });
        if (draft.task && draft.taskProjectId) publishTasksChanged(bb, draft.task.id, draft.taskProjectId);
      }
      // Only the transaction that created this task can initiate work. Replayed
      // approvals return the receipt, even if a provider acknowledgement was lost.
      if (input.worker && draft.task && input.decision === "create") {
        if (!changed) return { ...draft, dispatch: "check_task" as const };
        const task = store.tasks.getTask(draft.task.id);
        if (!task) return { ...draft, dispatch: "check_task" as const };
        try {
          const run = await workers.dispatch(task.id, input.worker.executor, false, undefined, {
            version: input.worker.version, updatedAt: task.updatedAt,
          });
          return { ...draft, dispatch: run && !run.result ? "submitted" as const : "check_task" as const };
        } catch {
          // The backlog item is durable even if permissions changed during review.
          return { ...draft, dispatch: "check_task" as const };
        }
      }
      return draft;
    },
  });
}
