import { ProfileBinding } from '../../components/work-modes/profile-binding.js';
import type { PluginNavPanelProps } from '@zana-ai/zcc-plugin-sdk/app';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const slots = vi.hoisted(() => ({
  panels: [] as Array<{
    pluginId: string;
    id: string;
    path?: string;
    generation: number;
    experimental_basicHomeFor?: string;
    component: (props: PluginNavPanelProps) => unknown;
  }>,
  modules: [] as Array<{ id: string; title: string; loadError?: string }>
}));

vi.mock('../../plugins/plugin-slots.js', () => ({
  subscribePluginSlots: (listener: () => void) => {
    listener();
    return () => undefined;
  },
  listNavPanels: () => slots.panels
}));

vi.mock('../../modules/index.js', () => ({
  useMergedModules: () => slots.modules
}));

vi.mock('../../modules/ModulePanelHost.js', () => ({
  AppModulePanel: ({ moduleId }: { moduleId: string }) => (
    <div data-testid="compiled-module">{moduleId}</div>
  )
}));

vi.mock('../../plugins/PluginSlotBoundary.js', () => ({
  PluginSlotBoundary: ({ children }: { children: unknown }) => children
}));

import { PluginPanelPaneView } from './PluginPanelPaneView.js';

describe('PluginPanelPaneView', () => {
  it('renders a plugin navPanel slot when one is registered', () => {
    slots.panels = [
      {
        pluginId: 'tasks',
        id: 'panel',
        path: 'panel',
        generation: 1,
        component: ({ pluginId }) => <div>slot:{pluginId}</div>
      }
    ];
    slots.modules = [];
    const html = renderToStaticMarkup(
      <PluginPanelPaneView pluginId="tasks" panelPath="panel" subPath="" />
    );
    expect(html).toContain('slot:tasks');
    expect(html).not.toContain('compiled-module');
    slots.panels = [];
  });

  it('exposes profile bindings only to the selected provider page', () => {
    slots.panels = [{ pluginId: 'records', id: 'queue', generation: 1,
      component: ({viewProfile}) => <span>{viewProfile?.connectionId ?? 'unbound'}</span> }];
    const html = (provider: string) => renderToStaticMarkup(<ProfileBinding.Provider value={{
      provider, binding: { id: 'my-profile', connectionId: 'test-org', showContext: false, setConnection() {} }
    }}><PluginPanelPaneView pluginId="records" panelPath="queue" subPath="today" /></ProfileBinding.Provider>);
    expect(html('records/queue')).toContain('test-org');
    expect(html('records/archive')).toContain('unbound');
    slots.panels = [];
  });

  it('gives a plugin’s Basic home the active View connection only when it matches', () => {
    slots.panels = [{
      pluginId: 'records',
      id: 'today',
      generation: 1,
      experimental_basicHomeFor: 'records/queue',
      component: ({ viewProfile }) => <span>{viewProfile?.connectionId ?? 'unbound'}</span>
    }];
    const render = (provider: string) => renderToStaticMarkup(<ProfileBinding.Provider value={{
      provider, binding: { id: 'personal', connectionId: 'support-org', showContext: false, setConnection() {} }
    }}><PluginPanelPaneView pluginId="records" panelPath="today" subPath="" /></ProfileBinding.Provider>);
    expect(render('records/queue')).toContain('support-org');
    expect(render('records/archive')).toContain('unbound');
    slots.panels = [];
  });

  it('binds a borrowed page by contributor even when another panel belongs to the same plugin', () => {
    const binding = { id: 'personal', connectionId: 'primary-org', showContext: true, setConnection() {} };
    const contributors = new Map([['records/queue', { ...binding, connectionId: 'support-org' }]]);
    const component = ({ viewProfile }: PluginNavPanelProps) => <span>{viewProfile?.connectionId ?? 'unbound'}</span>;
    slots.panels = ['queue', 'archive'].map(id => ({ pluginId: 'records', id, generation: 1, component }));
    const render = (id: string) => renderToStaticMarkup(<ProfileBinding.Provider value={{ provider: 'native/main', binding, contributors }}>
      <PluginPanelPaneView pluginId="records" panelPath={id} subPath="today" /></ProfileBinding.Provider>);
    expect(render('queue')).toContain('support-org');
    expect(render('archive')).toContain('unbound');
    slots.panels = [];
  });

  it('falls back to the compiled AppModule panel when Docs has no navPanel slot', () => {
    slots.panels = [];
    slots.modules = [{ id: 'docs', title: 'Docs' }];
    const html = renderToStaticMarkup(
      <PluginPanelPaneView pluginId="docs" panelPath="panel" subPath="" />
    );
    expect(html).toContain('compiled-module');
    expect(html).toContain('docs');
    expect(html).not.toContain('This plugin panel is not available');
    slots.modules = [];
  });

  it('shows the empty state when neither a slot nor an AppModule exists', () => {
    slots.panels = [];
    slots.modules = [];
    const html = renderToStaticMarkup(
      <PluginPanelPaneView pluginId="missing" panelPath="panel" subPath="" />
    );
    expect(html).toContain('This plugin panel is not available');
  });

  it('shows recovery for a direct link whose first UI import failed', () => {
    slots.panels = [];
    slots.modules = [{ id: 'broken', title: 'Dashboard', loadError: 'Bundle import failed' }];
    const html = renderToStaticMarkup(<PluginPanelPaneView pluginId="broken" panelPath="main" subPath="" />);
    expect(html).toContain('Dashboard couldn’t load');
    expect(html).toContain('Bundle import failed');
    expect(html).toContain('Reload plugin');
    expect(html).not.toContain('compiled-module');
    slots.modules = [];
  });
});
