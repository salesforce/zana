import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import register from '../server.js';
import { createAccounts } from './accounts.js';
import type { AccountsView } from './account-types.js';
import { createAgentModels } from './models.js';

const host = () => createFakePluginHost({pluginId:'zana-harness',loadProviderModels: async () => ({
  models: [{id:'openai/gpt-5.4-mini',model:'openai/gpt-5.4-mini',supportedReasoningEfforts:[]}],
  selectedOnlyModels:[], modelLoadError:null,
})});
const first = {action:'add', revision:'new',provider:'openai',label:'Work',key:'sk-test-work-0001'};
const second = {action:'add', provider:'openai',label:'Personal',key:'sk-test-personal-0002'};
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run=>run()));
  vi.restoreAllMocks();
});
function setup() {
  const {zcc,harness}=host();
  cleanup.push(async()=>{await harness.dispose();});
  const refresh = vi.fn(async()=>{});
  const original = zcc.agents.experimental_registerProvider;
  vi.spyOn(zcc.agents,'experimental_registerProvider').mockImplementation(declaration=>({
    ...original(declaration),refreshServerEnvironment:refresh,
  }));
  register(zcc);
  const list = async()=>await harness.callRpc('desktop.accountsList',{}) as AccountsView;
  const update = (args:unknown)=>harness.callRpc('desktop.accountsUpdate',args);
  const provider = harness.providers[0];
  const environment = () => provider.serverEnvironment!();
  return {zcc,harness,refresh,list,update,provider,environment};
}

describe('desktop model accounts',()=>{
  it('seals saved keys, exposes only summaries and passes a single chosen credential through the private hook',async()=>{
    const {zcc,list,update,environment,refresh,provider}=setup();
    expect(await environment()).toEqual({});
    expect(await list()).toMatchObject({revision:'new',accounts:[],canSave:true});
    await expect(update(first)).resolves.toEqual({ok:true});
    const added=await list();
    expect(added.accounts[0]).toMatchObject({label:'Work',provider:'openai',selected:true});
    expect(await environment()).toEqual({OPENAI_API_KEY:first.key});
    await update({...second,revision:added.revision});
    const next=await list();
    expect(next.accounts.map(a=>a.selected)).toEqual([true,false]);
    const envelope=await zcc.storage.kv.get('model-accounts.v1');
    expect(envelope).toMatchObject({version:1,iv:expect.any(String),tag:expect.any(String),data:expect.any(String)});
    const derived=provider.deriveProviderOptions?.({settings:{},threadId:'t',projectId:'p',permissionMode:'full'});
    for(const secret of [first.key,second.key]) expect(JSON.stringify([added,next,envelope,derived])).not.toContain(secret);
    expect(JSON.stringify(envelope)).not.toContain(first.label);
    const account=next.accounts[1];
    await update({action:'select',id:account.id,revision:next.revision});
    expect(await environment()).toEqual({OPENAI_API_KEY:second.key});
    await update({action:'model',model:'openai/gpt-5.4-mini',revision:(await list()).revision});
    expect(await environment()).toEqual({OPENAI_API_KEY:second.key,ZANA_HARNESS_MODEL:'openai/gpt-5.4-mini'});
    const reopened=createAccounts(zcc);
    expect(await reopened.serverEnvironment()).toEqual(await environment());
    await update({action:'remove',id:account.id,revision:(await list()).revision});
    expect(await environment()).toEqual({});
    expect((await list()).accounts).toEqual([{...added.accounts[0],selected:false}]);
    expect(refresh).toHaveBeenCalledTimes(5);
  });

  it('resolves independent provider accounts without exposing private account aliases to the catalog',async()=>{
    const {list,update,environment}=setup();
    await update(first);
    for(const provider of ['anthropic','google']) await update({...first,provider,key:'test-'+provider, revision:(await list()).revision});
    const env=await environment();
    expect(env).toEqual({OPENAI_API_KEY:first.key,ANTHROPIC_API_KEY:'test-anthropic',GEMINI_API_KEY:'test-google'});
    const registry=createAgentModels(env);
    expect(new Set(registry.listCatalog().models.map(m=>m.routeProviderId))).toEqual(new Set(['openai','anthropic','google']));
    expect(JSON.stringify(registry.listCatalog())).not.toContain(first.key);
    expect(registry.health()).toEqual({available:true});
    await update({action:'model', model:null,revision:(await list()).revision});
    expect(await environment()).not.toHaveProperty('ZANA_HARNESS_MODEL');
  });

  it('rejects concurrent stale writes and validates all public inputs before changing storage',async()=>{
    const {update,list,refresh,harness}=setup();
    const pair=await Promise.allSettled([update(first),update({...second,revision:'new'})]);
    expect(pair.map(r=>r.status)).toEqual(['fulfilled','rejected']);
    const {revision}=await list();
    for(const action of [
      {...first,key:'unsafe\nkey'}, {...second,provider:'unknown'}, {...second,label:first.label},
      {...second,key:first.key}, {...second,label:second.key}, {...second,wrong:true},
      {action:'model',model:'anthropic/no-such-model'}, {action:'select',id:'8c169f59-ec8c-487c-8701-19cca53f1347'},
    ]) {
      await expect(update({...action,revision})).rejects.toThrow();
    }
    expect((await list()).accounts).toHaveLength(1);
    expect(refresh).toHaveBeenCalledOnce();
    await expect(harness.callRpc('accountsList',{})).rejects.toThrow();
  });

  it('fails closed on corrupt ciphertext or absent protected storage while allowing fresh environment-only use',async()=>{
    const {list,update,environment,zcc}=setup();
    await update(first);
    const value=await zcc.storage.kv.get<Record<string,unknown>>('model-accounts.v1');
    await zcc.storage.kv.set('model-accounts.v1',{...value,tag:'AAAAAAAAAAAAAAAAAAAAAA=='});
    await expect(environment()).rejects.toThrow(/Protected account storage/);
    await expect(list()).rejects.toThrow(/Protected account storage/);
    await zcc.storage.kv.delete('model-accounts.v1');
    vi.spyOn(zcc.storage,'deviceKey').mockResolvedValue(new Uint8Array(16));
    expect(await environment()).toEqual({});
    expect((await list()).canSave).toBe(false);
    await expect(update(first)).rejects.toThrow(/Protected account storage/);
    expect(await zcc.storage.kv.get('model-accounts.v1')).toBeUndefined();
  });

  it('does not echo storage or model errors, and reports a failed refresh after committing',async()=>{
    const {zcc,refresh,list,update,environment}=setup();
    const sensitive=new Error('never relay private credential text');
    vi.spyOn(zcc.sdk.providers,'models').mockRejectedValueOnce(sensitive)
      .mockResolvedValueOnce({models:[],selectedOnlyModels:[],modelLoadError:{providerId:'zana-harness',code:'failed'}});
    for(let i=0;i<2;i++) expect(await list()).toMatchObject({models:[],catalogAvailable:false});
    vi.spyOn(zcc.storage.kv,'set').mockRejectedValueOnce(sensitive);
    await expect(update(first)).rejects.toThrow(/Protected account storage/);
    refresh.mockRejectedValueOnce(sensitive);
    await expect(update(first)).rejects.toThrow(/Account saved/);
    expect(await environment()).toEqual({OPENAI_API_KEY:first.key});
  });
});
