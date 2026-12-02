import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/app.js';
import { captureElectronScreenshot } from './fixtures/native-screenshot.js';

test.use({ initialConfig: { sponsorPromptDismissed: true, defaultThreadProviderId: 'fake' }, launchEnv: { ZCC_FAKE_PROVIDER: '1', ZCC_E2E_PEER_BOOT_KEY_HEX: randomBytes(32).toString('hex') } });

async function route(page: Page, path: string) {
  await page.evaluate(path => { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate')); }, path);
}

/** Call a plugin agent tool as the host daemon does for a running turn. */
function toolCaller(page: Page, home: string) {
  const origin = new URL(page.url()).origin;
  const auth = JSON.parse(readFileSync(join(home, '.zcc', 'auth.json'), 'utf8')) as { hostId: string; hostKey: string };
  let n = 0;
  return async (threadId: string, tool: string, args: Record<string, unknown>) => {
    const deadline = Date.now() + 60_000;
    for (;;) {
      n += 1;
      const res = await fetch(`${origin}/internal/hosts/tool-call`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.hostKey}`, 'x-zcc-host-id': auth.hostId },
        body: JSON.stringify({ sessionId: threadId, threadId, providerThreadId: threadId, turnId: `e2e-turn-${n}`, callId: `e2e-call-${n}`, tool, arguments: args })
      });
      const body = await res.json() as { success?: boolean; contentItems?: Array<{ text?: string }> };
      const text = (body.contentItems ?? []).map(i => i.text ?? '').join('\n');
      if (!text.includes('plugin tool policy not ready') || Date.now() > deadline) return { success: body.success, text };
      await new Promise(r => setTimeout(r, 1_000));
    }
  };
}

test('a local topic delegates once to a child with the originating turn’s provider and permission mode', async ({ app, home }) => {
  test.setTimeout(120_000);
  const page = app.window;
  const base = new URL('/api/v1/', page.url()).href;
  const rpc = async (method: string, args: Record<string, unknown>) => {
    const response = await page.request.post(base + 'plugin-apps/bots/rpc', { data: { method, args } });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).value;
  };
  const workspace = join(home, 'topic-requests');
  mkdirSync(workspace);
  const registration = await page.request.post(base + 'projects', { data: { path: workspace } });
  const projectId = (await registration.json()).project.id;
  const bot = 'topic-worker';
  // A worker inheriting the machine default would elevate the explicitly restricted parent turn.
  await page.evaluate(() => window.cc.config.set({ defaultThreadPermissionMode: 'full' }));
  await rpc('create', { name: 'Topic Worker', projectId, providerId: 'fake' });
  const { threadId: source } = await rpc('createTopic', { bot, requestId: randomUUID(), title: 'Briefing' });
  const args = { title: 'Prepare deck', prompt: 'Prepare a local briefing', requestId: randomUUID() };
  const encoded = Buffer.from(JSON.stringify(args)).toString('base64url');
  const sourceTurn = await page.request.post(base + `threads/${source}/send`, { data: {
    input: `Delegate the briefing call_tool:bot_job_start tool_args:${encoded}`, permissionMode: 'accept-edits'
  } });
  expect(sourceTurn.ok(), await sourceTurn.text()).toBe(true);
  await expect.poll(async () => (await rpc('jobs', { bot })).length, { timeout: 45_000 }).toBe(1);
  const [{ threadId: child }] = await rpc('jobs', { bot });
  const get = async (id: string) => (await (await page.request.get(base + 'threads/' + id)).json()).thread;
  await expect.poll(async () => (await get(child)).status, { timeout: 45_000 }).toBe('idle');
  const origin = await get(source);
  expect(await get(child)).toMatchObject({ parentThreadId: source, hostId: origin.hostId, projectId, providerId: origin.providerId });
  const childRequests = async () => {
    const events = (await (await page.request.get(base + `threads/${child}/events?limit=250`)).json()).events;
    return events.filter((row: { type: string }) => row.type === 'client/turn/requested').map((row: { data?: unknown; payload?: unknown }) => row.data ?? row.payload);
  };
  await expect.poll(childRequests, { timeout: 15_000 }).toEqual([
    expect.objectContaining({ execution: expect.objectContaining({ permissionMode: 'accept-edits' }),
      input: expect.arrayContaining([expect.objectContaining({ text: 'Prepare a local briefing' })]) })
  ]);
  const replay = await toolCaller(page, home)(source, 'bot_job_start', args);
  expect(replay.success, replay.text).toBe(true);
  expect(JSON.parse(replay.text).threadId).toBe(child);
  expect(await rpc('jobs', { bot })).toHaveLength(1);
  expect(await childRequests()).toHaveLength(1);
  await expect.poll(async () => {
    const { events } = await (await page.request.get(base + `threads/${source}/events?limit=250`)).json();
    return events.filter((event: { type: string }) => event.type === 'client/turn/requested')
      .flatMap((event: { data?: any; payload?: any }) => (event.data ?? event.payload).input)
      .filter((part: { text?: string }) => part.text?.includes('@thread:' + child + ' completed:'))
      .map((part: { text: string }) => part.text);
  }, { timeout: 15_000 }).toEqual([expect.stringContaining('Response to:')]);
});

test('a scheduled topic AI routine retains the permissions of the turn that scheduled it', async ({ app, home }) => {
  const page = app.window;
  const base = new URL('/api/v1/', page.url()).href;
  const rpc = async (method: string, args: Record<string, unknown>) => {
    const response = await page.request.post(base + 'plugin-apps/bots/rpc', { data: { method, args } });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).value;
  };
  const path = join(home, 'schedule-project');
  mkdirSync(path);
  const registered = await page.request.post(base + 'projects', { data: { path } });
  const projectId = (await registered.json()).project.id;
  const bot = 'schedule-bot';
  await rpc('create', { name: 'Schedule bot', projectId, providerId: 'fake' });
  const { threadId } = await rpc('createTopic', { bot, title: 'Agenda', requestId: randomUUID() });
  const events = async (id: string) => (await (await page.request.get(base + 'threads/' + id + '/events?limit=250')).json()).events as
    Array<{ type: string; data?: { execution?: { permissionMode?: string } }; payload?: { execution?: { permissionMode?: string } } }>;
  const send = async (input: string, permissionMode: string, completed: number) => {
    const response = await page.request.post(base + 'threads/' + threadId + '/send', { data: { input, permissionMode } });
    expect(response.ok(), await response.text()).toBe(true);
    await expect.poll(async () => (await events(threadId)).filter(event => ['turn/completed', 'turn.completed'].includes(event.type)).length).toBe(completed);
  };
  await send('Prepare a low-permission briefing', 'accept-edits', 1);
  await rpc('addRoutine', { bot, topicThreadId: threadId, routine: { name: 'Agenda brief', prompt: 'Prepare the agenda', cron: '0 9 * * *', enabled: false } });
  await send('Use full mode for this separate conversation turn', 'full', 2);
  const { threadId: child } = await rpc('runRoutine', { bot, routineId: 'agenda-brief' });
  await expect.poll(async () => (await events(child)).filter(event => event.type === 'client/turn/requested')
    .map(event => (event.data ?? event.payload)?.execution?.permissionMode)).toEqual(['accept-edits']);

  await rpc('addRoutine', { bot, topicThreadId: threadId, routine: { name: 'Full snapshot', prompt: 'Prepare the agenda', cron: '0 9 * * *', enabled: false } });
  await send('Return to my restricted permissions', 'accept-edits', 3);
  const denied = await toolCaller(page, home)(threadId, 'bot_routines', { action: 'run', routine: 'full-snapshot' });
  expect(denied.success).toBe(false);
  expect(denied.text).toContain('higher permissions than the current topic turn');
});

test('first bot contact sends without approval and replies reach running and idle threads with attribution', async ({ app, home }, testInfo) => {
  test.setTimeout(240_000);
  const page = app.window;
  await expect(page.getByRole('button', { name: 'Organize bots', exact: true })).toBeVisible({ timeout: 45_000 });

  const rpc = async (method: string, args: Record<string, unknown>) => {
    const res = await page.request.post(new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href, { data: { method, args } });
    expect(res.ok(), await res.text()).toBe(true);
    return (await res.json()).value;
  };
  const path = join(home, 'reply-project');
  mkdirSync(path);
  const projectId = (await (await page.request.post(new URL('/api/v1/projects', page.url()).href, { data: { path } })).json()).project.id;
  await rpc('create', { name: 'Demo Tester', projectId, providerId: 'fake', color: '#7c5cff' });

  // Thread A: an ordinary conversation with a long-running turn.
  const created = await page.request.post(new URL('/api/v1/threads', page.url()).href, { data: { projectId, providerId: 'fake', title: 'Release check', input: 'delay:25000 Work on the release' } });
  expect(created.ok(), await created.text()).toBe(true);
  const a = (await created.json()).thread.id as string;
  const api = (id: string) => new URL(`/api/v1/threads/${id}`, page.url()).href;
  const thread = async (id: string) => (await (await page.request.get(api(id))).json()).thread;
  await expect.poll(async () => (await thread(a)).status, { timeout: 30_000 }).toBe('active');
  await route(page, '/threads/' + a);

  // First contact opens bot thread B and unlocks bot_reply.
  const call = toolCaller(page, home);
  const sendResult = await call(a, 'bot_send', { bot: 'Demo Tester', message: 'Please say hi.' });
  expect(sendResult.success, sendResult.text).toBe(true);
  expect(app.electron.windows().filter(w => w !== page && w.url().startsWith('data:text/html'))).toHaveLength(0);
  const delivery = JSON.parse(sendResult.text) as { threadId: string; createdMainThread: boolean };
  expect(delivery.createdMainThread).toBe(true);
  const b = delivery.threadId;

  // B replies while A's turn is still running.
  expect((await thread(a)).status).toBe('active');
  const reply = await call(b, 'bot_reply', { threadId: a, message: "Hi! I'm Demo Tester, a friendly read-only test bot." });
  expect(reply.success, reply.text).toBe(true);

  const events = async (id: string) => (await (await page.request.get(api(id) + '/events?limit=500')).json()).events as Array<{ type: string; data?: any; payload?: any }>;
  const sourced = async () => (await events(a)).filter(e => e.type === 'client/turn/requested' && (e.data ?? e.payload)?.messageSource);
  await expect.poll(async () => (await sourced()).length, { timeout: 15_000 }).toBe(1);
  const steer = (await sourced())[0]!;
  const data = steer.data ?? steer.payload;
  expect(data.messageSource).toMatchObject({ pluginId: 'bots', kind: 'bot', label: 'Demo Tester', color: '#7c5cff', threadId: b, detail: 'replied' });
  expect(data.target.kind).toBe('steer');
  expect(data.input[0]).toMatchObject({ text: '[Reply from bot Demo Tester]', visibility: 'agent-only' });
  // Nothing waits behind "Send now".
  const timeline = page.getByTestId('thread-timeline');
  const botRow = timeline.locator('.thread-timeline-row.is-sourced');
  await expect(botRow).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Send now' })).toHaveCount(0);
  const header = botRow.getByTestId('thread-message-source');
  await expect(header).toContainText('Demo Tester');
  await expect(header).toContainText('Bot');
  await expect(header).toContainText('replied');
  await expect(botRow).not.toContainText('[Reply from bot');
  await expect(botRow.getByTestId('thread-edit-message')).toHaveCount(0);
  // The accent bar is wider than the ordinary 1px border (zoom scales the exact value).
  expect(parseFloat(await botRow.locator('.thread-timeline-bubble').evaluate(el => getComputedStyle(el).borderLeftWidth))).toBeGreaterThan(2);
  await captureElectronScreenshot(app.electron, page, testInfo.outputPath('bot-reply-steer.png'));

  // Once A is idle, a second reply starts a new turn instead of queueing.
  await expect.poll(async () => (await thread(a)).status, { timeout: 60_000 }).toBe('idle');
  const again = await call(b, 'bot_reply', { threadId: a, message: 'One more thing: all checks pass.' });
  expect(again.success, again.text).toBe(true);
  await expect.poll(async () => (await sourced()).length, { timeout: 15_000 }).toBe(2);
  expect(((await sourced())[1]!.data ?? (await sourced())[1]!.payload).target.kind).toBe('new-turn');
  await expect(botRow).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Send now' })).toHaveCount(0);
  await expect.poll(async () => (await thread(a)).status, { timeout: 60_000 }).toBe('idle');
  await expect(timeline).toContainText('Response to:');
  await captureElectronScreenshot(app.electron, page, testInfo.outputPath('bot-reply-idle.png'));
});
