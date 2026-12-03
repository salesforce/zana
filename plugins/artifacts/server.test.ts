import { afterEach, expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import type { PluginDatabase } from '@zana-ai/zcc-plugin-sdk';
import { createSqliteDatabase } from '../../packages/db/src/sqlite.js';
import register from './server.js';

const hosts: ReturnType<typeof createFakePluginHost>[] = [];
const databases: ReturnType<typeof createSqliteDatabase>[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.harness.dispose()));
  for (const db of databases.splice(0)) db.close();
});

function newDatabase(): PluginDatabase {
  const db = createSqliteDatabase(':memory:');
  databases.push(db);
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE migration_count (applied INTEGER NOT NULL); INSERT INTO migration_count VALUES (0)');
  return {
    runScript: sql => { db.exec(sql); },
    prepare: sql => db.prepare(sql),
    transaction: fn => db.transaction(fn)(),
    migrate: statements => db.transaction(() => {
      const { applied } = db.prepare('SELECT applied FROM migration_count').get() as { applied: number };
      for (const sql of statements.slice(applied)) db.exec(sql);
      db.prepare('UPDATE migration_count SET applied = ?').run(statements.length);
    })()
  };
}

function setup(database = newDatabase()) {
  const readProject = vi.fn(async () => ({ path: 'report.html', sizeBytes: 4, contentEncoding: 'base64' as const, content: Buffer.from('demo').toString('base64'), sha256: 'digest' }));
  const host = createFakePluginHost({
    pluginId: 'artifacts',
    listProjects: async () => ['a', 'b'].map(id => ({ id, name: id })),
    database
  });
  hosts.push(host);
  host.harness.sdk.stub('files.readProject', readProject);
  register(host.bb);
  return { ...host, database, readProject };
}

it('keeps project artifacts isolated and saves immutable, revision-fenced snapshots', async () => {
  const { harness } = setup();
  const initial = await harness.callRpc('import', { projectId: 'a', fileName: 'report.htm', content: 'v1' }) as { id: string };
  const input = { projectId: 'a', fileName: 'report.html', content: 'v2', revision: { id: initial.id, expectedVersion: 1 } };
  const revision = await harness.callRpc('import', input);
  expect(revision).toMatchObject({ latestVersion: 2, title: 'report' });
  expect(await harness.callRpc('import', input)).toEqual(revision);
  expect(await harness.callRpc('read', { projectId: 'a', id: initial.id, version: 1 })).toMatchObject({ content: 'v1' });
  expect(await harness.callRpc('read', { projectId: 'a', id: initial.id })).toMatchObject({ content: 'v2' });
  expect(await harness.callRpc('list', { projectId: 'b' })).toEqual([]);
  await expect(harness.callRpc('read', { projectId: 'b', id: initial.id })).rejects.toThrow('not found');
  await expect(harness.callRpc('read', { projectId: 'a', id: initial.id, version: 50 })).rejects.toThrow('version not found');
  await expect(harness.callRpc('import', { ...input, content: 'stale' })).rejects.toThrow('newer revision');
  await expect(harness.callRpc('import', { ...input, fileName: 'report.md' })).rejects.toThrow('original format');
  await expect(harness.callRpc('list', { projectId: 'unknown' })).rejects.toThrow('Project not found');
  await expect(harness.callRpc('import', { ...input, fileName: 'report.exe' })).rejects.toThrow('HTML or Markdown');
  await expect(harness.callRpc('import', { ...input, content: 'é'.repeat(600_000) })).rejects.toThrow('1 MiB');
});

it('copies through the confined file SDK and uses the authoritative tool project and thread', async () => {
  const { harness, readProject } = setup();
  const scope = { kind: 'thread-storage', projectId: 'a', threadId: 'thread-a', environmentId: null };
  await expect(harness.callRpc('saveFile', { path: 'report.html', source: scope })).resolves.toMatchObject({ latestVersion: 1 });
  expect(readProject).toHaveBeenLastCalledWith({ path: 'report.html', source: scope });
  const ctx = { projectId: 'b', threadId: 'thread-b' };
  await harness.callAgentTool('artifacts', { action: 'save_file', path: 'report.html', source: 'thread-storage' }, ctx);
  expect(readProject).toHaveBeenLastCalledWith({ path: 'report.html', source: { ...scope, ...ctx } });
  const [saved] = await harness.callRpc('list', { projectId: 'b' }) as Array<{ id: string }>;
  await harness.callAgentTool('artifacts', { action: 'revise', id: saved.id, expectedVersion: 1, format: 'html', content: 'next' }, ctx);
  expect(await harness.callRpc('read', { projectId: 'b', id: saved.id })).toMatchObject({ content: 'next' });
  await harness.callAgentTool('artifacts', { action: 'save', title: 'Notes', format: 'md', content: '# notes' }, ctx);
  expect(await harness.callRpc('list', { projectId: 'b' })).toHaveLength(2);
  readProject.mockResolvedValueOnce({ path: 'report.html', sizeBytes: 1, contentEncoding: 'base64', content: '/w==', sha256: 'digest' });
  await expect(harness.callRpc('saveFile', { path: 'report.html', source: scope })).rejects.toThrow();
});

it('retains prior versions across a plugin reload and enforces the version cap', async () => {
  const { harness, database } = setup();
  const doc = await harness.callRpc('import', { projectId: 'a', fileName: 'report.html', content: 'version 1' }) as { id: string };
  for (let version = 1; version < 50; version++) {
    await harness.callRpc('import', { projectId: 'a', fileName: 'report.html', content: 'version ' + (version + 1), revision: { id: doc.id, expectedVersion: version } });
  }
  await expect(harness.callRpc('import', { projectId: 'a', fileName: 'report.html', content: 'version 51', revision: { id: doc.id, expectedVersion: 50 } })).rejects.toThrow('50-version');
  await harness.dispose();
  const reloaded = setup(database);
  expect(await reloaded.harness.callRpc('read', { projectId: 'a', id: doc.id, version: 1 })).toMatchObject({ content: 'version 1', latestVersion: 50 });
});
