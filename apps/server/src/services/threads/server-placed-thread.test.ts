import { storeAttachment } from '../projects/attachments.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getConversationThread,
  getHost,
  listAllHosts,
  listConversationThreadEventsWindow,
  listDeferredThreadMessages,
  listServerThreadsToRecover,
  openDatabase,
  SERVER_PLACEMENT_HOST_ID,
  setServerThreadOpenWork,
  updateConversationThreadStatus,
  upsertHost,
  type ZccDatabase
} from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import { createConversationFromRequest, type CreateConversationInput } from './conversation-create.js';
import {
  archiveConversation,
  flushHeldConversationSends,
  resumeConversation,
  sendConversationTurn,
  stopConversation,
  unarchiveConversation
} from './conversation-lifecycle.js';
import { compactConversation } from './conversation-compact.js';
import { registerThreadProvider } from './thread-provider-catalog.js';
import { recoverServerPlacedThreads } from './server-placed-thread.js';
import { resolveConversationRuntimeState } from './conversation-runtime-display.js';

const runtime = vi.hoisted(() => ({
  submit: vi.fn(async (_args: { clientRequestId: string }) => ({ providerThreadId: 'durable-1' })),
  resume: vi.fn(async (): Promise<{ pendingRequestId: string | null }> => ({ pendingRequestId: null })),
  close: vi.fn(async () => {}),
  hasBackgroundWork: vi.fn(() => false),
  stopAllBackgroundTasks: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
  compact: vi.fn(async () => {}),
  models: vi.fn(async () => ({
    models: [
      {
        id: 'model-a',
        model: 'model-a',
        isDefault: true,
        defaultReasoningEffort: 'none',
        supportedReasoningEfforts: [{ reasoningEffort: 'none' }]
      },
      {
        id: 'model-b',
        model: 'model-b',
        isDefault: false,
        defaultReasoningEffort: 'low',
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }]
      }
    ],
    selectedOnlyModels: []
  }))
}));
vi.mock('../providers/server-threads.js', () => ({ serverThreads: () => runtime }));

let db: ZccDatabase;
let dir: string;
let ctx: ProductHttpContext;
let unregister: () => void;
const machine = vi.fn(() => {
  throw new Error('No machine is available');
});
const admit = vi.fn(async (): Promise<{ action: string; message?: string }> => ({ action: 'proceed' }));
const start = (overrides: Partial<CreateConversationInput> = {}) =>
  createConversationFromRequest(ctx, {
    projectId: 'p',
    providerId: 'test-server',
    input: ['read'],
    ...overrides
  });

beforeEach(() => {
  vi.clearAllMocks();
  dir = mkdtempSync(join(tmpdir(), 'server-thread-'));
  db = openDatabase(join(dir, 'db.sqlite'));
  unregister = registerThreadProvider(
    'test-owner',
    {
      id: 'test-server',
      displayName: 'Test server',
      capabilities: {
        supportsServiceTier: false,
        fork: 'none',
        supportsManualCompaction: true,
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ['accept-edits'],
        reasoningLevels: ['low', 'medium']
      },
      composerActions: []
    },
    undefined,
    undefined,
    { id: 'test-server', environment: [] }
  ).unregister;
  const project = { id: 'p', name: 'No machine', path: '', remote: { host: 'offline', user: 'nobody' } };
  ctx = {
    db,
    dataDir: dir,
    toProjects: () => [project],
    projects: { list: () => [project] },
    config: { getConfig: () => ({ customModels: [] }) },
    hub: { emit: vi.fn() },
    plugins: { admitDispatch: admit, emitThreadEvent: vi.fn(async () => {}) },
    pendingInteractions: {
      interruptPendingInteractionsForThreadIds: vi.fn(),
      hasPendingThreadInteraction: () => false
    },
    hostHub: {
      ensureHostSessionReady: machine,
      resolveHostId: machine,
      callHostOnlineRpc: machine,
      connectedHostIds: machine
    }
  } as unknown as ProductHttpContext;
});
afterEach(async () => {
  await new Promise((resolve) => setImmediate(resolve));
  unregister();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('server-placed conversations', () => {
  it('creates a registered project thread without a host, then delivers follow-ups and compact', async () => {
    const thread = await start();
    expect(thread).toMatchObject({
      providerThreadId: 'durable-1',
      environmentId: null,
      hostId: SERVER_PLACEMENT_HOST_ID,
      status: 'active'
    });
    expect(resolveConversationRuntimeState(ctx, thread).displayStatus).toBe('active');
    expect(getHost(db, thread.hostId)).toBeNull();
    expect(listAllHosts(db)).toEqual([]);
    expect(() => upsertHost(db, { id: thread.hostId, name: 'fake', hostKeyHash: 'key' })).toThrow(/Reserved/);
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM environments').get()).toEqual({ n: 0 });
    expect(runtime.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        thread: expect.objectContaining({ id: thread.id }),
        clientRequestId: expect.stringMatching(/^creq_/),
        input: [expect.objectContaining({ text: 'read' })]
      })
    );
    updateConversationThreadStatus(db, thread.id, 'idle');
    await sendConversationTurn(ctx, thread.id, ['again']);
    expect(runtime.submit).toHaveBeenCalledTimes(2);
    updateConversationThreadStatus(db, thread.id, 'idle');
    await compactConversation(ctx, thread.id);
    expect(runtime.compact).toHaveBeenCalledWith(
      expect.objectContaining({ id: thread.id }),
      expect.stringMatching(/^creq_/)
    );
    expect(machine).not.toHaveBeenCalled();
  });

  it('inlines a Project upload for start and follow-up only, retaining an attachment reference in the durable client event',async()=>{
    const bytes=await (await import('sharp')).default({create:{width:8,height:8,channels:3,background:'#eee'}}).png().toBuffer();
    const stored=await storeAttachment(dir,'p',{name:'sample.png',type:'image/png',size:bytes.length,arrayBuffer:async()=>new Uint8Array(bytes).buffer});
    const part={type:'localImage' as const,path:stored.path};
    const expected={type:'image',url:'data:image/png;base64,'+bytes.toString('base64')};
    const base=await runtime.models();
    const models=base.models.map(row=>({...row,supportsImageInput:true}));
    runtime.models.mockResolvedValueOnce({...base,models}).mockResolvedValueOnce({...base,models});
    Object.assign(ctx.plugins!,{getSettings:()=>({values:{allowImageInput:true}})});
    const thread=await start({input:[],promptInput:[part]});
    expect(runtime.submit).toHaveBeenCalledWith(expect.objectContaining({input:[expected]}));
    const events=listConversationThreadEventsWindow(db,thread.id,{limit:10,type:['client/turn/requested']});
    expect(JSON.stringify(events)).toContain(stored.path);
    expect(JSON.stringify(events)).not.toContain(expected.url);
    updateConversationThreadStatus(db, thread.id, 'idle');
    const text={type:'text' as const,text:'Inspect',mentions:[]};
    await sendConversationTurn(ctx,thread.id,[text,part]);
    expect(runtime.submit).toHaveBeenLastCalledWith(expect.objectContaining({input:[text,expected]}));
    expect(machine).not.toHaveBeenCalled();
  });

  it('preserves concrete defaults on prepare, switches model without inheriting unsupported effort, and honors overrides', async () => {
    const idle = await start({ deferFirstTurn: true, input: [] });
    const events = () =>
      listConversationThreadEventsWindow(db, idle.id, {
        limit: 1,
        type: ['thread/prepared', 'client/turn/requested']
      })[0]?.payload;
    expect(events()).toMatchObject({ execution: { model: 'model-a', reasoningLevel: 'none' } });
    await sendConversationTurn(ctx, idle.id, ['first']);
    expect(events()).toMatchObject({ execution: { model: 'model-a', reasoningLevel: 'none' } });
    updateConversationThreadStatus(db, idle.id, 'idle');
    await sendConversationTurn(ctx, idle.id, ['switch'], 'start', { model: 'model-b' });
    expect(events()).toMatchObject({ execution: { model: 'model-b', reasoningLevel: 'low' } });
    updateConversationThreadStatus(db, idle.id, 'idle');
    await sendConversationTurn(ctx, idle.id, ['override'], 'start', { reasoningLevel: 'high' });
    expect(events()).toMatchObject({ execution: { model: 'model-b', reasoningLevel: 'high' } });
    await expect(start({ model: 'model-a', reasoningLevel: 'high' })).rejects.toMatchObject({
      code: 'invalid-reasoning-level'
    });
    await expect(start({ model: 'absent' })).rejects.toMatchObject({ code: 'invalid-model' });
    const catalog = await runtime.models();
    runtime.models.mockResolvedValueOnce({
      ...catalog,
      models: catalog.models.map((row) => ({ ...row, isDefault: false }))
    });
    await expect(start()).rejects.toMatchObject({ code: 'invalid-model' });
    expect(machine).not.toHaveBeenCalled();
  });

  it('checks project, text, admission and requested environment before creating any records', async () => {
    await expect(start({ projectId: 'unknown' })).rejects.toMatchObject({ code: 'unknown-project' });
    await expect(start({ environment: { kind: 'personal' } })).rejects.toMatchObject({ code: 'unsupported' });
    await expect(start({ promptInput: [{ type: 'localImage', path: '/tmp/picture.png' }] })).rejects.toMatchObject(
      { code: 'invalid-input' }
    );
    admit.mockResolvedValueOnce({ action: 'reject', message: 'blocked' });
    await expect(start()).rejects.toMatchObject({ code: 'dispatch_rejected' });
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM threads').get()).toEqual({ n: 0 });
    expect(machine).not.toHaveBeenCalled();
  });

  it('restores an idle thread and closes a stopped or archived one without host RPC', async () => {
    const thread = await start();
    await stopConversation(ctx, thread.id);
    expect(runtime.stop).toHaveBeenCalledOnce();
    expect(getConversationThread(db, thread.id)?.status).toBe('idle');
    await resumeConversation(ctx, thread.id);
    expect(runtime.resume).toHaveBeenCalledOnce();
    await stopConversation(ctx, thread.id);
    expect(runtime.close).toHaveBeenCalledOnce();
    await archiveConversation(ctx, thread.id);
    expect(runtime.close).toHaveBeenCalledTimes(2);
    expect((await unarchiveConversation(ctx, thread.id)).archivedAt).toBeNull();
    expect(machine).not.toHaveBeenCalled();
  });

  it('prepares an empty session, then admits one turn and queues a busy follow-up', async () => {
    const idle = await start({ input: [], deferFirstTurn: true });
    expect(idle.status).toBe('idle');
    expect(runtime.submit).not.toHaveBeenCalled();
    await expect(resumeConversation(ctx, idle.id)).rejects.toMatchObject({ code: 'not_resumable' });
    await expect(compactConversation(ctx, idle.id)).rejects.toMatchObject({ code: 'not_resumable' });
    await sendConversationTurn(ctx, idle.id, ['first']);
    await sendConversationTurn(ctx, idle.id, ['later']);
    expect(runtime.submit).toHaveBeenCalledOnce();
    expect(listDeferredThreadMessages(db, idle.id)).toHaveLength(1);
    await expect(sendConversationTurn(ctx, idle.id, ['steer'], 'steer')).rejects.toMatchObject({
      code: 'already_active'
    });
    updateConversationThreadStatus(db, idle.id, 'idle');
    await flushHeldConversationSends(ctx, idle.id);
    expect(runtime.submit).toHaveBeenCalledTimes(2);
    expect(listDeferredThreadMessages(db, idle.id)).toHaveLength(0);
    expect(machine).not.toHaveBeenCalled();
  });

  it('resumes a pending call exactly once and redelivers the original request ID only for a gap', async () => {
    const active = await start();
    const id = runtime.submit.mock.calls[0]![0].clientRequestId;
    runtime.resume.mockResolvedValueOnce({ pendingRequestId: id });
    await recoverServerPlacedThreads(ctx);
    expect(runtime.submit).toHaveBeenCalledOnce();
    await recoverServerPlacedThreads(ctx);
    expect(runtime.submit).toHaveBeenCalledTimes(2);
    expect(runtime.submit.mock.calls[1]?.[0]).toMatchObject({ clientRequestId: id, input: [{ text: 'read' }] });
    expect(
      listConversationThreadEventsWindow(db, active.id, { type: 'client/turn/requested', limit: 10 })
    ).toHaveLength(1);
    expect(machine).not.toHaveBeenCalled();
  });

  it('recovers only marked idle sessions and settles interrupted starts, stops and mismatches', async () => {
    const idle = await start();
    updateConversationThreadStatus(db, idle.id, 'idle');
    expect(listServerThreadsToRecover(db, '')).toEqual([]);
    setServerThreadOpenWork(db, idle.id, true);
    await recoverServerPlacedThreads(ctx);
    expect(runtime.resume).toHaveBeenCalledOnce();
    setServerThreadOpenWork(db, idle.id, false);
    const stopping = await start();
    updateConversationThreadStatus(db, stopping.id, 'stopping');
    const missing = await start({ input: [], deferFirstTurn: true });
    updateConversationThreadStatus(db, missing.id, 'starting');
    const mismatch = await start();
    runtime.resume.mockResolvedValueOnce({ pendingRequestId: 'different' });
    await recoverServerPlacedThreads(ctx);
    expect(runtime.stop).toHaveBeenCalledOnce();
    expect(getConversationThread(db, stopping.id)?.status).toBe('idle');
    expect(getConversationThread(db, missing.id)?.status).toBe('error');
    expect(getConversationThread(db, mismatch.id)?.status).toBe('error');
    expect(runtime.submit).toHaveBeenCalledTimes(3);
    expect(machine).not.toHaveBeenCalled();
  });

  it('blocks a late acceptance after Stop and avoids recording a replacement session', async () => {
    const idle = await start({ input: [], deferFirstTurn: true });
    let finish!: (value: { providerThreadId: string }) => void;
    runtime.submit.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const pending = sendConversationTurn(ctx, idle.id, ['hello']);
    const rejected = expect(pending).rejects.toMatchObject({ code: 'send_cancelled' });
    await vi.waitFor(() => expect(runtime.submit).toHaveBeenCalledOnce());
    await stopConversation(ctx, idle.id);
    finish({ providerThreadId: 'late' });
    await rejected;
    expect(getConversationThread(db, idle.id)).toMatchObject({ status: 'idle', providerThreadId: null });
    expect(machine).not.toHaveBeenCalled();
  });

  it('refuses a different identity on reply and never replays a compaction on startup', async () => {
    const thread = await start();
    updateConversationThreadStatus(db, thread.id, 'idle');
    runtime.submit.mockResolvedValueOnce({ providerThreadId: 'wrong' });
    await expect(sendConversationTurn(ctx, thread.id, ['next'])).rejects.toMatchObject({
      code: 'provider_thread_mismatch'
    });
    expect(getConversationThread(db, thread.id)?.providerThreadId).toBe('durable-1');
    updateConversationThreadStatus(db, thread.id, 'idle');
    await compactConversation(ctx, thread.id);
    await recoverServerPlacedThreads(ctx);
    expect(runtime.compact).toHaveBeenCalledOnce();
    expect(runtime.resume).not.toHaveBeenCalled();
    expect(getConversationThread(db, thread.id)?.status).toBe('error');
  });

  it('retains durable stop intent until the provider confirms cancellation', async () => {
    const thread = await start();
    runtime.stop.mockRejectedValueOnce(new Error('offline'));
    await expect(stopConversation(ctx, thread.id)).rejects.toMatchObject({ code: 'stop_pending' });
    expect(getConversationThread(db, thread.id)?.status).toBe('stopping');
    await expect(sendConversationTurn(ctx, thread.id, ['new'])).rejects.toMatchObject({ code: 'stopping' });
    runtime.stop.mockRejectedValueOnce(new Error('still offline'));
    await recoverServerPlacedThreads(ctx);
    expect(getConversationThread(db, thread.id)?.status).toBe('stopping');
    await recoverServerPlacedThreads(ctx);
    expect(runtime.stop).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'stopping' }));
    expect(getConversationThread(db, thread.id)?.status).toBe('idle');
    expect(machine).not.toHaveBeenCalled();
  });

  it('settles an offline failure and never routes to a machine if the provider disappears', async () => {
    runtime.submit.mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(start()).rejects.toThrow('provider unavailable');
    const [{ id, status }] = db.sqlite.prepare('SELECT id,status FROM threads').all() as Array<{
      id: string;
      status: string;
    }>;
    expect(status).toBe('error');
    await sendConversationTurn(ctx, id, ['retry']);
    expect(getConversationThread(db, id)?.status).toBe('active');
    unregister();
    await expect(sendConversationTurn(ctx, id, ['not allowed'])).rejects.toMatchObject({
      code: 'provider_unavailable'
    });
    expect(machine).not.toHaveBeenCalled();
  });
});

describe('server background work outlives its spawning turn', () => {
  it('keeps running jobs and the recovery marker through foreground and idle Stop', async () => {
    const row = await start();
    setServerThreadOpenWork(db, row.id, true);
    await stopConversation(ctx, row.id);
    expect(runtime.stop).toHaveBeenCalledOnce();
    expect(listServerThreadsToRecover(db, '')).toContain(row.id);
    runtime.hasBackgroundWork.mockReturnValueOnce(true);
    await stopConversation(ctx, row.id);
    expect(runtime.close).not.toHaveBeenCalled();
    expect(runtime.stopAllBackgroundTasks).not.toHaveBeenCalled();
    expect(listServerThreadsToRecover(db, '')).toContain(row.id);
  });
  it.each(['active', 'idle'] as const)(
    'stops all jobs before releasing an %s thread for a move',
    async (status) => {
      const row = await start();
      updateConversationThreadStatus(db, row.id, status);
      setServerThreadOpenWork(db, row.id, true);
      await stopConversation(ctx, row.id, { requireHostRelease: true });
      expect(runtime.stopAllBackgroundTasks).toHaveBeenCalledOnce();
      expect(runtime.close).toHaveBeenCalledOnce();
      expect(runtime.stopAllBackgroundTasks.mock.invocationCallOrder[0]).toBeLessThan(
        runtime.close.mock.invocationCallOrder[0]!,
      );
      expect(listServerThreadsToRecover(db, '')).not.toContain(row.id);
      expect(machine).not.toHaveBeenCalled();
    },
  );
  it.each(['archive', 'release'])(
    'keeps recovery and permits retry if stopping jobs for %s fails',
    async (action) => {
      const row = await start();
      updateConversationThreadStatus(db, row.id, 'idle');
      setServerThreadOpenWork(db, row.id, true);
      runtime.stopAllBackgroundTasks.mockRejectedValueOnce(new Error('could not stop'));
      const run = () =>
        action === 'archive'
          ? archiveConversation(ctx, row.id)
          : stopConversation(ctx, row.id, { requireHostRelease: true });
      await expect(run()).rejects.toMatchObject({ code: 'stop_pending' });
      expect(runtime.close).not.toHaveBeenCalled();
      expect(getConversationThread(db, row.id)?.archivedAt).toBeNull();
      expect(listServerThreadsToRecover(db, '')).toContain(row.id);
      await run();
      expect(runtime.close).toHaveBeenCalledOnce();
      expect(listServerThreadsToRecover(db, '')).not.toContain(row.id);
    },
  );
});
