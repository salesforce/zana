/**
 * @vitest-environment happy-dom
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { usePluginRuntimeContext } from './PluginSlotBoundary.js';
import { afterEach, describe, expect, it } from 'vitest';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk';
import { PluginSettingsSections } from './PluginSettingsSections.js';
import { clearPluginSlots, interpretPluginApp } from './plugin-slots.js';

afterEach(() => {
  cleanup();
  clearPluginSlots('custom-instructions');
  clearPluginSlots('memory');
  clearPluginSlots('example');
});

describe('PluginSettingsSections', () => {
  it('only mounts explicit machine setup shortcuts on the connection page', () => {
    interpretPluginApp('example', definePluginApp(app => {
      app.slots.settingsSection({ id: 'jobs', experimental_showInMachines: true, component: () => <span>Jobs</span> });
      app.slots.settingsSection({ id: 'connect', experimental_machineSetup: true, component: () => <button>Provider setup</button> });
    }));
    render(<PluginSettingsSections machineSetup />);
    expect(screen.getByRole('button', { name: 'Provider setup' })).toBeTruthy();
    expect(screen.queryByText('Jobs')).toBeNull();
    act(() => { clearPluginSlots('example'); });
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('keeps the plugin settings mount and updates Machines with the active generation', () => {
    function Jobs({ pluginId }: { pluginId: string }) {
      const context = usePluginRuntimeContext();
      return <span>{pluginId}/{context.pluginId}/{context.generation}</span>;
    }
    const definition = definePluginApp(app => {
      app.slots.settingsSection({ id: 'jobs', experimental_showInMachines: true, component: Jobs });
      app.slots.settingsSection({ id: 'local', component: () => <p>Plugin only</p> });
    });
    const { rerender } = render(<PluginSettingsSections machines />);
    expect(screen.queryByTestId('plugin-settings-sections')).toBeNull();
    act(() => { interpretPluginApp('example', definition); });
    const original = screen.getByText(/^example\/example\/\d+$/).textContent;
    expect(screen.queryByText('Plugin only')).toBeNull();
    act(() => { interpretPluginApp('example', definition); });
    expect(screen.getByText(/^example\/example\/\d+$/).textContent).not.toBe(original);
    rerender(<PluginSettingsSections pluginId="example" />);
    expect(screen.getByText('Plugin only')).toBeTruthy();
    expect(screen.getByText(/^example\/example\/\d+$/)).toBeTruthy();
    rerender(<PluginSettingsSections machines />);
    act(() => { clearPluginSlots('example'); });
    expect(screen.queryByTestId('plugin-settings-sections')).toBeNull();
  });

  it('mounts only the requested plugin’s settings section', () => {
    interpretPluginApp(
      'custom-instructions',
      definePluginApp((app) => {
        app.slots.settingsSection({
          id: 'custom-instructions',
          description: 'Host-wide extra instructions.',
          component: () => <textarea aria-label="Custom instructions" />
        });
      })
    );
    interpretPluginApp(
      'memory',
      definePluginApp((app) => {
        app.slots.settingsSection({
          id: 'memory',
          title: 'Memory',
          component: () => <p>Memory settings</p>
        });
      })
    );

    render(<PluginSettingsSections pluginId="custom-instructions" />);
    expect(screen.getByTestId('plugin-settings-sections')).toBeTruthy();
    expect(screen.getByLabelText('Custom instructions')).toBeTruthy();
    expect(screen.getByText('Host-wide extra instructions.')).toBeTruthy();
    expect(screen.queryByText('Memory settings')).toBeNull();
  });

  it('renders settingsSection title', () => {
    interpretPluginApp(
      'memory',
      definePluginApp((app) => {
        app.slots.settingsSection({
          id: 'memory',
          title: 'Memory',
          description: 'Persisted notes.',
          component: () => <p>Memory settings</p>
        });
      })
    );
    render(<PluginSettingsSections pluginId="memory" />);
    expect(screen.getByText('Memory')).toBeTruthy();
    expect(screen.getByText('Persisted notes.')).toBeTruthy();
  });
});
