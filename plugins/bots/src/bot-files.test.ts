import { expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { registerBotFiles } from './bot-files.js';
import type { BotService } from './service.js';

function fixture(withStorage = true) {
  const list = vi.fn(async ({ threadId }: { threadId: string }) => ({ files: [{ name: 'brief.md', path: threadId + '/brief.md' }], truncated: false }));
  const open = vi.fn();
  const { zcc, harness } = createFakePluginHost({ ...(withStorage && { threadStorageFiles: { list, open } }) });
  const service = {
    requireBot: vi.fn(async (id: string) => ({ id, createdAt: 5, mainThreadId: 'home', topics: [{ title: 'Plans', threadId: 'topic' }, { title: 'Pending' }] })),
    store: { jobs: vi.fn(async () => [
      { threadId: 'previous-owner', title: 'Old', startedAt: 3 }, { threadId: 'job', title: 'Daily brief', startedAt: 8 }
    ]) }
  };
  registerBotFiles(zcc, service as unknown as BotService);
  return { call: harness.callRpc, service, list, open };
}

it('lists the selected bot’s home, topics and retained jobs and reads just the chosen source', async () => {
  const f = fixture();
  const home = await f.call('files', { bot: 'scout' });
  expect(home).toMatchObject({ threadId: 'home', sources: [
    { threadId: 'home', kind: 'home' }, { threadId: 'topic', kind: 'topic' }, { threadId: 'job', kind: 'job' }
  ] });
  expect(f.service.store.jobs).toHaveBeenCalledWith('scout');
  expect(f.list).toHaveBeenCalledTimes(1);
  await expect(f.call('files', { bot: 'scout', threadId: 'job' })).resolves.toMatchObject({ files: [{ path: 'job/brief.md' }] });
  await expect(f.call('openFile', { bot: 'scout', threadId: 'topic', path: 'docs/brief.md' })).resolves.toEqual({ threadId: 'topic' });
  expect(f.open).toHaveBeenCalledWith({ threadId: 'topic', path: 'docs/brief.md' });
});

it('validates the bot, source thread and file selection before asking the host to open a file', async () => {
  const f = fixture();
  await expect(f.call('files', {})).rejects.toThrow('Select a bot');
  await expect(f.call('openFile', { bot: 'scout', path: 'a' })).rejects.toThrow('Select a file');
  await expect(f.call('openFile', { bot: 'scout', threadId: 'unrelated', path: 'a' })).rejects.toThrow('selected bot');
  await expect(f.call('files', { bot: 'scout', threadId: 'previous-owner' })).rejects.toThrow('selected bot');
  expect(f.open).not.toHaveBeenCalled();
  expect(f.list).not.toHaveBeenCalled();
});

it('keeps other sources selectable after a storage failure and handles a new bot without a thread', async () => {
  const f = fixture(false);
  await expect(f.call('files', { bot: 'scout' })).resolves.toMatchObject({ filesError: 'Update Zana to browse conversation files.', sources: expect.any(Array) });
  f.service.requireBot.mockResolvedValue({ id: 'new', createdAt: 21, mainThreadId: '', topics: [] });
  await expect(f.call('files', { bot: 'new' })).resolves.toEqual({ files: [], sources: [], truncated: false, threadId: null });
});
