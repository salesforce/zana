import { useMemo, useSyncExternalStore } from 'react';
import { usePanelProfileBinding } from '../components/work-modes/profile-binding.js';
import { listNavPanels, subscribePluginSlots } from './plugin-slots.js';
import { PluginSlotBoundary } from './PluginSlotBoundary.js';
import { useRouteState } from '../hooks/useRouteState.js';
import { PluginPanelHostLayout } from '../views/thread-detail/PluginPanelHostLayout.js';

/**
 * Renders the active plugin navPanel (every panel, not only the first) with the
 * real URL `subPath`. Falls back to nothing when nav is not a plugin panel.
 */
export function PluginNavPanelHost() {
  const route = useRouteState();
  const panels = useSyncExternalStore(subscribePluginSlots, listNavPanels, listNavPanels);
  const panel = useMemo(() => {
    const forPlugin = panels.filter((row) => row.pluginId === route.nav);
    if (forPlugin.length === 0) return null;
    if (route.pluginPanelPath) {
      return forPlugin.find((row) => (row.path ?? row.id) === route.pluginPanelPath) ?? forPlugin[0] ?? null;
    }
    return forPlugin[0] ?? null;
  }, [panels, route.nav, route.pluginPanelPath]);

  const viewProfile = usePanelProfileBinding(route.nav, panel?.id, panel?.experimental_basicHomeFor);
  if (!panel) return null;
  const Component = panel.component;
  return (
    <div className="module-panel-host">
      <PluginPanelHostLayout pluginId={panel.pluginId} panelPath={panel.path ?? panel.id} subPath={route.pluginSubPath}>
        <div className="module-panel-slot panel-body--full">
          <PluginSlotBoundary pluginId={panel.pluginId} generation={panel.generation}>
            <Component pluginId={panel.pluginId} subPath={route.pluginSubPath} viewProfile={viewProfile} />
          </PluginSlotBoundary>
        </div>
      </PluginPanelHostLayout>
    </div>
  );
}

export function useHasPluginNavPanel(nav: string): boolean {
  const panels = useSyncExternalStore(subscribePluginSlots, listNavPanels, listNavPanels);
  return panels.some((panel) => panel.pluginId === nav);
}
