// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LlmRunResult } from '@zana-ai/zcc-domain/llm';
import { requestViewCustomization } from '../../lib/product-client.js';
import type { PluginWorkMode } from '../../lib/work-mode.js';
import type { ProfileBotDirectory } from '../../lib/profile-bots.js';
import { ENGINEERING } from '../../lib/view-profiles.js';
import { ProfileEditor } from './ProfileEditor.js';

vi.mock('../../lib/product-client.js', () => ({ requestViewCustomization: vi.fn() }));
const request = vi.mocked(requestViewCustomization);
const directory: ProfileBotDirectory = { bots: [], providers: [], errors: [], loading: false, refresh() {} };
const initial = { ...ENGINEERING, id: 'sample/sales', name: 'Sales', provider: 'records', home: 'today', connectionId: 'org-private', showContext: true };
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
function ask(value: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'What would you like to change?' }), { target: { value } });
  fireEvent.click(button('Suggest changes'));
}
const success = (text: string): LlmRunResult => ({ ok: true, text, provider: 'claude-cli', ms: 1 });
const findApply = () => screen.findByRole('button', { name: 'Apply to editor' });
beforeEach(() => { request.mockReset(); localStorage.clear(); });
afterEach(cleanup);

it('previews the real editor draft, applies once, and saves alongside manual preferences', async () => {
  request.mockResolvedValue(success('{"home":"d1","hide":["d2"],"name":"Renewals"}'));
  const { onSave } = setup();
  const prompt = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'What would you like to change?' });
  expect(document.activeElement).toBe(prompt);
  expect(prompt.getAttribute('rows')).toBe('3');
  expect(document.getElementById(prompt.getAttribute('aria-describedby')!)?.textContent).toContain('Your AI provider receives your request');
  expect(button('Suggest changes').hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByLabelText('Default for new windows'));
  fireEvent.click(screen.getByLabelText('Show Pipeline in Basic'));
  ask('Focus on renewals.\nOpen on Pipeline.');
  await findApply();
  expect(request).toHaveBeenCalledTimes(1);
  const [instruction, context] = request.mock.calls[0]!;
  expect(instruction).toBe('Focus on renewals.\nOpen on Pipeline.');
  expect(context).not.toContain('org-private');
  expect(screen.getByRole('list', {name:'Proposed changes'}).textContent).toContain('Pipeline');
  expect(name().value).toBe('Sales');
  fireEvent.click(await findApply());
  expect(name().value).toBe('Renewals');
  expect(screen.getByRole<HTMLInputElement>('checkbox', {name:'Show Accounts in sidebar'}).checked).toBe(false);
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(button('Save view'));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
    name: 'Renewals', home: 'pipeline', connectionId: 'org-private',
    destinations: expect.arrayContaining([expect.objectContaining({ id: 'pipeline', basic: true })]),
  }), true);
});

it('dismisses, undoes to the previous manual draft, and cancels without saving', async () => {
  request.mockResolvedValue(success('{"name":"Renewals"}'));
  const { onSave, onCancel } = setup();
  fireEvent.change(name(), { target: { value: 'My draft' } });
  ask('Rename to Renewals');
  await findApply();
  fireEvent.click(button('Dismiss'));
  expect(name().value).toBe('My draft');
  fireEvent.click(button('Suggest changes'));
  fireEvent.click(await findApply());
  fireEvent.click(button('Undo AI changes'));
  expect(name().value).toBe('My draft');
  fireEvent.click(button('Suggest changes'));
  fireEvent.click(await findApply());
  fireEvent.click(screen.getByLabelText('Show Pipeline in Basic'));
  expect(screen.queryByText('Undo AI changes')).toBeNull();
  fireEvent.click(button('Cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onSave).not.toHaveBeenCalled();
});

it('discards pending responses when the request changes and expires proposals after manual edits', async () => {
  let resolve!: (result: LlmRunResult) => void;
  request.mockReturnValueOnce(new Promise(done => { resolve = done; })).mockResolvedValue(success('{"name":"Second"}'));
  setup();
  ask('First try');
  expect(button('Suggesting changes…').hasAttribute('disabled')).toBe(true);
  fireEvent.change(screen.getByLabelText('What would you like to change?'), { target: { value: 'Second try' } });
  await act(async () => resolve(success('{"name":"First"}')));
  expect(screen.queryByText('Proposed changes')).toBeNull();
  fireEvent.click(button('Suggest changes'));
  await findApply();
  fireEvent.change(name(), { target: { value: 'Manual revision' } });
  expect(screen.queryByText('Apply to editor')).toBeNull();
  expect(screen.getByText(/The view changed/)).toBeTruthy();
  expect(name().value).toBe('Manual revision');
});

it('explains empty, invalid and unavailable results and allows a new request', async () => {
  request.mockResolvedValueOnce(success('{}')).mockResolvedValueOnce(success('{"home":"d42"}'))
    .mockResolvedValueOnce({ ...success(''), ok:false, error: 'The view assistant is busy. Try again in a moment.' })
    .mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue(success('{"name":"Ready"}'));
  setup();
  ask('Help me');
  for (const [index, expected] of [/No changes/, /unavailable sidebar item/, /assistant is busy/, /Connection lost/].entries()) {
    if (index) fireEvent.click(button('Suggest changes'));
    expect((await screen.findByRole('alert')).textContent).toMatch(expected);
    expect(name().value).toBe('Sales');
    expect(screen.queryByText('Apply to editor')).toBeNull();
  }
  fireEvent.click(button('Suggest changes'));
  fireEvent.click(await findApply());
  expect(name().value).toBe('Ready');
});

it('invalidates a review when the bot directory changes', async () => {
  request.mockResolvedValue(success('{"name":"Ready"}'));
  const { rerender, props } = setup();
  ask('Rename my view');
  await findApply();
  rerender(<ProfileEditor {...props} directory={{ ...directory, loading:true }} />);
  expect(screen.queryByText('Apply to editor')).toBeNull();
  expect(screen.getByText(/The view changed/)).toBeTruthy();
});

it('applies a Support bot and record context to a new personal copy', async () => {
  const support = { ...initial, id: 'sample/support', provider: 'sample/support', name: 'Support' };
  const bot = { id: 'triage', name: 'Case Triage', contributorId: 'directory', projectId: 'private-project' };
  request.mockResolvedValue(success('{"pin":["b0"],"showContext":false}'));
  const { onSave } = setup({ initial: support, mode: { key: support.provider, href: '/support',
    panel: { id: 'support', pluginId: 'sample', generation: 1, placement: 'unlisted', title: 'Support', icon: 'Headset',
      component: () => null, experimental_workMode: { sidebar: () => null } } }, duplicate: true, directory: { ...directory, bots: [bot] } });
  ask('Pin Case Triage and hide record context in this copy');
  await findApply();
  expect(screen.getByRole('list', { name: 'Proposed changes' }).textContent).toContain('Pin Case Triage');
  expect(request.mock.calls[0]![1]).not.toContain('private-project');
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
  let resolve!: (result: LlmRunResult) => void;
  request.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const { props, rerender } = setup();
  fireEvent.change(name(), { target: { value: 'Morning review' } });
  fireEvent.click(screen.getByLabelText('Show Accounts in sidebar'));
  ask('Open on Pipeline');
  rerender(<ProfileEditor {...props} destinations={rows.filter(row => row.id !== 'pipeline')} />);
  await act(async () => resolve(success('{"home":"d1"}')));
  expect(screen.queryByText('Apply to editor')).toBeNull();
  expect(screen.getByText(/The view changed/)).toBeTruthy();
  expect(name().value).toBe('Morning review');
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Show Accounts in sidebar' }).checked).toBe(false);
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
  request.mockResolvedValue(success('{"show":["d1"],"showContext":false}'));
  setup({ initial: { ...initial, provider: 'engineering' }, modes: [sales, support],
    destinations: [{ ...rows[0]!, owner: sales }, { ...rows[1]!, owner: support, visible: false }] });
  ask('Add Pipeline and hide Sales record context');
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
  request.mockResolvedValue(success(JSON.stringify({createPage:'My agenda'})));
  ask(instruction);
  fireEvent.click(await screen.findByRole('button',{name:'Build page'}));
  await screen.findByRole('link',{name:'Build thread'});
  expect(builder.launch).toHaveBeenCalledWith(page,instruction,'create','Sales',expect.any(String));
  expect(onSave).not.toHaveBeenCalled();
  const draft = screen.getByRole('textbox',{name:'What would you like to change?'});
  fireEvent.change(draft,{target:{value:'Group it by account'}});
  request.mockResolvedValue(success(JSON.stringify({editPage:'p0'})));
  fireEvent.click(button('Suggest changes'));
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
  request.mockResolvedValue(success(JSON.stringify({ createPage: page.name })));
  ask('Build a launch checklist');
  fireEvent.click(await screen.findByRole('button', { name: 'Build page' }));
  expect(await screen.findByText('Builder unavailable')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry build' }));
  const link = await screen.findByRole('link', { name: 'Build thread' });
  expect(link.getAttribute('href')).toContain('thread-2');
  expect(builder.create).toHaveBeenCalledTimes(1);
  expect(builder.launch).toHaveBeenCalledTimes(2);
  expect(builder.launch.mock.calls[1]).toEqual(builder.launch.mock.calls[0]);
});
