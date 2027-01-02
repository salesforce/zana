// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Host } from '@zana-ai/zcc-domain/thread-runtime';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk';
import { clearPluginSlots, interpretPluginApp } from './plugin-slots.js';
import { usePluginRuntimeContext } from './PluginSlotBoundary.js';
import MachineSetup, { MachineReconnect } from './MachineSetup.js';

const h = vi.hoisted(() => ({
  desktop: true, scoped: false,
  hosts: [{ id: 'main', name: 'Local', isPrimary: true, status: 'connected' },
    { id: 'one', name: 'Lab', isPrimary: false, status: 'connected' },
    { id: 'off', name: 'Away', isPrimary: false, status: 'disconnected' }],
  config: vi.fn(async () => ({ publicAppUrl: 'https://example.org' }))
}));
vi.mock('../hooks/useHosts.js', () => ({ useHosts: () => h.hosts }));
vi.mock('../lib/windowScope.js', () => ({ isScopedWindow: () => h.scoped }));
vi.mock('../lib/pluginViewSurface.js', () => ({ getPluginViewTarget: () => null }));
vi.mock('../lib/app-surface.js', () => ({ hasDesktopBridge: () => h.desktop }));
vi.mock('../lib/product-client.js', () => ({ product: { config: { get: h.config } } }));
vi.mock('../store.js', () => ({ useData: (fn: any) => fn({ projects: [] }) }));
vi.mock('../components/AddMachineProjectDialog.js', () => ({
  AddMachineProjectDialog: ({group, onAdded}: any) => <button onClick={onAdded}>Add to {group.name}</button>
}));
vi.mock('../views/settings/AddMachineDialog.js', () => ({
  AddMachineDialog: ({initialMethod, onClose}: any) => <button onClick={onClose}>Native {initialMethod}</button>
}));
afterEach(() => {
  cleanup();
  clearPluginSlots('test-cloud');
  clearPluginSlots('another-cloud');
  h.desktop = true;
  h.scoped = false;
  vi.clearAllMocks();
});

it('mounts only the chosen provider under its own identity and confines Project setup to connected machines', () => {
  const close = vi.fn();
  interpretPluginApp('test-cloud', definePluginApp(app => {
    app.slots.settingsSection({ id: 'prefs', title: 'Preferences', component: () => null });
    app.slots.settingsSection({ id: 'connection', title: 'Cloud Lab', experimental_machineSetup: true,
      component: function Setup({machineSetup}) {
        const {pluginId} = usePluginRuntimeContext();
        const machine = machineSetup!.lookup('one')!;
        return <div><button onClick={() => machine.addProject()}>{pluginId}</button>
          <button onClick={() => machineSetup!.lookup('off')!.addProject()}>Offline</button>
          <span>{String(machineSetup!.lookup('main'))}</span></div>;
      }
    });
  }));
  render(<MachineSetup onClose={close}/>);
  expect(screen.queryByText('Preferences')).toBeNull();
  expect(screen.queryByText('test-cloud')).toBeNull();
  fireEvent.click(screen.getByText('Cloud Lab'));
  expect(screen.getByText('undefined')).toBeTruthy();
  fireEvent.click(screen.getByText('Offline'));
  fireEvent.click(screen.getByText('test-cloud'));
  expect(h.config).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Add to Lab'));
  expect(close).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('survives a provider disappearing, supports cancellation and lists only online remote machines', () => {
  interpretPluginApp('test-cloud', definePluginApp(app => app.slots.settingsSection({
    id: 'lab', title: 'Custom cloud', experimental_machineSetup: 'configure', component: () => <div>Active</div>
  })));
  const close = vi.fn();
  render(<MachineSetup onClose={close}/>);
  fireEvent.click(screen.getByRole('button', {name: /Custom cloud Configure/}));
  act(() => clearPluginSlots('test-cloud'));
  expect(screen.getByRole('alert').textContent).toContain('no longer available');
  fireEvent.click(screen.getByRole('button', {name: 'Add Project'}));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.queryByText('Local')).toBeNull();
  expect(dialog.queryByText('Away')).toBeNull();
  fireEvent.click(dialog.getByText('Lab'));
  fireEvent.click(dialog.getByText('Back'));
  fireEvent.click(dialog.getByLabelText('Close setup'));
  expect(close).toHaveBeenCalledOnce();
});

it.each([true, false])('opens the native connection form only on demand, desktop = %s', async desktop => {
  h.desktop = desktop;
  const close = vi.fn();
  render(<MachineSetup onClose={close}/>);
  expect(h.config).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Add machine/ }));
  await screen.findByText(desktop ? 'Native ssh' : 'Native command');
  fireEvent(screen.getByRole('dialog'), new Event('cancel', {cancelable: true}));
  expect(close).toHaveBeenCalledOnce();
});

it('keeps machine management out of locked windows', () => {
  h.scoped = true;
  render(<MachineSetup onClose={vi.fn()}/>);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByText(/main window/)).toBeTruthy();
});

it('only offers the Project shortcut after a remote host connects and never retargets an open form', () => {
  const previous = h.hosts;
  const close = vi.fn();
  try {
    h.hosts = previous.filter(row => row.id !== 'one');
    const { rerender } = render(<MachineSetup onClose={close}/>);
    expect(screen.queryByText('Connected machine')).toBeNull();
    h.hosts = previous;
    rerender(<MachineSetup onClose={close}/>);
    fireEvent.click(screen.getByText('Connected machine'));
    fireEvent.click(screen.getByText('Lab'));
    expect(screen.getByText('Add to Lab')).toBeTruthy();
    h.hosts = previous.filter(row => row.id !== 'one');
    rerender(<MachineSetup onClose={close}/>);
    expect(screen.getByRole('alert').textContent).toContain('disconnected');
    fireEvent.click(screen.getByText('Back'));
    expect(screen.getByText('Connect a machine first.')).toBeTruthy();
    fireEvent.click(screen.getByText('Done'));
    expect(close).toHaveBeenCalledOnce();
  } finally {
    h.hosts = previous;
  }
});

function registerCloud(id = 'test-cloud') {
  interpretPluginApp(id, definePluginApp(app => {
    app.slots.settingsSection({ id: 'config', title: 'Tools', experimental_machineSetup: 'configure', component: () => null });
    app.slots.settingsSection({ id: 'lab', title: 'Cloud Lab', experimental_machineSetup: true,
      component: function Lab({ machineSetup }) {
        const { pluginId } = usePluginRuntimeContext();
        return <button disabled={!machineSetup?.active || !machineSetup.lookup('off')}>Reconnect via {pluginId}</button>;
      }
    });
  }));
}

function recovery(name = 'Cloud Lab · study', close = vi.fn(), hosts = h.hosts) {
  return <MachineReconnect target={{ hostId: 'off', name }} hosts={hosts as Host[]}
    close={close} ssh={<span>SSH picker</span>} />;
}

it('opens only the matching provider and tracks the original host across roster changes', () => {
  registerCloud();
  const close = vi.fn();
  const { rerender } = render(recovery(undefined, close));
  const dialog = screen.getByRole('dialog', { name: 'Reconnect Cloud Lab · study' });
  expect(within(dialog).getByRole('button', { name: 'Reconnect via test-cloud' }).hasAttribute('disabled')).toBe(false);
  expect(screen.queryByText('SSH picker')).toBeNull();
  expect(screen.queryByText('Add Project')).toBeNull();
  rerender(recovery(undefined, close, [...h.hosts, { ...h.hosts[1]!, id: 'other' }]));
  expect(close).not.toHaveBeenCalled();
  rerender(recovery(undefined, close, h.hosts.map(h => h.id === 'off' ? { ...h, status: 'connected' } : h)));
  expect(close).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('preserves the provider choice on unload and lets the user switch to SSH explicitly', () => {
  registerCloud();
  render(recovery());
  act(() => clearPluginSlots('test-cloud'));
  expect(screen.getByRole('alert').textContent).toContain('no longer available');
  fireEvent.click(screen.getByText('Other connection methods'));
  expect(screen.getByRole('status').textContent).toContain('Enable');
  fireEvent.click(screen.getByText('SSH'));
  expect(screen.getByText('SSH picker')).toBeTruthy();
});

it('opens a provider registered after the host roster without overriding a manual choice', () => {
  render(recovery());
  expect(screen.getByRole('status').textContent).toContain('Enable');
  act(() => registerCloud());
  expect(screen.getByText('Reconnect via test-cloud')).toBeTruthy();
  fireEvent.click(screen.getByText('Other connection methods'));
  act(() => registerCloud());
  expect(screen.getByRole('group', { name: 'Connection methods' })).toBeTruthy();
  expect(screen.queryByText(/Reconnect via/)).toBeNull();
});

it('offers methods for renamed machines and never treats a configure-only section as a provider', () => {
  registerCloud();
  h.desktop = false;
  render(recovery('Renamed'));
  expect(screen.queryByText('SSH')).toBeNull();
  expect(screen.queryByText('Tools')).toBeNull();
  fireEvent.click(screen.getByText('Cloud Lab'));
  expect(screen.getByText('Reconnect via test-cloud')).toBeTruthy();
});

it('does not guess when providers have the same name', () => {
  registerCloud();
  registerCloud('another-cloud');
  render(recovery());
  expect(screen.getAllByText('Cloud Lab')).toHaveLength(2);
  expect(screen.queryByText(/Reconnect via/)).toBeNull();
});

it('keeps ordinary unbound machines on SSH when no provider is registered', () => {
  render(recovery('Lab'));
  expect(screen.getByText('SSH picker')).toBeTruthy();
});

it('keeps provider setup out of scoped windows and closes when a machine is removed', () => {
  registerCloud();
  h.scoped = true;
  const close = vi.fn();
  const { rerender } = render(recovery(undefined, close));
  expect(screen.getByText(/main window/)).toBeTruthy();
  expect(screen.queryByText(/Reconnect via/)).toBeNull();
  rerender(recovery(undefined, close, []));
  expect(close).toHaveBeenCalledOnce();
});
