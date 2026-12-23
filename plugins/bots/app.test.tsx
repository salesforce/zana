// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { clickAfterEffects } from '../../scripts/testing/picklist.js';
import { useEffect } from 'react';

const state = vi.hoisted(() => ({
  rpc: { call: vi.fn() },
  links: { base: vi.fn(), open: vi.fn() },
  navigate: { toThread: vi.fn(), toPluginPanel: vi.fn(), openPanelAgent: vi.fn((_options: unknown) => true) as ReturnType<typeof vi.fn> | undefined },
  realtime: [] as Array<(payload?: unknown) => void>,
  guideRefresh: undefined as (() => void) | undefined,
  activeSubscriptions: new Set<(payload?: unknown) => void>(),
  registered: [] as unknown[]
}));

vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({
  definePluginApp: (setup: (app: unknown) => void) =>
    setup({ slots: { settingsSection: (row: unknown) => state.registered.push(row), navPanel: (row: unknown) => state.registered.push(row), threadPanelAction: (row: unknown) => state.registered.push(row), messageAction: (row: unknown) => state.registered.push(row), experimental_agentsBoardThreadToggle: (row: unknown) => state.registered.push(row) } }),
  callPluginRpc: (...args: unknown[]) => memoryRpc(...args),
  useRpc: () => state.rpc,
  Markdown: ({ content, editor, className }: import('@zana-ai/zcc-plugin-sdk/app').MarkdownProps) => editor
    ? <textarea aria-label={editor.label} value={content} disabled={editor.disabled} onChange={event => editor.onChange(event.target.value)} />
    : <div className={className}>{content}</div>,
  useZccNavigate: () => state.navigate,
  useZccDeepLinks: () => state.links,
  useRealtime: (channel: string, handler: (payload?: unknown) => void) => {
    if (channel === 'bots:helper-guides-changed') state.guideRefresh = handler;
    if (channel === 'bots:changed') state.realtime.push(handler);
    useEffect(() => {
      state.activeSubscriptions.add(handler);
      return () => { state.activeSubscriptions.delete(handler); };
    }, [handler]);
  }
}));

import { AdvancedBots, BasicBots, BotAvatar, BotActivityPanel, BotsPanel, BotThreadIcon, BotThreadProfile, BotThreadTitle, botState, cronFor } from './app.tsx';
import { profileDirectory } from './src/profile-directory.js';
import { HELPER_ID } from './src/helper/shared.js';
import { helpCatalog } from './src/helper/bundled-catalog.js';

const memoryRpc = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const scout = {
  id: 'scout', name: 'Scout', color: '#10b981', personality: 'Terse', projectId: 'p1', routines: [
    { id: 'digest', name: 'Digest', cron: '0 9 * * 1,2,3,4,5', prompt: 'summarize', enabled: true, lastRunAt: 5 },
    { id: 'off', name: 'Off', cron: '*/15 * * * *', prompt: 'x', enabled: false }
  ],
  mainThreadId: 't1', mainThreadStatus: 'idle', activeJobs: 0, createdAt: 0, updatedAt: 0
};
const fresh = { ...scout, id: 'fresh', name: 'Fresh', color: undefined, personality: '', routines: [], mainThreadId: undefined, mainThreadStatus: null, activeJobs: 0 };

function route(handlers: Record<string, (args: any) => unknown>) {
  state.rpc.call.mockImplementation(async (method: string, args: unknown) => {
    const defaults: typeof handlers = {
      jobs: () => [], topics: () => [], listWebhooks: () => [], nextRuns: () => ({digest: 1795509000000}),
      files: () => ({ sources: [], threadId: null, files: [], truncated: false }),
      catalog: () => ({ projects: [], providers: [], models: [], modelError: null })
    };
    const handler = handlers[method] ?? defaults[method];
    if (!handler) throw new Error(`unexpected ${method}`);
    return handler(args);
  });
}

beforeEach(() => {
  memoryRpc.mockReset().mockResolvedValue({ memories: [], hasMore: false });
  state.links.base.mockReset().mockReturnValue('zana-dev://');
  state.links.open.mockReset().mockResolvedValue({ ok: true });
  state.realtime.length = 0;
  state.guideRefresh = undefined;
  state.navigate.openPanelAgent = vi.fn(() => true);
});
afterEach(() => { cleanup(); state.rpc.call.mockReset(); state.navigate.toThread.mockReset(); state.navigate.toPluginPanel.mockReset(); });

it('registers the Bots nav panel', () => {
  expect(state.registered).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'bots', title: 'Bots', icon: 'Bot', experimental_sidebarSection: AdvancedBots, experimental_activityPanel: BotActivityPanel }),
    { id: 'threads', title: 'Bots', icon: 'Bot' },
    expect.objectContaining({ id: 'profile', experimental_ownedThreadTitle: BotThreadTitle, experimental_ownedThreadIcon: BotThreadIcon, component: BotThreadProfile })
  ]));
});

it('routes profile bot discovery, opening and record conversations to the contributing plugin', async () => {
  const pluginId = 'team-bots';
  const bot = 'scout';
  const page = { pluginId: 'crm', panel: 'accounts', page: { title: 'Northwind' } };
  const send = { prompt: 'Prepare for the call', requestId: 'request-1' };
  memoryRpc.mockResolvedValueOnce([scout]).mockResolvedValueOnce('bot-thread')
    .mockResolvedValueOnce(null).mockResolvedValueOnce('record-thread');
  await expect(profileDirectory.list(pluginId)).resolves.toEqual([scout]);
  await expect(profileDirectory.open(pluginId, bot)).resolves.toBe('bot-thread');
  await expect(profileDirectory.recordThread!(pluginId, bot, page)).resolves.toBeNull();
  await expect(profileDirectory.recordThread!(pluginId, bot, page, send)).resolves.toBe('record-thread');
  expect(memoryRpc.mock.calls).toEqual([
    [pluginId, 'profileDirectory'],
    [pluginId, 'openProfileBot', { bot }],
    [pluginId, 'recordThread', { bot, page, send: undefined }],
    [pluginId, 'recordThread', { bot, page, send }],
  ]);
});

it('shows working and recent rows, links to threads or the bot profile, and recovers after a failed refresh', async () => {
  const recent = [{ id: 'run', bot: scout, title: 'Morning digest', kind: 'routine', state: 'failed', at: 123 }];
  const working = [{ id: 'job', bot: scout, title: 'Review documents', kind: 'job', state: 'working', threadId: 'job', at: 456 }];
  const activity = vi.fn()
    .mockResolvedValueOnce({ hasBots: true, workingCount: 7, working, recent })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ hasBots: true, workingCount: 0, working: [], recent: [] });
  route({ activity });
  const onNavigate = vi.fn();
  const onWorkingCountChange = vi.fn();
  render(<BotActivityPanel projectId="p1" onNavigate={onNavigate} onWorkingCountChange={onWorkingCountChange} />);
  expect(screen.getByText('Loading bot activity…')).toBeTruthy();
  expect(await screen.findByRole('region', { name: 'Working now' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Recent activity' })).toBeTruthy();
  await waitFor(() => expect(onWorkingCountChange).toHaveBeenLastCalledWith(7));
  expect(activity).toHaveBeenCalledWith({ projectId: 'p1' });
  clickAfterEffects(screen.getByRole('button', { name: /Scout Review documents Working/ }));
  expect(state.navigate.toThread).toHaveBeenCalledWith('job');
  clickAfterEffects(screen.getByRole('button', { name: /Morning digest Scout · Failed/ }));
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', { subPath: 'scout' });
  clickAfterEffects(screen.getByRole('button', { name: /View all bots/ }));
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', undefined);
  expect(onNavigate).toHaveBeenCalledTimes(3);
  state.realtime.at(-1)?.();
  expect(await screen.findByText('Bot activity is unavailable.')).toBeTruthy();
  await waitFor(() => expect(onWorkingCountChange).toHaveBeenLastCalledWith(0));
  state.realtime.at(-1)?.();
  expect(await screen.findByText('No recent bot activity.')).toBeTruthy();
});

it('shows the complete roster in the Advanced sidebar and preserves the thread and panel destinations', async () => {
  const bots = Array.from({ length: 12 }, (_, index) => ({ ...scout, id: `bot-${index}`, name: `Bot ${index + 1}`,
    mainThreadId: `thread-${index}`, pinnedAt: index === 11 ? 10 : undefined }));
  route({ list: () => bots, openThread: () => ({ threadId: 'thread-4' }) });
  const openThread = vi.fn();
  render(<AdvancedBots activeThreadId="thread-11" openThread={openThread} panelLink={<a href="/plugins/bots/bots">Open Bots panel</a>} />);
  const section = within(screen.getByRole('region', { name: 'Bots' }));
  const pinned = await section.findByRole('button', { name: 'Bot 12 Idle · Thread' });
  expect(pinned.getAttribute('aria-current')).toBe('true');
  const organize = section.getByRole('button', { name: 'Organize bots' });
  clickAfterEffects(organize);
  const menu = section.getByRole('dialog', { name: 'Organize bots' });
  expect(within(menu).getByRole('link', { name: 'Open Bots panel' }).getAttribute('href')).toBe('/plugins/bots/bots');
  fireEvent.keyDown(menu, { key: 'Escape' });
  expect(section.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(organize);
  expect(section.getAllByRole('button', { name: /^Bot \d+ Idle/ })).toHaveLength(12);
  expect(section.queryByRole('button', { name: /^Show (more|less|all|fewer)/i })).toBeNull();
  clickAfterEffects(section.getByRole('button', { name: 'Bot 5 Idle · Thread' }));
  await waitFor(() => expect(openThread).toHaveBeenCalledWith('thread-4'));
  const heading = section.getByRole('button', { name: 'Bots', exact: true });
  clickAfterEffects(heading);
  expect(heading.getAttribute('aria-expanded')).toBe('false');
  expect(section.queryByRole('button', { name: /^Bot \d+ Idle/ })).toBeNull();
  clickAfterEffects(heading);
  expect(section.getAllByRole('button', { name: /^Bot \d+ Idle/ })).toHaveLength(12);
});

it('organizes the bot roster, reloads it and creates a bot from the sidebar', async () => {
  const pinned = { ...scout, pinnedAt: 10 };
  let rows = [fresh, pinned];
  const openThread = vi.fn();
  route({ list: () => rows, create: args => {
    rows = [...rows, { ...fresh, id: 'new', name: args.name }];
    return { id: 'new' };
  } });
  render(<AdvancedBots activeThreadId={null} openThread={openThread} panelLink={null} />);
  const section = within(screen.getByRole('region', { name: 'Bots' }));
  await section.findByRole('button', { name: 'Fresh Not started · Thread' });
  const option = (name: string) => {
    clickAfterEffects(section.getByRole('button', { name: 'Organize bots' }));
    clickAfterEffects(within(section.getByRole('dialog', { name: 'Organize bots' })).getByRole('button', { name }));
  };
  option('Pinned only');
  expect(section.queryByRole('button', { name: 'Fresh Not started · Thread' })).toBeNull();
  expect(section.getByRole('button', { name: 'Scout Idle · Thread' })).toBeTruthy();
  option('All bots');
  option('Alphabetical');
  expect(section.getAllByRole('button', { name: /· Thread/ })[0].textContent).toContain('Scout');
  rows = [{ ...fresh, id: 'added', name: 'Analyst' }, ...rows];
  clickAfterEffects(section.getByRole('button', { name: 'Reload bot list' }));
  await section.findByRole('button', { name: 'Analyst Not started · Thread' });
  const add = section.getByRole('button', { name: 'New bot' });
  add.focus();
  clickAfterEffects(add);
  clickAfterEffects(within(section.getByRole('dialog', { name: 'New bot' })).getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(add);
  clickAfterEffects(add);
  const form = within(section.getByRole('dialog', { name: 'New bot' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Name' }), { target: { value: 'New analyst' } });
  clickAfterEffects(form.getByRole('button', { name: 'Create bot' }));
  await section.findByRole('button', { name: 'New analyst Not started · Thread' });
  expect(openThread).not.toHaveBeenCalled();
});

it('uses the active view’s ordered pins and keeps the global roster independent', async () => {
  route({ list: () => [{ ...scout, pinnedAt: 500 }, { ...fresh, instanceId: 'new-instance' }] });
  const viewPins = { ids: ['fresh:new-instance'], canAdd: false, set: vi.fn(), edit: vi.fn() };
  render(<AdvancedBots activeThreadId={null} openThread={vi.fn()} panelLink={null} viewPins={viewPins} />);
  const first = await screen.findByRole('button', { name: 'Fresh Not started · Thread' });
  expect(screen.getAllByRole('button', { name: /· Thread$/ })[0]).toBe(first);
  clickAfterEffects(screen.getByRole('button', { name: 'Actions for Scout' }));
  expect(screen.getByRole('button', { name: 'Pin bot' }).hasAttribute('disabled')).toBe(true);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  clickAfterEffects(screen.getByRole('button', { name: 'Actions for Fresh' }));
  clickAfterEffects(screen.getByRole('button', { name: 'Unpin bot' }));
  expect(viewPins.set).toHaveBeenCalledWith('fresh:new-instance', false);
  expect(state.rpc.call).not.toHaveBeenCalledWith('update', expect.anything());
});

it('opens the bot row menu, pins the bot and opens its chat or profile', async () => {
  let pinnedAt: number | undefined;
  const openThread = vi.fn();
  route({ list: () => [scout, { ...fresh, pinnedAt }], openThread: () => ({ threadId: 'fresh-thread' }), update: ({ patch }) => {
    pinnedAt = patch.pinned ? 10 : undefined;
  } });
  render(<AdvancedBots activeThreadId={null} openThread={openThread} panelLink={null} />);
  const row = await screen.findByRole('button', { name: 'Fresh Not started · Thread' });
  // Re-query: the row can remount when the list refreshes after pin/unpin.
  const actions = () => screen.getByRole('button', { name: 'Actions for Fresh' });
  const menu = () => screen.getByRole('dialog', { name: 'Actions for Fresh' });
  const choose = (name: string) => clickAfterEffects(within(menu()).getByRole('button', { name }));

  fireEvent.contextMenu(row);
  await screen.findByRole('dialog', { name: 'Actions for Fresh' });
  expect(document.activeElement).toBe(within(menu()).getByRole('button', { name: 'Open chat' }));
  fireEvent.keyDown(menu(), { key: 'Escape' });
  expect(document.activeElement).toBe(actions());
  clickAfterEffects(actions());
  await screen.findByRole('dialog', { name: 'Actions for Fresh' });
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Bots', exact: true }));
  expect(screen.queryByRole('dialog', { name: 'Actions for Fresh' })).toBeNull();

  clickAfterEffects(actions());
  await screen.findByRole('dialog', { name: 'Actions for Fresh' });
  await choose('Pin bot');
  await waitFor(() => expect(screen.getAllByRole('button', { name: /· Thread$/ })[0]).toBe(row));
  expect(state.rpc.call).toHaveBeenCalledWith('update', { bot: 'fresh', patch: { pinned: true } });
  clickAfterEffects(actions());
  await screen.findByRole('dialog', { name: 'Actions for Fresh' });
  await choose('Unpin bot');
  await waitFor(() => expect(screen.getAllByRole('button', { name: /· Thread$/ })[1]).toBe(row));

  clickAfterEffects(actions());
  await screen.findByRole('dialog', { name: 'Actions for Fresh' });
  choose('Open bot profile');
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', { subPath: 'fresh' });
  expect(openThread).not.toHaveBeenCalled();
  clickAfterEffects(actions());
  await screen.findByRole('dialog', { name: 'Actions for Fresh' });
  choose('Open chat');
  await waitFor(() => expect(openThread).toHaveBeenCalledWith('fresh-thread'));
});

it('shows a pin failure by the bot row and selects the profile named by the panel route', async () => {
  route({ list: () => [scout, fresh], update: () => { throw new Error('Could not pin bot'); } });
  const rail = render(<AdvancedBots activeThreadId={null} openThread={vi.fn()} panelLink={null} />);
  clickAfterEffects(await screen.findByRole('button', { name: 'Actions for Fresh' }));
  clickAfterEffects(screen.getByRole('button', { name: 'Pin bot' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Could not pin bot');
  rail.unmount();

  const panel = render(<BotsPanel subPath="fresh" />);
  expect(await screen.findByRole('heading', { name: 'Fresh' })).toBeTruthy();
  panel.rerender(<BotsPanel subPath="scout" />);
  expect(await screen.findByRole('heading', { name: 'Scout' })).toBeTruthy();
});

it('recovers from a sidebar list failure and reports a failed open', async () => {
  let retry = false;
  route({ list: () => { if (!retry) throw new Error('offline'); return [fresh]; },
    openThread: () => { throw new Error('Thread unavailable'); } });
  const openThread = vi.fn();
  render(<AdvancedBots activeThreadId={null} openThread={openThread} panelLink={null} />);
  await screen.findByRole('alert');
  retry = true;
  clickAfterEffects(screen.getByRole('button', { name: 'Retry' }));
  clickAfterEffects(await screen.findByRole('button', { name: 'Fresh Not started · Thread' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Thread unavailable');
  expect(openThread).not.toHaveBeenCalled();
});

it('derives bot state and routine crons', () => {
  expect(botState(fresh as never)).toBe('new');
  expect(botState({ ...scout, mainThreadStatus: null } as never)).toBe('missing');
  expect(botState({ ...scout, mainThreadStatus: 'unknown' } as never)).toBe('unknown');
  expect(botState({ ...scout, mainThreadStatus: 'active' } as never)).toBe('working');
  expect(botState({ ...scout, activeJobs: 2 } as never)).toBe('working');
  expect(botState(scout as never)).toBe('asleep');
  expect(cronFor('weekdays', '08:30', '1', '')).toBe('30 8 * * 1-5');
  expect(cronFor('daily', '07:00', '1', '')).toBe('0 7 * * *');
  expect(cronFor('weekly', '16:00', '5', '')).toBe('0 16 * * 5');
  expect(cronFor('hourly', '', '1', '', '5')).toBe('5 * * * *');
  expect(cronFor('hourly', '', '1', '', '75')).toBe('0 * * * *');
  expect(cronFor('hourly', '', '1', '')).toBe('0 * * * *');
  expect(cronFor('custom', '', '1', ' 0 9 * * * ')).toBe('0 9 * * *');
  expect(cronFor('daily', '', '1', '')).toBe('0 9 * * *');
});

it('shows the create form when there are no bots and creates one with a color', async () => {
  let bots: unknown[] = [];
  route({ list: () => bots, create: (args) => { bots = [{ ...fresh, name: args.name, id: 'ada' }]; return { id: 'ada' }; } });
  render(<BotsPanel />);
  await screen.findByText('Create a bot');
  expect(screen.queryByLabelText(/emoji/i)).toBeNull();
  expect(screen.queryByText('Cancel')).toBeNull();
  fireEvent.change(screen.getByPlaceholderText('Release Scout'), { target: { value: 'Ada' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Personality and role' }), { target: { value: 'Be **concise**.' } });
  clickAfterEffects(screen.getByRole('radio', { name: 'Purple' }));
  clickAfterEffects(screen.getByText('Create bot'));
  await screen.findByText(/Ada has no thread yet/);
  expect(state.rpc.call).toHaveBeenCalledWith('create', { name: 'Ada', color: '#a855f7', personality: 'Be **concise**.' });
});

it('creates a prefilled starter and saves record actions on an existing custom bot', async () => {
  let bots: unknown[] = [];
  route({list: () => bots, create: args => {
    bots = [{...fresh, id:'triage', name:args.name}];
    return {id:'triage'};
  }, update: () => ({})});
  render(<BotsPanel />);
  const templates = await screen.findByRole('button', { name: 'Start from template' });
  clickAfterEffects(templates);
  clickAfterEffects(await screen.findByRole('option', { name: 'Meeting Prep' }));
  clickAfterEffects(templates);
  clickAfterEffects(await screen.findByRole('option', { name: 'Custom bot' }));
  expect((screen.getByPlaceholderText('Release Scout') as HTMLInputElement).value).toBe('');
  fireEvent.keyDown(templates, { key: 'ArrowDown' });
  const search = screen.getByRole('textbox', { name: 'Search templates' });
  fireEvent.change(search, { target: { value: 'triage' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect((screen.getByPlaceholderText('Release Scout') as HTMLInputElement).value).toBe('Case Triage');
  clickAfterEffects(screen.getByRole('button',{name:'Create bot'}));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('create', expect.objectContaining({templateKey:'case-triage', name:'Case Triage'})));
  clickAfterEffects(await screen.findByRole('tab',{name:'Settings'}));
  clickAfterEffects(await screen.findByRole('checkbox',{name:'Opportunity'}));
  clickAfterEffects(screen.getByRole('button',{name:'Save', exact:true}));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('update', {bot:'triage', patch:{recordKinds:['salesforce/Opportunity']}}));
});

it('reports create and list errors', async () => {
  route({ list: () => [], create: () => { throw new Error('name taken'); } });
  render(<BotsPanel />);
  fireEvent.change(await screen.findByPlaceholderText('Release Scout'), { target: { value: 'X' } });
  clickAfterEffects(screen.getByText('Create bot'));
  expect((await screen.findByRole('alert')).textContent).toBe('name taken');
  cleanup();
  route({ list: () => { throw 'offline'; } });
  render(<BotsPanel />);
  expect((await screen.findAllByRole('alert'))[0]!.textContent).toBe('offline');
});

it('shows live work on an unselected bot and clears it when the reply finishes', async () => {
  let hasActiveWork = false;
  route({ list: () => [{ ...scout, hasActiveWork }] });
  render(<AdvancedBots activeThreadId="other" openThread={vi.fn()} panelLink={null} />);
  const row = await screen.findByRole('button', { name: 'Scout Idle · Thread' });
  hasActiveWork = true;
  state.realtime.at(-1)?.();
  await screen.findByRole('button', { name: 'Scout Working · Thread' });
  expect(row.querySelector('.bt-dot[data-state="working"]')).toBeTruthy();
  expect(row.querySelector('.bt-av.is-live')).toBeTruthy();
  hasActiveWork = false;
  state.realtime.at(-1)?.();
  await screen.findByRole('button', { name: 'Scout Idle · Thread' });
  expect(row.querySelector('.bt-dot, .bt-av.is-live')).toBeNull();
});

it('loads the roster when a plugin update held the first list request', async () => {
  let updating = true;
  route({ list: () => {
    if (updating) { updating = false; throw new Error('Plugin update in progress; retry when it completes'); }
    return [scout];
  } });
  render(<AdvancedBots activeThreadId={null} openThread={vi.fn()} panelLink={null} />);
  await screen.findByRole('button', { name: 'Scout Idle · Thread' });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('lets a user personalize a starter role before creating the bot', async () => {
  route({ list: () => [], create: () => ({ id: 'assistant' }) });
  render(<BotsPanel />);
  const templates = await screen.findByRole('button', { name: 'Start from template' });
  clickAfterEffects(templates);
  clickAfterEffects(await screen.findByRole('option', { name: 'Personal assistant' }));
  const name = screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement;
  expect(name.value).toBe('Personal assistant');
  fireEvent.change(name, { target: { value: 'My assistant' } });
  clickAfterEffects(templates);
  clickAfterEffects(await screen.findByRole('option', { name: 'Meeting brief' }));
  expect(name.value).toBe('My assistant');
  const role = screen.getByRole('textbox', { name: 'Personality and role' }) as HTMLTextAreaElement;
  expect(role.value).toContain('meeting I select');
  fireEvent.change(role, { target: { value: 'Use my agenda and draft a brief.' } });
  clickAfterEffects(screen.getByText('Create bot'));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('create', expect.objectContaining({ name: 'My assistant', personality: 'Use my agenda and draft a brief.' })));
});

it('opens the main thread in the host side panel and starts a fresh bot there', async () => {
  route({ list: () => [scout, fresh], send: () => ({ threadId: 't9' }) });
  render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('button', { name: 'Chat' }));
  expect(state.navigate.openPanelAgent).toHaveBeenCalledWith({ threadId: 't1', title: 'Scout' });
  expect(state.navigate.toThread).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox', { name: 'Personality and role' })).toBeNull();
  expect(screen.getAllByText('Asleep').length).toBeGreaterThan(0);
  expect(screen.getByText('Full access in Home')).toBeTruthy();
  expect(screen.queryByLabelText(/^Message /)).toBeNull();

  clickAfterEffects(screen.getByRole('button', { name: /^Fresh/ }));
  const box = await screen.findByLabelText('Message Fresh');
  expect((screen.getByRole('button', { name: 'Chat' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.change(box, { target: { value: 'hi' } });
  clickAfterEffects(screen.getByText('Start conversation'));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('send', { bot: 'fresh', message: 'hi' }));
  await waitFor(() => expect(state.navigate.openPanelAgent).toHaveBeenCalledWith({ threadId: 't9', title: 'Fresh' }));
  state.rpc.call.mockRejectedValueOnce(new Error('spawn failed'));
  fireEvent.change(box, { target: { value: 'again' } });
  clickAfterEffects(screen.getByText('Start conversation'));
  expect((await screen.findByRole('alert')).textContent).toBe('spawn failed');
  clickAfterEffects(screen.getByText('＋ New bot'));
  await screen.findByText('Create a bot');
  clickAfterEffects(screen.getByText('Cancel'));
  await screen.findByLabelText('Message Fresh');
  state.realtime[0]!();
});

it('falls back to the thread page without a side panel', async () => {
  route({ list: () => [scout], jobs: () => [{ threadId: 'j1', botId: 'scout', title: 'Sweep', startedAt: 1, status: 'idle', archived: false }] });
  state.navigate.openPanelAgent = vi.fn(() => false);
  render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('button', { name: 'Chat' }));
  expect(state.navigate.toThread).toHaveBeenCalledWith('t1');
  state.navigate.openPanelAgent = undefined;
  clickAfterEffects(screen.getByRole('tab', { name: 'Library' }));
  clickAfterEffects(await screen.findByRole('button', { name: /Sweep/ }));
  expect(state.navigate.toThread).toHaveBeenLastCalledWith('j1');
});

it('ignores a start result without a thread id', async () => {
  route({ list: () => [fresh], send: () => null });
  render(<BotsPanel />);
  fireEvent.change(await screen.findByLabelText('Message Fresh'), { target: { value: 'hi' } });
  clickAfterEffects(screen.getByText('Start conversation'));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('send', { bot: 'fresh', message: 'hi' }));
  expect(state.navigate.openPanelAgent).not.toHaveBeenCalled();
});

it('wakes the bot and recolors it from settings', async () => {
  route({ list: () => [scout], send: () => ({ threadId: 't1' }), update: () => scout });
  render(<BotsPanel />);
  await screen.findByRole('button', { name: 'Chat' });
  expect(screen.getByRole('heading', { name: 'Recent activity' })).toBeTruthy();
  clickAfterEffects(screen.getByText('Wake'));
  expect((await screen.findByRole('status')).textContent).toBe('Scout is waking up');
  expect(state.rpc.call).toHaveBeenCalledWith('send', expect.objectContaining({ bot: 'scout' }));
  clickAfterEffects(screen.getByRole('tab', { name: 'Settings' }));
  expect(screen.queryByLabelText(/emoji/i)).toBeNull();
  clickAfterEffects(screen.getByRole('radio', { name: 'Red' }));
  expect(state.rpc.call).not.toHaveBeenCalledWith('update', expect.anything());
  clickAfterEffects(screen.getByRole('button', { name: 'Cancel', exact: true }));
  expect(screen.getByRole('radio', { name: 'Green' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  clickAfterEffects(screen.getByRole('radio', { name: 'Red' }));
  clickAfterEffects(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('update', { bot: 'scout', patch: { color: '#ef4444' } }));
});

it('restores the latest saved settings on cancel and retains edits during a failed save', async () => {
  let bot = { ...scout, color: '#328f7e' };
  let fail: (error: Error) => void = () => {};
  route({ list: () => [bot], update: () => new Promise((_resolve, reject) => { fail = reject; }) });
  render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('tab', { name: 'Settings' }));
  const name = screen.getByLabelText('Name', { exact: true });
  expect(screen.getByRole('radio', { name: 'Saved color #328f7e' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByText('No changes')).toBeNull();
  fireEvent.change(name, { target: { value: '   ' } });
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(name, { target: { value: 'Edited' } });
  bot = { ...bot, name: 'Renamed in chat' };
  state.realtime[0]!();
  await screen.findByRole('heading', { name: 'Renamed in chat' });
  clickAfterEffects(screen.getByRole('button', { name: 'Save' }));
  expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
  expect(name.closest('fieldset')?.disabled).toBe(true);
  fail(new Error('Could not save'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect((name as HTMLInputElement).value).toBe('Edited');
  clickAfterEffects(screen.getByRole('button', { name: 'Cancel' }));
  expect((name as HTMLInputElement).value).toBe('Renamed in chat');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
});

it('hides wake while working and names provider and project in the chips', async () => {
  route({
    list: () => [{ ...scout, mainThreadStatus: 'active', activeJobs: 1, providerId: 'claude-code', model: 'opus' }],
    catalog: () => ({ projects: [{ id: 'p1', name: 'Zana' }], providers: [{ id: 'claude-code', name: 'Claude Code' }], models: [], modelError: null })
  });
  render(<BotsPanel />);
  await screen.findByText(/Zana ·/);
  expect(screen.queryByText('Claude Code · opus')).toBeNull();
  expect(screen.queryByText('Wake')).toBeNull();
  expect(screen.getByText('Working · 1 background job')).toBeTruthy();
});

it('edits routines with human-readable schedules, confirmations and switches', async () => {
  route({ list: () => [scout], addRoutine: () => scout, updateRoutine: () => scout, removeRoutine: () => scout, runRoutine: () => ({ threadId: 't1' }) });
  render(<BotsPanel />);
  const digest = await screen.findByRole('group', { name: 'Digest' });
  expect(digest.textContent).toContain('Weekdays around 9:00 AM');
  expect(screen.getByRole('group', { name: 'Off' }).textContent).toContain('Every 15 minutes · never run');
  clickAfterEffects(within(digest).getByText('Run now'));
  expect((await within(digest).findByRole('status')).textContent).toBe('Ran Digest');
  const off = screen.getByRole('switch', { name: 'Enable Off' });
  expect(off.getAttribute('aria-checked')).toBe('false');
  clickAfterEffects(off);
  expect(off.getAttribute('aria-checked')).toBe('true');
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('updateRoutine', { bot: 'scout', routineId: 'off', patch: { enabled: true } }));
  // A failed toggle snaps back.
  state.rpc.call.mockRejectedValueOnce(new Error('store down'));
  clickAfterEffects(off);
  expect((await within(screen.getByRole('group', { name: 'Off' })).findByRole('alert')).textContent).toBe('store down');
  await waitFor(() => expect(off.getAttribute('aria-checked')).toBe('true'));

  clickAfterEffects(within(digest).getByRole('button', {name: 'More actions for Digest'}));
  clickAfterEffects(within(digest).getByText('Keep'));
  expect(state.rpc.call).not.toHaveBeenCalledWith('removeRoutine', expect.anything());
  clickAfterEffects(within(digest).getByRole('button', {name: 'More actions for Digest'}));
  clickAfterEffects(within(digest).getByText('Delete Digest'));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('removeRoutine', { bot: 'scout', routineId: 'digest' }));

  clickAfterEffects(screen.getByRole('button', { name: 'Add routine' }));
  clickAfterEffects(screen.getByText('Cancel'));
  clickAfterEffects(screen.getByRole('button', { name: 'Add routine' }));
  const form = screen.getByRole('form', { name: 'Add routine' });
  fireEvent.change(within(form).getByPlaceholderText('Morning digest'), { target: { value: 'New' } });
  fireEvent.change(within(form).getByPlaceholderText(/Summarize what changed/), { target: { value: 'go' } });
  expect(within(form).getByText(/Weekdays around 8:00 AM/)).toBeTruthy();
  function pick(field: string, choice: string) {
    clickAfterEffects(within(form).getByRole('button', { name: field }));
    clickAfterEffects(screen.getByRole('option', { name: choice }));
  }
  pick('When', 'Weekly');
  pick('Day', 'Friday');
  expect(within(form).getByText(/Fridays around 8:00 AM/)).toBeTruthy();
  pick('When', 'Hourly');
  fireEvent.change(within(form).getByLabelText('Minute past the hour'), { target: { value: '20' } });
  expect(within(form).getByText(/Every hour at :20/)).toBeTruthy();
  pick('When', 'Custom cron');
  fireEvent.change(within(form).getByDisplayValue('0 9 * * 1-5'), { target: { value: '0 8 * * *' } });
  expect(within(form).getByText(/Every day around 8:00 AM/)).toBeTruthy();
  pick('When', 'Every day');
  fireEvent.change(within(form).getByDisplayValue('08:00'), { target: { value: '07:15' } });
  state.rpc.call.mockRejectedValueOnce(new Error('routines can run at most every 15 minutes'));
  clickAfterEffects(within(form).getByText('Add routine', { selector: 'button' }));
  expect((await within(form).findByRole('alert')).textContent).toContain('15 minutes');
  fireEvent.change(within(form).getByPlaceholderText('Morning digest'), { target: { value: 'Newer' } });
  expect(within(form).queryByRole('alert')).toBeNull();
  clickAfterEffects(within(form).getByText('Add routine', { selector: 'button' }));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('addRoutine', { bot: 'scout', routine: { name: 'Newer', cron: '15 7 * * *', prompt: 'go' } }));
  await waitFor(() => expect(screen.queryByRole('form', { name: 'Add routine' })).toBeNull());
});

it('creates a webhook from the When picklist and shows only the issued secret during setup', async () => {
  const url = 'http://127.0.0.1:8780/api/v1/plugins/bots/http/webhook?id=hook';
  let webhooks: unknown[] = [];
  route({
    list: () => [scout],
    listWebhooks: () => webhooks,
    addWebhook: ({ routine }) => {
      webhooks = [{ ...routine, fields: ['release.tag_name'], id: 'hook', url, enabled: true,
        receipts: [{ id: 'receipt', eventId: 'setup-1', at: 500, status: 'test' }] }];
      return { id: 'hook', url, secret: 'example-secret' };
    },
    changeWebhook: ({ action }) => {
      webhooks = webhooks.map(row => ({ ...row as object, enabled: action !== 'pause' }));
      return action === 'rotate' ? { id: 'hook', url, secret: 'new-secret' } : { id: 'hook' };
    }
  });
  render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('button', { name: 'Add routine' }));
  clickAfterEffects(screen.getByRole('button', { name: 'When', exact: true }));
  clickAfterEffects(await screen.findByRole('option', { name: 'Webhook' }));
  const form = screen.getByRole('form', { name: 'Add webhook routine' });
  fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: 'Release summary' } });
  fireEvent.change(within(form).getByRole('textbox', { name: 'JSON fields to include' }), { target: { value: 'release.tag_name' } });
  fireEvent.change(within(form).getByRole('textbox', { name: 'Instructions' }), { target: { value: 'Summarize the release.' } });
  clickAfterEffects(within(form).getByRole('button', { name: 'Add webhook' }));
  const setup = await screen.findByRole('group', { name: 'Webhook setup' });
  expect((within(setup).getByRole('textbox', { name: 'Secret', exact: true }) as HTMLInputElement).value).toBe('example-secret');
  clickAfterEffects(within(setup).getByRole('button', { name: 'Done' }));
  const row = screen.getByRole('group', { name: 'Release summary' });
  clickAfterEffects(within(row).getByRole('button', { name: 'Setup' }));
  expect(within(row).queryByRole('textbox', { name: 'Secret', exact: true })).toBeNull();
  expect((within(row).getByRole('textbox', { name: 'Test URL' }) as HTMLInputElement).value).toBe(url + '&test=1');
  clickAfterEffects(within(row).getByRole('button', { name: 'Pause' }));
  await within(row).findByText(/Paused/);
  clickAfterEffects(within(row).getByRole('button', { name: 'Rotate secret' }));
  clickAfterEffects(within(row).getByRole('button', { name: 'Replace secret' }));
  expect((await within(row).findByRole('textbox', { name: 'Secret', exact: true }) as HTMLInputElement).value).toBe('new-secret');
});

it('sets up a GitHub webhook, recovers from errors, and copies its URL', async () => {
  const url = 'http://127.0.0.1:8780/api/v1/plugins/bots/http/webhook?id=release';
  const name = 'GitHub releases';
  let listFailed = false;
  let addFailed = false;
  let resumeFailed = false;
  let rows: Array<{ id: string; name: string; sender: string; enabled: boolean; url: string; receipts: unknown[] }> = [];
  route({
    list: () => [scout],
    listWebhooks: () => {
      if (!listFailed) {
        listFailed = true;
        throw new Error('Could not load webhooks');
      }
      return rows;
    },
    addWebhook: () => {
      if (!addFailed) {
        addFailed = true;
        throw new Error('Could not save webhook');
      }
      rows = [{ id: 'release', name, sender: 'github', enabled: false, url, receipts: [] }];
      return { id: 'release', url, secret: 'example-signing-secret' };
    },
    changeWebhook: ({ action }) => {
      if (action === 'remove') {
        rows = [];
      } else if (!resumeFailed) {
        resumeFailed = true;
        throw new Error('Could not resume webhook');
      } else {
        rows = rows.map(row => ({ ...row, enabled: true }));
      }
      return { id: 'release' };
    }
  });
  const copy = vi.spyOn(navigator.clipboard, 'writeText')
    .mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Clipboard unavailable'));
  try {
    render(<BotsPanel />);
    expect(await screen.findByRole('alert', { name: '' })).toHaveProperty('textContent', 'Could not load webhooks');
    clickAfterEffects(screen.getByRole('button', { name: 'Add routine' }));
    const pick = async (field: string, choice: string) => {
      clickAfterEffects(screen.getByRole('button', { name: field, exact: true }));
      clickAfterEffects(await screen.findByRole('option', { name: choice, exact: true }));
    };
    await pick('When', 'Webhook');
    fireEvent.change(screen.getByRole('textbox', { name: 'Name', exact: true }), { target: { value: name } });
    await pick('When', 'On a schedule');
    expect((screen.getByRole('textbox', { name: 'Name', exact: true }) as HTMLInputElement).value).toBe(name);
    await pick('When', 'Webhook');
    await pick('Sender', 'GitHub');
    const form = screen.getByRole('form', { name: 'Add webhook routine' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Event name (optional)', exact: true }), { target: { value: 'release' } });
    fireEvent.change(within(form).getByRole('textbox', { name: 'JSON fields to include' }), { target: { value: 'release.tag_name' } });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Instructions' }), { target: { value: 'Report new releases.' } });
    clickAfterEffects(within(form).getByRole('button', { name: 'Add webhook' }));
    expect((await within(form).findByRole('alert')).textContent).toBe('Could not save webhook');
    clickAfterEffects(within(form).getByRole('button', { name: 'Add webhook' }));

    const setup = await screen.findByRole('group', { name: 'Webhook setup' });
    expect(within(setup).getByText(/GitHub.com needs an HTTPS receiver/)).toBeTruthy();
    expect(within(setup).queryByRole('textbox', { name: 'Test URL' })).toBeNull();
    fireEvent.focus(within(setup).getByRole('textbox', { name: 'Webhook URL' }));
    clickAfterEffects(within(setup).getByRole('button', { name: 'Copy Webhook URL' }));
    await within(setup).findByText('Copied');
    expect(copy).toHaveBeenCalledWith(url);
    clickAfterEffects(within(setup).getByRole('button', { name: 'Copy Webhook URL' }));
    await within(setup).findByText('Select the text to copy it.');
    clickAfterEffects(within(setup).getByRole('button', { name: 'Done' }));

    const row = await screen.findByRole('group', { name });
    expect(within(row).getByText('No deliveries yet.')).toBeTruthy();
    clickAfterEffects(within(row).getByRole('button', { name: 'Resume' }));
    expect((await within(row).findByRole('alert')).textContent).toBe('Could not resume webhook');
    clickAfterEffects(within(row).getByRole('button', { name: 'Resume' }));
    await within(row).findByRole('button', { name: 'Pause' });
    clickAfterEffects(within(row).getByRole('button', { name: 'Setup' }));
    clickAfterEffects(within(row).getByRole('button', { name: 'Remove', exact: true }));
    clickAfterEffects(within(row).getByRole('button', { name: 'Cancel', exact: true }));
    clickAfterEffects(within(row).getByRole('button', { name: 'Remove', exact: true }));
    clickAfterEffects(within(row).getByRole('button', { name: 'Remove webhook', exact: true }));
    await waitFor(() => expect(screen.queryByRole('group', { name })).toBeNull());
  } finally {
    copy.mockRestore();
  }
});

it('labels quiet, running, posted and failed routine runs', async () => {
  const runs = [
    { at: 4, status: 'running' }, { at: 3, status: 'quiet' }, { at: 2, status: 'posted' }, { at: 1, status: 'failed', error: 'boom' }, { at: 0, status: 'sent' }
  ];
  route({ list: () => [{ ...scout, routines: [{ ...scout.routines[0], runs }] }], jobs: () => [] });
  render(<BotsPanel />);
  const digest = await screen.findByRole('group', { name: 'Digest' });
  for (const label of ['Running', 'Nothing new · not posted', 'Posted to conversation', 'Failed · boom', 'AI prompt delivered']) {
    expect(digest.textContent).toContain(label);
  }
  await screen.findByText('Recent activity');
  await waitFor(() => expect(document.body.textContent).toContain('Digest'));
});

it('ignores double clicks while an action is running and clears notices', async () => {
  let release: (value: unknown) => void = () => {};
  route({ list: () => [scout], runRoutine: () => new Promise((resolve) => { release = resolve; }) });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    render(<BotsPanel />);
    await vi.waitFor(() => screen.getByRole('group', { name: 'Digest' }));
    const run = within(screen.getByRole('group', { name: 'Digest' })).getByText('Run now');
    clickAfterEffects(run);
    clickAfterEffects(run);
    expect(state.rpc.call.mock.calls.filter(([method]) => method === 'runRoutine')).toHaveLength(1);
    expect((run as HTMLButtonElement).disabled).toBe(true);
    release({ threadId: 't1' });
    await vi.waitFor(() => screen.getByText('Ran Digest'));
    vi.advanceTimersByTime(4_000);
    await vi.waitFor(() => expect(screen.queryByText('Ran Digest')).toBeNull());
  } finally {
    vi.useRealTimers();
  }
});

it('lists jobs and memory in the library tab', async () => {
  let jobsError = false;
  let jobs: unknown[] = [
    { threadId: 'j1', botId: 'scout', title: 'Sweep', startedAt: 1, status: 'active', archived: false },
    { threadId: 'j2', botId: 'scout', title: 'Old', startedAt: 0, status: 'idle', archived: true },
    { threadId: 'j3', botId: 'scout', title: 'Idle', startedAt: 2, status: 'idle', archived: false }
  ];
  route({ list: () => [scout], jobs: () => { if (jobsError) throw new Error('jobs down'); return jobs; } });
  render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('tab', { name: 'Library' }));
  await screen.findByText('Sweep');
  expect(screen.getByText(/archived ·/)).toBeTruthy();
  clickAfterEffects(screen.getByText('Advanced', { exact: true }));
  expect(screen.getByText(/zcc memory search bot:scout/)).toBeTruthy();
  clickAfterEffects(screen.getByRole('button', { name: /Sweep/ }));
  expect(state.navigate.openPanelAgent).toHaveBeenCalledWith({ threadId: 'j1', title: 'Sweep' });
  jobs = [];
  for (const handler of [...state.activeSubscriptions]) handler();
  await screen.findByText('No jobs yet');
  jobsError = true;
  for (const handler of [...state.activeSubscriptions]) handler();
  expect((await screen.findByRole('alert')).textContent).toBe('jobs down');
  clickAfterEffects(screen.getByRole('tab', { name: 'Overview' }));
  screen.getByText('Routines');
});

it('keeps the built-in assistant logo and identity in bot settings', async () => {
  const assistant = { ...scout, id: 'primary', name: 'Zana', isPrimaryAssistant: true as const };
  route({ list: () => [assistant] });
  const { container } = render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('tab', { name: 'Settings' }));
  expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Name' })).readOnly).toBe(true);
  expect(container.querySelector('.bt-av.zcc-product-avatar')).toBeTruthy();
  expect(screen.queryByText('Color', { exact: true })).toBeNull();
  expect(screen.queryByRole('button', { name: /Delete bot/ })).toBeNull();
});

it('saves only changed settings, resyncs untouched fields and deletes the bot', async () => {
  let bots: any[] = [scout, { ...scout, id: 'other', name: 'Other', providerId: 'codex', model: 'm' }];
  route({
    list: () => bots,
    update: () => scout,
    remove: (args) => { bots = bots.filter((row: any) => row.id !== args.bot); return { id: args.bot }; }
  });
  render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('tab', { name: 'Settings' }));
  const save = () => screen.getByText('Save') as HTMLButtonElement;
  await screen.findByDisplayValue('Terse');
  expect(screen.queryByRole('button', { name: 'Save', exact: true })).toBeNull();
  fireEvent.change(screen.getByDisplayValue('Terse'), { target: { value: 'Chatty' } });
  // Someone renames the bot elsewhere: the untouched name field follows, the edited personality is kept.
  bots = [{ ...scout, name: 'Scout II', personality: 'Remote edit' }, bots[1]];
  state.realtime[0]!();
  await screen.findByDisplayValue('Scout II');
  expect(screen.getByDisplayValue('Chatty')).toBeTruthy();
  clickAfterEffects(save());
  expect((await screen.findByRole('status')).textContent).toBe('Saved. Applies from the next turn.');
  expect(state.rpc.call).toHaveBeenCalledWith('update', { bot: 'scout', patch: { personality: 'Chatty' } });
  fireEvent.change(screen.getByDisplayValue('Chatty'), { target: { value: 'Calm' } });
  state.rpc.call.mockRejectedValueOnce(new Error('nope'));
  clickAfterEffects(save());
  expect((await screen.findByRole('alert')).textContent).toBe('nope');
  fireEvent.change(screen.getByDisplayValue('Calm'), { target: { value: 'Remote edit' } });
  expect(screen.queryByRole('button', { name: 'Save', exact: true })).toBeNull();

  clickAfterEffects(screen.getByText('Delete bot…'));
  clickAfterEffects(within(screen.getByRole('group', { name: 'Confirm delete' })).getByText('Cancel'));
  clickAfterEffects(screen.getByText('Delete bot…'));
  state.rpc.call.mockRejectedValueOnce(new Error('locked'));
  clickAfterEffects(screen.getByText('Delete, keep threads'));
  expect((await within(screen.getByRole('group', { name: 'Confirm delete' })).findByRole('alert')).textContent).toBe('locked');
  clickAfterEffects(screen.getByText('Delete and archive its threads'));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('remove', { bot: 'scout', archiveThreads: true }));
  await screen.findByRole('heading', { name: 'Other' });
  expect(screen.queryByRole('button', { name: /^Scout/ })).toBeNull();
});

it('picks provider, model and project from the host catalog', async () => {
  const catalog = vi.fn((args: { providerId: string }) => ({
    projects: [{ id: 'p1', name: 'Default Project' }, { id: 'p2', name: 'zcc' }],
    providers: [{ id: 'claude-code', name: 'Claude Code' }],
    models: args.providerId === 'claude-code' ? ['opus', 'sonnet'] : [],
    modelError: args.providerId === 'claude-code' ? null : null
  }));
  route({ list: () => [{ ...scout, providerId: 'gone' }], catalog, update: () => scout });
  render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('tab', { name: 'Settings' }));
  const provider = await screen.findByRole('button', {name: 'Provider'});
  await screen.findByText('gone (unavailable)');
  expect(screen.getByRole('button', {name: 'Project'}).textContent).toBe('Default Project');
  clickAfterEffects(provider);
  clickAfterEffects(await screen.findByRole('option', { name: 'Claude Code' }));
  await waitFor(() => expect(catalog).toHaveBeenCalledWith({ providerId: 'claude-code', projectId: 'p1', hostId: '' }));
  clickAfterEffects(screen.getByRole('button', {name:'Model'}));
  clickAfterEffects(await screen.findByRole('option', {name:'sonnet'}));
  clickAfterEffects(screen.getByRole('button', {name: 'Project'}));
  const search = screen.getByRole('textbox', {name: 'Search projects'});
  fireEvent.change(search, {target: {value: 'unknown'}});
  expect(screen.getByText('No matching projects')).toBeTruthy();
  fireEvent.keyDown(search, {key: 'Escape'});
  expect(screen.getByRole('button', {name: 'Project'}).textContent).toBe('Default Project');
  clickAfterEffects(screen.getByRole('button', {name: 'Project'}));
  fireEvent.change(screen.getByRole('textbox', {name: 'Search projects'}), {target: {value: 'ZCC'}});
  expect(screen.queryByRole('option', {name: 'Default Project'})).toBeNull();
  fireEvent.keyDown(screen.getByRole('textbox', {name: 'Search projects'}), {key: 'Enter'});
  clickAfterEffects(screen.getByText('Save'));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('update', {
    bot: 'scout', patch: { providerId: 'claude-code', model: 'sonnet', projectId: 'p2' }
  }));
  expect((await screen.findByRole('status')).textContent).toContain('when a new main thread is created');
});

it('shows model load errors from the catalog', async () => {
  route({ list: () => [{ ...scout, providerId: 'codex' }], catalog: () => ({ projects: [], providers: [], models: [], modelError: 'auth_required' }) });
  render(<BotsPanel />);
  await screen.findByText('Models unavailable: auth_required');
  expect(screen.getByLabelText('Model').textContent).toBe('Default');
  expect(screen.getByLabelText('Project').textContent).toContain('p1 (unavailable)');
});

it('shows the pinned machine when offline and clears the pin when changing projects', async () => {
  const primary = { id: 'primary', name: 'This Mac', connected: true, isDefault: true };
  const docker = { id: 'docker', name: 'Docker Linux', connected: false, isDefault: false };
  const projects = [{ id: 'p1', name: 'Shared Project' }, { id: 'p2', name: 'Other Project' }];
  route({
    list: () => [{ ...scout, hostId: 'docker' }],
    machines: ({ projectId }) => projectId === 'p1' ? [primary, docker] : [primary],
    catalog: () => ({ projects, providers: [], models: [], modelError: null }),
    update: () => scout
  });
  render(<BotsPanel />);
  expect((await screen.findByText(/Shared Project · Docker Linux · Offline/)).textContent).toContain('Offline');
  clickAfterEffects(screen.getByRole('tab', { name: 'Settings' }));
  const machine = await screen.findByRole('button', { name: 'Machine' });
  expect(machine.textContent).toBe('Docker Linux · Offline');
  clickAfterEffects(machine);
  expect(screen.getByRole('option', { name: 'Project default · This Mac' })).toBeTruthy();
  fireEvent.keyDown(machine, { key: 'Escape' });
  clickAfterEffects(screen.getByRole('button', { name: 'Project' }));
  clickAfterEffects(await screen.findByRole('option', { name: 'Other Project' }));
  clickAfterEffects(screen.getByRole('button', { name: 'Save', exact: true }));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('update', { bot: 'scout', patch: { projectId: 'p2', hostId: '' } }));
});

it('accepts a custom model ID when the catalog is unavailable', async () => {
  route({ list: () => [{ ...scout, providerId: 'codex', model: 'gpt-x' }], catalog: () => { throw new Error('host offline'); }, update: () => scout });
  render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('tab', { name: 'Settings' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Couldn’t load providers: host offline'.replace('’', "'"));
  clickAfterEffects(screen.getByRole('button', {name:'Model'}));
  clickAfterEffects(await screen.findByRole('option', {name:'Custom model…'}));
  const model = screen.getByLabelText('Model ID') as HTMLInputElement;
  expect(model.value).toBe('gpt-x');
  fireEvent.change(model, {target: {value:'custom/model'}});
  clickAfterEffects(screen.getByText('Save'));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('update', {bot:'scout', patch:{model:'custom/model'}}));
  clickAfterEffects(screen.getByRole('button', {name: 'Model'}));
  clickAfterEffects(await screen.findByRole('option', {name: 'Default'}));
  expect(screen.queryByLabelText('Model ID')).toBeNull();
});

it('handles missing and unreachable main threads', async () => {
  route({ list: () => [{ ...scout, mainThreadStatus: null }, { ...scout, id: 'lost', name: 'Lost', mainThreadStatus: 'unknown' }] });
  render(<BotsPanel />);
  await screen.findByText(/main thread was deleted/);
  expect((screen.getByRole('button', { name: 'Chat' }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByText('Wake')).toBeNull();
  clickAfterEffects(screen.getByRole('button', { name: /^Lost/ }));
  await screen.findByText(/Can't reach Lost/);
  expect((screen.getByRole('button', { name: 'Chat' }) as HTMLButtonElement).disabled).toBe(true);
});

it('keeps tab panels mounted and supports arrow keys', async () => {
  route({ list: () => [scout], jobs: () => [] });
  render(<BotsPanel />);
  const details = await screen.findByRole('tab', { name: 'Overview' });
  clickAfterEffects(screen.getByRole('tab', { name: 'Settings' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Personality and role' }), { target: { value: 'Draft' } });
  clickAfterEffects(details);
  fireEvent.keyDown(details, { key: 'ArrowRight' });
  const library = screen.getByRole('tab', { name: 'Library' });
  expect(library.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(library);
  await screen.findByText('No jobs yet');
  fireEvent.keyDown(library, { key: 'ArrowRight' });
  const vault = screen.getByRole('tab', { name: 'Vault' });
  expect(vault.getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(vault, { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'Settings' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByDisplayValue('Draft')).toBeTruthy();
});

it('refreshes the library only for its own bot', async () => {
  const jobs = vi.fn(() => []);
  route({ list: () => [scout], jobs });
  render(<BotsPanel />);
  await waitFor(() => expect(jobs).toHaveBeenCalledTimes(1));
  clickAfterEffects(await screen.findByRole('tab', { name: 'Library' }));
  await waitFor(() => expect(jobs).toHaveBeenCalledTimes(1));
  for (const handler of [...state.activeSubscriptions]) handler({ botId: 'other' });
  expect(jobs).toHaveBeenCalledTimes(1);
  for (const handler of [...state.activeSubscriptions]) handler({ botId: 'scout' });
  await waitFor(() => expect(jobs).toHaveBeenCalledTimes(2));
});

it('animates avatars only in the hero or on list hover, with a stable per-bot shape', () => {
  const { container } = render(
    <>
      <BotAvatar bot={fresh as never} size={30} />
      <BotAvatar bot={fresh as never} size={64} live />
      <BotAvatar bot={{ ...scout, mainThreadStatus: 'active' } as never} size={30} />
    </>
  );
  const [still, live, busy] = Array.from(container.querySelectorAll<HTMLElement>('.bt-av'));
  expect(still!.classList.contains('is-live')).toBe(false);
  expect(live!.classList.contains('is-live')).toBe(true);
  expect(still!.dataset.shape).toBe(live!.dataset.shape);
  expect(busy!.dataset.state).toBe('working');
  expect(still!.querySelector('.bt-look > .bt-blink')).not.toBeNull();
  expect(live!.textContent).toBe('');
  expect(still!.textContent).toBe('');
});

it('keeps closed eyes attached to the breathing body without looking or blinking', () => {
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'scout', 'owl', 'x1', 'zz']) {
    const { container, unmount } = render(<BotAvatar bot={{ ...scout, id, mainThreadStatus: 'idle' } as never} live />);
    const av = container.querySelector<HTMLElement>('.bt-av')!;
    expect(av.dataset.state).toBe('asleep');
    expect(av.querySelector('.bt-look, .bt-blink')).toBeNull();
    expect(av.querySelector('.bt-body > path[fill="none"]')).not.toBeNull();
    unmount();
  }
});

it('scopes the inline code style to the Bots panel', async () => {
  route({ list: () => [] });
  const { container } = render(<><code>Host</code><BotsPanel /></>);
  await screen.findByText('Create a bot');
  const rules = container.querySelector('style')!.sheet!.cssRules;
  const codeRules = Array.from(rules).filter((rule): rule is CSSStyleRule =>
    'selectorText' in rule && /\bcode$/.test(String(rule.selectorText)));
  expect(codeRules.map(rule => rule.selectorText)).toEqual(['.bt-root code']);
});

it('opens real paged bot memories from Overview and recovers after Memory is unavailable', async () => {
  memoryRpc.mockRejectedValueOnce(new Error('disabled')).mockResolvedValueOnce({
    memories: [{id:'m1', name:'Branch preferences', summary:'Release instructions', details:'Include hashes.'}], hasMore:true
  }).mockResolvedValueOnce({memories:[], hasMore:false});
  route({list: () => [scout]});
  render(<BotsPanel />);
  expect(await screen.findByText('Next run')).toBeTruthy();
  clickAfterEffects(screen.getByRole('button', {name: 'Open library →'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Memory plugin');
  clickAfterEffects(screen.getByText('Retry'));
  clickAfterEffects(await screen.findByText('Branch preferences'));
  expect(screen.getByText('Include hashes.')).toBeTruthy();
  clickAfterEffects(screen.getByRole('button', {name:'Next'}));
  await screen.findByText('No memories on this page.');
  expect(memoryRpc).toHaveBeenCalledWith('memory','desktop.botMemory',{botId:'scout',action:'list',query:'',offset:20});
  clickAfterEffects(screen.getByRole('button', {name:'Previous'}));
  await waitFor(() => expect(memoryRpc).toHaveBeenLastCalledWith('memory','desktop.botMemory',{botId:'scout',action:'list',query:'',offset:0}));
});

it('shows each scoped bot’s avatar and live status, opens its thread and filters by name', async () => {
  let rows = [scout, fresh, { ...scout, id: 'other', name: 'Remote', projectId: 'p2' },
    { ...scout, id: 'primary', name: 'Zana', isPrimaryAssistant: true as const, mainThreadId: 'built-in-home' }];
  route({ list: () => rows, openThread: () => ({ threadId: 't1' }) });
  const cleanupIds = vi.fn();
  const props = { searchQuery: '', activeThreadId: 't1', projectIds: ['p1'], openThread: vi.fn(), registerThreads: vi.fn(() => cleanupIds) };
  const view = render(<BasicBots {...props} />);
  const row = await screen.findByRole('button', { name: 'Scout', exact: true });
  expect(row.getAttribute('aria-current')).toBe('page');
  expect(row.querySelector('.bt-av[data-state="asleep"] svg')).toBeTruthy();
  const status = within(row).getByText('Asleep');
  expect(row.getAttribute('aria-describedby')).toBe(status.id);
  expect(within(screen.getByRole('button', { name: 'Fresh', exact: true })).getByText('Not started')).toBeTruthy();
  rows = [{ ...scout, mainThreadStatus: 'active' }, ...rows.slice(1)];
  state.realtime.at(-1)?.();
  await within(row).findByText('Working');
  expect(row.querySelector('.bt-av[data-state="working"]')).toBeTruthy();
  expect(screen.queryByText('Remote')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Zana', exact: true })).toBeNull();
  expect(props.registerThreads).toHaveBeenCalledWith(['t1']);
  clickAfterEffects(row);
  await waitFor(() => expect(props.openThread).toHaveBeenCalledWith('t1'));
  view.rerender(<BasicBots {...props} searchQuery="  fre " />);
  expect(screen.queryByRole('button', { name: 'Scout', exact: true })).toBeNull();
  expect(screen.getByRole('button', { name: 'Fresh', exact: true })).toBeTruthy();
  rows = [];
  state.realtime.at(-1)?.();
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull());
  expect(cleanupIds).toHaveBeenCalled();
});

it('opens an empty chat on click and lets the user retry a failed open', async () => {
  route({ list: () => { throw Error('offline'); } });
  const props = { searchQuery: '', activeThreadId: null, projectIds: ['p1'], openThread: vi.fn(), registerThreads: vi.fn() };
  render(<BasicBots {...props} />);
  await screen.findByRole('alert');
  route({ list: () => [fresh], openThread: () => { throw Error('Could not open chat'); } });
  clickAfterEffects(screen.getByRole('button', { name: 'Retry' }));
  const row = await screen.findByRole('button', { name: 'Fresh', exact: true });
  clickAfterEffects(row);
  await screen.findByText('Could not open chat');
  expect(props.openThread).not.toHaveBeenCalled();
  route({ openThread: () => ({ threadId: 'new-id' }) });
  clickAfterEffects(row);
  await waitFor(() => expect(props.openThread).toHaveBeenCalledWith('new-id'));
  expect(screen.queryByLabelText('Message Fresh')).toBeNull();
  expect(state.rpc.call.mock.calls.some(([method]) => method === 'send')).toBe(false);
});

it('identifies the built-in Helper in the Basic sidebar', async () => {
  const helper = { ...fresh, id: HELPER_ID, name: 'Zana Helper', isHelper: true };
  route({ list: () => [helper, scout] });
  render(<BasicBots searchQuery="" activeThreadId={null} projectIds={['p1']} openThread={vi.fn()} registerThreads={vi.fn()} />);
  const row = await screen.findByRole('button', { name: 'Zana Helper', exact: true });
  const caption = within(row).getByText('Help using the app');
  expect(row.getAttribute('aria-describedby')?.split(' ')).toContain(caption.id);
  expect(within(screen.getByRole('button', { name: 'Scout', exact: true })).queryByText('Help using the app')).toBeNull();
});

it('follows the most recent bot click when an earlier open finishes late', async () => {
  let finish!: (result: { threadId: string }) => void;
  route({ list: () => [fresh, scout], openThread: ({bot}) => bot === 'fresh'
    ? new Promise(resolve => { finish = resolve; }) : { threadId: 't1' } });
  const openThread = vi.fn();
  render(<BasicBots searchQuery="" activeThreadId={null} projectIds={['p1']} openThread={openThread} registerThreads={vi.fn()} />);
  clickAfterEffects(await screen.findByRole('button', { name: 'Fresh', exact: true }));
  clickAfterEffects(screen.getByRole('button', { name: 'Scout', exact: true }));
  await waitFor(() => expect(openThread).toHaveBeenCalledWith('t1'));
  finish({ threadId: 'old-click' });
  await Promise.resolve();
  expect(openThread).toHaveBeenCalledTimes(1);
});

it('shows all Basic bots with the newest pins first and searches the full list', async () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ ...fresh, id: String(i), name: `Bot ${i}`,
    pinnedAt: i === 6 ? 20 : i === 5 ? 10 : undefined }));
  route({ list: () => [...rows] });
  const props = { searchQuery: '', activeThreadId: null, projectIds: ['p1'], openThread: vi.fn(), registerThreads: vi.fn() };
  const view = render(<BasicBots {...props} />);
  const names = () => Array.from(view.container.querySelectorAll('.bt-basic-row .bt-name'), node => node.textContent);
  await waitFor(() => expect(names()).toEqual(['Bot 6', 'Bot 5', 'Bot 0', 'Bot 1', 'Bot 2', 'Bot 3', 'Bot 4']));
  expect(screen.queryByRole('button', { name: /^Show (more|less|all|fewer)/i })).toBeNull();
  expect(screen.getByRole('button', { name: 'Bot 6', exact: true }).querySelector('.bt-basic-pinned')).toBeTruthy();
  clickAfterEffects(screen.getByRole('button', { name: 'Actions for Bot 6' }));
  expect(within(await screen.findByRole('dialog', { name: 'Actions for Bot 6' })).getByRole('button', { name: 'Unpin bot' })).toBeTruthy();
  clickAfterEffects(screen.getByRole('button', { name: 'Bots', exact: true }));
  clickAfterEffects(screen.getByRole('button', { name: 'Bots', exact: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(names()).toHaveLength(7);
  view.rerender(<BasicBots {...props} searchQuery="Bot 4" />);
  expect(names()).toEqual(['Bot 4']);
  expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  rows.splice(5);
  state.realtime.at(-1)?.();
  view.rerender(<BasicBots {...props} />);
  await waitFor(() => expect(names()).toEqual(['Bot 0', 'Bot 1', 'Bot 2', 'Bot 3', 'Bot 4']));
  expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
});

it('starts compact Bots collapsed, keeps New bot accessible, and reveals search matches', async () => {
  route({ list: () => [scout] });
  const props = { compact: true, searchQuery: '', activeThreadId: null, projectIds: ['p1'], openThread: vi.fn(), registerThreads: vi.fn() };
  const view = render(<BasicBots {...props} />);
  const toggle = await screen.findByRole('button', { name: 'Bots', exact: true });
  const bot = () => screen.queryByRole('button', { name: 'Scout', exact: true });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(screen.getByRole('button', { name: 'New bot' })).toBeTruthy();
  expect(bot()).toBeNull();
  view.rerender(<BasicBots {...props} searchQuery="scout" />);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(bot()).toBeTruthy();
  view.rerender(<BasicBots {...props} />);
  expect(bot()).toBeNull();
  clickAfterEffects(toggle);
  expect(bot()).toBeTruthy();
  clickAfterEffects(toggle);
  expect(bot()).toBeNull();
});

it('reports failed pin updates without opening a chat or changing the pin', async () => {
  route({ list: () => [scout], update: () => { throw Error('Cannot save pin'); }, openThread: () => ({ threadId: 't1' }) });
  const props = { searchQuery: '', activeThreadId: null, projectIds: ['p1'], openThread: vi.fn(), registerThreads: vi.fn() };
  render(<BasicBots {...props} />);
  const actions = await screen.findByRole('button', { name: 'Actions for Scout' });
  const menu = () => screen.getByRole('dialog', { name: 'Actions for Scout' });
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Scout', exact: true }));
  await waitFor(() => expect(document.activeElement).toBe(within(menu()).getByRole('button', { name: 'Open chat' })));
  fireEvent.keyDown(menu(), { key: 'Escape' });
  expect(document.activeElement).toBe(actions);
  expect(actions.getAttribute('aria-expanded')).toBe('false');

  clickAfterEffects(actions);
  clickAfterEffects(within(menu()).getByRole('button', { name: 'Pin bot' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Cannot save pin');
  expect(state.rpc.call).toHaveBeenCalledWith('update', { bot: 'scout', patch: { pinned: true } });
  expect(actions.getAttribute('aria-expanded')).toBe('false');
  expect(props.openThread).not.toHaveBeenCalled();
  clickAfterEffects(actions);
  expect(within(menu()).getByRole('button', { name: 'Pin bot' })).toBeTruthy();
  clickAfterEffects(within(menu()).getByRole('button', { name: 'Open chat' }));
  await waitFor(() => expect(props.openThread).toHaveBeenCalledWith('t1'));
});

it('pins and unpins a bot from its Basic row menu', async () => {
  let pinnedAt: number | undefined;
  route({ list: () => [fresh, { ...scout, pinnedAt }], update: ({ patch }) => {
    pinnedAt = patch.pinned ? 10 : undefined;
  } });
  const openThread = vi.fn();
  render(<BasicBots searchQuery="" activeThreadId="t1" projectIds={['p1']} openThread={openThread} registerThreads={vi.fn()} />);
  const actions = await screen.findByRole('button', { name: 'Actions for Scout' });
  const row = screen.getByRole('button', { name: 'Scout', exact: true });
  const rows = () => screen.getByRole('region', { name: 'Bots' }).querySelectorAll('.bt-basic-row');
  const choose = async (name: string) => {
    clickAfterEffects(actions);
    const menu = await screen.findByRole('dialog', { name: 'Actions for Scout' });
    clickAfterEffects(within(menu).getByRole('button', { name }));
  };
  await choose('Pin bot');
  await waitFor(() => expect(rows()[0]).toBe(row));
  expect(row.querySelector('.bt-basic-pinned')).toBeTruthy();
  await choose('Unpin bot');
  await waitFor(() => expect(rows()[1]).toBe(row));
  expect(row.querySelector('.bt-basic-pinned')).toBeNull();
  expect(row.getAttribute('aria-current')).toBe('page');
  expect(openThread).not.toHaveBeenCalled();
});


it('creates the first bot from the Basic header within the current project', async () => {
  let bots: typeof fresh[] = [];
  route({ list: () => bots, openThread: () => ({ threadId: 'guide-thread' }), create: ({ name }) => {
    const bot = { ...fresh, id: 'new-bot', name };
    bots = [bot];
    return bot;
  } });
  const props = { searchQuery: '', activeThreadId: null, projectIds: ['p1'], openThread: vi.fn(), registerThreads: vi.fn() };
  render(<BasicBots {...props} />);
  const add = await screen.findByRole('button', { name: /New bot/ });
  clickAfterEffects(add);
  const first = screen.getByRole('dialog', { name: 'New bot' });
  fireEvent(first, new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
  clickAfterEffects(add);
  clickAfterEffects(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  clickAfterEffects(add);
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Guide' } });
  clickAfterEffects(screen.getByRole('button', { name: 'Create bot' }));
  await waitFor(() => expect(props.openThread).toHaveBeenCalledWith('guide-thread'));
  expect(state.rpc.call).toHaveBeenCalledWith('create', expect.objectContaining({ name: 'Guide', projectId: 'p1' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('renders the rail avatar from the thread’s bot and updates it on profile edits or deletion', async () => {
  let bot: typeof scout | null = scout;
  route({ threadBot: () => bot });
  const { container } = render(<BotThreadIcon threadId="t1" size={20} fallback="Provider" />);
  expect(container.textContent).toBe('');
  const fill = () => container.querySelector<SVGGElement>('.bt-body > g')?.style.fill;
  await waitFor(() => expect(fill()).toBe('#10b981'));
  expect(container.querySelector('svg')?.getAttribute('width')).toBe('20');
  expect(state.rpc.call).toHaveBeenCalledWith('threadBot', { threadId: 't1', profile: false });
  bot = { ...scout, color: '#abcdef' };
  state.realtime.at(-1)!({ botId: 'scout' });
  await waitFor(() => expect(fill()).toBe('#abcdef'));
  bot = null;
  state.realtime.at(-1)!({ botId: 'scout' });
  await screen.findByText('Provider');
});

it('falls back to the provider icon if identity resolution fails', async () => {
  route({ threadBot: () => { throw Error('Offline'); } });
  render(<BotThreadIcon threadId="missing" size={20} fallback="Provider" />);
  await screen.findByText('Provider');
});

it('opens only the fixed Workspace route from Home and drops recovery when switching threads', async () => {
  const openPanel = vi.fn();
  route({ threadBot: ({ threadId }) => threadId === 't1' ? { ...scout, gmailConnection: {
    routineId: 'digest', state: 'reconnect', url: 'https://invalid.example'
  } } : fresh });
  const view = render(<BotThreadTitle threadId="t1" title="Home" openPanel={openPanel} />);
  const recovery = await screen.findByRole('button', { name: 'Reconnect Gmail' });
  expect(state.links.open).not.toHaveBeenCalled();
  clickAfterEffects(recovery);
  expect(state.links.open).toHaveBeenCalledExactlyOnceWith('zana-dev://plugin/enterprise-integrations/google-workspace');
  expect(openPanel).not.toHaveBeenCalled();
  state.links.open.mockRejectedValueOnce(new Error('unavailable'));
  clickAfterEffects(recovery);
  await screen.findByText(/Open Google Workspace in your connector plugin/);
  view.rerender(<BotThreadTitle threadId="t2" title="Other" openPanel={openPanel} />);
  expect(screen.queryByText('Reconnect Gmail')).toBeNull();
  await screen.findByText('Fresh');
});

it.each(['unavailable', 'no links', 'reconnect'])('handles Gmail setup in the affected routine only (%s)', async mode => {
  if (mode === 'no links') state.links.base.mockReturnValue(null);
  route({ threadBot: () => ({ ...scout, gmailConnection: {
    routineId: 'digest', state: mode === 'unavailable' ? 'unavailable' : 'reconnect'
  } }) });
  render(<BotThreadProfile threadId="t1" pluginId="bots" params={null} />);
  const row = within(await screen.findByRole('group', { name: 'Digest' }));
  expect(screen.queryByText(/Internal Connectors/)).toBeNull();
  if (mode === 'reconnect') {
    state.links.open.mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    clickAfterEffects(row.getByRole('button', { name: 'Reconnect Gmail' }));
    await row.findByText(/Open Google Workspace in your connector plugin/);
  } else {
    expect(screen.queryByText('Reconnect Gmail')).toBeNull();
    row.getByText(mode === 'unavailable' ? /compatible Google Workspace connector/ : /Open Google Workspace/);
    expect(state.links.open).not.toHaveBeenCalled();
  }
});

it('uses the current bot identity in the thread heading and falls back when the bot is gone', async () => {
  let bot: typeof scout | null = scout;
  route({ threadBot: ({ threadId }) => threadId === 't1' ? bot : null });
  const openPanel = vi.fn();
  render(<BotThreadTitle threadId="t1" title="Old chat title" openPanel={openPanel} />);
  expect(screen.queryByText('Old chat title')).toBeNull();
  clickAfterEffects(await screen.findByRole('button', { name: 'Open Scout profile' }));
  expect(openPanel).toHaveBeenCalledOnce();
  bot = null;
  state.realtime.at(-1)!({ botId: 'unrelated' });
  expect(state.rpc.call).toHaveBeenCalledTimes(1);
  state.realtime.at(-1)!({ botId: 'scout' });
  await screen.findByText('Old chat title');
  expect(screen.queryByRole('button')).toBeNull();
});

it('keeps the thread title accessible when its bot identity cannot be read', async () => {
  route({ threadBot: () => { throw Error('Offline'); } });
  render(<BotThreadTitle threadId="t1" title="Stored title" openPanel={vi.fn()} />);
  await screen.findByText('Stored title');
});

it('opens a fresh editable Library draft each time a reply is saved to memory', async () => {
  const action = (state.registered as import('@zana-ai/zcc-plugin-sdk/app').PluginMessageActionRegistration[])
    .find(row => row.id === 'save-reply-memory')!;
  expect(action.scope).toBe('owned-replies');
  const openPanel = vi.fn<Parameters<typeof action.run>[0]['openPanel']>(() => true);
  const text = 'Bring the updated notes.';
  const context = {
    threadId: 't1', message: { id: 'm1', threadId: 't1', role: 'assistant' as const, text, sourceSeqEnd: 7 }, openPanel
  };
  action.run(context);
  action.run(context);
  const [first, second] = openPanel.mock.calls.map(([options]) => options);
  expect(first).toMatchObject({ actionId: 'profile', title: 'Save to memory', params: { kind: 'memory', details: text, sourceSeq: 7 } });
  expect(first.params).not.toEqual(second.params);

  route({ threadBot: () => scout });
  const props = { threadId: 't1', pluginId: 'bots' };
  const view = render(<BotThreadProfile {...props} params={first.params ?? null} />);
  const editor = await screen.findByRole('textbox', { name: 'Details' }) as HTMLTextAreaElement;
  expect(editor.value).toBe(text);
  expect(screen.getByRole('tab', { name: 'Library' }).getAttribute('aria-selected')).toBe('true');
  clickAfterEffects(screen.getByRole('button', { name: 'Cancel', exact: true }));
  clickAfterEffects(screen.getByRole('tab', { name: 'Overview' }));
  clickAfterEffects(screen.getByRole('tab', { name: 'Library' }));
  expect(screen.queryByRole('textbox', { name: 'Details' })).toBeNull();
  view.rerender(<BotThreadProfile {...props} params={{ kind: 'memory', details: '  ', sourceSeq: 9 }} />);
  expect((await screen.findByRole('tab', { name: 'Overview' })).getAttribute('aria-selected')).toBe('true');
});

it('recovers a failed profile lookup and never shows another thread’s profile', async () => {
  let unavailable = true;
  route({ threadBot: ({ threadId }) => {
    if (unavailable) throw Error('Offline');
    return threadId === 't1' ? scout : null;
  } });
  const props = { threadId: 't1', pluginId: 'bots', params: null };
  const view = render(<BotThreadProfile {...props} />);
  const retry = await screen.findByRole('button', { name: 'Retry' });
  unavailable = false;
  clickAfterEffects(retry);
  await screen.findByRole('heading', { name: 'Scout' });
  expect(screen.getByText('Terse', { selector: '.bt-personality' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Chat', exact: true })).toBeNull();
  clickAfterEffects(screen.getByRole('tab', { name: 'Settings' }));
  expect(screen.getByLabelText('Name', { exact: true })).toBeTruthy();
  view.rerender(<BotThreadProfile {...props} threadId="other" />);
  expect(screen.queryByRole('heading', { name: 'Scout' })).toBeNull();
  await screen.findByText('This conversation no longer belongs to a bot.');
});

it('keeps the exact one-time instant when changing a name during a repeated local hour', async () => {
  vi.stubEnv('TZ', 'Europe/Zurich');
  try {
    const runAt = Date.parse('2027-10-31T01:30:00Z');
    const bot = { ...scout, routines: [{ ...scout.routines[0], name: 'Digest', cron: '', runAt }] };
    route({ list: () => [bot], updateRoutine: () => bot });
    render(<BotsPanel />);
    const group = await screen.findByRole('group', { name: 'Digest' });
    clickAfterEffects(within(group).getByRole('button', { name: 'More actions for Digest' }));
    clickAfterEffects(within(group).getByText('Edit routine'));
    const form = within(screen.getByRole('form', { name: 'Edit routine' }));
    expect((form.getByLabelText(/Date and time/) as HTMLInputElement).value).toBe('2027-10-31T02:30');
    fireEvent.change(form.getByLabelText('Name'), { target: {value: 'Agenda'} });
    clickAfterEffects(form.getByRole('button', {name: 'Save routine'}));
    await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('updateRoutine', { bot: 'scout', routineId: 'digest',
      patch: expect.objectContaining({ name: 'Agenda', runAt: '2027-10-31T01:30:00.000Z' }) }));
  } finally { vi.unstubAllEnvs(); }
});

it('converts an existing AI prompt to a ten-minute price check in place', async () => {
  route({ list: () => [scout], updateRoutine: () => scout });
  render(<BotsPanel />);
  const group = await screen.findByRole('group', { name: 'Digest' });
  clickAfterEffects(within(group).getByRole('button', { name: 'More actions for Digest' }));
  clickAfterEffects(within(group).getByText('Edit routine'));
  const form = within(screen.getByRole('form', { name: 'Edit routine' }));
  clickAfterEffects(form.getByRole('button', { name: 'Action' }));
  clickAfterEffects(await screen.findByRole('option', { name: 'Price check' }));
  clickAfterEffects(form.getByRole('button', { name: 'When' }));
  clickAfterEffects(await screen.findByRole('option', { name: 'Every 10 minutes' }));
  expect(form.getByText(/Posts directly to main chat/)).toBeTruthy();
  fireEvent.change(form.getByLabelText('Asset'), { target: { value: 'ETH' } });
  fireEvent.change(form.getByLabelText('Quote currencies'), { target: { value: 'USD, EUR' } });
  clickAfterEffects(form.getByRole('button', { name: 'Save routine' }));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('updateRoutine', { bot: 'scout', routineId: 'digest', patch: {
    name: 'Digest', kind: 'price', cron: '*/10 * * * *', asset: 'ETH', currencies: ['USD', 'EUR']
  } }));
});

it('opens Helper and custom bot conversations through the same Chat action', async () => {
  const helper = { ...fresh, id: HELPER_ID, name: 'Zana Helper', isHelper: true };
  const open = vi.fn(({ bot }) => ({ threadId: bot === HELPER_ID ? 'helper-thread' : 'custom-thread' }));
  route({ list: () => [helper, fresh], openThread: open });
  render(<BotsPanel />);

  await screen.findByRole('tablist', { name: 'Zana Helper sections' });
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Overview', 'Library', 'Vault', 'Settings']);
  clickAfterEffects(screen.getByRole('button', { name: 'Chat', exact: true }));
  await waitFor(() => expect(state.navigate.openPanelAgent).toHaveBeenCalledWith({ threadId: 'helper-thread', title: 'Zana Helper' }));
  clickAfterEffects(screen.getByRole('button', { name: /Fresh Not started/ }));
  clickAfterEffects(screen.getByRole('button', { name: 'Chat', exact: true }));
  await waitFor(() => expect(state.navigate.openPanelAgent).toHaveBeenCalledWith({ threadId: 'custom-thread', title: 'Fresh' }));
  expect(open.mock.calls).toEqual([[{ bot: HELPER_ID }], [{ bot: 'fresh' }]]);
});

it('keeps the offline guides in the standard Library', async () => {
  route({
    list: () => [{ ...fresh, id: HELPER_ID, name: 'Zana Helper', isHelper: true }],
    helperGuides: () => helpCatalog.entries
  });
  render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('tab', { name: 'Library' }));
  clickAfterEffects(screen.getByText('Browse Zana guides', { exact: true }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search guides' }), { target: { value: 'choose a bot provider' } });
  expect(await screen.findByText('Bots · Choose a bot provider')).toBeTruthy();
});

it('recovers after a guide load fails and keeps loaded guides when a refresh fails', async () => {
  const guide = helpCatalog.entries.find(entry => entry.title === 'Choose a bot provider')!;
  const older = Promise.withResolvers<unknown>();
  const guides = vi.fn()
    .mockRejectedValueOnce(new Error('Initial load failed'))
    .mockResolvedValueOnce([guide])
    .mockReturnValueOnce(older.promise)
    .mockRejectedValueOnce(new Error('Refresh failed'));
  route({
    list: () => [{ ...fresh, id: HELPER_ID, name: 'Zana Helper', isHelper: true }],
    helperGuides: guides
  });
  render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('tab', { name: 'Library' }));
  clickAfterEffects(screen.getByText('Browse Zana guides', { exact: true }));
  expect(await screen.findByText('Couldn’t load guides.')).toBeTruthy();

  await act(async () => state.guideRefresh?.());
  expect(screen.getByText('Bots · Choose a bot provider')).toBeTruthy();
  expect(screen.queryByText('Couldn’t load guides.')).toBeNull();
  const search = screen.getByRole('searchbox', { name: 'Search guides' });
  fireEvent.change(search, { target: { value: 'no matching guide title' } });
  expect(screen.getByText('No matching guides.')).toBeTruthy();
  fireEvent.change(search, { target: { value: '' } });

  await act(async () => state.guideRefresh?.());
  await act(async () => state.guideRefresh?.());
  await act(async () => older.reject(new Error('Outdated refresh failed')));
  expect(guides).toHaveBeenCalledTimes(4);
  expect(screen.getByText('Bots · Choose a bot provider')).toBeTruthy();
  expect(screen.queryByText('Couldn’t load guides.')).toBeNull();
});

it('shows a correction and its main-branch link in an open Library', async () => {
  const initial = Promise.withResolvers<unknown>();
  const correctedUrl = 'https://github.com/salesforce/zana/blob/main/docs/slack-user-guide.md#corrected';
  const guides = vi.fn()
    .mockReturnValueOnce(initial.promise)
    .mockResolvedValue([{ id: 'corrected', guide: 'Slack', title: 'Corrected guide', text: 'Updated steps.', url: correctedUrl }]);
  route({
    list: () => [{ ...fresh, id: HELPER_ID, name: 'Zana Helper', isHelper: true }],
    helperGuides: guides
  });
  render(<BotsPanel />);
  clickAfterEffects(await screen.findByRole('tab', { name: 'Library' }));
  clickAfterEffects(screen.getByText('Browse Zana guides', { exact: true }));
  await waitFor(() => expect(guides).toHaveBeenCalledOnce());
  await act(async () => state.guideRefresh?.());
  clickAfterEffects(await screen.findByText('Slack · Corrected guide', { exact: true }));
  expect(screen.getByRole('link', { name: 'Read Corrected guide' }).getAttribute('href')).toBe(correctedUrl);
  expect(screen.getByText('Zana guides are available offline.')).toBeTruthy();

  // A first RPC that returns after the update must not overwrite it.
  await act(async () => initial.resolve([]));
  expect(screen.getByText('Updated steps.')).toBeTruthy();
});

it('updates only the changed bot, removes deleted bots, and refreshes the roster for a new id', async () => {
  const list = vi.fn((args?: { botId?: string }) => args?.botId
    ? args.botId === 'fresh' ? [] : [{ ...scout, name: 'Renamed' }]
    : [scout, fresh]);
  route({ list });
  render(<AdvancedBots activeThreadId={null} openThread={vi.fn()} panelLink={null} />);
  await screen.findByRole('button', { name: /Scout Idle/ });
  await act(async () => { state.realtime.at(-1)!({ botId: 'scout', generation: 'worker', revision: 1 }); });
  expect(list).toHaveBeenLastCalledWith({ botId: 'scout' });
  expect(screen.getByRole('button', { name: /Renamed Idle/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /Fresh Not started/ })).toBeTruthy();
  await act(async () => { state.realtime.at(-1)!({ botId: 'fresh', generation: 'worker', revision: 2 }); });
  expect(screen.queryByRole('button', { name: /Fresh Not started/ })).toBeNull();
  await act(async () => { state.realtime.at(-1)!({ botId: 'new', generation: 'worker', revision: 3 }); });
  expect(list).toHaveBeenLastCalledWith(undefined);
  expect(screen.getByRole('button', { name: /Fresh Not started/ })).toBeTruthy();
});

it('uses a full list after overlapping bot signals and ignores the superseded partial result', async () => {
  const delayed = Promise.withResolvers<unknown>();
  const list = vi.fn().mockResolvedValueOnce([scout, fresh]).mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce([{ ...scout, name: 'Newest' }]);
  route({ list });
  render(<AdvancedBots activeThreadId={null} openThread={vi.fn()} panelLink={null} />);
  await screen.findByRole('button', { name: /Scout Idle/ });
  await act(async () => { state.realtime.at(-1)!({ botId: 'scout', generation: 'worker', revision: 1 }); state.realtime.at(-1)!({ botId: 'fresh', generation: 'worker', revision: 2 }); });
  expect(list.mock.calls).toEqual([[undefined], [{ botId: 'scout' }], [undefined]]);
  await act(async () => delayed.resolve([scout]));
  expect(screen.getByRole('button', { name: /Newest Idle/ })).toBeTruthy();
});

it('repairs a missed deletion after a signal gap and refreshes on worker replacement or old hosts', async () => {
  const list = vi.fn().mockResolvedValueOnce([scout, fresh]).mockResolvedValue([scout]);
  route({ list });
  render(<AdvancedBots activeThreadId={null} openThread={vi.fn()} panelLink={null} />);
  await screen.findByRole('button', { name: /Scout Idle/ });
  const signal = async (change: object) => act(async () => { state.realtime.at(-1)!({ botId: 'scout', ...change }); });
  await signal({ generation: 'worker', revision: 1 });
  expect(list).toHaveBeenLastCalledWith({ botId: 'scout' });
  expect(screen.getByRole('button', { name: /Fresh Not started/ })).toBeTruthy();
  await signal({ generation: 'worker', revision: 3 });
  expect(list).toHaveBeenLastCalledWith(undefined);
  expect(screen.queryByRole('button', { name: /Fresh Not started/ })).toBeNull();
  await signal({ generation: 'another', revision: 4 });
  expect(list).toHaveBeenLastCalledWith(undefined);
  await signal({});
  expect(list).toHaveBeenLastCalledWith(undefined);
  expect(list).toHaveBeenCalledTimes(5);
});
