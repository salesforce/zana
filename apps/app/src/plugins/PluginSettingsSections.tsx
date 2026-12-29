import { useSyncExternalStore } from 'react';
import { listSettingsSections, subscribePluginSlots } from './plugin-slots.js';
import { PluginSlotBoundary } from './PluginSlotBoundary.js';

/**
 * Plugin `settingsSection` slot mounts on that plugin's Settings page
 * alongside the host `settings.define` form. Only opted-in sections also mount
 * below the native machine list.
 */
export function PluginSettingsSections(props: { pluginId: string } | { machines: true } | { machineSetup: true }) {
  const sections = useSyncExternalStore(
    subscribePluginSlots,
    listSettingsSections,
    listSettingsSections
  ).filter((section) => 'pluginId' in props
    ? section.pluginId === props.pluginId
    : 'machineSetup' in props
      ? section.experimental_machineSetup === true && !section.title
      : section.experimental_showInMachines === true
  );
  if (sections.length === 0) return null;
  if ('machineSetup' in props) {
    return (
      <div className="add-machine-providers" role="group" aria-label="Other ways to connect">
        {sections.map(({ component: Shortcut, pluginId, id, generation }) => (
          <PluginSlotBoundary key={`${pluginId}:${id}:${generation}`} pluginId={pluginId} generation={generation}>
            <Shortcut pluginId={pluginId} />
          </PluginSlotBoundary>
        ))}
      </div>
    );
  }
  return (
    <div className="plugin-settings-sections" data-testid="plugin-settings-sections">
      {sections.map((section) => {
        const Component = section.component;
        return (
          <div
            key={`${section.pluginId}:${section.id}:${section.generation}`}
            className="ext-plugin-settings-panel"
          >
            {section.title ? <h4 className="plugin-setting-label">{section.title}</h4> : null}
            {section.description ? (
              <p className="plugin-setting-desc">{section.description}</p>
            ) : null}
            <PluginSlotBoundary pluginId={section.pluginId} generation={section.generation}>
              <Component pluginId={section.pluginId} />
            </PluginSlotBoundary>
          </div>
        );
      })}
    </div>
  );
}
