import { createSqliteDatabase } from '@zana-ai/zcc-db';
import type { PluginDatabase } from '@zana-ai/zcc-plugin-sdk/server';

/** In-memory SQLite with the same storage contract as the plugin runtime. */
export function channelTestDatabase(): PluginDatabase {
  const db = createSqliteDatabase(':memory:');
  return {
    runScript: sql => { db.exec(sql); },
    prepare: sql => db.prepare(sql),
    migrate: statements => { for (const statement of statements) db.exec(statement); },
    transaction: fn => db.transaction(fn)()
  };
}
