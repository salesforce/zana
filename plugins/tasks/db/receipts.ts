import type { BbPluginApi } from "../compat/server";
import type { Comment } from "./types";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;
type Receipt = {
  taskId: string;
  fingerprint: string;
  state: "pending" | "attached" | "unknown";
  threadId: string | null;
  createdAt: string;
};

export function createReceipts(db: Database) {
  const lookup = db.prepare<[string], Receipt>(
    `SELECT task_id AS taskId, fingerprint, state, thread_id AS threadId,
            created_at AS createdAt FROM task_dispatch_receipts WHERE request_id = ?`,
  );

  // Keep keys for the lifetime of the task. Evicting an old key would allow
  // a delayed retry to launch a second worker.
  function replay(requestId: string, fingerprint: string) {
    const prior = lookup.get(requestId);
    if (!prior) return;
    if (prior.fingerprint !== fingerprint) {
      throw new Error("Dispatch request ID already used with different inputs");
    }
    if (prior.state !== "attached" || !prior.threadId) {
      throw new Error(`Dispatch ${requestId} is ${prior.state}. Inspect dispatch-status before taking further action.`);
    }
    return prior.threadId;
  }

  const claim = db.transaction((requestId: string, taskId: string, fingerprint: string) => {
    const existing = replay(requestId, fingerprint);
    if (existing) return existing;
    if (db.prepare<[string], { full: number }>(
      "SELECT 1 AS full FROM task_dispatch_receipts WHERE task_id = ? LIMIT 1 OFFSET 1023",
    ).get(taskId)) {
      throw new Error("Dispatch receipt limit reached for this task");
    }
    db.prepare<[string, string, string, string]>(
      "INSERT INTO task_dispatch_receipts (request_id,task_id,fingerprint,state,created_at) VALUES (?,?,?,'pending',?)",
    ).run(requestId, taskId, fingerprint, new Date().toISOString());
  });

  return {
    replay,
    claim,
    status(taskId: string, requestId: string) {
      const row = lookup.get(requestId);
      if (!row || row.taskId !== taskId) throw new Error("Dispatch request not found on this task");
      return { requestId, state: row.state, threadId: row.threadId, createdAt: row.createdAt };
    },
    finish(requestId: string, taskId: string, state: "unknown" | "attached", threadId: string | null) {
      db.prepare<[string, string | null, string, string]>(
        "UPDATE task_dispatch_receipts SET state = ?, thread_id = ? WHERE request_id = ? AND task_id = ? AND state = 'pending'",
      ).run(state, threadId, requestId, taskId);
    },
    delivery(commentId: string, threadId: string | null, state: NonNullable<Comment["deliveryState"]>) {
      db.prepare<[string, string | null, number, string]>(
        "UPDATE comments SET delivery_state = ?, delivery_thread_id = ?, notified_count = ? WHERE id = ?",
      ).run(state, threadId, state === "accepted" ? 1 : 0, commentId);
    },
  };
}
