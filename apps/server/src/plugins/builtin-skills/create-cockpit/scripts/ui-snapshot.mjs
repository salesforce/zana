import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const exportsUsed = ['./cockpit-canvas', './calendar-agenda', './popover-picklist'];
const sharedFiles = [
  'cockpit-canvas.tsx',
  'cockpit-canvas-model.ts',
  'cockpit-canvas-styles.ts',
  'cockpit-stencil.tsx',
  'use-cockpit-canvas.ts',
  'calendar-agenda.tsx',
  'calendar-source-client.ts',
  'calendar-timeline.ts',
  'use-calendar-sources.ts',
];
const picklistFiles = ['popover-picklist.tsx', 'use-exclusive-popover.ts'];

export function syncCockpitUi(source, destination, check = false) {
  const upstream = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  const manifestPath = join(destination, 'package.json');
  const snapshot = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {
    name: upstream.name, version: upstream.version, private: true, type: 'module',
    exports: {}, peerDependencies: upstream.peerDependencies,
  };
  if (upstream.name !== '@zana-ai/zcc-ui' || snapshot.name !== upstream.name || !snapshot.exports) {
    throw new Error('Expected a @zana-ai/zcc-ui snapshot.');
  }

  const destinationFile = file => join(destination, 'src', file);
  const sourceFile = file => join(source, 'src', file);
  const stale = sharedFiles.filter(file => !existsSync(destinationFile(file)) ||
    !readFileSync(destinationFile(file)).equals(readFileSync(sourceFile(file))));
  for (const file of picklistFiles) {
    if (!existsSync(destinationFile(file))) stale.push(file);
  }
  for (const key of exportsUsed) {
    if (JSON.stringify(snapshot.exports[key]) !== JSON.stringify(upstream.exports[key])) stale.push(key);
  }
  if (check) {
    if (stale.length) throw new Error('Refresh the cockpit UI snapshot: ' + stale.join(', '));
    return;
  }

  mkdirSync(join(destination, 'src'), { recursive: true });
  for (const file of sharedFiles) copyFileSync(sourceFile(file), destinationFile(file));
  // Existing plugins can retain their host-compatible picklist snapshot.
  for (const file of picklistFiles) {
    if (!existsSync(destinationFile(file))) copyFileSync(sourceFile(file), destinationFile(file));
  }
  for (const key of exportsUsed) snapshot.exports[key] = upstream.exports[key];
  writeFileSync(manifestPath, JSON.stringify(snapshot, null, 2) + '\n');
}
