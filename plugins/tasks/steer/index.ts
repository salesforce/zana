import type { BbPluginApi } from "../compat/server";
import type { TasksStore } from "../db";
import { errorMessage } from "../shared/errors";
import { isSideChatShapedThread } from "../shared/side-chat";

interface DeliverCommentInput {
  taskId: string;
  commentId: string;
  body: string;
  authorName: string;
}

function steerPrompt(
  taskKey: string,
  authorName: string,
  body: string,
): string {
  return (
    `New comment on task ${taskKey} from ${authorName}: ${body}\n\n` +
    "Treat this as updated context for your work on this task; " +
    `reply via zcc tasks comment ${taskKey} when relevant.`
  );
}

export async function deliverCommentToLatestAgent(
  bb: BbPluginApi,
  store: TasksStore,
  input: DeliverCommentInput,
): Promise<number> {
  const task = store.getTask(input.taskId);
  if (!task) throw new Error(`Task not found: ${input.taskId}`);

  const latestReply = store.getLatestAgentComment(
    input.taskId,
    input.commentId,
  );
  if (!latestReply || latestReply.threadId === null) return 0;

  const result = await deliverCommentToThread(bb, task.key, latestReply.threadId, input);
  return result === "accepted" ? 1 : 0;
}

export async function deliverCommentToThread(
  bb: BbPluginApi,
  taskKey: string,
  threadId: string,
  input: DeliverCommentInput,
): Promise<"withheld" | "unavailable" | "accepted" | "unknown"> {
  const prompt = steerPrompt(taskKey, input.authorName, input.body);
  let sending = false;
  try {
    const thread = await bb.sdk.threads.get({ threadId });
    if (isSideChatShapedThread(thread)) return "withheld";
    sending = true;
    await bb.sdk.threads.send({
      threadId,
      input: [{ type: "text", text: prompt, mentions: [] }],
      mode: "steer-if-active",
    });
    return "accepted";
  } catch (error) {
    bb.log.warn(
      `failed to deliver comment ${input.commentId} to thread ${threadId}: ${errorMessage(error)}`,
    );
    return sending ? "unknown" : "unavailable";
  }
}
