import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { createPluginServicesRegistry } from '@zana-ai/zcc-plugin-sdk/server';
import { describe, it, expect, vi } from 'vitest';
import plugin from '../server.mjs';
import { MemoryStore } from './memory-store.js';
import { createMemorySqlite } from './test-db.js';

async function fixture() {
  const services = createPluginServicesRegistry();
  const owner = { key: 'scout@123', tag: 'bot:scout', createdAt: 123, projectId: 'p', members: ['home'], chats: [{ id: 'home', title: 'Home' }] };
  const other = { ...owner, key: 'other@123', tag: 'bot:other', members: ['other'], chats: [{ id: 'other', title: 'Home' }] };
  const scope = vi.fn((id: string) => id === 'scout' ? owner : other);
  services.provide('bots', { memoryScopeForBot: scope, memoryOwnerForThread: (id: string) => id === 'home' ? owner : id === 'other' ? other : null });
  const database = createMemorySqlite();
  const { harness, zcc } = createFakePluginHost({ pluginId: 'memory', database, services });
  const get = vi.fn().mockResolvedValue({ id: 'home', originPluginId:'bots', projectId: 'p', status: 'idle' });
  const events = vi.fn().mockResolvedValue([
    { seq:5, type:'turn.completed',payload:{status:'completed',scope:{turnId:'t'}} },
    { seq:4, type:'item/completed',payload:{scope:{turnId:'t'},item:{type:'mcpToolCall',text:'Private tool output'}} },
    { seq:3, type:'item/completed',payload:{scope:{turnId:'other'},item:{type:'agentMessage',text:'Old answer'}} },
    { seq:2, type:'item/completed',payload:{scope:{turnId:'t'},item:{type:'agentMessage',text:'A completed test reply.'}} }
  ]);
  await plugin({ ...zcc, sdk: { ...zcc.sdk, threads: { ...zcc.sdk.threads, get, events:{list:events} } } });
  const call = (action: string, fields: object = {}) => harness.callRpc('desktop.botMemory', { botId: 'scout', action, ...fields }) as Promise<any>;
  const cli = (argv: string[], threadId: string) => harness.runCli([...argv, '--json'], { projectId: 'p', threadId });
  return { services, harness, owner, other, scope, call, cli, get, events, store: new MemoryStore(database) };
}
const fields = { sourceThreadId: 'home', name: 'preference', summary: 'Use Friday', details: 'Prepare on Friday.' };

describe('bot-owned native memory', () => {
  it('saves a manual memory in the bot project without a source conversation', async () => {
    const f = await fixture();
    const { id } = await f.call('save', { name: 'manual', summary: 'Preference', details: 'Use brief reports.' });
    expect(f.get).not.toHaveBeenCalled();
    expect((await f.call('list')).memories).toMatchObject([{ id, editable: true, sourceThreadId: null }]);
    expect((await f.call('list', { botId: 'other' })).memories).toEqual([]);
  });
  it('previews a completed reply, saves only on review, preserves source and checks revisions on edits', async () => {
    const f = await fixture();
    expect(await f.call('draft', { sourceThreadId: 'home' })).toEqual({ details: 'A completed test reply.' });
    expect((await f.call('list')).memories).toEqual([]);
    const { id } = await f.call('save', fields);
    expect((await f.call('list', { query:'FRIDAY' })).memories).toMatchObject([{ id, version:1, editable:true, sourceThreadId:'home' }]);
    await f.call('update', { id, version:1, summary:'Use Tuesday', details:'Prepare on Tuesday.' });
    await expect(f.call('forget', { id, version:1 })).rejects.toThrow('version conflict');
    expect((await f.call('list', { query:'Friday' })).memories).toEqual([]);
    expect((await f.call('list')).memories[0]).toMatchObject({ version:2, sourceThreadId:'home' });
    await f.call('forget', { id, version:2 });
    expect((await f.call('list')).memories).toEqual([]);
  });
  it('isolates same-project bots across the profile, catalog, admin legacy RPC and CLI read/write surfaces', async () => {
    const f = await fixture();
    const { id } = await f.call('save', fields);
    expect((await f.call('list', { botId:'other', projectId:'p', key:f.owner.key, tag:f.owner.tag })).memories).toEqual([]);
    await expect(f.call('update', { botId:'other', id, version:1 })).rejects.toThrow('does not belong');
    for (const argv of [['get',id],['update',id,'--expected-version','1','--summary','oops','--reason','test'],['forget',id,'--expected-version','1','--reason','test'],['history',id]]) {
      expect((await f.cli(argv,'other')).exitCode).not.toBe(0);
    }
    for (const command of [['search','Friday'],['list']]) expect((await f.cli(command,'other')).stdout).not.toContain('Use Friday');
    expect((await f.harness.callRpc('listMemories', {}) as any).memories).toEqual([]);
    await expect(f.harness.callRpc('deleteMemory', { id, expectedVersion:1 })).rejects.toThrow('not found');
    expect(await f.harness.callRpc('listTagged',{tag:'bot:scout',projectId:'p'})).toMatchObject({memories:[]});
    expect((await f.cli(['get',id],'home')).stdout).toContain('Prepare on Friday');
    const catalog = f.harness.extraInstructionProviders[0] as Function;
    expect(await catalog({threadId:'home',projectId:'p'})).toContain('Use Friday');
    expect(await catalog({threadId:'other',projectId:'p'})).not.toContain('Use Friday');
    await f.call('save', { ...fields, sourceThreadId:'other', botId:'other' });
    expect((await f.call('list')).memories).toHaveLength(1);
  });
  it('keeps existing owner-tagged references readable and refuses a foreign source or a recycled name', async () => {
    const f = await fixture();
    const legacy = (name: string, sourceThreadId: string | null) => f.store.add({ ...fields, name, scope:'project', projectId:'p', sourceThreadId, tags:['bot:scout'], writeReason:'explicit reference' });
    const ref = legacy('desk',null);
    legacy('old-bot','home'); legacy('spoofed','other');
    expect((await f.call('list')).memories.map((m: any) => m.name).sort()).toEqual(['desk','old-bot']);
    await expect(f.call('forget', { id:ref.id, version:1 })).rejects.toThrow('does not belong');
    await f.call('save', fields);
    const newOwner = {...f.owner,key:'scout@new',createdAt:Date.now()+1,members:[],chats:[]};
    f.scope.mockReturnValue(newOwner);
    expect((await f.call('list')).memories).toEqual([]);
  });
  it('binds bot-tagged CLI creates and updates to the trusted calling thread', async () => {
    const f = await fixture();
    const add = ['add','--scope','project','--name','team-style','--summary','Short notes','--details','Team uses short notes.','--reason','User asked','--tag'];
    expect((await f.cli([...add,'bot:other'],'home')).exitCode).not.toBe(0);
    expect((await f.cli([...add,'bot:scout'],'deleted-bot')).exitCode).not.toBe(0);
    f.get.mockResolvedValueOnce({ originPluginId: null });
    expect((await f.cli([...add,'bot:scout'],'personal-thread')).exitCode).toBe(0);
    const added = await f.cli([...add,'BOT:SCOUT'],'home');
    expect(added.exitCode).toBe(0);
    const record = JSON.parse(added.stdout).memory;
    expect((await f.call('list')).memories[0]).toMatchObject({ id:record.id,editable:true });
    expect((await f.cli(['update',record.id,'--expected-version','1','--summary','Updated','--reason','User asked'],'home')).exitCode).toBe(0);
    expect((await f.cli(['history',record.id],'home')).exitCode).toBe(0);
    expect((await f.cli(['forget',record.id,'--expected-version','2','--reason','User asked'],'home')).exitCode).toBe(0);
    expect((await f.call('list')).memories).toEqual([]);
  });
  it('checks the source and bot instance again before writing, and validates search and inputs', async () => {
    const f = await fixture();
    for (const args of [{offset:-1},{query:'a'.repeat(201)}]) await expect(f.call('list',args)).rejects.toThrow('search');
    await expect(f.call('draft',{sourceThreadId:'other'})).rejects.toThrow('belonging');
    f.get.mockResolvedValueOnce(null);
    await expect(f.call('draft',{sourceThreadId:'home'})).rejects.toThrow('unavailable');
    f.get.mockResolvedValueOnce({originPluginId:'bots',status:'active'});
    await expect(f.call('draft',{sourceThreadId:'home'})).rejects.toThrow('completed reply');
    f.events.mockResolvedValueOnce([]);
    await expect(f.call('draft',{sourceThreadId:'home'})).rejects.toThrow('no completed');
    f.scope.mockReturnValueOnce(f.owner).mockReturnValueOnce(f.other);
    await expect(f.call('save',fields)).rejects.toThrow('bot changed');
    await expect(f.call('save',{...fields,details:'API_KEY=top-secret'})).rejects.toThrow('credential');
    await expect(f.call('list',{botId:''})).rejects.toThrow('existing bot');
    await expect(f.call('oops')).rejects.toThrow('Unknown');
    await expect(f.call('update',{id:'x',version:0})).rejects.toThrow('revision');
  });
});

it('exports only a ticket-authorized profile and replaces forgotten content with a versioned tombstone', async () => {
  const f=await fixture();
  const {id}=await f.call('save',fields);
  const allowed=f.owner.key;
  const consumeContinuityGrant=vi.fn((token:string)=>{if(token!=='one-use')throw new Error('invalid'); return allowed;});
  f.services.provide('bots',{consumeContinuityGrant,memoryScopeForBot:f.scope});
  const memory=f.services.use<{continuityNotes(ticket:string):Promise<unknown[]>}>('memory');
  await expect(memory.continuityNotes(allowed)).rejects.toThrow();
  expect(await memory.continuityNotes('one-use')).toMatchObject([{id,version:1,text:expect.stringContaining('Friday')}]);
  await f.call('forget',{id,version:1});
  expect(await memory.continuityNotes('one-use')).toMatchObject([{id,text:'',deleted:1}]);
});

it('refuses an empty scope from the grant issuer before exporting assistant memory', async () => {
  const f = await fixture();
  await f.call('save', fields);
  f.services.provide('bots', { consumeContinuityGrant: () => '' });
  const memory = f.services.use<{ continuityNotes(ticket: string): Promise<unknown[]> }>('memory');
  await expect(memory.continuityNotes('unknown')).rejects.toThrow('Invalid assistant memory request');
});
