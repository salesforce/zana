/**
 * E2E coverage for the notifications rework (Phases B + C — see
 * docs/extensions-sdk-reference.md and the CLAUDE.md "notify" naming note):
 *
 *  - Phase B: a full-trust PluginService plugin calling `zcc.sdk.inbox.push`
 *    reaches the real Inbox, is stamped with `extensionSource` from the
 *    authenticated plugin id.
 *  - Phase C: the titlebar bell opens the `NotificationsDrawer` slide-over
 *    instead of navigating to the Inbox nav route, and a pushed entry shows
 *    up there.
 *
 * Install the sample through the supported folder chooser in the isolated
 * test profile so pushes run through the real PluginService.
 */
import { test, expect, type AppHandle } from './fixtures/app.js';
import { stubNativeDialogs, stubOpenDialog } from './sdk/native-dialog.js';
import { INBOX_PUSH_SAMPLE_FILES } from './fixtures/sample-extensions.js';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

test.use({ initialConfig: { pluginFolderInstallEnabled: true, sponsorPromptDismissed: true } });

async function installSample(app: AppHandle, home: string) {
  const dir = join(home, 'inbox-push-sample');
  mkdirSync(dir);
  for (const [name, contents] of Object.entries(INBOX_PUSH_SAMPLE_FILES)) writeFileSync(join(dir, name), contents);
  await stubOpenDialog(app.electron, [[dir]]);
  await stubNativeDialogs(app.electron, [0, 0]);
  const installed = await app.window.evaluate(() => window.cc.extensions.install({ kind: 'localDir' }));
  expect(installed).toMatchObject({ ok: true });
  await expect.poll(() => app.window.evaluate(async () =>
    (await window.cc.pluginApps.list()).find(plugin => plugin.id === 'inbox-push-sample')?.status
  )).toBe('running');
}

test.describe('notifications — extension inbox push + bell drawer', () => {
  test('an installed plugin pushes a durable, host-stamped inbox entry', async ({
    app,
    home
  }) => {
    const win = app.window;
    await installSample(app, home);

    await expect.poll(async () => win.evaluate(async () => {
      const plugins = await window.cc.pluginApps.list();
      return plugins.some((plugin) => plugin.id === 'inbox-push-sample' && plugin.enabled);
    })).toBe(true);

    const projectDir = mkdtempSync(join(tmpdir(), 'zcc-inbox-push-test-'));
    let projectId: string | null = null;
    try {
      projectId = await win.evaluate(async (path) => {
        const res = await window.cc.projects.add(path);
        const proj = (res && 'ok' in res ? (res as { value: { id: string } }).value : res) as {
          id: string;
        };
        return proj.id;
      }, projectDir);
      expect(projectId).toBeTruthy();

      // Real PluginService RPC + SDK push with a real projectId.
      const marker = `E2E_INBOX_PUSH_${Date.now()}`;
      const pushResult = await win.evaluate(
        async ({ pid, text }) => {
          const push = () => window.cc.pluginApps.callRpc('inbox-push-sample', 'push',
            { projectId: pid, comments: text, notify: 'loud', requestId: text }) as Promise<{ id: string }>;
          const first = await push();
          if ((await push()).id !== first.id) throw new Error('Retry created a second Inbox entry');
          return first;
        },
        { pid: projectId, text: marker }
      );
      expect(pushResult?.id).toBeTruthy();

      // It's durable: reachable via the same inbox history the UI renders,
      // and host-stamped with extensionSource (never a payload-supplied value).
      const entry = await win.evaluate(
        async ({ pid, id }) => {
          const res = (await window.cc.inbox.history({ projectId: pid, limit: 50 })) as {
            entries?: Array<{ id: string; comments?: string; extensionSource?: { extensionId: string } }>;
          };
          return (res.entries ?? []).find((e) => e.id === id) ?? null;
        },
        { pid: projectId, id: pushResult.id }
      );
      expect(entry).toBeTruthy();
      expect(entry!.comments).toBe(marker);
      expect(entry).toMatchObject({ notify: 'loud' });
      expect(entry!.extensionSource?.extensionId).toBe('inbox-push-sample');
    } finally {
      if (projectId) {
        await win.evaluate(async (pid) => {
          try {
            await window.cc.projects.remove(pid);
          } catch {
            /* best-effort */
          }
        }, projectId);
      }
      try {
        rmSync(projectDir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  });

  test('the bell opens a slide-over drawer (not a nav change) and shows a pushed entry', async ({
    app,
    home
  }) => {
    const win = app.window;
    await installSample(app, home);
    const projectDir = mkdtempSync(join(tmpdir(), 'zcc-inbox-drawer-test-'));
    let projectId: string | null = null;
    try {
      projectId = await win.evaluate(async (path) => {
        const res = await window.cc.projects.add(path);
        const proj = (res && 'ok' in res ? (res as { value: { id: string } }).value : res) as {
          id: string;
        };
        return proj.id;
      }, projectDir);
      expect(projectId).toBeTruthy();

      // No dedupeKey/question/scheduled → classifyEntry falls through to the
      // `report` feed category (SIGNAL, not folded) — so a plain push IS
      // drawer-worthy without needing to stamp `notify: 'loud'`.
      // The child utilityProcess may still be finishing its post-consent
      // (re)spawn, so poll rather than assume it's ready on the first call.
      // No underscores: the drawer renders comments through mdToPlainText,
      // which treats `_..._` as markdown italic and strips the underscores.
      const marker = `E2EDRAWERMARKER${Date.now()}`;
      await expect
        .poll(
          async () => {
            try {
              await win.evaluate(
                async ({ pid, text }) =>
                  window.cc.pluginApps.callRpc('inbox-push-sample', 'push', { projectId: pid, comments: text }),
                { pid: projectId, text: marker }
              );
              await win.reload();
              await expect(win.locator('.titlebar-bell')).toBeVisible({ timeout: 15_000 });
              return 'ok';
            } catch (err) {
              return String((err as Error)?.message ?? err);
            }
          },
          { timeout: 15_000, intervals: [500, 1000] }
        )
        .toBe('ok');

      // Clicking the bell must NOT navigate to the Inbox nav route — it opens
      // the drawer overlay in place.
      const bell = win.locator('.titlebar-bell');
      await bell.click();

      const drawer = win.locator('.notifications-drawer');
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      // The nav must still be whatever it was — not the full Inbox route.
      await expect(win.locator('.nav-item.active', { hasText: 'Inbox' })).toHaveCount(0);

      // The pushed entry shows up in the drawer's Reports section.
      await expect(drawer.locator('.notifications-drawer-row', { hasText: marker })).toBeVisible({
        timeout: 5_000
      });

      // "View all in Inbox" closes the drawer and navigates to the real Inbox
      // nav route — the drawer is a shortcut, not a replacement.
      await drawer.locator('.notifications-drawer-view-all').click();
      await expect(drawer).toBeHidden({ timeout: 5_000 });
      await expect(win.locator('.nav-item.active', { hasText: 'Inbox' })).toHaveCount(1);
    } finally {
      if (projectId) {
        await win.evaluate(async (pid) => {
          try {
            await window.cc.projects.remove(pid);
          } catch {
            /* best-effort */
          }
        }, projectId);
      }
      try {
        rmSync(projectDir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  });

  test('clicking a plugin-pushed drawer row opens that specific Inbox entry', async ({
    app,
    home
  }) => {
    const win = app.window;
    await installSample(app, home);
    const projectDir = mkdtempSync(join(tmpdir(), 'zcc-inbox-target-test-'));
    let projectId: string | null = null;
    try {
      projectId = await win.evaluate(async (path) => {
        const res = await window.cc.projects.add(path);
        const proj = (res && 'ok' in res ? (res as { value: { id: string } }).value : res) as {
          id: string;
        };
        return proj.id;
      }, projectDir);
      expect(projectId).toBeTruthy();

      // Current Plugin SDK push contract accepts projectId + comments. Clicking
      // its row must use normal entry-focused Inbox navigation.
      const marker = `E2ETARGETMARKER${Date.now()}`;
      await expect
        .poll(
          async () => {
            try {
              await win.evaluate(
                async ({ pid, text }) =>
                  window.cc.pluginApps.callRpc('inbox-push-sample', 'push', { projectId: pid, comments: text }),
                { pid: projectId, text: marker }
              );
              await win.reload();
              await expect(win.locator('.titlebar-bell')).toBeVisible({ timeout: 15_000 });
              return 'ok';
            } catch (err) {
              return String((err as Error)?.message ?? err);
            }
          },
          { timeout: 15_000, intervals: [500, 1000] }
        )
        .toBe('ok');

      const bell = win.locator('.titlebar-bell');
      await bell.click();

      const drawer = win.locator('.notifications-drawer');
      await expect(drawer).toBeVisible({ timeout: 10_000 });

      const row = drawer.locator('.notifications-drawer-row', { hasText: marker });
      await expect(row).toBeVisible({ timeout: 5_000 });
      await row.click();

      // Drawer closes and exact pushed entry opens in Inbox.
      await expect(drawer).toBeHidden({ timeout: 5_000 });
      // The Inbox label can include another entry's unread badge.
      await expect(win.getByTestId('nav-inbox')).toHaveClass(/active/);
      await expect(win).toHaveURL(/\/inbox$/);
      await expect(win.locator('.inbox-detail')).toContainText(marker, { timeout: 5_000 });
    } finally {
      if (projectId) {
        await win.evaluate(async (pid) => {
          try {
            await window.cc.projects.remove(pid);
          } catch {
            /* best-effort */
          }
        }, projectId);
      }
      try {
        rmSync(projectDir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  });
});

test('desktop Inbox alerts use saved privacy, arrive once and open the matching item', async ({ app, home }) => {
  const win = app.window;
  // Exercise Electron Notification construction and listeners without notifying the real desktop.
  await app.electron.evaluate(({ Notification }) => {
    const alerts: Electron.Notification[] = [];
    (globalThis as any).__inboxAlerts = alerts;
    Notification.isSupported = () => true;
    Notification.prototype.show = function () { alerts.push(this); this.emit('show'); };
  });
  const alerts = () => app.electron.evaluate(() =>
    ((globalThis as any).__inboxAlerts as Electron.Notification[]).map(n => [n.title, n.body]));
  await win.evaluate(() => {
    history.pushState({}, '', '/settings/notifications');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  const section = win.locator('#settings-anchor-desktop-notifications');
  await section.getByRole('button', { name: 'Inbox alerts' }).click();
  await win.getByRole('option', { name: /All Inbox highlights/ }).click();
  await expect.poll(() => win.evaluate(async () => (await window.cc.config.get()).desktopInboxAlerts)).toBe('all');
  await section.getByRole('switch', { name: 'Show previews in desktop notifications' }).click();
  await expect.poll(() => win.evaluate(async () => (await window.cc.config.get()).desktopInboxPreviews)).toBe(false);
  await section.getByRole('button', { name: 'Send test notification' }).click();
  await expect(section.getByRole('status')).toHaveText('Test notification sent.');
  expect(await alerts()).toEqual([['Zana', 'New Inbox activity']]);

  await installSample(app, home);
  const projectId = await win.evaluate(async path => {
    const result = await window.cc.projects.add(path);
    if (!result.ok) throw new Error(result.message);
    return result.value.id;
  }, mkdtempSync(join(home, 'alerts-')));
  await app.electron.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.hide();
  });
  const marker = 'Private notification example';
  await expect.poll(() => win.evaluate(({ projectId, marker }) =>
    window.cc.pluginApps.callRpc('inbox-push-sample', 'push', { projectId, comments: marker })
      .then(() => true, () => false), { projectId, marker }), { timeout: 15000 }).toBe(true);
  await expect.poll(alerts).toEqual([['Zana', 'New Inbox activity'], ['Zana', 'New Inbox activity']]);
  await expect(win.locator('.titlebar-bell.has-unread')).toHaveCount(1);
  await app.electron.evaluate(() => (globalThis as any).__inboxAlerts[1].emit('click'));
  await expect(win.locator('.inbox-detail')).toContainText(marker);
  expect(await alerts()).toHaveLength(2);
});
