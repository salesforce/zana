// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PluginNavPanelRegistration, PluginProfileBot } from '@zana-ai/zcc-plugin-sdk';
import { resolveProfileBotPins, useProfileBotDirectory } from '../profile-bots.js';

const hooks = vi.hoisted(() => ({
  panels: [] as PluginNavPanelRegistration[], registry: new Set<() => void>(),
  signals: new Set<(event:{pluginId:string;channel:string}) => void>()
}));
vi.mock('../../plugins/plugin-slots.js', () => ({
  listNavPanels: () => hooks.panels,
  subscribePluginSlots: (listener: () => void) => {hooks.registry.add(listener);return () => hooks.registry.delete(listener);}
}));
vi.mock('../product-ws.js', () => ({
  subscribeProductEvent: (_:string, listener:(event:{pluginId:string;channel:string}) => void) => {
    hooks.signals.add(listener);return () => hooks.signals.delete(listener);
  }
}));
const panel = (pluginId:string, list:()=>Promise<readonly PluginProfileBot[]>):PluginNavPanelRegistration => ({
  id:'directory',pluginId,generation:1,title:pluginId,icon:'Bot',component:()=>null,
  experimental_profileBots:{ list, open: async()=>'main',changeChannel:'changed' }
});
const bot = (id:string):PluginProfileBot => ({id,name:'Name '+id,projectId:'project',suggestedProfiles:['test/desk']});
beforeEach(()=>{hooks.panels=[]});
afterEach(cleanup);

it('shares listing and change subscriptions, disambiguates contributors and retries a failed source',async()=>{
  const first=vi.fn().mockResolvedValue([bot('a'), bot('a'), {...bot('bad'),name:''}]);
  const second=vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([bot('a')]);
  hooks.panels=[panel('first',first),panel('first',vi.fn()),panel('second',second)];
  const one=renderHook(()=>useProfileBotDirectory());
  const two=renderHook(()=>useProfileBotDirectory());
  await waitFor(()=>expect(one.result.current.loading).toBe(false));
  expect(first).toHaveBeenCalledTimes(1);
  expect(one.result.current.errors).toEqual(['second']);
  expect(one.result.current.bots.map(b=>b.id)).toEqual(['a']);
  act(()=>hooks.signals.forEach(cb=>cb({pluginId:'second',channel:'irrelevant'})));
  expect(second).toHaveBeenCalledTimes(1);
  act(()=>hooks.signals.forEach(cb=>cb({pluginId:'second',channel:'changed'})));
  await waitFor(()=>expect(two.result.current.bots).toHaveLength(2));
  expect(resolveProfileBotPins({provider:'test/desk'},two.result.current)).toEqual([{contributorId:'first',botId:'a'},{contributorId:'second',botId:'a'}]);
  expect(resolveProfileBotPins({provider:'test/desk',pinnedBots:[]},two.result.current)).toEqual([]);
  one.unmount();expect(hooks.signals.size).toBe(2);
  two.unmount();expect(hooks.signals.size).toBe(0);expect(hooks.registry.size).toBe(0);
});

it('coalesces overlapping refreshes and drops the result from an unloaded source',async()=>{
  let finish!: (bots:PluginProfileBot[])=>void;
  const list=vi.fn().mockImplementation(()=>new Promise<PluginProfileBot[]>(resolve=>{finish=resolve;}));
  hooks.panels=[panel('first',list)];
  const hook=renderHook(({enabled})=>useProfileBotDirectory(enabled),{initialProps:{enabled:false}});
  expect(list).not.toHaveBeenCalled();
  hook.rerender({enabled:true});expect(list).toHaveBeenCalledTimes(1);
  act(()=>{hook.result.current.refresh();hook.result.current.refresh()});
  await act(async()=>finish([bot('old')]));
  expect(list).toHaveBeenCalledTimes(2);
  act(()=>{hooks.panels=[];hooks.registry.forEach(cb=>cb())});
  await act(async()=>finish([bot('gone')]));
  expect(hook.result.current.providers).toEqual([]);expect(hook.result.current.bots).toEqual([]);
});
