import { existsSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createServerBridgeClient } from '../../../apps/server/src/services/providers/server-bridge-client.ts';

vi.mock('../../../apps/server/src/services/providers/server-bridge-client.ts', () => ({
  createServerBridgeClient: vi.fn(),
}));
// CI runs before packaging. Use a harmless stand-in for the bytes being hashed.
vi.mock('node:fs/promises', async (original) => {
  const fs = await original();
  return {
    ...fs,
    readFile: (path, ...args) =>
      String(path).endsWith('host.js')
        ? Promise.resolve(Buffer.from('// fixture'))
        : fs.readFile(path, ...args),
  };
});

const originalExitCode = process.exitCode;
const originalArgv = process.argv;
let output;
beforeEach(() => {
  vi.resetModules();
  createServerBridgeClient.mockReset();
  output = vi.spyOn(console, 'log').mockImplementation(() => {});
  for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'ACCOUNT_CONFIRMED'])
    vi.stubEnv('ZANA_TEST_' + key, undefined);
});
afterEach(() => {
  process.exitCode = originalExitCode;
  process.argv = originalArgv;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function run(...args) {
  process.argv = ['node', 'native.mjs', ...args];
  await import('./native.mjs');
  return JSON.parse(output.mock.calls.at(-1)[0]);
}

it('checks only dedicated test credentials without launching the host or disclosing values', async () => {
  vi.stubEnv('ZANA_TEST_ANTHROPIC_API_KEY', 'private-fixture');
  vi.stubEnv('OPENAI_API_KEY', 'general-fixture');
  vi.stubEnv('ZANA_TEST_GEMINI_API_KEY', '  ');
  const report = await run('--preflight', '--live');
  expect(report.map((row) => row.status)).toEqual([
    'blocked',
    'account present, authorization unverified',
    'blocked',
  ]);
  expect(report.every((row) => row.cleanup && row.mode === 'preflight')).toBe(true);
  expect(JSON.stringify(report)).not.toContain('private-fixture');
  expect(createServerBridgeClient).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

it.each([
  [['--live', '--simulate'], 'Choose simulated or live'],
  [['--live'], 'Choose a provider'],
  [['--live', 'openai'], 'confirm a budgeted'],
])('refuses unsafe invocation %j', async (args, message) => {
  await expect(run(...args)).rejects.toThrow(message);
  expect(createServerBridgeClient).not.toHaveBeenCalled();
});

it('blocks a missing dedicated key even with budget approval', async () => {
  vi.stubEnv('ZANA_TEST_ACCOUNT_CONFIRMED', 'non-production-with-budget');
  expect(await run('--live', 'google')).toMatchObject([{ provider: 'google', status: 'blocked' }]);
  expect(createServerBridgeClient).not.toHaveBeenCalled();
});

function fakeHost({ image = false, interrupt = true, changeIdentity = false, overload = false } = {}) {
  let seed;
  const close = vi.fn(async () => {});
  createServerBridgeClient.mockImplementation(async ({ env, onEvent, onToolCall, onSearchPermit }) => {
    const provider = { OPENAI_API_KEY: 'openai', ANTHROPIC_API_KEY: 'anthropic', GEMINI_API_KEY: 'google' }[
      Object.keys(env)[0]
    ];
    return {
      close,
      async request(method, params) {
        const { threadId } = params;
        if (method === 'model/list')
          return { models: [{ id: provider + '/test', isDefault: true, supportsImageInput: image }] };
        if (method === 'thread/start') return { providerThreadId: 'persisted' };
        if (method === 'thread/resume')
          return { providerThreadId: changeIdentity ? 'other' : params.providerThreadId };
        if (method === 'thread/stop') {
          expect(params.activeTurnId).toBe('active');
          onEvent({ type: 'turn/completed', status: interrupt ? 'interrupted' : 'completed' });
          return;
        }
        if (method !== 'turn/start') throw Error('unexpected method');
        if (overload) {
          for (let i = 0; i < 7; i++) onEvent({ type: 'item/started', item: { type: 'tool' } });
          return;
        }
        const prompt = params.input[0].text;
        let text;
        if (prompt.includes('alphabet')) {
          onEvent({ type: 'turn/started', scope: { turnId: 'active' } });
          return;
        } else if (prompt.includes('library_list')) {
          const reply = await onToolCall({ threadId, tool: 'library_list' });
          seed = JSON.parse(reply.contentItems[0].text)[0].tags[0];
          text = seed;
        } else if (prompt.includes('Repeat')) text = seed;
        else if (prompt.includes('primary color')) {
          expect(params.input[1].url).toMatch(/^data:image\/png;base64,/);
          text = 'Green';
        } else if (onSearchPermit(threadId, provider)) {
          onEvent({ type: 'item/completed', item: { tool: 'web_search', status: 'completed' } });
          text = 'https://www.w3.org/TR/';
        }
        onEvent({ type: 'item/completed', item: { type: 'agentMessage', text } });
        onEvent({
          type: 'thread/tokenUsage/updated',
          tokenUsage: { last: { inputTokens: 2, outputTokens: 1 } },
        });
        onEvent({ type: 'turn/completed', status: 'completed' });
      },
    };
  });
  return close;
}

it('restarts the synthetic child and validates reads, continuity, image, search, usage and cancellation', async () => {
  const close = fakeHost({ image: true });
  const [row] = await run('--simulate', '--search');
  expect(row).toMatchObject({
    mode: 'synthetic-transport',
    sameIdentity: true,
    cleanup: true,
    status: 'passed',
  });
  expect(row.turns.map((turn) => turn.label)).toEqual(['read', 'resume', 'vision', 'search', 'cancel']);
  expect(row.turns[0]).toMatchObject({ reads: 1, input: 2, output: 1, cached: null });
  expect(row.turns[1].reads).toBe(0);
  const [[first], [second]] = createServerBridgeClient.mock.calls;
  expect(first.artifactDigest).not.toBe(row.sourceDigest);
  expect(second.artifactPath).toBe(first.artifactPath);
  expect(first.env).toEqual({ OPENAI_API_KEY: 'sk-synthetic-catalog-only' });
  expect(existsSync(first.dataDir)).toBe(false);
  expect(close).toHaveBeenCalledTimes(2);
  await expect(first.onToolCall({ threadId: 'wrong', tool: 'library_list' })).rejects.toThrow(
    'Fixture read limit',
  );
  expect(first.onSearchPermit('wrong', 'openai')).toBe(false);
});

it('probes catalog and persisted identity without spending turns', async () => {
  fakeHost();
  const rows = await run();
  expect(rows.map((row) => row.model)).toEqual(['openai/test', 'anthropic/test', 'google/test']);
  expect(rows.every((row) => row.status === 'catalog verified' && row.turns.length === 0)).toBe(true);
});

it('reports a failed interruption and unsupported capabilities with the selected provider only', async () => {
  fakeHost({ interrupt: false });
  vi.stubEnv('ZANA_TEST_ACCOUNT_CONFIRMED', 'non-production-with-budget');
  vi.stubEnv('ZANA_TEST_GEMINI_API_KEY', 'mock-key');
  const rows = await run('--live', 'google', '--search');
  expect(rows).toMatchObject([
    { mode: 'native', status: 'failed', vision: 'unsupported', search: 'disabled or unsupported' },
  ]);
  expect(rows[0].turns.at(-1).ok).toBe(false);
  expect(createServerBridgeClient.mock.calls[0][0].env).toEqual({ GEMINI_API_KEY: 'mock-key' });
});

it('rejects a changed provider identity', async () => {
  fakeHost({ changeIdentity: true });
  expect(await run('--simulate')).toMatchObject([{ status: 'failed', sameIdentity: false }]);
});

it('stops after excessive tool use and cleans the private child without retrying', async () => {
  const close = fakeHost({ overload: true });
  const [row] = await run('--simulate');
  expect(row).toMatchObject({
    status: 'failed',
    cleanup: true,
    reason: expect.stringContaining('No automatic retry'),
  });
  expect(close).toHaveBeenCalledTimes(1);
  expect(existsSync(createServerBridgeClient.mock.calls[0][0].dataDir)).toBe(false);
});
