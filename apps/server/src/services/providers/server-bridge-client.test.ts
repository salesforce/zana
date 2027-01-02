import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createServerBridgeClient,
  type ServerBridgeClient,
  type ServerBridgeClientOptions,
} from './server-bridge-client.js';

const fixture = `
const send = message => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...message})+"\\n");
const identity={threadId:"thread-a",providerThreadId:"session-a"};
const turn={providerTurnId:"native-turn"};
const row={...turn,key:{providerItemId:"native-call"},item:{type:"tool",tool:"library_list"}};
const emit = (...deltas) => send({method:"thread/delta",params:{threadId:"thread-a",deltas}});
const call={...identity,turnId:"native-turn",callId:"native-call",tool:"library_list",arguments:{},providerNativeIds:true};
let last, pending, ack;
const job = {type:'backgroundTask',taskType:'local_script',familyId:'2d958641-2494-4a07-bdcd-22c87f37924c',description:'Read notes',skipTranscript:false};
const key = {providerItemId:'job:'+job.familyId};
export const experimental_providerBridge={
 experimental_apiVersion:1,
 handleLine(line){
  const {id,method,params,result,error}=JSON.parse(line);
  if(!method){last=error||result;if(pending){send({id:pending,result:last});pending=undefined;}return;}
  switch(method){
   case "initialize":
    send({id,result:{protocolVersion:params.protocolVersion,capabilities:{grammarVersions:[3,3]}}});return;
   case "thread/start":
    send({method:"thread/identity",params:identity});
    send({method:"session/replaced",params:{...identity,reason:"test"}});
    send({method:"thread/openWork",params:{threadId:"thread-a",open:true}});
    send({id,result:{providerThreadId:"session-a"}});return;
   case "turn/start":
    emit({kind:"turn.open",...turn},{kind:"input.accepted",...turn,clientRequestId:params.clientRequestId},{kind:"item.open",...row});
    send({id:"nested",method:"item/tool/call",params:call});
    send({id,result:{threadId:"thread-a"}});return;
   case "complete":
    emit({kind:"item.close",...row,status:"completed"},{kind:"item.textDelta",...turn,key:{channel:"assistant"},channel:"agentMessage",text:"Hello"},{kind:"item.textClose",...turn,key:{channel:"assistant"},channel:"agentMessage"},{kind:"turn.boundary",...turn,status:"completed"});
    send({id,result:{}});return;
   case "search-test":
    pending=id; send({id:'permit',method:'search/permit',params:{...identity,...params}});return;
   case "quota-test":
    pending=id; send({id:'quota',method:'account/quota',params:{...identity,turnId:'native-turn',model:'fixture',retryAt:null,...params}});return;
   case "job-read":
    send({id:params.id,method:"item/tool/call",params:{...call,turnId:params.turnId}});
    send({id,result:{}});return;
   case "job-run":
    emit({kind:"item.progress",key,snapshot:{...job,status:"pending",taskStatus:"running"},flush:true});
    send({id,result:{}});return;
   case "job-end":
    emit({kind:"item.close",key,item:{...job,status:"completed",taskStatus:"completed",summary:"Output ready"},status:"completed"});
    send({id,result:{}});return;
   case "thread/backgroundTask/ack":ack=params;send({id,result:{ok:true}});return;
   case "get-ack":send({id,result:ack??null});return;
   case "reverse":
    pending=id;send({method:params.method,id:"nested2",params:{...call,...params.args}});return;
   case "last":
    if(last)send({id,result:last});else pending=id;return;
   case "env":
    send({id,result:{mode:process.env.ELECTRON_RUN_AS_NODE,leaked:!!(process.env.NODE_OPTIONS||process.env.ZCC_PRODUCT_SERVER_CREDENTIAL||process.env.UNRELATED),model:process.env.TEST_MODEL,hasKey:!!process.env.TEST_API_KEY}});return;
   case "fail":send({id,error:{message:"failed "+process.env.TEST_API_KEY,code:-32000}});return;
   case "invalid":process.stdout.write("invalid\\n");return;
   case "noise":process.stderr.write("s".repeat(1024*1024+1));return;
   case "oversize":process.stdout.write("x".repeat(8*1024*1024+1)+"\\n");return;
   case "stall-close":
    process.on("SIGTERM",()=>{});setInterval(()=>{},1000);send({id,result:{}});return;
   case "hang":return;
   case "exit":process.exit(19);
   default:send({id,result:params});
  }
 }
};
`;
let dir: string;
let options: ServerBridgeClientOptions;
let client: ServerBridgeClient | undefined;
const response = { success: true, contentItems: [{ type: 'inputText', text: '[]' }] };
const thread = { threadId: 'thread-a', providerThreadId: 'session-a' };
const request = { ...thread, clientRequestId: 'creq_23456789ab' };
const events: Record<string, any>[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'server-provider-test-'));
  const artifactPath = join(dir, 'host-source.js');
  await writeFile(artifactPath, fixture);
  events.length = 0;
  options = {
    artifactPath,
    artifactDigest: createHash('sha256').update(fixture).digest('hex'),
    dataDir: join(dir, 'private'),
    pluginId: 'test-provider',
    env: {
      TEST_API_KEY: 'fake-secret',
      TEST_MODEL: 'test',
      UNRELATED: 'hidden',
      NODE_OPTIONS: '--invalid',
      ZCC_PRODUCT_SERVER_CREDENTIAL: 'hidden',
    },
    onEvent: (e) => {
      events.push(e);
    },
    onToolCall: vi.fn(async () => response),
    onNotification: vi.fn(),
    onExit: vi.fn(),
  };
});
afterEach(async () => {
  await client?.close();
  client = undefined;
  await rm(dir, { recursive: true, force: true });
});
it('uses the verified copy with a minimal environment and cleans up on repeated close', async () => {
  client = await createServerBridgeClient(options);
  await writeFile(options.artifactPath, 'throw Error("changed")');
  expect(await client.request('env', {})).toEqual({
    mode: '1',
    leaked: false,
    hasKey: true,
    model: 'test',
  });
  await expect(client.request('fail', {})).rejects.toThrow('failed [redacted]');
  expect(await readdir(options.dataDir)).toHaveLength(1);
  await Promise.all([client.close(), client.close()]);
  expect(await readdir(options.dataDir)).toEqual([]);
  await expect(client.request('env', {})).rejects.toThrow(/unavailable/);
  expect(options.onExit).not.toHaveBeenCalled();
});
it('binds fallback search authorization to the current provider session', async () => {
  const onSearchPermit = vi.fn(() => true);
  client = await createServerBridgeClient({ ...options, onSearchPermit });
  await client.request('thread/start', { threadId: 'thread-a' });
  const provider = 'anthropic-fallback';
  await expect(client.request('search-test', { provider })).resolves.toBe(true);
  expect(onSearchPermit).toHaveBeenCalledWith('thread-a', provider);
  await expect(client.request('search-test', { provider, providerThreadId: 'stale' })).resolves.toBe(false);
  expect(onSearchPermit).toHaveBeenCalledOnce();
  onSearchPermit.mockReturnValue(false);
  await expect(client.request('search-test', { provider })).resolves.toBe(false);
});

it('rejects invalid digests, tampering and symlink substitutions before launching', async () => {
  await expect(createServerBridgeClient({ ...options, artifactDigest: 'bad' })).rejects.toThrow(/Invalid/);
  await expect(createServerBridgeClient({ ...options, artifactDigest: '0'.repeat(64) })).rejects.toThrow(
    /integrity/,
  );
  const alias = join(dir, 'alias.js');
  await symlink(options.artifactPath, alias);
  await expect(createServerBridgeClient({ ...options, artifactPath: alias })).rejects.toThrow(/artifact/);
  const target = join(dir, 'target');
  await symlink(dir, target, 'dir');
  await expect(createServerBridgeClient({ ...options, dataDir: target })).rejects.toThrow(/directory/);
});
it('assembles canonical turn, input and item IDs, and translates the stop back to provider IDs', async () => {
  client = await createServerBridgeClient(options);
  await client.request('thread/start', { threadId: 'thread-a' });
  await client.request('turn/start', request);
  expect(await client.request('last', {})).toEqual(response);
  expect(options.onNotification).toHaveBeenCalledWith('thread/identity', thread);
  expect(options.onNotification).toHaveBeenCalledWith('thread/openWork', {
    threadId: 'thread-a',
    open: true,
  });
  expect(events.map((x) => x.type)).toEqual(['turn/started', 'turn/input/accepted', 'item/started']);
  const turnId = events[0].scope.turnId;
  expect(turnId).not.toBe('native-turn');
  expect(events[1]).toMatchObject({
    ...thread,
    clientRequestId: request.clientRequestId,
    scope: { kind: 'turn', turnId },
  });
  expect(options.onToolCall).toHaveBeenCalledWith(
    { ...thread, turnId, callId: events[2].item.id, tool: 'library_list', arguments: {} },
    expect.any(AbortSignal),
  );
  expect(await client.request('turn/steer', { ...thread, expectedTurnId: turnId })).toMatchObject({
    expectedTurnId: 'native-turn',
  });
  expect(
    await client.request('thread/stop', { ...thread, activeTurnId: turnId, intent: 'interrupt' }),
  ).toMatchObject({ activeTurnId: 'native-turn' });
  await client.request('complete', {});
  expect(events.at(-1)).toMatchObject({
    ...thread,
    type: 'turn/completed',
    scope: { kind: 'turn', turnId },
    status: 'completed',
  });
  await client.request('thread/stop', { ...thread, intent: 'release' });
  expect(await client.request('reverse', { method: 'item/tool/call' })).toHaveProperty('code', -32601);
});
it('refuses unknown verbs, unbound threads, malformed requests and rejected tool calls', async () => {
  const onToolCall = vi.fn(async () => {
    throw new Error('sensitive reason');
  });
  client = await createServerBridgeClient({ ...options, onToolCall });
  for (const args of [{}, { threadId: 'unknown' }])
    expect(await client.request('reverse', { method: 'item/tool/call', args })).toHaveProperty(
      'code',
      -32601,
    );
  await client.request('thread/start', thread);
  expect(await client.request('reverse', { method: 'unknown' })).toHaveProperty('code', -32601);
  expect(
    await client.request('reverse', { method: 'item/tool/call', args: { arguments: 'wrong' } }),
  ).toHaveProperty('code', -32601);
  expect(
    await client.request('reverse', { method: 'item/tool/call', args: { providerThreadId: 'other' } }),
  ).toHaveProperty('code', -32601);
  expect(onToolCall).not.toHaveBeenCalled();
  expect(
    await client.request('reverse', { method: 'item/tool/call', args: { turnId: 'job:task-one' } }),
  ).toEqual({ code: -32601, message: 'Tool request unavailable' });
  expect(onToolCall).toHaveBeenCalledWith(
    expect.objectContaining({ turnId: 'job:task-one' }),
    expect.any(AbortSignal),
  );
});
it('aborts a waiting tool on release and rejects pending requests on shutdown', async () => {
  let received: AbortSignal | undefined;
  client = await createServerBridgeClient({
    ...options,
    onToolCall: async (_call, signal) => {
      received = signal;
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      return response;
    },
  });
  await client.request('thread/start', thread);
  await client.request('turn/start', request);
  expect(received?.aborted).toBe(false);
  await client.request('thread/stop', { ...thread, intent: 'release' });
  expect(received?.aborted).toBe(true);
  const pending = expect(client.request('hang', {})).rejects.toThrow(/closed/);
  await client.close();
  await pending;
});
it.each(['noise', 'oversize', 'exit', 'invalid', 'hang'])('fails closed on %s', async (method) => {
  client = await createServerBridgeClient({ ...options, timeoutMs: 1500 });
  await expect(client.request(method, {})).rejects.toThrow(/Server provider|server provider/);
  await client.close();
  expect(options.onExit).toHaveBeenCalledOnce();
  expect(await readdir(options.dataDir)).toEqual([]);
});

it.skipIf(process.platform === 'win32')(
  'kills a provider that ignores EOF and SIGTERM and cleans its stage',
  async () => {
    client = await createServerBridgeClient(options);
    await client.request('stall-close', {});
    await client.close();
    expect(await readdir(options.dataDir)).toEqual([]);
  },
  10000,
);

it('times out an unresponsive tool handler without killing a healthy provider', async () => {
  let received: AbortSignal | undefined;
  client = await createServerBridgeClient({
    ...options,
    onToolCall: async (_call, signal) => {
      received = signal;
      return new Promise(() => {});
    },
  });
  await client.request('thread/start', thread);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await client.request('turn/start', request);
    expect(received?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(received?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
  await expect(client.request('last', {})).resolves.toMatchObject({ code: -32601 });
});

it('rejects a bridge without a compatible grammar, and always removes the temporary copy', async () => {
  const old = fixture.replace('grammarVersions:[3,3]', 'grammarVersions:[2,2]');
  await writeFile(options.artifactPath, old);
  await expect(
    createServerBridgeClient({
      ...options,
      artifactDigest: createHash('sha256').update(old).digest('hex'),
    }),
  ).rejects.toThrow(/Incompatible/);
  expect(await readdir(options.dataDir)).toEqual([]);
});

it.each([false, true])(
  'keeps the script identity after restart and acknowledges only persisted completion (%s)',
  async (persisted) => {
    const id = 'job:2d958641-2494-4a07-bdcd-22c87f37924c';
    client = await createServerBridgeClient(options);
    await client.request('thread/start', thread);
    await client.request('job-run', {});
    expect(events.at(-1)).toMatchObject({
      ...thread,
      type: 'item/backgroundTask/progress',
      item: { id, status: 'pending' },
    });
    await client.close();
    client = await createServerBridgeClient({
      ...options,
      onEvent: (e) => {
        events.push(e);
        return persisted;
      },
    });
    await client.request('thread/start', thread);
    await client.request('job-end', {});
    expect(events.at(-1)).toMatchObject({
      ...thread,
      type: 'item/backgroundTask/completed',
      item: { id, status: 'completed', summary: 'Output ready' },
    });
    expect(await client.request('get-ack', {})).toEqual(
      persisted ? { ...thread, providerItemId: id } : null,
    );
  },
);

it('cancels pending reads for the settled script alone', async () => {
  const signals = new Map<string | null, AbortSignal>();
  client = await createServerBridgeClient({
    ...options,
    onToolCall: async (call, signal) => {
      signals.set(call.turnId, signal);
      return new Promise(() => {});
    },
  });
  await client.request('thread/start', thread);
  const first = 'job:2d958641-2494-4a07-bdcd-22c87f37924c';
  const second = 'job:other';
  await client.request('job-read', { id: 'read1', turnId: first });
  await client.request('job-read', { id: 'read2', turnId: second });
  await client.request('job-end', {});
  expect(signals.get(first)?.aborted).toBe(true);
  expect(signals.get(second)?.aborted).toBe(false);
  await client.request('get-ack', {});
});

it('keeps quota decisions on the authenticated child channel and out of tool events', async () => {
  const onQuota = vi.fn(async () => ({ key: 'synthetic-secret', label: 'Fixture' }));
  client = await createServerBridgeClient({ ...options, onQuota });
  await client.request('thread/start', { threadId: 'thread-a' });
  await client.request('turn/start', request);
  await client.request('last', {});
  expect(await client.request('quota-test', {})).toEqual({ key: 'synthetic-secret', label: 'Fixture' });
  expect(onQuota).toHaveBeenCalledWith(
    expect.objectContaining({ threadId: 'thread-a', turnId: events[0]!.scope.turnId }),
  );
  expect(await client.request('quota-test', { providerThreadId: 'wrong' })).toHaveProperty('code');
  expect(onQuota).toHaveBeenCalledOnce();
  expect(JSON.stringify(events)).not.toContain('synthetic-secret');
});
