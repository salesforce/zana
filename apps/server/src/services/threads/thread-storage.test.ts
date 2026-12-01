import { mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@zana-ai/zcc-db', () => ({
  getConversationThread: vi.fn()
}));

import { getConversationThread } from '@zana-ai/zcc-db';
import { listThreadStorageFiles, readThreadStorageFile, threadStorageRoot } from './thread-storage.js';
import { ThreadCreateError } from '../../http/thread-create.js';
import { ProjectFsError } from '../../http/project-fs-via-host.js';
import type { ProductHttpContext } from '../../http/product-context.js';

describe('thread storage', () => {
  it.skipIf(process.platform === 'win32')('keeps the thread root and file contents confined to their owning storage', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-storage-boundary-'));
    try {
      vi.mocked(getConversationThread).mockReturnValue({ id: 'owned' } as never);
      const ctx = { dataDir, db: {} } as unknown as ProductHttpContext;
      const root = threadStorageRoot(dataDir, 'owned');
      const sibling = threadStorageRoot(dataDir, 'sibling');
      mkdirSync(sibling, { recursive: true });
      writeFileSync(join(sibling, 'report.md'), 'Other conversation');
      symlinkSync(sibling, root, 'dir');
      await expect(listThreadStorageFiles(ctx, 'owned')).rejects.toMatchObject({ status: 403 });
      await expect(readThreadStorageFile(ctx, 'owned', 'report.md')).rejects.toMatchObject({ status: 404 });
      rmSync(root);
      mkdirSync(root);
      symlinkSync(join(sibling, 'report.md'), join(root, 'report.md'));
      expect((await listThreadStorageFiles(ctx, 'owned')).files).toEqual([]);
      await expect(readThreadStorageFile(ctx, 'owned', 'report.md')).rejects.toMatchObject({ status: 404 });
      await expect(listThreadStorageFiles(ctx, '..')).rejects.toMatchObject({ status: 400 });
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });
  it('reports truncation only when more files are left to list', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-storage-cap-'));
    try {
      vi.mocked(getConversationThread).mockReturnValue({ id: 'owned' } as never);
      const ctx = { dataDir, db: {} } as unknown as ProductHttpContext;
      const root = threadStorageRoot(dataDir, 'owned');
      mkdirSync(root, { recursive: true });
      for (let index = 0; index < 500; index++) writeFileSync(join(root, String(index)), '');
      expect((await listThreadStorageFiles(ctx, 'owned')).truncated).toBe(false);
      writeFileSync(join(root, 'another'), '');
      const result = await listThreadStorageFiles(ctx, 'owned');
      expect(result.truncated).toBe(true);
      expect(result.files).toHaveLength(500);
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });
  it('lists confined files and reads content', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-storage-'));
    vi.mocked(getConversationThread).mockReturnValue({ id: 'thr_storage' } as never);
    const ctx = { dataDir, db: {} } as unknown as ProductHttpContext;
    const root = threadStorageRoot(dataDir, 'thr_storage');
    mkdirSync(join(root, 'notes'), { recursive: true });
    writeFileSync(join(root, 'notes', 'a.md'), '# hello');
    const listed = await listThreadStorageFiles(ctx, 'thr_storage');
    expect(listed.files).toEqual([{ path: 'notes/a.md', name: 'a.md' }]);
    const file = await readThreadStorageFile(ctx, 'thr_storage', 'notes/a.md');
    expect(file.content).toContain('hello');
    expect(file.encoding).toBe('utf8');
  });

  it('reads a confined image as base64', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-storage-img-'));
    vi.mocked(getConversationThread).mockReturnValue({ id: 'thr_storage' } as never);
    const ctx = { dataDir, db: {} } as unknown as ProductHttpContext;
    const root = threadStorageRoot(dataDir, 'thr_storage');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const file = await readThreadStorageFile(ctx, 'thr_storage', 'shot.png');
    expect(file.encoding).toBe('base64');
    expect(file.contentType).toBe('image/png');
    expect(Buffer.from(file.content, 'base64')).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it('preserves PDF bytes and bounds the read', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-storage-pdf-'));
    try {
      vi.mocked(getConversationThread).mockReturnValue({ id: 'thr_storage' } as never);
      const ctx = { dataDir, db: {} } as unknown as ProductHttpContext;
      const root = threadStorageRoot(dataDir, 'thr_storage');
      mkdirSync(root, { recursive: true });
      const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([255, 128, 0])]);
      writeFileSync(join(root, 'report.PDF'), bytes);
      const file = await readThreadStorageFile(ctx, 'thr_storage', 'report.PDF');
      expect(file).toMatchObject({ encoding: 'base64', contentType: 'application/pdf' });
      expect(Buffer.from(file.content, 'base64')).toEqual(bytes);
      writeFileSync(join(root, 'report.PDF'), Buffer.alloc(2_000_001));
      await expect(readThreadStorageFile(ctx, 'thr_storage', 'report.PDF')).rejects.toMatchObject({ status: 413 });
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  it('rejects missing threads and path escapes', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-storage-'));
    vi.mocked(getConversationThread).mockReturnValueOnce(null);
    const ctx = { dataDir, db: {} } as unknown as ProductHttpContext;
    await expect(listThreadStorageFiles(ctx, 'missing')).rejects.toBeInstanceOf(ThreadCreateError);
    vi.mocked(getConversationThread).mockReturnValueOnce(null);
    await expect(readThreadStorageFile(ctx, 'missing', 'report.pdf')).rejects.toBeInstanceOf(ThreadCreateError);
    vi.mocked(getConversationThread).mockReturnValue({ id: 'thr_storage' } as never);
    await expect(readThreadStorageFile(ctx, 'thr_storage', '../secret')).rejects.toBeInstanceOf(ProjectFsError);
  });

  it('reports missing files and directories as unavailable', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-storage-missing-'));
    try {
      vi.mocked(getConversationThread).mockReturnValue({ id: 'thr_storage' } as never);
      const ctx = { dataDir, db: {} } as unknown as ProductHttpContext;
      const root = threadStorageRoot(dataDir, 'thr_storage');
      mkdirSync(join(root, 'directory.pdf'), { recursive: true });
      for (const path of ['directory.pdf', 'missing.pdf']) {
        await expect(readThreadStorageFile(ctx, 'thr_storage', path)).rejects.toMatchObject({ status: 404 });
      }
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });
});
