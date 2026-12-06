import { expect, it } from 'vitest';
import { countReplies } from './conversation-feed.js';

it('excludes the original sender and deduplicates actual participants in reply order', () => {
  const user = (seq: number) => ({seq,type:'turn/input/accepted',payload:{}});
  const bot = (seq: number) => ({seq,type:'item/completed',payload:{item:{type:'agentMessage',text:'Done'}}});
  expect(countReplies([bot(4),user(3),bot(2),user(1)])).toMatchObject({replies:3,participants:['bot','user']});
  expect(countReplies([bot(2),user(1)])).toMatchObject({replies:1,participants:['bot']});
  expect(countReplies([user(1)])).toMatchObject({replies:0,participants:[]});
});
