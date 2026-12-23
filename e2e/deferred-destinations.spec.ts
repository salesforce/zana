import { expect, test } from './fixtures/app.js';

test.use({ launchEnv: { ZCC_FAKE_PROVIDER: '1' }, initialConfig: { sponsorPromptDismissed: true } });

test('Home defers optional destinations and plugin subroutes reuse the same chunk', async ({ app }) => {
  const page = app.window;
  const chunks: string[] = [];
  page.on('request', request => {
    const match = new URL(request.url()).pathname.match(/\/(ExtensionsView|FollowUpsView|GoalsPanel)-[^/]+\.js$/);
    if (match) chunks.push(match[1]!);
  });
  const navigate = (path: string) => page.evaluate(next => {
    history.pushState({}, '', next);
    dispatchEvent(new PopStateEvent('popstate'));
  }, path);

  await page.reload();
  await expect(page.locator('.home-panel [contenteditable="true"]').first()).toBeEditable();
  expect(chunks).toEqual([]);

  await navigate('/extensions/skills');
  await expect(page.locator('.extensions-panel .skills-catalogue')).toBeVisible();
  await page.getByTestId('extensions-nav-mcp').click();
  await expect(page.locator('.extensions-panel .mcp-catalogue')).toBeVisible();
  await page.getByTestId('extensions-nav-installed').click();
  await expect(page.locator('.extensions-panel .ext-hub-shell')).toBeVisible();
  expect(chunks).toEqual(['ExtensionsView']);

  await navigate('/followups');
  await expect(page.locator('.followups-panel .scheduler-header').getByRole('button', { name: 'New follow-up' })).toBeVisible();
  expect(chunks).toEqual(['ExtensionsView', 'FollowUpsView']);
  await navigate('/goals');
  await expect(page.locator('.scheduler-header').getByRole('button', { name: 'New goal' })).toBeVisible();
  await navigate('/extensions/skills');
  await expect(page.locator('.extensions-panel .skills-catalogue')).toBeVisible();
  expect(chunks).toEqual(['ExtensionsView', 'FollowUpsView', 'GoalsPanel']);
});
