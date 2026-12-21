import { test, expect, launchApp } from './fixtures/app.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nativeDialogCalls, stubNativeDialogs } from './sdk/native-dialog.js';

test.use({
  initialConfig: { sponsorPromptDismissed: true, confirmQuitOnLiveSessions: true },
  launchEnv: { ZCC_FAKE_PROVIDER: '1' },
  isolateBundledCatalog: true
});

test('quitting protects a Modern agent without a terminal and Cancel preserves its turn', async ({ app }) => {
  const thread = await app.window.evaluate(async () => {
    const project = (await (await fetch('/api/v1/projects')).json()).projects[0];
    const response = await fetch('/api/v1/threads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.id, providerId: 'fake', title: 'Quit guard agent', input: 'delay:60000 quit guard' })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(body));
    return body.thread as { id: string };
  });
  const status = () => app.window.evaluate(async (id) =>
    (await (await fetch(`/api/v1/threads/${id}`)).json()).thread.status, thread.id);
  await expect.poll(status).toBe('active');
  await stubNativeDialogs(app.electron, [1, 0]);
  await app.electron.evaluate(({ app }) => app.quit());
  await expect.poll(() => nativeDialogCalls(app.electron)).toHaveLength(1);
  expect((await nativeDialogCalls(app.electron))[0]).toMatchObject({
    message: 'Quit and end 1 running session?', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1
  });
  expect(await status()).toBe('active');
  await expect(app.window.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  const closed = app.electron.waitForEvent('close');
  await app.electron.evaluate(({ app }) => app.quit());
  await closed;
});

test('an idle desktop quits without a confirmation', async ({ app }) => {
  await stubNativeDialogs(app.electron, [1]);
  const closed = app.electron.waitForEvent('close');
  await app.electron.evaluate(({ app }) => app.quit());
  await closed;
});

test('quits after the dev launcher disconnects its output pipes', async ({ app }) => {
  await stubNativeDialogs(app.electron, [0]);
  // Disconnect the parent's read ends while keeping Playwright's inspector alive.
  // This reproduces a dev app whose launcher has exited, without touching a live instance.
  const child = app.electron.process();
  child.stdout?.destroy();
  child.stderr?.destroy();
  const errors = await app.electron.evaluate(async () => {
    const failures: string[] = [];
    const monitor = (error: Error) => { failures.push(error.message); };
    process.on('uncaughtExceptionMonitor', monitor);
    try {
      // A runner may retain duplicate pipe handles. Also deliver the observed
      // native error so this proves bootstrap installed both guards in Electron.
      for (const stream of [process.stdout, process.stderr]) {
        stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      }
      process.stdout.write('direct disconnected stdout\n');
      process.stderr.write('direct disconnected stderr\n');
      console.log('disconnected dev stdout');
      console.warn('disconnected dev stderr');
      console.error('disconnected dev error');
      await new Promise(resolve => setTimeout(resolve, 100));
      return failures;
    } finally {
      process.off('uncaughtExceptionMonitor', monitor);
    }
  });
  expect(errors).toEqual([]);
  const closed = app.electron.waitForEvent('close');
  // Playwright normally reads the debugger-disconnect notice from stderr.
  // With stderr closed, close() explicitly detaches its inspector after app.quit().
  await app.electron.close();
  await closed;
});

test('CLI-friendly mode: the quit dialog promises the board, and a running Modern thread is still listed after relaunch (#853)', async ({ app, home }) => {
  await app.window.evaluate(() => window.cc.config.set({ cliFriendlyModeEnabled: true } as never));
  const thread = await app.window.evaluate(async () => {
    const project = (await (await fetch('/api/v1/projects')).json()).projects[0];
    const response = await fetch('/api/v1/threads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.id, providerId: 'fake', title: 'Quit relaunch agent', input: 'delay:60000 quit relaunch' })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(body));
    return body.thread as { id: string };
  });
  await expect.poll(() => app.window.evaluate(async (id) =>
    (await (await fetch(`/api/v1/threads/${id}`)).json()).thread.status, thread.id)).toBe('active');
  await stubNativeDialogs(app.electron, [0]);
  // Quit confirmed, so the app closes before the recorded calls can be read back: persist the detail first.
  const detailFile = join(home, 'quit-dialog-detail.txt');
  await app.electron.evaluate(({ dialog }, file) => {
    const record = dialog.showMessageBox;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = (args.length === 2 ? args[1] : args[0]) as { detail?: string };
      process.getBuiltinModule('node:fs').writeFileSync(file, options.detail ?? '');
      return (record as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as typeof dialog.showMessageBox;
  }, detailFile);
  const closed = app.electron.waitForEvent('close');
  await app.electron.evaluate(({ app }) => app.quit());
  await closed;
  expect(readFileSync(detailFile, 'utf8')).toContain('Open CLI agents in local projects will reopen on the same conversations the next time you start Zana. Shells and background runs are not reopened.');
  const second = await launchApp(home, { env: { ZCC_FAKE_PROVIDER: '1' }, initialConfig: { sponsorPromptDismissed: true } });
  try {
    const listed = await second.window.evaluate(async (id) => {
      const response = await fetch(`/api/v1/threads/${id}`);
      return response.ok ? (await response.json()).thread as { id: string; title: string } : null;
    }, thread.id);
    expect(listed).toMatchObject({ id: thread.id, title: 'Quit relaunch agent' });
  } finally {
    await second.electron.close().catch(() => undefined);
  }
});
