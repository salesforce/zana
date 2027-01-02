import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { getConversationThread, getHost } from '@zana-ai/zcc-db';
import { handleHostInternalHttp } from './host-internal.js';
import type { ProductHttpContext } from './product-context.js';

vi.mock('@zana-ai/zcc-db', () => ({ getConversationThread: vi.fn(), getHost: vi.fn(), getThreadPluginMetadata: vi.fn(), upsertHost: vi.fn() }));
vi.mock('./host-hub.js', async importOriginal => ({ ...await importOriginal<typeof import('./host-hub.js')>(), hostKeyMatches: () => true }));
vi.mock('./public-app-url.js', async importOriginal => ({ ...await importOriginal<typeof import('./public-app-url.js')>(), isAllowedHostInternalHost: () => true }));

afterEach(() => vi.clearAllMocks());

it('denies a host tool call on plugin policy and never invokes the tool', async () => {
  vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
  vi.mocked(getConversationThread).mockReturnValue({
    id: '11111111-1111-4111-8111-111111111111', projectId: 'project-1', hostId: 'host-1', providerId: 'codex'
  } as never);
  const invokeAgentTool = vi.fn();
  const decideToolPolicy = vi.fn(async () => ({ action: 'deny' as const, reason: 'plugin blocked write' }));
  const input = { sessionId: 'instance', threadId: '11111111-1111-4111-8111-111111111111', providerThreadId: 'provider', turnId: 'turn', callId: 'call', tool: 'Write', arguments: { path: '/secret' } };
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(input))]), {
    method: 'POST', url: '/internal/hosts/tool-call', headers: { authorization: 'Bearer host-key-host-key-host-key-host', 'x-zcc-host-id': 'host-1' }
  }) as IncomingMessage;
  let status = 0;
  let body: unknown;
  const response = Object.assign(new EventEmitter(), {
    writeHead(code: number) { status = code; return response; },
    setHeader() {}, getHeader() { return undefined; },
    end(value: string) { body = JSON.parse(value); }
  }) as unknown as ServerResponse;
  expect(await handleHostInternalHttp(request, response, {
    config: { getConfig: () => ({}) }, db: {}, plugins: { decideToolPolicy, invokeAgentTool }
  } as unknown as ProductHttpContext)).toBe(true);
  expect(status).toBe(200);
  expect(body).toEqual({ success: false, contentItems: [{ type: 'inputText', text: 'Tool "Write" denied: plugin blocked write' }] });
  expect(decideToolPolicy).toHaveBeenCalledWith(expect.objectContaining({
    invocationId: expect.any(String), threadId: input.threadId, projectId: 'project-1', providerId: 'codex', toolName: 'Write', input: { path: '/secret' }
  }));
  expect(invokeAgentTool).not.toHaveBeenCalled();
});

it.each([
  ['program.analytics.stats', 'allow', 'stats', true],
  ['program.analytics.stats', 'deny', 'stats', false],
  ['program.analytics.schedule_retry', 'allow', null, false],
  ['program.malformed', 'allow', null, false],
] as const)('rechecks the canonical name and host identity for %s (%s)', async (tool, action, canonical, allowed) => {
  vi.mocked(getHost).mockReturnValue({ id: 'host-1', hostKeyHash: 'hash', enrollmentCapability: 'execution' } as never);
  const threadId = '11111111-1111-4111-8111-111111111111';
  vi.mocked(getConversationThread).mockReturnValue({id: threadId, projectId: 'p', hostId: 'host-1', providerId: 'codex'} as never);
  const decideToolPolicy = vi.fn(async () => ({action, reason:'blocked'}));
  const invokeAgentTool = vi.fn(async () => ({success:true, contentItems:[{type:'inputText',text:'{}'}]}));
  const input = {sessionId: 'instance', threadId, providerThreadId: 'provider', turnId: 'turn', callId: 'call', tool, arguments: {}};
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(input))]), {
    method: 'POST', url: '/internal/hosts/tool-call',
    headers: {authorization: 'Bearer host-key-host-key-host-key-host', 'x-zcc-host-id': 'host-1'}
  }) as IncomingMessage;
  let body: unknown;
  const response = Object.assign(new EventEmitter(), {
    writeHead() {return response;}, setHeader() {}, getHeader() {return undefined;}, end(text:string) {body=JSON.parse(text);}
  }) as unknown as ServerResponse;
  await handleHostInternalHttp(request,response,{
    config:{getConfig:()=>({})},db:{},plugins:{decideToolPolicy,invokeAgentTool}
  } as unknown as ProductHttpContext);
  expect(body).toMatchObject({success:allowed});
  if (canonical) expect(decideToolPolicy).toHaveBeenCalledWith(expect.objectContaining({toolName:canonical,threadId,projectId:'p'}));
  else expect(decideToolPolicy).not.toHaveBeenCalled();
  if (allowed) expect(invokeAgentTool).toHaveBeenCalledWith(expect.objectContaining({
    name:'stats',program:expect.objectContaining({namespace:'analytics',configuration:expect.objectContaining({projectId:'p',threadId})})
  }));
  else expect(invokeAgentTool).not.toHaveBeenCalled();
});
