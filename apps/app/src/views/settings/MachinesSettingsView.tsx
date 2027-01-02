import { useSetupNavigation } from '../../components/setup/useSetupNavigation.js';
import { apiJson } from '../../lib/fetch-with-app-surface.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Plus } from 'lucide-react';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import type {
  ProviderCliInstallActionKind,
  ProviderCliKey,
  ProviderCliStatusResponse
} from '@zana-ai/zcc-contracts/host-rpc';
import { product } from '../../lib/product-client.js';
import { useData } from '@/store';
import { Field, Section } from '@/components/settings/FormFields';
import { useHosts } from '../../hooks/useHosts.js';
import { HostReconnectDialog, type ReconnectTarget } from '../../components/HostReconnectDialog.js';
import { AddMachineDialog } from './AddMachineDialog.js';
import { MachineCard } from './MachineCard.js';
import { PluginSettingsSections } from '../../plugins/PluginSettingsSections.js';
import {
  defaultSshHost,
  sshHostOptionsFromProjects,
  REMOTE_MACHINE_CONNECTION_HINT
} from './machine-pairing.js';
import { reconnectMachine, reinstallConfirmMessage } from './machine-reconnect.js';
import { runHostInstallWithDrawer } from '../../lib/host-install-run.js';
import { bootstrapOutcome } from '../../components/composer-host-status.js';
import {
  actionableProviderCliRows,
  dismissInstallLogOnSuccess,
  installProviderCliOnMachine,
  orderedProviderCliRows,
  providerCliInstallLogLines,
  providerCliStartLog
} from './machine-provider-clis.js';

interface MachinesTabProps {
  config: AppConfig;
  onConfigDraft: (config: AppConfig) => void;
  onUpdate: (patch: Partial<AppConfig>) => Promise<void>;
}

export function MachinesSettingsView({
  config,
  onConfigDraft,
  onUpdate
}: MachinesTabProps) {
  const hosts = useHosts();
  const projects = useData((s) => s.projects);
  const openSetup = useSetupNavigation();
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [cliByHost, setCliByHost] = useState<Record<string, ProviderCliStatusResponse>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [installErrors, setInstallErrors] = useState<Record<string, string>>({});
  const [installLogs, setInstallLogs] = useState<Record<string, string>>({});
  const [repairingId, setRepairingId] = useState<string | null>(null);
  const [repairError, setRepairError] = useState<{ hostId: string; message: string } | null>(null);
  const [relaunchingId, setRelaunchingId] = useState<string | null>(null);
  const [relaunchError, setRelaunchError] = useState<{ hostId: string; message: string } | null>(null);
  const [reconnectTarget, setReconnectTarget] = useState<ReconnectTarget | null>(null);
  const [repairPairing, setRepairPairing] = useState<{ id: string; name: string } | undefined>();
  const [connectMachines, setConnectMachines] = useState(false);
  useEffect(() => {
    let disposed = false;
    void apiJson<{ connectMachines: boolean }>('/system/instance').then(value => { if (!disposed) setConnectMachines(value.connectMachines); }).catch(() => {});
    return () => { disposed = true; };
  }, []);
  const now = Date.now();
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const project of projects) {
      if (!project.hostId) continue;
      map.set(project.hostId, (map.get(project.hostId) ?? 0) + 1);
    }
    return map;
  }, [projects]);
  const connectedSignature = hosts
    .filter((host) => host.status === 'connected')
    .map((host) => host.id)
    .join(',');

  const refreshCliStatus = useCallback(async () => {
    const connected = hosts.filter((host) => host.status === 'connected');
    const entries = await Promise.all(connected.map(async (host) => {
      try {
        const status = await product.hosts.providerCliStatus(host.id);
        return [host.id, status] as const;
      } catch {
        return [host.id, {}] as const;
      }
    }));
    setCliByHost(Object.fromEntries(entries));
  }, [hosts]);

  useEffect(() => {
    void refreshCliStatus();
  }, [connectedSignature, refreshCliStatus]);

  const actionable = useMemo(() => actionableProviderCliRows(cliByHost), [cliByHost]);

  function runReinstall(hostId: string): void {
    const host = hosts.find((row) => row.id === hostId);
    if (!host || !window.confirm(reinstallConfirmMessage(host.name))) return;
    void runReconnect(hostId, false, 'reinstall');
  }

  async function runReconnect(hostId: string, afterSshPick = false, mode: 'reconnect' | 'reinstall' = 'reconnect'): Promise<void> {
    const host = hosts.find((row) => row.id === hostId);
    if (!host) return;
    setRepairError(null);
    if (!afterSshPick && !host.canRepairViaSsh) {
      setReconnectTarget({ hostId: host.id, name: host.name, offerMethods: mode === 'reconnect' });
      return;
    }
    setRepairingId(host.id);
    try {
      const result = await reconnectMachine({
        hostId: host.id,
        canRepairViaSsh: host.canRepairViaSsh,
        afterSshPick,
        repair: (id) => runHostInstallWithDrawer({
          kind: 'fix',
          target: host.name,
          repairTarget: { hostId: id },
          startLogs: [mode === 'reinstall' ? 'Reinstalling the host daemon…' : 'Reconnecting…'],
          run: (onEvent, retryPreparationId) => product.hosts.repair(id, onEvent, retryPreparationId),
          // Replayed by the drawer's Retry, which bypasses this function's result handling.
          onSettled: (events) => {
            const outcome = bootstrapOutcome(events);
            if (outcome.ok) setRepairError(null);
            else if (outcome.code === 'ssh_identity_required') setReconnectTarget({ hostId: host.id, name: host.name });
            else setRepairError({ hostId: host.id, message: outcome.message });
          }
        })
      });
      if (result.ok) return;
      if (result.needsSshPick) {
        setReconnectTarget({ hostId: host.id, name: host.name });
        return;
      }
      setRepairError({ hostId: host.id, message: result.message });
    } finally {
      setRepairingId(null);
    }
  }

  async function runRelaunch(hostId: string): Promise<void> {
    setRelaunchError(null);
    setRelaunchingId(hostId);
    try {
      const result = await product.hosts.relaunchLocal();
      if (!result.ok) {
        setRelaunchError({ hostId, message: result.message });
      }
    } catch (err) {
      setRelaunchError({
        hostId,
        message: err instanceof Error ? err.message : 'Could not relaunch this machine'
      });
    } finally {
      setRelaunchingId(null);
    }
  }

  async function runInstall(
    hostId: string,
    provider: ProviderCliKey,
    actionKind: ProviderCliInstallActionKind,
    command?: string
  ): Promise<void> {
    const key = `${hostId}:${provider}`;
    setBusyKey(key);
    setInstallErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const events: Parameters<typeof providerCliInstallLogLines>[0] = [];
    const started = command
      ?? orderedProviderCliRows(cliByHost[hostId]).find((row) => row.provider === provider)?.status.installAction?.command;
    setInstallLogs((prev) => ({
      ...prev,
      [key]: started ? providerCliStartLog(started) : 'Starting… This can take a few minutes.'
    }));
    try {
      const outcome = await installProviderCliOnMachine({
        hostId,
        provider,
        actionKind,
        onEvent: (event) => {
          events.push(event);
          const lines = providerCliInstallLogLines(events);
          if (lines.length > 0) {
            setInstallLogs((prev) => ({ ...prev, [key]: lines.join('\n') }));
          }
        },
        install: product.hosts.installProviderCli
      });
      if (!outcome.ok) {
        setInstallErrors((prev) => ({ ...prev, [key]: outcome.message }));
      }
      setInstallLogs((prev) => dismissInstallLogOnSuccess(prev, key, outcome.ok));
      await refreshCliStatus();
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <>
      <Section
        anchorId="machines"
        searchId="machines.pairing"
        title="Machines"
        help="Pair another computer so projects and agents can run there. SSH remotes stay a separate path — they use this machine’s daemon to ssh in. Connected machines follow the server version automatically; Codex, Claude Code, and the other harness CLIs update from the rows below (npm installs can take a few minutes)."
      >
        <Field
          searchId="machines.public-app-url"
          label="Public app URL"
          help={`Origin remotes download the installer from, for example a Docker gateway during local testing. Official builds bake this. ${REMOTE_MACHINE_CONNECTION_HINT}`}
          mono
        >
          <input
            type="url"
            value={config.publicAppUrl ?? ''}
            placeholder="https://zcc.example.com"
            onChange={(event) => onConfigDraft({ ...config, publicAppUrl: event.target.value })}
            onBlur={(event) => void onUpdate({ publicAppUrl: event.target.value.trim() || undefined })}
            spellCheck={false}
            data-testid="public-app-url"
          />
        </Field>
        <div className="machines-toolbar">
          <button type="button" className="settings-btn" onClick={() => openSetup({ kind: 'machine' })} data-settings-target="machines.add-machine">
            <Plus size={13} aria-hidden="true" />
            Add a machine
          </button>
          {actionable.length > 0 ? (
            <button
              type="button"
              className="settings-btn primary"
              disabled={busyKey !== null}
              onClick={() => {
                void (async () => {
                  for (const item of actionable) {
                    await runInstall(item.hostId, item.provider, item.action.kind, item.action.command);
                  }
                })();
              }}
            >
              <Download size={13} aria-hidden="true" />
              Update all ({actionable.length})
            </button>
          ) : null}
        </div>
        <ul className="machines-list" data-testid="machines-list">
          {hosts.map((host) => (
            <MachineCard
              key={host.id}
              host={host}
              projectCount={counts.get(host.id) ?? 0}
              now={now}
              cliRows={orderedProviderCliRows(cliByHost[host.id])}
              busyKey={busyKey}
              installErrors={installErrors}
              installLogs={installLogs}
              renaming={renameId === host.id}
              renameValue={renameValue}
              onRenameValue={setRenameValue}
              onRenameStart={() => {
                setRenameId(host.id);
                setRenameValue(host.name);
              }}
              onRenameCommit={() => {
                const name = renameValue.trim();
                setRenameId(null);
                if (name && name !== host.name) {
                  void product.hosts.update(host.id, { name });
                }
              }}
              onPermissionChange={(mode) => {
                void product.hosts.updatePermissionCeiling(host.id, mode);
              }}
              onRetryUpdate={() => void product.hosts.retryUpdate(host.id)}
              reconnecting={repairingId === host.id}
              reconnectError={repairError?.hostId === host.id ? repairError.message : null}
              relaunching={relaunchingId === host.id}
              relaunchError={relaunchError?.hostId === host.id ? relaunchError.message : null}
              onReconnect={() => void runReconnect(host.id)}
              onRepairPairing={connectMachines ? () => setRepairPairing({ id: host.id, name: host.name }) : undefined}
              onRelaunch={() => void runRelaunch(host.id)}
              onReinstall={() => runReinstall(host.id)}
              onRemove={() => {
                if (window.confirm(`Remove ${host.name}?`)) {
                  void product.hosts.remove(host.id);
                }
              }}
              onInstall={(provider, actionKind) => void runInstall(host.id, provider, actionKind)}
              onWorkspacePathChange={(path) => {
                if (host.isPrimary) return;
                const current = host.defaultWorkspacePath ?? '';
                if (path === current) return;
                void product.hosts.update(host.id, { defaultWorkspacePath: path || null });
              }}
            />
          ))}
        </ul>
        <PluginSettingsSections machines />
      </Section>
      {reconnectTarget ? (
        <HostReconnectDialog
          target={reconnectTarget}
          hosts={hosts}
          onClose={() => setReconnectTarget(null)}
          onSubmit={async (identity) => {
            const hostIdToRepair = reconnectTarget.hostId;
            await product.hosts.updateSshIdentity(hostIdToRepair, identity);
            setReconnectTarget(null);
            await runReconnect(hostIdToRepair, true);
          }}
        />
      ) : null}
      <AddMachineDialog
        open={!!repairPairing}
        repairHost={repairPairing}
        onClose={() => { setRepairPairing(undefined); }}
        publicAppUrl={config.publicAppUrl}
        sshHosts={sshHostOptionsFromProjects(projects)}
        defaultSshHost={defaultSshHost(projects, config.lastProjectId)}
      />
    </>
  );
}

export { MachinesSettingsView as MachinesTab };
