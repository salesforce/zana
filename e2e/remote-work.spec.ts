import { openThreadToolLauncher } from './fixtures/thread-tool-panel.js';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { buildPluginApp, buildPluginServer } from '../packages/plugin-build/src/build-plugin.js';
import { Targets } from '../services/remote-compute/contracts.js';
import { consoleServer } from '../services/remote-compute/http.js';
import { RemoteWorker } from '../services/remote-compute/worker.js';
import { test as base, expect } from './fixtures/app.js';

function desktopCommands(home: string, project: string, windowUrl: string) {
  const env = {
    ...process.env,
    HOME: home,
    ZCC_DATA_DIR: join(home, '.zcc'),
    ZCC_SERVER_URL: new URL(windowUrl).origin,
    ZCC_SESSION_ID: undefined,
    ZCC_THREAD_ID: undefined,
    BB_THREAD_ID: undefined,
    ZCC_SESSION_TOKEN: undefined,
    ZCC_PROJECT_ID: project
  };
  const command = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, [resolve('packages/cli/dist/bin/zcc'), ...args, '--json'], {
      env,
      encoding: 'utf8',
      timeout: 20000
    });
    return JSON.parse(stdout);
  };
  const cli = (...args: string[]) => command('remote-work', ...args);
  return { command, cli };
}

const test = base.extend({
  launchEnv: async ({ home }, use) => {
    const source = resolve('plugins/remote-work');
    const root = join(home, 'remote-work');
    const store = join(home, '.zcc/plugins');
    mkdirSync(root);
    mkdirSync(store, { recursive: true });
    const { version } = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
    await buildPluginApp(source, version);
    await buildPluginServer(source, version);
    for (const file of ['package.json', 'app.js', 'server.mjs', 'app.meta.json', 'server.meta.json'])
      copyFileSync(join(source, file), join(root, file));
    writeFileSync(
      join(store, 'installed.json'),
      JSON.stringify({
        version: 1,
        plugins: [
          {
            id: 'remote-work',
            name: 'Remote work',
            version: '0.1.0',
            enabled: true,
            status: 'running',
            provenance: 'direct',
            sourceKind: 'path',
            source: `path:${root}`,
            rootDir: root,
            serverEntry: './server.mjs',
            appEntry: './app.js',
            installedAt: Date.now(),
            updatedAt: Date.now()
          }
        ]
      })
    );
    await use({ ZCC_FAKE_PROVIDER: '1', ZCC_SKIP_PLUGIN_NPM: '1' });
  }
});
test.use({ isolateBundledCatalog: true, initialConfig: { sponsorPromptDismissed: true } });

test('paired desktop reviews a remote job, denies cancellation and loses access after revocation', async ({ app, home }) => {
  test.setTimeout(150000);
  const win = app.window;
  const directory = join(home, 'storefront');
  mkdirSync(directory);
  const project = await win.evaluate(async (path) => {
    const created = await window.cc.projects.add(path);
    if (!created.ok) throw new Error(created.message);
    return created.value.id;
  }, realpathSync(directory));
  const targets = new Targets();
  const machines = new Map<string, 'ready' | 'paused'>();
  const restored = new Map<string, Uint8Array>();
  const sandboxRevision = targets.add(
    { id: 'sandbox', project, provider: 'modal', account: 'test', settings: {} },
    {
      agent: 'claude',
      identity: 'fixture',
      description: 'Disposable machine',
      preflight: async () => {},
      submit: async ({ requestId, checkpoint }) => {
        if (checkpoint) restored.set(requestId, checkpoint);
        return 'task';
      },
      parallelism: 2,
      observe: async () => ({ state: 'succeeded' }),
      machine: {
        persistentCheckout: true,
        checkpointFork: true,
        leaseMinutes: 15,
        create: async ({ requestId }) => {
          machines.set(requestId, 'ready');
          return requestId;
        },
        inspect: async ({ resourceId }) => machines.get(resourceId)!,
        reconcile: async ({ requestId }) => requestId,
        suspend: async ({ resourceId }) => {
          machines.set(resourceId, 'paused');
        },
        resume: async ({ resourceId }) => {
          machines.set(resourceId, 'ready');
        },
        release: async () => {},
        artifact: async () => Buffer.alloc(16000, 42)
      }
    }
  );
  const revision = targets.add(
    { id: 'remote', project, provider: 'fixture', account: 'test', settings: {} },
    {
      identity: 'test',
      description: 'Isolated checkout',
      submit: async () => 'test',
      observe: async () => ({ state: 'running' })
    }
  );
  const worker = new RemoteWorker(':memory:', targets);
  const key = worker.pair({ label: 'test', access: 'operate', hours: 1, target: 'remote', revision });
  const server = consoleServer(worker, randomBytes(32).toString('hex'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await expect
      .poll(
        () =>
          win.evaluate(async () => {
            const plugin = (await window.cc.pluginApps.list()).find((row) => row.id === 'remote-work');
            return { status: plugin?.status, detail: plugin?.statusDetail };
          }),
        { timeout: 60000 }
      )
      .toMatchObject({ status: 'running' });
    const agent = worker.pair({ label: 'cli', access: 'agent', hours: 1, target: 'remote', revision });
    await win.evaluate((settings) => window.cc.pluginApps.setSettings('remote-work', settings), {
      port: (server.address() as AddressInfo).port,
      deviceKey: key.secret,
      agentKey: agent.secret
    });
    const { command, cli } = desktopCommands(home, project, win.url());
    expect(await cli('status')).toMatchObject({ ok: true, access: 'agent', target: { revision, project } });
    await win.addLocatorHandler(win.getByRole('button', { name: 'Dismiss tutorial hint', exact: true }), (hint) => hint.click());
    await win.locator('.nav-item', { hasText: 'Remote work' }).first().click();
    await win.getByRole('textbox', { name: 'Instructions' }).fill('Check the fixture');
    await win.getByRole('button', { name: 'Review run' }).click();
    const sheet = () => app.electron.windows().find((page) => page.url().startsWith('data:text/html'));
    await expect.poll(() => Boolean(sheet())).toBe(true);
    expect(worker.status().runs).toHaveLength(0);
    await expect(sheet()!.getByText('Check the fixture', { exact: true })).toBeVisible();
    await sheet()!.getByRole('button', { name: 'Authorize remote work' }).click();
    await expect.poll(() => worker.status().runs.length).toBe(1);
    await win.locator('.rw-page').getByRole('button', { name: 'Stop', exact: true }).click();
    await expect.poll(() => Boolean(sheet())).toBe(true);
    await sheet()!.getByRole('button', { name: 'Cancel' }).click();
    await expect(win.getByText('Not approved. Nothing was sent.')).toBeVisible();
    expect(worker.status().runs[0].phase).toBe('queued');
    worker.revoke(key.id);
    await win.locator('.rw-page').getByRole('button', { name: 'Refresh' }).click();
    await expect(win.getByText(/Unable to connect\. Check the private tunnel/)).toBeVisible();
    expect((await cli('runs')).runs).toEqual([]);
    await worker.act(worker.status().runs[0].id, 'stop');
    const { requestId } = await cli('id');
    const assignment = { id: (await cli('id')).requestId, generation: 1 };
    const args = [
      'submit',
      '--request-id',
      requestId,
      '--revision',
      revision,
      '--prompt',
      'Check the CLI fixture',
      '--assignment',
      assignment.id,
      '--generation',
      '1'
    ];
    expect(await cli(...args)).toMatchObject({ ok: true, kind: 'run', id: requestId });
    expect(await cli(...args)).toMatchObject({ ok: true, id: requestId, assignment });
    expect((await cli('runs')).runs).toMatchObject([{ id: requestId, assignment }]);
    expect(worker.status().runs).toHaveLength(2);
    expect(await cli('stop', requestId)).toMatchObject({ ok: true, id: requestId });
    expect(await cli('wait', requestId)).toMatchObject({ run: { phase: 'cancelled' } });
    const compute = worker.pair({ label: 'compute', access: 'compute', hours: 1, target: 'sandbox', revision: sandboxRevision });
    await win.evaluate(
      (agentKey) => window.cc.pluginApps.setSettings('remote-work', { agentKey }),
      JSON.stringify([
        { target: 'remote', secret: agent.secret },
        { target: 'sandbox', secret: compute.secret }
      ])
    );
    expect((await cli('targets')).targets).toHaveLength(2);
    expect((await command('machine', 'providers')).targets).toHaveLength(2);
    const automate = (...args: string[]) => command('automation', ...args, '--target', 'remote');
    const schedule = (await cli('id')).requestId;
    const receipt = async () => ['--revision', revision, '--request-id', (await cli('id')).requestId];
    expect(
      await automate(
        'create',
        '--request-id',
        schedule,
        '--revision',
        revision,
        '--prompt',
        'Check the build',
        '--at',
        new Date(Date.now() + 3_600_000).toISOString()
      )
    ).toMatchObject({ id: schedule, kind: 'schedule' });
    expect(await automate('update', schedule, ...(await receipt()), '--prompt', 'Check the updated build')).toMatchObject({
      id: schedule
    });
    const occurrence = (await automate('run', schedule, ...(await receipt()))).runId;
    expect((await automate('runs', schedule)).runs).toMatchObject([{ id: occurrence, phase: 'queued' }]);
    await automate('pause', schedule);
    expect(await automate('wait', occurrence)).toMatchObject({ run: { phase: 'cancelled' } });
    await automate('delete', schedule, '--request-id', (await cli('id')).requestId);
    expect((await automate('list')).schedules).toEqual([]);
    expect(await command('machine', 'preflight', '--target', 'sandbox')).toMatchObject({
      ready: true,
      target: { provider: 'modal' }
    });
    const cloud = (...args: string[]) => cli(...args, '--target', 'sandbox');
    expect(await cloud('preflight')).toMatchObject({ ready: true, target: { agent: 'claude', provider: 'modal' } });
    const allocation = (await cli('id')).requestId;
    await command('machine', 'create', '--target', 'sandbox', '--request-id', allocation, '--revision', sandboxRevision);
    await worker.tick();
    expect((await cloud('wait', allocation)).run.phase).toBe('available');
    const run = (await cli('id')).requestId;
    await command(
      'thread',
      'spawn',
      '--remote-target',
      'sandbox',
      '--request-id',
      run,
      '--revision',
      sandboxRevision,
      '--machine',
      allocation,
      '--prompt',
      'Run checks'
    );
    await worker.tick();
    await cloud('machine', 'suspend', run);
    expect((await cloud('machines')).machines).toMatchObject([{ id: run, machine: 'paused' }]);
    await cloud('machine', 'resume', run);
    await worker.tick();
    const exported = await cloud('artifact', run, 'patch');
    expect(Buffer.from(exported.base64, 'base64')).toEqual(Buffer.alloc(16000, 42));
    const followup = (await cli('id')).requestId;
    await cloud(
      'submit',
      '--request-id',
      followup,
      '--revision',
      sandboxRevision,
      '--continue-from',
      run,
      '--prompt',
      'Review the changes'
    );
    await worker.tick();
    await worker.tick();
    expect((await cloud('wait', followup)).run).toMatchObject({
      phase: 'succeeded',
      continuedFrom: run,
      checkoutId: run,
      machine: 'paused'
    });
    expect((await cloud('show', run)).run.attachedRun).toBe(followup);
    expect((await cloud('status')).target).toMatchObject({ checkpointFork: true, parallelism: 2 });
    const fork = (await cli('id')).requestId;
    await cloud(
      'submit',
      '--request-id',
      fork,
      '--revision',
      sandboxRevision,
      '--fork-from',
      run,
      '--prompt',
      'Try an alternative'
    );
    await worker.tick();
    expect(restored.get(fork)).toEqual(Buffer.alloc(16000, 42));
    expect(machines.get(allocation)).toBe('paused');
    expect(machines.get(fork)).toBe('ready');
    await worker.tick();
    expect((await cloud('wait', fork)).run).toMatchObject({ phase: 'succeeded', forkedFrom: run, machine: 'paused' });
    expect(sheet()).toBeUndefined();
  } finally {
    server.close();
    worker.close();
  }
});

test('native shared threads open from Remote work and enforce reviewed changes across accounts', async ({
  app,
  home
}, testInfo) => {
  test.setTimeout(210000);
  const win = app.window;
  const capture = process.env.ZANA_TEAM_CAPTURE;
  const pause = async (ms = 1800) => {
    if (capture) await win.waitForTimeout(ms);
  };
  const native = await app.electron.browserWindow(win);
  await native.evaluate((window) => {
    window.webContents.setZoomFactor(1);
    window.setMinimumSize(640, 480);
    window.setContentSize(1440, 900);
  });
  const directory = join(home, 'Atlas');
  mkdirSync(directory);
  const project = await win.evaluate(async (path) => {
    const created = await window.cc.projects.add(path);
    if (!created.ok) throw new Error(created.message);
    return created.value.id;
  }, realpathSync(directory));
  const targets = new Targets();
  const target = 'studio-linux';
  const revision = targets.add(
    { id: target, project, provider: 'fixture', account: 'demo', settings: {} },
    {
      identity: 'fixture',
      description: 'Team machine',
      nativeThread: true,
      submit: async () => 'work',
      stop: async () => {},
      observe: async () => ({ state: 'running' }),
      previews: async () => [
        'I found two changes missing from the setup guide. I’m checking the examples against the new defaults.'
      ],
      machine: {
        leaseMinutes: 10,
        checkpointFork: true,
        persistentCheckout: true,
        describe: () => ({ hostId: 'private-host', projectId: 'private-project', leaseExpires: Date.now() + 600000 }),
        create: async () => 'demo-machine',
        inspect: async () => 'ready',
        reconcile: async () => 'demo-machine',
        suspend: async () => {},
        resume: async () => {},
        release: async () => {},
        artifact: async () => Buffer.from('')
      }
    }
  );
  const binding = { projectId: randomUUID(), audience: randomUUID(), revision };
  const people = ['Ari Chen', 'Maya Roy', 'Leo Martin', 'Jo Park'].map((name, i) => ({
    grantId: randomUUID(),
    userId: name.split(' ')[0].toLowerCase(),
    name,
    scope: i === 3 ? 'review' : 'run'
  }));
  const keys = people.map(() => `zrw_${randomBytes(32).toString('hex')}`);
  const expires = Date.now() + 600000;
  let unavailable = false;
  let loseNextComment = false;
  const hashes = keys.map((key) => createHash('sha256').update(key).digest('hex'));
  const worker = new RemoteWorker(
    ':memory:',
    targets,
    2,
    24,
    undefined,
    [],
    {
      ...binding,
      origin: 'https://connect.invalid',
      target,
      execution: true,
      dailyLimit: 5,
      machineGrants: people.slice(0, 3).map((p) => p.grantId),
      peerLimit: 1
    },
    async (_, init) => {
      if (unavailable) return new Response(null, { status: 503 });
      const person = people[hashes.indexOf(JSON.parse(String(init!.body)).hash)];
      if (!person) return new Response(null, { status: 403 });
      return Response.json({
        grantId: person.grantId,
        userId: person.userId,
        scope: person.scope,
        ...binding,
        clientProject: project,
        expires,
        people
      });
    }
  );
  // Drop the reply after the real controller transaction has committed.
  const handle = worker.team!.request.bind(worker.team!);
  worker.team!.request = async (token, input, signal) => {
    const result = await handle(token, input, signal);
    if (loseNextComment && (input as { command?: { action?: string } }).command?.action === 'comment') {
      loseNextComment = false;
      unavailable = true;
      throw new Error('Simulated lost acknowledgement');
    }
    return result;
  };
  const server = consoleServer(worker, randomBytes(32).toString('hex'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const id = randomUUID();
  const call = (index: number, command: object) => worker.team!.request(keys[index], { project, target, command });
  const edit = (index: number, action: string, version: number, fields: object) =>
    call(index, { action, id, version, requestId: randomUUID(), ...fields });
  const shot = async (name: string) => {
    const path = testInfo.outputPath(name + '.png');
    await win.screenshot({ path });
    if (process.env.ZANA_TEAM_CAPTURE) copyFileSync(path, join(process.env.ZANA_TEAM_CAPTURE, name + '.png'));
  };
  try {
    for (const title of ['Plan the next milestone', 'Check API examples', 'Localize onboarding']) {
      await call(0, { action: 'create', requestId: randomUUID(), title });
    }
    await call(0, { action: 'create-machine', requestId: id, title: 'Prepare the release guide' });
    for (let i = 1; i < people.length; i++) await edit(0, 'share', i, { userId: people[i].userId });
    await edit(0, 'run-machine', 4, { text: 'Compare the guide with the last release. Flag missing steps.' });
    await worker.tick();
    await edit(0, 'queue-machine', 5, { text: 'Review the final copy.' });
    await edit(1, 'comment', 6, { text: 'Can I answer questions about the screenshots?' });
    await edit(3, 'comment', 7, { text: 'I’ll check the steps on my phone.' });
    await edit(2, 'comment', 8, { text: 'The setup section is ready for review.' });
    for (const index of [1, 3]) await call(index, { action: 'open', id });
    await expect
      .poll(() => win.evaluate(async () => (await window.cc.pluginApps.list()).find((row) => row.id === 'remote-work')?.status), {
        timeout: 60000
      })
      .toBe('running');
    await win.evaluate((settings) => window.cc.pluginApps.setSettings('remote-work', settings), {
      teamClient: JSON.stringify({ project, port, grants: [{ target, secret: keys[0] }] }),
      // CLI work is separately configured. Verify the built CLI over real
      // desktop plugin discovery and the local controller, under this test home.
      port,
      agentKey: JSON.stringify([{ target, secret: keys[0] }])
    });
    const { cli } = desktopCommands(home, project, win.url());
    expect(await cli('team', 'receipt', id, id)).toMatchObject({ ok: true, team: { id, operation: id, confirmed: true } });
    expect(await cli('team', 'receipt', id, randomUUID())).toMatchObject({ ok: true, team: { confirmed: false } });
    await win.addLocatorHandler(win.getByRole('button', { name: 'Dismiss tutorial hint', exact: true }), (hint) => hint.click());
    await win.getByRole('button', { name: 'Project actions for Atlas', exact: true }).click();
    await win.locator('.project-menu').getByRole('button', { name: 'Shared threads', exact: true }).click();
    await expect(win.locator('.rw-rooms').getByLabel('Search shared threads')).toBeVisible();
    await win
      .getByRole('button', { name: /^Back( to all projects)?$/ })
      .first()
      .click();
    await win.locator('.nav-item', { hasText: 'Remote work' }).first().click();
    const shortcut = win.getByRole('button', { name: /Open shared threads/ });
    await expect(shortcut).toBeVisible();
    await expect(win.getByText(/Unable to connect/)).toHaveCount(0);
    await shot('Remote');
    if (capture) {
      await win.screencast.start({ path: join(capture, 'Desktop.webm'), size: { width: 1440, height: 900 }, quality: 94 });
      await pause();
    }
    await shortcut.click();
    const rooms = win.locator('.rw-rooms:visible');
    await expect(rooms.getByLabel('Search shared threads')).toBeVisible();
    await pause();
    const button = (name: string) => rooms.getByRole('button', { name, exact: true });
    await rooms.getByRole('button', { name: /Prepare the release guide/ }).click();
    await expect(rooms.getByText(/I found two changes/)).toBeVisible();
    await shot('Project');
    await pause(2300);
    await button('Older activity').click();
    await expect(button('Latest')).toBeVisible();
    await pause(1800);
    await button('Latest').click();
    await pause(900);
    await button('Members · 4').click();
    await expect(rooms.getByText('Maya Roy', { exact: true }).last()).toBeVisible();
    await shot('Members');
    await pause(2400);
    await button('Edit access for Maya Roy').click();
    await rooms.getByLabel('Answer questions').check();
    await shot('Access');
    await pause(2400);
    await button('Save controls').click();
    const sheet = () => app.electron.windows().find((page) => page.url().startsWith('data:text/html'));
    await expect.poll(() => Boolean(sheet())).toBe(true);
    if (capture) {
      await sheet()!.screenshot({ path: join(capture, 'Approval.png') });
      await pause(2000);
    }
    await sheet()!.getByRole('button', { name: 'Set run controls' }).click();
    await expect(button('Edit access for Maya Roy')).toBeVisible();
    await expect(rooms.locator('.rr-person').filter({ hasText: 'Maya Roy' })).toContainText('Answer questions');
    await pause();
    await button('Close').click();
    await rooms.getByLabel('Thread comment').fill('Please check the mobile layout too.');
    await pause(1750);
    unavailable = true;
    await button('Refresh').click();
    await expect(rooms.getByText('Connection interrupted')).toBeVisible();
    await expect(rooms.getByLabel('Thread comment')).toHaveCount(0);
    await expect(rooms).not.toContainText('Prepare the release guide');
    await shot('Disconnected');
    await pause(2250);
    unavailable = false;
    await button('Refresh').click();
    await expect(rooms.getByLabel('Thread comment')).toHaveValue('Please check the mobile layout too.');
    await shot('Restored');
    await pause(1400);
    await button('Post').click();
    await expect.poll(() => Boolean(sheet())).toBe(true);
    if (capture) {
      await sheet()!.screenshot({ path: join(capture, 'Post.png') });
      await pause(1700);
    }
    loseNextComment = true;
    await sheet()!.getByRole('button', { name: 'Post comment' }).click();
    await expect(rooms.getByText('Connection interrupted')).toBeVisible();
    await pause(1700);
    unavailable = false;
    await button('Refresh').click();
    await expect(rooms.getByText('Change confirmed. No need to send it again.')).toBeVisible();
    await expect(rooms.getByLabel('Thread comment')).toHaveValue('');
    await expect(button('Post')).toBeDisabled();
    expect(await call(0, { action: 'open', id })).toMatchObject({ version: 11 });
    await shot('Recovered');
    await pause(2750);
    await expect(rooms.getByText('Please check the mobile layout too.', { exact: true })).toBeVisible();
    await shot('Conversation');
    await edit(1, 'comment', 11, { text: 'Confirmed on mobile.' });
    await expect(rooms.getByText('Confirmed on mobile.')).toBeVisible({ timeout: 25000 });
    await pause(1800);
    await button('Hide').click();
    await expect(rooms.getByText('Confirmed on mobile.')).toHaveCount(0);
    await pause(800);
    await win.evaluate(async (projectId) => {
      const response = await fetch('/api/v1/threads', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId,
          providerId: 'fake',
          title: 'Draft the release notes',
          input: 'Help me review this release privately.'
        })
      });
      if (!response.ok) throw new Error('Private thread failed');
      const body = await response.json();
      window.history.pushState({}, '', '/threads/' + (body.thread ?? body.value).id);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, project);
    const shareHeader = win.getByTestId('plugin-thread-header-actions').getByRole('button', { name: 'Share', exact: true });
    await expect(shareHeader).toBeVisible();
    await pause(1600);
    await shareHeader.click();
    await expect(rooms.getByRole('heading', { name: 'Share from this thread' })).toBeVisible();
    await expect(rooms.getByLabel('Shared title')).toHaveValue('');
    await button('Cancel').click();
    await expect(rooms.getByLabel('Shared title')).toHaveCount(0);
    await shareHeader.click();
    await rooms.getByLabel('Shared title').fill('Mobile review');
    await button('Project member').click();
    await win.getByRole('option', { name: /Maya Roy/ }).click();
    await rooms.getByLabel('Shared message').fill('Could you verify the setup steps on mobile?');
    await shot('Share');
    await pause(3000);
    await button('Review sharing').click();
    await expect.poll(() => Boolean(sheet())).toBe(true);
    const dialog = sheet()!;
    await expect(dialog.getByText('Could you verify the setup steps on mobile?', { exact: true })).toBeVisible();
    await expect(dialog.locator('body')).not.toContainText('Help me review this release privately.');
    if (capture) await dialog.screenshot({ path: join(capture, 'ShareApproval.png') });
    await pause(2000);
    await dialog.getByRole('button', { name: 'Share thread' }).click();
    await expect(rooms.getByRole('heading', { name: 'Mobile review' })).toBeVisible();
    await expect(button('Members · 2')).toBeVisible();
    const list = (await call(1, { action: 'list' })) as { threads: { id: string; title: string }[] };
    const sharedId = list.threads.find((t) => t.title === 'Mobile review')!.id;
    const shared = await call(1, { action: 'open', id: sharedId });
    expect(JSON.stringify(shared)).toContain('Could you verify the setup steps on mobile?');
    expect(JSON.stringify(shared)).not.toMatch(/Draft the release notes|Help me review this release privately/);
    await expect(call(2, { action: 'open', id: sharedId })).rejects.toThrow();
    await call(1, {
      action: 'comment',
      id: sharedId,
      version: 1,
      requestId: randomUUID(),
      text: 'I checked the guide. Both steps work.'
    });
    await expect(rooms.getByText('I checked the guide. Both steps work.')).toBeVisible({ timeout: 25000 });
    await shot('Linked');
    await pause(2100);
    await button('← Threads').click();
    await expect(button('Open linked thread')).toBeVisible();
    await shareHeader.click();
    await expect(rooms.getByRole('heading', { name: 'Mobile review' })).toBeVisible();
    await openThreadToolLauncher(win);
    const launcher = win.getByTestId('thread-new-tab-page');
    const tool = launcher.getByRole('button', { name: 'Shared threads', exact: true });
    await expect(tool).toBeVisible();
    await pause(1500);
    await tool.click();
    await rooms.getByRole('button', { name: /Prepare the release guide/ }).click();
    await expect(rooms.getByText('Confirmed on mobile.', { exact: true })).toBeVisible();
    await expect(rooms).not.toContainText('Help me review this release privately.');
    await shot('Dock');
    await pause(3600);
    await button('Members · 4').click();
    await expect(button('Edit access for Maya Roy')).toBeVisible();
    await shot('DockMembers');
    await pause(2200);
    await button('Close').click();
    await pause(1400);
    if (capture) await win.screencast.stop();
    await native.evaluate((w) => w.setContentSize(1040, 710));
    await expect(rooms.getByLabel('Thread comment')).toBeVisible();
    await expect.poll(() => rooms.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await button('← Threads').click();
    await expect(rooms.getByLabel('Search shared threads')).toBeVisible();
    await button('New thread').click();
    await rooms.getByLabel('Thread title').fill('Quarterly forecasts');
    await button('Create thread').click();
    await expect.poll(() => Boolean(sheet())).toBe(true);
    await sheet()!.getByRole('button', { name: 'Create shared thread' }).click();
    await expect(rooms.getByRole('heading', { name: 'Quarterly forecasts' })).toBeVisible();
    await button('Share thread').click();
    await button('Add Jo Park').click();
    await expect.poll(() => Boolean(sheet())).toBe(true);
    await sheet()!.getByRole('button', { name: 'Share thread' }).click();
    await expect(button('Remove Jo Park')).toBeVisible();
    await button('Remove Jo Park').click();
    await expect.poll(() => Boolean(sheet())).toBe(true);
    await sheet()!.getByRole('button', { name: 'Remove member' }).click();
    await expect(button('Add Jo Park')).toBeVisible();
    await button('Close').click();
    await button('Send to').click();
    await win.getByRole('option', { name: 'Ask agent' }).click();
    await rooms.getByLabel('Instructions for the agent').fill('Summarize the forecast');
    await button('Run').click();
    await expect.poll(() => Boolean(sheet())).toBe(true);
    await sheet()!.getByRole('button', { name: 'Cancel' }).click();
    await expect(rooms.getByText('Cancelled. No changes made.')).toBeVisible();
    await expect(rooms.getByLabel('Instructions for the agent')).toHaveValue('Summarize the forecast');
    hashes[0] = '';
    await button('Refresh').click();
    await expect(rooms.getByRole('alert')).toBeVisible();
    await expect(rooms).not.toContainText('Quarterly forecasts');
  } catch (error) {
    await shot('Failure').catch(() => {});
    throw error;
  } finally {
    if (capture) await win.screencast.stop().catch(() => {});
    server.close();
    server.closeAllConnections();
    worker.close();
  }
});
