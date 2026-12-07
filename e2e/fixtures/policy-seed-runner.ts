/**
 * Pre-launch seeding runner (issue #1053). The shipped install policy refuses Git, npm and
 * custom-catalog installs, but update / recovery specs need an installed plugin whose
 * `sourceKind` is git or npm. This runner opens the vitest-only policy seam (honored only
 * when VITEST is set) and installs through the real PluginService into the e2e HOME's data
 * dir, so the app under test starts from genuine installed.json + generation state.
 * It is a fixture, never part of the app: the built Electron app keeps the policy closed.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { OPEN_POLICY_TEST_FLAG } from '../../apps/server/src/plugins/install-policy.js';
import { createPluginService } from '../../apps/server/src/plugins/plugin-service.js';

(globalThis as Record<symbol, unknown>)[OPEN_POLICY_TEST_FLAG] = true;
const [home, bundledRoot, ...sources] = process.argv.slice(2);
mkdirSync(bundledRoot!, { recursive: true });
const service = createPluginService({ dataDir: join(home!, '.zcc'), bundledRoot: bundledRoot! });
try {
  for (const raw of sources) {
    const { source, enable } = JSON.parse(raw) as { source: string; enable?: boolean };
    await service.install(source, { enable: enable !== false });
  }
} finally {
  service.stop();
}
process.exit(0);
