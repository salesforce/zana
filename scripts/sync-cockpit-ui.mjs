import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncCockpitUi } from '../apps/server/src/plugins/builtin-skills/create-cockpit/scripts/ui-snapshot.mjs';

const [target, mode, ...extra] = process.argv.slice(2);
if (!target || extra.length || (mode && mode !== '--check')) {
  console.error('Usage: node scripts/sync-cockpit-ui.mjs <plugin>/vendor/zcc-ui [--check]');
  process.exit(2);
}
syncCockpitUi(fileURLToPath(new URL('../packages/ui', import.meta.url)), resolve(target), mode === '--check');
