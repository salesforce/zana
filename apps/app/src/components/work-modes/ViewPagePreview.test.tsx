// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';
import { interpretPluginApp, clearPluginSlots } from '../../plugins/plugin-slots.js';
import { ViewPagePreview } from './ViewPagePreview.js';
import { reconcilePluginApps } from '../../plugins/plugin-app-loader.js';
import { openThreadViewWindow } from '../../lib/thread-view-windows.js';
vi.mock('../../lib/app-surface.js',()=>({hasDesktopBridge:()=>true}));
vi.mock('../../lib/thread-view-windows.js',()=>({openThreadViewWindow:vi.fn().mockResolvedValue(true)}));

const page = {pluginId:'my-renewals',projectId:'project-1',name:'Renewals',starterRevision:'old',revision:'new'};
const defaults = {page,threadId:'t1',ready:false,busy:false,viewName:'Sales',canPlace:true,added:false,basicHome:false,onPlace:vi.fn()};
afterEach(()=>{cleanup();clearPluginSlots(page.pluginId);vi.clearAllMocks()});
it('only previews a published primary panel and adds its exact destination',()=>{
  interpretPluginApp(page.pluginId, definePluginApp(app => app.slots.navPanel({
    id:'main',title:'Renewals',icon:'List',component:({pluginId})=><button>{pluginId}</button>,
  })));
  const ui=render(<ViewPagePreview {...defaults}/>);
  expect(screen.queryByRole('button',{name:page.pluginId})).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('publish');
  fireEvent.click(screen.getByRole('link',{name:'Build thread'}));
  expect(openThreadViewWindow).toHaveBeenCalledWith({threadId:'t1',projectId:page.projectId});
  ui.rerender(<ViewPagePreview {...defaults} ready/>);
  expect(screen.getByRole('button',{name:page.pluginId})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Add to Sales'}));
  fireEvent.click(screen.getByRole('button',{name:'Make Basic home'}));
  expect(defaults.onPlace.mock.calls).toEqual([[false],[true]]);
  ui.rerender(<ViewPagePreview {...defaults} ready added basicHome/>);
  expect(screen.getByRole<HTMLButtonElement>('button',{name:'Basic home selected'}).disabled).toBe(true);
});
it('identifies a starting, unpublished or unloaded page',()=>{
  const ui=render(<ViewPagePreview {...defaults} busy/>);
  expect(screen.getByRole('status').textContent).toMatch(/Starting/);
  ui.rerender(<ViewPagePreview {...defaults} threadId={undefined}/>);
  expect(screen.getByRole('status').textContent).toMatch(/no published/);
  for (const [status, message] of [['idle','No new build'],['error','The build stopped']]) {
    ui.rerender(<ViewPagePreview {...defaults} status={status}/>);
    expect(screen.getByRole('status').textContent).toContain(message);
  }
  ui.rerender(<ViewPagePreview {...defaults} ready/>);
  expect(screen.getByRole('status').textContent).toMatch(/plugin panel/);
});

it('allows placement only after registration and a successful render', () => {
  const register = (component: () => React.JSX.Element) => interpretPluginApp(page.pluginId,
    definePluginApp(app => app.slots.navPanel({ id: 'main', title: 'Renewals', icon: 'List', component })));
  register(() => <p>Renewals</p>);
  const ui = render(<ViewPagePreview {...defaults} ready canPlace={false}/>);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add to Sales' }).disabled).toBe(true);
  ui.unmount();
  clearPluginSlots(page.pluginId);
  register(() => { throw new Error('Broken plugin'); });
  render(<ViewPagePreview {...defaults} ready/>);
  expect(screen.getByRole('alert').textContent).toMatch(/failed to render/);
  expect(screen.queryByRole('button', { name: 'Make Basic home' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Build thread' })).toBeTruthy();
});

it('waits for the published bundle and excludes the fallback panel if its import failed', async () => {
  const appUrl = '/plugins/my-renewals/assets/app.js?v=2';
  const entry = { id: page.pluginId, name: page.name, description: '', enabled: true, icon: 'List',
    provenance: 'direct' as const, sourceKind: 'path' as const, status: 'running' as const, appUrl };
  const ui = render(<ViewPagePreview {...defaults} page={{...page, appUrl}} ready/>);
  expect(screen.getByRole('status').textContent).toMatch(/load/);
  try {
    await act(() => reconcilePluginApps([entry], { importer: async () => { throw Error('Invalid bundle'); } }));
    expect(screen.getByRole('alert').textContent).toMatch(/could not open/);
    expect(screen.queryByRole('button', {name: 'Make Basic home'})).toBeNull();
    await act(() => reconcilePluginApps([{...entry, appUrl: appUrl + 'x'}], { importer: async () => ({
      default: definePluginApp(app => app.slots.navPanel({ id: 'main', title: 'Renewals', icon: 'List', component: () => <p>Newest revision</p> }))
    }) }));
    ui.rerender(<ViewPagePreview {...defaults} page={{...page, appUrl: appUrl + 'x'}} ready/>);
    expect(screen.getByText('Newest revision')).toBeTruthy();
  } finally {
    ui.unmount();
    await reconcilePluginApps([]);
  }
});
