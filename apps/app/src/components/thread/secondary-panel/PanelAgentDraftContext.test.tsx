// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { TimelineRow } from '@zana-ai/zcc-server-contract';
import { afterEach, expect, it, vi } from 'vitest';
import { PanelAgentDraftContext, usePanelAgentDraftReply } from './PanelAgentDraftContext.js';

const apiJson = vi.hoisted(() => vi.fn<(path: string, init: RequestInit) => Promise<unknown>>());
vi.mock('../../../lib/fetch-with-app-surface.js', () => ({ apiJson }));

const baseRow = {
  threadId: 'thread', turnId: 'turn-1', startedAt: 0, createdAt: 0,
  kind: 'conversation' as const, text: 'Latest reply', attachments: null
};
const reply = {
  ...baseRow, id: 'reply', role: 'assistant' as const, turnRequest: null,
  sourceSeqStart: 3, sourceSeqEnd: 6
};
const nextRequest = {
  ...baseRow, id: 'new request', turnId: 'turn-2', role: 'user' as const,
  sourceSeqStart: 10, sourceSeqEnd: 10, initiator: 'user' as const, senderThreadId: null,
  systemMessageKind: 'unlabeled' as const, systemMessageSubject: null, mentions: [],
  turnRequest: { kind: 'message' as const, status: 'accepted' as const, isGrouped: false }
};
const completion = {
  threadId: 'thread', sequence: 7,
  payload: { type: 'turn/completed', scope: { kind: 'turn', turnId: 'turn-1' }, status: 'completed' }
};

function renderReply(initialProps: { rows: readonly TimelineRow[]; sequence: number; ready?: boolean }) {
  const onAssistantReply = vi.fn();
  const context = { onAssistantReply, capturePromptContext: () => undefined };
  const wrapper = ({ children }: { children: ReactNode }) =>
    <PanelAgentDraftContext.Provider value={context}>{children}</PanelAgentDraftContext.Provider>;
  const view = renderHook(({ rows, sequence, ready = true }) =>
    usePanelAgentDraftReply('thread', rows, sequence, ready), { wrapper, initialProps });
  return { ...view, onAssistantReply };
}

afterEach(() => { cleanup(); apiJson.mockReset(); });

it('observes the latest successful reply once after the canonical timeline catches up', async () => {
  apiJson.mockImplementation(async path => path.includes('type=turn.completed') ? completion : null);
  const view = renderReply({ rows: [reply], sequence: 6, ready: false });
  view.rerender({ rows: [reply], sequence: 6, ready: true });
  expect(apiJson).not.toHaveBeenCalled();
  view.rerender({ rows: [reply], sequence: 7, ready: true });
  await waitFor(() => expect(view.onAssistantReply).toHaveBeenCalledExactlyOnceWith('Latest reply'));
  expect(apiJson.mock.calls.map(([path]) => path)).toEqual([
    '/threads/thread/events/wait?type=turn.completed&afterSeq=6&waitMs=0',
    '/threads/thread/events/wait?type=turn%2Fcompleted&afterSeq=6&waitMs=0'
  ]);
  view.rerender({ rows: [{ ...reply }], sequence: 10, ready: true });
  view.rerender({ rows: [reply, nextRequest], sequence: 12, ready: true });
  expect(apiJson).toHaveBeenCalledTimes(2);
  expect(view.onAssistantReply).toHaveBeenCalledOnce();
});

it.each([
  { ...completion, payload: { ...completion.payload, status: 'interrupted' } },
  { ...completion, payload: { ...completion.payload, status: 'failed' } },
  { ...completion, payload: { ...completion.payload, parentToolCallId: 'nested-call' } },
  { ...completion, payload: { ...completion.payload, scope: { kind: 'turn', turnId: 'other turn' } } },
  { ...completion, threadId: 'other thread' },
  null
])('does not expose an unsuccessful or unrelated settlement %#', async event => {
  apiJson.mockResolvedValue(event);
  const view = renderReply({ rows: [reply], sequence: 7 });
  await act(async () => {});
  expect(apiJson).toHaveBeenCalledTimes(2);
  expect(view.onAssistantReply).not.toHaveBeenCalled();
});

it('discards a completion read if a newer user request appears', async () => {
  let complete!: (event: unknown) => void;
  apiJson.mockImplementation(path => path.includes('type=turn.completed')
    ? new Promise(resolve => { complete = resolve; })
    : Promise.resolve(null));
  const view = renderReply({ rows: [reply], sequence: 7 });
  view.rerender({ rows: [reply, nextRequest], sequence: 10, ready: true });
  expect(apiJson.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  await act(async () => complete(completion));
  expect(view.onAssistantReply).not.toHaveBeenCalled();
});
