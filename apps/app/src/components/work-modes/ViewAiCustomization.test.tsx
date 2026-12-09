// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PromptInput } from '@zana-ai/zcc-domain/thread-runtime';
import type { ThreadChatMessageAction } from '@zana-ai/zcc-plugin-sdk/app';
import type { PluginWorkMode } from '../../lib/work-mode.js';
import type { ProfileBotDirectory } from '../../lib/profile-bots.js';
import { DEFAULT_VIEW } from '../../lib/view-profiles.js';
import { ProfileEditor } from './ProfileEditor.js';

const thread = vi.hoisted(() => ({
  action: undefined as ThreadChatMessageAction | undefined,
  prepare: undefined as ((input: PromptInput[]) => PromptInput[]) | undefined,
  created: undefined as ((threadId: string) => void) | undefined,
  input: vi.fn<(input: PromptInput[]) => void>(),
}));
vi.mock('../thread/secondary-panel/PanelAgentTab.js', () => ({
  PanelAgentTab: (props: import('react').ComponentProps<typeof import('../thread/secondary-panel/PanelAgentTab.js').PanelAgentTab>) => {
    thread.action = props.messageActions?.[0];
    thread.prepare = props.prepareInput;
    thread.created = props.onCreated;
    return <div data-testid="standard-agent-tab" />;
  },
}));
const directory: ProfileBotDirectory = { bots: [], providers: [], errors: [], loading: false, refresh() {} };
const initial = { ...DEFAULT_VIEW, id: 'sample/sales', name: 'Sales', provider: 'records', home: 'today', connectionId: 'org-private', showContext: true };
const rows = ['Today', 'Pipeline', 'Accounts'].map(label => ({
  id: label.toLowerCase(), label, available: true, visible: true, href: '/' + label + '/org-private', icon: 'Home',
}));
function setup(overrides: Partial<React.ComponentProps<typeof ProfileEditor>> = {}) {
  const onSave = vi.fn();
  const onCancel = vi.fn();
  const props = { initial, destinations: rows, directory, duplicate: false, focusPins: false, defaultId: 'another', onCancel, onDelete: vi.fn(), onSave, ...overrides };
  const view = render(<ProfileEditor {...props} />);
  fireEvent.click(button('Customize with AI'));
  return { ...view, props, onSave, onCancel };
}
const button = (name: string) => screen.getByRole('button', { name, exact: true });
const name = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' });
function send(text: string) {
  let input: PromptInput[] = [];
  act(() => { input = thread.prepare!([{ type: 'text', text, mentions: [] }]); });
  thread.input(input);
  const context = input[0];
  if (context?.type !== 'text') throw new Error('Missing View context');
  return /Request ID: ([-\da-f]+)/.exec(context.text)![1];
}
function review(text: string) {
  act(() => { void thread.action!.run({ id: 'reply', threadId: 'thread', role: 'assistant', text, sourceSeqEnd: 1 }); });
}
function reply(id: string, patch: string) {
  review(['Here is a possible update.', '```view-change', id, patch, '```'].join('\n'));
}
function ask(text: string, patch: string) {
  reply(send(text), patch);
}
const findApply = () => screen.findByRole('button', { name: 'Apply to editor' });
beforeEach(() => { thread.input.mockClear(); localStorage.clear(); sessionStorage.clear(); });
afterEach(cleanup);

it('previews the real editor draft, applies once, and saves alongside manual preferences', async () => {
  const { onSave } = setup();
  expect(screen.getByTestId('standard-agent-tab')).toBeTruthy();
  expect(thread.input).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('Default for new windows'));
  fireEvent.click(screen.getByRole('tab', { name: 'Basic' }));
  fireEvent.click(screen.getByLabelText('Show Pipeline in Basic'));
  ask('Focus on renewals and pipeline', '{"home":"d1","hide":["d2"],"name":"Renewals"}');
  await findApply();
  expect(thread.input).toHaveBeenCalledTimes(1);
  const [context, instruction] = thread.input.mock.calls[0]![0];
  expect(instruction).toMatchObject({ text: 'Focus on renewals and pipeline' });
  expect(context).toMatchObject({ visibility: 'agent-only', text: expect.stringContaining('Pipeline') });
  expect(JSON.stringify(context)).not.toContain('org-private');
  expect(screen.getByRole('list', {name:'Proposed changes'}).textContent).toContain('Pipeline');
  expect(name().value).toBe('Sales');
  fireEvent.click(await findApply());
  expect(name().value).toBe('Renewals');
  fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
  expect(screen.getByRole<HTMLInputElement>('checkbox', {name:'Show Accounts in sidebar'}).checked).toBe(false);
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(button('Save view'));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
    name: 'Renewals', home: 'pipeline', connectionId: 'org-private',
    destinations: expect.arrayContaining([expect.objectContaining({ id: 'pipeline', basic: true })]),
  }), true);
});

it('dismisses, undoes to the previous manual draft, and cancels without saving', async () => {
  const { onSave, onCancel } = setup();
  fireEvent.change(name(), { target: { value: 'My draft' } });
  ask('Rename to Renewals', '{"name":"Renewals"}');
  await findApply();
  fireEvent.click(button('Dismiss'));
  expect(name().value).toBe('My draft');
  ask('Rename to Renewals', '{"name":"Renewals"}');
  fireEvent.click(await findApply());
  fireEvent.click(button('Undo AI changes'));
  expect(name().value).toBe('My draft');
  ask('Rename to Renewals', '{"name":"Renewals"}');
  fireEvent.click(await findApply());
  fireEvent.click(screen.getByRole('tab', { name: 'Basic' }));
  fireEvent.click(screen.getByLabelText('Show Pipeline in Basic'));
  expect(screen.queryByText('Undo AI changes')).toBeNull();
  fireEvent.click(button('Cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onSave).not.toHaveBeenCalled();
});

it('opens a separate AI panel and keeps its draft when the panel closes', async () => {
  setup();
  const panel = screen.getByRole('complementary', { name: 'Agent panel' });
  expect(panel.contains(name())).toBe(false);
  ask('Rename to Renewals', '{"name":"Renewals"}');
  await findApply();
  fireEvent.keyDown(screen.getByTestId('thread-secondary-hide'), { key: 'Escape' });
  expect(screen.queryByRole('complementary', { name: 'Agent panel' })).toBeNull();
  expect(document.activeElement).toBe(button('Customize with AI'));
  fireEvent.click(button('Customize with AI'));
  fireEvent.click(await findApply());
  expect(name().value).toBe('Renewals');
  fireEvent.click(screen.getByTestId('thread-secondary-hide'));
  expect(screen.queryByRole('complementary', { name: 'Agent panel' })).toBeNull();
});

it('returns focus when the panel closes and Escape cancels the editor from its fields', () => {
  const { onCancel } = setup();
  const toggle = button('Customize with AI');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(toggle);
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(name(), { key: 'Escape' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(onCancel).not.toHaveBeenCalled();
  fireEvent.keyDown(name(), { key: 'Escape' });
  expect(onCancel).toHaveBeenCalledOnce();
});

it('expires a reply when the draft changes and preserves manual edits', async () => {
  setup();
  const pending = send('First try');
  fireEvent.change(name(), { target: { value: 'Manual revision' } });
  reply(pending!, '{"name":"First"}');
  expect(screen.getByRole('alert').textContent).toMatch(/current View draft/);
  expect(screen.queryByText('Apply to editor')).toBeNull();
  ask('Second try', '{"name":"Second"}');
  await findApply();
  fireEvent.change(name(), { target: { value: 'Another revision' } });
  expect(screen.queryByText('Apply to editor')).toBeNull();
  expect(screen.getByText(/The View draft changed/)).toBeTruthy();
  expect(name().value).toBe('Another revision');
});

it('requires a valid proposal from the current tab', async () => {
  setup();
  expect(() => send('   ')).toThrow('2,000 characters');
  expect(() => send('x'.repeat(2001))).toThrow('2,000 characters');
  review('I can help.');
  expect(screen.getByRole('alert').textContent).toMatch(/Ask the agent/);
  ask('Help me', '{}');
  expect(screen.getByRole('alert').textContent).toMatch(/No changes/);
  ask('Change Home', '{"home":"d42"}');
  expect(screen.getByRole('alert').textContent).toMatch(/unavailable sidebar item/);
  const otherTab = send('Rename my View');
  act(() => { thread.created!('another-thread'); });
  fireEvent.click(screen.getByTestId('thread-secondary-new-tab'));
  reply(otherTab!, '{"name":"Wrong tab"}');
  expect(screen.getByRole('alert').textContent).toMatch(/current View draft/);
  expect(name().value).toBe('Sales');
  ask('Rename my View', '{"name":"Ready"}');
  fireEvent.click(await findApply());
  expect(name().value).toBe('Ready');
});

it('invalidates a review when the bot directory changes', async () => {
  const { rerender, props } = setup();
  ask('Rename my view', '{"name":"Ready"}');
  await findApply();
  rerender(<ProfileEditor {...props} directory={{ ...directory, loading:true }} />);
  expect(screen.queryByText('Apply to editor')).toBeNull();
  expect(screen.getByText(/The View draft changed/)).toBeTruthy();
});

it('applies a Support bot and record context to a new personal copy', async () => {
  const support = { ...initial, id: 'sample/support', provider: 'sample/support', name: 'Support' };
  const bot = { id: 'triage', name: 'Case Triage', contributorId: 'directory', projectId: 'private-project' };
  const { onSave } = setup({ initial: support, mode: { key: support.provider, href: '/support',
    panel: { id: 'support', pluginId: 'sample', generation: 1, placement: 'unlisted', title: 'Support', icon: 'Headset',
      component: () => null, experimental_workMode: { sidebar: () => null } } }, duplicate: true, directory: { ...directory, bots: [bot] } });
  ask('Pin Case Triage and hide record context in this copy', '{"pin":["b0"],"showContext":false}');
  await findApply();
  expect(screen.getByRole('list', { name: 'Proposed changes' }).textContent).toContain('Pin Case Triage');
  expect(JSON.stringify(thread.input.mock.calls[0])).not.toContain('private-project');
  fireEvent.click(await findApply());
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Show record context' }).checked).toBe(false);
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(button('Create view'));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
    name: 'Support copy', showContext: false, pinnedBots: [{ contributorId: 'directory', botId: 'triage' }],
  }), false);
  expect(support.showContext).toBe(true);
});

it('expires a pending suggestion when a plugin destination disappears without losing manual edits', async () => {
  const { props, rerender } = setup();
  fireEvent.change(name(), { target: { value: 'Morning review' } });
  fireEvent.click(screen.getByLabelText('Show Accounts in sidebar'));
  const pending = send('Open on Pipeline');
  rerender(<ProfileEditor {...props} destinations={rows.filter(row => row.id !== 'pipeline')} />);
  reply(pending!, '{"home":"d1"}');
  expect(screen.queryByText('Apply to editor')).toBeNull();
  expect(screen.getByRole('alert').textContent).toMatch(/current View draft/);
  expect(name().value).toBe('Morning review');
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Show Accounts in sidebar' }).checked).toBe(false);
});

it('preserves a newly discovered destination while applying a reply to the original rows', async () => {
  const { props, rerender, onSave } = setup();
  const pending = send('Open on Pipeline');
  const plugin = { ...rows[0]!, id: 'calendar', label: 'Calendar', href: '/calendar' };
  rerender(<ProfileEditor {...props} destinations={[...props.destinations, plugin]} />);
  reply(pending!, '{"home":"d1","hide":["d2"]}');
  fireEvent.click(await findApply());
  fireEvent.click(button('Save view'));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ home: 'pipeline', destinations: expect.arrayContaining([
    expect.objectContaining({ id: 'accounts', visible: false }),
    expect.objectContaining({ id: 'calendar', visible: true }),
  ]) }), false);
});

it('undoes a mixed layout and restores context to the contributor the proposal changed', async () => {
  const provider = (title: string): PluginWorkMode => ({
    key: 'sample/' + title.toLowerCase(), href: '/sample/' + title, panel: {
      id: title, pluginId: 'sample', generation: 1, placement: 'unlisted', title, icon: 'Home',
      component: () => null, experimental_workMode: { sidebar: () => null, supportsRecordContext: true },
    },
  });
  const sales = provider('Sales');
  const support = provider('Support');
  setup({ initial: { ...initial, provider: 'engineering' }, modes: [sales, support],
    destinations: [{ ...rows[0]!, owner: sales }, { ...rows[1]!, owner: support, visible: false }] });
  ask('Add Pipeline and hide Sales record context', '{"show":["d1"],"showContext":false}');
  fireEvent.click(await findApply());
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Show Pipeline in sidebar' }).checked).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>('Show Sales record context').checked).toBe(false);
  expect(screen.getByLabelText<HTMLInputElement>('Show Support record context').checked).toBe(true);
  fireEvent.click(button('Undo AI changes'));
  expect(screen.getByLabelText<HTMLInputElement>('Show Sales record context').checked).toBe(true);
  expect(screen.queryByLabelText('Show Support record context')).toBeNull();
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Show Pipeline in sidebar' }).checked).toBe(false);
});

it('reviews the original page request and launches one personal plugin without changing the layout',async()=>{
  const page = {pluginId:'personal-agenda',projectId:'p1',name:'My agenda',revision:'a',starterRevision:'a'};
  const builder = {list:vi.fn().mockResolvedValue([]),get:vi.fn().mockResolvedValue(page),create:vi.fn().mockResolvedValue(page),
    launch:vi.fn().mockResolvedValue({threadId:'build-1'})};
  sessionStorage.clear();
  const {onSave} = setup({pageBuilder:builder});
  const instruction = 'Build a page called My agenda';
  ask(instruction, '{"createPage":"My agenda"}');
  fireEvent.click(await screen.findByRole('button',{name:'Build page'}));
  await screen.findByRole('link',{name:'Build thread'});
  expect(builder.launch).toHaveBeenCalledWith(page,instruction,'create','Sales',expect.any(String));
  expect(onSave).not.toHaveBeenCalled();
  ask('Group it by account', '{"editPage":"p0"}');
  fireEvent.click(await screen.findByRole('button',{name:'Update page'}));
  await act(async()=>{});
  expect(builder.launch).toHaveBeenLastCalledWith(page,'Group it by account','edit','Sales',expect.any(String));
  expect(builder.create).toHaveBeenCalledTimes(1);
});

it('reloads the personal page list after a service interruption and selects the recovered page', async () => {
  sessionStorage.clear();
  const page = { pluginId: 'local-agenda', projectId: 'p1', name: 'Team agenda', revision: 'initial', starterRevision: 'initial' };
  const builder = { list: vi.fn().mockRejectedValueOnce(new Error('Page list unavailable')).mockResolvedValue([page]),
    get: vi.fn().mockResolvedValue(page), create: vi.fn(), launch: vi.fn() };
  setup({ pageBuilder: builder });
  fireEvent.click(await screen.findByRole('button', { name: 'Reload pages' }));
  const picker = await screen.findByRole('button', { name: 'Your plugin pages' });
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole('option', { name: 'Team agenda' }));
  expect(await screen.findByRole('region', { name: 'Team agenda preview' })).toBeTruthy();
  expect(builder.list).toHaveBeenCalledTimes(2);
  expect(builder.create).not.toHaveBeenCalled();
});

it('retries a failed build using the existing page and launch request', async () => {
  sessionStorage.clear();
  const page = { pluginId: 'local-launch', projectId: 'p1', name: 'Launch', revision: 'initial', starterRevision: 'initial' };
  const builder = { list: vi.fn().mockResolvedValue([]), get: vi.fn().mockResolvedValue(page), create: vi.fn().mockResolvedValue(page),
    launch: vi.fn().mockRejectedValueOnce(new Error('Builder unavailable')).mockResolvedValueOnce({ threadId: 'thread-2' }) };
  setup({ pageBuilder: builder });
  ask('Build a launch checklist', JSON.stringify({ createPage: page.name }));
  fireEvent.click(await screen.findByRole('button', { name: 'Build page' }));
  expect(await screen.findByText('Builder unavailable')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry build' }));
  const link = await screen.findByRole('link', { name: 'Build thread' });
  expect(link.getAttribute('href')).toContain('thread-2');
  expect(builder.create).toHaveBeenCalledTimes(1);
  expect(builder.launch).toHaveBeenCalledTimes(2);
  expect(builder.launch.mock.calls[1]).toEqual(builder.launch.mock.calls[0]);
});
