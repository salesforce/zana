import { it, expect, vi } from 'vitest';
import { registerProfileMemory } from './profile-memory.js';

it('resolves current bot and thread identities and omits an unacknowledged topic and previous-owner job', () => {
  const provide = vi.fn();
  const bot = { id:'a', projectId:'p', createdAt:10, mainThreadId:'home',topics:[{title:'pending'},{threadId:'topic',title:'Topic'}] };
  registerProfileMemory({services:{provide}} as any,{ store:{snapshot:()=>[bot],jobsSnapshot:()=>[
    {botId:'a',startedAt:11,threadId:'job'},{botId:'a',startedAt:5,threadId:'old'},{botId:'b',startedAt:12,threadId:'other'}
  ]}, roleOf:(id:string)=>id==='home'?{kind:'main',bot}:['job','old'].includes(id)?{kind:'job',bot}:{kind:'thread'} } as any);
  const api=provide.mock.calls[0][0];
  expect(api.memoryScopeForBot('a')).toMatchObject({key:'a@10',tag:'bot:a',projectId:'p',members:['home','topic','job']});
  expect(api.memoryOwnerForThread('home').key).toBe('a@10');
  expect(api.memoryOwnerForThread('job').key).toBe('a@10');
  expect(api.memoryOwnerForThread('old')).toBe(null);
  expect(api.memoryOwnerForThread('foreign')).toBe(null);
  expect(()=>api.memoryScopeForBot('absent')).toThrow('no longer exists');
});
