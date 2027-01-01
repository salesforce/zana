import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { transferAttachment } from './harness-transfer.js';
it.skipIf(process.platform === 'win32')(
  'publishes verified bytes only at commit, handles empty data, cancellation and collisions',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'zh-attachment-')));
    try {
      const data = Buffer.from([0, 1, 2, 255]);
      const cmd = {
        type: 'host.harness_transfer',
        transferId: randomUUID(),
        root,
        path: 'photo.bin',
        bytes: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      };
      const start = { ...cmd, operation: 'append', offset: 0, chunk: data.toString('base64') };
      const finish = { ...cmd, operation: 'commit', offset: data.length, chunk: '' };
      expect(await transferAttachment(start)).toEqual({ bytes: 4, complete: false });
      expect(await readdir(root)).toEqual([]);
      await expect(transferAttachment({ ...finish, path: 'other.bin' })).rejects.toThrow();
      await transferAttachment(finish);
      expect(await readFile(join(root, cmd.path))).toEqual(data);
      await expect(transferAttachment(finish)).rejects.toThrow();
      await transferAttachment(start);
      await expect(transferAttachment(finish)).rejects.toThrow();
      await transferAttachment(start);
      await transferAttachment({ ...finish, operation: 'cancel' });
      await expect(transferAttachment(finish)).rejects.toThrow();
      await transferAttachment({ ...start, chunk: Buffer.from('fail').toString('base64') });
      await expect(transferAttachment(finish)).rejects.toThrow();
      for (const input of [
        { path: '../file.txt' },
        { path: '.env' },
        { chunk: '?not-valid?' },
        { offset: 4 },
        { bytes: 9999999 },
      ])
        await expect(transferAttachment({ ...start, ...input })).rejects.toThrow();
      const empty = {
        ...start,
        bytes: 0,
        chunk: '',
        path: 'empty.txt',
        sha256: createHash('sha256').update('').digest('hex'),
      };
      await transferAttachment(empty);
      await transferAttachment({ ...empty, operation: 'commit' });
      expect(await readFile(join(root, 'empty.txt'), 'utf8')).toBe('');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
