import { fileURLToPath } from 'node:url';
import { build, normalizePath } from 'vite';
import { expect, it } from 'vitest';
import { iconChunks } from '../../vite-icon-chunks.js';

it('packs Lucide names in lazy batches without pulling them into either startup entry', async () => {
  const root = normalizePath(fileURLToPath(new URL('../../', import.meta.url)));
  const entry = root + 'icon-entry.js';
  const shell = root + 'icon-shell.js';
  const result = await build({
    root, configFile: false, logLevel: 'silent', publicDir: false,
    plugins: [{
      name: 'icon-fixture',
      resolveId(id) {
        if (id === entry) return entry;
        if (id === 'shell') return shell;
      },
      load(id) {
        if (id === entry) return `
          import { Bug } from 'lucide-react';
          window.start = [Bug, () => import('shell'), () => import('lucide-react/dynamicIconImports')];
        `;
        if (id === shell) return `
          import { Cloud } from 'lucide-react';
          window.panel = Cloud;
        `;
      }
    }],
    build: { write: false, rolldownOptions: { input: entry, output: { codeSplitting: iconChunks } } }
  });
  if (!('output' in result)) throw new Error('Expected one renderer output');
  const chunks = result.output.filter(item => item.type === 'chunk');
  const lazy = chunks.filter(item => item.name.startsWith('icons-lazy'));
  expect(lazy.length).toBeGreaterThan(1);
  expect(lazy.length).toBeLessThan(200);
  expect(lazy.flatMap(chunk => chunk.moduleIds).length).toBeGreaterThan(1_000);
  const staticImports = new Set(chunks.flatMap(item => item.imports));
  expect(lazy.every(chunk => !staticImports.has(chunk.fileName))).toBe(true);
  expect(chunks.find(chunk => chunk.name === 'icons-entry')?.moduleIds.map(normalizePath)).toEqual([expect.stringMatching(/\/bug\.mjs$/)]);
  expect(chunks.find(chunk => chunk.name === 'icons-shared')?.moduleIds.map(normalizePath)).toContainEqual(expect.stringMatching(/\/cloud\.mjs$/));
});
