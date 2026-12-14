import { expect, it } from 'vitest';
import { createClaudeDeltaHarness, loadFixture } from './delta-test-harness.js';
const threadId = 'consumption';
function setup() {
  const h = createClaudeDeltaHarness();
  const input = (id: string) => { h.translator.trackPushedPrompt(threadId, id); h.acceptInput(id, threadId); };
  const result = (data: Record<string, unknown> = {}) => h.translate({jsonrpc:'2.0',method:'sdk/message',params:{threadId,message:{...loadFixture('result-success.json'),...data}}},{threadId});
  const completed = (data: Record<string, unknown> = {}) => result(data).filter(e => e.type === 'turn/completed');
  return {h, input, result, completed};
}
it('keeps a late steer in the same turn until consumed', () => {
  const h=setup(); h.input('first'); h.input('steer');
  expect(h.completed({user_message_uuids:['first']})).toEqual([]);
  expect(h.completed({user_message_uuids:['steer']})).toHaveLength(1);
  h.input('next'); expect(h.completed({user_message_uuids:['next']})).toHaveLength(1);
});
it('settles folded steers and older CLI results', () => {
  const h=setup(); h.input('first'); h.input('steer');
  expect(h.completed({user_message_uuids:['first','steer']})).toHaveLength(1);
  h.input('old'); h.input('old-steer'); expect(h.completed()).toHaveLength(1);
});
it('holds a task-notification result without discarding the human ledger', () => {
  const h=setup(); h.input('first'); h.input('steer');
  expect(h.completed({user_message_uuids:['first']})).toEqual([]);
  expect(h.completed({origin:{kind:'task-notification'}})).toEqual([]);
  expect(h.completed({user_message_uuids:['steer']})).toHaveLength(1);
});
it('fails promptly with pending steers and clears the ledger', () => {
  const h=setup(); h.input('first'); h.input('steer');
  expect(h.completed({user_message_uuids:[],is_error:true,subtype:'error_during_execution'})).toHaveLength(1);
  h.input('recovered'); expect(h.completed({user_message_uuids:['recovered']})).toHaveLength(1);
});
it('does not let a never-reported prompt hold every later turn open', () => {
  const h=setup(); h.input('a'); h.input('lost'); h.input('c');
  expect(h.completed({user_message_uuids:['a']})).toEqual([]);
  expect(h.completed({user_message_uuids:['c']})).toHaveLength(1);
  h.input('next');
  expect(h.completed({user_message_uuids:['next']})).toHaveLength(1);
});
it('keeps newer pushed prompts when an older one is consumed', () => {
  const h=setup(); h.input('a'); h.input('b'); h.input('c');
  expect(h.completed({user_message_uuids:['b']})).toEqual([]);
  expect(h.completed({user_message_uuids:['c']})).toHaveLength(1);
});
it('documents the FIFO assumption: an out-of-order result closes the turn one result early', () => {
  const h=setup(); h.input('older'); h.input('newer');
  // The CLI reports the newer prompt first. Older ids are evicted, so the turn
  // closes now instead of staying open until `older` is reported.
  expect(h.completed({user_message_uuids:['newer']})).toHaveLength(1);
  // The older prompt's own result then finds no open turn and emits nothing.
  expect(h.completed({user_message_uuids:['older']})).toEqual([]);
});
it('does not evict older prompts when a plain user echo consumes a newer one', () => {
  const h=setup(); h.input('a'); h.input('b'); h.input('c');
  h.h.translate({jsonrpc:'2.0',method:'sdk/message',params:{threadId,message:{type:'user',uuid:'c',message:{role:'user',content:'hi'},parent_tool_use_id:null,session_id:'s'}}},{threadId});
  // `a` and `b` are still pending after the echo of `c`: reporting `a` must hold the turn for `b`.
  expect(h.completed({user_message_uuids:['a']})).toEqual([]);
  expect(h.completed({user_message_uuids:['b']})).toHaveLength(1);
});
