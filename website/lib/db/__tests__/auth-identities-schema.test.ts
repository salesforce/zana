import { getTableConfig as postgresTable } from 'drizzle-orm/pg-core';
import { getTableConfig as sqliteTable } from 'drizzle-orm/sqlite-core';
import { expect, it } from 'vitest';
import * as postgres from '../schema.pg';
import * as sqlite from '../schema.sqlite';

it('enforces a unique identity per provider and cascades account deletion on both databases', () => {
  for (const [schema, table] of [
    [postgres, postgresTable(postgres.authIdentities)],
    [sqlite, sqliteTable(sqlite.authIdentities)]
  ] as const) {
    expect(table.primaryKeys[0].columns.map(column => column.name)).toEqual(['issuer', 'subject']);
    expect(table.indexes[0].config).toMatchObject({ name: 'auth_identities_issuer_user', unique: true });
    expect(table.foreignKeys[0].onDelete).toBe('cascade');
    const reference = table.foreignKeys[0].reference();
    expect(reference.columns.map(column => column.name)).toEqual(['user_id']);
    expect(reference.foreignTable).toBe(schema.users);
    expect(reference.foreignColumns[0]).toBe(schema.users.id);
    expect(schema.users.githubLogin.notNull).toBe(false);
  }
});

it('links connector grants to the owning Zana user in each database', () => {
  const configs = [postgresTable(postgres.googleCalendarConnections), sqliteTable(sqlite.googleCalendarConnections)];
  for (const table of configs) {
    expect(table.foreignKeys[0].onDelete).toBe('cascade');
    const reference = table.foreignKeys[0].reference();
    expect(reference.columns.map(column=>column.name)).toEqual(['user_id']);
    expect(reference.foreignColumns.map(column=>column.name)).toEqual(['id']);
  }
});
