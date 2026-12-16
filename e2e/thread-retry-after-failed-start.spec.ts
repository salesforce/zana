import { test, expect } from './fixtures/app.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

test.use({ launchEnv: { ZCC_FAKE_PROVIDER: '1' }, initialConfig: { sponsorPromptDismissed: true } });

test('a thread whose first start failed starts fresh on the next message instead of not_resumable', async ({ app, home }) => {
  test.setTimeout(120_000);
  const win = app.window;
  const root = join(home, 'retry-start-project');
  mkdirSync(root);
  const projectId = await win.evaluate(async path => {
    const response = await fetch('/api/v1/projects', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path })
    });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).project.id as string;
  }, root);

  // The fake provider fails exactly one thread/start while this file exists, then consumes it.
  mkdirSync(join(home, '.zcc'), { recursive: true });
  writeFileSync(join(home, '.zcc', 'fake-fail-start-once'), '');
  const threadId = await win.evaluate(async projectId => {
    const response = await fetch('/api/v1/threads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, providerId: 'fake', title: 'Failed first start', input: 'First attempt' })
    });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).thread.id as string;
  }, projectId);

  const read = (id: string) => win.evaluate(async id => {
    const { thread } = await (await fetch(`/api/v1/threads/${id}`)).json();
    const { events } = await (await fetch(`/api/v1/threads/${id}/events?limit=200`)).json();
    return { status: thread.status as string, providerThreadId: (thread.providerThreadId ?? null) as string | null, types: events.map((e: { type: string }) => e.type) as string[], rejected: events.filter((e: { type: string }) => e.type === 'client/turn/rejected').map((e: unknown) => JSON.stringify(e)) as string[] };
  }, id);

  await expect.poll(async () => (await read(threadId)).status).toBe('error');
  const failed = await read(threadId);
  expect(failed.providerThreadId).toBeNull();
  expect(failed.types).not.toContain('thread.started');
  expect(failed.rejected).toHaveLength(1); // the scripted first-start failure

  await win.evaluate(id => { history.pushState({}, '', `/threads/${id}`); dispatchEvent(new PopStateEvent('popstate')); }, threadId);
  const detail = win.getByTestId('thread-detail');
  await detail.getByTestId('thread-command-input').fill('Second attempt');
  await detail.getByTestId('thread-command-send').click();

  await expect(detail.getByTestId('thread-timeline')).toContainText('Response to: Second attempt');
  await expect.poll(async () => (await read(threadId)).status).toBe('idle');
  const recovered = await read(threadId);
  expect(recovered.providerThreadId).toBeTruthy();
  // Fresh thread.start (not turn.submit/resume): the host reports a new session.
  expect(recovered.types).toContain('thread.started');
  // Only the original failure was rejected; the follow-up was not (previously: not_resumable).
  expect(recovered.rejected).toHaveLength(1);
  expect(recovered.rejected.join('\n')).not.toContain('not_resumable');
});
