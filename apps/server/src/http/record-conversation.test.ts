import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindRecordConversation, bindRecordFork, markRecordDispatchStarted, openDatabase, upsertHost, createEnvironment, createConversationThread, archiveConversationThread,
  type RecordConversationBinding, type ZccDatabase } from '@zana-ai/zcc-db';
import { createPluginApi } from '../plugins/plugin-api.js';
import { authorizedRecordPage, openRecordConversation, recordConversationInput, relatedRecordThreads } from './record-conversation.js';
import type { PluginSdkRecordThreadArgs } from '@zana-ai/zcc-plugin-sdk/server';
import { sendConversationTurn, forkConversation } from '../services/threads/conversation-lifecycle.js';
import type { ProductHttpContext } from './product-context.js';

const page = { pluginId: 'crm', panel: 'sales', view: 'deal', page: { title: 'Deal', mention: {providerId: 'records', itemId: 'account-A/deal-1'} } };
let db: ZccDatabase, dir: string, ctx: ProductHttpContext, hostId: string, environmentId: string;
const resolveMention = vi.fn();
const status = vi.fn();
const props = (): PluginSdkRecordThreadArgs => ({ projectId: 'p', hostId, assistantId: 'prep:1', page });
const send = { prompt: 'Prepare the meeting.', requestId: 'first' };
const spawn = vi.fn(async (binding: RecordConversationBinding, _content: string) => {
  const row = createConversationThread(db, {projectId:'p', hostId, environmentId, providerId:'codex',title:'Prep',visibility:'visible',originPluginId:'helpers'});
  bindRecordConversation(db, row.id, binding);
  markRecordDispatchStarted(db, row.id);
  return { id:row.id };
});
const open = (args: Partial<PluginSdkRecordThreadArgs> = {}) => openRecordConversation(ctx, 'helpers', {...props(),...args}, spawn);
beforeEach(() => {
  dir=mkdtempSync(join(tmpdir(),'record-conversation-')); db=openDatabase(join(dir,'z.sqlite'));
  hostId=upsertHost(db,{name:'Test',hostKeyHash:'a'.repeat(64)}).id;
  environmentId=createEnvironment(db,{projectId:'p',hostId,path:dir,workspaceProvisionType:'unmanaged'}).id;
  resolveMention.mockReset().mockResolvedValue({ok:true,context:'Record field value'});status.mockReset().mockReturnValue('running');spawn.mockClear();
  ctx={db,verifyCheckout:async()=>{},hostHub:{resolveHostId:(id:string)=>id},toProjects:()=>[{id:'p',hostId}],plugins:{status,resolveMention,get:()=>({name:'CRM'})}} as unknown as ProductHttpContext;
});
afterEach(()=>{db.close();rmSync(dir,{recursive:true,force:true})});

it('opens a draft without reading, atomically binds on send and resumes one default conversation',async()=>{
  expect(await open()).toBeNull();expect(resolveMention).not.toHaveBeenCalled();expect(spawn).not.toHaveBeenCalled();
  const id=await open({send});
  expect(resolveMention).toHaveBeenCalledWith({pluginId:'crm',itemId:'records:account-A/deal-1'});
  expect(await open({send})).toBe(id);expect(await open()).toBe(id);expect(spawn).toHaveBeenCalledTimes(1);
  await expect(open({send:{...send,requestId:'other'}})).rejects.toThrow('Reopen');
  expect(await relatedRecordThreads(ctx,page)).toMatchObject([{id,title:'Prep',projectId:'p'}]);
  expect(await authorizedRecordPage(ctx,id!)).toEqual({...page,projectId:'p'});
  const bound=await authorizedRecordPage(ctx,id!);
  const input=await recordConversationInput(ctx,'Next question',bound!,page) as any[];
  expect(input[0].text).toBe('Next question');expect(input.at(-1)).toMatchObject({visibility:'agent-only',text:expect.stringContaining('Record field value')});
  expect(input[1].text).toContain('account-A/deal-1');
  expect(await authorizedRecordPage(ctx,'unknown')).toBeNull();
  archiveConversationThread(db,id!);expect(await relatedRecordThreads(ctx,page)).toEqual([]);expect(await open()).toBe(id);
  db.sqlite.prepare('DELETE FROM threads WHERE id=?').run(id);expect(await open()).toBeNull();
});

it('separates users/connections, bots, projects and resources and refuses a switched draft',async()=>{
  const a=await open({send});const other={...page,page:{...page.page,mention:{...page.page.mention,itemId:'account-B/deal-1'}}};
  expect(await open({page:other})).toBeNull();expect(await open({assistantId:'triage:1'})).toBeNull();
  await expect(recordConversationInput(ctx,'Next',{...page,projectId:'p'},other)).rejects.toThrow('different record');
  await expect(open({page:{...page,projectId:'other-project'}})).rejects.toThrow('different Projects');
  expect(await open({page:other,send})).not.toBe(a);expect(await relatedRecordThreads(ctx,page)).toHaveLength(1);
  await expect(open({projectId:'unknown'})).rejects.toThrow('available Project');
  await expect(relatedRecordThreads(ctx,{...page,projectId:'unknown'})).rejects.toThrow('Project is unavailable');
  ctx.toProjects=()=>[];expect(await relatedRecordThreads(ctx,page)).toEqual([]);await expect(authorizedRecordPage(ctx,a!)).rejects.toThrow('Project is unavailable');
});

it('uses the actual remote Project host and recovers attempts abandoned before first dispatch', async () => {
  const local = ctx.toProjects()[0]!;
  ctx.toProjects = () => [{...local, remote: {host:'example', user:'test'}}] as ReturnType<ProductHttpContext['toProjects']>;
  await expect(open({hostId:'other-host', send})).rejects.toThrow('another machine');
  let failedThread = '';
  const failed = async (binding: RecordConversationBinding) => {
    const row = createConversationThread(db, {projectId:'p', hostId, environmentId, providerId:'codex', title:'Failed first start'});
    failedThread = row.id;
    bindRecordConversation(db, row.id, binding);
    throw Error('model validation failed');
  };
  await expect(openRecordConversation(ctx, 'helpers', {...props(), send}, failed)).rejects.toThrow('model validation failed');
  expect(await open()).toBeNull();
  expect(await relatedRecordThreads(ctx, page)).toEqual([]);
  const retried = await open({send});
  expect(retried).not.toBe(failedThread);
  expect(await open({hostId:undefined, send})).toBe(retried);
  expect(await authorizedRecordPage(ctx, failedThread)).toMatchObject({pluginId:'crm'});
  expect(await relatedRecordThreads(ctx,page)).toMatchObject([{id:retried}]);
});

it('blocks revoked record access at the shared send boundary, including plugin and queued delivery', async () => {
  const id = await open({send});
  const fork = createConversationThread(db, {projectId:'p', hostId, environmentId, providerId:'codex', title:'Forked', originPluginId:'helpers'});
  bindRecordFork(db, id!, fork.id);
  expect(await open()).toBe(id);
  expect(await authorizedRecordPage(ctx, fork.id)).toMatchObject({pluginId:'crm'});
  expect(await relatedRecordThreads(ctx, page)).toHaveLength(2);
  resolveMention.mockResolvedValue({ok:false, error:'Record access revoked'});
  await expect(forkConversation(ctx, id!)).rejects.toThrow('Record access revoked');
  await expect(sendConversationTurn(ctx, fork.id, 'Forked question')).rejects.toThrow('Record access revoked');
  await expect(sendConversationTurn(ctx, id!, 'Follow up', 'auto')).rejects.toThrow('Record access revoked');
  await expect(sendConversationTurn(ctx, id!, 'Queued', 'queue-if-active', undefined, {drain:true})).rejects.toThrow('Record access revoked');
  await expect(sendConversationTurn(ctx, id!, 'From plugin', 'auto', undefined, {origin:'system'})).rejects.toThrow('Record access revoked');
});

it('checks live provider and validates reference, prompt, response size and lost access',async()=>{
  await expect(open({page:{...page,page:{title:'Missing reference'}}})).rejects.toThrow('record reference');
  await expect(open({send:{prompt:' ',requestId:'a'}})).rejects.toThrow('message and request ID');
  await expect(relatedRecordThreads(ctx,{})).rejects.toThrow('Choose a record');
  status.mockReturnValue('stopped');await expect(open({send})).rejects.toThrow('provider is unavailable');status.mockReturnValue('running');
  const a=await open({send});resolveMention.mockResolvedValue({ok:false,error:'Revoked'});
  await expect(open()).rejects.toThrow('Revoked');await expect(relatedRecordThreads(ctx,page)).rejects.toThrow('Revoked');
  await expect(authorizedRecordPage(ctx,a!)).rejects.toThrow('Revoked');await expect(recordConversationInput(ctx,'Hi',{...page,projectId:'p'})).rejects.toThrow('Revoked');
  resolveMention.mockResolvedValue({ok:true,context:'   '});await expect(open()).rejects.toThrow('unavailable');
  resolveMention.mockResolvedValue({ok:true,context:'a'.repeat(60001)});await expect(open()).rejects.toThrow('size');
});

it('serializes concurrent creation and releases a failed first attempt',async()=>{
  let release!:()=>void;const gate=new Promise<void>(r=>{release=r});
  const slow=vi.fn(async(_binding: RecordConversationBinding, _context:string)=>{await gate;throw Error('host restarted')});
  const opening=openRecordConversation(ctx,'helpers',{...props(),send},slow);
  await vi.waitFor(()=>expect(slow).toHaveBeenCalledTimes(1));
  const joined = open({send});
  await expect(open({send:{...send,requestId:'other'}})).rejects.toThrow('opening');
  const failures = Promise.all([expect(opening).rejects.toThrow('host restarted'), expect(joined).rejects.toThrow('host restarted')]);
  release(); await failures;
  await expect(open({send})).resolves.toBeTypeOf('string');
});

it('exposes an authorized record-bound bot conversation through the public plugin SDK', async () => {
  const spawnThread = vi.fn<NonNullable<NonNullable<Parameters<typeof createPluginApi>[2]>['spawnThread']>>(
    async (args) => {
      expect(args).toMatchObject({
        pluginId: 'helpers',
        projectId: 'p',
        hostId,
        providerId: 'codex',
        permissionMode: 'auto',
        visibility: 'visible',
        prompt: send.prompt
      });
      return spawn(args.record!.binding, args.record!.content);
    }
  );
  const handle = createPluginApi('helpers', dir, { productContext: ctx, spawnThread });
  const unavailable = createPluginApi('detached', dir);
  try {
    await expect(unavailable.api.sdk.threads.recordConversation(props())).rejects.toThrow('unavailable');
    const args = { ...props(), providerId: 'codex', send };
    await expect(handle.api.sdk.threads.recordConversation(args)).resolves.toBeTypeOf('string');
    const second = { ...args, assistantId: 'another', pluginMetadata: { topic: 'Account review' } };
    const result = await handle.api.sdk.threads.recordConversation(second);
    expect(result).toBeTypeOf('string');
    expect(spawnThread.mock.calls[1]![0].pluginMetadata).toEqual(second.pluginMetadata);
    expect(spawnThread.mock.calls[1]![0].record?.content).toBe('Record field value');
    await expect(handle.api.sdk.threads.recordConversation({ ...second, send: undefined })).resolves.toBe(
      result
    );
    expect(spawnThread).toHaveBeenCalledTimes(2);
  } finally {
    await handle.dispose();
    await unavailable.dispose();
  }
});
