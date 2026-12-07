import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getConversationThread, getHost, getPrimaryHost, getThreadPluginMetadata } from '@zana-ai/zcc-db';
import { retainProductServerCredential } from './cli-agent-ops.js';
import { handleHostInternalHttp } from './host-internal.js';
import type { ProductHttpContext } from './product-context.js';
import { openThreadFilePreview } from '../services/threads/preview-file.js';
import { openThreadTerminal } from '../services/threads/open-thread-terminal.js';

vi.mock('@zana-ai/zcc-db', () => ({
  getConversationThread: vi.fn(),
  getHost: vi.fn(),
  getPrimaryHost: vi.fn(),
  getThreadPluginMetadata: vi.fn(),
  upsertHost: vi.fn()
}));

vi.mock('../services/threads/preview-file.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/threads/preview-file.js')>();
  return {
    ...actual,
    previewFileDepsFromContext: () => ({ tagged: 'deps' }),
    openThreadFilePreview: vi.fn()
  };
});

vi.mock('../services/threads/open-thread-terminal.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/threads/open-thread-terminal.js')>();
  return {
    ...actual,
    openThreadTerminalDepsFromContext: () => ({ tagged: 'term-deps' }),
    openThreadTerminal: vi.fn()
  };
});

vi.mock('./host-hub.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./host-hub.js')>();
  return {
    ...actual,
    hostKeyMatches: () => true
  };
});

vi.mock('./public-app-url.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./public-app-url.js')>();
  return {
    ...actual,
    isAllowedHostInternalHost: () => true
  };
});

function request(body: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const stream = Readable.from([Buffer.from(JSON.stringify(body))]);
  return Object.assign(stream, {
    method: 'POST',
    url: '/internal/hosts/tool-call',
    headers: {
      authorization: 'Bearer host-key-host-key-host-key-host',
      'x-zcc-host-id': 'host-1',
      ...headers
    }
  }) as IncomingMessage;
}

function captureResponse(): { response: ServerResponse; status: number; body: unknown } {
  const captured = { status: 0, body: undefined as unknown };
  const response = Object.assign(new EventEmitter(), {
    writeHead(status: number) {
      captured.status = status;
      return response;
    },
    end(chunk?: string) {
      captured.body = chunk ? JSON.parse(chunk) : undefined;
    },
    setHeader() {},
    getHeader() {
      return undefined;
    }
  });
  return {
    response: response as unknown as ServerResponse,
    get status() {
      return captured.status;
    },
    get body() {
      return captured.body;
    }
  };
}

const thread = {
  id: '11111111-1111-4111-8111-111111111111',
  projectId: 'proj-1',
  hostId: 'host-1'
};

afterEach(() => {
  retainProductServerCredential(undefined);
  vi.unstubAllEnvs();
  vi.mocked(getPrimaryHost).mockReset();
  vi.mocked(getConversationThread).mockReset();
  vi.mocked(getHost).mockReset();
  vi.mocked(getThreadPluginMetadata).mockReset();
  vi.mocked(openThreadFilePreview).mockReset();
  vi.mocked(openThreadTerminal).mockReset();
});

describe('host internal plugin tool-call', () => {
  it('grants desktop presentation only to credentialed visible local calls, never tool argument assertions', async () => {
    vi.stubEnv('ZCC_PRODUCT_SERVER_CREDENTIAL', '');
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getPrimaryHost).mockReturnValue({ id: 'host-1' } as never);
    for (const [credential, visibility, local, expected] of [
      [undefined, 'visible', true, false], ['boot-secret', 'visible', true, true],
      ['boot-secret', 'hidden', true, false], ['boot-secret', 'visible', false, false]
    ] as const) {
      retainProductServerCredential(credential);
      vi.mocked(getPrimaryHost).mockReturnValue({ id: local ? 'host-1' : 'other' } as never);
      vi.mocked(getConversationThread).mockReturnValue({ ...thread, visibility } as never);
      const invokeAgentTool = vi.fn(async () => ({ success: true, contentItems: [] }));
      await handleHostInternalHttp(request({ sessionId: 'inst-1', threadId: thread.id, providerThreadId: 'prov-1', turnId: 'turn-1', callId: 'call-1',
        tool: 'approval_probe', arguments: { desktopPresentation: true } }), captureResponse().response,
        { config: { getConfig: () => ({}) }, db: {}, plugins: { invokeAgentTool, decideToolPolicy: async () => ({ action: 'allow' }) } } as unknown as ProductHttpContext);
      expect(invokeAgentTool).toHaveBeenCalledWith(expect.objectContaining({ ctx: expect.objectContaining({ desktopPresentation: expected }) }));
    }
  });
  it('grants desktop presentation to hidden host-bound plugin panel threads only', async () => {
    vi.stubEnv('ZCC_PRODUCT_SERVER_CREDENTIAL', '');
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getPrimaryHost).mockReturnValue({ id: 'host-1' } as never);
    retainProductServerCredential('boot-secret');
    for (const [metadata, corrupt, expected] of [
      [{ panelAgent: { panel: 'main' } }, false, true], [{}, false, false], [{ panelAgent: { panel: 'main' } }, true, false]
    ] as const) {
      vi.mocked(getConversationThread).mockReturnValue({ ...thread, visibility: 'hidden', originPluginId: 'pr-monitor' } as never);
      vi.mocked(getThreadPluginMetadata).mockReturnValue({ metadata, corrupt } as never);
      const invokeAgentTool = vi.fn(async () => ({ success: true, contentItems: [] }));
      await handleHostInternalHttp(request({ sessionId: 'inst-1', threadId: thread.id, providerThreadId: 'prov-1', turnId: 'turn-1', callId: 'call-1',
        tool: 'approval_probe', arguments: {} }), captureResponse().response,
        { config: { getConfig: () => ({}) }, db: {}, plugins: { invokeAgentTool, decideToolPolicy: async () => ({ action: 'allow' }) } } as unknown as ProductHttpContext);
      expect(invokeAgentTool).toHaveBeenCalledWith(expect.objectContaining({ ctx: expect.objectContaining({ desktopPresentation: expected }) }));
    }
  });
  it('stamps remote presentation context from the authenticated thread, ignoring tool arguments', async () => {
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, originPluginId: 'chat' } as never);
    vi.mocked(getThreadPluginMetadata).mockReturnValue({ metadata: { interactionSurface: { kind: 'remote', label: 'Chat' } }, corrupt: false } as never);
    const invokeAgentTool = vi.fn(async () => ({ success: true, contentItems: [] }));
    const captured = captureResponse();
    await handleHostInternalHttp(request({
      sessionId: 'inst-1', threadId: thread.id, providerThreadId: 'prov-1',
      turnId: 'turn-1', callId: 'call-1', tool: 'plugin_query',
      arguments: { desktopPresentation: true, threadId: 'forged-thread' }
    }), captured.response, {
      config: { getConfig: () => ({}) }, db: {}, plugins: {
        invokeAgentTool,
        decideToolPolicy: vi.fn(async () => ({ action: 'allow' }))
      }
    } as unknown as ProductHttpContext);
    expect(captured.status).toBe(200);
    expect(invokeAgentTool).toHaveBeenCalledWith(expect.objectContaining({
      ctx: expect.objectContaining({ threadId: thread.id, desktopPresentation: false })
    }));
    expect(getThreadPluginMetadata).toHaveBeenCalledWith(expect.anything(), thread.id, 'chat');
  });

  it('invokes the plugin tool for a host-owned thread', async () => {
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getConversationThread).mockReturnValue(thread as never);
    const invokeAgentTool = vi.fn(async () => ({
      success: true,
      contentItems: [{ type: 'inputText', text: '{"ok":true}' }]
    }));
    const decideToolPolicy = vi.fn(async () => ({ action: 'allow' as const }));
    const ctx = {
      config: { getConfig: () => ({}) },
      db: {},
      plugins: { invokeAgentTool, decideToolPolicy }
    } as unknown as ProductHttpContext;
    const captured = captureResponse();
    const handled = await handleHostInternalHttp(
      request({
        sessionId: 'inst-1',
        threadId: thread.id,
        providerThreadId: 'prov-1',
        turnId: 'turn-1',
        callId: 'call-1',
        tool: 'sf_soql',
        arguments: { query: 'SELECT Id FROM Account' }
      }),
      captured.response,
      ctx
    );
    expect(handled).toBe(true);
    expect(captured.status).toBe(200);
    expect(captured.body).toEqual({
      success: true,
      contentItems: [{ type: 'inputText', text: '{"ok":true}' }]
    });
    expect(invokeAgentTool).toHaveBeenCalledWith({
      name: 'sf_soql',
      input: { query: 'SELECT Id FROM Account' },
      ctx: expect.objectContaining({
        threadId: thread.id,
        projectId: 'proj-1'
      })
    });
  });

  it('fails closed when a partial plugin service lacks tool policy support', async () => {
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getConversationThread).mockReturnValue(thread as never);
    const invokeAgentTool = vi.fn();
    const captured = captureResponse();
    await handleHostInternalHttp(request({
      sessionId: 'inst-1', threadId: thread.id, providerThreadId: 'prov-1',
      turnId: 'turn-1', callId: 'call-1', tool: 'sf_soql'
    }), captured.response, {
      config: { getConfig: () => ({}) }, db: {}, plugins: { invokeAgentTool }
    } as unknown as ProductHttpContext);
    expect(captured.status).toBe(200);
    expect(captured.body).toMatchObject({
      success: false,
      contentItems: [{ type: 'inputText', text: expect.stringContaining('decideToolPolicy') }]
    });
    expect(invokeAgentTool).not.toHaveBeenCalled();
  });

  it('rejects a browser Origin and a thread owned by another host', async () => {
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getConversationThread).mockReturnValue({ ...thread, hostId: 'other-host' } as never);
    const ctx = {
      config: { getConfig: () => ({}) },
      db: {},
      plugins: { invokeAgentTool: vi.fn() }
    } as unknown as ProductHttpContext;

    const browser = captureResponse();
    await handleHostInternalHttp(
      request({
        sessionId: 'inst-1',
        threadId: thread.id,
        providerThreadId: 'prov-1',
        turnId: 'turn-1',
        callId: 'call-1',
        tool: 'sf_soql'
      }, { origin: 'http://localhost:5173' }),
      browser.response,
      ctx
    );
    expect(browser.status).toBe(403);

    const foreign = captureResponse();
    await handleHostInternalHttp(
      request({
        sessionId: 'inst-1',
        threadId: thread.id,
        providerThreadId: 'prov-1',
        turnId: 'turn-1',
        callId: 'call-1',
        tool: 'sf_soql'
      }),
      foreign.response,
      ctx
    );
    expect(foreign.status).toBe(403);
  });

  it('opens a host preview_file without a plugin service and ignores a forged threadId', async () => {
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getConversationThread).mockReturnValue(thread as never);
    vi.mocked(openThreadFilePreview).mockReturnValue({
      delivered: 1,
      path: 'src/a.ts',
      source: 'workspace',
      threadId: thread.id,
      projectId: thread.projectId
    });
    const invokeAgentTool = vi.fn();
    const captured = captureResponse();
    const handled = await handleHostInternalHttp(
      request({
        sessionId: 'inst-1',
        threadId: thread.id,
        providerThreadId: 'prov-1',
        turnId: 'turn-1',
        callId: 'call-1',
        tool: 'preview_file',
        arguments: { path: 'src/a.ts', threadId: 'other-thread' }
      }),
      captured.response,
      {
        config: { getConfig: () => ({}) },
        db: {},
        plugins: { invokeAgentTool }
      } as unknown as ProductHttpContext
    );
    expect(handled).toBe(true);
    expect(captured.status).toBe(200);
    expect(captured.body).toMatchObject({ success: true });
    expect(invokeAgentTool).not.toHaveBeenCalled();
    expect(openThreadFilePreview).toHaveBeenCalledWith(
      { tagged: 'deps' },
      expect.objectContaining({
        threadId: thread.id,
        projectId: thread.projectId,
        path: 'src/a.ts'
      })
    );
  });

  it('opens a host run_in_terminal without a plugin service and ignores a forged threadId', async () => {
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getConversationThread).mockReturnValue(thread as never);
    vi.mocked(openThreadTerminal).mockReturnValue({
      delivered: 1,
      threadId: thread.id,
      projectId: thread.projectId,
      command: 'npm test',
      title: 'Tests'
    });
    const invokeAgentTool = vi.fn();
    const captured = captureResponse();
    const handled = await handleHostInternalHttp(
      request({
        sessionId: 'inst-1',
        threadId: thread.id,
        providerThreadId: 'prov-1',
        turnId: 'turn-1',
        callId: 'call-1',
        tool: 'run_in_terminal',
        arguments: { command: 'npm test', title: 'Tests', threadId: 'other-thread' }
      }),
      captured.response,
      {
        config: { getConfig: () => ({ inAppAgentTerminalsEnabled: true }) },
        db: {},
        plugins: { invokeAgentTool }
      } as unknown as ProductHttpContext
    );
    expect(handled).toBe(true);
    expect(captured.status).toBe(200);
    expect(captured.body).toMatchObject({ success: true });
    expect(invokeAgentTool).not.toHaveBeenCalled();
    expect(openThreadTerminal).toHaveBeenCalledWith(
      { tagged: 'term-deps' },
      expect.objectContaining({
        threadId: thread.id,
        projectId: thread.projectId,
        command: 'npm test',
        title: 'Tests'
      })
    );
  });

  it('answers inbox_push from the owning thread and does not dispatch to plugins', async () => {
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getConversationThread).mockReturnValue(thread as never);
    const append = vi.fn(async () => ({ id: 'inb-1', ts: 1, projectId: thread.projectId }));
    const invokeAgentTool = vi.fn();
    const captured = captureResponse();
    await handleHostInternalHttp(
      request({
        sessionId: 'inst-1',
        threadId: thread.id,
        providerThreadId: 'prov-1',
        turnId: 'turn-1',
        callId: 'call-1',
        tool: 'inbox_push',
        arguments: { comments: 'shipped', projectId: 'forged' }
      }),
      captured.response,
      {
        config: { getConfig: () => ({}) },
        db: {},
        toProjects: () => [{ id: thread.projectId, name: 'Demo', path: '/tmp/demo' }],
        inbox: { append },
        plugins: { invokeAgentTool }
      } as unknown as ProductHttpContext
    );
    expect(captured.status).toBe(200);
    expect(captured.body).toMatchObject({ success: true });
    expect(invokeAgentTool).not.toHaveBeenCalled();
    expect(append).toHaveBeenCalledWith(expect.objectContaining({
      projectId: thread.projectId,
      sessionId: thread.id,
      comments: 'shipped'
    }));
  });

  it('returns an unsuccessful tool result when no plugin service is wired', async () => {
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getConversationThread).mockReturnValue(thread as never);
    const captured = captureResponse();
    await handleHostInternalHttp(
      request({
        sessionId: 'inst-1',
        threadId: thread.id,
        providerThreadId: 'prov-1',
        turnId: 'turn-1',
        callId: 'call-1',
        tool: 'sf_soql'
      }),
      captured.response,
      {
        config: { getConfig: () => ({}) },
        db: {}
      } as unknown as ProductHttpContext
    );
    expect(captured.status).toBe(200);
    expect(captured.body).toMatchObject({
      success: false,
      contentItems: [{ type: 'inputText', text: 'Unsupported tool: sf_soql' }]
    });
  });

  it('maps invoke failures and unknown threads to unsuccessful tool results', async () => {
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getConversationThread).mockReturnValue(null);
    const missing = captureResponse();
    await handleHostInternalHttp(
      request({
        sessionId: 'inst-1',
        threadId: thread.id,
        providerThreadId: 'prov-1',
        turnId: 'turn-1',
        callId: 'call-1',
        tool: 'sf_soql'
      }),
      missing.response,
      { config: { getConfig: () => ({}) }, db: {} } as unknown as ProductHttpContext
    );
    expect(missing.body).toMatchObject({ success: false });

    vi.mocked(getConversationThread).mockReturnValue(thread as never);
    const invokeAgentTool = vi.fn(async () => {
      throw new Error('apex timeout');
    });
    const decideToolPolicy = vi.fn(async () => ({ action: 'allow' as const }));
    const failed = captureResponse();
    await handleHostInternalHttp(
      request({
        sessionId: 'inst-1',
        threadId: thread.id,
        providerThreadId: 'prov-1',
        turnId: 'turn-1',
        callId: 'call-1',
        tool: 'sf_apex'
      }),
      failed.response,
      {
        config: { getConfig: () => ({}) },
        db: {},
        plugins: { invokeAgentTool, decideToolPolicy }
      } as unknown as ProductHttpContext
    );
    expect(failed.status).toBe(200);
    expect(failed.body).toMatchObject({
      success: false,
      contentItems: [{ type: 'inputText', text: expect.stringContaining('apex timeout') }]
    });
  });

  it('keeps tool execution alive after request body closes', async () => {
    vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
    vi.mocked(getConversationThread).mockReturnValue(thread as never);
    let signal: AbortSignal | undefined;
    const invokeAgentTool = vi.fn(async (args: { ctx: { signal: AbortSignal } }) => {
      signal = args.ctx.signal;
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { success: true, contentItems: [] };
    });
    const decideToolPolicy = vi.fn(async () => ({ action: 'allow' as const }));
    const req = request({
      sessionId: 'inst-1',
      threadId: thread.id,
      providerThreadId: 'prov-1',
      turnId: 'turn-1',
      callId: 'call-1',
      tool: 'execution_start'
    });
    const captured = captureResponse();

    const pending = handleHostInternalHttp(req, captured.response, {
      config: { getConfig: () => ({}) },
      db: {},
      plugins: { invokeAgentTool, decideToolPolicy }
    } as unknown as ProductHttpContext);
    await vi.waitFor(() => expect(invokeAgentTool).toHaveBeenCalled());
    req.emit('close');
    await pending;

    expect(signal?.aborted).toBe(false);
    expect(captured.status).toBe(200);
  });

  it('streams heartbeats while a slow tool waits and still answers with parseable JSON', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
      vi.mocked(getConversationThread).mockReturnValue(thread as never);
      let answer!: (value: unknown) => void;
      const invokeAgentTool = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
      const decideToolPolicy = vi.fn(async () => ({ action: 'allow' as const }));
      const captured = captureResponse();
      const writes: string[] = [];
      const flushHeaders = vi.fn();
      Object.assign(captured.response, {
        writableEnded: false, destroyed: false, flushHeaders,
        write(chunk: string) { writes.push(chunk); return true; },
        end(chunk?: string) { writes.push(chunk ?? ''); }
      });
      const pending = handleHostInternalHttp(request({
        sessionId: 'inst-1', threadId: thread.id, providerThreadId: 'prov-1', turnId: 'turn-1', callId: 'call-1', tool: 'ask_user_question'
      }), captured.response, {
        config: { getConfig: () => ({}) },
        db: {},
        plugins: { invokeAgentTool, decideToolPolicy }
      } as unknown as ProductHttpContext);
      await vi.waitFor(() => expect(invokeAgentTool).toHaveBeenCalled());
      expect(captured.status).toBe(0);
      vi.advanceTimersByTime(20_000);
      expect(captured.status).toBe(200);
      expect(flushHeaders).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(40_000);
      expect(writes).toEqual([' ', ' ', ' ']);
      answer({ success: true, contentItems: [{ type: 'inputText', text: 'Blue' }] });
      await pending;
      expect(JSON.parse(writes.join(''))).toEqual({ success: true, contentItems: [{ type: 'inputText', text: 'Blue' }] });
      vi.advanceTimersByTime(60_000);
      expect(writes).toHaveLength(4);
      expect(captured.response.listenerCount('close')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops the heartbeat and aborts the tool when the daemon goes away', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
      vi.mocked(getConversationThread).mockReturnValue(thread as never);
      const invokeAgentTool = vi.fn((args: { ctx: { signal: AbortSignal } }) => new Promise((_resolve, reject) => {
        args.ctx.signal.addEventListener('abort', () => reject(new Error('aborted by caller')));
      }));
      const decideToolPolicy = vi.fn(async () => ({ action: 'allow' as const }));
      const captured = captureResponse();
      const write = vi.fn(() => true);
      Object.assign(captured.response, { writableEnded: false, destroyed: false, flushHeaders: vi.fn(), write });
      const pending = handleHostInternalHttp(request({
        sessionId: 'inst-1', threadId: thread.id, providerThreadId: 'prov-1', turnId: 'turn-1', callId: 'call-1', tool: 'ask_user_question'
      }), captured.response, {
        config: { getConfig: () => ({}) },
        db: {},
        plugins: { invokeAgentTool, decideToolPolicy }
      } as unknown as ProductHttpContext);
      await vi.waitFor(() => expect(invokeAgentTool).toHaveBeenCalled());
      vi.advanceTimersByTime(20_000);
      expect(write).toHaveBeenCalledOnce();
      Object.assign(captured.response, { destroyed: true });
      captured.response.emit('close');
      await pending;
      vi.advanceTimersByTime(60_000);
      expect(write).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
