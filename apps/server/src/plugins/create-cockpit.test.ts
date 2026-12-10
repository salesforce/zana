import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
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
    expect(example).toContain('aria-label="Work queue items" tabIndex={0}');
    expect(example).toContain('className="zcc-cockpit-scroll" aria-label="Work queue items"');
    expect(example).toContain('className="demo-card zcc-cockpit-panel"');
    expect(example).toContain('<CockpitStencil label="Loading work queue"');
    expect(readFileSync(join(target, 'vendor/zcc-ui/src/cockpit-stencil.tsx'), 'utf8')).toContain('prefers-reduced-motion');
    const canvas = readFileSync(join(target, 'vendor/zcc-ui/src/cockpit-canvas.tsx'), 'utf8');
    expect(canvas).toContain('Show all cards');
    expect(readFileSync(join(target, 'config.ts'), 'utf8')).toContain('Release cockpit');
    execute(sync, join(target, 'vendor/zcc-ui'), '--check');
    expect(() => execute(program, target, 'Overwrite')).toThrow(/Choose a new directory/);
    expect(() => execute(program, join(temp, 'Invalid name'))).toThrow(/lowercase plugin directory/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

it('refreshes UI snapshots and rejects invalid or stale output', async () => {
  const { syncCockpitUi } = await import('./builtin-skills/create-cockpit/scripts/ui-snapshot.mjs');
  const temp = mkdtempSync(join(tmpdir(), 'zcc-cockpit-snapshot-'));
  try {
    const source = join(root, 'packages/ui');
    const target = join(temp, 'vendor/zcc-ui');
    expect(() => syncCockpitUi(source, target, true)).toThrow(/Refresh the cockpit UI snapshot/);
    syncCockpitUi(source, target);
    syncCockpitUi(source, target);
    syncCockpitUi(source, target, true);
    rmSync(join(target, 'src', 'calendar-agenda.tsx'));
    expect(() => syncCockpitUi(source, target, true)).toThrow(/calendar-agenda.tsx/);
    syncCockpitUi(source, target);
    writeFileSync(join(target, 'package.json'), JSON.stringify({ name: 'unrelated' }));
    expect(() => syncCockpitUi(source, target)).toThrow(/Expected a @zana-ai/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

it('runs the source checkout scaffold and both snapshot commands', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'zcc-cockpit-commands-'));
  const argv = process.argv;
  const target = join(temp, 'delivery');
  const snapshot = join(target, 'vendor/zcc-ui');
  const scaffold = async (...args: string[]) => {
    vi.resetModules();
    process.argv = [process.execPath, 'scaffold.mjs', ...args];
    return import('./builtin-skills/create-cockpit/scripts/scaffold.mjs');
  };
  const syncWith = async (command: 'calendar' | 'cockpit', ...args: string[]) => {
    vi.resetModules();
    process.argv = [process.execPath, 'sync-ui.mjs', ...args];
    return command === 'calendar' ? import('../../../../scripts/sync-calendar-ui.mjs') : import('../../../../scripts/sync-cockpit-ui.mjs');
  };
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('usage'); });
  try {
    await expect(scaffold()).rejects.toThrow('usage');
    await expect(scaffold(target, '', 'extra')).rejects.toThrow('usage');
    await expect(scaffold(target, '  ')).rejects.toThrow('usage');
    await expect(scaffold(join(temp, 'Invalid folder'))).rejects.toThrow(/lowercase plugin directory/);
    await scaffold(target);
    await expect(scaffold(target)).rejects.toThrow(/Choose a new directory/);
    await expect(syncWith('cockpit')).rejects.toThrow('usage');
    await expect(syncWith('cockpit', snapshot, '--bad')).rejects.toThrow('usage');
    await expect(syncWith('cockpit', snapshot, '--check', 'extra')).rejects.toThrow('usage');
    await syncWith('cockpit', snapshot);
    await syncWith('cockpit', snapshot, '--check');
    const calendarOnly = join(temp, 'calendar-only');
    await expect(syncWith('calendar')).rejects.toThrow('usage');
    await expect(syncWith('calendar', calendarOnly, '--bad')).rejects.toThrow('usage');
    await expect(syncWith('calendar', calendarOnly, '--check')).rejects.toThrow(/Refresh the Calendar Agenda snapshot/);
    await syncWith('calendar', calendarOnly);
    await syncWith('calendar', calendarOnly);
    await syncWith('calendar', calendarOnly, '--check');
    writeFileSync(join(calendarOnly, 'package.json'), JSON.stringify({ name: 'unrelated' }));
    await expect(syncWith('calendar', calendarOnly)).rejects.toThrow(/Expected a @zana-ai/);
  } finally {
    process.argv = argv;
    vi.restoreAllMocks();
    rmSync(temp, { recursive: true, force: true });
  }
});
