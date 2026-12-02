import bundled from './catalog.generated.json' with { type: 'json' };
import type { HelperGuide } from './catalog.js';

export const helpCatalog: { schemaVersion: number; version: string; entries: HelperGuide[] } = bundled;
