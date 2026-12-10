#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncCockpitUi } from './ui-snapshot.mjs';

const [target, title = 'Delivery cockpit', ...extra] = process.argv.slice(2);
if (!target || extra.length || !title.trim()) {
  console.error('Usage: node scaffold.mjs <new-directory> ["Cockpit title"]');
  process.exit(2);
}

const destination = resolve(target);
const id = basename(destination).replace(/^zcc-plugin-/, '');
if (!/^[a-z][a-z0-9-]{0,63}$/.test(id)) throw new Error('Use a lowercase plugin directory name with letters, numbers and hyphens.');
if (existsSync(destination)) throw new Error('Choose a new directory. No existing files were changed.');

const bundled = fileURLToPath(new URL('../assets/zcc-ui', import.meta.url));
const repo = fileURLToPath(new URL('../../../../../../../', import.meta.url));
const fromCheckout = join(repo, 'packages/ui');
const source = existsSync(join(bundled, 'package.json')) ? bundled : fromCheckout;
if (!existsSync(join(source, 'src/cockpit-canvas.tsx'))) {
  throw new Error('The shared cockpit UI is missing. Run the skill from a Zana installation or its source checkout.');
}

mkdirSync(destination, { recursive: true });
cpSync(fileURLToPath(new URL('../assets/template', import.meta.url)), destination, { recursive: true });
const snapshot = join(destination, 'vendor/zcc-ui');
syncCockpitUi(source, snapshot);
const license = join(source === bundled ? bundled : repo, 'LICENSE.txt');
if (existsSync(license)) cpSync(license, join(snapshot, 'LICENSE.txt'));

const config = `export const cockpitId = ${JSON.stringify(id)};\nexport const cockpitName = ${JSON.stringify(title.trim())};\n`;
writeFileSync(join(destination, 'config.ts'), config);
const manifest = {
  name: 'zcc-plugin-' + id, version: '0.1.0', private: true, type: 'module',
  engines: { node: '>=22.12.0', zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
  zcc: { name: title.trim(), description: 'A resizable cockpit with a work queue, milestones and an agenda.',
    branding: { icon: 'LayoutDashboard' }, app: './app.tsx' },
  scripts: { dev: 'vite', build: 'vite build' },
  dependencies: { '@zana-ai/zcc-ui': 'file:vendor/zcc-ui', 'lucide-react': '^1.35.0', react: '^19.2.0', 'react-dom': '^19.2.0' },
  devDependencies: { vite: '^8.2.1' },
};
writeFileSync(join(destination, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(destination);
