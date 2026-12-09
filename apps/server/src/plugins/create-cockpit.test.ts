import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { discoverSkillsInRoot, builtinSkillsRootPath } from './injected-skill-roots.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const skill = join(builtinSkillsRootPath(), 'create-cockpit');
const sync = join(root, 'scripts/sync-cockpit-ui.mjs');
const execute = (script: string, ...args: string[]) => execFileSync(process.execPath, [script, ...args], { stdio: 'pipe' });
const { load } = createRequire(import.meta.url)('js-yaml');

it('discovers the skill and scaffolds a standalone plugin from shipped resources', () => {
  expect(discoverSkillsInRoot(builtinSkillsRootPath())).toContainEqual({
    name: 'create-cockpit', description: expect.stringContaining('Calendar Agenda')
  });
  const temp = mkdtempSync(join(tmpdir(), 'zcc-cockpit-skill-'));
  try {
    const shipped = join(temp, 'shipped-skill');
    cpSync(skill, shipped, { recursive: true });
    const assets = 'builtin-skills/create-cockpit/assets/zcc-ui';
    const builder = load(readFileSync(join(root, 'apps/desktop/electron-builder.yml'), 'utf8')) as {
      extraResources: Array<{ from: string; to: string; filter?: string[] }>;
    };
    const ui = builder.extraResources.find(entry => entry.to === assets)!;
    const license = builder.extraResources.find(entry => entry.to === assets + '/LICENSE.txt')!;
    for (const file of ui.filter ?? []) {
      const into = join(shipped, 'assets/zcc-ui', file);
      mkdirSync(dirname(into), { recursive: true });
      copyFileSync(join(root, ui.from, file), into);
    }
    copyFileSync(join(root, license.from), join(shipped, 'assets/zcc-ui/LICENSE.txt'));
    const program = join(shipped, 'scripts/scaffold.mjs');
    const target = join(temp, 'release-cockpit');
    execute(program, target, 'Release cockpit');
    const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'));
    expect(manifest).toMatchObject({
      name: 'zcc-plugin-release-cockpit',
      dependencies: { '@zana-ai/zcc-ui': 'file:vendor/zcc-ui' },
      zcc: { app: './app.tsx' }
    });
    const example = readFileSync(join(target, 'Cockpit.tsx'), 'utf8');
    expect(example).toContain('@zana-ai/zcc-ui/cockpit-canvas');
    expect(example).toContain('presentation={calendarAgendaPresentation(size)}');
    expect(readFileSync(join(target, 'config.ts'), 'utf8')).toContain('Release cockpit');
    execute(sync, join(target, 'vendor/zcc-ui'), '--check');
    expect(() => execute(program, target, 'Overwrite')).toThrow(/Choose a new directory/);
    expect(() => execute(program, join(temp, 'Invalid name'))).toThrow(/lowercase plugin directory/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
