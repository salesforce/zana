#!/usr/bin/env node
/**
 * Bundle @zana-ai/zcc-plugin-sdk runtime entries the way BB does: esbuild
 * with `conditions: ["source"]` so `@zana-ai/zcc-domain` is inlined. Plain
 * Node loading `default: ./dist/*.js` then never walks into domain
 * `src/plugin-id.js`.
 */
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const entries = [
  { source: 'src/code-mode.ts', output: 'dist/code-mode.js', external: [] },
  { source: 'src/index.ts', output: 'dist/index.js', external: [] },
  { source: 'src/app.ts', output: 'dist/app.js', external: ['react', 'react/*'] },
  {
    source: 'src/server.ts',
    output: 'dist/server.js',
    external: []
  },
  {
    source: 'src/provider-bridge.ts',
    output: 'dist/provider-bridge.js',
    external: ['zod', 'zod/*']
  },
  {
    source: 'src/provider-bridge-testing.ts',
    output: 'dist/provider-bridge-testing.js',
    external: ['zod', 'zod/*']
  },
  {
    source: 'src/testing/index.ts',
    output: 'dist/testing/index.js',
    external: []
  },
  {
    source: 'src/testing/app-entry.ts',
    output: 'dist/testing/app.js',
    external: [
      'react',
      'react/*',
      'react-dom',
      'react-dom/*',
      '@testing-library/react',
      '@testing-library/react/*'
    ]
  },
  {
    source: 'src/host.ts',
    output: 'dist/host.js',
    external: ['zod', 'zod/*']
  },
  {
    source: 'src/ai-services.ts',
    output: 'dist/ai-services.js',
    external: ['zod', 'zod/*']
  },
  {
    source: 'src/provider-bridge-acp.ts',
    output: 'dist/provider-bridge-acp.js',
    external: ['zod', 'zod/*', '@zana-ai/zcc-provider-bridge-acp', '@zana-ai/zcc-provider-bridge-acp/*']
  },
  {
    source: 'src/internal/host-policy.ts',
    output: 'dist/internal/host-policy.js',
    external: ['zod', 'zod/*']
  },
  {
    source: 'src/internal/prompt-text.ts',
    output: 'dist/internal/prompt-text.js',
    external: []
  },
  {
    source: 'src/testing/host.ts',
    output: 'dist/testing/host.js',
    external: []
  }
];

await rm(path.join(packageRoot, 'dist'), { force: true, recursive: true });

for (const entry of entries) {
  await build({
    bundle: true,
    ...(entry.output === 'dist/code-mode.js' ? {
      banner: { js: "import { createRequire as makeRequire } from 'node:module'; const require = makeRequire(import.meta.url);" }
    } : {}),
    conditions: ['source'],
    entryPoints: [path.join(packageRoot, entry.source)],
    external: entry.external,
    format: 'esm',
    legalComments: 'none',
    outfile: path.join(packageRoot, entry.output),
    platform: 'node',
    target: 'node22'
  });
}

process.stdout.write(`Built ${entries.length} @zana-ai/zcc-plugin-sdk runtime entries.\n`);
