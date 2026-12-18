import { readFileSync } from 'node:fs';
import { buildPluginApp, buildPluginServer } from '../../packages/plugin-build/src/build-plugin.ts';

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
await buildPluginServer(import.meta.dirname, version);
await buildPluginApp(import.meta.dirname, version);
