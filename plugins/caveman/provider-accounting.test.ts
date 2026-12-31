import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { experimental_createDeltaAssembler as createDeltaAssembler } from '@zana-ai/zcc-plugin-sdk/provider-bridge/testing';
import { createClaudeDeltaHarness } from '../provider-claude-code/src/delta-test-harness.js';
import { createCodexEventTranslator } from '../provider-codex/src/translator.js';
import { eligible, usage, usageType } from './model.js';

const threadId = 'accounting-fixture';
function claudeSession() {
  const harness = createClaudeDeltaHarness();
  const send = (message: Record<string, unknown>) =>
    harness
      .translate(
        {
          jsonrpc: '2.0',
          method: 'sdk/message',
          params: { threadId, message },
        },
        { threadId },
      )
      .find((e) => e.type === usageType);
  return {
    send,
    open: () => harness.acceptInput('creq_23456789af', threadId),
    close: () => harness.settleSession(threadId),
  };
}

it.each(['foreground-agent-api-retry', 'web-search', 'workflow-task-stop'])(
  'reconciles the %s result counters through the Claude translator and assembler',
  (name) => {
    const source = new URL(
      '../provider-claude-code/src/__fixtures__/transcripts/' + name + '.ndjson',
      import.meta.url,
    );
    const session = claudeSession();
    let fresh = 0,
      cached = 0,
      output = 0,
      seq = 0;
    session.open();
    for (const line of readFileSync(source, 'utf8').trim().split('\n')) {
      const raw = JSON.parse(line);
      const payload = session.send(raw);
      if (raw.type !== 'result') continue;
      const u = raw.usage;
      fresh += u.input_tokens;
      cached += u.cache_creation_input_tokens + u.cache_read_input_tokens;
      output += u.output_tokens;
      const observed = usage('claude-code', { type: usageType, seq: ++seq, payload });
      if (
        u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens + u.output_tokens ===
        0
      ) {
        expect(raw.is_error).toBe(true);
        expect(observed).toBeNull();
        continue;
      }
      expect(observed).toEqual({
        fresh,
        cached,
        output,
        reasoning: null,
      });
      // A redelivered terminal result cannot bill the same input twice.
      expect(session.send(raw)).toBeUndefined();
    }
    expect(seq).toBeGreaterThan(1);
    session.close();
  },
);

it('keeps Claude disabled when a translator restart resets totals or a result has no counters', () => {
  const raw = { type: 'result', subtype: 'success', is_error: false };
  const initial = claudeSession();
  initial.open();
  const payload = initial.send({
    ...raw,
    usage: {
      input_tokens: 7,
      output_tokens: 2,
      cache_creation_input_tokens: 12,
      cache_read_input_tokens: 20,
    },
  });
  expect(usage('claude-code', { type: usageType, seq: 1, payload })).toEqual({
    fresh: 7,
    output: 2,
    cached: 32,
    reasoning: null,
  });
  initial.close();
  const resumed = claudeSession();
  resumed.open();
  const reset = resumed.send({ ...raw, usage: { input_tokens: 1, output_tokens: 2 } });
  expect(usage('claude-code', { type: usageType, seq: 2, payload: reset })?.fresh).toBe(1);
  resumed.open();
  expect(resumed.send(raw)).toBeUndefined();
  resumed.open();
  const empty = resumed.send({ ...raw, usage: {} });
  expect(usage('claude-code', { type: usageType, seq: 3, payload: empty })).toBeNull();
  expect(
    eligible({
      threadId,
      projectId: 'p',
      provider: { id: 'claude-code' },
      thread: {
        id: threadId,
        projectId: 'p',
        hostId: 'h',
        environmentId: null,
        providerId: 'claude-code',
        visibility: 'visible',
        status: 'starting',
        parentThreadId: null,
        originKind: null,
        originPluginId: null,
      },
    }),
  ).toBe(false);
});

it('uses cumulative totals rather than last-step values through the Codex translator and assembler', () => {
  const translator = createCodexEventTranslator({ additionalWorkspaceWriteRoots: [] });
  const assembler = createDeltaAssembler({
    providerId: 'codex',
    entropyPrefix: 'pilot',
    textDeltaFlushMs: 0,
  });
  const last = {
    inputTokens: 60,
    cachedInputTokens: 30,
    outputTokens: 9,
    reasoningOutputTokens: 4,
    totalTokens: 69,
  };
  const total = {
    inputTokens: 250,
    cachedInputTokens: 150,
    outputTokens: 39,
    reasoningOutputTokens: 17,
    totalTokens: 289,
  };
  const deltas = translator.translateEvent({
    jsonrpc: '2.0',
    method: usageType,
    params: { threadId, turnId: 'turn-1', tokenUsage: { last, total, modelContextWindow: 128000 } },
  });
  const event = assembler.assemble({ threadId, deltas }).find((e) => e.type === usageType);
  expect(usage('codex', { seq: 5, type: usageType, payload: { event } })).toEqual({
    fresh: 100,
    cached: 150,
    output: 39,
    reasoning: 17,
  });
});

it('agrees with the independent host reader on the checked-in Codex rollout', async () => {
  const { buildSessionStatsCodex } =
    await import('../../apps/host-daemon/src/harness/codex/transcript-reader.js');
  const path = new URL(
    '../../apps/host-daemon/src/harness/codex/__tests__/fixtures/codex-rollout-sample.jsonl',
    import.meta.url,
  );
  const lines = readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const expected = buildSessionStatsCodex(lines).tokens!;
  const raw = lines.filter((line) => line.payload?.type === 'token_count').at(-1).payload.info;
  const convert = (v: Record<string, number>) => ({
    inputTokens: v.input_tokens,
    cachedInputTokens: v.cached_input_tokens,
    reasoningOutputTokens: v.reasoning_output_tokens,
    outputTokens: v.output_tokens,
    totalTokens: v.total_tokens,
  });
  const translator = createCodexEventTranslator({ additionalWorkspaceWriteRoots: [] });
  const assembler = createDeltaAssembler({
    providerId: 'codex',
    entropyPrefix: 'usage',
    textDeltaFlushMs: 0,
  });
  const deltas = translator.translateEvent({
    jsonrpc: '2.0',
    method: usageType,
    params: {
      threadId,
      turnId: 'turn-1',
      tokenUsage: {
        total: convert(raw.total_token_usage),
        last: convert(raw.last_token_usage),
        modelContextWindow: raw.model_context_window ?? null,
      },
    },
  });
  const payload = assembler.assemble({ threadId, deltas }).find((e) => e.type === usageType);
  expect(usage('codex', { seq: 1, type: usageType, payload })).toEqual({
    fresh: expected.input,
    cached: expected.cacheRead,
    output: expected.output,
    reasoning: raw.total_token_usage.reasoning_output_tokens,
  });
});
