import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { transferAttachment } from './harness-transfer.js';
import { readProjectText } from './read-project-text.js';
import { applyReviewedEdit } from './reviewed-edit.js';

describe.skipIf(!['linux', 'darwin'].includes(process.platform))('Harness Project roots', () => {
  let base: string;
  beforeEach(async () => { base = await realpath(await mkdtemp(join(tmpdir(), 'harness-roots-'))); });
  afterEach(async () => { await rm(base, { recursive: true, force: true }); });

  const read = (root: string, relPath = 'app.ts') =>
    readProjectText({ type: 'host.read_project_text', root, relPath });
  const create = (root: string, path = 'app.ts') => applyReviewedEdit({
    type: 'host.harness_edit', root,
    request: { operationId: randomUUID(), path, change: { operation: 'create', content: 'first' } },
  });
  async function save(root: string, path = 'note.txt') {
    const data = Buffer.from('saved');
    const command = {
      type: 'host.harness_transfer', transferId: randomUUID(), root, path, bytes: data.length,
      sha256: createHash('sha256').update(data).digest('hex'),
    };
    await transferAttachment({ ...command, operation: 'append', chunk: data.toString('base64'), offset: 0 });
    return transferAttachment({ ...command, operation: 'commit', chunk: '', offset: data.length });
  }

  it.each(['.worktrees/feature', '.zcc/projects/demo', '.codex/worktrees/sample', '.my-project'])(
    'reads, edits and saves attachments under %s', async folder => {
      const root = join(base, folder);
      await mkdir(root, { recursive: true });
      const { revision } = await create(root);
      expect((await read(root)).content).toBe('first');
      await applyReviewedEdit({
        type: 'host.harness_edit', root,
        request: { operationId: randomUUID(), path: 'app.ts', change: { operation: 'replace', revision, content: 'second' } },
      });
      expect(await readFile(join(root, 'app.ts'), 'utf8')).toBe('second');
      await save(root);
      expect(await readFile(join(root, 'note.txt'), 'utf8')).toBe('saved');
    },
  );

  it.each(['.ssh/repo', '.AWS', '.gnupg', '.git/hooks', '.config/gcloud/user', '.kube', '.env.local', '.zcc'])(
    'keeps protected stores unavailable even if registered as %s', async folder => {
      const root = join(base, folder);
      await mkdir(root, { recursive: true });
      await writeFile(join(root, 'app.ts'), 'fixture');
      await expect(read(root)).rejects.toThrow();
      await expect(create(root, 'other.ts')).rejects.toThrow();
      await expect(save(root)).rejects.toThrow();
      expect(await readdir(root)).toEqual(['app.ts']);
    },
  );

  it('still confines paths inside a hidden checkout and rejects aliases', async () => {
    const root = join(base, '.worktrees', 'feature');
    await mkdir(join(root, '.hidden'), { recursive: true });
    await writeFile(join(root, '.hidden', 'note.txt'), 'fixture');
    await symlink(root, join(base, 'alias'));
    await create(root);
    await expect(read(join(base, 'alias'))).rejects.toThrow();
    await expect(create(join(base, 'alias'), 'alias.ts')).rejects.toThrow();
    await expect(save(join(base, 'alias'))).rejects.toThrow();
    for (const path of ['.hidden/note.txt', '.env', 'credentials.json', '../other.txt']) {
      await expect(read(root, path)).rejects.toThrow();
      await expect(create(root, path)).rejects.toThrow();
      await expect(save(root, path)).rejects.toThrow();
    }
    expect(await readFile(join(root, '.hidden', 'note.txt'), 'utf8')).toBe('fixture');
  });
});

it('allows normal source modules without admitting secret-looking data or disguised names', async () => {
  const { ProjectTextRelativePathSchema: path, TransferPathSchema } = await import('@zana-ai/zcc-contracts/host-rpc');
  for (const file of ['src/auth.ts', 'src/token.ts', 'src/tokens.tsx', 'lib/env.js', 'oauth.py', 'auth/index.go', 'src/auth.test.ts']) {
    expect(path.safeParse(file).success, file).toBe(true);
  }
  for (const file of ['.env', 'auth.json', 'auth/token.json', 'env.yaml', 'oauth.txt', 'token.md', 'auth.pem.ts',
    'secret.ts', 'private_key.ts', 'credentials.ts', 'access-token.ts', 'src/.auth.ts', 'private/auth.ts', 'id_rsa.py']) {
    expect(path.safeParse(file).success, file).toBe(false);
    expect(TransferPathSchema.safeParse(file).success, file).toBe(false);
  }
});
