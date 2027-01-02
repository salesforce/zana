import { expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { conversationFeed, countReplies, noticeKey, replyTitle } from './conversation-feed.js';
import { newBot } from './model.js';
import { botConversationThreads } from './profile-templates.js';
import { mainThreadInstructions, topicThreadInstructions } from './instructions.js';

it('flattens routine labels before truncating the title and keeps literal punctuation', () => {
  expect(replyTitle('**Release monitor**\nBuild 42 failed on macOS.')).toBe('Release monitor Build 42 failed on macOS.');
  expect(replyTitle('**Check**\n' + 'x'.repeat(90))).toBe('Check ' + 'x'.repeat(74));
  expect(replyTitle('2 ** 3 and *.ts')).toBe('2 ** 3 and *.ts');
  expect(replyTitle('\n\u0000')).toBe('Bot conversation');
});

it('excludes the original sender and deduplicates actual participants in reply order', () => {
  const user = (seq: number) => ({seq,type:'turn/input/accepted',payload:{}});
  const bot = (seq: number) => ({seq,type:'item/completed',payload:{item:{type:'agentMessage',text:'Done'}}});
  expect(countReplies([bot(4),user(3),bot(2),user(1)])).toMatchObject({replies:3,participants:['bot','user']});
  expect(countReplies([bot(2),user(1)])).toMatchObject({replies:1,participants:['bot']});
  expect(countReplies([user(1)])).toMatchObject({replies:0,participants:[]});
});

it('keeps independent notices, their discussions, and unfinished topic reservations distinct', async () => {
  const bot = newBot({ name: 'Scout', projectId: 'p' }, 'scout', 1);
  const listThreadEvents = vi.fn(async ({ threadId }: { threadId: string }) => {
    if (threadId !== 'home') return [
      { seq: 1, type: 'system/plugin/message', payload: {} },
      { seq: 2, type: 'turn/input/accepted', payload: {} }
    ];
    const notice = (seq: number, payload: unknown) => ({ seq, type: 'system/plugin/message', payload, createdAt: 100 });
    return [
      notice(5, null), notice(4, { pluginId: 'other', text: 'Ignore' }),
      notice(3, { pluginId: 'bots', text: '  ' }),
      notice(2, { pluginId: 'bots', text: 'Second' }), notice(1, { pluginId: 'bots', text: 'First' })
    ];
  });
  const threads = createFakePluginHost({ listThreadEvents }).zcc.sdk.threads;
  expect(await conversationFeed(threads, bot, 'bots', 10)).toEqual({ posts: [], more: false });
  expect(listThreadEvents).not.toHaveBeenCalled();
  expect(botConversationThreads(bot)).toEqual([]);

  bot.mainThreadId = 'home';
  const root = { author: 'bot' as const, text: 'First' };
  bot.topics = [
    { requestId: noticeKey('home', 1), threadId: 'discussion', title: 'First', root, createdAt: 200 },
    { requestId: 'reserved', title: 'Waiting for host', root, createdAt: 300 },
    { requestId: 'legacy', threadId: 'old-chat', title: 'Separate chat', createdAt: 400 }
  ];
  expect(botConversationThreads(bot)).toEqual(['home', 'discussion']);
  const feed = await conversationFeed(threads, bot, 'bots', 10);
  expect(feed.posts).toEqual([
    expect.objectContaining({ text: 'First', threadId: 'discussion', at: 100, replies: 1, participants: ['user'] }),
    expect.objectContaining({ text: 'Second', at: 100, replies: 0 })
  ]);
  expect(await conversationFeed(threads, bot, 'bots', 1)).toEqual({ posts: [feed.posts[1]], more: true });
});

it('flags the capped history window and excludes progress and empty agent messages from unread answers', () => {
  const deliveries = Array.from({ length: 497 }, (_, seq) => ({ seq, type: 'system/plugin/message', payload: {} }));
  const item = (seq: number, text: string, phase?: string) => ({
    seq, type: 'item/completed', payload: { item: { type: 'agentMessage', text, phase } }
  });
  expect(countReplies([...deliveries, item(497, 'Done'), item(498, 'Checking', 'commentary'), item(499, '')]))
    .toEqual({ replies: 497, partialCount: true, lastAnswerSeq: 497, participants: ['bot'] });
});

it('gives Helper discussions their guide tools and ordinary bot topics their own instructions', () => {
  const bot = newBot({ name: 'Scout', projectId: 'p' }, 'scout', 1);
  const helper = { ...bot, isHelper: true as const };
  expect(topicThreadInstructions(helper)).toBe(mainThreadInstructions(helper));
  expect(topicThreadInstructions(helper)).toContain('bot_search_zana_guides');
  expect(topicThreadInstructions(bot)).toContain('This topic has its own transcript.');
  expect(mainThreadInstructions(bot)).toContain('bot_post_update');
});


it('counts multiple unphased agentMessage items in the same turn as one reply while advancing lastAnswerSeq', () => {
  const user = (seq: number, turnId: string) => ({ seq, type: 'turn/input/accepted', payload: { scope: { turnId } } });
  const bot = (seq: number, turnId: string, text: string, phase?: string) => ({
    seq, type: 'item/completed', payload: { event: { scope: { turnId }, item: { type: 'agentMessage', text, phase } } }
  });
  expect(countReplies([
    user(1, 't1'),
    bot(2, 't1', 'Checking the logs...'),
    bot(3, 't1', 'Still working', 'commentary'),
    bot(4, 't1', 'Running the test suite...'),
    bot(5, 't1', 'All green.'),
    user(6, 't2'),
    bot(7, 't2', 'Investigating...'),
    bot(8, 't2', 'Fixed and verified.')
  ])).toEqual({ replies: 3, partialCount: false, lastAnswerSeq: 8, participants: ['bot', 'user'] });

  // Multiple agentMessage items in the root turn still report 0 replies and track the latest answer seq.
  expect(countReplies([
    bot(1, 't0', 'Starting check...'),
    bot(2, 't0', 'Report ready.')
  ])).toEqual({ replies: 0, partialCount: false, lastAnswerSeq: 2, participants: [] });
});
