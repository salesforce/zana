import { createHash } from 'node:crypto';
import type { PluginDatabase } from '@zana-ai/zcc-plugin-sdk/server';
import { BotValidationError } from './model.js';
import type { ChannelSubmission } from './channel-submission.js';

export const CHANNEL_PAGE_SIZE = 30;
export const MAX_CHANNEL_POSTS_PER_BOT = 1_000;

export interface ChannelPost {
  id: string;
  text: string;
  author: 'user' | 'bot';
  createdAt: number;
  source?: 'routine' | 'webhook';
  sourceLabel?: string;
  threadId?: string;
}

export interface StoredChannelPost extends Omit<ChannelPost, 'threadId' | 'source' | 'sourceLabel'> {
  sequence: number;
  botInstanceId: string;
  threadId: string | null;
  source: ChannelPost['source'] | null;
  sourceLabel: string | null;
  startState: 'pending' | 'dispatching' | 'started';
}

export function channelPostView(row: StoredChannelPost): ChannelPost {
  const { id, text, author, createdAt, source, sourceLabel, threadId } = row;
  return { id, text, author, createdAt, ...(source && { source }), ...(sourceLabel && { sourceLabel }), ...(threadId && { threadId }) };
}

/** Thread transcripts use Zana's conversation store. This index owns only channel roots and their links. */
export class BotChannelStore {
  constructor(private readonly db: PluginDatabase) {
    db.migrate([
      `CREATE TABLE IF NOT EXISTS bot_channel_posts (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        botInstanceId TEXT NOT NULL,
        id TEXT NOT NULL,
        text TEXT NOT NULL,
        author TEXT NOT NULL CHECK (author IN ('user', 'bot')),
        createdAt INTEGER NOT NULL,
        source TEXT CHECK (source IN ('routine', 'webhook')),
        sourceLabel TEXT,
        threadId TEXT UNIQUE,
        startState TEXT NOT NULL CHECK (startState IN ('pending', 'dispatching', 'started')),
        UNIQUE (botInstanceId, id)
      )`,
      'CREATE INDEX IF NOT EXISTS bot_channel_posts_feed ON bot_channel_posts (botInstanceId, sequence DESC)',
      'CREATE TABLE IF NOT EXISTS bot_channel_trimmed (botInstanceId TEXT PRIMARY KEY)',
      `CREATE TABLE IF NOT EXISTS bot_channel_submissions (
        sequence INTEGER PRIMARY KEY REFERENCES bot_channel_posts(sequence) ON DELETE CASCADE,
        digest TEXT NOT NULL,
        payload TEXT
      )`
    ]);
  }

  list(botInstanceId: string, before?: string): { posts: ChannelPost[]; nextCursor?: string; olderPostsRemoved?: true } {
    const cursor = before === undefined ? Number.MAX_SAFE_INTEGER : Number(before);
    if (before !== undefined && (!/^\d{1,16}$/.test(before) || !Number.isSafeInteger(cursor) || cursor < 1)) {
      throw new BotValidationError('Invalid channel cursor.');
    }
    const rows = this.db.prepare(
      'SELECT * FROM bot_channel_posts WHERE botInstanceId = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?'
    ).all(botInstanceId, cursor, CHANNEL_PAGE_SIZE + 1) as StoredChannelPost[];
    const page = rows.slice(0, CHANNEL_PAGE_SIZE);
    return {
      posts: page.map(channelPostView),
      ...(this.db.prepare('SELECT 1 FROM bot_channel_trimmed WHERE botInstanceId = ?').get(botInstanceId)
        ? { olderPostsRemoved: true }
        : {}),
      ...(rows.length > CHANNEL_PAGE_SIZE && { nextCursor: String(page[page.length - 1].sequence) })
    };
  }

  find(botInstanceId: string, id: string): StoredChannelPost | undefined {
    return this.db.prepare('SELECT * FROM bot_channel_posts WHERE botInstanceId = ? AND id = ?')
      .get(botInstanceId, id) as StoredChannelPost | undefined;
  }

  byThread(threadId: string): StoredChannelPost | undefined {
    return this.db.prepare('SELECT * FROM bot_channel_posts WHERE threadId = ?').get(threadId) as StoredChannelPost | undefined;
  }

  add(botInstanceId: string, post: ChannelPost, submission?: ChannelSubmission): StoredChannelPost {
    const payload = submission === undefined ? undefined : JSON.stringify(submission);
    const digest = payload === undefined ? undefined : createHash('sha256').update(payload).digest('hex');
    return this.db.transaction(() => {
      const prior = this.find(botInstanceId, post.id);
      if (prior) {
        const priorSubmission = this.db.prepare('SELECT digest FROM bot_channel_submissions WHERE sequence = ?')
          .get(prior.sequence) as { digest: string } | undefined;
        if (prior.text !== post.text || prior.author !== post.author || (prior.source ?? undefined) !== post.source || priorSubmission?.digest !== digest) {
          throw new BotValidationError('That post ID already belongs to a different message.');
        }
        return prior;
      }
      this.db.prepare(`INSERT INTO bot_channel_posts (botInstanceId, id, text, author, createdAt, source, sourceLabel, startState)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
        botInstanceId, post.id, post.text, post.author, post.createdAt, post.source ?? null, post.sourceLabel ?? null,
        post.author === 'user' ? 'pending' : 'started'
      );
      // Prefer retaining linked discussions. The native conversation behind an
      // expired feed entry stays available from Zana's conversation history.
      const { changes } = this.db.prepare(`DELETE FROM bot_channel_posts WHERE botInstanceId = ? AND sequence IN (
        SELECT sequence FROM bot_channel_posts WHERE botInstanceId = ?
        ORDER BY CASE WHEN id = ? THEN 0 WHEN threadId IS NOT NULL OR author = 'user' THEN 1 ELSE 2 END, sequence DESC
        LIMIT -1 OFFSET ?
      )`).run(botInstanceId, botInstanceId, post.id, MAX_CHANNEL_POSTS_PER_BOT);
      if (changes > 0) this.db.prepare('INSERT OR IGNORE INTO bot_channel_trimmed (botInstanceId) VALUES (?)').run(botInstanceId);
      const stored = this.find(botInstanceId, post.id)!;
      if (digest) this.db.prepare('INSERT INTO bot_channel_submissions (sequence, digest, payload) VALUES (?, ?, ?)')
        .run(stored.sequence, digest, payload);
      return stored;
    });
  }

  pendingSubmission(post: StoredChannelPost): ChannelSubmission | undefined {
    const row = this.db.prepare('SELECT payload FROM bot_channel_submissions WHERE sequence = ?')
      .get(post.sequence) as { payload: string | null } | undefined;
    if (!row) return undefined;
    if (row.payload === null) throw new BotValidationError('The saved channel submission is no longer pending.');
    return JSON.parse(row.payload) as ChannelSubmission;
  }

  bind(post: StoredChannelPost, threadId: string): void {
    this.db.prepare('UPDATE bot_channel_posts SET threadId = ? WHERE sequence = ?').run(threadId, post.sequence);
  }

  start(post: StoredChannelPost, state: 'dispatching' | 'started'): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE bot_channel_posts SET startState = ? WHERE sequence = ?').run(state, post.sequence);
      if (state === 'started') this.db.prepare('UPDATE bot_channel_submissions SET payload = NULL WHERE sequence = ?').run(post.sequence);
    });
  }

  unlink(threadId: string): void {
    this.db.prepare('UPDATE bot_channel_posts SET threadId = NULL WHERE threadId = ?').run(threadId);
  }

  remove(botInstanceId: string): string[] {
    return this.db.transaction(() => {
      const threads = this.db.prepare('SELECT threadId FROM bot_channel_posts WHERE botInstanceId = ? AND threadId IS NOT NULL')
        .all(botInstanceId) as { threadId: string }[];
      this.db.prepare('DELETE FROM bot_channel_posts WHERE botInstanceId = ?').run(botInstanceId);
      this.db.prepare('DELETE FROM bot_channel_trimmed WHERE botInstanceId = ?').run(botInstanceId);
      return threads.map(row => row.threadId);
    });
  }
}
