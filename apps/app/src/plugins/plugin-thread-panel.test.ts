/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { interpretPluginApp, clearPluginSlots } from './plugin-slots.js';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk';
import { emptyToolDock, loadToolDock, saveToolDock } from '../components/thread/secondary-panel/threadToolDock.js';
import { loadSecondaryPanelState } from '../components/thread/secondary-panel/threadSecondaryPanelState.js';
import { openPluginThreadPanel } from './plugin-thread-panel.js';

afterEach(() => {
  clearPluginSlots('tasks');
});

describe('openPluginThreadPanel', () => {
  it('returns false when there is no thread', () => {
    expect(
      openPluginThreadPanel({ pluginId: 'tasks', threadId: null, actionId: 'board' })
    ).toBe(false);
  });

  it('returns false when the action is not registered', () => {
    expect(
      openPluginThreadPanel({ pluginId: 'tasks', threadId: 'thr_1', actionId: 'board' })
    ).toBe(false);
  });

  it('opens a registered thread panel and notifies listeners', () => {
    interpretPluginApp(
      'tasks',
      definePluginApp((app) => {
        app.slots.threadPanelAction({
          id: 'board',
          title: 'Tasks',
          component: () => null
        });
      })
    );
    saveToolDock('thr_1', { ...emptyToolDock(), bottomIds: ['plan'], bottomActiveId: 'plan' });
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    expect(
      openPluginThreadPanel({ pluginId: 'tasks', threadId: 'thr_1', actionId: 'board' })
    ).toBe(true);
    expect(dispatch).toHaveBeenCalled();
    dispatch.mockRestore();
    const active = loadSecondaryPanelState('thr_1').activeId;
    expect(active).not.toBe('info');
    expect(loadToolDock('thr_1')).toMatchObject({ rightActiveId: active, bottomActiveId: 'plan' });
    saveToolDock('thr_1', { ...emptyToolDock(), bottomIds: [active], collapsed: true });
    openPluginThreadPanel({ pluginId: 'tasks', threadId: 'thr_1', actionId: 'board' });
    expect(loadToolDock('thr_1')).toMatchObject({ bottomActiveId: active, collapsed: false });
    localStorage.clear();
  });

  it('opens a plugin page\'s own tool only in that page\'s panel', () => {
    interpretPluginApp(
      'tasks',
      definePluginApp((app) => {
        app.slots.threadPanelAction({ id: 'graph', title: 'Graph', scopes: ['plugin-page'], component: () => null });
        app.slots.threadPanelAction({ id: 'cli', title: 'CLI', scopes: ['agent-session'], component: () => null });
      })
    );
    expect(openPluginThreadPanel({ pluginId: 'tasks', threadId: 'thr_1', actionId: 'graph' })).toBe(false);
    expect(openPluginThreadPanel({ pluginId: 'tasks', threadId: 'plugin-panel:tasks:board@p1', actionId: 'graph' })).toBe(true);
    expect(openPluginThreadPanel({ pluginId: 'tasks', threadId: 'cli_1', actionId: 'cli' })).toBe(true);
  });
});
