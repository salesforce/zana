import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cursorSeatPlugin, cursorSeatPluginArgs, cursorSeatPluginFiles } from '../harness/cursor/seat-plugin.js';
import { removeSeatRoot, writeSeatPluginDir } from '../squad-seat-spawn.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) removeSeatRoot(r); });
const root = () => { const r = mkdtempSync(join(tmpdir(), 'zcc-seat-test-')); roots.push(r); return r; };
const paths = (f: { path: string }[]) => f.map((x) => x.path).sort();

describe('cursor seat plugin files', () => {
  it('returns null without any input', () => {
    expect(cursorSeatPlugin({ profile: 'cursor-yolo' } as never)).toBeNull();
  });
  it('emits only the facets that have input', () => {
    expect(paths(cursorSeatPluginFiles({ mcpUrl: 'http://x/mcp/p/s/h' }))).toEqual(['.cursor-plugin/plugin.json', 'mcp.json']);
    const all = cursorSeatPluginFiles({ mcpUrl: 'http://x/mcp/p/s/h', nativeToolUrl: 'http://x/g', personaText: 'hi' });
    expect(paths(all)).toEqual(['.cursor-plugin/plugin.json', 'hooks/gate.sh', 'hooks/hooks.json', 'hooks/persona.sh', 'mcp.json', 'persona.json']);
    const hooks = JSON.parse(all.find((f) => f.path === 'hooks/hooks.json')!.contents);
    expect(hooks.hooks.sessionStart[0].command).toBe('sh "${CURSOR_PLUGIN_ROOT}/hooks/persona.sh"');
    expect(hooks.hooks.preToolUse[0].failClosed).toBe(true);
  });
  it('keeps hostile persona text as data and never logs stdin', () => {
    const text = '"; rm -rf ~ #`$(x)\n';
    const files = cursorSeatPluginFiles({ personaText: text });
    expect(JSON.parse(files.find((f) => f.path === 'persona.json')!.contents).additional_context).toBe(text);
    expect(files.find((f) => f.path === 'hooks/persona.sh')!.contents).not.toContain('rm -rf');
    for (const f of files) expect(f.contents).not.toMatch(/tee |>>|logger/);
  });
  it('args never approve MCPs', () => {
    expect(cursorSeatPluginArgs('/d')).toEqual(['--plugin-dir', '/d', '--trust']);
  });
});

describe('writeSeatPluginDir', () => {
  it('writes 0400 files in 0500 dirs and removeSeatRoot clears the locked tree', () => {
    const r = root();
    const dir = writeSeatPluginDir(r, 'zcc-seat', cursorSeatPluginFiles({ mcpUrl: 'http://x/m', personaText: 'p' }));
    expect(statSync(join(dir, 'mcp.json')).mode & 0o777).toBe(0o400);
    expect(statSync(join(dir, 'hooks')).mode & 0o777).toBe(0o500);
    expect(readFileSync(join(dir, 'mcp.json'), 'utf8')).toContain('http://x/m');
    removeSeatRoot(r);
    expect(existsSync(r)).toBe(false);
  });
  it('rejects bad basenames and path escapes', () => {
    const r = root();
    expect(() => writeSeatPluginDir(r, '../x', [])).toThrow();
    expect(() => writeSeatPluginDir(r, 'a/b', [])).toThrow();
    expect(() => writeSeatPluginDir(r, 'zcc-seat', [{ path: '../escape', contents: 'x' }])).toThrow();
  });
});
