import { setTimeout as delay } from 'node:timers/promises';
import type { createSqliteDatabase } from '../../packages/db/src/sqlite.js';
import { AdmissionRefused, digest } from './contracts.js';

type Database = ReturnType<typeof createSqliteDatabase>;
type Sample = { version: number; run?: string; phase?: string; summary?: string; previews?: string[] };
type Entry = { seq: number; body: string };

export class WatchBusy extends AdmissionRefused {}

export class TeamStream {
  private readonly watching = new Set<string>();

  constructor(private readonly db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS work_stream(room TEXT,seq INTEGER,body TEXT,PRIMARY KEY(room,seq));
      CREATE TABLE IF NOT EXISTS work_cursor(room TEXT PRIMARY KEY,version INTEGER,seq INTEGER,fingerprint TEXT)`);
  }

  private page(room: string, cursor: number, sample: Sample) {
    return this.db.transaction(() => {
      const previous = this.db.prepare('SELECT version,seq,fingerprint FROM work_cursor WHERE room=?').get(room) as
        { version: number; seq: number; fingerprint: string } | undefined;
      let seq = previous?.seq ?? 0;
      if (cursor > seq) throw new AdmissionRefused();
      const insert = this.db.prepare('INSERT INTO work_stream VALUES(?,?,?)');
      const version = previous?.version ?? 0;
      const actions = this.db.prepare(`SELECT seq AS version,actor,action,at,text,recipient,run FROM work_events
        WHERE room=? AND seq>? AND seq<=? ORDER BY seq LIMIT 8`).all(room, version, sample.version) as { version: number }[];
      for (const action of actions) insert.run(room, ++seq, JSON.stringify(action));
      const through = actions.at(-1)?.version ?? version;
      let fingerprint = previous?.fingerprint ?? '';
      if (through === sample.version && sample.run) {
        const { run, phase, summary, previews } = sample;
        const state = { run, phase, summary, previews };
        if (digest(state) !== fingerprint) {
          fingerprint = digest(state);
          insert.run(room, ++seq, JSON.stringify({ ...state, action: 'progress', at: Date.now() }));
        }
      }
      if (seq !== previous?.seq) {
        this.db.prepare('INSERT OR REPLACE INTO work_cursor VALUES(?,?,?,?)').run(room, through, seq, fingerprint);
        this.db.prepare('DELETE FROM work_stream WHERE room=? AND seq<=?').run(room, seq - 256);
      }
      const entries = this.db.prepare('SELECT seq,body FROM work_stream WHERE room=? AND seq>? ORDER BY seq LIMIT 6').all(room, cursor) as Entry[];
      const next = entries.at(-1)?.seq ?? cursor;
      return { cursor: next, hasMore: next < seq || through < sample.version, gap: !!entries.length && entries[0].seq !== cursor + 1,
        events: entries.map(row => ({ ...JSON.parse(row.body), seq: row.seq })) };
    })();
  }

  async watch(room: string, grant: string, cursor: number, sample: () => Promise<Sample>, signal?: AbortSignal) {
    const key = `${room}:${grant}`;
    if (this.watching.has(key) || this.watching.size >= 64) throw new WatchBusy();
    this.watching.add(key);
    try {
      const deadline = Date.now() + 8000;
      for (;;) {
        signal?.throwIfAborted();
        const current = await sample();
        const page = this.page(room, cursor, current);
        if (page.events.length || Date.now() >= deadline) return { ...page, id: room, version: current.version, run: current.run, phase: current.phase };
        await delay(1000, undefined, { signal });
      }
    } finally { this.watching.delete(key); }
  }
}
