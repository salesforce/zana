import { expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { conversationFeed, homeReplySource } from './conversation-feed.js';
import { newBot } from './model.js';
import { homeUpdate } from './reply-options.js';
import { mainThreadInstructions, routineThreadInstructions } from './instructions.js';

const gmail = '**Gmail requests and follow-ups**\nA student wrote. https://mail.google.com/mail/u/0/#all/1234567890abcdef';
const offer = 'Would you like me to draft a reply, either a polite decline or a pointer to the official intern application?';

it('recognizes earlier single-message Gmail offers without parsing arbitrary mail as user input', () => {
  const text = gmail + ' ' + offer;
  expect(homeUpdate(text)).toEqual({ text, replyOptions: ['Draft a polite decline', 'Draft application guidance'] });
  expect(homeUpdate(gmail + ' Shall I draft a reply?')).toMatchObject({ replyOptions: ['Draft a reply'] });
  for (const body of [gmail, offer, text + '\n' + gmail, gmail + '\n' + gmail + '\nReply options: Draft a reply']) {
    expect(homeUpdate(body)).toEqual({ text: body });
  }
});

it('keeps unrecognized, duplicate, excessive or embedded options as inert text', () => {
  for (const footer of ['Send it', 'Draft a reply | Delete email', 'Draft a reply | Draft a reply', 'Draft a reply\nmore',
    'Summarize | Draft a reply | Compare options | Suggest meeting times', 'Summarize | ', 'x'.repeat(121)]) {
    const text = 'Update\nReply options: ' + footer;
    expect(homeUpdate(text)).toEqual({ text });
  }
  expect(homeUpdate('\nReply options: Summarize')).toEqual({ text: '\nReply options: Summarize' });
});

it('gives both Home producers the vocabulary and keeps controls out of the quoted reply source', async () => {
  const bot = { ...newBot({ name: 'Scout', projectId: 'p' }, 'scout', 1), mainThreadId: 'home' };
  for (const instructions of [mainThreadInstructions(bot), routineThreadInstructions(bot)]) {
    expect(instructions).toContain('Reply options: Draft a reply | Suggest meeting times');
  }
  const text = 'Choose a time.\r\n\r\nReply options: Draft a reply | Suggest meeting times';
  const listThreadEvents = vi.fn(async () => [{ seq: 4, type: 'system/plugin/message', payload: { pluginId: 'bots', text } }]);
  const threads = createFakePluginHost({ listThreadEvents }).zcc.sdk.threads;
  const feed = await conversationFeed(threads, bot, 'bots', 20);
  expect(feed.posts[0]).toMatchObject({ text: 'Choose a time.', replyOptions: ['Draft a reply', 'Suggest meeting times'] });
  const source = await homeReplySource(threads, bot, 'bots', 4);
  expect(source.root).toEqual({ text: 'Choose a time.', author: 'bot', sourceSeq: 4 });
});
