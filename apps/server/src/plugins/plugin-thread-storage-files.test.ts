import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConversationThread, openDatabase, upsertHost } from '@zana-ai/zcc-db';
import { expect, it, vi } from 'vitest';
import { pluginThreadStorageFiles } from './plugin-thread-storage-files.js';
import type { ProductHttpContext } from '../http/product-context.js';

it('lists owned output paths and opens only a currently listed file in its producing thread', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'plugin-files-'));
  const db = openDatabase(join(dataDir, 'test.sqlite'));
  try {
    const host = upsertHost(db, { name: 'local', hostKeyHash: 'h'.repeat(64) });
    const make = (originPluginId: string) => createConversationThread(db, { projectId: 'p', hostId: host.id, providerId: 'codex', originPluginId }).id;
    const mine = make('producer'), other = make('another');
    const emit = vi.fn(), size = vi.fn(() => 1), live = vi.fn();
    const ctx = { db, dataDir, hub: { emit, size } } as unknown as ProductHttpContext;
    const api = pluginThreadStorageFiles(ctx, 'producer', live);
    const sub = join(dataDir, 'thread-storage', mine, 'reports');
    await mkdir(sub, { recursive: true });
    await writeFile(join(sub, 'summary.md'), 'Results.');
    await expect(api.list({ threadId: mine })).resolves.toEqual({ files: [{ name: 'summary.md', path: 'reports/summary.md' }], truncated: false });
    await api.open({ threadId: mine, path: 'reports/summary.md' });
    expect(emit).toHaveBeenCalledWith('threads:open', expect.objectContaining({ threadId: mine, file: { source: 'thread-storage', path: 'reports/summary.md', lineNumber: null } }));
    for (const threadId of [other, 'missing']) await expect(api.list({ threadId })).rejects.toThrow('owned by this plugin');
    await expect(api.open({ threadId: other, path: 'report.md' })).rejects.toThrow('owned by this plugin');
    await expect(api.open({ threadId: mine, path: '../absent' })).rejects.toThrow('Invalid file path');
    await expect(api.open({ threadId: mine, path: 'missing.md' })).rejects.toThrow('no longer available');
    size.mockReturnValue(0);
    await expect(api.open({ threadId: mine, path: 'reports/summary.md' })).rejects.toThrow('Open Zana');
    live.mockImplementation(() => { throw new Error('Plugin unloaded'); });
    await expect(api.list({ threadId: mine })).rejects.toThrow('Plugin unloaded');
  } finally { db.close(); await rm(dataDir, { recursive: true, force: true }); }
});
