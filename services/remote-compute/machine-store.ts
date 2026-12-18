import { z } from 'zod';
import type { createSqliteDatabase } from '../../packages/db/src/sqlite.js';
import { machineReference } from './contracts.js';

const checkpoint = z.strictObject({
  id: z.uuid(), owner: z.string().regex(/^[a-f0-9]{64}$/), generation: z.number().int().nonnegative(),
  phase: z.enum(['allocating', 'installing', 'ready', 'quiescing', 'saved', 'pruning', 'paused', 'discarding', 'retiring', 'deleting']),
  resource: machineReference.optional(), expires: z.number().int().positive(),
  superseded: machineReference.optional(),
  snapshot: z.strictObject({ image: machineReference, expires: z.number().int().positive() }).optional(),
  project: z.strictObject({ host: z.uuid(), project: z.uuid(), cwd: z.string().startsWith('/').max(4096) }).optional()
});

export type MachineCheckpoint = z.infer<typeof checkpoint>;

export class MachineStore {
  constructor(private readonly db: ReturnType<typeof createSqliteDatabase>) {}

  get(id: string, owner: string) {
    const body = this.db.prepare('SELECT body FROM machine_checkpoints WHERE id=?').pluck().get(z.uuid().parse(id));
    if (body === undefined) return;
    const row = checkpoint.parse(JSON.parse(String(body)));
    if (row.owner !== owner || row.id !== id) throw new Error('Machine ownership mismatch');
    return row;
  }

  save(input: MachineCheckpoint) {
    const row = checkpoint.parse(input);
    if (!this.get(row.id, row.owner) && Number(this.db.prepare('SELECT count(*) FROM machine_checkpoints').pluck().get()) >= 256) {
      throw new Error('Retire an existing machine first');
    }
    this.db.prepare('INSERT INTO machine_checkpoints VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(row.id, JSON.stringify(row));
    return row;
  }

  remove(row: MachineCheckpoint) {
    if (this.get(row.id, row.owner)) this.db.prepare('DELETE FROM machine_checkpoints WHERE id=?').run(row.id);
  }
}
