/**
 * The attached plugin service's interaction routing for PTY sessions and the
 * `origin: 'system'` tag it puts on plugin-driven thread turns. Collaborators
 * are mocked so the options handed to `createPluginService` can be called directly.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const captured: { options?: Record<string, any> } = {};
const getConversationThread = vi.fn();
const appendConversationThreadEvent = vi.fn(() => ({ sequence: 7 }));
const appendPluginMessageOnce = vi.fn();
const sendConversationTurn = vi.fn(async () => ({ id: 'thread-sent' }));
const forkConversation = vi.fn(async () => ({ id: 'thread-forked' }));
const getThreadExecutionState = vi.fn((): { requestedMode?: string } | undefined => undefined);
const readLastThreadExecution = vi.fn(() => ({}));

vi.mock('../plugins/plugin-service.js', () => ({
  createPluginService: (options: Record<string, unknown>) => {
    captured.options = options;
    return { stop: () => {} };
  },
  defaultBundledRoot: () => '/bundled',
  toPluginAppSnapshot: () => ({})
}));
vi.mock('../services/threads/conversation-lifecycle.js', async (original) => ({
  ...await original<typeof import('../services/threads/conversation-lifecycle.js')>(),
  sendConversationTurn,
  forkConversation
}));
vi.mock('@zana-ai/zcc-db', async (original) => ({
  ...await original<typeof import('@zana-ai/zcc-db')>(),
  getConversationThread, appendConversationThreadEvent, getThreadExecutionState
}));
vi.mock('../services/threads/thread-last-execution.js', () => ({ readLastThreadExecution }));
vi.mock('./plugin-message-delivery.js', () => ({ appendPluginMessageOnce }));
vi.mock('../services/interactions/interaction-service.js', () => ({ InteractionService: class {} }));
vi.mock('../services/interactions/interaction-maintenance.js', () => ({ startInteractionMaintenance: () => () => {} }));

const { createAttachedProductPluginService } = await import('./product-plugins.js');

function attach() {
  const ctx = {
    db: {},
    hub: { emit: vi.fn() },
    dataDir: '/tmp/zcc-pty-interactions-missing',
    pendingInteractions: {
      requestPluginInteraction: vi.fn(async () => 'pending-result'),
      interruptPluginInteractions: vi.fn()
    },
    ptyInteractions: {
      hasSession: vi.fn((_id: string) => false),
      request: vi.fn(async () => 'pty-result'),
      interruptForPlugin: vi.fn()
    }
  };
  createAttachedProductPluginService(ctx as never, { bundledRoot: '/bundled' });
  return { ctx, options: captured.options! };
}

beforeEach(() => {
  getConversationThread.mockReset();
  sendConversationTurn.mockClear();
  forkConversation.mockClear();
});

describe('attached plugin service: requestPluginInteraction routing', () => {
  const args = { threadId: 'sess-1', pluginId: 'p', title: 'Ask' };

  it('keeps a real conversation thread on the pending-interactions path', async () => {
    getConversationThread.mockReturnValue({ id: 'sess-1' });
    const { ctx, options } = attach();
    ctx.ptyInteractions.hasSession.mockReturnValue(true);
    await expect(options.requestPluginInteraction(args)).resolves.toBe('pending-result');
    expect(ctx.pendingInteractions.requestPluginInteraction).toHaveBeenCalledWith(args);
    expect(ctx.ptyInteractions.request).not.toHaveBeenCalled();
  });

  it('keeps an unknown id with no live PTY session on the pending-interactions path', async () => {
    getConversationThread.mockReturnValue(undefined);
    const { ctx, options } = attach();
    await expect(options.requestPluginInteraction(args)).resolves.toBe('pending-result');
    expect(ctx.ptyInteractions.hasSession).toHaveBeenCalledWith('sess-1');
    expect(ctx.ptyInteractions.request).not.toHaveBeenCalled();
  });

  it('routes a live PTY session (not a conversation thread) to the PTY drawer with the session id', async () => {
    getConversationThread.mockReturnValue(undefined);
    const { ctx, options } = attach();
    ctx.ptyInteractions.hasSession.mockReturnValue(true);
    await expect(options.requestPluginInteraction(args)).resolves.toBe('pty-result');
    expect(ctx.ptyInteractions.request).toHaveBeenCalledWith({ ...args, sessionId: 'sess-1' });
    expect(ctx.pendingInteractions.requestPluginInteraction).not.toHaveBeenCalled();
  });

  it('interrupts a plugin on both the pending and PTY interaction stores', () => {
    const { ctx, options } = attach();
    options.interruptPluginInteractions('plug');
    expect(ctx.pendingInteractions.interruptPluginInteractions).toHaveBeenCalledWith('plug');
    expect(ctx.ptyInteractions.interruptForPlugin).toHaveBeenCalledWith('plug');
  });
});

describe('attached plugin service: routes thread operations and message attribution', () => {
  it('publishes only the first keyed display event, rechecking the plugin owner on each call', async () => {
    const { ctx, options } = attach();
    const args = { threadId: 't1', pluginId: 'owner', text: 'A routine result', requestId: 'r1' };
    getConversationThread.mockReturnValue({ originPluginId: 'owner' });
    appendPluginMessageOnce.mockReturnValueOnce({ sequence: 2 }).mockReturnValueOnce(null);
    await options.postThreadMessage(args);
    getConversationThread.mockReturnValue({ originPluginId: 'owner', archivedAt: 1 });
    await options.postThreadMessage(args);
    expect(appendPluginMessageOnce).toHaveBeenLastCalledWith(ctx.db, expect.objectContaining({ text: args.text }), 'r1', true);
    expect(ctx.hub.emit).toHaveBeenCalledTimes(1);
    getConversationThread.mockReturnValue({ originPluginId: 'someone-else' });
    await expect(options.postThreadMessage(args)).rejects.toThrow('owned');
    expect(appendPluginMessageOnce).toHaveBeenCalledTimes(2);
  });
  it('posts an owned thread message without invoking a provider, and refuses foreign, archived or missing threads', async () => {
    const { ctx, options } = attach();
    const args = { threadId: 't1', pluginId: 'owner', text: 'A routine result' };
    for (const row of [null, { originPluginId: 'other' }, { originPluginId: 'owner', archivedAt: 1 }]) {
      getConversationThread.mockReturnValue(row);
      await expect(options.postThreadMessage(args)).rejects.toThrow('owned');
    }
    expect(appendConversationThreadEvent).not.toHaveBeenCalled();
    getConversationThread.mockReturnValue({ originPluginId: 'owner' });
    await options.postThreadMessage(args);
    const payload = { ...args, scope: { kind: 'thread' }, type: 'system/plugin/message' };
    expect(appendConversationThreadEvent).toHaveBeenCalledWith(ctx.db, { threadId: 't1', type: payload.type, payload });
    expect(ctx.hub.emit).toHaveBeenCalledWith('threads:event', expect.objectContaining({ payload, sequence: 7 }));
    expect(sendConversationTurn).not.toHaveBeenCalled();
  });

  it('sendThread defaults mode to start, tags the turn system, and honours visibility', async () => {
    const { ctx, options } = attach();
    await expect(options.sendThread({ threadId: 't1', prompt: 'hi' })).resolves.toEqual({ id: 'thread-sent' });
    expect(sendConversationTurn).toHaveBeenCalledWith(
      ctx, 't1', [{ type: 'text', text: 'hi', mentions: [] }], 'start', undefined, { origin: 'system' }
    );
    await options.sendThread({ threadId: 't1', prompt: 'hi', visibility: 'hidden', mode: 'queue-if-active' });
    expect(sendConversationTurn).toHaveBeenLastCalledWith(
      ctx, 't1', [{ type: 'text', text: 'hi', mentions: [], visibility: 'hidden' }], 'queue-if-active', undefined, { origin: 'system' }
    );
  });

  it('sendThread attaches a host-stamped message source and an agent-only header', async () => {
    const { ctx, options } = attach();
    const messageSource = { pluginId: 'bots', kind: 'bot', label: 'Demo Tester' };
    await options.sendThread({ threadId: 't1', prompt: 'hi', mode: 'steer-if-active', messageSource, agentContext: '[Reply from bot Demo Tester]' });
    expect(sendConversationTurn).toHaveBeenLastCalledWith(
      ctx, 't1',
      [
        { type: 'text', text: '[Reply from bot Demo Tester]', mentions: [], visibility: 'agent-only' },
        { type: 'text', text: 'hi', mentions: [] }
      ],
      'steer-if-active', undefined, { origin: 'system', messageSource }
    );
  });

  it('sendThread turns the first message of a plan-mode plugin thread into /plan and keeps visibility', async () => {
    const { options } = attach();
    getConversationThread.mockReturnValue({ id: 't1', originPluginId: 'bots', providerThreadId: null });
    getThreadExecutionState.mockReturnValueOnce({ requestedMode: 'plan' });
    await options.sendThread({ threadId: 't1', prompt: 'design it', visibility: 'hidden' });
    const input = (sendConversationTurn.mock.calls.at(-1) as unknown as unknown[])[2] as Array<Record<string, unknown>>;
    expect(input).toHaveLength(1);
    expect(input[0]).toMatchObject({ visibility: 'hidden' });
    expect(String(input[0]!.text)).toContain('design it');
  });

  it('sends native input and options through the normal user turn path for an owned active thread', async () => {
    const { ctx, options } = attach();
    getConversationThread.mockReturnValue({ id: 't1', originPluginId: 'plug' });
    const input = [{ type: 'text', text: 'Review this screenshot', mentions: [] }, { type: 'localImage', path: 'screenshot.png' }];
    const execution = { model: 'pick', permissionMode: 'auto', reasoningLevel: 'high', serviceTier: 'fast', acpMode: 'agent' };
    const messageSource = { pluginId: 'plug', kind: 'user', label: 'You' };
    await expect(options.sendThreadInput({
      pluginId: 'plug', threadId: 't1', input, execution, messageSource,
      agentContext: 'From the channel', mode: 'queue-if-active'
    })).resolves.toEqual({ id: 'thread-sent' });
    expect(sendConversationTurn).toHaveBeenCalledWith(ctx, 't1', [
      { type: 'text', text: 'From the channel', mentions: [], visibility: 'agent-only' },
      ...input
    ], 'queue-if-active', execution, { origin: 'user', messageSource });
    await options.sendThreadInput({ pluginId: 'plug', threadId: 't1', input });
    expect(sendConversationTurn).toHaveBeenLastCalledWith(ctx, 't1', input, 'start', undefined, { origin: 'user' });
  });

  it('refuses native input for missing, foreign and archived conversations', async () => {
    const { options } = attach();
    for (const row of [null, { originPluginId: 'other' }, { originPluginId: 'plug', archivedAt: 1 }]) {
      getConversationThread.mockReturnValue(row);
      await expect(options.sendThreadInput({
        pluginId: 'plug', threadId: 't1', input: [{ type: 'text', text: 'Hi', mentions: [] }]
      })).rejects.toThrow('owned by the plugin');
    }
    expect(sendConversationTurn).not.toHaveBeenCalled();
  });

  it('forkThread tags the fork system and records the originating plugin', async () => {
    const { ctx, options } = attach();
    await expect(options.forkThread({ threadId: 't1', sourceSeqEnd: 3, visibility: 'hidden', agentContextSeed: 'seed', title: 'T', pluginId: 'plug' }))
      .resolves.toEqual({ id: 'thread-forked' });
    expect(forkConversation).toHaveBeenCalledWith(ctx, 't1', expect.objectContaining({ origin: 'system', originPluginId: 'plug', sourceSeqEnd: 3 }));
  });
});
