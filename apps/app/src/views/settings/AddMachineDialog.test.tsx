// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render as renderReact, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk';
import { clearPluginSlots, interpretPluginApp } from '../../plugins/plugin-slots.js';
import type { HostBootstrapEvent } from '@zana-ai/zcc-desktop-contract';
import { AddMachineDialog, AddMachineDialogView } from './AddMachineDialog.js';
import { SetupPageContext } from '../../components/setup/SetupFrame.js';

const render = (ui: React.ReactNode) => renderReact(<MemoryRouter>{ui}</MemoryRouter>);

const api = vi.hoisted(() => ({
  bridge: true,
  openSetup: vi.fn(),
  liveHosts: [] as Array<{ id: string; name: string; status: string }>,
  ssh: { syncHosts: vi.fn(), listHosts: vi.fn() },
  hosts: {
    createJoinCode: vi.fn(),
    list: vi.fn(),
    onChanged: vi.fn(() => () => {}),
    bootstrapBySsh: vi.fn(),
    repair: vi.fn(),
    updateSshIdentity: vi.fn()
  },
  apiJson: vi.fn()
}));
vi.mock('../../lib/fetch-with-app-surface.js', () => ({ apiJson: api.apiJson }));
vi.mock('../../lib/product-client.js', () => ({
  product: { ssh: api.ssh, hosts: api.hosts },
  requestPreferredJoinCode: async () => {
    const issued = await api.hosts.createJoinCode();
    return issued && issued.ok === false ? issued : { ok: true, join: issued };
  }
}));
vi.mock('../../lib/app-surface.js', () => ({ hasDesktopBridge: () => api.bridge }));
vi.mock('../../components/setup/useSetupNavigation.js', () => ({ useSetupNavigation: () => api.openSetup }));
vi.mock('../../hooks/useHosts.js', () => ({ useHosts: () => api.liveHosts }));
vi.mock('../../components/Modal.js', () => ({
  Modal: ({ title, children, footer }: { title: string; children: React.ReactNode; footer?: React.ReactNode }) => (
    <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div>
  )
}));

const command = 'curl -fL --progress-meter --connect-timeout 10 --max-time 60 --retry 2 https://machine.example.com/install.sh | sh -s -- --join-code zcde_abc --host-id host-1 --server https://machine.example.com';
const loopbackCommand = 'curl -fL --progress-meter --connect-timeout 10 --max-time 60 --retry 2 http://127.0.0.1:8780/install.sh | sh -s -- --join-code zcde_abc --host-id host-1 --server http://127.0.0.1:8780';
const sshCommand = "ssh -o ExitOnForwardFailure=yes -R 18782:127.0.0.1:8780 limited-pony 'curl -fL --progress-meter --connect-timeout 10 --max-time 60 --retry 2 http://127.0.0.1:18782/install.sh | sh -s -- --join-code zcde_abc --host-id host-1 --server http://127.0.0.1:18782'";

function view(overrides: Partial<Parameters<typeof AddMachineDialogView>[0]> = {}) {
  return (
    <AddMachineDialogView
      command={command}
      copied={false}
      remainingMs={14 * 60_000 + 58_000}
      expired={false}
      mintError={null}
      loopbackWarning={false}
      viaSsh={false}
      sshHost=""
      sshHosts={[]}
      pairedName={null}
      onSshHostChange={vi.fn()}
      onCopy={vi.fn()}
      onRetryMint={vi.fn()}
      onClose={vi.fn()}
      {...overrides}
    />
  );
}

it('presents machine connection as a normal setup page when page-hosted', () => {
  const onClose = vi.fn();
  render(<SetupPageContext.Provider value={{ active: true, setBusy: vi.fn() }}>
    {view({ onClose, connectBusy: true })}
  </SetupPageContext.Provider>);
  expect(screen.getByRole('region', { name: 'Connect a machine' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Connect a machine' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(onClose).not.toHaveBeenCalled();
  cleanup();
});

it('keeps plugin setup available when the desktop has issued an SSH tunnel command', () => {
  interpretPluginApp('setup-test', definePluginApp(app => {
    app.slots.settingsSection({ id: 'connect', experimental_machineSetup: true, component: () => <button>Connect provider</button> });
  }));
  try {
    const content = (busy: boolean) => <SetupPageContext.Provider value={{ active: true, setBusy: vi.fn() }}>
      {view({ pairingMethod: 'ssh', tunnelIssued: true, connectBusy: busy })}
    </SetupPageContext.Provider>;
    const mounted = render(content(false));
    expect(screen.getByRole('button', { name: 'Connect provider' })).toBeTruthy();
    mounted.rerender(<MemoryRouter>{content(true)}</MemoryRouter>);
    expect(screen.queryByRole('button', { name: 'Connect provider' })).toBeNull();
  } finally {
    cleanup();
    clearPluginSlots('setup-test');
  }
});

describe('AddMachineDialogView', () => {
  it('shows the pairing command, copy, expiry, and waiting status', () => {
    const html = renderToStaticMarkup(view());
    expect(html).toContain('Add a machine');
    expect(html).toContain('Run this on the machine you want to add');
    expect(html).toContain('data-testid="machines-join-command"');
    expect(html).toContain('--join-code zcde_abc');
    expect(html).toContain('Copy');
    expect(html).toContain('Code expires in 14:58');
    expect(html).toContain('This installs the host daemon');
    expect(html).toContain('Waiting for the machine to connect…');
    expect(html).toContain('Done');
    expect(html).not.toContain('only reachable on this computer');
  });

  it('still shows the installer when the origin is loopback, with a remote-pairing hint', () => {
    const html = renderToStaticMarkup(view({
      command: loopbackCommand,
      remainingMs: 60_000,
      loopbackWarning: true,
      pairingMethod: 'ssh'
    }));
    expect(html).toContain('data-testid="machines-join-command"');
    expect(html).toContain('http://127.0.0.1:8780/install.sh');
    expect(html).toContain('Waiting for the machine to connect…');
    expect(html).toContain('only reachable on this computer');
    expect(html).toContain('data-testid="add-machine-ssh-host"');
    expect(html).toContain('No remote projects or SSH hosts found.');
  });

  it('copies an SSH reverse-tunnel command for a workspace host', () => {
    const html = renderToStaticMarkup(view({
      command: sshCommand,
      remainingMs: 60_000,
      loopbackWarning: true,
      viaSsh: true,
      pairingMethod: 'ssh',
      sshHost: 'limited-pony',
      sshHosts: [
        { host: 'educational-roadrunner', label: 'Roadrunner', detail: 'educational-roadrunner', group: 'project' },
        { host: 'kit-kat', label: 'kit-kat', group: 'project' },
        { host: 'limited-pony', label: 'Pony', detail: 'limited-pony', group: 'project' },
        { host: 'github-work', label: 'github-work', group: 'ssh-config', detail: 'github.com @example-user' }
      ]
    }));
    expect(html).toContain('ssh -o ExitOnForwardFailure=yes -R 18782:127.0.0.1:8780 limited-pony');
    expect(html).toContain('Run this on this computer');
    expect(html).toContain('Paste it in a terminal on this computer');
    expect(html).toContain('educational-roadrunner');
    expect(html).toContain('kit-kat');
    expect(html).toContain('limited-pony');
    expect(html).toContain('SSH config');
    expect(html).toContain('github-work');
    expect(html).toContain('role="listbox"');
    expect(html).not.toContain('<select');
    expect(html).not.toContain('datalist');
    expect(html).not.toContain('only reachable on this computer');
  });

  it('keeps a typed SSH host visible when it is not in the list', () => {
    const html = renderToStaticMarkup(view({
      loopbackWarning: true,
      pairingMethod: 'ssh',
      sshHost: 'custom-box',
      sshHosts: [{ host: 'limited-pony', label: 'limited-pony', group: 'project' }]
    }));
    expect(html).toContain('custom-box');
    expect(html).toContain('limited-pony');
    expect(html).toContain('aria-selected="true"');
  });

  it('offers a new code after expiry', () => {
    const html = renderToStaticMarkup(view({
      remainingMs: 0,
      expired: true
    }));
    expect(html).toContain('Code expired');
    expect(html).toContain('Generate a new code');
    expect(html).toContain('disabled=""');
  });

  it('flips to connected when the new machine appears', () => {
    const html = renderToStaticMarkup(view({
      copied: true,
      remainingMs: 60_000,
      pairedName: 'studio.local'
    }));
    expect(html).toContain('studio.local connected');
    expect(html).toContain('Copied');
    expect(html).not.toContain('Waiting for the machine to connect…');
  });

  it('surfaces a mint failure with retry', () => {
    const html = renderToStaticMarkup(view({
      command: null,
      remainingMs: null,
      mintError: 'offline'
    }));
    expect(html).toContain('offline');
    expect(html).toContain('Try again');
    expect(html).toContain('Waiting for the machine to connect…');
  });

  it('shows a creating-code placeholder before the command lands', () => {
    const html = renderToStaticMarkup(view({
      command: null,
      remainingMs: null
    }));
    expect(html).toContain('Creating a join code…');
    expect(html).toContain('Waiting for the machine to connect…');
  });

  it('never offers a Run or Stop control', () => {
    const html = renderToStaticMarkup(view({ command: sshCommand, viaSsh: true, pairingMethod: 'ssh', sshHost: 'limited-pony' }));
    expect(html).toContain('Copy');
    expect(html).not.toContain('data-testid="add-machine-run"');
    expect(html).not.toContain('data-testid="add-machine-stop-tunnel"');
  });

  it('tells the user to paste the ssh -R command on this computer and keep the tunnel open', () => {
    const html = renderToStaticMarkup(view({
      command: sshCommand,
      remainingMs: 60_000,
      loopbackWarning: true,
      viaSsh: true,
      pairingMethod: 'ssh',
      sshHost: 'limited-pony',
      sshHosts: [{ host: 'limited-pony', label: 'limited-pony', group: 'project' }]
    }));
    expect(html).toContain('Paste it in a terminal on this computer (not on the remote)');
    expect(html).toContain('Leave the tunnel open');
    expect(html).not.toContain('This address is only reachable on this computer');
  });

  it('lets the user choose SSH or the installer command', () => {
    const html = renderToStaticMarkup(view({
      showMethodToggle: true,
      pairingMethod: 'command'
    }));
    expect(html).toContain('data-testid="add-machine-method-ssh"');
    expect(html).toContain('data-testid="add-machine-method-command"');
    expect(html).toContain('Installer command');
    expect(html).not.toContain('data-testid="add-machine-ssh-host"');

    const ssh = renderToStaticMarkup(view({
      showMethodToggle: true,
      pairingMethod: 'ssh',
      sshHost: 'limited-pony',
      sshHosts: [{ host: 'limited-pony', label: 'limited-pony', group: 'project' }]
    }));
    expect(ssh).toContain('data-testid="add-machine-ssh-host"');
  });

  it('copies through the desktop clipboard bridge', () => {
    const source = readFileSync(join(import.meta.dirname, 'AddMachineDialog.tsx'), 'utf8');
    expect(source).toContain('await copyText(command)');
    expect(source).not.toContain('navigator.clipboard');
  });
});

describe('AddMachineDialog Connect', () => {
  const join = { joinCode: 'zcde_abc', hostId: 'host-1', expiresAt: Date.now() + 10 * 60_000, pairingServerUrl: 'http://127.0.0.1:8780' };

  beforeEach(() => {
    api.bridge = true;
    api.liveHosts = [];
    api.hosts.createJoinCode.mockResolvedValue(join);
    api.hosts.updateSshIdentity.mockResolvedValue({});
    api.hosts.list.mockResolvedValue([{ id: 'host-9', name: 'Pony box', status: 'connected' }]);
    api.ssh.syncHosts.mockResolvedValue({ hosts: [{ alias: 'limited-pony', hostname: 'pony.example', user: 'geoff' }] });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  function open() {
    return render(
      <AddMachineDialog
        open
        onClose={vi.fn()}
        publicAppUrl={null}
        sshHosts={[{ host: 'kit-kat', label: 'Kit', group: 'project' }]}
        defaultSshHost="limited-pony"
      />
    );
  }

  it('offers providers before minting a native code and opens one inline by host ID', async () => {
    api.liveHosts = [{ id: 'registered', name: 'Renamed', status: 'connected' }];
    const provider = (name: string) => definePluginApp(app => {
      app.slots.settingsSection({
        id: 'setup', experimental_machineSetup: true, title: name, description: 'Connect a workspace',
        component: ({ machineSetup }) => <p>{name} {machineSetup?.lookup('registered')?.connected ? 'online' : 'absent'}</p>
      });
    });
    interpretPluginApp('one', provider('First provider'));
    interpretPluginApp('two', provider('Second provider'));
    try {
      render(<SetupPageContext.Provider value={{ active: true, setBusy: vi.fn() }}>
        <AddMachineDialog open onClose={vi.fn()} />
      </SetupPageContext.Provider>);
      fireEvent.click(screen.getByText('Second provider'));
      expect(screen.getByText('Second provider online')).toBeTruthy();
      expect(api.hosts.createJoinCode).not.toHaveBeenCalled();
      act(() => clearPluginSlots('two'));
      fireEvent.click(screen.getByRole('button', { name: 'Choose another method' }));
      expect(screen.queryByText('Second provider')).toBeNull();
      fireEvent.click(screen.getByText('First provider'));
      fireEvent.click(screen.getByRole('button', { name: 'Connect a machine' }));
      expect(api.hosts.createJoinCode).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('Installer command'));
      await waitFor(() => expect(api.hosts.createJoinCode).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId('add-machine-method-command').getAttribute('aria-selected')).toBe('true');
    } finally { cleanup(); clearPluginSlots('one'); clearPluginSlots('two'); }
  });

  it('only opens a project on a connected remote while the provider page is active', () => {
    api.bridge = false;
    api.liveHosts = [
      { id: 'online', name: 'Lab', status: 'connected' },
      { id: 'offline', name: 'Away', status: 'disconnected' }
    ];
    interpretPluginApp('test-cloud', definePluginApp(app => {
      app.slots.settingsSection({
        id: 'setup', title: 'Lab machines', experimental_machineSetup: true,
        component: ({ machineSetup }) => <>
          {['missing', 'offline', 'online'].map(id => {
            const target = machineSetup?.lookup(id);
            return target && <button key={id} onClick={target.addProject}>{id}</button>;
          })}
        </>
      });
    }));
    const content = (active: boolean) => <SetupPageContext.Provider value={{ active, setBusy: vi.fn() }}>
      <AddMachineDialog open onClose={vi.fn()} />
    </SetupPageContext.Provider>;
    try {
      const view = render(content(false));
      expect(screen.queryByText('SSH')).toBeNull();
      fireEvent.click(screen.getByText('Connect a workspace'));
      expect(screen.queryByText('missing')).toBeNull();
      fireEvent.click(screen.getByText('online'));
      view.rerender(<MemoryRouter>{content(true)}</MemoryRouter>);
      fireEvent.click(screen.getByText('offline'));
      expect(api.openSetup).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('online'));
      expect(api.openSetup).toHaveBeenCalledExactlyOnceWith({
        kind: 'project', mode: 'open', group: expect.objectContaining({ hostId: 'online' })
      });
      expect(api.hosts.createJoinCode).not.toHaveBeenCalled();
    } finally { cleanup(); clearPluginSlots('test-cloud'); }
  });

  it('goes directly to SSH from the bot setup dialog even with installed providers', async () => {
    interpretPluginApp('lab-test', definePluginApp(app => app.slots.settingsSection({
      id: 'connect', title: 'Lab', experimental_machineSetup: 'configure', component: () => null
    })));
    try {
      render(<SetupPageContext.Provider value={{ active: true, setBusy: vi.fn() }}>
        <AddMachineDialog open initialMethod="ssh" onClose={vi.fn()} />
      </SetupPageContext.Provider>);
      await waitFor(() => expect(api.hosts.createJoinCode).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('button', { name: /Lab/ })).toBeNull();
      expect(screen.getByTestId('add-machine-method-ssh').getAttribute('aria-selected')).toBe('true');
    } finally { cleanup(); clearPluginSlots('lab-test'); }
  });

  async function chooseSsh() {
    fireEvent.click(await screen.findByTestId('add-machine-method-ssh'));
    await waitFor(() => expect((screen.getByTestId('add-machine-connect') as HTMLButtonElement).disabled).toBe(false));
  }

  it('lists hosts from syncHosts merged with remote projects and re-queries on refresh', async () => {
    api.ssh.syncHosts
      .mockResolvedValueOnce({ hosts: [{ alias: 'limited-pony' }] })
      .mockResolvedValueOnce({ hosts: [{ alias: 'limited-pony' }, { alias: 'new-box' }], warning: 'Provider slow' });
    open();
    await chooseSsh();
    expect(api.ssh.listHosts).not.toHaveBeenCalled();
    expect(screen.getByText('Kit')).toBeTruthy();
    expect(screen.getByText('limited-pony')).toBeTruthy();
    expect(screen.queryByText('new-box')).toBeNull();
    fireEvent.click(screen.getByTestId('add-machine-refresh-hosts'));
    expect(await screen.findByText('new-box')).toBeTruthy();
    expect(screen.getByText('Provider slow')).toBeTruthy();
    expect(api.ssh.syncHosts).toHaveBeenCalledTimes(2);
  });

  it('shows a read warning when syncHosts fails', async () => {
    api.ssh.syncHosts.mockRejectedValue(new Error('nope'));
    open();
    fireEvent.click(await screen.findByTestId('add-machine-method-ssh'));
    expect(await screen.findByText('Could not read SSH hosts.')).toBeTruthy();
  });

  it('connects through the host-scoped bootstrap stream and renders stages through Connected', async () => {
    api.hosts.bootstrapBySsh.mockImplementation(async (_ssh: unknown, onEvent: (event: HostBootstrapEvent) => void) => {
      const events: HostBootstrapEvent[] = [
        { type: 'stage', stage: 'ssh', status: 'running' },
        { type: 'log', text: 'hello from remote\n' },
        { type: 'stage', stage: 'ssh', status: 'passed' },
        { type: 'stage', stage: 'tunnel', status: 'passed' },
        { type: 'stage', stage: 'connected', status: 'passed' },
        { type: 'done', hostId: 'host-9' }
      ];
      for (const event of events) onEvent(event);
      return events;
    });
    open();
    await chooseSsh();
    expect(screen.getByTestId('add-machine-other-ways').tagName).toBe('DETAILS');
    fireEvent.click(screen.getByTestId('add-machine-connect'));
    expect(await screen.findByText('Pony box connected')).toBeTruthy();
    expect(api.hosts.bootstrapBySsh).toHaveBeenCalledWith({ host: 'limited-pony', user: 'geoff' }, expect.any(Function), undefined);
    expect(screen.getByTestId('host-install-stage-ssh').getAttribute('data-status')).toBe('passed');
    expect(screen.getByTestId('host-install-stage-connected').getAttribute('data-status')).toBe('passed');
    expect(screen.getByTestId('add-machine-connect-log').textContent).toContain('hello from remote');
    expect(api.hosts.list).toHaveBeenCalled();
  });

  it('shows the failed stage, its reason, and Retry re-runs without reopening', async () => {
    api.hosts.bootstrapBySsh
      .mockImplementationOnce(async (_ssh: unknown, onEvent: (event: HostBootstrapEvent) => void) => {
        const events: HostBootstrapEvent[] = [
          { type: 'stage', stage: 'ssh', status: 'passed' },
          { type: 'stage', stage: 'install', status: 'failed', reason: 'curl: (7) refused' },
          { type: 'error', code: 'install_failed', message: 'Install failed' }
        ];
        for (const event of events) onEvent(event);
        return events;
      })
      .mockResolvedValueOnce([{ type: 'done', hostId: 'unknown-id' }]);
    open();
    await chooseSsh();
    fireEvent.click(screen.getByTestId('add-machine-connect'));
    expect((await screen.findByTestId('host-install-stage-reason-install')).textContent).toBe('curl: (7) refused');
    expect(screen.getByTestId('add-machine-connect-error').textContent).toBe('Install failed');
    expect(screen.getByRole('button', { name: 'Fix with agent' })).toBeTruthy();
    expect(screen.queryByTestId('add-machine-connect-retry')).toBeNull();
    fireEvent.click(screen.getByTestId('host-install-retry'));
    expect(await screen.findByText('limited-pony connected')).toBeTruthy();
    expect(api.hosts.bootstrapBySsh).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('host-install-stages')).toBeNull();
  });

  it('offers Retry for a stream that ends or throws without a failed stage', async () => {
    api.hosts.bootstrapBySsh
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('503'))
      .mockRejectedValueOnce('weird');
    open();
    await chooseSsh();
    fireEvent.click(screen.getByTestId('add-machine-connect'));
    expect((await screen.findByTestId('add-machine-connect-error')).textContent).toBe('The machine did not finish connecting.');
    fireEvent.click(screen.getByTestId('add-machine-connect-retry'));
    await waitFor(() => expect(screen.getByTestId('add-machine-connect-error').textContent).toBe('503'));
    fireEvent.click(screen.getByTestId('add-machine-connect-retry'));
    await waitFor(() => expect(screen.getByTestId('add-machine-connect-error').textContent).toBe('Could not connect the machine'));
    expect(api.hosts.bootstrapBySsh).toHaveBeenCalledTimes(3);
  });

  it('retries the preparation identified by the server after an SSH conflict', async () => {
    api.hosts.bootstrapBySsh
      .mockResolvedValueOnce([{ type: 'error', code: 'connection_preparation_failed', message: 'Preparation busy', retryPreparationId: 'attempt-id' }])
      .mockResolvedValueOnce([{ type: 'done', hostId: 'host-9' }]);
    open();
    await chooseSsh();
    fireEvent.click(screen.getByTestId('add-machine-connect'));
    fireEvent.click(await screen.findByTestId('add-machine-connect-retry'));
    expect(await screen.findByText('Pony box connected')).toBeTruthy();
    expect(api.hosts.bootstrapBySsh).toHaveBeenLastCalledWith(expect.objectContaining({ host: 'limited-pony' }), expect.any(Function), 'attempt-id');
  });

  it('goes straight to bootstrap when no join code could be minted', async () => {
    api.hosts.createJoinCode.mockRejectedValue(new Error('offline'));
    api.hosts.bootstrapBySsh.mockResolvedValue([{ type: 'done', hostId: 'host-9' }]);
    api.ssh.syncHosts.mockResolvedValue({ hosts: [{ alias: 'limited-pony' }] });
    open();
    await chooseSsh();
    fireEvent.click(screen.getByTestId('add-machine-connect'));
    expect(await screen.findByText('Pony box connected')).toBeTruthy();
    expect(api.hosts.bootstrapBySsh).toHaveBeenCalledWith({ host: 'limited-pony' }, expect.any(Function), undefined);
  });

  it('shows no Connect or refresh without the desktop bridge', async () => {
    api.bridge = false;
    open();
    expect(await screen.findByTestId('machines-join-command')).toBeTruthy();
    expect(screen.queryByTestId('add-machine-connect')).toBeNull();
    expect(screen.queryByTestId('add-machine-refresh-hosts')).toBeNull();
    expect(api.ssh.syncHosts).not.toHaveBeenCalled();
  });

  it('tunnels the copy command to the issued loopback forwarder', async () => {
    api.bridge = false;
    open();
    const text = (await screen.findByTestId('machines-join-command')).textContent ?? '';
    expect(text).toContain('-R 18782:127.0.0.1:8780 limited-pony');
    expect(text).toContain('--server http://127.0.0.1:18782');
  });

  it('on pairing_unavailable disables Copy with the message while Connect stays enabled', async () => {
    api.hosts.createJoinCode.mockResolvedValue({ ok: false, error: 'pairing_unavailable' });
    open();
    await chooseSsh();
    const box = await screen.findByTestId('add-machine-pairing-unavailable');
    expect(box.textContent).toContain('The pairing listener is not running — use Connect via SSH');
    expect((screen.getByRole('button', { name: 'Copy' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('machines-join-command')).toBeNull();
    expect((screen.getByTestId('add-machine-connect') as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers a copyable ssh -R command on the Installer tab with a tunnel-issued code', async () => {
    api.hosts.createJoinCode.mockResolvedValue(join);
    open();
    fireEvent.click(await screen.findByTestId('add-machine-method-command'));
    const text = (await screen.findByTestId('machines-join-command')).textContent ?? '';
    expect(text).toContain('ssh -o ExitOnForwardFailure=yes -R');
    expect(text).toContain('limited-pony');
    expect(text).toContain('--join-code zcde_abc');
    expect(screen.queryByTestId('add-machine-pairing-unavailable')).toBeNull();
    expect((screen.getByRole('button', { name: 'Copy' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('records the SSH identity once a machine paired by the ssh -R command connects', async () => {
    api.hosts.createJoinCode.mockResolvedValue(join);
    api.liveHosts = [{ id: 'host-1', name: 'Pony box', status: 'connected' }];
    open();
    fireEvent.click(await screen.findByTestId('add-machine-method-command'));
    await screen.findByText('Pony box connected');
    expect(api.hosts.updateSshIdentity).toHaveBeenCalledWith('host-1', { host: 'limited-pony' });
    expect(api.hosts.updateSshIdentity).toHaveBeenCalledTimes(1);
  });

  it('keeps Connect available on the SSH tab with a tunnel-issued code', async () => {
    api.hosts.createJoinCode.mockResolvedValue(join);
    open();
    await chooseSsh();
    expect((screen.getByTestId('add-machine-connect') as HTMLButtonElement).disabled).toBe(false);
  });

  it('asks for an SSH host instead of a command when a tunnel code has no host', () => {
    const html = renderToStaticMarkup(view({ command: null, tunnelIssued: true, pairingMethod: 'command', showMethodToggle: true }));
    expect(html).toContain('add-machine-tunnel-pick-host');
    expect(html).toContain('data-testid="add-machine-ssh-host"');
    expect(html).toContain('Pick an SSH host above');
  });

  it('hides the waiting spinner when pairing is unavailable and nothing was issued', async () => {
    api.bridge = false;
    api.hosts.createJoinCode.mockResolvedValue({ ok: false, error: 'pairing_unavailable' });
    open();
    const box = await screen.findByTestId('add-machine-pairing-unavailable');
    expect(box.textContent).not.toContain('Connect via SSH');
    expect(box.textContent).toContain('The pairing listener is not running');
    expect(box.textContent).toContain('Zana Connect');
    expect(screen.queryByText('Waiting for the machine to connect…')).toBeNull();
  });

  it('hides the waiting spinner on the idle SSH tab until Connect is running', async () => {
    open();
    await chooseSsh();
    await screen.findByTestId('add-machine-connect');
    expect(screen.queryByText('Waiting for the machine to connect…')).toBeNull();
  });

  it('rejects an issuance with no pairing URL and retries', async () => {
    api.bridge = false;
    api.hosts.createJoinCode
      .mockResolvedValueOnce({ joinCode: 'zcde_x', hostId: 'host-1', expiresAt: Date.now() + 60_000 })
      .mockResolvedValueOnce(join);
    open();
    expect(await screen.findByText('The server did not return a pairing address.')).toBeTruthy();
    fireEvent.click(screen.getByText('Try again'));
    expect((await screen.findByTestId('machines-join-command')).textContent).toContain('zcde_abc');
  });

  it('ignores a stale issuance reply after close/reopen and keeps code and URL from one issuance', async () => {
    api.bridge = false;
    let resolveOld: (value: unknown) => void = () => {};
    api.hosts.createJoinCode
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce({ ...join, joinCode: 'zcde_new', pairingServerUrl: 'http://127.0.0.1:8790' });
    const props = { onClose: vi.fn(), publicAppUrl: null, defaultSshHost: 'limited-pony' };
    const view = render(<AddMachineDialog open {...props} />);
    view.rerender(<AddMachineDialog open={false} {...props} />);
    view.rerender(<AddMachineDialog open {...props} />);
    const fresh = (await screen.findByTestId('machines-join-command')).textContent ?? '';
    expect(fresh).toContain('zcde_new');
    await act(async () => { resolveOld(join); });
    const after = screen.getByTestId('machines-join-command').textContent ?? '';
    expect(after).toContain('--join-code zcde_new');
    expect(after).toContain('127.0.0.1:8790');
    expect(after).not.toContain('zcde_abc');
  });

  it('remint replaces the command with the new issuance', async () => {
    api.bridge = false;
    api.hosts.createJoinCode
      .mockResolvedValueOnce({ ...join, expiresAt: Date.now() - 1000 })
      .mockResolvedValueOnce({ ...join, joinCode: 'zcde_two', pairingServerUrl: 'http://127.0.0.1:8791' });
    open();
    expect((await screen.findByTestId('machines-join-command')).textContent).toContain('zcde_abc');
    fireEvent.click(screen.getByText('Generate a new code'));
    await waitFor(() => expect(screen.getByTestId('machines-join-command').textContent).toContain('zcde_two'));
    expect(screen.getByTestId('machines-join-command').textContent).toContain('127.0.0.1:8791');
  });
});

describe('AddMachineDialogView connect mode', () => {
  it('makes Connect primary and collapses the command panel under Other ways to connect', () => {
    const html = renderToStaticMarkup(view({
      command: sshCommand,
      pairingMethod: 'ssh',
      connectMode: true,
      canConnect: true,
      sshHost: 'limited-pony',
      sshHosts: [{ host: 'limited-pony', label: 'limited-pony', group: 'project' }],
      onConnect: vi.fn(),
      onRefreshHosts: vi.fn()
    }));
    expect(html).toContain('data-testid="add-machine-connect"');
    expect(html).toContain('settings-btn--primary');
    expect(html).toContain('<details class="add-machine-other-ways"');
    expect(html).toContain('Other ways to connect');
    expect(html).toContain('data-testid="machines-join-command"');
    expect(html).toContain('data-testid="add-machine-refresh-hosts"');
    expect(html).toContain('Pick an SSH host and Connect');
  });

  it('disables Connect while busy and without a host', () => {
    const busy = renderToStaticMarkup(view({ pairingMethod: 'ssh', connectMode: true, canConnect: true, connectBusy: true, hostsRefreshing: true, onRefreshHosts: vi.fn() }));
    expect(busy).toContain('Connecting…');
    expect(busy).toContain('Refreshing…');
    const none = renderToStaticMarkup(view({ pairingMethod: 'ssh', connectMode: true, canConnect: false }));
    expect(none).toMatch(/disabled=""[^>]*data-testid="add-machine-connect"|data-testid="add-machine-connect"[^>]*disabled=""/);
  });
});

describe('AddMachineDialog re-pair', () => {
  const connectCode = { enrollmentId: 'enr-1', code: 'zcde_re', hostId: 'host-7', expiresAt: Date.now() + 10 * 60_000, installCommand: 'curl https://zana-ide.com/api/connect/host-installer | node - --code zcde_re' };

  beforeEach(() => {
    api.bridge = true;
    api.liveHosts = [];
    api.apiJson.mockImplementation(async (path: string) => {
      if (path === '/hosts/connect-code') return connectCode;
      return { status: 'pending' };
    });
    api.hosts.updateSshIdentity.mockResolvedValue({});
    api.hosts.list.mockResolvedValue([{ id: 'host-7', name: 'Old box', status: 'connected' }]);
    api.ssh.syncHosts.mockResolvedValue({ hosts: [{ alias: 'limited-pony', user: 'geoff' }] });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  function openRepair() {
    return render(
      <AddMachineDialog open onClose={vi.fn()} publicAppUrl={null} defaultSshHost="limited-pony" repairHost={{ id: 'host-7', name: 'Old box' }} />
    );
  }

  it('keeps the SSH tab reachable when the code comes with a Connect install command', async () => {
    openRepair();
    expect(await screen.findByTestId('machines-join-command')).toBeTruthy();
    expect(screen.getByTestId('add-machine-method-command').getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByTestId('add-machine-method-ssh'));
    await waitFor(() => expect((screen.getByTestId('add-machine-connect') as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByTestId('add-machine-method-ssh').getAttribute('aria-selected')).toBe('true');
  });

  it('does not snap back to the installer when the code lands after the user picked SSH', async () => {
    let resolve!: (value: typeof connectCode) => void;
    api.apiJson.mockImplementation((path: string) => path === '/hosts/connect-code'
      ? new Promise((r) => { resolve = r; })
      : Promise.resolve({ status: 'pending' }));
    openRepair();
    fireEvent.click(await screen.findByTestId('add-machine-method-ssh'));
    await act(async () => { resolve(connectCode); });
    expect(screen.getByTestId('add-machine-method-ssh').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('add-machine-connect')).toBeTruthy();
  });

  it('repairs the existing machine over SSH instead of installing a new one', async () => {
    api.hosts.repair.mockImplementation(async (_id: string, onEvent: (event: HostBootstrapEvent) => void) => {
      const events: HostBootstrapEvent[] = [{ type: 'stage', stage: 'connected', status: 'passed' }, { type: 'done', hostId: 'host-7' }];
      for (const event of events) onEvent(event);
      return events;
    });
    openRepair();
    fireEvent.click(await screen.findByTestId('add-machine-method-ssh'));
    await waitFor(() => expect((screen.getByTestId('add-machine-connect') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('add-machine-connect'));
    expect(await screen.findByText('Old box connected')).toBeTruthy();
    expect(api.hosts.updateSshIdentity).toHaveBeenCalledWith('host-7', { host: 'limited-pony', user: 'geoff' });
    expect(api.hosts.repair).toHaveBeenCalledWith('host-7', expect.any(Function), undefined);
    expect(api.hosts.bootstrapBySsh).not.toHaveBeenCalled();
  });

  it('surfaces a failed SSH identity update as a connect error', async () => {
    api.hosts.updateSshIdentity.mockRejectedValue(new Error('identity rejected'));
    openRepair();
    fireEvent.click(await screen.findByTestId('add-machine-method-ssh'));
    await waitFor(() => expect((screen.getByTestId('add-machine-connect') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('add-machine-connect'));
    expect((await screen.findByTestId('add-machine-connect-error')).textContent).toContain('identity rejected');
    expect(api.hosts.repair).not.toHaveBeenCalled();
  });
});
