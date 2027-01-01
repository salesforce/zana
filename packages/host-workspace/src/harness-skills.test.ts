import { mkdtemp, mkdir, writeFile, symlink, link, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { skillPage } from './harness-skills.js';
it('filters policy and malformed skills, checks revisions and reads only bounded references', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'zh-skills-')));
  const entries = [{ root, origin: 'host', allow: (n: string) => n !== 'disabled' }];
  const skill = '---\ndescription: Research\n---\n';
  try {
    for (const name of ['sample', 'disabled', 'manual', 'broken']) {
      await mkdir(join(root, name));
      await writeFile(
        join(root, name, 'SKILL.md'),
        name === 'broken'
          ? 'bad'
          : name === 'manual'
            ? '---\ndisable-model-invocation: true\n---\n'
            : skill + 'body',
      );
    }
    const dir = join(root, 'sample');
    await writeFile(join(dir, 'read.md'), 'a'.repeat(8191) + '🌸more');
    await writeFile(join(root, 'outside.md'), 'outside');
    await symlink(join(root, 'outside.md'), join(dir, 'linked.md'));
    await link(join(root, 'outside.md'), join(dir, 'hard.md'));
    const result = await skillPage(entries, { query: 'research' });
    expect(result.rows).toHaveLength(1);
    const id = result.rows![0]!.id;
    expect((await skillPage(entries, { id })).content).toContain('body');
    const page = await skillPage(entries, { id, resource: 'read.md' });
    expect(page.nextOffset).toBe(8191);
    expect((await skillPage(entries, { id, resource: 'read.md', offset: 8191 })).content).toBe('🌸more');
    for (const resource of [
      '../outside.md',
      '/etc/passwd',
      'linked.md',
      'hard.md',
      'secret.txt',
      'file.bin',
      'missing.md',
    ])
      await expect(skillPage(entries, { id, resource })).rejects.toThrow();
    expect((await skillPage(entries, { query: 'missing' })).rows).toHaveLength(0);
    await writeFile(join(dir, 'SKILL.md'), skill + 'updated');
    await expect(skillPage(entries, { id })).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('keeps separate origins and stable metadata pages', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'zh-skills-')));
  try {
    await mkdir(join(root, 'sample'));
    await writeFile(join(root, 'sample', 'SKILL.md'), '---\ndescription: test\n---\nbody');
    const sources = Array.from({ length: 21 }, (_, i) => ({ root, only: 'sample', origin: 'origin-' + i }));
    const first = await skillPage(sources, {});
    expect(first.nextOffset).toBe(20);
    expect(new Set(first.rows?.map((r) => r.id)).size).toBe(20);
    expect((await skillPage(sources, { offset: 20 })).rows?.[0]?.origin).toBe('origin-20');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
