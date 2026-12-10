// Refresh the Calendar Agenda export in an independently built plugin's UI snapshot.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [target, mode] = process.argv.slice(2);
if (!target || (mode && mode !== '--check')) {
  console.error('Usage: node scripts/sync-calendar-ui.mjs <plugin>/vendor/zcc-ui [--check]');
  process.exit(2);
}

const source = fileURLToPath(new URL('../packages/ui/', import.meta.url));
const destination = resolve(target);
const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
const entries = ['calendar-agenda.tsx', 'calendar-source-client.ts', 'calendar-timeline.ts', 'cockpit-stencil.tsx', 'use-calendar-sources.ts'];
const manifestPath = join(destination, 'package.json');
const initialize = !existsSync(manifestPath);
const snapshot = initialize ? {
  name: manifest.name, version: manifest.version, private: true, type: 'module',
  exports: { './popover-picklist': manifest.exports['./popover-picklist'] },
  peerDependencies: manifest.peerDependencies
} : JSON.parse(readFileSync(manifestPath, 'utf8'));
if (snapshot.name !== manifest.name || !snapshot.exports) throw new Error('Expected a @zana-ai/zcc-ui snapshot.');

const exportPath = './calendar-agenda';
const exportEntry = manifest.exports[exportPath];
if (mode === '--check') {
  const stale = entries.filter(file => {
    const targetFile = join(destination, 'src', file);
    return !existsSync(targetFile) || !readFileSync(targetFile).equals(readFileSync(join(source, 'src', file)));
  });
  if (JSON.stringify(snapshot.exports[exportPath]) !== JSON.stringify(exportEntry)) stale.push('package.json');
  if (stale.length) throw new Error('Refresh the Calendar Agenda snapshot: ' + stale.join(', '));
} else {
  mkdirSync(join(destination, 'src'), { recursive: true });
  for (const file of ['popover-picklist.tsx', 'use-exclusive-popover.ts']) {
    const targetFile = join(destination, 'src', file);
    if (!existsSync(targetFile)) copyFileSync(join(source, 'src', file), targetFile);
  }
  for (const file of entries) copyFileSync(join(source, 'src', file), join(destination, 'src', file));
  snapshot.exports[exportPath] = exportEntry;
  writeFileSync(manifestPath, JSON.stringify(snapshot, null, 2) + '\n');
}
