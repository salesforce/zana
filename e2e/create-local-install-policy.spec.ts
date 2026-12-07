import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, launchApp } from './fixtures/app.js';

type CreateResult = { ok: boolean; code?: string; message?: string };
const create = (name: string) =>
  `window.cc.extensions.createLocal(${JSON.stringify({ name, kind: 'panel' })})`;

test.describe('createLocal install policy gate (built Electron)', () => {
  test('refuses with INSTALL_POLICY and creates nothing when the folder opt-in is off', async ({ home }) => {
    const app = await launchApp(home, { initialConfig: { sponsorPromptDismissed: true } });
    try {
      // Compare ids only: bundled plugins legitimately change status while they finish starting.
      const ids = () => app.window.evaluate(async () => ((await window.cc.pluginApps.list()) as Array<{ id: string }>).map((p) => p.id).sort());
      const before = await ids();
      const res = (await app.window.evaluate(create('Policy Closed'))) as CreateResult;
      expect(res).toMatchObject({ ok: false, code: 'INSTALL_POLICY' });
      expect(res.message).toContain('disabled by policy');
      const after = await ids();
      expect(after).toEqual(before);
      expect(after.join()).not.toContain('policy-closed');
    } finally {
      await app.electron.close().catch(() => undefined);
    }
  });

  test('also refuses when the opt-in is explicitly false', async ({ home }) => {
    const app = await launchApp(home, { initialConfig: { sponsorPromptDismissed: true, pluginFolderInstallEnabled: false } });
    try {
      const res = (await app.window.evaluate(create('Policy False'))) as CreateResult;
      expect(res).toMatchObject({ ok: false, code: 'INSTALL_POLICY' });
    } finally {
      await app.electron.close().catch(() => undefined);
    }
  });

  test('creates a real local extension when the folder opt-in is enabled', async ({ home }) => {
    const app = await launchApp(home, { initialConfig: { sponsorPromptDismissed: true, pluginFolderInstallEnabled: true } });
    try {
      const res = (await app.window.evaluate(create('Policy Open'))) as CreateResult & {
        value?: { id: string; workingDir: string; projectId: string };
      };
      expect(res.message ?? '').toBe('');
      expect(res.ok).toBe(true);
      const { id, workingDir, projectId } = res.value!;
      expect(id).toMatch(/^policy-open/);
      // Source is scaffolded under the sandbox scratch workspace, never outside HOME.
      expect(realpathSync(workingDir).startsWith(realpathSync(home))).toBe(true);
      expect(existsSync(join(workingDir, 'package.json'))).toBe(true);
      // Packed bytes are installed into the sandbox plugins dir (~/.zcc/plugins/<id>).
      expect(existsSync(join(home, '.zcc', 'plugins', id))).toBe(true);
      await expect
        .poll(async () => JSON.stringify(await app.window.evaluate(() => window.cc.pluginApps.list())), { timeout: 15_000 })
        .toContain(id);
      // The dedicated Extensions-category project is registered (no CAS conflict on projects.json).
      const projects = (await app.window.evaluate(() => window.cc.projects.list())) as Array<{ id: string; category?: string }>;
      expect(projects.find((p) => p.id === projectId)?.category).toBe('Extensions');
      // Cleanup: remove deletes it from the list.
      await app.window.evaluate((extId) => window.cc.pluginApps.remove(extId), id);
      await expect
        .poll(async () => JSON.stringify(await app.window.evaluate(() => window.cc.pluginApps.list())), { timeout: 15_000 })
        .not.toContain(id);
      // Removal leaves at most an empty directory; no installed payload remains.
      await expect
        .poll(() => (existsSync(join(home, '.zcc', 'plugins', id)) ? readdirSync(join(home, '.zcc', 'plugins', id)).length : 0), { timeout: 15_000 })
        .toBe(0);
    } finally {
      await app.electron.close().catch(() => undefined);
    }
  });
});
