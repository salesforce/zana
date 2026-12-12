// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BasicViewSidebarItems, WorkModeMenu, WorkModeEditor, WorkModeSidebar, ProfileSetup, useWorkModes, type BasicSidebarSection } from './WorkModes.js';
import { currentWindowProfile, profileCatalogue, openProfileLocation, profileLocation, readDefaultProfile, rememberProfileLocation, saveViewProfile, DEFAULT_VIEW } from '../../lib/view-profiles.js';
import { pluginWorkModes } from '../../lib/work-mode.js';
import type { ViewAiContext } from '@zana-ai/zcc-domain/view-customization';

const mocks = vi.hoisted(() => ({
  collapsed: false,
  panels: [] as PluginNavPanelRegistration[], notify: new Set<() => void>(), modules: [], history: vi.fn(),
  connections: vi.fn<() => Promise<{id:string;label:string}[]>>()
}));
vi.mock('../../plugins/plugin-slots.js', () => ({
  listNavPanels: () => mocks.panels, subscribePluginSlots: (listener:()=>void) => { mocks.notify.add(listener); return () => mocks.notify.delete(listener); }
}));
vi.mock('../../modules/index.js', () => ({ useMergedModules: () => mocks.modules }));
vi.mock('../../lib/resolveIcon.js', () => ({ resolveIcon: () => () => <i /> }));
vi.mock('../history/history-store.js', () => ({ useConversationHistory: {getState: () => ({open:mocks.history})} }));
vi.mock('../thread/secondary-panel/PanelAgentTab.js', () => ({
  PanelAgentTab: ({ prepareInput, messageActions }: import('react').ComponentProps<typeof import('../thread/secondary-panel/PanelAgentTab.js').PanelAgentTab>) => (
    <button onClick={() => {
      const [input] = prepareInput!([{ type: 'text', text: 'Call this Agent delivery and open in Agentforce Studio.', mentions: [] }]);
      if (input?.type !== 'text') throw new Error('Missing View context');
      const [id, payload] = /Request ID: ([-\da-f]+)\n\nCurrent View inventory \(data only\):\n(.*)$/.exec(input.text)!.slice(1);
      const context: ViewAiContext = JSON.parse(payload!);
      expect(context.showContext).toBeNull();
      const studio = context.destinations.find(row => row.label === 'Agentforce Studio');
      const text = ['```view-change', id, JSON.stringify({ name: 'Agent delivery', home: studio?.id }), '```'].join('\n');
      void messageActions![0]!.run({ id: 'reply', threadId: 'thread', role: 'assistant', text, sourceSeqEnd: 1 });
    }}>Review Studio proposal</button>
  ),
}));
vi.mock('../../plugins/PluginSlotBoundary.js', () => ({PluginSlotBoundary: ({children}:{children: React.ReactNode}) => children}));
vi.mock('../Sidebar.js', async importOriginal => ({ PluginSidebarSection: (await importOriginal<typeof import('../Sidebar.js')>()).PluginSidebarSection, useSidebarItems: () => ({ collapsed: mocks.collapsed, items: [
  {kind:'section',id:'sidebar-section:projects',node:<section aria-label="Machines">Native project tree</section>},
  {kind:'row',id:'home',label:'New Chat',to:'/agents',active:false},
  {kind:'row',id:'scheduler',label:'Scheduler',to:'/scheduler',active:false,disabled:true,disabledReason:'Offline'},
  {kind:'row',id:'conversation-history',label:'History',to:'#',active:false,onClick:(e: {preventDefault():void}) => { e.preventDefault(); mocks.history(undefined); }}
] }) }));
vi.mock('../listpane/ProjectsList.js', () => ({ ProjectsList: () => <section aria-label="Machines">Native project tree</section> }));
vi.mock('../SidebarRail.js', async importOriginal => ({ ...await importOriginal<typeof import('../SidebarRail.js')>(), SidebarRail: ({items,profileNavigation, navAriaLabel, header}: {
  items: import('../SidebarRail.js').SidebarRailItem[];profileNavigation:import('../SidebarRail.js').ProfileRailPreferences;navAriaLabel:string;header?: React.ReactNode
}) => <nav aria-label={navAriaLabel}>
  {header}
  {items.filter(row => !profileNavigation.hidden.includes(row.id)).map(row => row.kind === 'section' ? <div key={row.id} data-sidebar-section-id={row.id}>{row.node}</div> :
    <a href={row.to} key={row.id} onClick={e=>row.onClick?.(e)}>{row.label}</a>)}
  <button onClick={profileNavigation.customize}>Rail editor</button>
  <button onClick={() => profileNavigation.save(profileNavigation.order,['app:scheduler','accounts'])}>Hide accounts</button>
</nav>}));
const sales: PluginNavPanelRegistration = { pluginId:'salesforce',id:'sales',title:'Sales',icon:'Briefcase',generation:1,
  component:()=>null,placement:'unlisted',experimental_workMode:{
    destinations:[{id:'today',label:'Today'},{id:'pipeline',label:'Pipeline'},{id:'accounts',label:'Accounts'}],
    destinationPath: (id, org) => [id,org].filter(Boolean).join('~'),listConnections:mocks.connections,
    sidebar: ({ openPage, viewProfile }) => <div><button onClick={()=>openPage('record')}>Open record</button>
      <button onClick={()=>viewProfile?.setConnection('test-org')}>Set org</button></div>
  }
};
const mount = (href='/agents', enabled=true, ready=true) => render(<MemoryRouter initialEntries={[href]}><Harness enabled={enabled} ready={ready}/></MemoryRouter>);
function Harness({enabled,ready,launchedPage}: {enabled:boolean;ready:boolean;launchedPage?:boolean}) {
  const shell=useWorkModes(enabled,ready,false,launchedPage); const location=useLocation(); const navigate=useNavigate();
  return <><WorkModeMenu {...shell}/><WorkModeEditor {...shell}/>{shell.useProfileRail&&<WorkModeSidebar shell={shell} railVariant="expanded"/>}
    {shell.showSetup&&<ProfileSetup shell={shell}/>}
    <output data-testid="path">{location.pathname+location.search}</output><output data-testid="profile">{shell.profile.name}</output>
    <button onClick={()=>void navigate('/inbox')}>Inbox notification</button><button onClick={()=>void navigate(-1)}>History back</button></>;
}
const profileMenu=(name:string)=>fireEvent.click(screen.getByLabelText('View: '+name));
const button=(name:string)=>screen.getByRole('button',{name,exact:true});
const click=(name:string)=>fireEvent.click(button(name));
async function path(href:string) { await waitFor(()=> expect(screen.getByTestId('path').textContent).toBe(href)); }
beforeEach(()=>{ localStorage.clear();sessionStorage.clear();mocks.collapsed=false;mocks.panels=[sales];mocks.connections.mockReset().mockResolvedValue([{id:'test-org',label:'Test org'}]); });
afterEach(cleanup);

it('opens the primary assistant from the top of a personal View and keeps that View selected', async () => {
  const personal = { ...DEFAULT_VIEW, id: 'personal', name: 'Personal', home: 'app:agents' };
  saveViewProfile(personal);
  const open = vi.fn().mockResolvedValue('shared-conversation');
  mocks.panels.push({
    id: 'bots', pluginId: 'example', title: 'Bots', icon: 'Bot', generation: 1, component: () => null,
    experimental_profileBots: { open, list: async () => [
      { id: 'helper', name: 'Helper', projectId: 'p1' },
      { id: 'primary', name: 'Zana', projectId: 'p1', primaryInBasic: true, mainThreadId: 'shared-conversation' }
    ] }
  });
  render(<MemoryRouter initialEntries={[{ pathname: '/agents', state: { viewProfileId: personal.id } }]}>
    <Harness enabled ready />
  </MemoryRouter>);
  const sidebar = await screen.findByRole('navigation', { name: 'Personal navigation' });
  const assistant = await within(sidebar).findByRole('button', { name: 'Zana', description: 'Your super agent', exact: true });
  expect(sidebar.firstElementChild).toBe(assistant);
  fireEvent.click(assistant);
  await path('/threads/shared-conversation');
  expect(open).toHaveBeenCalledWith('example', 'primary');
  expect(assistant.getAttribute('aria-current')).toBe('page');
  expect(screen.getByTestId('profile').textContent).toBe('Personal');
});

it('keeps a foreign plugin page open in a personal View without saving it as the View location', async () => {
  const personal = { ...DEFAULT_VIEW, id: 'personal', name: 'Personal', home: 'app:agents' };
  saveViewProfile(personal);
  rememberProfileLocation(personal.id, '/agents');
  const pathname = '/plugins/salesforce/sales/pipeline';
  render(<MemoryRouter initialEntries={[{ pathname, state: { viewProfileId: personal.id } }]}>
    <Harness enabled ready launchedPage />
  </MemoryRouter>);
  await path(pathname);
  expect(await screen.findByLabelText('View: Personal')).toBeTruthy();
  expect(profileLocation(personal.id)).toBe('/agents');
});

it('keeps the page open in Default when a legacy window upgrades from a Salesforce View', async () => {
  sessionStorage.setItem('zcc.current-view-profile.v1', 'salesforce/sales');
  const href = '/plugins/salesforce/sales/pipeline';
  rememberProfileLocation('salesforce/sales', href);
  mount(href);
  await path(href);
  expect(await screen.findByLabelText('View: Default')).toBeTruthy();
  expect(currentWindowProfile()).toBe('default');
  profileMenu('Default');
  click('Sales');
  expect(await screen.findByLabelText('View: Sales')).toBeTruthy();
  await path(href);
});

it('discards a view draft when navigating away and keeps it closed on Back', async () => {
  mount();
  profileMenu('Default');
  click('Customize view');
  const editor = screen.getByRole('region', { name: 'Customize view' });
  fireEvent.change(within(editor).getByRole('textbox', { name: 'Name' }), { target: { value: 'Unsaved view' } });
  click('Inbox notification');
  await path('/inbox');
  expect(screen.queryByRole('region', { name: 'Customize view' })).toBeNull();
  click('History back');
  await path('/agents');
  expect(screen.queryByRole('region', { name: 'Customize view' })).toBeNull();
  profileMenu('Default');
  click('Customize view');
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' }).value).toBe('Default');
});

it('keeps Basic chat-first and applies only the checked page shortcuts', async () => {
  const section: BasicSidebarSection = {
    id: 'basic-section:conversations',
    render: interaction => <button {...interaction?.dragHandle}>Conversations</button>,
  };
  function BasicHome() {
    const shell = useWorkModes(true, true, true);
    const { pathname } = useLocation();
    const [searching, setSearching] = useState(false);
    return <><WorkModeMenu {...shell} /><WorkModeEditor {...shell} /><aside aria-label="Basic sidebar">
      <BasicViewSidebarItems shell={shell} searching={searching} sections={[section]} /></aside>
      <button onClick={() => setSearching(value => !value)}>Toggle search</button><output data-testid="basic-path">{pathname}</output></>;
  }
  render(<MemoryRouter initialEntries={['/']}><BasicHome /></MemoryRouter>);
  expect(screen.queryByText('View shortcuts')).toBeNull();
  expect(screen.getByTestId('basic-path').textContent).toBe('/');
  profileMenu('Default'); click('Customize view');
  const editor = screen.getByRole('region', { name: 'Customize view' });
  expect(within(editor).getByRole('tab', { name: 'Basic', selected: true })).toBeTruthy();
  const sidebar = within(editor).getByRole('tabpanel', { name: 'Basic' });
  expect(within(sidebar).queryByRole('checkbox', { name: /Show Machines.* in Basic/ })).toBeNull();
  fireEvent.click(within(sidebar).getByRole('checkbox', { name: 'Show Inbox in Basic' }));
  fireEvent.click(within(sidebar).getByRole('checkbox', { name: 'Show Scheduler in Basic' }));
  fireEvent.click(within(sidebar).getByRole('button', { name: 'Move Scheduler up' }));
  fireEvent.click(within(sidebar).getByRole('button', { name: 'Move Conversations up' }));
  click('Save view');
  const shortcuts = await screen.findByRole('complementary', { name: 'Basic sidebar' });
  expect(within(shortcuts).queryByRole('link', { name: 'Agents' })).toBeNull();
  expect(screen.queryByText('View shortcuts')).toBeNull();
  expect(Array.from(shortcuts.querySelectorAll('[data-basic-sidebar-item], [data-sortable-sidebar-section-id]'),
    child => child.getAttribute('data-basic-sidebar-item') ?? child.getAttribute('data-sortable-sidebar-section-id')))
    .toEqual(['app:scheduler', 'basic-section:conversations', 'app:inbox']);
  expect(within(shortcuts).getByRole('button', { name: 'Conversations' }).getAttribute('aria-roledescription')).toBe('sortable');
  expect(within(shortcuts).getByRole('link', { name: 'Scheduler' }).getAttribute('aria-roledescription')).toBe('sortable');
  click('Toggle search');
  expect(within(shortcuts).queryAllByRole('link')).toHaveLength(0);
  expect(within(shortcuts).getByRole('button', { name: 'Conversations' }).getAttribute('aria-roledescription')).toBeNull();
  click('Toggle search');
  const scheduler = within(shortcuts).getByRole('link', { name: 'Scheduler' });
  expect(scheduler.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(scheduler);
  expect(screen.getByTestId('basic-path').textContent).toBe('/');
  fireEvent.click(within(shortcuts).getByRole('link', { name: 'Inbox' }));
  expect(screen.getByTestId('basic-path').textContent).toBe('/inbox');
});

it('saves the Basic order from the sidebar without changing the existing Advanced order', () => {
  const order = ['app:scheduler', 'basic-section:conversations'];
  function BasicRail() {
    const shell = useWorkModes(true, true, true);
    return <button onClick={() => shell.saveBasicSidebarOrder(order)}>Move Basic shortcuts</button>;
  }
  render(<MemoryRouter><BasicRail /></MemoryRouter>);
  click('Move Basic shortcuts');
  const engineering = profileCatalogue().find(view => view.id === DEFAULT_VIEW.id)!;
  expect(engineering.basicSidebarOrder).toEqual(order);
  expect(engineering.home).toEqual(DEFAULT_VIEW.home);
  const savedAdvanced = engineering.destinations;
  click('Move Basic shortcuts');
  expect(profileCatalogue().find(view => view.id === DEFAULT_VIEW.id)?.destinations).toEqual(savedAdvanced);
});

it('shows installed role suggestions, opens a general chat and edits only the current profile',async()=>{
  const open=vi.fn().mockResolvedValue('bot-main');
  const directory: PluginNavPanelRegistration={id:'directory',pluginId:'sample',generation:1,title:'Bot directory',icon:'Bot',component:()=>null,
    experimental_profileBots:{open,list:async()=>[
      {id:'a',name:'Prep',projectId:'project',suggestedProfiles:['salesforce/sales']},
      {id:'b',name:'Plans',projectId:'project'},
      {id:'c',name:'Other bot',projectId:'project'}
    ]}};
  mocks.panels=[sales,directory];
  mount(); profileMenu('Default');click('Sales'); await path('/plugins/salesforce/sales/today');
  await screen.findByRole('button',{name:'Prep',exact:true});
  expect(screen.getByRole('link',{name:'All bots'}).getAttribute('href')).toBe('/plugins/sample/directory');
  click('Pinned only');
  click('Edit pinned bots');fireEvent.change(screen.getByLabelText('Find bots to pin'),{target:{value:'plan'}});
  expect(screen.queryByRole('button',{name:'Pin Other bot'})).toBeNull();
  click('Pin Plans');click('Move Plans up');click('Cancel');expect(screen.queryByRole('button',{name:'Plans',exact:true})).toBeNull();
  click('Edit pinned bots');click('Pin Plans');click('Move Plans up');click('Save view');
  const key='salesforce/sales';
  expect(profileCatalogue().find(p=>p.id===key)?.pinnedBots).toEqual([{contributorId:'sample',botId:'b'},{contributorId:'sample',botId:'a'}]);
  click('Plans');await waitFor(()=>expect(open).toHaveBeenCalledWith('sample','b'));
  await waitFor(()=>expect(screen.getByTestId('path').textContent).toContain('bot-main'));
  profileMenu('Sales');click('Default');
  expect(screen.queryByRole('button',{name:'Prep',exact:true})).toBeNull();
  profileMenu('Default');click('Sales');click('Edit pinned bots');click('Unpin Plans');click('Unpin Prep');click('Save view');
  expect(profileCatalogue([]).find(p=>p.id===key)?.pinnedBots).toEqual([]);
  click('Edit pinned bots'); click('Restore suggestions');click('Save view');
  expect(profileCatalogue([]).find(p=>p.id===key)?.pinnedBots).toBeUndefined();await screen.findByRole('button',{name:'Prep',exact:true});
});

it('restores record and Engineering locations, activates a same-turn external request, and preserves the org binding',async()=>{
  mount();
  profileMenu('Default');click('Sales');await path('/plugins/salesforce/sales/today');
  click('Set org');
  expect(profileCatalogue().find(p=>p.name==='Sales')?.connectionId).toBe('test-org');
  click('Open record');await path('/plugins/salesforce/sales/record');
  profileMenu('Sales');click('Default');await path('/agents');
  act(()=>{expect(openProfileLocation('salesforce/sales')).toBe(true);});
  await path('/plugins/salesforce/sales/record');
  act(()=>{expect(openProfileLocation('bogus')).toBe(false);expect(openProfileLocation('default','/inbox?item=x')).toBe(true);});
  await path('/inbox?item=x');
  expect(profileLocation('salesforce/sales')).toBe('/plugins/salesforce/sales/record');
});

it('duplicates, edits, hides, reorders, binds and deletes a personal profile independently',async()=>{
  mount('/plugins/salesforce/sales/today');
  profileMenu('Sales');click('Duplicate view');
  const dialog=screen.getByRole('region',{name:'Duplicate view'});
  fireEvent.change(within(dialog).getByLabelText('Name'),{target:{value:'Deal review'}});
  const home = within(dialog).getByRole('button', { name: 'Home' });
  fireEvent.keyDown(home, { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('listbox', { name: 'Home' }), { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(document.activeElement).toBe(home);
  fireEvent.click(home);
  fireEvent.click(screen.getByRole('option', { name: 'Pipeline' }));
  await waitFor(()=>expect(within(dialog).getByLabelText('Connection').hasAttribute('disabled')).toBe(false));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Connection' }));
  expect(screen.getByRole('option', { name: 'Choose later', selected: true })).toBeTruthy();
  fireEvent.click(screen.getByRole('option', { name: 'Test org' }));
  const advancedSidebar = within(dialog).getByRole('tabpanel', { name: 'Advanced' });
  fireEvent.click(within(advancedSidebar).getByRole('button', { name: 'Move Pipeline up' }));
  fireEvent.click(within(advancedSidebar).getByRole('button', { name: 'Move Pipeline down' }));
  fireEvent.click(within(advancedSidebar).getByRole('button', { name: 'Move Pipeline up' }));
  fireEvent.click(within(advancedSidebar).getByRole('button', { name: 'Move New Chat down' }));
  fireEvent.click(within(dialog).getByLabelText('Show Accounts in sidebar'));
  fireEvent.click(within(dialog).getByLabelText('Show record context'));
  fireEvent.click(within(dialog).getByLabelText('Default for new windows'));
  click('Create view');
  await path('/plugins/salesforce/sales/pipeline~test-org');
  const copy=profileCatalogue().find(p=>p.name==='Deal review')!;
  expect(copy.id).toBe(readDefaultProfile());expect(copy.showContext).toBe(false);
  expect(copy.destinations.slice(0, 2).map(row => row.id)).toEqual(['pipeline', 'app:new']);
  expect(copy.destinations.find(row=>row.id==='accounts')?.visible).toBe(false);
  expect(screen.queryByRole('link',{name:'Accounts'})).toBeNull();
  click('Hide accounts');click('Rail editor');
  click('Delete view');click('Keep view');click('Delete view');click('Confirm delete');
  await path('/agents');
  expect(readDefaultProfile()).toBe('default');
  expect(profileCatalogue([]).some(p=>p.name==='Deal review')).toBe(false);
});

it('can clear a connection which the provider no longer lists', async () => {
  const profile = profileCatalogue().find(row => row.name === 'Sales')!;
  saveViewProfile({ ...profile, connectionId: 'archived-org' }, true);
  mount('/');
  await path('/plugins/salesforce/sales/today~archived-org');
  profileMenu('Sales');
  click('Customize view');
  const connection = screen.getByRole('button', { name: 'Connection' });
  await waitFor(() => expect(connection.hasAttribute('disabled')).toBe(false));
  fireEvent.click(connection);
  expect(screen.getByRole('option', { name: 'archived-org', selected: true })).toBeTruthy();
  fireEvent.click(screen.getByRole('option', { name: 'Choose later' }));
  click('Save view');
  expect(profileCatalogue().find(row => row.id === profile.id)?.connectionId).toBeUndefined();
});

it('saves a sidebar removal to the current View while a duplicate draft is open', () => {
  mount('/plugins/salesforce/sales/today');
  profileMenu('Sales');
  click('Duplicate view');
  click('Hide accounts');
  const profiles = profileCatalogue(pluginWorkModes([sales]));
  expect(profiles.some(profile => profile.id.startsWith('local-'))).toBe(false);
  expect(profiles.find(profile => profile.name === 'Sales')?.destinations.find(row => row.id === 'accounts')?.visible).toBe(false);
  expect(screen.getByRole('region', { name: 'Duplicate view' })).toBeTruthy();
});

it('keeps profiles usable pending setup, recovers when the provider loads and handles live removal',async()=>{
  const saved = profileCatalogue(pluginWorkModes([sales])).find(profile => profile.name === 'Sales')!;
  saveViewProfile(saved);
  mocks.panels=[];
  mount();profileMenu('Default');click('Sales');
  await path('/extensions/plugins?profileSetup=1');
  expect(screen.getByRole('heading',{name:'Set up Sales'})).toBeTruthy();
  expect(screen.getByRole('link',{name:'Open plugin'}).getAttribute('href')).toBe('/extensions/plugins/salesforce');
  expect(profileLocation('salesforce/sales')).toBeUndefined();
  act(()=>{mocks.panels=[sales];mocks.notify.forEach(fn=>fn());});
  await path('/plugins/salesforce/sales/today');
  act(()=>{mocks.panels=[];mocks.notify.forEach(fn=>fn());});
  await path('/extensions/plugins?profileSetup=1');
  click('Back to Default');await path('/agents');
  profileMenu('Default');click('Browse views');await path('/extensions/plugins/browse?collection=views');
});

it('uses configured default in a new window, supports listing retries and detects concurrent editing',async()=>{
  const deal=profileCatalogue().find(p=>p.name==='Sales')!;
  saveViewProfile({...deal,home:'pipeline',connectionId:'old'},true);
  mocks.connections.mockRejectedValueOnce(new Error('offline'));
  mount('/');
  await path('/plugins/salesforce/sales/pipeline~old');
  profileMenu('Sales');click('Customize view');
  await screen.findByRole('alert');click('Retry');
  await waitFor(()=>expect(screen.getByLabelText('Connection').hasAttribute('disabled')).toBe(false));
  act(()=>saveViewProfile({...deal,name:'Sales team'}));
  click('Save view');
  expect(screen.getByRole('alert').textContent).toContain('changed in another window');
  click('Cancel');
  profileMenu('Sales team');click('Customize view');fireEvent.change(screen.getByLabelText('Name'),{target:{value:''}});
  expect(button('Save view').hasAttribute('disabled')).toBe(true);
});

it('commits an explicit per-window choice while plugin registration is still pending',async()=>{
  mount('/agents',true,false);
  expect(currentWindowProfile()).toBe('default');
  profileMenu('Default');click('Sales');
  expect(currentWindowProfile()).toBe('salesforce/sales');
  expect(screen.getByTestId('profile').textContent).toBe('Sales');
  profileMenu('Sales');click('Default');
  expect(currentWindowProfile()).toBe('default');
});

it('uses an existing deep link before plugin registration, limits external profile opens to enabled windows and keeps native Engineering copies',async()=>{
  const view=mount('/agents',false);
  act(()=>{expect(openProfileLocation('salesforce/sales')).toBe(false);});
  view.unmount();
  saveViewProfile({...DEFAULT_VIEW,id:'local-build',name:'Build'},true);
  mount('/agents');
  expect(screen.getByText('Native project tree')).toBeTruthy();
  profileMenu('Build');fireEvent.keyDown(screen.getByLabelText('View: Build'),{key:'Escape'});
  expect(screen.getByLabelText('View: Build').parentElement?.hasAttribute('open')).toBe(false);
  profileMenu('Build');fireEvent.pointerDown(document.body);
  expect(screen.getByLabelText('View: Build').parentElement?.hasAttribute('open')).toBe(false);
});

it('offers installed Salesforce starters while FDE is paused', () => {
  mocks.panels = [sales, { ...sales, id: 'support', title: 'Support' }];
  mount();
  profileMenu('Default');
  expect(screen.getByRole('button', { name: 'Sales', exact: true })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Support', exact: true })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'FDE', exact: true })).toBeNull();
});

it('opens borrowed sidebar records in the current view with isolated paths and connections', async () => {
  const provider = (id: string): PluginNavPanelRegistration => ({
    pluginId: 'sample', id, title: id, icon: 'Folder', component: () => null, placement: 'unlisted', generation: 1,
    experimental_workMode: {
      destinations: [{ id: 'overview', label: 'Overview' }],
      sidebar: ({ subPath, openPage, viewProfile, active }) => <section aria-label={id} data-active={active}>
        <output>{viewProfile?.connectionId} / {subPath}</output>
        <button onClick={() => openPage('record/selected')}>Open {id} record</button>
        <button onClick={() => openPage('../outside')}>Invalid {id} path</button>
        <button onClick={() => openPage()}>Open {id} home</button>
      </section>,
    },
  });
  mocks.panels = [provider('accounts'), provider('cases')];
  saveViewProfile({ ...DEFAULT_VIEW, id: 'local-my-desk', name: 'My desk', home: 'mode:sample/accounts/overview', destinations: [
    { id: 'mode:sample/accounts/overview', visible: true }, { id: 'mode:sample/cases/overview', visible: true },
    { id: 'section:sample/cases', visible: true }, { id: 'section:sample/accounts', visible: true },
    { id: 'collection:projects', visible: false },
  ], providerSettings: {
    'sample/accounts': { connectionId: 'north' }, 'sample/cases': { connectionId: 'south' },
  } }, true);
  mount('/agents');
  expect(screen.getByRole('link', { name: 'Overview (accounts)' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Overview (cases)' })).toBeTruthy();
  const sections = screen.getAllByRole('region');
  expect(sections.map(el => el.getAttribute('aria-label'))).toEqual(['cases', 'accounts']);
  expect(within(sections[0]!).getByRole('status').textContent).toBe('south / ');
  expect(sections.every(el => el.dataset.active === 'false')).toBe(true);
  click('Open accounts record');
  await path('/plugins/sample/accounts/record/selected');
  expect(screen.getByRole('region', {name:'accounts'}).dataset.active).toBe('true');
  expect(screen.getByRole('region', {name:'cases'}).dataset.active).toBe('false');
  expect(screen.getByTestId('profile').textContent).toBe('My desk');
  expect(within(screen.getByRole('region', {name:'accounts'})).getByRole('status').textContent).toBe('north / record/selected');
  expect(within(screen.getByRole('region', {name:'cases'})).getByRole('status').textContent).toBe('south / ');
  click('Invalid cases path');
  await path('/plugins/sample/accounts/record/selected');
  click('Open cases record');
  await path('/plugins/sample/cases/record/selected');
  expect(within(screen.getByRole('region', {name:'accounts'})).getByRole('status').textContent).toBe('north / ');
  click('Open cases home');
  await path('/plugins/sample/cases');
  expect(screen.getByRole('region', {name:'cases'}).dataset.active).toBe('true');
});

it('recovers an unloaded primary provider with a custom path and skips a section without a renderer', async () => {
  const alias = { ...sales, path: 'sales-desk', experimental_workMode: { ...sales.experimental_workMode!,
    supportsRecordContext: false, sidebarLabel: 'Sales records', sidebar: undefined } };
  mocks.panels = [alias];
  saveViewProfile(profileCatalogue(pluginWorkModes([alias])).find(profile => profile.name === 'Sales')!);
  mount();
  profileMenu('Default'); click('Sales');
  await path('/plugins/salesforce/sales-desk/today');
  const rail = screen.getByRole('navigation', { name: 'Sales navigation' });
  expect(rail.querySelector('[data-sidebar-section-id="section:salesforce/sales"]')).toBeNull();
  act(() => { mocks.panels = []; mocks.notify.forEach(fn => fn()); });
  await path('/extensions/plugins?profileSetup=1');
  act(() => { mocks.panels = [alias]; mocks.notify.forEach(fn => fn()); });
  await path('/plugins/salesforce/sales-desk/today');
});

it('recovers a missing borrowed page and keeps Back in the edited view after its contributor is removed', async () => {
  const borrowed = { ...DEFAULT_VIEW, id: 'local-agent', name: 'Customer engineering',
    home: 'app:inbox', pinnedBots: [], destinations: [{ id: 'app:inbox', visible: true },
      { id: 'mode:salesforce/sales/today', visible: true }, { id: 'section:salesforce/sales', visible: true }] };
  saveViewProfile(borrowed);
  mocks.panels = [{ ...sales, path: 'unique-sales-path' }];
  mount();
  profileMenu('Default'); click('Customer engineering');
  await path('/inbox'); click('Open record');
  await path('/plugins/salesforce/unique-sales-path/record');
  act(() => { mocks.panels = []; mocks.notify.forEach(fn => fn()); });
  await path('/extensions/plugins?profileDestination=mode%3Asalesforce%2Fsales%2Ftoday');
  const setup = screen.getByRole('heading', {name:'Set up Customer engineering'}).closest('section')!;
  fireEvent.click(within(setup).getByRole('button', {name:'Customize view'}));
  expect(screen.getByRole('region', {name:'Customize view'})).toBeTruthy();
  click('Cancel');
  act(() => { mocks.panels = [{ ...sales, path: 'unique-sales-path' }]; mocks.notify.forEach(fn => fn()); });
  await path('/plugins/salesforce/unique-sales-path/today');
  click('Inbox notification'); await path('/inbox');
  act(() => { saveViewProfile({ ...borrowed, destinations: [borrowed.destinations[0]!] }); });
  click('History back');
  await path('/inbox');
  expect(screen.getByTestId('profile').textContent).toBe('Customer engineering');
});

it('opens an explicitly saved Basic home on entry and leaves later New Chat navigation alone', async () => {
  saveViewProfile({...DEFAULT_VIEW, basicHome:'app:scheduler',
    destinations:DEFAULT_VIEW.destinations.map(row=>({...row, basic:row.id==='app:inbox'||row.id==='app:scheduler'}))});
  function Probe() {
    useWorkModes(true, true, true);
    const {pathname} = useLocation();
    const navigate = useNavigate();
    return <><output data-testid="path">{pathname}</output><button onClick={()=>navigate('/')}>New conversation</button></>;
  }
  render(<MemoryRouter initialEntries={['/?ui=basic']}><Probe/></MemoryRouter>);
  await path('/scheduler');
  click('New conversation');await path('/');
  act(() => { openProfileLocation('default', '/inbox'); });
  await path('/inbox');
  act(() => { openProfileLocation('default', '/plugins/unavailable/main'); });
  await path('/scheduler');
});

it('keeps collapsed global navigation collapsed when switching views, and restores the active view when expanded', async () => {
  mocks.collapsed = true;
  const ui = mount();
  profileMenu('Default'); click('Sales');
  await path('/plugins/salesforce/sales/today');
  expect(screen.queryByRole('navigation', {name:'Sales navigation'})).toBeNull();
  mocks.collapsed = false;
  ui.rerender(<MemoryRouter><Harness enabled ready /></MemoryRouter>);
  const rail = screen.getByRole('navigation', {name:'Sales navigation'});
  expect(within(rail).getByRole('link', {name:'Pipeline'}).getAttribute('href')).toBe('/plugins/salesforce/sales/pipeline');
});

it('renders the provider collection in the selected view and edits that view’s pins without losing changes from another window', async () => {
  const collection: NonNullable<PluginNavPanelRegistration['experimental_sidebarSection']> = ({viewPins, panelLink}) =>
    <section aria-label="Directory collection">{panelLink}<output data-testid="pins">{viewPins?.ids.join(',')}</output>
      <button onClick={() => viewPins?.set('scout', true)}>Pin Scout</button>
      <button onClick={() => viewPins?.set('scout', false)}>Unpin Scout</button>
      <button onClick={viewPins?.edit}>Manage pins</button>
      <output data-testid="can-pin">{String(viewPins?.canAdd)}</output>
    </section>;
  let release!: (bots: []) => void;
  const pending = new Promise<[]>(resolve => { release = resolve; });
  mocks.panels = [sales, {pluginId: 'crew', id: 'directory', title: 'Directory', icon: 'Bot', generation: 1, component: () => null,
    experimental_profileBots: {list: () => pending, open: async () => 'home'}, experimental_sidebarSection: collection}];
  mount(); profileMenu('Default'); click('Sales');
  const salesProfile = () => profileCatalogue().find(row => row.name === 'Sales')!;
  await screen.findByRole('region', {name: 'Directory collection'});
  expect(screen.getByRole('link', {name: 'All bots'}).getAttribute('href')).toBe('/plugins/crew/directory');
  expect(screen.getByTestId('can-pin').textContent).toBe('false');
  click('Pin Scout');
  expect(salesProfile().pinnedBots).toBeUndefined();
  await act(async () => release([]));
  expect(screen.getByTestId('can-pin').textContent).toBe('true');
  const foreign = {contributorId: 'other', botId: 'scout'};
  act(() => saveViewProfile({...salesProfile(), pinnedBots: [foreign]}));
  click('Pin Scout'); click('Pin Scout');
  expect(salesProfile().pinnedBots).toEqual([foreign, {contributorId: 'crew', botId: 'scout'}]);
  expect(screen.getByTestId('pins').textContent).toBe('scout');
  click('Unpin Scout'); click('Unpin Scout');
  expect(salesProfile().pinnedBots).toEqual([foreign]);
  const full = Array.from({length: 12}, (_, id) => ({contributorId: 'crew', botId: String(id)}));
  act(() => saveViewProfile({...salesProfile(), pinnedBots: full}));
  expect(screen.getByTestId('can-pin').textContent).toBe('false');
  click('Pin Scout');
  expect(salesProfile().pinnedBots).toEqual(full);
  click('Manage pins');
  expect(screen.getByRole('region', { name: 'Customize view' })).toBeTruthy();
});

it('saves a sidebar removal to the current View while a duplicate draft is open', () => {
  mount('/plugins/salesforce/sales/today');
  profileMenu('Sales');
  click('Duplicate view');
  click('Hide accounts');
  const profiles = profileCatalogue();
  expect(profiles.some(profile => profile.id.startsWith('local-'))).toBe(false);
  expect(profiles.find(profile => profile.name === 'Sales')?.destinations.find(row => row.id === 'accounts')?.visible).toBe(false);
  expect(screen.getByRole('region', { name: 'Duplicate view' })).toBeTruthy();
});

it('opens the full View list directly and manages visibility and deletion', () => {
  saveViewProfile({ ...DEFAULT_VIEW, id: 'local-fde', name: 'FDE' });
  mount();
  profileMenu('Default');
  click('Manage Views');
  let manager = screen.getByRole('region', { name: 'Manage Views' });
  const statusOf = (name: string) => within(within(manager).getByText(name, { exact: true }).closest('li')!).getByRole('status').textContent;
  expect(within(manager).getByText(/Built-in · Current/)).toBeTruthy();
  expect(within(manager).queryByRole('button', { name: /Hide Default/ })).toBeNull();
  expect(within(manager).getByText('Plugin · salesforce')).toBeTruthy();
  expect(statusOf('Default')).toBe('Visible');
  expect(statusOf('Sales')).toBe('Visible');

  click('Hide Sales (Plugin)');
  click('Hide FDE (Personal)');
  expect(statusOf('FDE')).toBe('Hidden');
  expect(statusOf('Sales')).toBe('Hidden');
  click('Close');
  profileMenu('Default');
  expect(screen.queryByRole('button', { name: 'Sales', exact: true })).toBeNull();
  expect(screen.queryByRole('button', { name: 'FDE', exact: true })).toBeNull();

  click('Manage Views 2 hidden');
  manager = screen.getByRole('region', { name: 'Manage Views' });
  click('Show Sales (Plugin)');
  expect(statusOf('Sales')).toBe('Visible');
  click('More actions for FDE (Personal)');
  click('Delete FDE');
  click('Keep View');
  expect(statusOf('FDE')).toBe('Hidden');
  click('Delete FDE');
  click('Confirm delete');
  expect(within(manager).queryByText('FDE')).toBeNull();
  expect(currentWindowProfile()).toBe(DEFAULT_VIEW.id);
  fireEvent.keyDown(manager, { key: 'Escape' });
  expect(screen.queryByRole('region', { name: 'Manage Views' })).toBeNull();
  profileMenu('Default');
  expect(button('Sales')).toBeTruthy();
});

it('edits, duplicates, and chooses a startup View without activating it', async () => {
  saveViewProfile({ ...DEFAULT_VIEW, id: 'local-fde', name: 'FDE' });
  mount();
  profileMenu('Default');
  click('Manage Views');
  click('Customize FDE (Personal)');
  expect(screen.getByLabelText('View: Default')).toBeTruthy();
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'FDE');
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Field delivery' } });
  click('Save view');
  const manager = screen.getByRole('region', { name: 'Manage Views' });
  expect(within(manager).getByText('Field delivery')).toBeTruthy();
  click('Customize Field delivery (Personal)');
  click('Back to Views');

  click('More actions for Field delivery (Personal)');
  click('Set as startup View');
  expect(readDefaultProfile()).toBe('local-fde');
  expect(screen.getByText('Personal · Opens on startup')).toBeTruthy();
  click('More actions for Field delivery (Personal)');
  click('Duplicate');
  click('Create view');
  expect(within(screen.getByRole('region', { name: 'Manage Views' })).getByText('Field delivery copy')).toBeTruthy();
  expect(screen.getByLabelText('View: Default')).toBeTruthy();
  await path('/agents');
});

it('returns to Manage Views after deleting the active personal View', async () => {
  saveViewProfile({ ...DEFAULT_VIEW, id: 'local-fde', name: 'FDE' });
  mount();
  profileMenu('Default'); click('FDE');
  await screen.findByLabelText('View: FDE');
  profileMenu('FDE'); click('Manage Views');
  click('More actions for FDE (Personal)');
  click('Delete FDE');
  click('Confirm delete');
  expect(await screen.findByLabelText('View: Default')).toBeTruthy();
  const manager = await screen.findByRole('region', { name: 'Manage Views' });
  expect(within(manager).queryByText('FDE')).toBeNull();
});


it('publishes installed Views after desktop hydration and refreshes the catalogue on focus', async () => {
  const config = {
    get: vi.fn(async () => ({ viewProfilePreferences: { version: 2, entries: {} } })),
    set: vi.fn(),
    onChanged: vi.fn(() => vi.fn()),
  };
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('cc', { config });
  vi.stubGlobal('fetch', send);
  try {
    const view = mount();
    await waitFor(() => expect(send).toHaveBeenCalledWith('/api/v1/views/catalogue', expect.objectContaining({ method: 'POST' })));
    const [url, request] = send.mock.calls[0]!;
    expect(url).toBe('/api/v1/views/catalogue');
    expect(JSON.parse(String(request?.body)).views).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'default' }),
      expect.objectContaining({ id: 'salesforce/sales', layout: expect.objectContaining({ name: 'Sales' }) }),
    ]));
    fireEvent.focus(window);
    expect(send).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(request?.signal?.aborted).toBe(true);
    fireEvent.focus(window);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
