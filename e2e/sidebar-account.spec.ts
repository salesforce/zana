import { test, expect } from './fixtures/app.js';

test.use({ initialConfig: { sponsorPromptDismissed: true, mobileGatewayEnabled: false } });

test('signs in from the sidebar without changing the local workspace or remote access', async ({ app }) => {
  test.setTimeout(75_000);
  await app.electron.evaluate(({ session, shell }) => {
    const account = session.fromPartition('persist:zcc-shared-account');
    const opened: string[] = [];
    (globalThis as typeof globalThis & { __sidebarAccountUrls?: string[] }).__sidebarAccountUrls = opened;
    shell.openExternal = async url => { opened.push(url); };
    account.protocol.handle('https', async request => {
      const url = new URL(request.url);
      if (url.origin !== 'https://zana-ide.com') return new Response(null, { status: 403 });
      if (url.pathname === '/api/connect/desktop/start/') {
        return Response.json({ userCode: 'u'.repeat(22), deviceCode: 'd'.repeat(43), expiresAt: Date.now() + 500_000 });
      }
      if (url.pathname === '/api/connect/desktop/poll/' && (await request.json()).deviceCode === 'd'.repeat(43)) {
        return Response.json({ cookieValue: `${'s'.repeat(43)}.${'h'.repeat(43)}`, expiresAt: Date.now() + 60_000 });
      }
      if (url.pathname === '/api/auth/session/' && url.searchParams.get('details') === '1') {
        const approved = (await account.cookies.get({ url: url.origin, name: 'zcc_session' }))
          .some(cookie => cookie.httpOnly && cookie.secure);
        return Response.json({ user: approved ? { username: 'alex-morgan', providers: ['google', 'github'] } : null });
      }
      return new Response(null, { status: 404 });
    });
  });

  const page = app.window;
  const trigger = page.getByRole('button', { name: 'Zana account', exact: true });
  const popup = page.locator('.sidebar-account-popover');
  const localUrl = page.url();
  await expect(trigger).toBeVisible();
  expect(await trigger.evaluate(button => button.nextElementSibling?.getAttribute('aria-label'))).toBe('Settings');
  await trigger.click();
  await expect(popup.getByText('Your projects work signed out.', { exact: false })).toBeVisible();
  await popup.getByRole('button', { name: 'Sign in to Zana' }).click();
  await expect(popup.getByRole('heading', { name: 'alex-morgan' })).toBeVisible();
  await expect(popup.getByText('Google', { exact: true })).toBeVisible();
  await expect(popup.getByText('GitHub', { exact: true })).toBeVisible();
  await expect.poll(() => app.electron.evaluate(
    () => (globalThis as typeof globalThis & { __sidebarAccountUrls?: string[] }).__sidebarAccountUrls
  )).toEqual([`https://zana-ide.com/connect/?desktop=${'u'.repeat(22)}`]);
  expect(page.url()).toBe(localUrl);
  expect(await page.evaluate(async () => (await window.cc.config.get()).mobileGatewayEnabled)).toBe(false);

  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set('ui', 'basic');
    location.href = url.href;
  });
  await expect(page.getByTestId('basic-ui-sidebar')).toBeVisible();
  await expect(trigger).toHaveAttribute('title', 'alex-morgan');
  expect(await trigger.evaluate(button => button.nextElementSibling?.getAttribute('aria-label'))).toBe('Settings');
  await trigger.click();
  await popup.getByRole('button', { name: 'Manage account' }).click();
  await expect.poll(() => app.electron.evaluate(
    () => (globalThis as typeof globalThis & { __sidebarAccountUrls?: string[] }).__sidebarAccountUrls?.at(-1)
  )).toBe('https://zana-ide.com/connect/');
  await popup.getByRole('button', { name: 'Sign out' }).click();
  await expect(popup.getByRole('button', { name: 'Sign in to Zana' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(popup).toHaveCount(0);
  expect(await app.electron.evaluate(({ session }) =>
    session.fromPartition('persist:zcc-shared-account').cookies.get({ name: 'zcc_session' })
  )).toEqual([]);
});
