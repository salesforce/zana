import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import type { Host } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProviderCliStatus } from '@zana-ai/zcc-contracts/host-rpc';
import { MachineCard, MachineCliInventory } from './MachineCard.js';
import { MachinesTab } from './MachinesSettingsView.js';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';
import { clearPluginSlots, interpretPluginApp } from '../../plugins/plugin-slots.js';

const hostsState: { current: Host[] } = { current: [] };
const projectsState: { current: Array<{ hostId?: string }> } = { current: [] };

vi.mock('../../components/setup/useSetupNavigation.js', () => ({ useSetupNavigation: () => () => undefined }));
vi.mock('../../lib/product-client.js', () => ({
  product: {
    hosts: {
      list: async () => [],
      onChanged: () => () => {},
      providerCliStatus: async () => ({}),
      installProviderCli: async () => [],
      repair: async () => [],
      updateSshIdentity: async () => undefined,
      update: async () => undefined,
      updatePermissionCeiling: async () => undefined,
      retryUpdate: async () => undefined,
      remove: async () => undefined,
      relaunchLocal: async () => ({ ok: true as const })
    }
  }
}));

vi.mock('../../hooks/useHosts.js', () => ({
  useHosts: () => hostsState.current
}));

vi.mock('@/store', () => ({
  useData: (selector: (s: { projects: Array<{ hostId?: string }> }) => unknown) =>
    selector({ projects: projectsState.current }),
  useUi: {
    getState: () => ({ appendHostInstallLogs: () => undefined })
  }
}));

const config: AppConfig = {
  version: 1,
  theme: 'system',
  shell: '/bin/zsh',
  claudeBinary: 'claude',
  fontSize: 13,
  lastProjectId: null,
  publicAppUrl: 'https://machine.example.com'
};

function host(overrides: Partial<Host> = {}): Host {
  return {
    id: 'h1',
    name: 'dev-host.example.test',
    type: 'persistent',
    status: 'connected',
    maxPermissionMode: 'full',
    lastSeenAt: 1_700_000_000_000,
    lastRejectedProtocolVersion: null,
    isPrimary: false,
    canRepairViaSsh: false,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  };
}

function cli(overrides: Partial<ProviderCliStatus> = {}): ProviderCliStatus {
  return {
    displayName: 'Codex',
    executableName: 'codex',
    executablePath: '/usr/local/bin/codex',
    installed: true,
    installSource: 'npmGlobal',
    currentVersion: '0.145.0',
    latestVersion: '0.150.0',
    minimumSupportedVersion: '0.136.0',
    npmPackageName: '@openai/codex',
    npmGlobalPackageVersion: '0.145.0',
    installAction: {
      kind: 'update',
      label: 'Update',
      commandKind: 'exec',
      command: 'codex update'
    },
    needsUpdate: true,
    versionUnsupported: false,
    ...overrides
  };
}

describe('MachinesTab', () => {
  it('shows opted-in plugin controls below the empty native machine list', () => {
    hostsState.current = [];
    projectsState.current = [];
    interpretPluginApp('example', definePluginApp(app => {
      app.slots.settingsSection({ id: 'preferences', component: () => <p>Ordinary preferences</p> });
      app.slots.settingsSection({
        id: 'jobs', title: 'Remote jobs', experimental_showInMachines: true,
        component: () => <button>Launch remote job</button>
      });
    }));
    try {
      const html = renderToStaticMarkup(
        <MachinesTab config={config} onConfigDraft={vi.fn()} onUpdate={vi.fn()} />
      );
      expect(html).toContain('Remote jobs');
      expect(html).toContain('Launch remote job');
      expect(html.indexOf('Launch remote job')).toBeGreaterThan(html.indexOf('data-testid="machines-list"'));
      expect(html).not.toContain('Ordinary preferences');
    } finally {
      clearPluginSlots('example');
    }
  });

  it('renders add-machine and a public app URL field, not a relay token field', () => {
    hostsState.current = [];
    projectsState.current = [];
    const html = renderToStaticMarkup(
      <MachinesTab
        config={config}
        onConfigDraft={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(html).toContain('Public app URL');
    expect(html).not.toContain('Relay pairing URL');
    expect(html).toContain('data-testid="public-app-url"');
    expect(html).toContain('https://machine.example.com');
    expect(html).not.toContain('Relay token');
    expect(html).not.toContain('data-testid="relay-status"');
    expect(html).toContain('Add a machine');
    expect(html).toContain('data-testid="machines-list"');
    expect(html).not.toContain('data-testid="machines-empty"');
    expect(html).toContain('Connected machines follow the server version automatically');
  });

  it('renders paired machines as cards', () => {
    hostsState.current = [host({ isPrimary: true, name: 'MacBook' })];
    projectsState.current = [{ hostId: 'h1' }, { hostId: 'h1' }, {}];
    const html = renderToStaticMarkup(
      <MachinesTab
        config={config}
        onConfigDraft={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(html).toContain('data-testid="machines-list"');
    expect(html).toContain('MacBook');
    expect(html).toContain('this machine');
    expect(html).toContain('2 projects');
    expect(html).toContain('Permission ceiling');
    expect(html).toContain('Relaunch harness');
    expect(html).toContain('data-testid="machine-relaunch-h1"');
    expect(html).not.toContain('data-testid="machines-empty"');
  });

  it('offers Reconnect on an offline paired machine', () => {
    hostsState.current = [host({ name: 'limited-pony', status: 'disconnected' })];
    projectsState.current = [{ hostId: 'h1' }];
    const html = renderToStaticMarkup(
      <MachinesTab
        config={config}
        onConfigDraft={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(html).toContain('limited-pony');
    expect(html).toContain('Reconnect');
    expect(html).toContain('data-testid="machine-reconnect-h1"');
  });
});

describe('MachineCliInventory', () => {
  it('aligns name, current→latest version, status, and action on one row', () => {
    const html = renderToStaticMarkup(
      <MachineCliInventory
        hostId="h1"
        rows={[
          { provider: 'codex', status: cli() },
          {
            provider: 'claudeCode',
            status: cli({
              displayName: 'Claude Code',
              currentVersion: '2.1.246',
              latestVersion: '2.1.246',
              needsUpdate: false,
              installAction: null
            })
          }
        ]}
        busyKey={null}
        onInstall={vi.fn()}
      />
    );
    expect(html).toContain('Harness CLIs');
    expect(html).toContain('1 update');
    expect(html).toContain('Codex');
    expect(html).toContain('0.145.0');
    expect(html).toContain('0.150.0');
    expect(html).toContain('Claude Code');
    expect(html).toContain('Current');
    expect(html).toContain('Update');
    expect(html).toContain('machine-cli-row--warn');
    expect(html).toContain('machine-cli-row--ok');
    expect(html).toContain('data-testid="machine-cli-list-h1"');
  });

  it('shows an unsupported badge when there is no install action', () => {
    const html = renderToStaticMarkup(
      <MachineCliInventory
        hostId="h1"
        rows={[{
          provider: 'codex',
          status: cli({
            versionUnsupported: true,
            installAction: null,
            latestVersion: '0.150.0'
          })
        }]}
        busyKey={null}
        onInstall={vi.fn()}
      />
    );
    expect(html).toContain('Unsupported');
    expect(html).toContain('settings-badge--warn');
    expect(html).not.toContain('settings-btn');
  });

  it('shows a checking placeholder when inventory has not arrived', () => {
    const html = renderToStaticMarkup(
      <MachineCliInventory hostId="h1" rows={[]} busyKey={null} onInstall={vi.fn()} />
    );
    expect(html).toContain('Checking harness CLIs');
    expect(html).not.toContain('machine-cli-list-h1');
  });

  it('shows Updating… on the busy row and surfaces live progress', () => {
    const html = renderToStaticMarkup(
      <MachineCliInventory
        hostId="h1"
        rows={[{ provider: 'codex', status: cli() }]}
        busyKey="h1:codex"
        installLogs={{ 'h1:codex': 'Running `codex update`. This can take a few minutes.' }}
        onInstall={vi.fn()}
      />
    );
    expect(html).toContain('Updating…');
    expect(html).toContain('data-testid="machine-cli-progress-h1-codex"');
    expect(html).toContain('Running `codex update`');
  });

  it('shows the install failure on the CLI that failed', () => {
    const html = renderToStaticMarkup(
      <MachineCliInventory
        hostId="h1"
        rows={[{ provider: 'codex', status: cli({ installed: false, currentVersion: null }) }]}
        busyKey={null}
        installErrors={{ 'h1:codex': 'npm ERR! permission denied' }}
        onInstall={vi.fn()}
      />
    );
    expect(html).toContain('npm ERR! permission denied');
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-testid="machine-cli-error-h1-codex"');
    expect(html).toContain('machine-cli-row--error');
  });

  it('explains a Homebrew-managed CLI instead of offering Update', () => {
    const html = renderToStaticMarkup(
      <MachineCliInventory
        hostId="h1"
        rows={[{
          provider: 'codex',
          status: cli({
            installAction: null,
            updateUnavailableReason: 'Managed by Homebrew. Update with `brew upgrade codex`.'
          })
        }]}
        busyKey={null}
        onInstall={vi.fn()}
      />
    );
    expect(html).toContain('Homebrew');
    expect(html).toContain('Managed by Homebrew');
    expect(html).toContain('brew upgrade codex');
    expect(html).toContain('machine-cli-row-hint-code');
    expect(html).toContain('data-testid="machine-cli-hint-h1-codex"');
    expect(html).not.toContain('>Update<');
  });

  it('shows PATH and resolved target on separate lines for an external CLI', () => {
    const html = renderToStaticMarkup(
      <MachineCliInventory
        hostId="h1"
        rows={[{
          provider: 'opencode',
          status: cli({
            displayName: 'OpenCode',
            executableName: 'opencode',
            installAction: null,
            updateUnavailableReason:
              'ZCC cannot update this CLI. PATH is /Users/me/.local/bin/opencode (resolves to /opt/vendor/pkgs/opencode/1.18.4/opencode).'
          })
        }]}
        busyKey={null}
        onInstall={vi.fn()}
      />
    );
    expect(html).toContain('ZCC cannot update this CLI');
    expect(html).toContain('PATH');
    expect(html).toContain('/Users/me/.local/bin/opencode');
    expect(html).toContain('Resolves to');
    expect(html).toContain('/opt/vendor/pkgs/opencode/1.18.4/opencode');
    expect(html).toContain('machine-cli-row-hint-code');
  });
});

describe('MachineCard', () => {
  it('keeps identity, ceiling, and CLI inventory in a card instead of one cramped row', () => {
    const html = renderToStaticMarkup(
      <MachineCard
        host={host()}
        projectCount={0}
        now={Date.now()}
        cliRows={[{ provider: 'codex', status: cli() }]}
        busyKey={null}
        renaming={false}
        renameValue=""
        reconnecting={false}
        reconnectError={null}
        onRenameValue={vi.fn()}
        onRenameStart={vi.fn()}
        onRenameCommit={vi.fn()}
        onPermissionChange={vi.fn()}
        onRetryUpdate={vi.fn()}
        onRemove={vi.fn()}
        onReconnect={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    expect(html).toContain('machine-card');
    expect(html).toContain('dev-host.example.test');
    expect(html).toContain('Online');
    expect(html).toContain('0 projects');
    expect(html).toContain('Permission ceiling');
    expect(html).toContain('Default workspace path');
    expect(html).toContain('data-testid="machine-workspace-h1"');
    expect(html).toContain('Rename');
    expect(html).toContain('Remove');
    expect(html).not.toContain('Reconnect');
    expect(html).not.toContain('Relaunch harness');
    expect(html).not.toContain('this machine</span>');
    expect(html).toContain('Harness CLIs');
  });

  it('offers Reinstall daemon on a connected remote and shows its progress and error', () => {
    const props = {
      projectCount: 0, now: Date.now(), cliRows: [], busyKey: null, renaming: false, renameValue: '',
      reconnectError: null, onRenameValue: vi.fn(), onRenameStart: vi.fn(), onRenameCommit: vi.fn(),
      onPermissionChange: vi.fn(), onRetryUpdate: vi.fn(), onRemove: vi.fn(), onReconnect: vi.fn(), onInstall: vi.fn()
    };
    const idle = renderToStaticMarkup(<MachineCard {...props} host={host()} reconnecting={false} onReinstall={vi.fn()} />);
    expect(idle).toContain('data-testid="machine-reinstall-h1"');
    expect(idle).toContain('Reinstall daemon');
    const busy = renderToStaticMarkup(
      <MachineCard {...props} host={host()} reconnecting reconnectError="upload failed" onReinstall={vi.fn()} />
    );
    expect(busy).toContain('Reinstalling…');
    expect(busy).toContain('upload failed');
    expect(renderToStaticMarkup(<MachineCard {...props} host={host()} reconnecting={false} />)).not.toContain('Reinstall daemon');
    expect(renderToStaticMarkup(
      <MachineCard {...props} host={host({ isPrimary: true })} reconnecting={false} onReinstall={vi.fn()} />
    )).not.toContain('Reinstall daemon');
  });

  it('surfaces a CLI install failure on the connected card', () => {
    const html = renderToStaticMarkup(
      <MachineCard
        host={host()}
        projectCount={1}
        now={Date.now()}
        cliRows={[{ provider: 'pi', status: cli({ displayName: 'PI', installed: false, currentVersion: null }) }]}
        busyKey={null}
        installErrors={{ 'h1:pi': 'npm ERR! EACCES' }}
        renaming={false}
        renameValue=""
        reconnecting={false}
        reconnectError={null}
        onRenameValue={vi.fn()}
        onRenameStart={vi.fn()}
        onRenameCommit={vi.fn()}
        onPermissionChange={vi.fn()}
        onRetryUpdate={vi.fn()}
        onRemove={vi.fn()}
        onReconnect={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    expect(html).toContain('npm ERR! EACCES');
    expect(html).toContain('data-testid="machine-cli-error-h1-pi"');
  });

  it('hides CLI inventory while offline and omits remove on the primary machine', () => {
    const html = renderToStaticMarkup(
      <MachineCard
        host={host({ isPrimary: true, status: 'disconnected', name: 'MacBook' })}
        projectCount={1}
        now={Date.now()}
        cliRows={[{ provider: 'codex', status: cli() }]}
        busyKey={null}
        renaming={false}
        renameValue=""
        reconnecting={false}
        reconnectError={null}
        onRenameValue={vi.fn()}
        onRenameStart={vi.fn()}
        onRenameCommit={vi.fn()}
        onPermissionChange={vi.fn()}
        onRetryUpdate={vi.fn()}
        onRemove={vi.fn()}
        onReconnect={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    expect(html).toContain('this machine');
    expect(html).toContain('1 project');
    expect(html).toContain('Connect this machine to see harness CLI versions');
    expect(html).not.toContain('Default workspace path');
    expect(html).not.toContain('Remove');
    expect(html).not.toContain('Reconnect');
    expect(html).toContain('Relaunch harness');
    expect(html).not.toContain('Harness CLIs');
  });

  it('shows Relaunching… while the local daemon restarts', () => {
    const html = renderToStaticMarkup(
      <MachineCard
        host={host({ isPrimary: true, name: 'MacBook' })}
        projectCount={1}
        now={Date.now()}
        cliRows={[]}
        busyKey={null}
        renaming={false}
        renameValue=""
        reconnecting={false}
        reconnectError={null}
        relaunching
        relaunchError="daemon.lock is held"
        onRenameValue={vi.fn()}
        onRenameStart={vi.fn()}
        onRenameCommit={vi.fn()}
        onPermissionChange={vi.fn()}
        onRetryUpdate={vi.fn()}
        onRemove={vi.fn()}
        onReconnect={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    expect(html).toContain('Relaunching…');
    expect(html).toContain('daemon.lock is held');
  });

  it('offers retry update and an inline rename field', () => {
    const retrying = renderToStaticMarkup(
      <MachineCard
        host={host({ lastRejectedProtocolVersion: 16 })}
        projectCount={2}
        now={Date.now()}
        cliRows={[]}
        busyKey={null}
        renaming={false}
        renameValue=""
        reconnecting={false}
        reconnectError={null}
        onRenameValue={vi.fn()}
        onRenameStart={vi.fn()}
        onRenameCommit={vi.fn()}
        onPermissionChange={vi.fn()}
        onRetryUpdate={vi.fn()}
        onRemove={vi.fn()}
        onReconnect={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    expect(retrying).toContain('Retry update');
    expect(retrying).toContain('Needs update');
    expect(retrying).toContain('2 projects');

    const renaming = renderToStaticMarkup(
      <MachineCard
        host={host()}
        projectCount={0}
        now={Date.now()}
        cliRows={[]}
        busyKey={null}
        renaming
        renameValue="new-name"
        reconnecting={false}
        reconnectError={null}
        onRenameValue={vi.fn()}
        onRenameStart={vi.fn()}
        onRenameCommit={vi.fn()}
        onPermissionChange={vi.fn()}
        onRetryUpdate={vi.fn()}
        onRemove={vi.fn()}
        onReconnect={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    expect(renaming).toContain('value="new-name"');
    expect(renaming).toContain('aria-label="Machine name"');
  });

  it('offers Reconnect on an offline remote and shows progress or errors', () => {
    const offline = renderToStaticMarkup(
      <MachineCard
        host={host({ status: 'disconnected', name: 'limited-pony' })}
        projectCount={1}
        now={Date.now()}
        cliRows={[]}
        busyKey={null}
        renaming={false}
        renameValue=""
        reconnecting={false}
        reconnectError={null}
        onRenameValue={vi.fn()}
        onRenameStart={vi.fn()}
        onRenameCommit={vi.fn()}
        onPermissionChange={vi.fn()}
        onRetryUpdate={vi.fn()}
        onRemove={vi.fn()}
        onReconnect={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    expect(offline).toContain('Reconnect');
    expect(offline).toContain('data-testid="machine-reconnect-h1"');
    expect(offline).toContain('Connect this machine to see harness CLI versions');

    const busy = renderToStaticMarkup(
      <MachineCard
        host={host({ status: 'disconnected', name: 'limited-pony' })}
        projectCount={1}
        now={Date.now()}
        cliRows={[]}
        busyKey={null}
        renaming={false}
        renameValue=""
        reconnecting
        reconnectError={null}
        onRenameValue={vi.fn()}
        onRenameStart={vi.fn()}
        onRenameCommit={vi.fn()}
        onPermissionChange={vi.fn()}
        onRetryUpdate={vi.fn()}
        onRemove={vi.fn()}
        onReconnect={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    expect(busy).toContain('Reconnecting…');
    expect(busy).toContain('disabled=""');

    const failed = renderToStaticMarkup(
      <MachineCard
        host={host({ status: 'disconnected', name: 'limited-pony' })}
        projectCount={1}
        now={Date.now()}
        cliRows={[]}
        busyKey={null}
        renaming={false}
        renameValue=""
        reconnecting={false}
        reconnectError="ssh timed out"
        onRenameValue={vi.fn()}
        onRenameStart={vi.fn()}
        onRenameCommit={vi.fn()}
        onPermissionChange={vi.fn()}
        onRetryUpdate={vi.fn()}
        onRemove={vi.fn()}
        onReconnect={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    expect(failed).toContain('ssh timed out');
    expect(failed).toContain('role="alert"');
  });

  it('repairs directly, without a relay join-window renewal', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('./MachinesSettingsView.tsx', import.meta.url), 'utf8');
    expect(source).toContain('product.hosts.repair');
    expect(source).not.toContain('product.relay');
  });
});

describe('remote and project search entries', () => {
  const snapshot = (config: Record<string, unknown>, settings?: Record<string, unknown>) => ({
    config: config as unknown as AppConfig,
    project: settings ? { id: 'p', settings: settings as never } : undefined
  });
  const load = async () => {
    const mods = await Promise.all([
      import('../../lib/settings-search/entries/machines.js'),
      import('../../lib/settings-search/entries/connectivity.js'),
      import('../../lib/settings-search/entries/remote-access.js'),
      import('../../lib/settings-search/entries/project.js')
    ]);
    return mods.flatMap((m) => [...m.entries]);
  };
  const valueOf = (entries: Awaited<ReturnType<typeof load>>, id: string, snap: ReturnType<typeof snapshot>) =>
    entries.find((e) => e.id === id)?.value?.(snap);

  it('reads only non-secret values and none for secret-looking entries', async () => {
    const entries = await load();
    const { findSecretValueViolations } = await import('../../lib/settings-search/secrets.js');
    expect(findSecretValueViolations(entries)).toEqual([]);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
    const on = snapshot({ publicAppUrl: 'https://z.example', remoteDefaultPath: '/srv/w', remoteMcpEnabled: true, mobileGatewayEnabled: true });
    expect(valueOf(entries, 'machines.public-app-url', on)).toBe('https://z.example');
    expect(valueOf(entries, 'connectivity.default-remote-path', on)).toBe('/srv/w');
    expect(valueOf(entries, 'connectivity.remote-mcp', on)).toBe('On');
    expect(valueOf(entries, 'remote-access.toggle', on)).toBe('On');
    const off = snapshot({});
    expect(valueOf(entries, 'machines.public-app-url', off)).toBeUndefined();
    expect(valueOf(entries, 'connectivity.default-remote-path', off)).toBeUndefined();
    expect(valueOf(entries, 'connectivity.remote-mcp', off)).toBe('Off');
    expect(valueOf(entries, 'remote-access.toggle', off)).toBe('Off');
  });

  it('maps project settings to display values and tolerates a missing project', async () => {
    const entries = await load();
    const withSettings = snapshot({}, {
      addDirs: ['/a'], allowedTools: ['Read'], deniedTools: ['Bash(rm:*)'], codexSandbox: 'read-only', codexApproval: 'never',
      piProvider: 'anthropic', piModel: 'm', piThinking: 'high', worktreeIsolation: true
    });
    expect(valueOf(entries, 'project.add-dirs', withSettings)).toEqual(['/a']);
    expect(valueOf(entries, 'project.allowed-tools', withSettings)).toEqual(['Read']);
    expect(valueOf(entries, 'project.denied-tools', withSettings)).toEqual(['Bash(rm:*)']);
    expect(valueOf(entries, 'project.codex-sandbox-policy', withSettings)).toBe('read-only');
    expect(valueOf(entries, 'project.codex-approval-policy', withSettings)).toBe('never');
    expect(valueOf(entries, 'project.pi-provider', withSettings)).toBe('anthropic');
    expect(valueOf(entries, 'project.pi-model', withSettings)).toBe('m');
    expect(valueOf(entries, 'project.pi-thinking', withSettings)).toBe('high');
    expect(valueOf(entries, 'project.worktree-isolation', withSettings)).toBe('Always use worktrees');
    expect(valueOf(entries, 'project.worktree-isolation', snapshot({}, { worktreeIsolation: false }))).toBe('Never use worktrees');
    expect(valueOf(entries, 'project.worktree-isolation', snapshot({}, {}))).toBeUndefined();
    expect(valueOf(entries, 'project.add-dirs', snapshot({}, { addDirs: [] }))).toBeUndefined();
    expect(valueOf(entries, 'project.add-dirs', snapshot({}))).toBeUndefined();
  });

  it('renders SearchTarget as a flashable box carrying the entry id', async () => {
    const { SearchTarget } = await import('./MachineCard.js');
    expect(renderToStaticMarkup(<SearchTarget searchId="x.inline">a</SearchTarget>)).toContain('data-settings-target="x.inline"');
    expect(renderToStaticMarkup(<SearchTarget searchId="x.block" block>a</SearchTarget>)).toMatch(/^<div data-settings-target="x.block"/);
  });
});
