import {
  countDeferredThreadMessages,
  getConversationThread,
  SERVER_PLACEMENT_HOST_ID,
  type ConversationThreadRow,
} from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import { getThreadProvider } from '../threads/thread-provider-catalog.js';
import { readLastThreadExecution } from '../threads/thread-last-execution.js';
type Usage = {
  last: { inputTokens: number; cachedInputTokens: number };
  modelContextWindow: number | null;
};
const minute = 60000;
export class IdleCompaction {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private closed = false;
  constructor(
    private readonly ctx: ProductHttpContext,
    private readonly compact: (id: string, eligible: () => boolean) => Promise<unknown>,
  ) {}
  start() {
    if (this.timer || this.closed) return;
    this.timer = setInterval(() => void this.check().catch(() => {}), minute);
    this.timer.unref();
  }
  close() {
    this.closed = true;
    clearInterval(this.timer);
  }
  private settings(thread: ConversationThreadRow) {
    const provider = getThreadProvider(thread.providerId);
    if (provider?.placement !== 'server') return;
    const settings = this.ctx.plugins?.getSettings?.(provider.pluginId)?.values;
    if (settings?.idleCompact !== true) return;
    const requested = settings.idleTokens;
    return typeof requested === 'number' && Number.isSafeInteger(requested) && requested >= 5000
      ? requested
      : 250000;
  }
  observe(
    thread: ConversationThreadRow,
    usage: Usage | undefined,
    sequence: number,
    model: string | undefined,
    now = Date.now(),
  ) {
    const threshold = this.settings(thread);
    if (
      this.closed ||
      !threshold ||
      !thread.providerThreadId ||
      !model?.startsWith('anthropic/') ||
      !usage?.modelContextWindow ||
      usage.last.cachedInputTokens <= 0 ||
      usage.last.inputTokens < Math.min(threshold, Math.floor(0.7 * usage.modelContextWindow))
    )
      return;
    this.ctx.db.sqlite
      .prepare(
        `INSERT INTO server_idle_compaction(thread_id,identity,model,sequence,due,expires,input_tokens,state)
  VALUES(?,?,?,?,?,?,?,'waiting') ON CONFLICT(thread_id) DO UPDATE SET identity=excluded.identity,model=excluded.model,sequence=excluded.sequence,due=excluded.due,expires=excluded.expires,input_tokens=excluded.input_tokens,state='waiting' WHERE excluded.sequence>server_idle_compaction.sequence`,
      )
      .run(
        thread.id,
        thread.providerThreadId,
        model,
        sequence,
        now + 10 * minute,
        now + 50 * minute,
        usage.last.inputTokens,
      );
    this.start();
  }
  async check(now = Date.now()) {
    const startedAt = Date.now();
    if (this.closed || this.running) return;
    this.running = true;
    try {
      const db = this.ctx.db.sqlite;
      const rows = db
        .prepare(
          "SELECT * FROM server_idle_compaction WHERE state='waiting' AND due<=? ORDER BY due LIMIT 8",
        )
        .all(now) as {
        thread_id: string;
        identity: string;
        model: string;
        sequence: number;
        expires: number;
      }[];
      for (const row of rows) {
        if (this.closed) break;
        const id = row.thread_id;
        const update = (state: string, due = now) =>
          db
            .prepare(
              "UPDATE server_idle_compaction SET state=?,due=? WHERE thread_id=? AND sequence=? AND state='waiting'",
            )
            .run(state, due, id, row.sequence).changes;
        const thread = getConversationThread(this.ctx.db, id);
        if (
          !thread ||
          thread.visibility !== 'visible' ||
          thread.archivedAt !== null ||
          thread.hostId !== SERVER_PLACEMENT_HOST_ID ||
          thread.providerThreadId !== row.identity ||
          !this.settings(thread) ||
          now >= row.expires
        ) {
          update('skipped');
          continue;
        }
        const latest = db
          .prepare('SELECT max(sequence) AS seq FROM thread_events WHERE thread_id=?')
          .get(id) as { seq: number };
        if (latest.seq !== row.sequence || readLastThreadExecution(this.ctx, id).model !== row.model) {
          update('superseded');
          continue;
        }
        if (
          thread.status !== 'idle' ||
          countDeferredThreadMessages(this.ctx.db, id) ||
          this.ctx.pendingInteractions.hasPendingThreadInteraction(id) ||
          db.prepare('SELECT 1 FROM thread_open_sessions WHERE thread_id=?').get(id)
        ) {
          update('waiting', now + 2 * minute);
          continue;
        }
        // Claim before dispatch. An interrupted attempt is never automatically replayed.
        if (!update('claimed')) continue;
        let state = 'unconfirmed';
        try {
          // The send lease and admission can both wait. Recheck immediately
          // before recording the request so a stale summary cannot be queued.
          await this.compact(id, () => {
            if (this.closed || now + Math.max(0, Date.now() - startedAt) >= row.expires) return false;
            const live = getConversationThread(this.ctx.db, id);
            if (
              !live ||
              live.providerThreadId !== row.identity ||
              live.hostId !== SERVER_PLACEMENT_HOST_ID ||
              live.providerId !== thread.providerId ||
              live.projectId !== thread.projectId ||
              live.status !== 'idle' ||
              live.archivedAt !== null ||
              live.visibility !== 'visible' ||
              !this.settings(live) ||
              countDeferredThreadMessages(this.ctx.db, id) ||
              this.ctx.pendingInteractions.hasPendingThreadInteraction(id)
            )
              return false;
            return !!db
              .prepare(
                `SELECT 1 FROM server_idle_compaction s
              WHERE s.thread_id=? AND s.sequence=? AND s.state='claimed'
              AND s.sequence=(SELECT max(sequence) FROM thread_events WHERE thread_id=s.thread_id)
              AND NOT EXISTS (SELECT 1 FROM thread_open_sessions WHERE thread_id=s.thread_id)`,
              )
              .get(id, row.sequence);
          });
          state = 'submitted';
        } catch {
          /* preserve the original conversation */
        }
        if (!this.closed)
          db.prepare(
            "UPDATE server_idle_compaction SET state=? WHERE thread_id=? AND sequence=? AND state='claimed'",
          ).run(state, id, row.sequence);
      }
    } finally {
      this.running = false;
    }
  }
}
