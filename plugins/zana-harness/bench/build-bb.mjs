// Explicit local control. Never clone or install packages on the operator's behalf.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, cpSync, symlinkSync, realpathSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
const pin = 'ac5d62512f369d487caca0da3648238f9300bcac';
const [repo, images] = process.argv.slice(2);
if (!repo || !images)
  throw Error('Pass a reviewed local BB checkout and the directory containing jpeg-js and pngjs.');
for (const dep of ['jpeg-js', 'pngjs'])
  if (!existsSync(join(images, dep, 'package.json'))) throw Error('Missing ' + dep);
const output = mkdtempSync(join(tmpdir(), 'zana-bb-control-'));
const patch = 'patches/@earendil-works__pi-codemode@1.12.0.patch';
const aliases = {
  '@bb/domain': 'packages/domain/src/item-presentation.ts',
  '@bb/text-utils': 'packages/text-utils/src/utf16.ts',
  '@get-bb/plugin/provider-bridge': 'packages/provider-bridge-protocol/src/bridge-kit/presentation.ts',
};
const archive = execFileSync(
  'git',
  ['-C', repo, 'archive', pin, 'plugins/bb-harness/src', patch, ...Object.values(aliases)],
  { windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
);
execFileSync('tar', ['-xf', '-', '-C', output], { windowsHide: true, input: archive });
const modules = join(output, 'node_modules');
mkdirSync(join(modules, '@earendil-works'), { recursive: true });
const local = fileURLToPath(new URL('../node_modules/', import.meta.url));
const pi = '@earendil-works/pi-codemode';
for (const name of [
  '@earendil-works/chord',
  '@earendil-works/pi-ai',
  '@earendil-works/pi-schema',
  '@earendil-works/pi-durable',
  'zod',
]) {
  symlinkSync(realpathSync(join(local, name)), join(modules, name), 'dir');
}
const source = realpathSync(join(local, pi));
cpSync(source, join(modules, pi), { recursive: true });
symlinkSync(realpathSync(resolve(source, '../../quickjs-wasi')), join(modules, 'quickjs-wasi'), 'dir');
execFileSync('git', ['apply', join(output, patch)], { windowsHide: true, cwd: join(modules, pi) });
const outfile = join(output, 'bundle.mjs');
await build({
  stdin: {
    contents:
      "export {createCodeMode,createScriptLedger,renderCodemodeBuiltinsSection} from './plugins/bb-harness/src/code-mode.ts';export {createServerHarness,PI_CONTEXT} from './plugins/bb-harness/src/harness.ts';",
    resolveDir: output,
    loader: 'ts',
  },
  absWorkingDir: output,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['@earendil-works/*', 'zod', 'zod/*'],
  outfile,
  banner: {
    js: 'import {createRequire as zrequire} from "node:module";const require=zrequire(import.meta.url);',
  },
  nodePaths: [resolve(images)],
  alias: Object.fromEntries(Object.entries(aliases).map(([name, p]) => [name, join(output, p)])),
});
console.log(outfile);
