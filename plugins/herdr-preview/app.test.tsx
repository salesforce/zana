// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StrictMode, useEffect, useState, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import app, { Workbench } from './app.tsx';
import { draftPane, parseLocation, resolveSession, startSession, type Overview } from './workbench-client';
import { useRead } from './workbench-read';

const { list, create, focus, connect } = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), focus: vi.fn(), connect: vi.fn() }));
vi.mock('./transport', () => ({ createTerminalTransport: () => ({ list, create, connect }) }));
let selectedText = '';
vi.mock('./ProjectTerminal', async importOriginal => {
  const actual = await importOriginal<typeof import('./ProjectTerminal')>();
  function StandaloneTerminal({ projectId, preferredSessionId, onBack, onBackLabel, onVisibleSessionChange, renderToolbarActions }: any) {
    const [other, change] = useState(false);
    const sessionId = other ? 'other' : preferredSessionId;
    useEffect(() => {
      onVisibleSessionChange(sessionId);
      return () => onVisibleSessionChange(undefined);
    }, [onVisibleSessionChange, sessionId]);
    return <section aria-label="Live terminal" data-project={projectId} data-session={preferredSessionId}>
      <button onClick={onBack}>{onBackLabel}</button><button onClick={() => change(!other)}>Change terminal</button>
      {renderToolbarActions({ sessionId, selection: () => selectedText, focus })}
    </section>;
  }
  return { ProjectTerminal: (props: Parameters<typeof actual.ProjectTerminal>[0]) =>
    props.compact ? <actual.ProjectTerminal {...props} /> : <StandaloneTerminal {...props} /> };
});
const slots: Record<string, any> = {};
app.setup({ slots: Object.fromEntries(['navPanel','projectTab','threadPanelAction','commandPaletteAction'].map(slot => [slot, (r:any) => { slots[slot] = r; }])) } as any);
const Panel = slots.navPanel.component as ComponentType<{pluginId: string; subPath?: string}>;
const Project = slots.projectTab.component;
const Follow = slots.threadPanelAction.component;
const project = 'aeea26d2-5036-4c9c-b7ea-d6a7fc06d977';
const url = project + '/w1:p2/term_bb';
const p1 = { id:'w1:p1', workspaceId:'w1', tabId:'w1:t1', label:'SF Pi', owner:'Pi', status:'working', focused:true, terminalId:'term_aa' };
const p2 = { id:'w1:p2', workspaceId:'w1', tabId:'w1:t1', label:'Shell', status:'blocked', terminalId:'term_bb' };
const target = { terminalProjectId:project, terminalSessionId:'bound' };
const plan = { terminalProjectId:project, command:'herdr --socket private', title:'Project workbench' };
function overview(): Overview { return { ...target, workspaces:[{ id:'w1', label:'Project', focused:true, activeTabId:'w1:t1' }],
  tabs:[{ id:'w1:t1', workspaceId:'w1', label:'Develop' }],panes:[p1,p2],layouts:[{tabId:'w1:t1', focusedPaneId:p1.id, zoomed:false,area:{x:0,y:0,width:100,height:80},
    panes:[{ id:p1.id,x:0,y:0,width:35,height:80 },{id:p2.id,x:35,y:0,width:65,height:80}]}] }; }
const projects = vi.fn();
const navigate = { toProject:vi.fn(), supportsContextReferences:true, setPanelScope:vi.fn(), setPageContext:vi.fn(), openPanelTool:vi.fn(), addThreadContext:vi.fn(), openPanelAgent:vi.fn(), toCompose:vi.fn(), toPluginPanel:vi.fn() };
const links = {base:()=>'zana://',on:vi.fn()};
const rpc = vi.fn();
const context = vi.fn();
const saveConfig = vi.fn();
let data: Overview;
let output: string;
let fields: typeof target | Record<string,unknown>;
function service(_plugin: string, method: string, args:any) {
  if (method === 'terminalTarget') return fields;
  if (method === 'overview') return data;
  if (method === 'pane') return { text:output + ' ' + args.id };
  if (method === 'desktop.startWorkbench') return plan;
  if (method === 'desktop.finishWorkbench') return target;
  if (method === 'desktop.paneAction') { if(args.action==='toggleZoom') data.layouts[0].zoomed = !data.layouts[0].zoomed; return {}; }
  throw new Error('Unexpected RPC ' + method);
}
beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear(); data = overview(); fields=target; selectedText=''; output='Output';
  list.mockResolvedValue([{id:'bound',title:'Herdr demo'}]); create.mockResolvedValue({id:'new-shell'}); rpc.mockImplementation(async (...args) => service(...args as Parameters<typeof service>));
  connect.mockImplementation(() => ({ready:Promise.resolve(), resize:async () => {}, dispose:() => {}}));
  navigate.supportsContextReferences=true; navigate.openPanelAgent.mockReturnValue(true);
  projects.mockReturnValue({status:'ready',projects:[]});context.mockReturnValue({projectId:null,threadId:null}); links.on.mockReturnValue(()=>{});
  vi.stubGlobal('cc', {config:{ get:async()=>({}), set:saveConfig.mockImplementation(async patch => patch), onChanged:()=>()=>{} }});
  vi.stubGlobal('__ZCC_PLUGIN_HOST__',{callRpc:rpc});
  vi.stubGlobal('__ZCC_PLUGIN_RUNTIME__',{useZccContext:context,experimental_useProjects:projects,useZccNavigate:()=>navigate,useZccDeepLinks:()=>links});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.useRealTimers();});
const button = (name: string | RegExp) => screen.getByRole('button',{name});
async function chooseThemeBeforeStarting() {
  const trigger = await screen.findByRole('button', { name: 'Terminal theme' });
  expect(saveConfig).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  fireEvent.click(within(screen.getByRole('listbox', { name: 'Terminal theme' })).getByRole('option', { name: 'Dracula' }));
  await waitFor(() => expect(trigger.getAttribute('title')).toContain('Dracula'));
  expect(saveConfig).toHaveBeenCalledExactlyOnceWith({ terminalTheme: 'dracula' });
  expect(create).not.toHaveBeenCalled();
  expect(rpc.mock.calls.some(([, method]) => method === 'desktop.startWorkbench')).toBe(false);
}
async function live() { const view=render(<Panel pluginId="herdr-preview"/>); await screen.findByRole('button',{name:'Split right'}); return view; }
async function browse() { const view=await live();fireEvent.click(button('Pane browser'));await screen.findByRole('searchbox'); return view; }
function defer<T>(){ let resolve!:(value:T)=>void;let reject!:(error:Error)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject};}

function compactWorkbench() {
  return <StrictMode><Workbench compact pluginId="herdr-preview" projectId={project} toolbarStart={<button>Change project</button>} /></StrictMode>;
}

it('reuses the bound Herdr PTY in the Agents view and keeps only project, pane and theme controls', async () => {
  const bound = {id:'bound', title:'Herdr demo', source:'desktop'};
  list.mockResolvedValue([{id:'ordinary', title:'Shell', source:'product'}, bound]);
  render(compactWorkbench());
  const region = screen.getByRole('region', {name:'Herdr agent workspace'});
  await waitFor(() => expect(within(region).getByRole('button',{name:'Split right'}).hasAttribute('disabled')).toBe(false));
  expect(within(region).getAllByRole('button').map(item => item.getAttribute('aria-label') || item.textContent)).toEqual([
    'Change project', 'Split right', 'Split below', 'Zoom pane', 'Terminal theme',
  ]);
  expect(connect.mock.calls.every(([shell]) => shell.id === bound.id)).toBe(true);
  expect(create).not.toHaveBeenCalled();
  for (const [label, action] of [['Split right','splitRight'],['Split below','splitBelow'],['Zoom pane','toggleZoom'],['Restore panes','toggleZoom']]) {
    const control = await screen.findByRole('button',{name:label});
    await waitFor(() => expect(control.hasAttribute('disabled')).toBe(false));
    fireEvent.click(control);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('herdr-preview','desktop.paneAction',{projectId:project,action}));
  }
  await waitFor(() => expect(screen.getByRole('button',{name:'Zoom pane'}).hasAttribute('disabled')).toBe(false));
  expect(rpc.mock.calls.some(([,method]) => method === 'desktop.startWorkbench')).toBe(false);
});

it('starts one cold shell and reuses it when retrying an interrupted finish in the Agents view', async () => {
  fields = {terminalProjectId:project};
  const running: {id:string; title:string; source:string; launchCommand:string}[] = [];
  list.mockImplementation(async () => [...running]);
  create.mockImplementation(async ({title, command}) => {
    const shell = {id:'created', title, source:'product', launchCommand:command};
    running.push(shell);
    return shell;
  });
  let finishes = 0;
  rpc.mockImplementation(async (plugin, method, args) => {
    if (method === 'desktop.finishWorkbench' && ++finishes === 1) throw new Error('Could not attach Herdr.');
    return service(plugin, method, args);
  });
  const view = render(compactWorkbench());
  expect(button('Change project')).toBeTruthy();
  expect((await screen.findByRole('alert')).textContent).toContain('Could not attach Herdr.');
  view.rerender(compactWorkbench());
  expect(finishes).toBe(1);
  expect(button('Change project')).toBeTruthy();
  expect(create).toHaveBeenCalledExactlyOnceWith({title:plan.title, command:plan.command});
  fireEvent.click(button('Retry'));
  await waitFor(() => expect(connect).toHaveBeenCalledWith(running[0],expect.anything(),expect.anything()));
  expect(create).toHaveBeenCalledOnce();
  expect(finishes).toBe(2);
  expect(rpc).toHaveBeenCalledWith('herdr-preview','desktop.startWorkbench',{projectId:project,preset:'shell'});
  expect(screen.queryByRole('alert')).toBeNull();
});

it('reconnects an exited Agents workbench by resolving the bound session again', async () => {
  const old = {id:'bound', title:'Herdr demo', source:'desktop'};
  const next = {...old, id:'replacement'};
  list.mockResolvedValue([old]);
  render(compactWorkbench());
  await waitFor(() => expect(connect).toHaveBeenCalled());
  act(() => connect.mock.calls.at(-1)![1].onExit('Workbench exited'));
  expect((await screen.findByRole('alert')).textContent).toBe('Workbench exited');
  expect(button('Split right').hasAttribute('disabled')).toBe(true);
  fields = {...target, terminalSessionId:next.id};
  list.mockResolvedValue([{id:'ordinary',title:'Shell',source:'product'}, next]);
  fireEvent.click(button('Reconnect'));
  await waitFor(() => expect(connect).toHaveBeenLastCalledWith(next,expect.anything(),expect.anything()));
  expect(create).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('opens the bound live workbench first and runs native splits, zoom and restore only on that session',async()=>{
  await live();
  expect(screen.getByLabelText('Live terminal').getAttribute('data-session')).toBe('bound');
  for(const [name,action] of [['Split right','splitRight'],['Split below','splitBelow'],['Zoom pane','toggleZoom'],['Restore panes','toggleZoom']]){
    fireEvent.click(await screen.findByRole('button',{name})); await waitFor(()=>expect(button('Split right').hasAttribute('disabled')).toBe(false));
    expect(rpc).toHaveBeenCalledWith('herdr-preview','desktop.paneAction',{action});
  }
  expect(focus).toHaveBeenCalledTimes(4);
  fireEvent.click(button('Change terminal'));expect(screen.queryByRole('button',{name:'Split right'})).toBeNull();
});

it('clears Herdr page context for an ordinary shell and waits for current focus on each return', async () => {
  await live();
  const published = () => navigate.setPageContext.mock.calls.at(-1)?.[0];
  await waitFor(() => expect(published()?.resourceId).toBe(project + '/w1:p1/term_aa'));
  fireEvent.click(button('Change terminal'));
  expect(published()).toBeNull();

  const upcoming = defer<Overview>();
  rpc.mockImplementation(async (plugin, method, args) => method === 'overview' ? upcoming.promise : service(plugin, method, args));
  fireEvent.click(button('Change terminal'));
  expect(published()).toBeNull();
  data.layouts[0].focusedPaneId = p2.id;
  await act(async () => upcoming.resolve(data));
  await waitFor(() => expect(published()?.resourceId).toBe(url));
});

it('reports the shell selected through the actual terminal picker and releases it on unmount', async () => {
  const { ProjectTerminal: RealTerminal } = await vi.importActual<typeof import('./ProjectTerminal')>('./ProjectTerminal');
  const report = vi.fn();
  list.mockResolvedValue([
    {id:'bound',title:'Workbench',source:'desktop'},
    {id:'ordinary',title:'Shell',source:'product'},
  ]);
  connect.mockImplementation(() => ({ready:Promise.resolve(), resize:async () => {}, dispose:() => {}}));
  const view = render(<RealTerminal projectId={project} preferredSessionId="bound" onBack={() => {}} onVisibleSessionChange={report}/>);
  await waitFor(() => expect(report).toHaveBeenLastCalledWith('bound'));
  fireEvent.click(button('Choose terminal'));
  fireEvent.click(screen.getByRole('option', {name:'Shell'}));
  expect(report).toHaveBeenLastCalledWith('ordinary');
  fireEvent.click(button('Choose terminal'));
  fireEvent.click(screen.getByRole('option', {name:'Workbench'}));
  expect(report).toHaveBeenLastCalledWith('bound');
  view.unmount();
  expect(report).toHaveBeenLastCalledWith(undefined);
});

it('drops a pending focus lookup when another project opens and releases context on unmount', async () => {
  const oldRead = defer<Overview>();
  const another = '33f55f53-02eb-4518-a200-6ff82184ec48';
  rpc.mockImplementation(async (plugin, method, args) => {
    if (method === 'overview' && args.projectId === project) return oldRead.promise;
    if (method === 'terminalTarget') return {terminalProjectId: args.projectId, terminalSessionId: 'bound'};
    return service(plugin, method, args);
  });
  const view = render(<Project pluginId="herdr-preview" projectId={project}/>);
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('herdr-preview', 'overview', { projectId: project }));
  view.rerender(<Project pluginId="herdr-preview" projectId={another}/>);
  const expected = another + '/w1:p1/term_aa';
  await waitFor(() => expect(navigate.setPageContext).toHaveBeenLastCalledWith(expect.objectContaining({resourceId: expected})));
  await act(async () => oldRead.resolve(overview()));
  expect(navigate.setPageContext.mock.calls.flatMap(([page]) => page ? [page.resourceId] : [])).toEqual([expected]);
  view.unmount();
  expect(navigate.setPageContext).toHaveBeenLastCalledWith(null);
});
it('serializes toolbar clicks, retains the terminal on a failure and permits retry',async()=>{
  const pending=defer<void>();rpc.mockImplementation(async (p,m,a)=>m==='desktop.paneAction'?pending.promise:service(p,m,a));
  await live();fireEvent.click(button('Split right'));fireEvent.click(button('Split right'));
  expect(rpc.mock.calls.filter(c=>c[1]==='desktop.paneAction')).toHaveLength(1);
  await act(async()=>pending.reject(new Error('Pane closed')));expect(screen.getByRole('alert').textContent).toContain('Pane closed');
  fireEvent.click(button('Retry'));await waitFor(()=>expect(screen.queryByRole('alert')).toBeNull());
});
it('displays native pane geometry, filters accessible names, and opens the exact pane',async()=>{
  await browse();const map=screen.getByRole('group',{name:'Tab layout'});
  const shell=within(map).getByRole('button',{name:'Preview Shell'});expect(shell.style.width).toBe('65%');expect(shell.style.insetInlineStart).toBe('35%');
  fireEvent.click(shell); expect(await screen.findByText('Output w1:p2')).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'unmatched'}});expect(screen.getByText('No panes match your filters.')).toBeTruthy();
  fireEvent.click(button('Clear filters'));expect(screen.getByRole('searchbox')).toBe(document.activeElement);
  fireEvent.click(button('Filter by status'));fireEvent.click(screen.getByRole('option',{name:'Blocked'}));
  await screen.findByRole('heading',{name:'Shell'});fireEvent.click(button('Open pane'));await screen.findByLabelText('Live terminal');
  expect(rpc).toHaveBeenCalledWith('herdr-preview','desktop.paneAction',{action:'focus',id:p2.id,terminalId:p2.terminalId});
});
it('opens a side-panel draft from selected terminal text or recent output and never sends it',async()=>{
  await live();selectedText='only this line';fireEvent.click(button('Use in chat'));await waitFor(()=>expect(navigate.openPanelAgent).toHaveBeenCalled());
  const options=navigate.openPanelAgent.mock.calls[0][0];expect(options.title).toBe('Chat · SF Pi');expect(options.draft.references[0].text).toBe(selectedText);
  expect(options.draft.references[0].source).toMatchObject({kind:'plugin',pluginId:'herdr-preview',resourceId:project+'/w1:p1/term_aa'});
  expect(options.draft.references[0].source.path).toContain('zana://plugin/herdr-preview/pane?d=');expect(options.draft.prompt).toBe('Help me with this terminal output.');expect(rpc.mock.calls.some(c=>c[1]==='pane')).toBe(false);
  selectedText='';navigate.openPanelAgent.mockReturnValue(false);fireEvent.click(button('Use in chat'));await waitFor(()=>expect(navigate.toCompose).toHaveBeenCalled());
  expect(navigate.toCompose.mock.calls[0][0].initialPrompt).toContain('Output w1:p1');
});
it('keeps context in a thread draft where available and falls back to a plain draft on old hosts',async()=>{
  navigate.addThreadContext.mockReturnValue(true);
  await draftPane({pluginId:'herdr-preview'},{projectId:project,paneId:p1.id},p1,' x ',navigate as any,null);
  expect(navigate.addThreadContext.mock.calls[0][0].text).toBe(' x ');expect(navigate.openPanelAgent).not.toHaveBeenCalled();
  navigate.supportsContextReferences=false;
  await draftPane({pluginId:'herdr-preview'},{projectId:project,paneId:p1.id},p1,' x ',navigate as any,null);
  expect(navigate.openPanelAgent.mock.calls[0][0].draft.prompt).toContain(' x ');
  rpc.mockResolvedValue({text:'   '});await expect(draftPane({pluginId:'h'},{projectId:project,paneId:p1.id},p1,'',navigate as any,null)).rejects.toThrow('no output');
  await draftPane({pluginId:'h'},{projectId:project,paneId:p1.id},p1,'x',navigate as any,null,()=>false);
  expect(navigate.openPanelAgent).toHaveBeenCalledTimes(1);
});

it('preserves the endpoint from a pane link through terminal controls, chat references and the side-panel follower', async () => {
  const pluginId = 'herdr-preview';
  const terminals = ['demo', 'named'].map(kind => ({ id: kind + '-pty', title: kind }));
  list.mockResolvedValue(terminals);
  rpc.mockImplementation(async (plugin, method, args) => {
    expect(args.projectId).toBe(project);
    expect(['demo', 'named']).toContain(args.workspaceKind);
    if (method === 'terminalTarget') return { ...target, terminalSessionId: args.workspaceKind + '-pty' };
    if (method === 'pane') return { text: args.workspaceKind + ' output' };
    return service(plugin, method, args);
  });
  navigate.openPanelTool.mockReturnValue(true);
  navigate.addThreadContext.mockReturnValue(true);
  const link = (kind: string) => [project, kind, p1.id, p1.terminalId].join('/');
  const view = render(<Panel pluginId={pluginId} subPath={link('demo')} />);
  for (const kind of ['demo', 'named']) {
    view.rerender(<Panel pluginId={pluginId} subPath={link(kind)} />);
    await screen.findByText(kind + ' output');
    const scope = { projectId: project, workspaceKind: kind };
    expect(rpc).toHaveBeenCalledWith(pluginId, 'terminalTarget', scope);
    expect(rpc).toHaveBeenCalledWith(pluginId, 'pane', { ...scope, id: p1.id, terminalId: p1.terminalId });
    expect(navigate.setPageContext).toHaveBeenLastCalledWith(expect.objectContaining({ resourceId: link(kind) }));
    links.on.mock.calls.at(-1)![1](encodeURIComponent(link(kind)));
    expect(navigate.toPluginPanel).toHaveBeenLastCalledWith('herdr', { subPath: link(kind) });

    fireEvent.click(button('Open pane'));
    await screen.findByRole('button', { name: 'Split right' });
    expect(screen.getByLabelText('Live terminal').getAttribute('data-session')).toBe(kind + '-pty');
    expect(rpc).toHaveBeenCalledWith(pluginId, 'desktop.paneAction', { ...scope, action: 'focus', id: p1.id, terminalId: p1.terminalId });
    fireEvent.click(button('Split right'));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith(pluginId, 'desktop.paneAction', { ...scope, action: 'splitRight' }));
    await waitFor(() => expect(button('Use in chat').hasAttribute('disabled')).toBe(false));
    fireEvent.click(button('Use in chat'));
    await waitFor(() => expect(navigate.addThreadContext).toHaveBeenLastCalledWith(expect.objectContaining({
      text: kind + ' output', source: expect.objectContaining({ resourceId: link(kind), path: 'zana://plugin/' + pluginId + '/pane?d=' + encodeURIComponent(link(kind)) }),
    })));
    fireEvent.click(button('Follow pane'));
    const params = { ...scope, paneId: p1.id, terminalId: p1.terminalId };
    await waitFor(() => expect(navigate.openPanelTool).toHaveBeenLastCalledWith({ actionId: 'follow-pane', title: 'Follow pane', params }));
    view.rerender(<Follow pluginId={pluginId} projectId={project} params={params} threadId="" />);
    expect(await screen.findByText(kind + ' output')).toBeTruthy();
    expect(screen.getByText('Read only')).toBeTruthy();
  }
  expect(create).not.toHaveBeenCalled();
});
it('opens a read-only follower beside the terminal, then locally when the host has no side panel',async()=>{
  navigate.openPanelTool.mockReturnValueOnce(true);await live();fireEvent.click(button('Follow pane'));
  await waitFor(()=>expect(navigate.openPanelTool).toHaveBeenCalledWith({actionId:'follow-pane',title:'Follow pane',params:{projectId:project,paneId:p1.id,terminalId:p1.terminalId}}));
  fireEvent.click(button('Follow pane'));await screen.findByText('Read only');expect(await screen.findByText('Output w1:p1')).toBeTruthy();
  fireEvent.click(button('Back'));await screen.findByRole('searchbox');
});
it('updates the follower without ever focusing or writing to the source and pauses inactive tabs',async()=>{
  const props={pluginId:'herdr-preview',projectId:project,params:{paneId:p2.id,projectId:project,terminalId:'term_bb'},threadId:'thread'};
  const view=render(<Follow {...props}/>);expect(await screen.findByText('Output w1:p2')).toBeTruthy();
  output='Later';await waitFor(()=>expect(screen.getByText('Later w1:p2')).toBeTruthy(),{timeout:2400});
  fireEvent.click(button('Choose pane to follow'));fireEvent.click(screen.getByRole('option',{name:'SF Pi'}));await screen.findByText('Later w1:p1');
  fireEvent.click(button('Use in chat'));await waitFor(()=>expect(navigate.openPanelAgent).toHaveBeenCalled());
  view.rerender(<Follow {...props} active={false}/>);expect(rpc.mock.calls.some(c=>c[1].startsWith('desktop.'))).toBe(false);
  view.rerender(<Follow {...props} projectId="other"/>);expect(screen.getByText('This pane belongs to another project.')).toBeTruthy();
});
it('opens an exact pane reference read-only and handles invalid or stale terminal identities',async()=>{
  render(<Panel pluginId="herdr-preview" subPath={url}/>);await screen.findByRole('heading',{name:'Shell'});
  expect(rpc).toHaveBeenCalledWith('herdr-preview','pane',{projectId:project,id:p2.id,terminalId:p2.terminalId});
  expect(rpc.mock.calls.some(c=>c[1].startsWith('desktop.'))).toBe(false);
  const callback=links.on.mock.calls[0][1];callback(url);callback('bad');expect(navigate.toPluginPanel).toHaveBeenCalledOnce();
  cleanup();render(<Panel pluginId="herdr-preview" subPath={project+'/w1:p2/term_dead'}/>);await screen.findByText('This pane is no longer available.');
  expect(screen.queryByRole('button',{name:'Open pane'})).toBeNull();expect(parseLocation('%zz')).toBeUndefined();expect(parseLocation('')).toBeUndefined();
});
it('offers a project starter only on explicit request and reuses the expected launch command',async()=>{
  fields={terminalProjectId:project,workbenchTitle:plan.title,workbenchCommand:plan.command};
  list.mockResolvedValue([{id:'unrelated',title:plan.title,launchCommand:'other'}]);render(<Project pluginId="herdr-preview" projectId={project}/>);
  await screen.findByText('Open a project workbench');expect(create).not.toHaveBeenCalled();
  await chooseThemeBeforeStarting();
  fireEvent.click(button('SF Pi + shell'));await screen.findByRole('button',{name:'Split right'});
  expect(create).toHaveBeenCalledWith({command:plan.command,title:plan.title});
  expect(rpc).toHaveBeenCalledWith('herdr-preview','desktop.finishWorkbench',{projectId:project,preset:'pi-shell',sessionId:'new-shell'});
  expect(screen.getByLabelText('Live terminal').getAttribute('data-session')).toBe('new-shell');
});
it('deduplicates starts, validates plans and recovers by immutable launch command',async()=>{
  const src={pluginId:'herdr-preview',projectId:project};const pending=defer<any>();rpc.mockImplementation(async(p,m,a)=>m==='desktop.startWorkbench'?pending.promise:service(p,m,a));
  list.mockResolvedValue([{id:'recover',title:plan.title,launchCommand:plan.command}]);const start=startSession(src,project,'shell');
  expect(startSession(src,project,'shell')).toBe(start);pending.resolve(plan);expect((await start).terminalSessionId).toBe('recover');expect(create).not.toHaveBeenCalled();
  rpc.mockResolvedValue({});await expect(startSession(src,project,'shell')).rejects.toThrow('incomplete');
  expect(await resolveSession(src,{terminalProjectId:project})).toBeUndefined();
});

it('coalesces concurrent cold starts per endpoint and remembers each resulting terminal independently', async () => {
  const pluginId = 'herdr-preview';
  const demo = { pluginId, projectId: project, workspaceKind: 'demo' as const };
  const named = { ...demo, workspaceKind: 'named' as const };
  const hold = defer<void>();
  list.mockResolvedValue([]);
  rpc.mockImplementation(async (plugin, method, args) => {
    if (method === 'desktop.startWorkbench') {
      await hold.promise;
      return { ...plan, command: 'attach-' + args.workspaceKind };
    }
    return service(plugin, method, args);
  });
  create.mockImplementation(async ({ command }) => ({ id: 'pty-' + command }));
  const a = startSession(demo, project, 'shell');
  const b = startSession(named, project, 'shell');
  expect(startSession(demo, project, 'shell')).toBe(a);
  expect(a).not.toBe(b);
  hold.resolve();
  expect((await Promise.all([a, b])).map(result => result.terminalSessionId)).toEqual(['pty-attach-demo', 'pty-attach-named']);
  for (const source of [demo, named]) {
    const command = 'attach-' + source.workspaceKind;
    const id = 'pty-' + command;
    expect(rpc).toHaveBeenCalledWith(pluginId, 'desktop.finishWorkbench', {
      projectId: project, workspaceKind: source.workspaceKind, preset: 'shell', sessionId: id,
    });
    list.mockResolvedValue([{ id, title: 'Renamed terminal', launchCommand: command }]);
    expect(await resolveSession(source, { terminalProjectId: project, workbenchTitle: plan.title, workbenchCommand: command })).toBe(id);
  }
});
it('routes the project palette action and degrades a failed project lookup cleanly',async()=>{
  const toProject=vi.fn();expect(slots.commandPaletteAction.isAvailable({})).toBe(false);
  slots.commandPaletteAction.run({projectId:project,toProject});expect(toProject).toHaveBeenCalledWith(project,{tabId:'herdr-workbench'});
  rpc.mockRejectedValue(new Error('Remote workbenches are unavailable'));render(<Project pluginId="herdr-preview" projectId={project}/>);
  expect((await screen.findByRole('alert')).textContent).toContain('Remote workbenches');expect(screen.queryByRole('button',{name:'SF Pi + shell'})).toBeNull();
});
it('drops a late result after changing plugin or pane',async()=>{
  const slow=defer<number>();function Probe({id}:{id:string}){const r=useRead(id,()=>id==='first'?slow.promise:Promise.resolve(2));return <p>{r.value}</p>;}
  const view=render(<Probe id="first"/>);view.rerender(<Probe id="second"/>);await screen.findByText('2');await act(async()=>slow.resolve(1));expect(screen.queryByText('1')).toBeNull();
});

it('keeps a missing or retired follower pane from falling through to a replacement and can refresh connections', async () => {
  rpc.mockImplementation(async (p,m,a) => m==='overview' ? Promise.reject(new Error('Socket unavailable')) : service(p,m,a));
  const view = render(<Follow pluginId="herdr-preview" params={{projectId:project,paneId:p2.id,terminalId:'term_old'}} threadId="" />);
  expect((await screen.findByRole('alert')).textContent).toContain('Socket unavailable');
  rpc.mockImplementation(async (...args)=>service(...args as Parameters<typeof service>));fireEvent.click(button('Refresh panes'));
  await screen.findByText('This pane is no longer available.');
  expect(rpc.mock.calls.some(c=>c[1]==='pane')).toBe(false);
  view.rerender(<Follow pluginId="herdr-preview" params={null} projectId={project} threadId="" />);
  expect(await screen.findByText('Output w1:p1')).toBeTruthy();
});
it('presents pane read failures, empty output and unavailable geometry without losing browser navigation',async()=>{
  data.layouts[0].panes = [];
  rpc.mockImplementation(async (p,m,a)=>m==='pane'?Promise.reject(new Error('Pane read failed')):service(p,m,a));
  await browse();expect((await screen.findByRole('alert')).textContent).toContain('Pane read failed');expect(screen.queryByRole('group',{name:'Tab layout'})).toBeNull();
  rpc.mockImplementation(async (p,m,a)=>m==='pane'?{text:'  '}:service(p,m,a));fireEvent.click(button('Refresh'));
  expect(await screen.findByText('This pane has no output yet.')).toBeTruthy();
  fireEvent.click(button('Terminal')); await screen.findByLabelText('Live terminal');
});
it('adopts an explicitly attached live shell first and can recreate a stopped configured shell',async()=>{
  const source={pluginId:'herdr-preview'}, binding={...target,workbenchTitle:plan.title,workbenchCommand:plan.command};
  expect(await resolveSession(source,binding)).toBe('bound');
  list.mockResolvedValue([{id:'unrelated',title:plan.title,launchCommand:'other'}]);expect(await resolveSession(source,binding)).toBeUndefined();
  list.mockResolvedValue([{id:'adopted',title:plan.title,launchCommand:plan.command}]);expect(await resolveSession(source,binding)).toBe('adopted');
});
it('restores an addressed standalone pane to a newly attached project terminal on explicit open',async()=>{
  fields={terminalProjectId:project,workbenchCommand:plan.command,workbenchTitle:plan.title};
  list.mockResolvedValue([]);render(<Panel pluginId="herdr-preview" subPath={url}/>);
  await screen.findByText('Output w1:p2');fireEvent.click(button('Open pane'));
  await screen.findByRole('region',{name:'Live terminal'});
  expect(create).toHaveBeenCalledOnce();expect(rpc).toHaveBeenCalledWith('herdr-preview','desktop.paneAction',{projectId:project,action:'focus',id:p2.id,terminalId:p2.terminalId});
});

it('offers a searchable registered-project picker on a fresh installation, keeping a rejected remote choice in place', async () => {
  projects.mockReturnValue({status:'ready',projects:[{id:'remote',name:'Remote checkout'},{id:project,name:'Local editor'},
    ...Array.from({length:6},(_,i)=>({id:'p'+i,name:'Project '+i}))]});
  rpc.mockImplementation(async (p,m,a)=>{
    if(m==='terminalTarget' && !a?.projectId) throw new Error('Choose a registered Zana project to open a Herdr workbench.');
    if(m==='terminalTarget' && a.projectId==='remote') throw new Error('Herdr workbenches require a registered local macOS or Linux project.');
    return service(p,m,a);
  });
  render(<Panel pluginId="herdr-preview"/>);await screen.findByRole('button',{name:'Choose a local project'});
  await chooseThemeBeforeStarting();
  fireEvent.click(button('Choose a local project'));
  expect(screen.getByRole('listbox')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Retry'})).toBeNull();
  fireEvent.click(screen.getByRole('option',{name:'Remote checkout'}));
  expect((await screen.findByRole('alert')).textContent).toContain('registered local');expect(navigate.toProject).not.toHaveBeenCalled();
  fireEvent.click(button('Choose a local project'));fireEvent.click(screen.getByRole('option',{name:'Local editor'}));
  await waitFor(()=>expect(navigate.toProject).toHaveBeenCalledWith(project,{tabId:'herdr-workbench'}));expect(create).not.toHaveBeenCalled();
});
it('shows useful guidance in the fresh picker before and after an empty project catalogue loads', async () => {
  projects.mockReturnValue({status:'loading',projects:[]});
  rpc.mockRejectedValue(new Error('Choose a registered Zana project to open a Herdr workbench.'));
  const view=render(<Panel pluginId="herdr-preview"/>);expect(await screen.findByText('Loading projects…')).toBeTruthy();
  projects.mockReturnValue({status:'ready',projects:[]});view.rerender(<Panel pluginId="herdr-preview"/>);
  expect(screen.getByText('Add a local project in the Zana sidebar to open its workbench.')).toBeTruthy();
});
