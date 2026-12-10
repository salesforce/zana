import { usePanelProfileBinding } from '../../components/work-modes/profile-binding.js';
import { useMemo, useSyncExternalStore } from 'react';
import { AppModulePanel } from '../../modules/ModulePanelHost.js';
import { useMergedModules } from '../../modules/index.js';
import { listNavPanels, subscribePluginSlots } from '../../plugins/plugin-slots.js';
import { PluginSlotBoundary } from '../../plugins/PluginSlotBoundary.js';
import { PluginPanelHostLayout } from './PluginPanelHostLayout.js';
import { PluginLoadFailure } from '../../plugins/PluginLoadFailure.js';

export function PluginPanelPaneView({
  pluginId,
  panelPath,
  subPath
}: {
  pluginId: string;
  panelPath: string;
  subPath: string;
}) {
  const panels = useSyncExternalStore(subscribePluginSlots, listNavPanels, listNavPanels);
  const modules = useMergedModules();
  const panel = useMemo(() => {
    const forPlugin = panels.filter((row) => row.pluginId === pluginId);
    if (forPlugin.length === 0) return null;
    return forPlugin.find((row) => (row.path ?? row.id) === panelPath) ?? forPlugin[0] ?? null;
  }, [panelPath, panels, pluginId]);

  const viewProfile = usePanelProfileBinding(pluginId, panel?.id, panel?.experimental_basicHomeFor);
  let body;
  if (panel) {
    const Component = panel.component;
    body = (
      <div className="module-panel-host split-plugin-pane">
        <div className="module-panel-slot panel-body--full">
          <PluginSlotBoundary pluginId={panel.pluginId} generation={panel.generation}>
            <Component pluginId={panel.pluginId} subPath={subPath} viewProfile={viewProfile} />
          </PluginSlotBoundary>
        </div>
      </div>
    );
  } else if (modules.some((row) => row.id === pluginId)) {
    const module = modules.find((row) => row.id === pluginId)!;
    body = 'loadError' in module && typeof module.loadError === 'string'
      ? <PluginLoadFailure pluginId={pluginId} name={module.title} detail={module.loadError} />
      : <AppModulePanel moduleId={pluginId} />;
  } else {
    body = <div className="split-pane-empty">This plugin panel is not available.</div>;
  }

  return (
    <PluginPanelHostLayout pluginId={pluginId} panelPath={panelPath} subPath={subPath}>
      {body}
    </PluginPanelHostLayout>
  );
}
