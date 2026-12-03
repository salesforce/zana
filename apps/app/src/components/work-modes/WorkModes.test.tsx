// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useContext } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BasicViewShortcuts, WorkModeEditor, WorkModeMenu, WorkModeSidebar, ProfileSetup, profileBotFallback, useWorkModes } from './WorkModes.js';
import { currentWindowProfile, profileCatalogue, openProfileLocation, profileLocation, readDefaultProfile, saveViewProfile, ENGINEERING } from '../../lib/view-profiles.js';
import { pluginWorkModes } from '../../lib/work-mode.js';
import { isBasicViewPage } from '../../lib/basic-view-page.js';
import type { ViewAiContext } from '@zana-ai/zcc-domain/view-customization';
import { useUi } from '../../store.js';
import { PanelAgentDraftContext, type PanelAgentDraftContextValue } from '../thread/secondary-panel/PanelAgentDraftContext.js';

const mocks = vi.hoisted(() => ({
  collapsed: false,
  panels: [] as PluginNavPanelRegistration[], notify: new Set<() => void>(), modules: [], history: vi.fn(),
  draftContext: null as PanelAgentDraftContextValue | null,
  connections: vi.fn<() => Promise<{id:string;label:string}[]>>()
}));
vi.mock('../thread/secondary-panel/PanelAgentTab.js', () => ({
  PanelAgentTab() {
    mocks.draftContext = useContext(PanelAgentDraftContext);
    return null;
  }
}));
vi.mock('../../plugins/plugin-slots.js', () => ({
  listNavPanels: () => mocks.panels, subscribePluginSlots: (listener:()=>void) => { mocks.notify.add(listener); return () => mocks.notify.delete(listener); }
}));
vi.mock('../../modules/index.js', () => ({ useMergedModules: () => mocks.modules }));
vi.mock('../../lib/resolveIcon.js', () => ({ resolveIcon: () => () => <i /> }));
vi.mock('../history/history-store.js', () => ({ useConversationHistory: {getState: () => ({open:mocks.history})} }));
vi.mock('../../plugins/PluginSlotBoundary.js', () => ({PluginSlotBoundary: ({children}:{children: React.ReactNode}) => children}));
vi.mock('../Sidebar.js', () => ({ useSidebarItems: () => ({ collapsed: mocks.collapsed, items: [
  {kind:'section',id:'sidebar-section:projects',node:<section aria-label="Machines">Native project tree</section>},
  {kind:'section',id:'helpers/all',node:<section aria-label="Bots">Native bot tree</section>},
  {kind:'row',id:'home',label:'New Chat',to:'/agents',active:false},
  {kind:'row',id:'scheduler',label:'Scheduler',to:'/scheduler',active:false,disabled:true,disabledReason:'Offline'},
  {kind:'row',id:'conversation-history',label:'History',to:'#',active:false,onClick:(e: {preventDefault():void}) => { e.preventDefault(); mocks.history(undefined); }}
] }) }));
vi.mock('../listpane/ProjectsList.js', () => ({ ProjectsList: () => <section aria-label="Machines">Native project tree</section> }));
vi.mock('../SidebarRail.js', async importOriginal => ({ ...await importOriginal<typeof import('../SidebarRail.js')>(), SidebarRail: ({items,profileNavigation, navAriaLabel}: {
  items: import('../SidebarRail.js').SidebarRailItem[];profileNavigation:import('../SidebarRail.js').ProfileRailPreferences;navAriaLabel:string
}) => <nav aria-label={navAriaLabel}>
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
function Harness({enabled,ready}: {enabled:boolean;ready:boolean}) {
  const shell=useWorkModes(enabled,ready); const location=useLocation(); const navigate=useNavigate();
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

it('keeps Basic chat-first and applies only the checked page shortcuts', async () => {
  function BasicHome() {
    const shell = useWorkModes(true, true, true);
    const { pathname } = useLocation();
    return <><WorkModeMenu {...shell} /><WorkModeEditor {...shell} /><BasicViewShortcuts shell={shell} hidden={false} /><output>{pathname}</output></>;
  }
  render(<MemoryRouter initialEntries={['/']}><BasicHome /></MemoryRouter>);
  expect(screen.queryByText('View shortcuts')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('/');
  profileMenu('Engineering'); click('Customize view');
  const editor = screen.getByRole('region', { name: 'Customize view' });
  const basic = within(editor).getByRole('group', { name: 'Available in Basic' });
  expect(within(basic).queryByRole('checkbox', { name: /Machines/ })).toBeNull();
  fireEvent.click(within(basic).getByRole('checkbox', { name: 'Show Inbox in Basic' }));
  fireEvent.click(within(basic).getByRole('checkbox', { name: 'Show Scheduler in Basic' }));
  click('Save view');
  const shortcuts = await screen.findByRole('navigation', { name: 'Engineering navigation' });
  expect(within(shortcuts).queryByRole('link', { name: 'Agents' })).toBeNull();
  const disclosure = screen.getByText('View shortcuts').closest('summary')!;
  expect(disclosure.querySelector('svg.lucide-chevron-right')?.getAttribute('aria-hidden')).toBe('true');
  const details = disclosure.closest('details')!;
  details.open = false;
  fireEvent(details, new Event('toggle'));
  expect(screen.queryByRole('navigation', { name: 'Engineering navigation' })).toBeNull();
  details.open = true;
  fireEvent(details, new Event('toggle'));
  const scheduler = within(screen.getByRole('navigation', { name: 'Engineering navigation' })).getByRole('link', { name: 'Scheduler' });
  expect(scheduler.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(scheduler);
  expect(screen.getByRole('status').textContent).toBe('/');
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Engineering navigation' })).getByRole('link', { name: 'Inbox' }));
  expect(screen.getByRole('status').textContent).toBe('/inbox');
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
  mount(); profileMenu('Engineering');click('Sales'); await path('/plugins/salesforce/sales/today');
  await screen.findByRole('button',{name:'Prep',exact:true});
  expect(screen.getByRole('link',{name:'All bots'}).getAttribute('href')).toBe('/plugins/sample/directory');
  click('Edit pinned bots');fireEvent.change(screen.getByLabelText('Find bots to pin'),{target:{value:'plan'}});
  expect(screen.queryByRole('button',{name:'Pin Other bot'})).toBeNull();
  click('Pin Plans');click('Move Plans up');click('Cancel');expect(screen.queryByRole('button',{name:'Plans',exact:true})).toBeNull();
  click('Edit pinned bots');click('Pin Plans');click('Move Plans up');click('Save view');
  const key='salesforce/sales';
  expect(profileCatalogue([]).find(p=>p.id===key)?.pinnedBots).toEqual([{contributorId:'sample',botId:'b'},{contributorId:'sample',botId:'a'}]);
  click('Plans');await waitFor(()=>expect(open).toHaveBeenCalledWith('sample','b'));
  await waitFor(()=>expect(screen.getByTestId('path').textContent).toContain('bot-main'));
  profileMenu('Sales');click('Support');
  expect(screen.queryByRole('button',{name:'Prep',exact:true})).toBeNull();
  profileMenu('Support');click('Sales');click('Edit pinned bots');click('Unpin Plans');click('Unpin Prep');click('Save view');
  expect(profileCatalogue([]).find(p=>p.id===key)?.pinnedBots).toEqual([]);
  click('Choose pinned bots'); click('Reset to suggested pins');
  expect(screen.getByRole('button', { name: 'Unpin Prep' })).toBeTruthy();
  click('Cancel');
  expect(profileCatalogue([]).find(p=>p.id===key)?.pinnedBots).toEqual([]);
  click('Choose pinned bots'); click('Reset to suggested pins');click('Save view');
  expect(profileCatalogue([]).find(p=>p.id===key)?.pinnedBots).toBeUndefined();await screen.findByRole('button',{name:'Prep',exact:true});
});

it('keeps inline pins scoped to the current view and preserves the native layout on the first save', async () => {
  const open = vi.fn().mockResolvedValue('bot-main');
  const prepId = 'prep:instance-1';
  const plansId = 'plans:instance-2';
  mocks.panels = [sales, {
    pluginId: 'sample', id: 'directory', generation: 1, title: 'Bots', icon: 'Bot', component: () => null,
    experimental_sidebarSection: () => null,
    experimental_profileBots: { inlineSidebarPins: true, open, list: async () => [
      { id: prepId, name: 'Prep', projectId: 'project', suggestedProfiles: ['engineering'] },
      { id: plansId, name: 'Plans', projectId: 'project' }
    ] }
  }, {
    pluginId: 'legacy', id: 'directory', generation: 1, title: 'Older bots', icon: 'Bot', component: () => null,
    experimental_profileBots: { open, list: async () => [
      { id: 'legacy', name: 'Older prep', projectId: 'project', suggestedProfiles: ['engineering'] }
    ] }
  }];
  const { sidebarNavOrder, sidebarNavHidden } = useUi.getState();
  useUi.setState({ sidebarNavOrder: ['home', 'inbox', 'sample/directory', 'agents'], sidebarNavHidden: ['scheduler'] });
  function InlinePins() {
    const shell = useWorkModes(true, true);
    const pins = shell.viewBotPinsFor('sample')!;
    return <><WorkModeMenu {...shell} /><WorkModeEditor {...shell} />{profileBotFallback(shell)}
      <output data-testid="inline-pins" data-custom-rail={shell.useProfileRail}>{pins.ids.join(',')}</output>
      <output data-testid="effective-rail">{shell.destinations.filter(row => row.visible).map(row => row.id).join(',')}</output>
      <button onClick={() => pins.toggle(plansId)}>Toggle Plans</button>
      <button onClick={() => { pins.toggle(prepId); pins.toggle(plansId); }}>Clear inline pins</button>
      <button onClick={pins.edit}>Edit inline pins</button></>;
  }
  try {
    render(<MemoryRouter initialEntries={['/agents']}><InlinePins /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('inline-pins').textContent).toBe(prepId));
    const fallback = screen.getByRole('region', { name: 'Pinned bots' });
    await within(fallback).findByRole('button', { name: 'Older prep' });
    expect(within(fallback).queryByRole('button', { name: 'Prep', exact: true })).toBeNull();
    const effectiveRail = screen.getByTestId('effective-rail').textContent!;
    expect(effectiveRail).not.toContain('app:scheduler');
    expect(effectiveRail.indexOf('panel:sample/directory')).toBeLessThan(effectiveRail.indexOf('app:agents'));
    click('Toggle Plans');
    expect(screen.getByTestId('inline-pins').textContent).toBe(`${prepId},${plansId}`);
    expect(screen.getByTestId('inline-pins').getAttribute('data-custom-rail')).toBe('false');
    expect(screen.getByTestId('effective-rail').textContent).toBe(effectiveRail);
    const engineering = () => profileCatalogue([]).find(profile => profile.id === 'engineering')!;
    expect(engineering().destinations).toEqual(ENGINEERING.destinations);
    click('Clear inline pins');
    expect(engineering().pinnedBots).toEqual([{ contributorId: 'legacy', botId: 'legacy' }]);
    expect(screen.getByTestId('inline-pins').textContent).toBe('');
    profileMenu('Engineering'); click('Sales');
    click('Toggle Plans');
    expect(profileCatalogue([]).find(profile => profile.id === 'salesforce/sales')?.pinnedBots).toEqual([{ contributorId: 'sample', botId: plansId }]);
    expect(engineering().pinnedBots).toEqual([{ contributorId: 'legacy', botId: 'legacy' }]);
    click('Edit inline pins');
    expect(screen.getByRole('region', { name: 'Customize view' })).not.toBeNull();
  } finally {
    useUi.setState({ sidebarNavOrder, sidebarNavHidden });
  }
});

it('restores record and Engineering locations, activates a same-turn external request, and preserves the org binding',async()=>{
  mount();
  profileMenu('Engineering');click('Sales');await path('/plugins/salesforce/sales/today');
  click('Set org');
  expect(profileCatalogue(pluginWorkModes([sales])).find(p=>p.name==='Sales')?.connectionId).toBe('test-org');
  click('Open record');await path('/plugins/salesforce/sales/record');
  profileMenu('Sales');click('Engineering');await path('/agents');
  act(()=>{expect(openProfileLocation('salesforce/sales')).toBe(true);});
  await path('/plugins/salesforce/sales/record');
  act(()=>{expect(openProfileLocation('bogus')).toBe(false);expect(openProfileLocation('engineering','/inbox?item=x')).toBe(true);});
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
  expect(within(screen.getByRole('listbox', { name: 'Connection' })).queryByRole('textbox')).toBeNull();
  expect(screen.getByRole('option', { name: 'Choose later', selected: true })).toBeTruthy();
  fireEvent.click(screen.getByRole('option', { name: 'Test org' }));
  fireEvent.click(within(dialog).getByLabelText('Move Pipeline up'));
  fireEvent.click(within(dialog).getByLabelText('Move Pipeline down'));
  fireEvent.click(within(dialog).getByLabelText('Move Pipeline up'));
  fireEvent.click(within(dialog).getByLabelText('Show Accounts in sidebar'));
  fireEvent.click(within(dialog).getByLabelText('Show record context'));
  fireEvent.click(within(dialog).getByLabelText('Default for new windows'));
  click('Create view');
  await path('/plugins/salesforce/sales/pipeline~test-org');
  const copy=profileCatalogue(pluginWorkModes([sales])).find(p=>p.name==='Deal review')!;
  expect(copy.id).toBe(readDefaultProfile());expect(copy.showContext).toBe(false);
  expect(copy.destinations[0]?.id).toBe('pipeline');
  expect(copy.destinations.find(row=>row.id==='accounts')?.visible).toBe(false);
  expect(screen.queryByRole('link',{name:'Accounts'})).toBeNull();
  click('Hide accounts');click('Rail editor');
  click('Delete view');click('Keep view');click('Delete view');click('Confirm delete');
  await path('/agents');
  expect(readDefaultProfile()).toBe('engineering');
  expect(profileCatalogue([]).some(p=>p.name==='Deal review')).toBe(false);
});

it('can clear a connection which the provider no longer lists', async () => {
  const profile = profileCatalogue(pluginWorkModes([sales])).find(row => row.name === 'Sales')!;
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
  expect(profileCatalogue(pluginWorkModes([sales])).find(row => row.id === profile.id)?.connectionId).toBeUndefined();
});

it('keeps profiles usable pending setup, recovers when the provider loads and handles live removal',async()=>{
  mocks.panels=[];
  mount();profileMenu('Engineering');click('Sales');
  await path('/extensions/plugins?profileSetup=1');
  expect(screen.getByRole('heading',{name:'Set up Sales'})).toBeTruthy();
  expect(screen.getByRole('link',{name:'Open plugin'}).getAttribute('href')).toBe('/extensions/plugins/salesforce');
  expect(profileLocation('salesforce/sales')).toBeUndefined();
  act(()=>{mocks.panels=[sales];mocks.notify.forEach(fn=>fn());});
  await path('/plugins/salesforce/sales/today');
  act(()=>{mocks.panels=[];mocks.notify.forEach(fn=>fn());});
  await path('/extensions/plugins?profileSetup=1');
  click('Back to Engineering');await path('/agents');
  profileMenu('Engineering');click('Browse views');await path('/extensions/plugins/browse?collection=views');
});

it('uses configured default in a new window, supports listing retries and detects concurrent editing',async()=>{
  const deal=profileCatalogue(pluginWorkModes([sales])).find(p=>p.name==='Sales')!;
  saveViewProfile({...deal,home:'pipeline',connectionId:'old'},true);
  mocks.connections.mockRejectedValueOnce(new Error('offline'));
  mocks.connections.mockResolvedValue(Array.from({ length: 10 }, (_, i) => ({ id: `org-${i}`, label: `Workspace ${i}` })));
  mount('/');
  await path('/plugins/salesforce/sales/pipeline~old');
  profileMenu('Sales');click('Customize view');
  await screen.findByRole('alert');click('Retry');
  await waitFor(()=>expect(screen.getByLabelText('Connection').hasAttribute('disabled')).toBe(false));
  click('Connection');
  const connections = screen.getByRole('listbox', { name: 'Connection' });
  fireEvent.change(within(connections).getByRole('textbox'), { target: { value: 'Workspace 9' } });
  expect(within(connections).getAllByRole('option').map(option => option.textContent)).toEqual(['Workspace 9']);
  fireEvent.click(within(connections).getByRole('option', { name: 'Workspace 9' }));
  act(()=>saveViewProfile({...deal,name:'Sales team'}));
  click('Save view');
  expect(screen.getByRole('alert').textContent).toContain('changed in another window');
  click('Cancel');
  profileMenu('Sales team');click('Customize view');fireEvent.change(screen.getByLabelText('Name'),{target:{value:''}});
  expect(button('Save view').hasAttribute('disabled')).toBe(true);
});

it('commits an explicit per-window choice while plugin registration is still pending',async()=>{
  mount('/agents',true,false);
  expect(currentWindowProfile()).toBe('engineering');
  profileMenu('Engineering');click('Sales');
  expect(currentWindowProfile()).toBe('salesforce/sales');
  expect(screen.getByTestId('profile').textContent).toBe('Sales');
  profileMenu('Sales');click('Support');
  expect(currentWindowProfile()).toBe('salesforce/support');
});

it('uses an existing deep link before plugin registration, limits external profile opens to enabled windows and keeps native Engineering copies',async()=>{
  const view=mount('/agents',false);
  act(()=>{expect(openProfileLocation('salesforce/sales')).toBe(false);});
  view.unmount();
  saveViewProfile({...ENGINEERING,name:'Build'});
  mount('/agents');
  expect(screen.getByText('Native project tree')).toBeTruthy();
  profileMenu('Build');fireEvent.keyDown(screen.getByLabelText('View: Build'),{key:'Escape'});
  expect(screen.getByLabelText('View: Build').parentElement?.hasAttribute('open')).toBe(false);
  profileMenu('Build');fireEvent.pointerDown(document.body);
  expect(screen.getByLabelText('View: Build').parentElement?.hasAttribute('open')).toBe(false);
});

it('opens the FDE workbench when Salesforce is enabled and customizes a personal copy', async () => {
  mocks.panels = [];
  mount();
  expect(readDefaultProfile()).toBe(ENGINEERING.id);
  profileMenu('Engineering');
  click('Salesforce FDE');
  await path('/extensions/plugins?profileSetup=1');
  expect(screen.getByRole('heading', { name: 'Set up Salesforce FDE' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Open plugin' }).getAttribute('href')).toBe('/extensions/plugins/salesforce');

  profileMenu('Salesforce FDE');
  click('Customize view');
  expect(screen.queryByRole('checkbox', { name: 'Show record context' })).toBeNull();
  click('Cancel');

  const destinations = [
    { id: 'overview', label: 'Project home' }, { id: 'agentforce', label: 'Agentforce Studio' },
    { id: 'data', label: 'Data' }, { id: 'apex', label: 'Apex & logs' }, { id: 'deployments', label: 'Deployments' },
  ];
  const panel: PluginNavPanelRegistration = {
    ...sales, id: 'fde', title: 'Salesforce FDE',
    experimental_workMode: { sidebar: () => null, destinations, supportsRecordContext: false },
  };
  act(() => {
    mocks.panels = [sales, panel];
    for (const listener of mocks.notify) listener();
  });
  await path('/plugins/salesforce/fde/overview');
  const rail = screen.getByRole('navigation', { name: 'Salesforce FDE navigation' });
  expect(within(rail).getByRole('region', { name: 'Machines' })).toBeTruthy();
  expect(within(rail).getAllByRole('link').map(link => link.textContent)).toEqual([
    'Project home', 'Agentforce Studio', 'Data', 'Apex & logs', 'Deployments', 'Inbox',
  ]);

  profileMenu('Salesforce FDE');
  click('Duplicate view');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show Machines and Projects in sidebar' }));
  expect(screen.queryByRole('checkbox', { name: 'Show record context' })).toBeNull();
  click('Customize with AI');
  const prompt = mocks.draftContext?.capturePromptContext();
  expect(prompt).toBeTruthy();
  const token = /^VIEW_DRAFT_TOKEN: ([\da-f-]{36})$/m.exec(prompt!)?.[1];
  const context: ViewAiContext = JSON.parse(prompt!.split('Current View draft:\n')[1]!);
  expect(context.showContext).toBeNull();
  const studio = context.destinations.find(row => row.label === 'Agentforce Studio');
  expect(studio).toBeDefined();
  const proposal = { token, patch: { name: 'Agent delivery', home: studio!.id } };
  act(() => mocks.draftContext!.onAssistantReply('```view-draft\n' + JSON.stringify(proposal) + '\n```'));
  click('Apply to draft');
  click('Create view');
  await path('/plugins/salesforce/fde/agentforce');
  expect(screen.getByTestId('profile').textContent).toBe('Agent delivery');
  expect(screen.queryByRole('region', { name: 'Machines' })).toBeNull();
  expect(readDefaultProfile()).toBe(ENGINEERING.id);
  profileMenu('Agent delivery');
  click('Salesforce FDE');
  await path('/plugins/salesforce/fde/overview');
  expect(screen.getByRole('region', { name: 'Machines' })).toBeTruthy();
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
  saveViewProfile({ ...ENGINEERING, name: 'My desk', home: 'mode:sample/accounts/overview', destinations: [
    { id: 'mode:sample/accounts/overview', visible: true }, { id: 'mode:sample/cases/overview', visible: true },
    { id: 'section:sample/cases', visible: true }, { id: 'section:sample/accounts', visible: true },
    { id: 'collection:projects', visible: false },
  ], providerSettings: {
    'sample/accounts': { connectionId: 'north' }, 'sample/cases': { connectionId: 'south' },
  } });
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
  mount();
  profileMenu('Engineering'); click('Sales');
  await path('/plugins/salesforce/sales-desk/today');
  const rail = screen.getByRole('navigation', { name: 'Sales navigation' });
  expect(rail.querySelector('[data-sidebar-section-id="section:salesforce/sales"]')).toBeNull();
  act(() => { mocks.panels = []; mocks.notify.forEach(fn => fn()); });
  await path('/extensions/plugins?profileSetup=1');
  act(() => { mocks.panels = [alias]; mocks.notify.forEach(fn => fn()); });
  await path('/plugins/salesforce/sales-desk/today');
});

it('recovers a missing borrowed page and keeps Back in the edited view after its contributor is removed', async () => {
  const borrowed = { ...ENGINEERING, id: 'local-agent', name: 'Customer engineering',
    home: 'app:inbox', pinnedBots: [], destinations: [{ id: 'app:inbox', visible: true },
      { id: 'mode:salesforce/sales/today', visible: true }, { id: 'section:salesforce/sales', visible: true }] };
  saveViewProfile(borrowed);
  mocks.panels = [{ ...sales, path: 'unique-sales-path' }];
  mount();
  profileMenu('Engineering'); click('Customer engineering');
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

it('opens a Basic-only home on entry and leaves later New Chat navigation alone', async () => {
  saveViewProfile({...ENGINEERING, basicHome:'app:scheduler',
    destinations:ENGINEERING.destinations.map(row=>({...row, visible:row.id!=='app:scheduler', basic:row.id==='app:inbox'||row.id==='app:scheduler'}))});
  function Probe() {
    useWorkModes(true, true, true);
    const {pathname} = useLocation();
    const navigate = useNavigate();
    return <><output data-testid="path">{pathname}</output><button onClick={()=>navigate('/')}>New conversation</button></>;
  }
  render(<MemoryRouter initialEntries={['/?ui=basic']}><Probe/></MemoryRouter>);
  await path('/scheduler');
  click('New conversation');await path('/');
  act(() => { openProfileLocation('engineering', '/inbox'); });
  await path('/inbox');
  act(() => { openProfileLocation('engineering', '/plugins/unavailable/main'); });
  await path('/scheduler');
});

it('opens a plugin page in Basic even when its Advanced navigation renders a tree', () => {
  mocks.panels = [{ pluginId: 'helpers', id: 'directory', path: 'all', title: 'Bots', icon: 'Bot', generation: 1,
    component: () => null, experimental_sidebarSection: () => null,
    experimental_profileBots: { inlineSidebarPins: true, list: async () => [], open: async () => 'thread' } }];
  saveViewProfile({ ...ENGINEERING, destinations: [...ENGINEERING.destinations, { id: 'panel:helpers/directory', visible: false, basic: true }] });
  function Probe() {
    const shell = useWorkModes(true, true, true);
    return <BasicViewShortcuts shell={shell} hidden={false} />;
  }
  render(<MemoryRouter><Probe /></MemoryRouter>);
  expect(screen.getByRole('link', { name: 'Bots' }).getAttribute('href')).toBe('/plugins/helpers/all');
  expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull();
});

it('keeps Basic-only borrowed records in their View with its provider settings', async () => {
  mocks.panels = [{ ...sales, experimental_workMode: { ...sales.experimental_workMode!,
    destinationForPath: subPath => subPath === 'record' ? 'today' : undefined } }];
  saveViewProfile({ ...ENGINEERING, name: 'Customer desk', destinations: [
    { id: 'app:agents', visible: true },
    { id: 'mode:salesforce/sales/today', visible: false, basic: true },
    { id: 'mode:salesforce/sales/pipeline', visible: false },
  ], providerSettings: { 'salesforce/sales': { connectionId: 'west' } } });
  function Probe({ basic }: { basic: boolean }) {
    const shell = useWorkModes(true, true, basic);
    const { pathname, search } = useLocation();
    return <>
      {basic ? <BasicViewShortcuts shell={shell} hidden={false} /> : <WorkModeSidebar shell={shell} railVariant="expanded" />}
      <output data-testid="path">{pathname}</output>
      <output data-testid="profile">{shell.profile.name}</output>
      <output data-testid="binding">{shell.binding.contributors.get('salesforce/sales')?.connectionId}</output>
      <output data-testid="basic-route">{String(isBasicViewPage(pathname, search, shell))}</output>
    </>;
  }
  const record = '/plugins/salesforce/sales/record';
  const { rerender } = render(<MemoryRouter initialEntries={[record]}><Probe basic /></MemoryRouter>);
  await path(record);
  expect(screen.getByTestId('profile').textContent).toBe('Customer desk');
  expect(screen.getByTestId('binding').textContent).toBe('west');
  expect(screen.getByTestId('basic-route').textContent).toBe('true');
  const shortcuts = screen.getByRole('navigation', { name: 'Customer desk navigation' });
  expect(within(shortcuts).getAllByRole('link').map(link => link.textContent)).toEqual(['Today']);
  expect(within(shortcuts).getByRole('link', { name: 'Today' }).getAttribute('href')).toBe('/plugins/salesforce/sales/today~west');

  rerender(<MemoryRouter initialEntries={[record]}><Probe basic={false} /></MemoryRouter>);
  await path('/agents');
  expect(screen.getByTestId('profile').textContent).toBe('Customer desk');
  expect(screen.getByTestId('binding').textContent).toBe('');
  expect(screen.queryByRole('link', { name: 'Today' })).toBeNull();
});

it('keeps collapsed global navigation collapsed when switching views, and restores the active view when expanded', async () => {
  mocks.collapsed = true;
  const ui = mount();
  profileMenu('Engineering'); click('Sales');
  await path('/plugins/salesforce/sales/today');
  expect(screen.queryByRole('navigation', {name:'Sales navigation'})).toBeNull();
  mocks.collapsed = false;
  ui.rerender(<MemoryRouter><Harness enabled ready /></MemoryRouter>);
  const rail = screen.getByRole('navigation', {name:'Sales navigation'});
  expect(within(rail).getByRole('link', {name:'Pipeline'}).getAttribute('href')).toBe('/plugins/salesforce/sales/pipeline');
});
