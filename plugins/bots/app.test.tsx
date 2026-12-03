// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import type { NewThreadComposerProps } from '@zana-ai/zcc-plugin-sdk/app';

const state = vi.hoisted(() => ({
  rpc: { call: vi.fn() },
  navigate: { toThread: vi.fn(), toPluginPanel: vi.fn(), setPanelScope: vi.fn(), openPanelAgent: vi.fn((_options: unknown) => true) as ReturnType<typeof vi.fn> | undefined },
  newThreadComposer: vi.fn<(props: NewThreadComposerProps) => void>(),
  realtime: [] as Array<(payload?: unknown) => void>,
  guideRefresh: undefined as (() => void) | undefined,
  activeSubscriptions: new Set<(payload?: unknown) => void>(),
  registered: [] as unknown[]
}));

vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({
  definePluginApp: (setup: (app: unknown) => void) =>
    setup({ slots: { settingsSection: (row: unknown) => state.registered.push(row), navPanel: (row: unknown) => state.registered.push(row), threadPanelAction: (row: unknown) => state.registered.push(row), experimental_agentsBoardThreadToggle: (row: unknown) => state.registered.push(row) } }),
  callPluginRpc: (...args: unknown[]) => memoryRpc(...args),
  useRpc: () => state.rpc,
  experimental_NewThreadComposer: (props: NewThreadComposerProps) => {
    state.newThreadComposer(props);
    return null;
  },
  Markdown: ({ content, editor, className }: import('@zana-ai/zcc-plugin-sdk/app').MarkdownProps) => editor
    ? <textarea aria-label={editor.label} value={content} disabled={editor.disabled} onChange={event => editor.onChange(event.target.value)} />
    : <div className={className}>{content}</div>,
  useZccNavigate: () => state.navigate,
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
      jobs: () => [], topics: () => [], nextRuns: () => ({digest: 1795509000000}),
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
  state.realtime.length = 0;
  state.guideRefresh = undefined;
  state.newThreadComposer.mockClear();
  state.navigate.openPanelAgent = vi.fn(() => true);
});
afterEach(() => { cleanup(); state.rpc.call.mockReset(); state.navigate.toThread.mockReset(); state.navigate.toPluginPanel.mockReset(); state.navigate.setPanelScope.mockReset(); });

it('registers the Bots nav panel', () => {
  expect(state.registered).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'bots', title: 'Bots', icon: 'Bot', experimental_basicSidebarPathPrefix: 'channel', experimental_sidebarSection: AdvancedBots, experimental_activityPanel: BotActivityPanel }),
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
  fireEvent.click(screen.getByRole('button', { name: /Scout Review documents Working/ }));
  expect(state.navigate.toThread).toHaveBeenCalledWith('job');
  fireEvent.click(screen.getByRole('button', { name: /Morning digest Scout · Failed/ }));
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', { subPath: 'scout' });
  fireEvent.click(screen.getByRole('button', { name: /View all bots/ }));
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', undefined);
  expect(onNavigate).toHaveBeenCalledTimes(3);
  state.realtime.at(-1)?.();
  expect(await screen.findByText('Bot activity is unavailable.')).toBeTruthy();
  await waitFor(() => expect(onWorkingCountChange).toHaveBeenLastCalledWith(0));
  state.realtime.at(-1)?.();
  expect(await screen.findByText('No recent bot activity.')).toBeTruthy();
});

it('filters the full Advanced sidebar roster and opens the matching channel', async () => {
  const bots = Array.from({ length: 12 }, (_, index) => ({ ...scout, id: `bot-${index}`, name: `Bot ${index + 1}`,
    mainThreadId: `thread-${index}`, pinnedAt: index === 11 ? 10 : undefined }));
  route({ list: () => bots, openThread: () => ({ threadId: 'thread-4' }) });
  const openThread = vi.fn();
  render(<AdvancedBots activeThreadId="thread-11" openThread={openThread} panelLink={<a href="/plugins/bots/bots">Open Bots panel</a>} />);
  const section = within(screen.getByRole('region', { name: 'Bots' }));
  const pinned = await section.findByRole('button', { name: 'Open Bot 12' });
  expect(pinned.getAttribute('aria-current')).toBe('true');
  expect(pinned.querySelector('.bt-av svg')?.getAttribute('width')).toBe('20');
  expect(pinned.querySelector('.bt-av .bt-look > .bt-blink')).not.toBeNull();
  expect(pinned.querySelector('.bt-av.is-live')).toBeNull();
  expect(document.getElementById(pinned.getAttribute('aria-describedby')!)?.textContent).toBe('Asleep');
  expect(section.getByRole('button', { name: 'Unpin Bot 12' }).getAttribute('aria-pressed')).toBe('true');
  const organize = section.getByRole('button', { name: 'Organize bots' });
  fireEvent.click(organize);
  const menu = section.getByRole('dialog', { name: 'Organize bots' });
  expect(within(menu).getByRole('link', { name: 'Open Bots panel' }).getAttribute('href')).toBe('/plugins/bots/bots');
  fireEvent.keyDown(menu, { key: 'Escape' });
  expect(section.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(organize);
  const botRows = () => section.getAllByRole('button', { name: /^Open Bot \d+$/ });
  expect(botRows()).toHaveLength(12);
  const filter = section.getByRole('textbox', { name: 'Filter bots' });
  fireEvent.change(filter, { target: { value: ' bot 5 ' } });
  const match = section.getByRole('button', { name: 'Open Bot 5' });
  expect(botRows()).toEqual([match]);
  fireEvent.click(match);
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', { subPath: 'channel/bot-4' });
  expect(openThread).not.toHaveBeenCalled();
  fireEvent.change(filter, { target: { value: 'missing' } });
  expect(section.getByRole('status').textContent).toContain('missing');
  fireEvent.click(section.getByRole('button', { name: 'Clear filter' }));
  expect(botRows()).toHaveLength(12);
  expect(document.activeElement).toBe(filter);
  fireEvent.change(filter, { target: { value: 'Bot 1' } });
  fireEvent.keyDown(filter, { key: 'Escape' });
  expect(botRows()).toHaveLength(12);
  const heading = section.getByRole('button', { name: 'Bots', exact: true });
  fireEvent.click(heading);
  expect(heading.getAttribute('aria-expanded')).toBe('false');
  expect(section.queryByRole('textbox', { name: 'Filter bots' })).toBeNull();
  expect(section.queryByRole('button', { name: 'Open Bot 12' })).toBeNull();
  fireEvent.click(heading);
  expect(botRows()).toHaveLength(12);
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
  await section.findByRole('button', { name: 'Open Fresh' });
  const option = (name: string) => {
    fireEvent.click(section.getByRole('button', { name: 'Organize bots' }));
    fireEvent.click(within(section.getByRole('dialog', { name: 'Organize bots' })).getByRole('button', { name }));
  };
  option('Pinned only');
  expect(section.queryByRole('button', { name: 'Open Fresh' })).toBeNull();
  expect(section.getByRole('button', { name: 'Open Scout' })).toBeTruthy();
  option('All bots');
  option('Alphabetical');
  expect(section.getAllByRole('button', { name: /^Open (Scout|Fresh)$/ })[0].textContent).toBe('Scout');
  rows = [{ ...fresh, id: 'added', name: 'Analyst' }, ...rows];
  fireEvent.click(section.getByRole('button', { name: 'Reload bot list' }));
  await section.findByRole('button', { name: 'Open Analyst' });
  const add = section.getByRole('button', { name: 'New bot' });
  add.focus();
  fireEvent.click(add);
  fireEvent.click(within(section.getByRole('dialog', { name: 'New bot' })).getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(add);
  fireEvent.click(add);
  const form = within(section.getByRole('dialog', { name: 'New bot' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Name' }), { target: { value: 'New analyst' } });
  fireEvent.click(form.getByRole('button', { name: 'Create bot' }));
  await section.findByRole('button', { name: 'Open New analyst' });
  expect(openThread).not.toHaveBeenCalled();
});

it('opens the bot row menu, pins the bot and opens its channel or profile', async () => {
  let pinnedAt: number | undefined;
  const openThread = vi.fn();
  route({ list: () => [scout, { ...fresh, pinnedAt }], openThread: () => ({ threadId: 'fresh-thread' }), update: ({ patch }) => {
    pinnedAt = patch.pinned ? 10 : undefined;
  } });
  render(<AdvancedBots activeThreadId={null} openThread={openThread} panelLink={null} />);
  const row = await screen.findByRole('button', { name: 'Open Fresh' });
  const actions = screen.getByRole('button', { name: 'Actions for Fresh' });
  const menu = () => screen.getByRole('dialog', { name: 'Actions for Fresh' });
  const choose = (name: string) => fireEvent.click(within(menu()).getByRole('button', { name }));

  fireEvent.contextMenu(row);
  expect(document.activeElement).toBe(within(menu()).getByRole('button', { name: 'Open channel' }));
  fireEvent.keyDown(menu(), { key: 'Escape' });
  expect(document.activeElement).toBe(actions);
  fireEvent.click(actions);
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Bots', exact: true }));
  expect(screen.queryByRole('dialog', { name: 'Actions for Fresh' })).toBeNull();

  const pin = screen.getByRole('button', { name: 'Pin Fresh' });
  pin.focus();
  fireEvent.click(pin);
  const unpin = await screen.findByRole('button', { name: 'Unpin Fresh' });
  expect(document.activeElement).toBe(unpin);
  const botRows = () => screen.getAllByRole('button', { name: /^Open (Scout|Fresh)$/ });
  expect(botRows()[0]).toBe(row);
  expect(state.rpc.call).toHaveBeenCalledWith('update', { bot: 'fresh', patch: { pinned: true } });
  fireEvent.click(actions);
  choose('Unpin bot');
  await waitFor(() => expect(botRows()[1]).toBe(row));

  fireEvent.click(actions);
  choose('Open bot profile');
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', { subPath: 'fresh' });
  expect(openThread).not.toHaveBeenCalled();
  fireEvent.click(actions);
  choose('Open channel');
  expect(state.navigate.toPluginPanel).toHaveBeenLastCalledWith('bots', { subPath: 'channel/fresh' });
  expect(openThread).not.toHaveBeenCalled();
});

it('uses view pins and their order without overwriting global bot pins', async () => {
  const analyst = { ...fresh, id: 'analyst', instanceId: 'analyst-instance', name: 'Analyst' };
  route({ list: () => [{ ...scout, pinnedAt: 10, updatedAt: 100 }, { ...fresh, updatedAt: 5 }, analyst] });
  const props = { activeThreadId: null, openThread: vi.fn(), panelLink: null };
  const viewBotPins = { ids: ['fresh:0', 'analyst:analyst-instance', 'scout:obsolete'], toggle: vi.fn(), edit: vi.fn() };
  render(<AdvancedBots {...props} viewBotPins={viewBotPins} />);
  const section = within(screen.getByRole('region', { name: 'Bots' }));
  await section.findByRole('button', { name: 'Open Scout' });
  const botNames = () => section.getAllByRole('button', { name: /^Open (Analyst|Fresh|Scout)$/ }).map(row => row.textContent);
  const option = (name: string) => {
    fireEvent.click(section.getByRole('button', { name: 'Organize bots' }));
    fireEvent.click(within(section.getByRole('dialog', { name: 'Organize bots' })).getByRole('button', { name }));
  };
  expect(botNames()).toEqual(['Fresh', 'Analyst', 'Scout']);
  option('Alphabetical');
  expect(botNames()).toEqual(['Analyst', 'Fresh', 'Scout']);
  option('Recently updated');
  expect(botNames()).toEqual(['Fresh', 'Analyst', 'Scout']);
  fireEvent.click(section.getByRole('button', { name: 'Pin Scout' }));
  fireEvent.click(section.getByRole('button', { name: 'Unpin Fresh' }));
  expect(viewBotPins.toggle.mock.calls).toEqual([['scout:0'], ['fresh:0']]);
  expect(state.rpc.call.mock.calls.every(([method]) => method === 'list')).toBe(true);
  option('Edit view pins');
  expect(viewBotPins.edit).toHaveBeenCalledOnce();
});

it.each(['Basic', 'Advanced'])('keeps focus in the %s bot list when an unpinned row disappears', async mode => {
  let pinnedAt: number | undefined = 10;
  let completeUpdate!: () => void;
  const pending = new Promise<void>(resolve => { completeUpdate = resolve; });
  route({ list: () => [{ ...scout, pinnedAt }], update: () => {
    pinnedAt = undefined;
    return pending;
  } });
  const props = { activeThreadId: null, openThread: vi.fn() };
  const basic = mode === 'Basic';
  render(basic
    ? <BasicBots {...props} searchQuery="" projectIds={['p1']} registerThreads={vi.fn()} />
    : <AdvancedBots {...props} panelLink={null} />);
  const star = await screen.findByRole('button', { name: 'Unpin Scout' });
  fireEvent.click(screen.getByRole('button', { name: 'Organize bots' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pinned only' }));
  star.focus();
  fireEvent.click(star);
  state.realtime.at(-1)?.();
  await screen.findByText('No pinned bots.');
  completeUpdate();
  const target = basic ? screen.getByRole('button', { name: 'Bots', exact: true }) : screen.getByRole('textbox', { name: 'Filter bots' });
  await waitFor(() => expect(document.activeElement).toBe(target));
});

it('shows a pin failure by the bot row and selects the profile named by the panel route', async () => {
  route({ list: () => [scout, fresh], update: () => { throw new Error('Could not pin bot'); } });
  const rail = render(<AdvancedBots activeThreadId={null} openThread={vi.fn()} panelLink={null} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Pin Fresh' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Could not pin bot');
  rail.unmount();

  const panel = render(<BotsPanel subPath="fresh" />);
  expect(await screen.findByRole('heading', { name: 'Fresh' })).toBeTruthy();
  panel.rerender(<BotsPanel subPath="scout" />);
  expect(await screen.findByRole('heading', { name: 'Scout' })).toBeTruthy();
});

it('recovers from an Advanced sidebar list failure and opens the channel', async () => {
  let retry = false;
  route({ list: () => { if (!retry) throw new Error('offline'); return [fresh]; } });
  const openThread = vi.fn();
  render(<AdvancedBots activeThreadId={null} openThread={openThread} panelLink={null} />);
  await screen.findByRole('alert');
  retry = true;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open Fresh' }));
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', { subPath: 'channel/fresh' });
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
  fireEvent.click(screen.getByRole('radio', { name: 'Purple' }));
  fireEvent.click(screen.getByText('Create bot'));
  await screen.findByRole('heading', { name: 'Ada' });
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
  fireEvent.click(templates);
  fireEvent.click(screen.getByRole('option', { name: 'Meeting Prep' }));
  fireEvent.click(templates);
  fireEvent.click(screen.getByRole('option', { name: 'Custom bot' }));
  expect((screen.getByPlaceholderText('Release Scout') as HTMLInputElement).value).toBe('');
  fireEvent.keyDown(templates, { key: 'ArrowDown' });
  const search = screen.getByRole('textbox', { name: 'Search templates' });
  fireEvent.change(search, { target: { value: 'triage' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect((screen.getByPlaceholderText('Release Scout') as HTMLInputElement).value).toBe('Case Triage');
  fireEvent.click(screen.getByRole('button',{name:'Create bot'}));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('create', expect.objectContaining({templateKey:'case-triage', name:'Case Triage'})));
  fireEvent.click(await screen.findByRole('tab',{name:'Settings'}));
  fireEvent.click(await screen.findByRole('checkbox',{name:'Opportunity'}));
  fireEvent.click(screen.getByRole('button',{name:'Save', exact:true}));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('update', {bot:'triage', patch:{recordKinds:['salesforce/Opportunity']}}));
});

it('reports create and list errors', async () => {
  route({ list: () => [], create: () => { throw new Error('name taken'); } });
  render(<BotsPanel />);
  fireEvent.change(await screen.findByPlaceholderText('Release Scout'), { target: { value: 'X' } });
  fireEvent.click(screen.getByText('Create bot'));
  expect((await screen.findByRole('alert')).textContent).toBe('name taken');
  cleanup();
  route({ list: () => { throw 'offline'; } });
  render(<BotsPanel />);
  expect((await screen.findAllByRole('alert'))[0]!.textContent).toBe('offline');
});

it('loads the roster when a plugin update held the first list request', async () => {
  let updating = true;
  route({ list: () => {
    if (updating) { updating = false; throw new Error('Plugin update in progress; retry when it completes'); }
    return [scout];
  } });
  render(<AdvancedBots activeThreadId={null} openThread={vi.fn()} panelLink={null} />);
  await screen.findByRole('button', { name: 'Open Scout' });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('lets a user personalize a starter role before creating the bot', async () => {
  route({ list: () => [], create: () => ({ id: 'assistant' }) });
  render(<BotsPanel />);
  const templates = await screen.findByRole('button', { name: 'Start from template' });
  fireEvent.click(templates);
  fireEvent.click(screen.getByRole('option', { name: 'Personal assistant' }));
  const name = screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement;
  expect(name.value).toBe('Personal assistant');
  fireEvent.change(name, { target: { value: 'My assistant' } });
  fireEvent.click(templates);
  fireEvent.click(screen.getByRole('option', { name: 'Meeting brief' }));
  expect(name.value).toBe('My assistant');
  const role = screen.getByRole('textbox', { name: 'Personality and role' }) as HTMLTextAreaElement;
  expect(role.value).toContain('meeting I select');
  fireEvent.change(role, { target: { value: 'Use my agenda and draft a brief.' } });
  fireEvent.click(screen.getByText('Create bot'));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('create', expect.objectContaining({ name: 'My assistant', personality: 'Use my agenda and draft a brief.' })));
});

it('opens channels from both existing and fresh bot profiles', async () => {
  route({ list: () => [scout, fresh] });
  render(<BotsPanel />);
  fireEvent.click(await screen.findByRole('button', { name: 'Open channel' }));
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', { subPath: 'channel/scout' });
  expect(state.navigate.openPanelAgent).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox', { name: 'Personality and role' })).toBeNull();
  expect(screen.getAllByText('Asleep').length).toBeGreaterThan(0);
  expect(screen.getByText('Full access in Home')).toBeTruthy();
  expect(screen.queryByLabelText(/^Message /)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /^Fresh/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open channel' }));
  expect(state.navigate.toPluginPanel).toHaveBeenLastCalledWith('bots', { subPath: 'channel/fresh' });
});

const routinePost = { id: 'routine', text: '**Release scan**\nWindows is pending.', author: 'bot', source: 'routine', createdAt: 2 };
const channelPost = { id: 'question', text: 'Review the rollout', author: 'user', createdAt: 3, threadId: 'question-thread' };

it('opens the channel beside its native reply thread and preserves the earlier chat and profile', async () => {
  route({
    'channel.list': () => ({ bot: scout, posts: [channelPost, routinePost] }),
    'channel.open': ({ postId }) => ({ threadId: postId === 'routine' ? 'run-reply' : 'question-thread' }),
    list: () => [scout, fresh]
  });
  const rendered = render(<BotsPanel subPath="channel/scout" />);
  const region = within(await screen.findByRole('region', { name: 'Scout channel' }));
  const [routine, question] = region.getAllByRole('article').map(post => within(post));
  expect(routine!.getByText('Routine')).toBeTruthy();
  expect(question!.getByText('You')).toBeTruthy();
  expect(state.navigate.setPanelScope).toHaveBeenLastCalledWith({ id: 'channel/scout', view: 'channel/scout', projectId: 'p1' });
  fireEvent.click(routine!.getByRole('button', { name: 'Reply in thread' }));
  await waitFor(() => expect(state.navigate.openPanelAgent).toHaveBeenLastCalledWith({ threadId: 'run-reply', title: 'Release scan' }));
  expect(state.rpc.call).toHaveBeenCalledWith('channel.open', { bot: 'scout', postId: 'routine' });
  fireEvent.click(question!.getByRole('button', { name: 'Open thread' }));
  await waitFor(() => expect(state.navigate.openPanelAgent).toHaveBeenLastCalledWith({ threadId: 'question-thread', title: 'Review the rollout' }));
  fireEvent.click(region.getByRole('button', { name: 'Earlier conversation' }));
  expect(state.navigate.openPanelAgent).toHaveBeenLastCalledWith({ threadId: 't1', title: 'Earlier conversation' });
  fireEvent.click(region.getByRole('button', { name: 'Bot profile' }));
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', { subPath: 'channel/scout/profile' });
  rendered.rerender(<BotsPanel subPath="channel/scout/profile" />);
  await screen.findByRole('button', { name: 'Open channel' });
  expect(state.navigate.setPanelScope).toHaveBeenLastCalledWith(null);
});

it('posts native text, attachments and execution settings, retaining the request ID on retry', async () => {
  let posts: unknown[] = [];
  const post = vi.fn().mockRejectedValueOnce(new Error('Connection interrupted')).mockImplementation(() => {
    posts = [channelPost];
    return { post: channelPost };
  });
  const bot = { ...fresh, providerId: 'codex', model: 'default-model', hostId: 'workstation' };
  route({ 'channel.list': () => ({ bot, posts }), 'channel.post': post });
  render(<BotsPanel subPath="channel/fresh" />);
  expect(await screen.findByText('No posts yet. Start a thread to talk with Fresh.')).toBeTruthy();
  const composer = state.newThreadComposer.mock.lastCall![0];
  expect(composer).toMatchObject({
    fixedTarget: true,
    draftKey: 'bot-channel:fresh',
    defaultProjectId: 'p1',
    defaultProviderId: 'codex',
    defaultModel: 'default-model',
    defaultHostId: 'workstation',
    defaultPermissionMode: 'full'
  });
  expect(composer.placeholder).toBeUndefined();
  const draft = {
    projectId: 'p1',
    providerId: 'codex',
    input: [{ type: 'text', text: ' Review the rollout ' }, { type: 'localImage', path: 'attachments/rollout.png' }],
    execution: { model: 'selected-model', reasoningLevel: 'high', permissionMode: 'auto', acpMode: 'plan', serviceTier: 'priority' }
  } satisfies Parameters<NewThreadComposerProps['onSubmit']>[0];
  await expect(composer.onSubmit({ ...draft, input: [] })).rejects.toThrow('Enter a message first');
  expect(post).not.toHaveBeenCalled();
  await act(async () => {
    await expect(composer.onSubmit(draft)).rejects.toThrow('Connection interrupted');
  });
  await act(async () => { await composer.onSubmit(draft); });
  await waitFor(() => expect(state.navigate.openPanelAgent).toHaveBeenCalledWith({ threadId: 'question-thread', title: 'Review the rollout' }));
  expect(post.mock.calls[0]).toEqual([{
    bot: 'fresh',
    requestId: expect.any(String),
    input: draft.input,
    execution: { ...draft.execution, providerId: 'codex' }
  }]);
  expect(post.mock.calls[1]).toEqual(post.mock.calls[0]);
  expect(await screen.findByText(channelPost.text)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Earlier conversation' })).toBeNull();
});

it('accepts an attachment-only message from the native composer', async () => {
  const post = vi.fn().mockResolvedValue({ post: { ...channelPost, text: 'rollout.png' } });
  route({ 'channel.list': () => ({ bot: fresh, posts: [] }), 'channel.post': post });
  render(<BotsPanel subPath="channel/fresh" />);
  await screen.findByRole('region', { name: 'Fresh channel' });
  const composer = state.newThreadComposer.mock.lastCall![0];
  const input = [{ type: 'localImage', path: 'attachments/rollout.png' }];
  await act(async () => { await composer.onSubmit({ projectId: 'p1', providerId: 'codex', input }); });
  expect(post).toHaveBeenCalledWith({ bot: 'fresh', requestId: expect.any(String), input, execution: { providerId: 'codex' } });
  expect(state.navigate.openPanelAgent).toHaveBeenCalledWith({ threadId: 'question-thread', title: 'rollout.png' });
});

it('loads older posts, preserves posts across page boundaries, and updates a linked thread', async () => {
  let head: unknown[] = [channelPost, routinePost];
  let fail = true;
  const oldPost = { ...routinePost, id: 'old', text: 'Previous update', createdAt: 1 };
  const list = vi.fn(({ before }) => {
    if (!before) return { bot: scout, posts: head, nextCursor: 'cursor', olderPostsRemoved: true };
    if (fail) throw new Error('Older posts offline');
    return { bot: scout, posts: [oldPost] };
  });
  route({ 'channel.list': list, 'channel.open': () => ({ threadId: 'older-thread' }) });
  render(<BotsPanel subPath="channel/scout" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Load older posts' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Older posts offline');
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Load older posts' }));
  const post = within((await screen.findByText(oldPost.text)).closest('article')!);
  expect(list).toHaveBeenCalledWith({ bot: 'scout', before: 'cursor' });
  expect(screen.queryByRole('button', { name: 'Load older posts' })).toBeNull();
  expect(screen.getByText('Some earlier posts expired. You can find their conversations in History.')).toBeTruthy();
  head = [{ ...routinePost, id: 'latest', text: 'Latest update', createdAt: 4 }, channelPost];
  state.realtime.at(-1)?.({ botId: 'fresh' });
  expect(list).toHaveBeenCalledTimes(3);
  state.realtime.at(-1)?.({ botId: 'scout' });
  await screen.findByText('Latest update');
  expect(screen.getByText(/Windows is pending/)).toBeTruthy();
  fireEvent.click(post.getByRole('button', { name: 'Reply in thread' }));
  await post.findByRole('button', { name: 'Open thread' });
});

it('recovers from channel and thread loading errors, falling back to the full thread page', async () => {
  const list = vi.fn().mockRejectedValueOnce(new Error('Channel offline')).mockResolvedValue({ bot: scout, posts: [channelPost] });
  const open = vi.fn().mockRejectedValueOnce(new Error('Thread offline')).mockResolvedValue({ threadId: 'question-thread' });
  route({ 'channel.list': list, 'channel.open': open });
  state.navigate.openPanelAgent = vi.fn(() => false);
  render(<BotsPanel subPath="channel/scout" />);
  expect(screen.getByRole('status').textContent).toBe('Loading channel…');
  expect(await screen.findByText('Channel offline', { exact: false })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open thread' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Thread offline');
  fireEvent.click(screen.getByRole('button', { name: 'Open thread' }));
  await waitFor(() => expect(state.navigate.toThread).toHaveBeenCalledWith('question-thread'));
});

it('marks the active Basic channel and opens another bot through the sidebar host', async () => {
  route({ list: () => [scout, fresh] });
  const openPanel = vi.fn();
  render(<BasicBots searchQuery="" activeThreadId={null} activePanelSubPath="channel/scout" projectIds={['p1']}
    openThread={vi.fn()} openPanel={openPanel} registerThreads={vi.fn()} />);
  expect((await screen.findByRole('button', { name: 'Scout', exact: true })).getAttribute('aria-current')).toBe('page');
  fireEvent.click(screen.getByRole('button', { name: 'Fresh', exact: true }));
  expect(openPanel).toHaveBeenCalledWith('channel/fresh');
  expect(state.rpc.call).not.toHaveBeenCalledWith('openThread', expect.anything());
});

it('falls back to the thread page without a side panel', async () => {
  route({ list: () => [scout], jobs: () => [{ threadId: 'j1', botId: 'scout', title: 'Sweep', startedAt: 1, status: 'idle', archived: false }] });
  state.navigate.openPanelAgent = vi.fn(() => false);
  render(<BotsPanel />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Library' }));
  fireEvent.click(await screen.findByRole('button', { name: /Sweep/ }));
  expect(state.navigate.toThread).toHaveBeenLastCalledWith('j1');
});

it('wakes the bot and recolors it from settings', async () => {
  route({ list: () => [scout], send: () => ({ threadId: 't1' }), update: () => scout });
  render(<BotsPanel />);
  await screen.findByRole('button', { name: 'Open channel' });
  expect(screen.getByRole('heading', { name: 'Recent activity' })).toBeTruthy();
  fireEvent.click(screen.getByText('Wake'));
  expect((await screen.findByRole('status')).textContent).toBe('Scout is waking up');
  expect(state.rpc.call).toHaveBeenCalledWith('send', expect.objectContaining({ bot: 'scout' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
  expect(screen.queryByLabelText(/emoji/i)).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Red' }));
  expect(state.rpc.call).not.toHaveBeenCalledWith('update', expect.anything());
  fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true }));
  expect(screen.getByRole('radio', { name: 'Green' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Red' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('update', { bot: 'scout', patch: { color: '#ef4444' } }));
});

it('restores the latest saved settings on cancel and retains edits during a failed save', async () => {
  let bot = { ...scout, color: '#328f7e' };
  let fail: (error: Error) => void = () => {};
  route({ list: () => [bot], update: () => new Promise((_resolve, reject) => { fail = reject; }) });
  render(<BotsPanel />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
  const name = screen.getByLabelText('Name', { exact: true });
  expect(screen.getByRole('radio', { name: 'Saved color #328f7e' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByText('No changes')).toBeNull();
  fireEvent.change(name, { target: { value: '   ' } });
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(name, { target: { value: 'Edited' } });
  bot = { ...bot, name: 'Renamed in chat' };
  state.realtime[0]!();
  await screen.findByRole('heading', { name: 'Renamed in chat' });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
  expect(name.closest('fieldset')?.disabled).toBe(true);
  fail(new Error('Could not save'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect((name as HTMLInputElement).value).toBe('Edited');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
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
  fireEvent.click(within(digest).getByText('Run now'));
  expect((await within(digest).findByRole('status')).textContent).toBe('Ran Digest');
  const off = screen.getByRole('switch', { name: 'Enable Off' });
  expect(off.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(off);
  expect(off.getAttribute('aria-checked')).toBe('true');
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('updateRoutine', { bot: 'scout', routineId: 'off', patch: { enabled: true } }));
  // A failed toggle snaps back.
  state.rpc.call.mockRejectedValueOnce(new Error('store down'));
  fireEvent.click(off);
  expect((await within(screen.getByRole('group', { name: 'Off' })).findByRole('alert')).textContent).toBe('store down');
  await waitFor(() => expect(off.getAttribute('aria-checked')).toBe('true'));

  fireEvent.click(within(digest).getByRole('button', {name: 'More actions for Digest'}));
  fireEvent.click(within(digest).getByText('Keep'));
  expect(state.rpc.call).not.toHaveBeenCalledWith('removeRoutine', expect.anything());
  fireEvent.click(within(digest).getByRole('button', {name: 'More actions for Digest'}));
  fireEvent.click(within(digest).getByText('Delete Digest'));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('removeRoutine', { bot: 'scout', routineId: 'digest' }));

  fireEvent.click(screen.getByRole('button', { name: 'Add routine' }));
  fireEvent.click(screen.getByText('Cancel'));
  fireEvent.click(screen.getByRole('button', { name: 'Add routine' }));
  const form = screen.getByRole('form', { name: 'Add routine' });
  fireEvent.change(within(form).getByPlaceholderText('Morning digest'), { target: { value: 'New' } });
  fireEvent.change(within(form).getByPlaceholderText(/Summarize what changed/), { target: { value: 'go' } });
  expect(within(form).getByText(/Weekdays around 8:00 AM/)).toBeTruthy();
  function pick(field: string, choice: string) {
    fireEvent.click(within(form).getByRole('button', { name: field }));
    fireEvent.click(screen.getByRole('option', { name: choice }));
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
  fireEvent.click(within(form).getByText('Add routine', { selector: 'button' }));
  expect((await within(form).findByRole('alert')).textContent).toContain('15 minutes');
  fireEvent.change(within(form).getByPlaceholderText('Morning digest'), { target: { value: 'Newer' } });
  expect(within(form).queryByRole('alert')).toBeNull();
  fireEvent.click(within(form).getByText('Add routine', { selector: 'button' }));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('addRoutine', { bot: 'scout', routine: { name: 'Newer', cron: '15 7 * * *', prompt: 'go' } }));
  await waitFor(() => expect(screen.queryByRole('form', { name: 'Add routine' })).toBeNull());
});

it('creates a paused webhook routine for an AI prompt and keeps its trigger fixed when editing', async () => {
  const webhook = { id: 'deploy', name: 'Deploy summary', trigger: 'webhook' as const, cron: '', prompt: 'Summarize deploy failures', enabled: false };
  let bot = { ...scout, routines: [scout.routines[0]] };
  route({
    list: () => [bot],
    addRoutine: () => {
      bot = { ...bot, routines: [...bot.routines, webhook] };
      state.realtime[0]?.({ botId: 'scout' });
      return bot;
    },
    updateRoutine: () => bot
  });
  render(<BotsPanel />);
  await screen.findByRole('group', { name: 'Digest' });
  fireEvent.click(screen.getByRole('button', { name: 'Add routine' }));
  const form = within(screen.getByRole('form', { name: 'Add routine' }));
  const pick = (field: string, choice: string) => {
    fireEvent.click(form.getByRole('button', { name: field }));
    fireEvent.click(screen.getByRole('option', { name: choice }));
  };
  pick('Action', 'Price check');
  fireEvent.click(form.getByRole('button', { name: 'When' }));
  expect(screen.queryByRole('option', { name: 'Webhook' })).toBeNull();
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  pick('Action', 'AI prompt');
  pick('When', 'Webhook');
  expect(form.queryByLabelText('Around')).toBeNull();
  expect(form.queryByText(/host local time/)).toBeNull();
  fireEvent.change(form.getByRole('textbox', { name: 'Name' }), { target: { value: webhook.name } });
  fireEvent.change(form.getByRole('textbox', { name: 'What should it do?' }), { target: { value: webhook.prompt } });
  fireEvent.click(form.getByRole('button', { name: 'Add routine' }));
  const routine = within(await screen.findByRole('group', { name: webhook.name }));
  expect(state.rpc.call).toHaveBeenCalledWith('addRoutine', { bot: 'scout', routine: {
    name: webhook.name, prompt: webhook.prompt, kind: 'agent', trigger: 'webhook', enabled: false
  } });
  expect(routine.getByText('Webhook · never run')).toBeTruthy();
  expect(routine.queryByRole('button', { name: 'Run now' })).toBeNull();
  expect(routine.getByRole('switch', { name: 'Enable Deploy summary' }).getAttribute('aria-checked')).toBe('false');

  fireEvent.click(routine.getByRole('button', { name: 'More actions for Deploy summary' }));
  fireEvent.click(routine.getByRole('button', { name: 'Edit routine' }));
  const edit = within(screen.getByRole('form', { name: 'Edit routine' }));
  expect(edit.getByText('Webhook', { exact: true })).toBeTruthy();
  expect(edit.queryByRole('button', { name: 'When' })).toBeNull();
  fireEvent.change(edit.getByRole('textbox', { name: 'What should it do?' }), { target: { value: 'Summarize regressions' } });
  fireEvent.click(edit.getByRole('button', { name: 'Save routine' }));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('updateRoutine', {
    bot: 'scout', routineId: webhook.id, patch: { name: webhook.name, prompt: 'Summarize regressions' }
  }));
});

it('creates, copies, tests, rotates and pauses a webhook without retaining its secret after closing', async () => {
  const webhook = { id: 'deploy', name: 'Deploy summary', trigger: 'webhook' as const, cron: '', prompt: 'Summarize deploy failures', enabled: false };
  const url = 'https://connect.example.test/hooks/deploy';
  const firstSecret = 'test_secret_first';
  const secondSecret = 'test_secret_second';
  let created = false;
  const save = vi.fn();
  const manage = vi.fn(({ action }: { action: string }) => {
    if (action === 'test') return { status: 'test' };
    created = true;
    return { url, secret: action === 'create' ? firstSecret : secondSecret };
  });
  route({
    list: () => [{ ...scout, routines: [webhook] }],
    'desktop.webhookStatus': () => created ? { url } : {},
    'desktop.webhookManage': manage,
    updateRoutine: save
  });
  const clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  try {
    render(<BotsPanel />);
    const routine = within(await screen.findByRole('group', { name: webhook.name }));
    expect(state.rpc.call).not.toHaveBeenCalledWith('nextRuns', expect.anything());
    fireEvent.click(routine.getByRole('button', { name: 'Webhook settings' }));
    fireEvent.click(await routine.findByRole('button', { name: 'Create webhook' }));
    expect((await routine.findByRole('textbox', { name: 'Webhook URL' }) as HTMLInputElement).value).toBe(url);
    expect(manage).toHaveBeenCalledWith({ bot: scout.id, routineId: webhook.id, action: 'create' });
    expect(document.body.textContent).not.toContain(firstSecret);
    fireEvent.click(routine.getByRole('button', { name: 'Copy webhook URL' }));
    await routine.findByText('Webhook URL copied.');
    expect(clipboard).toHaveBeenLastCalledWith(url);
    fireEvent.click(routine.getByRole('button', { name: 'Copy webhook secret' }));
    await routine.findByText('Webhook secret copied.');
    expect(clipboard).toHaveBeenLastCalledWith(firstSecret);

    fireEvent.click(routine.getByRole('button', { name: 'Test connection' }));
    await routine.findByText('Test connection succeeded. No bot run was started.');
    expect(manage).toHaveBeenCalledWith({ bot: scout.id, routineId: webhook.id, action: 'test' });
    const toggle = routine.getByRole('switch', { name: 'Enable Deploy summary' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ bot: scout.id, routineId: webhook.id, patch: { enabled: true } }));
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ bot: scout.id, routineId: webhook.id, patch: { enabled: false } }));

    fireEvent.click(routine.getByRole('button', { name: 'Rotate secret' }));
    await routine.findByText('Secret rotated. Update the sending app.');
    expect(manage).toHaveBeenCalledWith({ bot: scout.id, routineId: webhook.id, action: 'rotate' });
    fireEvent.click(routine.getByRole('button', { name: 'Copy webhook secret' }));
    await routine.findByText('Webhook secret copied.');
    expect(clipboard).toHaveBeenLastCalledWith(secondSecret);
    fireEvent.click(routine.getByRole('button', { name: 'Close webhook settings' }));
    expect(routine.queryByRole('group', { name: 'Webhook connection' })).toBeNull();
    fireEvent.click(routine.getByRole('button', { name: 'Webhook settings' }));
    await routine.findByRole('textbox', { name: 'Webhook URL' });
    expect(routine.queryByRole('button', { name: 'Copy webhook secret' })).toBeNull();
  } finally {
    clipboard.mockRestore();
  }
});

it('shows and recovers from webhook status, connection and clipboard failures inline', async () => {
  const webhook = { id: 'deploy', name: 'Deploy summary', trigger: 'webhook' as const, cron: '', prompt: 'Summarize deploy failures', enabled: false };
  const url = 'https://connect.example.test/hooks/deploy';
  const status = vi.fn().mockRejectedValueOnce(new Error('Connect is offline')).mockResolvedValue({ url });
  const manage = vi.fn().mockRejectedValueOnce(new Error('Delivery timed out')).mockResolvedValueOnce({});
  route({ list: () => [{ ...scout, routines: [webhook] }], 'desktop.webhookStatus': status, 'desktop.webhookManage': manage });
  const clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Clipboard not available'));
  try {
    render(<BotsPanel />);
    const routine = within(await screen.findByRole('group', { name: webhook.name }));
    fireEvent.click(routine.getByRole('button', { name: 'Webhook settings' }));
    expect((await routine.findByRole('alert')).textContent).toBe('Connect is offline');
    fireEvent.click(routine.getByRole('button', { name: 'Retry' }));
    const deliveries = within(await routine.findByRole('group', { name: 'Webhook deliveries' }));
    expect(deliveries.getByText('Delivery status unavailable')).toBeTruthy();
    fireEvent.click(routine.getByRole('button', { name: 'Test connection' }));
    expect((await routine.findByRole('alert')).textContent).toBe('Delivery timed out');
    fireEvent.click(routine.getByRole('button', { name: 'Test connection' }));
    expect((await routine.findByRole('alert')).textContent).toBe('Zana could not verify the test delivery.');
    fireEvent.click(routine.getByRole('button', { name: 'Copy webhook URL' }));
    expect((await routine.findByRole('alert')).textContent).toBe('Couldn’t copy the webhook URL.');
  } finally {
    clipboard.mockRestore();
  }
});

it('refreshes webhook delivery counts while open and keeps the URL, secret and notices through an outage', async () => {
  const webhook = { id: 'deploy', name: 'Deploy summary', trigger: 'webhook' as const, cron: '', prompt: 'Summarize deploy failures', enabled: true };
  const url = 'https://connect.example.test/hooks/deploy';
  let created = false;
  let queue = { queued: 2, delivered: 0, failed: 0 };
  const status = vi.fn(async () => created ? { url, queue } : {});
  route({
    list: () => [{ ...scout, routines: [webhook] }],
    'desktop.webhookStatus': status,
    'desktop.webhookManage': () => { created = true; return { url, secret: 'test_secret' }; }
  });
  const clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  render(<BotsPanel />);
  const routine = within(await screen.findByRole('group', { name: webhook.name }));
  vi.useFakeTimers();
  try {
    await act(async () => { fireEvent.click(routine.getByRole('button', { name: 'Webhook settings' })); });
    await act(async () => { fireEvent.click(routine.getByRole('button', { name: 'Create webhook' })); });
    const deliveries = within(routine.getByRole('group', { name: 'Webhook deliveries' }));
    expect(deliveries.getByText('2 waiting')).toBeTruthy();
    expect(routine.getByText('Webhook created.')).toBeTruthy();

    queue = { queued: 0, delivered: 1, failed: 1 };
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(deliveries.getByText('0 waiting')).toBeTruthy();
    expect(deliveries.getByText('1 delivered')).toBeTruthy();
    expect(deliveries.getByText('1 failed')).toBeTruthy();
    expect(routine.getByText('Webhook created.')).toBeTruthy();

    status.mockRejectedValueOnce(new Error('Connect is offline'));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(deliveries.getByText('Delivery status unavailable')).toBeTruthy();
    expect((routine.getByRole('textbox', { name: 'Webhook URL' }) as HTMLInputElement).value).toBe(url);
    await act(async () => { fireEvent.click(routine.getByRole('button', { name: 'Copy webhook secret' })); });
    expect(clipboard).toHaveBeenLastCalledWith('test_secret');
    expect(routine.getByText('Webhook secret copied.')).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(deliveries.getByText('1 delivered')).toBeTruthy();
    const callsBeforeClosing = status.mock.calls.length;
    fireEvent.click(routine.getByRole('button', { name: 'Close webhook settings' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
    expect(status).toHaveBeenCalledTimes(callsBeforeClosing);
  } finally {
    clipboard.mockRestore();
    vi.useRealTimers();
  }
});

it('ignores an older webhook status response after rotating the secret', async () => {
  const webhook = { id: 'deploy', name: 'Deploy summary', trigger: 'webhook' as const, cron: '', prompt: 'Summarize deploy failures', enabled: true };
  const url = 'https://connect.example.test/hooks/deploy';
  const olderStatus = { url, queue: { queued: 2, delivered: 0, failed: 0 } };
  let finishOlderRead!: (value: typeof olderStatus) => void;
  const oldRead = new Promise<typeof olderStatus>(resolve => { finishOlderRead = resolve; });
  const status = vi.fn()
    .mockResolvedValueOnce(olderStatus)
    .mockReturnValueOnce(oldRead)
    .mockResolvedValue({ url, queue: { queued: 0, delivered: 2, failed: 0 } });
  route({
    list: () => [{ ...scout, routines: [webhook] }],
    'desktop.webhookStatus': status,
    'desktop.webhookManage': () => ({ url, secret: 'rotated_secret' })
  });
  render(<BotsPanel />);
  const routine = within(await screen.findByRole('group', { name: webhook.name }));
  vi.useFakeTimers();
  try {
    await act(async () => { fireEvent.click(routine.getByRole('button', { name: 'Webhook settings' })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(status).toHaveBeenCalledTimes(2);
    await act(async () => { fireEvent.click(routine.getByRole('button', { name: 'Rotate secret' })); });
    expect(routine.getByText('2 delivered')).toBeTruthy();
    await act(async () => { finishOlderRead(olderStatus); });
    expect(routine.getByText('2 delivered')).toBeTruthy();
    expect(routine.getByText('Secret rotated. Update the sending app.')).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it('labels quiet, running, posted and failed routine runs', async () => {
  const runs = [
    { at: 4, status: 'running' }, { at: 3, status: 'quiet' }, { at: 2, status: 'posted' }, { at: 1, status: 'failed', error: 'boom' }, { at: 0, status: 'sent' }
  ];
  route({ list: () => [{ ...scout, routines: [{ ...scout.routines[0], runs }] }], jobs: () => [] });
  render(<BotsPanel />);
  const digest = await screen.findByRole('group', { name: 'Digest' });
  for (const label of ['Running', 'Nothing new · not posted', 'Posted to main chat', 'Failed · boom', 'AI prompt delivered']) {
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
    fireEvent.click(run);
    fireEvent.click(run);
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
    { threadId: 'j2', botId: 'scout', title: 'Old', startedAt: 0, status: 'idle', archived: true }
  ];
  route({ list: () => [scout], jobs: () => { if (jobsError) throw new Error('jobs down'); return jobs; } });
  render(<BotsPanel />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Library' }));
  await screen.findByText('Sweep');
  expect(screen.getByText(/archived ·/)).toBeTruthy();
  expect(screen.getByText(/zcc memory search bot:scout/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Sweep/ }));
  expect(state.navigate.openPanelAgent).toHaveBeenCalledWith({ threadId: 'j1', title: 'Sweep' });
  jobs = [];
  for (const handler of [...state.activeSubscriptions]) handler();
  await screen.findByText('No background jobs yet.');
  jobsError = true;
  for (const handler of [...state.activeSubscriptions]) handler();
  expect((await screen.findByRole('alert')).textContent).toBe('jobs down');
  fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
  screen.getByText('Routines');
});

it('saves only changed settings, resyncs untouched fields and deletes the bot', async () => {
  let bots: any[] = [scout, { ...scout, id: 'other', name: 'Other', providerId: 'codex', model: 'm' }];
  route({
    list: () => bots,
    update: () => scout,
    remove: (args) => { bots = bots.filter((row: any) => row.id !== args.bot); return { id: args.bot }; }
  });
  render(<BotsPanel />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
  const save = () => screen.getByText('Save') as HTMLButtonElement;
  await screen.findByDisplayValue('Terse');
  expect(screen.queryByRole('button', { name: 'Save', exact: true })).toBeNull();
  fireEvent.change(screen.getByDisplayValue('Terse'), { target: { value: 'Chatty' } });
  // Someone renames the bot elsewhere: the untouched name field follows, the edited personality is kept.
  bots = [{ ...scout, name: 'Scout II', personality: 'Remote edit' }, bots[1]];
  state.realtime[0]!();
  await screen.findByDisplayValue('Scout II');
  expect(screen.getByDisplayValue('Chatty')).toBeTruthy();
  fireEvent.click(save());
  expect((await screen.findByRole('status')).textContent).toBe('Saved. Applies from the next turn.');
  expect(state.rpc.call).toHaveBeenCalledWith('update', { bot: 'scout', patch: { personality: 'Chatty' } });
  fireEvent.change(screen.getByDisplayValue('Chatty'), { target: { value: 'Calm' } });
  state.rpc.call.mockRejectedValueOnce(new Error('nope'));
  fireEvent.click(save());
  expect((await screen.findByRole('alert')).textContent).toBe('nope');
  fireEvent.change(screen.getByDisplayValue('Calm'), { target: { value: 'Remote edit' } });
  expect(screen.queryByRole('button', { name: 'Save', exact: true })).toBeNull();

  fireEvent.click(screen.getByText('Delete bot…'));
  fireEvent.click(within(screen.getByRole('group', { name: 'Confirm delete' })).getByText('Cancel'));
  fireEvent.click(screen.getByText('Delete bot…'));
  state.rpc.call.mockRejectedValueOnce(new Error('locked'));
  fireEvent.click(screen.getByText('Delete, keep threads'));
  expect((await within(screen.getByRole('group', { name: 'Confirm delete' })).findByRole('alert')).textContent).toBe('locked');
  fireEvent.click(screen.getByText('Delete and archive its threads'));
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
  fireEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
  const provider = await screen.findByRole('button', {name: 'Provider'});
  await screen.findByText('gone (unavailable)');
  expect(screen.getByRole('button', {name: 'Project'}).textContent).toBe('Default Project');
  fireEvent.click(provider);
  fireEvent.click(screen.getByRole('option', { name: 'Claude Code' }));
  await waitFor(() => expect(catalog).toHaveBeenCalledWith({ providerId: 'claude-code', projectId: 'p1', hostId: '' }));
  fireEvent.click(screen.getByRole('button', {name:'Model'}));
  fireEvent.click(await screen.findByRole('option', {name:'sonnet'}));
  fireEvent.click(screen.getByRole('button', {name: 'Project'}));
  const search = screen.getByRole('textbox', {name: 'Search projects'});
  fireEvent.change(search, {target: {value: 'unknown'}});
  expect(screen.getByText('No matching projects')).toBeTruthy();
  fireEvent.keyDown(search, {key: 'Escape'});
  expect(screen.getByRole('button', {name: 'Project'}).textContent).toBe('Default Project');
  fireEvent.click(screen.getByRole('button', {name: 'Project'}));
  fireEvent.change(screen.getByRole('textbox', {name: 'Search projects'}), {target: {value: 'ZCC'}});
  expect(screen.queryByRole('option', {name: 'Default Project'})).toBeNull();
  fireEvent.keyDown(screen.getByRole('textbox', {name: 'Search projects'}), {key: 'Enter'});
  fireEvent.click(screen.getByText('Save'));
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
  fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
  const machine = await screen.findByRole('button', { name: 'Machine' });
  expect(machine.textContent).toBe('Docker Linux · Offline');
  fireEvent.click(machine);
  expect(screen.getByRole('option', { name: 'Project default · This Mac' })).toBeTruthy();
  fireEvent.keyDown(machine, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Project' }));
  fireEvent.click(screen.getByRole('option', { name: 'Other Project' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('update', { bot: 'scout', patch: { projectId: 'p2', hostId: '' } }));
});

it('accepts a custom model ID when the catalog is unavailable', async () => {
  route({ list: () => [{ ...scout, providerId: 'codex', model: 'gpt-x' }], catalog: () => { throw new Error('host offline'); }, update: () => scout });
  render(<BotsPanel />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Couldn’t load providers: host offline'.replace('’', "'"));
  fireEvent.click(screen.getByRole('button', {name:'Model'}));
  fireEvent.click(screen.getByRole('option', {name:'Custom model…'}));
  const model = screen.getByLabelText('Model ID') as HTMLInputElement;
  expect(model.value).toBe('gpt-x');
  fireEvent.change(model, {target: {value:'custom/model'}});
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('update', {bot:'scout', patch:{model:'custom/model'}}));
  fireEvent.click(screen.getByRole('button', {name: 'Model'}));
  fireEvent.click(screen.getByRole('option', {name: 'Default'}));
  expect(screen.queryByLabelText('Model ID')).toBeNull();
});

it('handles missing and unreachable main threads', async () => {
  route({ list: () => [{ ...scout, mainThreadStatus: null }, { ...scout, id: 'lost', name: 'Lost', mainThreadStatus: 'unknown' }] });
  render(<BotsPanel />);
  expect(await screen.findAllByText('Thread missing')).not.toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Open channel' }));
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', { subPath: 'channel/scout' });
  expect(screen.queryByText('Wake')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Lost/ }));
  expect(await screen.findAllByText('Status unavailable')).not.toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Open channel' }));
  expect(state.navigate.toPluginPanel).toHaveBeenCalledWith('bots', { subPath: 'channel/lost' });
});

it('keeps tab panels mounted and supports arrow keys', async () => {
  route({ list: () => [scout], jobs: () => [] });
  render(<BotsPanel />);
  const details = await screen.findByRole('tab', { name: 'Overview' });
  fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Personality and role' }), { target: { value: 'Draft' } });
  fireEvent.click(details);
  fireEvent.keyDown(details, { key: 'ArrowRight' });
  const library = screen.getByRole('tab', { name: 'Library' });
  expect(library.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(library);
  await screen.findByText('No background jobs yet.');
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
  fireEvent.click(await screen.findByRole('tab', { name: 'Library' }));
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
  fireEvent.click(screen.getByRole('button', {name: 'Open library →'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Memory plugin');
  fireEvent.click(screen.getByText('Retry'));
  fireEvent.click(await screen.findByText('Branch preferences'));
  expect(screen.getByText('Include hashes.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name:'Next'}));
  await screen.findByText('No memories on this page.');
  expect(memoryRpc).toHaveBeenCalledWith('memory','desktop.botMemory',{botId:'scout',action:'list',query:'',offset:20});
  fireEvent.click(screen.getByRole('button', {name:'Previous'}));
  await waitFor(() => expect(memoryRpc).toHaveBeenLastCalledWith('memory','desktop.botMemory',{botId:'scout',action:'list',query:'',offset:0}));
});

it('shows each scoped bot’s avatar and live status, opens its thread and filters by name', async () => {
  let rows = [scout, fresh, { ...scout, id: 'other', name: 'Remote', projectId: 'p2' }];
  route({ list: () => rows, openThread: () => ({ threadId: 't1' }) });
  const cleanupIds = vi.fn();
  const props = { searchQuery: '', activeThreadId: 't1', projectIds: ['p1'], openThread: vi.fn(), registerThreads: vi.fn(() => cleanupIds) };
  const view = render(<BasicBots {...props} />);
  const row = await screen.findByRole('button', { name: 'Scout', exact: true });
  expect(row.getAttribute('aria-current')).toBe('page');
  const status = (button: HTMLElement) => document.getElementById(button.getAttribute('aria-describedby')!)?.textContent;
  expect(row.querySelector('.bt-av .bt-blink')).toBeTruthy();
  expect(status(row)).toBe('Asleep');
  expect(status(screen.getByRole('button', { name: 'Fresh', exact: true }))).toBe('Not started');
  rows = [{ ...scout, mainThreadStatus: 'active' }, ...rows.slice(1)];
  state.realtime.at(-1)?.();
  await waitFor(() => expect(status(row)).toBe('Working'));
  expect(row.querySelector('.bt-av .bt-blink')).toBeTruthy();
  expect(screen.queryByText('Remote')).toBeNull();
  expect(props.registerThreads).toHaveBeenCalledWith(['t1']);
  fireEvent.click(row);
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
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  const row = await screen.findByRole('button', { name: 'Fresh', exact: true });
  fireEvent.click(row);
  await screen.findByText('Could not open chat');
  expect(props.openThread).not.toHaveBeenCalled();
  route({ openThread: () => ({ threadId: 'new-id' }) });
  fireEvent.click(row);
  await waitFor(() => expect(props.openThread).toHaveBeenCalledWith('new-id'));
  expect(screen.queryByLabelText('Message Fresh')).toBeNull();
  expect(state.rpc.call.mock.calls.some(([method]) => method === 'send')).toBe(false);
});

it('follows the most recent bot click when an earlier open finishes late', async () => {
  let finish!: (result: { threadId: string }) => void;
  route({ list: () => [fresh, scout], openThread: ({bot}) => bot === 'fresh'
    ? new Promise(resolve => { finish = resolve; }) : { threadId: 't1' } });
  const openThread = vi.fn();
  render(<BasicBots searchQuery="" activeThreadId={null} projectIds={['p1']} openThread={openThread} registerThreads={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Fresh', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Scout', exact: true }));
  await waitFor(() => expect(openThread).toHaveBeenCalledWith('t1'));
  finish({ threadId: 'old-click' });
  await Promise.resolve();
  expect(openThread).toHaveBeenCalledTimes(1);
});

it('shows five bots, puts the newest pins first, and searches beyond the collapsed list', async () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ ...fresh, id: String(i), name: `Bot ${i}`,
    pinnedAt: i === 6 ? 20 : i === 5 ? 10 : undefined }));
  route({ list: () => [...rows] });
  const props = { searchQuery: '', activeThreadId: null, projectIds: ['p1'], openThread: vi.fn(), registerThreads: vi.fn() };
  const view = render(<BasicBots {...props} />);
  const names = () => Array.from(view.container.querySelectorAll('.bt-basic-row .project-name'), node => node.textContent);
  const more = await screen.findByRole('button', { name: 'Show more' });
  expect(names()).toEqual(['Bot 6', 'Bot 5', 'Bot 0', 'Bot 1', 'Bot 2']);
  expect(screen.getByRole('button', { name: 'Unpin Bot 6' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Bot 6' }));
  expect(within(screen.getByRole('dialog', { name: 'Actions for Bot 6' })).getByRole('button', { name: 'Unpin bot' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Bots', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Bots', exact: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(more);
  expect(names()).toHaveLength(7);
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
  expect(names()).toHaveLength(5);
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
  fireEvent.click(toggle);
  expect(bot()).toBeTruthy();
  fireEvent.click(toggle);
  expect(bot()).toBeNull();
});

it('reports failed pin updates without opening a chat or changing the pin', async () => {
  route({ list: () => [scout], update: () => { throw Error('Cannot save pin'); }, openThread: () => ({ threadId: 't1' }) });
  const props = { searchQuery: '', activeThreadId: null, projectIds: ['p1'], openThread: vi.fn(), registerThreads: vi.fn() };
  render(<BasicBots {...props} />);
  const actions = await screen.findByRole('button', { name: 'Actions for Scout' });
  const menu = () => screen.getByRole('dialog', { name: 'Actions for Scout' });
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Scout', exact: true }));
  expect(document.activeElement).toBe(within(menu()).getByRole('button', { name: 'Open chat' }));
  fireEvent.keyDown(menu(), { key: 'Escape' });
  expect(document.activeElement).toBe(actions);
  expect(actions.getAttribute('aria-expanded')).toBe('false');

  fireEvent.click(actions);
  fireEvent.click(within(menu()).getByRole('button', { name: 'Pin bot' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Cannot save pin');
  expect(state.rpc.call).toHaveBeenCalledWith('update', { bot: 'scout', patch: { pinned: true } });
  expect(actions.getAttribute('aria-expanded')).toBe('false');
  expect(props.openThread).not.toHaveBeenCalled();
  fireEvent.click(actions);
  expect(within(menu()).getByRole('button', { name: 'Pin bot' })).toBeTruthy();
  fireEvent.click(within(menu()).getByRole('button', { name: 'Open chat' }));
  await waitFor(() => expect(props.openThread).toHaveBeenCalledWith('t1'));
});

it('pins and unpins a bot from its Basic row menu', async () => {
  let pinnedAt: number | undefined;
  route({ list: () => [fresh, { ...scout, pinnedAt }], update: ({ patch }) => {
    pinnedAt = patch.pinned ? 10 : undefined;
  } });
  const openThread = vi.fn();
  render(<BasicBots searchQuery="" activeThreadId="t1" projectIds={['p1']} openThread={openThread} registerThreads={vi.fn()} />);
  const row = await screen.findByRole('button', { name: 'Scout', exact: true });
  const rows = () => screen.getByRole('region', { name: 'Bots' }).querySelectorAll('.bt-basic-row');
  const choose = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Scout' }));
    const menu = await screen.findByRole('dialog', { name: 'Actions for Scout' });
    fireEvent.click(within(menu).getByRole('button', { name }));
  };
  await choose('Pin bot');
  await waitFor(() => expect(rows()[0]).toBe(row));
  expect(screen.getByRole('button', { name: 'Unpin Scout' }).getAttribute('aria-pressed')).toBe('true');
  await choose('Unpin bot');
  await waitFor(() => expect(rows()[1]).toBe(row));
  expect(screen.getByRole('button', { name: 'Pin Scout' }).getAttribute('aria-pressed')).toBe('false');
  expect(row.getAttribute('aria-current')).toBe('page');
  expect(openThread).not.toHaveBeenCalled();
});


it('creates the first bot from the Basic header and opens its channel', async () => {
  let bots: typeof fresh[] = [];
  route({ list: () => bots, openThread: () => ({ threadId: 'guide-thread' }), create: ({ name }) => {
    const bot = { ...fresh, id: 'new-bot', name };
    bots = [bot];
    return bot;
  } });
  const props = { searchQuery: '', activeThreadId: null, projectIds: ['p1'], openThread: vi.fn(), openPanel: vi.fn(), registerThreads: vi.fn() };
  render(<BasicBots {...props} />);
  const add = await screen.findByRole('button', { name: /New bot/ });
  fireEvent.click(add);
  const first = screen.getByRole('dialog', { name: 'New bot' });
  fireEvent(first, new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(add);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(add);
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Guide' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create bot' }));
  await waitFor(() => expect(props.openPanel).toHaveBeenCalledWith('channel/new-bot'));
  expect(props.openThread).not.toHaveBeenCalled();
  expect(state.rpc.call).toHaveBeenCalledWith('create', expect.objectContaining({ name: 'Guide', projectId: 'p1' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('renders the rail avatar from the thread’s bot and updates it on profile edits or deletion', async () => {
  let bot: Pick<typeof scout, 'id' | 'name' | 'color'> | null = { id: scout.id, name: scout.name, color: scout.color };
  route({ threadBot: () => bot });
  const { container } = render(<BotThreadIcon threadId="t1" size={20} fallback="Provider" />);
  expect(container.textContent).toBe('');
  const fill = () => container.querySelector<SVGGElement>('.bt-body > g')?.style.fill;
  await waitFor(() => expect(fill()).toBe('#10b981'));
  expect(container.querySelector('svg')?.getAttribute('width')).toBe('20');
  expect(container.querySelector('.bt-av .bt-look > .bt-blink')).not.toBeNull();
  expect(state.rpc.call).toHaveBeenCalledWith('threadBot', { threadId: 't1', profile: false });
  bot = { ...bot, color: '#abcdef' };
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

it('uses the current bot identity in the thread heading and falls back when the bot is gone', async () => {
  let bot: typeof scout | null = scout;
  route({ threadBot: ({ threadId }) => threadId === 't1' ? bot : null });
  const openPanel = vi.fn();
  render(<BotThreadTitle threadId="t1" title="Old chat title" openPanel={openPanel} />);
  expect(screen.queryByText('Old chat title')).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Scout profile' }));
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
  fireEvent.click(retry);
  await screen.findByRole('heading', { name: 'Scout' });
  expect(screen.getByText('Terse', { selector: '.bt-personality' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Chat', exact: true })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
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
    fireEvent.click(within(group).getByRole('button', { name: 'More actions for Digest' }));
    fireEvent.click(within(group).getByText('Edit routine'));
    const form = within(screen.getByRole('form', { name: 'Edit routine' }));
    expect((form.getByLabelText(/Date and time/) as HTMLInputElement).value).toBe('2027-10-31T02:30');
    fireEvent.change(form.getByLabelText('Name'), { target: {value: 'Agenda'} });
    fireEvent.click(form.getByRole('button', {name: 'Save routine'}));
    await waitFor(() => expect(state.rpc.call).toHaveBeenCalledWith('updateRoutine', { bot: 'scout', routineId: 'digest',
      patch: expect.objectContaining({ name: 'Agenda', runAt: '2027-10-31T01:30:00.000Z' }) }));
  } finally { vi.unstubAllEnvs(); }
});

it('converts an existing AI prompt to a ten-minute price check in place', async () => {
  route({ list: () => [scout], updateRoutine: () => scout });
  render(<BotsPanel />);
  const group = await screen.findByRole('group', { name: 'Digest' });
  fireEvent.click(within(group).getByRole('button', { name: 'More actions for Digest' }));
  fireEvent.click(within(group).getByText('Edit routine'));
  const form = within(screen.getByRole('form', { name: 'Edit routine' }));
  fireEvent.click(form.getByRole('button', { name: 'Action' }));
  fireEvent.click(screen.getByRole('option', { name: 'Price check' }));
  fireEvent.click(form.getByRole('button', { name: 'When' }));
  fireEvent.click(screen.getByRole('option', { name: 'Every 10 minutes' }));
  expect(form.getByText(/Posts directly to main chat/)).toBeTruthy();
  fireEvent.change(form.getByLabelText('Asset'), { target: { value: 'ETH' } });
  fireEvent.change(form.getByLabelText('Quote currencies'), { target: { value: 'USD, EUR' } });
  fireEvent.click(form.getByRole('button', { name: 'Save routine' }));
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
  fireEvent.click(screen.getByRole('button', { name: 'Chat', exact: true }));
  await waitFor(() => expect(state.navigate.openPanelAgent).toHaveBeenCalledWith({ threadId: 'helper-thread', title: 'Zana Helper' }));
  fireEvent.click(screen.getByRole('button', { name: /Fresh Not started/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Chat', exact: true }));
  await waitFor(() => expect(state.navigate.openPanelAgent).toHaveBeenCalledWith({ threadId: 'custom-thread', title: 'Fresh' }));
  expect(open.mock.calls).toEqual([[{ bot: HELPER_ID }], [{ bot: 'fresh' }]]);
});

it('keeps the offline guides in the standard Library', async () => {
  route({
    list: () => [{ ...fresh, id: HELPER_ID, name: 'Zana Helper', isHelper: true }],
    helperGuides: () => helpCatalog.entries
  });
  render(<BotsPanel />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Library' }));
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
  fireEvent.click(await screen.findByRole('tab', { name: 'Library' }));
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
  fireEvent.click(await screen.findByRole('tab', { name: 'Library' }));
  await waitFor(() => expect(guides).toHaveBeenCalledOnce());
  await act(async () => state.guideRefresh?.());
  fireEvent.click(await screen.findByText('Slack · Corrected guide', { exact: true }));
  expect(screen.getByRole('link', { name: 'Read Corrected guide' }).getAttribute('href')).toBe(correctedUrl);
  expect(screen.getByText('Zana guides are available offline.')).toBeTruthy();

  // A first RPC that returns after the update must not overwrite it.
  await act(async () => initial.resolve([]));
  expect(screen.getByText('Updated steps.')).toBeTruthy();
});
