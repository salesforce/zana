import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginThreadPanelActionRegistration } from '@zana-ai/zcc-plugin-sdk/app';
import { renderToStaticMarkup } from 'react-dom/server';

const projects = vi.hoisted(() => ({
  basic: false,
  current: [] as Array<{ id: string; name?: string; path?: string }>,
  actions: [] as PluginThreadPanelActionRegistration[]
}));

vi.mock('../../../lib/basic-ui.js', () => ({ useBasicUi: () => projects.basic }));
vi.mock('../../../store.js', () => ({
  useData: (selector: (s: { projects: Array<{ id: string }> }) => unknown) => selector({ projects: projects.current })
}));
vi.mock('../../../views/project/ProjectExtensionTab.js', () => ({
  ProjectExtensionTab: () => <div>plugin</div>
}));
vi.mock('../../../plugins/PluginSlotBoundary.js', () => ({
  PluginSlotBoundary: ({ children }: { children: React.ReactNode }) => children
}));

vi.mock('../../../plugins/plugin-slots.js', () => ({
  subscribePluginSlots: (listener: () => void) => {
    listener();
    return () => undefined;
  },
  listThreadPanelActions: () => projects.actions,
  listNewThreadPanelActions: () => []
}));

import { ThreadPluginTab } from './ThreadPluginTab.js';

describe('ThreadPluginTab', () => {
  beforeEach(() => { projects.current = []; projects.actions = []; projects.basic = false; });

  it('only signals Basic while the simplified interface is selected', () => {
    projects.actions = [{
      pluginId: 'example', id: 'details', title: 'Details', generation: 1,
      component: ({ basic }) => <output>{String(basic)}</output>
    }];
    const tab = <ThreadPluginTab moduleId="example" actionId="details" threadId="t1" projectId="p" />;
    projects.basic = true;
    expect(renderToStaticMarkup(tab)).toContain('<output>true</output>');
    projects.basic = false;
    expect(renderToStaticMarkup(tab)).toContain('<output>undefined</output>');
  });

  it.each(['thread-id', 'cli-session-id'])('passes the owning project to native panels for %s', (threadId) => {
    projects.actions = [{
      pluginId: 'example', id: 'inspect', title: 'Inspect', generation: 1,
      component: (props) => <output>{JSON.stringify(props)}</output>
    }];
    const html = renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="inspect" projectId="owner-project" threadId={threadId} params={{ record: '123' }} />);
    expect(html).toContain('owner-project');
    expect(html).toContain(threadId);
    expect(html).toContain('123');
    expect(html).not.toContain('Project is unavailable');
  });

  it('tells the panel which side panel and tab show it, only when known', () => {
    projects.actions = [{
      pluginId: 'example', id: 'inspect', title: 'Inspect', generation: 1,
      component: (props) => <output>{JSON.stringify(props)}</output>
    }];
    expect(renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="inspect" projectId="p1" surface="thread" />)).toContain('&quot;surface&quot;:&quot;thread&quot;');
    expect(renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="inspect" projectId="p1" />)).not.toContain('surface');
    expect(renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="inspect" projectId="p1" tabId="plugin-1" />)).toContain('&quot;tabId&quot;:&quot;plugin-1&quot;');
    expect(renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="inspect" projectId="p1" />)).not.toContain('tabId');
  });

  it('passes keep-alive state only when the host supplies it', () => {
    projects.actions = [{
      pluginId: 'example', id: 'inspect', title: 'Inspect', generation: 1,
      component: (props) => <output>{JSON.stringify(props)}</output>
    }];
    const bare = renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="inspect" projectId="p1" />);
    expect(bare).not.toContain('active');
    expect(bare).not.toContain('tabState');
    const hidden = renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="inspect" projectId="p1" active={false} />);
    expect(hidden).toContain('&quot;active&quot;:false');
    expect(hidden).not.toContain('tabState');
    const saved = renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="inspect" projectId="p1" active tabState={{ docId: 'd1' }} onTabStateChange={() => undefined} />);
    expect(saved).toContain('&quot;active&quot;:true');
    expect(saved).toContain('&quot;tabState&quot;:{&quot;docId&quot;:&quot;d1&quot;}');
    // A tab with no saved state yet still gets an explicit null once it can save.
    const empty = renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="inspect" projectId="p1" onTabStateChange={() => undefined} />);
    expect(empty).toContain('&quot;tabState&quot;:null');
  });

  it('shows a tool only in the side panels it opens in', () => {
    projects.current = [{ id: 'p1', name: 'Alpha', path: '/tmp/alpha' }];
    projects.actions = [{
      pluginId: 'example', id: 'graph', title: 'Graph', generation: 1, scopes: ['plugin-page'], pages: ['studio'],
      component: (props) => <output>{JSON.stringify(props)}</output>
    }];
    const page = { pluginId: 'example', page: 'studio' };
    expect(renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="graph" projectId="p1" surface="plugin-page" page={page} />)).toContain('&quot;surface&quot;:&quot;plugin-page&quot;');
    // In a thread, or beside another page, it is not the plugin's whole project tab either.
    for (const html of [
      renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="graph" projectId="p1" threadId="t1" surface="thread" />),
      renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="graph" projectId="p1" surface="plugin-page" page={{ pluginId: 'example', page: 'orgs' }} />)
    ]) {
      expect(html).toContain('Graph is not available in this panel.');
      expect(html).not.toContain('<output>');
      expect(html).not.toContain('plugin</div>');
    }
  });

  it('keeps unavailable project context optional for native panels', () => {
    projects.actions = [{
      pluginId: 'example', id: 'inspect', title: 'Inspect', generation: 1,
      component: ({ projectId }) => <output>{projectId === undefined ? 'no owner' : projectId}</output>
    }];
    expect(renderToStaticMarkup(<ThreadPluginTab moduleId="example" actionId="inspect" projectId={null} />)).toContain('no owner');
  });

  it('opens a scoped project tab from the launcher but keeps parameterized links in the action', () => {
    projects.current = [{ id: 'p1' }];
    projects.actions = [{
      pluginId: 'example', id: 'document', title: 'Notes', generation: 1, projectTabShortcut: true,
      component: () => <output>Document reader</output>
    }];
    const props = { moduleId: 'example', actionId: 'document', projectId: 'p1' };
    expect(renderToStaticMarkup(<ThreadPluginTab {...props} params={null} />)).toContain('plugin</div>');
    expect(renderToStaticMarkup(<ThreadPluginTab {...props} params={{ path: 'file.md' }} />)).toContain('Document reader');
    expect(renderToStaticMarkup(<ThreadPluginTab {...props} projectId={null} />)).toContain('Project is unavailable');
  });

  it('shows a placeholder when the project is missing', () => {
    projects.current = [];
    const html = renderToStaticMarkup(
      <ThreadPluginTab moduleId="docs" projectId="missing" />
    );
    expect(html).toContain('Project is unavailable');
  });

  it('mounts the project extension tab when the project exists', () => {
    projects.current = [{ id: 'p1', name: 'Alpha', path: '/tmp/alpha' }];
    const html = renderToStaticMarkup(
      <ThreadPluginTab moduleId="docs" projectId="p1" />
    );
    expect(html).toContain('data-testid="thread-plugin-tab"');
    expect(html).toContain('plugin');
    projects.current = [];
  });
});
