import { expect, it } from 'vitest';
import { markStartup } from './startup-marks.js';

it('records a bounded set of timestamps, replacing a retried phase without clearing unrelated marks', () => {
  performance.mark('fixture-before-boot');
  try {
    markStartup('ready');
    markStartup('migrated');
    markStartup('migrated');
    const migrated = performance.getEntriesByName('desktop-startup:migrated');
    expect(migrated).toHaveLength(1);
    expect(migrated[0]!.startTime).toBeGreaterThanOrEqual(performance.getEntriesByName('desktop-startup:ready')[0]!.startTime);
    expect(performance.getEntriesByName('fixture-before-boot')).toHaveLength(1);
  } finally {
    for (const name of ['fixture-before-boot', 'desktop-startup:ready', 'desktop-startup:migrated']) performance.clearMarks(name);
  }
});
