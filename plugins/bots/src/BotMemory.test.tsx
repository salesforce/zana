// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { clickAfterEffects } from '../../../scripts/testing/picklist.js';
import { BotMemory } from './BotMemory.js';
const call = vi.hoisted(() => vi.fn());
vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({ callPluginRpc: call }));
const page = { chats: [{ id:'home',title:'Home' },{ id:'brief',title:'Weekly brief' }], hasMore:false, memories:[
  { id:'m',name:'format',summary:'Short',details:'Give short replies.',editable:true,version:1,sourceThreadId:'home' },
  { id:'p',name:'shared',summary:'Tagged reference',details:'Common data',editable:false,version:3 }
] };
beforeEach(() => { call.mockReset().mockImplementation(async (_plugin, _method, args) => {
  if (args.action === 'list') return page;
  return {};
}); });
afterEach(cleanup);
it('opens native Memory settings when the bot-scoped plugin API is unavailable', async () => {
  call.mockRejectedValueOnce(new Error('unknown method'));
  render(<BotMemory botId="scout" />);
  expect((await screen.findByRole('link',{name:'Open Memory settings'})).getAttribute('href')).toBe('/settings/plugins/memory');
  expect(call.mock.calls).toHaveLength(1);
  clickAfterEffects(screen.getByRole('button',{name:'Retry'}));
  expect(await screen.findByText('format')).toBeTruthy();
});
it('reviews the selected reply and saves edited text only after confirmation', async () => {
  render(<BotMemory botId="scout" draft={{ details: 'Source reply.', sourceThreadId: 'brief' }} />);
  await screen.findByText('format');
  const details = await screen.findByLabelText('Details') as HTMLTextAreaElement;
  expect(details.value).toBe('Source reply.');
  expect(call.mock.calls.some(args => args[2].action==='save')).toBe(false);
  fireEvent.change(screen.getByLabelText('Memory name'),{target:{value:'standing-brief'}});
  fireEvent.change(screen.getByLabelText('Summary'),{target:{value:'Weekly brief'}});
  fireEvent.change(details,{target:{value:'Include recent milestones.'}});
  clickAfterEffects(screen.getByRole('button',{name:'Save memory'}));
  await waitFor(() => expect(call).toHaveBeenCalledWith('memory','desktop.botMemory',{
    botId:'scout', action:'save', sourceThreadId:'brief', name:'standing-brief', summary:'Weekly brief',details:'Include recent milestones.'
  }));
});
it('keeps an empty library compact and adds a memory without a conversation', async () => {
  call.mockResolvedValueOnce({ ...page, memories: [] });
  render(<BotMemory botId="scout" />);
  await screen.findByText('No memories yet.');
  expect(screen.queryByLabelText('Search memories')).toBeNull();
  clickAfterEffects(screen.getByRole('button', { name: 'Add memory' }));
  fireEvent.change(screen.getByLabelText('Memory name'), { target: { value: 'weekends' } });
  fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Keep weekends free' } });
  fireEvent.change(screen.getByLabelText('Details'), { target: { value: 'Schedule meetings on weekdays.' } });
  clickAfterEffects(screen.getByRole('button', { name: 'Save memory' }));
  await waitFor(() => expect(call).toHaveBeenCalledWith('memory', 'desktop.botMemory', {
    botId: 'scout', action: 'save', name: 'weekends', summary: 'Keep weekends free', details: 'Schedule meetings on weekdays.'
  }));
});
it('supports search, versioned correction, and forgetting only after confirmation', async () => {
  render(<BotMemory botId="scout" />);
  fireEvent.change(await screen.findByLabelText('Search memories'), {target:{value:'for'}});
  clickAfterEffects(await screen.findByText('format'));
  expect(screen.getByText('From Home')).toBeTruthy();
  expect(call).toHaveBeenCalledWith('memory','desktop.botMemory',{botId:'scout',action:'list',query:'for',offset:0});
  clickAfterEffects(screen.getByRole('button',{name:'Correct'}));
  fireEvent.change(screen.getByLabelText('Summary'),{target:{value:'Concise and dated'}});
  clickAfterEffects(screen.getByRole('button',{name:'Save memory'}));
  await waitFor(() => expect(call).toHaveBeenCalledWith('memory','desktop.botMemory',{botId:'scout',action:'update',id:'m',version:1,summary:'Concise and dated',details:'Give short replies.'}));
  clickAfterEffects(await screen.findByText('format'));
  clickAfterEffects(screen.getByRole('button',{name:'Forget'}));
  expect(call.mock.calls.some(args => args[2].action==='forget')).toBe(false);
  clickAfterEffects(screen.getByRole('button',{name:'Cancel'}));
  clickAfterEffects(screen.getByRole('button',{name:'Forget'}));
  clickAfterEffects(screen.getByRole('button',{name:'Confirm forget'}));
  await waitFor(() => expect(call).toHaveBeenCalledWith('memory','desktop.botMemory',{botId:'scout',action:'forget',id:'m',version:1}));
});
it('offers reload after a stale revision and keeps legacy entries read-only', async () => {
  render(<BotMemory botId="scout" />);
  clickAfterEffects(await screen.findByText('shared'));
  expect(screen.getByText('Shared memory. Edit in Memory settings.')).toBeTruthy();
  clickAfterEffects(screen.getByText('format'));
  clickAfterEffects(screen.getByRole('button',{name:'Correct'}));
  call.mockRejectedValueOnce(new Error('version conflict'));
  clickAfterEffects(screen.getByRole('button',{name:'Save memory'}));
  expect((await screen.findByRole('alert')).textContent).toContain('version conflict');
  clickAfterEffects(screen.getByRole('button',{name:'Reload memories'}));
  await screen.findByText('format');
  expect(screen.queryByLabelText('Details')).toBeNull();
});
