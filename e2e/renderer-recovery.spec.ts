import { test, expect } from './fixtures/app.js';

test('recovers a crashed product window without restarting the app', async ({ app }) => {
  const url = app.window.url();
  const recovered = await app.electron.evaluate(async ({ BrowserWindow }, target) => {
    const contents = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === target)!.webContents;
    const loaded = new Promise<string>(resolve => contents.once('did-finish-load', () => resolve(contents.getURL())));
    contents.forcefullyCrashRenderer();
    return loaded;
  }, url);
  expect(recovered).toBe(url);
});
