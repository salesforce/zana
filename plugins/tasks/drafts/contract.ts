import { executorSchema } from "../workers/contract";
import { z } from "zod";
import { idSchema, TASK_PRIORITIES, TASK_STATUSES } from "../shared/contract";

const scopeIdSchema = z.string().min(1).max(128);
const draftTitleSchema = z.string().trim().min(1).max(300);
const prioritySchema = z.enum(TASK_PRIORITIES);

export const proposeTaskDraftSchema = z.object({
  title: draftTitleSchema,
  description: z.string().max(20_000).optional(),
  priority: prioritySchema.optional(),
  taskProjectId: idSchema.optional(),
}).strict();

export const taskDraftScopeSchema = z.object({
  projectId: scopeIdSchema,
  threadId: scopeIdSchema,
}).strict();

export const decideTaskDraftSchema = taskDraftScopeSchema.extend({
  draftId: idSchema,
  decision: z.enum(["create", "dismiss"]),
  worker: executorSchema.pick({ executor: true, version: true }).optional(),
  taskProjectId: idSchema.optional(),
});

const taskDraftSchema = z.object({
  id: idSchema,
  title: draftTitleSchema,
  description: z.string(),
  priority: prioritySchema,
  taskProjectId: idSchema.nullable(),
  state: z.enum(["pending", "created", "dismissed"]),
  createdAt: z.string(),
  dispatch: z.enum(["submitted", "check_task"]).optional(),
  task: z.object({
    id: idSchema,
    key: z.string(),
    title: z.string(),
    status: z.enum(TASK_STATUSES),
    deletedAt: z.string().nullable().optional(),
  }).nullable(),
});

const taskDraftListSchema = z.object({
  drafts: z.array(taskDraftSchema),
  destinations: z.array(z.object({ id: idSchema, name: z.string() })),
});

export const taskDraftRpcContract = {
  "desktop.taskDrafts.workers": { input: taskDraftScopeSchema, output: z.array(executorSchema) },
  "desktop.taskDrafts.list": { input: taskDraftScopeSchema, output: taskDraftListSchema },
  "desktop.taskDrafts.decide": { input: decideTaskDraftSchema, output: taskDraftSchema },
};

export type TaskDraftRpcContract = typeof taskDraftRpcContract;
export type TaskDraft = z.infer<typeof taskDraftSchema>;
export type TaskDraftList = z.infer<typeof taskDraftListSchema>;
