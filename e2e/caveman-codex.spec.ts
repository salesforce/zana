import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './fixtures/app.js';
import {
  addProject,
  prepareScriptedCodex,
  waitForRunning,
} from './fixtures/aida-p2.js';
import { writeAppConfig } from './fixtures/app-config.js';
import { waitForThreadProvider } from './fixtures/thread-providers.js';
import { rules } from '../plugins/caveman/model.js';

const logName = 'caveman-requests.jsonl';
test.use({
  launchEnv: async ({ home }, use) => {
    const log = join(home, logName);
    const codex = prepareScriptedCodex(home, log);
    // Preserve the shared isolated app defaults, including the CI worker configuration.
    writeAppConfig(home, { sponsorPromptDismissed: true, ...codex });
    if (typeof codex.codexBinary !== 'string') throw new Error('Missing scripted Codex executable');
    const bin = dirname(codex.codexBinary);
    const shellInit = `export PATH='${bin.replaceAll("'", "'\\''")}':"$PATH"\n`;
    for (const name of ['.zshrc', '.bashrc', '.bash_profile']) writeFileSync(join(home, name), shellInit);
    const turns = [1, 2, 3, 4].map((n) => {
      // The scripted app-server replaces this field with its own session ID.
      const threadId = 'fixture';
      const turnId = 'turn-fx-' + n;
      const last = {
        inputTokens: 500,
        cachedInputTokens: 440,
        outputTokens: 23,
        reasoningOutputTokens: 6,
        totalTokens: 523,
      };
      const total = Object.fromEntries(Object.entries(last).map(([k, v]) => [k, v * n]));
      return [
        { method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress' } } },
        {
          method: 'item/completed',
          params: {
            threadId,
            turnId,
            item: { type: 'agentMessage', id: 'reply-' + n, text: 'Fixture complete' },
          },
        },
        {
          method: 'thread/tokenUsage/updated',
          params: { threadId, turnId, tokenUsage: { last, total, modelContextWindow: 128000 } },
        },
        { method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } },
      ];
    });
    writeFileSync(
      join(home, 'p2-codex-script.json'),
      JSON.stringify({ modelId: 'p2-codex', requestLogPath: log, turns }),
    );
    // Use the compiled provider and plugin from this test's private build.
    // Other bundled plugins and their startup work are outside this scenario.
    const buildRoot = process.env.ZCC_E2E_APP_ROOT ?? fileURLToPath(new URL('../', import.meta.url));
    const plugins = join(home, 'caveman-plugins');
    const extensions = join(home, 'empty-extensions');
    mkdirSync(extensions);
    for (const id of ['provider-codex', 'caveman']) {
      cpSync(join(buildRoot, 'plugins', id), join(plugins, id), {
        recursive: true,
        filter: path => !path.split(sep).includes('node_modules'),
      });
    }
    await use({
      PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
      ZDOTDIR: home,
      ZCC_BUNDLED_PLUGINS_DIR: plugins,
      ZCC_BUNDLED_EXTENSIONS_DIR: extensions,
      ZCC_OFFICIAL_MARKETPLACE_URL: 'off',
      ZCC_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD: '0',
    });
  },
});

test('Caveman stays Project scoped and accounts for cumulative Codex usage over two turns', async ({
  app,
  home,
}) => {
  test.setTimeout(150000);
  const win = app.window;
  const current = await addProject(win, join(home, 'active-project'));
  const other = await addProject(win, join(home, 'control-project'));
  await waitForRunning(win, ['provider-codex']);
  await waitForThreadProvider(win, 'codex');
  const action = (projectId: string, mode?: string) =>
    win.evaluate(
      ({ projectId, mode }) =>
        window.cc.pluginApps.callRpc('caveman', 'project', { projectId, op: mode ? 'mode' : 'stats', mode }),
      { projectId, mode },
    );
  const idle = async (id: string) =>
    expect
      .poll(
        () =>
          win.evaluate(async (id) => (await (await fetch('/api/v1/threads/' + id)).json()).thread.status, id),
        { timeout: 30000 },
      )
      .toBe('idle');
  async function start(projectId: string) {
    const id = await win.evaluate(async (projectId) => {
      const response = await fetch('/api/v1/threads', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId,
          providerId: 'codex',
          input: 'Return the fixture status.',
          permissionMode: 'accept-edits',
        }),
      });
      if (!response.ok) throw Error('Fixture launch failed ' + response.status);
      return (await response.json()).thread.id as string;
    }, projectId);
    await idle(id);
    return id;
  }
  // Never return full instructions, credentials or unrelated context in assertions.
  const modes = () =>
    readFileSync(join(home, logName), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((r) => r.method === 'thread/start')
      .map((r) => {
        const text = String(r.params.developerInstructions ?? '');
        if (!text.includes(rules.concise)) return 'off';
        if (text.split(rules.concise).length !== 2) return 'duplicate';
        return text.includes(rules.compact) ? 'compact' : 'concise';
      });
  await start(current);
  expect(
    await win.evaluate(() => window.cc.extensions.install({ kind: 'bundled', id: 'caveman' })),
  ).toMatchObject({ ok: true });
  await waitForRunning(win, ['caveman']);
  await start(current);
  expect(await action(current)).toMatchObject({ mode: 'off', measured: 0 });
  await action(current, 'compact');
  const first = await start(current);
  await expect
    .poll(() => action(current), { timeout: 15000 })
    .toMatchObject({ measured: 1, fresh: 60, cached: 440, output: 23, reasoning: 6 });
  await win.evaluate(async (id) => {
    const response = await fetch('/api/v1/threads/' + id + '/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: 'Repeat the fixture.' }),
    });
    if (!response.ok) throw Error('Second fixture turn failed ' + response.status);
  }, first);
  await idle(first);
  await expect
    .poll(() => action(current), { timeout: 15000 })
    .toMatchObject({ measured: 1, fresh: 120, cached: 880, output: 46, reasoning: 12 });
  await start(other);
  expect(await action(other)).toMatchObject({ mode: 'off', measured: 0 });
  await action(current, 'concise');
  await start(current);
  await action(current, 'off');
  await start(current);
  expect(modes()).toEqual(['off', 'off', 'compact', 'off', 'concise', 'off']);
});
