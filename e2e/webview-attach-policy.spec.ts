import { test, expect } from './fixtures/app.js';

test.use({ e2e: true });

// The probe listens after the app's own will-attach-webview handler, so
// event.defaultPrevented is the final verdict for each real renderer attach.
test('main window webviews attach for about:blank but never for file: sources', async ({ app }) => {
  const page = app.window;
  const nativeWindow = await app.electron.browserWindow(page);
  const probe = await nativeWindow.evaluateHandle(win => {
    const events: Array<{ src: string; prevented: boolean }> = [];
    const listener = (event: { defaultPrevented: boolean }, _prefs: unknown, params: { src?: string }) => {
      events.push({ src: params.src ?? '', prevented: event.defaultPrevented });
    };
    win.webContents.on('will-attach-webview', listener);
    return { events, dispose: () => win.webContents.removeListener('will-attach-webview', listener) };
  });
  try {
    await page.evaluate(() => {
      for (const src of ['about:blank', 'file:///zana-webview-policy-fixture.html']) {
        const view = document.createElement('webview');
        view.setAttribute('src', src);
        view.setAttribute('data-policy-fixture', '');
        document.body.appendChild(view);
      }
    });
    await expect.poll(() => probe.evaluate(p => [...p.events])).toEqual(expect.arrayContaining([
      { src: 'about:blank', prevented: false },
      { src: 'file:///zana-webview-policy-fixture.html', prevented: true }
    ]));
  } finally {
    await page.evaluate(() => document.querySelectorAll('webview[data-policy-fixture]').forEach(view => view.remove()));
    await probe.evaluate(p => p.dispose());
    await probe.dispose();
  }
});
