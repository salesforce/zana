// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LlmRunResult } from '@zana-ai/zcc-domain/llm';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';
import { requestViewCustomization } from '../../lib/product-client.js';
import type { ProfileBotDirectory } from '../../lib/profile-bots.js';
import { ENGINEERING } from '../../lib/view-profiles.js';
import { clearPluginSlots, interpretPluginApp } from '../../plugins/plugin-slots.js';
import { ProfileEditor } from './ProfileEditor.js';

vi.mock('../../lib/product-client.js', () => ({ requestViewCustomization: vi.fn() }));
const request = vi.mocked(requestViewCustomization);
const directory: ProfileBotDirectory = { bots: [], providers: [], errors: [], loading: false, refresh() {} };
const initial = { ...ENGINEERING, id: 'sample/sales', name: 'Sales', provider: 'records', home: 'today', connectionId: 'org-private', showContext: true };
const rows = ['Today', 'Pipeline'].map(label => ({
  id: label.toLowerCase(), label, available: true, visible: true, href: '/' + label + '/org-private', icon: 'Home',
}));
const page = { pluginId: 'personal-agenda', projectId: 'p1', name: 'My agenda', revision: 'built', starterRevision: 'initial' };
const opener = 'Build or edit a plugin page';
const promptLabel = 'Describe the page or changes';

function setup(overrides: Partial<React.ComponentProps<typeof ProfileEditor>> = {}) {
  const onSave = vi.fn();
  const pageBuilder = {
    list: vi.fn().mockResolvedValue([]), get: vi.fn().mockResolvedValue(page), create: vi.fn().mockResolvedValue(page),
    launch: vi.fn().mockResolvedValue({ threadId: 'build-1' }),
  };
  const props = { initial, destinations: rows, directory, duplicate: false, focusPins: false, defaultId: 'another',
    pageBuilder, onCancel: vi.fn(), onDelete: vi.fn(), onSave, ...overrides };
  const view = render(<ProfileEditor {...props} />);
  const editor = screen.getByRole('region', { name: 'Customize view' });
  expect(within(editor).queryByRole('textbox', { name: promptLabel })).toBeNull();
  fireEvent.click(within(editor).getByRole('button', { name: opener, exact: true }));
  return { ...view, props, onSave, pageBuilder };
}

const button = (name: string) => screen.getByRole('button', { name, exact: true });
function ask(value: string) {
  fireEvent.change(screen.getByRole('textbox', { name: promptLabel }), { target: { value } });
  fireEvent.click(button('Suggest changes'));
}
const success = (text: string): LlmRunResult => ({ ok: true, text, provider: 'claude-cli', ms: 1 });
beforeEach(() => { request.mockReset(); localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); clearPluginSlots(page.pluginId); });

it('keeps page requests multiline and sends the projected draft context', async () => {
  setup();
  const prompt = screen.getByRole<HTMLTextAreaElement>('textbox', { name: promptLabel });
  expect(document.activeElement).toBe(prompt);
  expect(prompt.getAttribute('rows')).toBe('3');
  expect(document.getElementById(prompt.getAttribute('aria-describedby')!)?.textContent).toContain('Your AI provider receives your request');
  expect(button('Suggest changes').hasAttribute('disabled')).toBe(true);

  request.mockResolvedValue(success('{"createPage":"My agenda"}'));
  const instruction = 'Build a page called My agenda.\nGroup tasks by priority.';
  ask(instruction);
  await screen.findByRole('button', { name: 'Build page' });
  const [sent, context] = request.mock.calls[0]!;
  expect(sent).toBe(instruction);
  expect(context).not.toContain('org-private');
  expect(screen.queryByRole('button', { name: 'Apply to editor' })).toBeNull();
});

it('discards a page response when the request changes and expires a proposal after draft changes', async () => {
  let resolve!: (result: LlmRunResult) => void;
  request.mockReturnValueOnce(new Promise(done => { resolve = done; })).mockResolvedValue(success('{"createPage":"Fresh page"}'));
  setup();
  ask('Build a page for today');
  expect(button('Suggesting changes…').hasAttribute('disabled')).toBe(true);
  fireEvent.change(screen.getByRole('textbox', { name: promptLabel }), { target: { value: 'Build a page for tomorrow' } });
  await act(async () => resolve(success('{"createPage":"Outdated page"}')));
  expect(screen.queryByRole('button', { name: 'Build page' })).toBeNull();
  fireEvent.click(button('Suggest changes'));
  await screen.findByRole('button', { name: 'Build page' });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show Pipeline in Basic' }));
  expect(screen.getByRole('button', { name: 'Build page' })).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: 'Name', exact: true }), { target: { value: 'New view name' } });
  expect(screen.queryByRole('button', { name: 'Build page' })).toBeNull();
  expect(screen.getByText('The view or page list changed. Request a new suggestion.')).toBeTruthy();
});

it('explains an unavailable provider, an invalid page and a layout suggestion', async () => {
  request.mockResolvedValueOnce({ ...success(''), ok: false, error: 'The view assistant is busy.' })
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce(success('{"editPage":"p0"}'))
    .mockResolvedValue(success('{"name":"New name"}'));
  const { pageBuilder } = setup();
  ask('Help me');
  for (const [index, expected] of ['The view assistant is busy.', 'Connection lost',
    'This page is unavailable for editing.', 'Use Customize with AI to change the view layout.'].entries()) {
    if (index) fireEvent.click(button('Suggest changes'));
    expect((await screen.findByRole('alert')).textContent).toContain(expected);
  }
  expect(pageBuilder.create).not.toHaveBeenCalled();
  expect(pageBuilder.launch).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Build page' })).toBeNull();
});

it.each([
  { mode: 'Advanced', basic: false, action: 'Add to Sales', visible: true },
  { mode: 'Basic', basic: true, action: 'Add to Sales', visible: false },
  { mode: 'Advanced', basic: false, action: 'Make Basic home', visible: false },
] as const)('places a published page in $mode with $action and saves it with the View', async ({ basic, action, visible }) => {
  const destination = 'panel:' + page.pluginId + '/main';
  const makeHome = action === 'Make Basic home';
  interpretPluginApp(page.pluginId, definePluginApp(app => app.slots.navPanel({
    id: 'main', title: page.name, icon: 'List', component: () => <p>Tasks for today</p>,
  })));
  const pageBuilder = { list: vi.fn().mockResolvedValue([page]), get: vi.fn(), create: vi.fn(), launch: vi.fn() };
  const { onSave } = setup({ pageBuilder, routePageId: page.pluginId, basic,
    destinations: [...rows, { id: destination, label: page.name, available: true, visible: false, href: '/agenda', icon: 'List' }] });
  const place = await screen.findByRole('button', { name: action, exact: true });
  expect(place.hasAttribute('disabled')).toBe(false);
  fireEvent.click(place);
  expect(screen.getByText(makeHome ? 'Basic home selected. Save the view to apply it.' : 'Page added to the editor. Save the view to apply it.')).toBeTruthy();
  if (!makeHome) expect(button('Added to Sales').hasAttribute('disabled')).toBe(true);
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(button('Save view'));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
    basicHome: makeHome ? destination : undefined,
    destinations: expect.arrayContaining([expect.objectContaining({ id: destination, visible, ...(basic || makeHome ? { basic: true } : {}) })]),
  }), false);
});

it('reviews the original page request and launches one personal plugin without changing the layout',async()=>{
  const page = {pluginId:'personal-agenda',projectId:'p1',name:'My agenda',revision:'a',starterRevision:'a'};
  const builder = {list:vi.fn().mockResolvedValue([]),get:vi.fn().mockResolvedValue(page),create:vi.fn().mockResolvedValue(page),
    launch:vi.fn().mockResolvedValue({threadId:'build-1'})};
  const {onSave} = setup({pageBuilder:builder});
  const instruction = 'Build a page called My agenda';
  request.mockResolvedValue(success(JSON.stringify({createPage:'My agenda'})));
  ask(instruction);
  fireEvent.click(await screen.findByRole('button',{name:'Build page'}));
  await screen.findByRole('link',{name:'Build thread'});
  expect(builder.launch).toHaveBeenCalledWith(page,instruction,'create','Sales',expect.any(String));
  expect(onSave).not.toHaveBeenCalled();
  const draft = screen.getByRole('textbox',{name:promptLabel});
  fireEvent.change(draft,{target:{value:'Group it by account'}});
  request.mockResolvedValue(success(JSON.stringify({editPage:'p0'})));
  fireEvent.click(button('Suggest changes'));
  fireEvent.click(await screen.findByRole('button',{name:'Update page'}));
  await act(async()=>{});
  expect(builder.launch).toHaveBeenLastCalledWith(page,'Group it by account','edit','Sales',expect.any(String));
  expect(builder.create).toHaveBeenCalledTimes(1);
});

it('reloads the personal page list after a service interruption and selects the recovered page', async () => {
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
