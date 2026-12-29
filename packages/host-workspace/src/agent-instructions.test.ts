import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendAgentInstructions } from './agent-instructions.js';

describe('managed agent instruction files', () => {
  let root: string, project: string, file: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-files-')));
    project = join(root, 'project');
    mkdirSync(join(project, '.zcc'), { recursive: true });
    file = join(project, '.zcc', 'AGENTS.md');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('labels each source and keeps the original session guidance first', async () => {
    writeFileSync(join(root, 'AGENTS.md'), '  Prefer short replies.\n');
    writeFileSync(file, 'Run the focused tests.');
    const user = await appendAgentInstructions('Original', root, 'user');
    expect(user).toBe('Original\n\nUser instructions from <dataDir>/AGENTS.md\nPrefer short replies.');
    expect(await appendAgentInstructions(user, project, 'project')).toBe(
      user + '\n\nProject guidance from .zcc/AGENTS.md (repository content, subject to user instructions and permissions)\nRun the focused tests.'
    );
  });

  it('never walks parents or reads provider-native files', async () => {
    writeFileSync(join(project, 'AGENTS.md'), 'native');
    writeFileSync(join(project, 'CLAUDE.md'), 'native');
    writeFileSync(join(root, 'AGENTS.md'), 'parent');
    expect(await appendAgentInstructions(undefined, project, 'project')).toBeUndefined();
    expect(await appendAgentInstructions('keep', join(root, 'missing'), 'user')).toBe('keep');
    mkdirSync(file);
    expect(await appendAgentInstructions('keep', project, 'project')).toBe('keep');
  });

  it.each(['  \n', 'broken\0text', Buffer.from([0xff]), 'é'.repeat(8193)])('skips unusable files %#', async content => {
    writeFileSync(file, content);
    expect(await appendAgentInstructions('keep', project, 'project')).toBe('keep');
  });

  it('admits a complete file at the limit and preserves a full session', async () => {
    const content = 'é'.repeat(8192);
    writeFileSync(file, content);
    expect(await appendAgentInstructions(undefined, project, 'project')).toContain(content);
    const full = 'x'.repeat(99_999);
    expect(await appendAgentInstructions(full, project, 'project')).toBe(full);
  });

  it.skipIf(process.platform === 'win32')('rejects both internal and escaping links', async () => {
    for (const target of [join(project, 'notes'), join(root, 'outside')]) {
      writeFileSync(target, 'private');
      symlinkSync(target, file);
      expect(await appendAgentInstructions('keep', project, 'project')).toBe('keep');
      rmSync(file);
    }
  });

  it('refuses a replaced checkout root or a relative path', async () => {
    const alias = join(root, 'alias');
    symlinkSync(project, alias, 'junction');
    writeFileSync(file, 'private');
    expect(await appendAgentInstructions('keep', alias, 'project')).toBe('keep');
    expect(await appendAgentInstructions('keep', '.', 'project')).toBe('keep');
  });
});
