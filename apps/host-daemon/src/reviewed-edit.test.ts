import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { applyReviewedEdit, publishFile } from './reviewed-edit.js';
let root: string;
const file = 'source.txt';
const edit = (change: unknown, path = file) =>
  applyReviewedEdit({
    type: 'host.harness_edit',
    root,
    request: { operationId: randomUUID(), path, change },
  });
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'zh-edit-')));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
describe.skipIf(process.platform === 'win32')('reviewed edits', () => {
  it('preserves CRLF and mode, supports reversal against the new revision and rejects overwrites', async () => {
    const original = 'a\r\n中文\r\n';
    const { revision } = await edit({ operation: 'create', content: original });
    await expect(edit({ operation: 'create', content: 'overwrite' })).rejects.toThrow();
    const updated = await edit({ operation: 'edit', before: '中文', after: '✓', revision });
    expect(await readFile(join(root, file), 'utf8')).toBe('a\r\n✓\r\n');
    await expect(edit({ operation: 'replace', content: 'stale', revision })).rejects.toThrow();
    await edit({ operation: 'edit', before: '✓', after: '中文', revision: updated.revision });
    expect(await readFile(join(root, file), 'utf8')).toBe(original);
    await chmod(join(root, file), 0o755);
    const { readProjectText } = await import('./read-project-text.js');
    const current = await readProjectText({
      type: 'host.read_project_text',
      root,
      relPath: file,
      range: { offset: 0 },
    });
    await edit({ operation: 'replace', content: 'replacement', revision: current.range!.revision });
    expect((await stat(join(root, file))).mode & 0o777).toBe(0o755);
    expect(await readdir(root)).toEqual([file]);
  });
  it('rejects ambiguous matches, hard links, path escapes and concurrent replacement', async () => {
    const { revision } = await edit({ operation: 'create', content: 'aaa' });
    await expect(edit({ operation: 'edit', revision, before: 'aa', after: 'a' })).rejects.toThrow();
    const outcomes = await Promise.allSettled(
      ['left', 'right'].map((content) => edit({ operation: 'replace', revision, content })),
    );
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    await symlink(root, join(root, 'alias'));
    for (const path of ['alias/new.txt', '../bad.md', '.env', 'secrets.txt'])
      await expect(edit({ operation: 'create', content: 'x' }, path)).rejects.toThrow();
    await link(join(root, file), join(root, 'also.txt'));
    await expect(edit({ operation: 'replace', revision, content: 'x' })).rejects.toThrow();
  });
  it('cleans staging files after a changed base', async () => {
    await writeFile(join(root, file), 'private');
    await expect(
      publishFile(root, file, Buffer.from('new'), async () => {
        throw Error('conflict');
      }),
    ).rejects.toThrow('conflict');
    expect(await readdir(root)).toEqual([file]);
    expect(await readFile(join(root, file), 'utf8')).toBe('private');
  });
});
