import { PopoverPicklist } from '../../components/ui/PopoverPicklist.js';
import { useEffect, useState } from 'react';
import { sortHarnessDisplayRows } from '@/lib/harness-display-order';
import { machineSearchId } from '@/lib/settings-search/providers/machines';
import {
  AlertTriangle,
  CheckCircle2,
  Laptop,
  Monitor,
  Pencil,
  RefreshCw,
  Trash2
} from 'lucide-react';
import type { Host } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProviderCliInstallActionKind, ProviderCliKey } from '@zana-ai/zcc-contracts/host-rpc';
import {
  machineCliInventorySummary,
  providerCliBusyLabel,
  providerCliPresentation,
  type MachineProviderCliRow,
  type ProviderCliTone
} from './machine-provider-clis.js';
import { ProviderCliUpdateHint } from './ProviderCliUpdateHint.js';
import { machineCanReconnect, machineCanReinstall, machineCanRelaunchLocal } from './machine-reconnect.js';
import { machineConnectionCopy, permissionLabel } from './machine-status.js';

/**
 * Settings-search target for raw markup that is not built from a form primitive:
 * renders `data-settings-target` on a real box so a result can scroll to,
 * flash and focus it.
 */
export function SearchTarget({
  searchId,
  block = false,
  children
}: {
  searchId: string;
  /** Block wrapper (div) instead of the default inline-flex span. */
  block?: boolean;
  children: React.ReactNode;
}) {
  return block
    ? <div data-settings-target={searchId}>{children}</div>
    : <span data-settings-target={searchId} style={{ display: 'inline-flex' }}>{children}</span>;
}

function StatusIcon({ tone }: { tone: ProviderCliTone | 'error' }) {
  if (tone === 'ok') return <CheckCircle2 size={15} aria-hidden="true" />;
  return <AlertTriangle size={15} aria-hidden="true" />;
}

export function MachineCliInventory({
  hostId,
  rows,
  busyKey,
  installErrors = {},
  installLogs = {},
  onInstall
}: {
  hostId: string;
  rows: MachineProviderCliRow[];
  busyKey: string | null;
  installErrors?: Record<string, string>;
  installLogs?: Record<string, string>;
  onInstall: (provider: ProviderCliKey, actionKind: ProviderCliInstallActionKind) => void;
}) {
  const summary = machineCliInventorySummary(rows);
  const displayedRows = sortHarnessDisplayRows(rows, (row) => row.status.displayName, (row) => row.provider);
  return (
    <div className="machine-cli-panel">
      <div className="machine-cli-panel-head">
        <span>Harness CLIs</span>
        {summary ? <span className="machine-cli-panel-summary">{summary}</span> : null}
      </div>
      {rows.length === 0 ? (
        <p className="machine-cli-empty">Checking harness CLIs…</p>
      ) : (
        <ul className="machine-cli-list" data-testid={`machine-cli-list-${hostId}`}>
          {displayedRows.map((row) => {
            const copy = providerCliPresentation(row.status);
            const key = `${hostId}:${row.provider}`;
            const busy = busyKey === key;
            const error = installErrors[key];
            const log = installLogs[key];
            const tone = error ? 'error' : copy.tone;
            return (
              <li
                key={row.provider}
                className={`machine-cli-row machine-cli-row--${tone}`}
              >
                <span className="machine-cli-icon">
                  <StatusIcon tone={tone} />
                </span>
                <div className="machine-cli-copy">
                  <strong>{row.status.displayName}</strong>
                  <p className="machine-cli-version">
                    <span>{copy.currentLabel}</span>
                    {copy.latestLabel ? (
                      <>
                        <span className="machine-cli-version-arrow" aria-hidden="true">→</span>
                        <span className="machine-cli-version-latest">{copy.latestLabel}</span>
                      </>
                    ) : null}
                  </p>
                </div>
                <div className="machine-cli-row-actions">
                  {row.status.installAction ? (
                    <button
                      type="button"
                      className="settings-btn"
                      disabled={busyKey !== null}
                      onClick={() => onInstall(row.provider, row.status.installAction!.kind)}
                    >
                      {busy ? providerCliBusyLabel(row.status.installAction.kind) : row.status.installAction.label}
                    </button>
                  ) : (
                    <span
                      className={`settings-badge${copy.tone === 'ok' ? ' settings-badge--ok' : ' settings-badge--warn'}`}
                    >
                      {copy.badge}
                    </span>
                  )}
                </div>
                {error ? (
                  <p
                    className="machine-cli-row-error"
                    role="alert"
                    data-testid={`machine-cli-error-${hostId}-${row.provider}`}
                  >
                    {error}
                  </p>
                ) : log ? (
                  <p
                    className="machine-cli-row-progress"
                    data-testid={`machine-cli-progress-${hostId}-${row.provider}`}
                  >
                    {log}
                  </p>
                ) : copy.hint ? (
                  <ProviderCliUpdateHint
                    reason={copy.hint}
                    testId={`machine-cli-hint-${hostId}-${row.provider}`}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function MachineCard({
  host,
  projectCount,
  now,
  cliRows,
  busyKey,
  installErrors = {},
  installLogs = {},
  renaming,
  renameValue,
  reconnecting,
  reconnectError,
  relaunching = false,
  relaunchError = null,
  onRenameValue,
  onRenameStart,
  onRenameCommit,
  onPermissionChange,
  onRetryUpdate,
  onRemove,
  onReconnect,
  onRepairPairing,
  onRelaunch,
  onReinstall,
  onInstall,
  onWorkspacePathChange
}: {
  host: Host;
  projectCount: number;
  now: number;
  cliRows: MachineProviderCliRow[];
  busyKey: string | null;
  installErrors?: Record<string, string>;
  installLogs?: Record<string, string>;
  renaming: boolean;
  renameValue: string;
  reconnecting: boolean;
  reconnectError: string | null;
  relaunching?: boolean;
  relaunchError?: string | null;
  onRenameValue: (value: string) => void;
  onRenameStart: () => void;
  onRenameCommit: () => void;
  onPermissionChange: (mode: Host['maxPermissionMode']) => void;
  onRetryUpdate: () => void;
  onRemove: () => void;
  onReconnect: () => void;
  onRepairPairing?: () => void;
  onRelaunch?: () => void;
  /** Re-upload and restart the daemon on a connected remote machine. */
  onReinstall?: () => void;
  onInstall: (provider: ProviderCliKey, actionKind: ProviderCliInstallActionKind) => void;
  onWorkspacePathChange?: (path: string) => void;
}) {
  const connection = machineConnectionCopy(host, now);
  const HostIcon = host.isPrimary ? Laptop : Monitor;
  const projectLabel = `${projectCount} ${projectCount === 1 ? 'project' : 'projects'}`;
  const showReconnect = machineCanReconnect(host);
  const showRelaunch = machineCanRelaunchLocal(host);
  const showReinstall = Boolean(onReinstall) && machineCanReinstall(host);
  const [workspacePath, setWorkspacePath] = useState(host.defaultWorkspacePath ?? '');
  useEffect(() => {
    setWorkspacePath(host.defaultWorkspacePath ?? '');
  }, [host.defaultWorkspacePath]);

  return (
    <li className={`machine-card${host.status === 'connected' ? ' machine-card--online' : ''}`} data-settings-target={machineSearchId(host.id)}>
      <div className="machine-card-header">
        <span
          className={`machine-status-dot${host.status === 'connected' ? ' machine-status-dot--on' : ''}`}
          aria-label={host.status}
        />
        <HostIcon size={16} className="machine-card-kind" aria-hidden="true" />
        <div className="machine-card-identity">
          {renaming ? (
            <input
              className="machine-card-rename"
              value={renameValue}
              onChange={(event) => onRenameValue(event.target.value)}
              onBlur={onRenameCommit}
              onKeyDown={(event) => {
                if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
              }}
              autoFocus
              aria-label="Machine name"
            />
          ) : (
            <strong title={host.name}>
              {host.name}
              {host.isPrimary ? <span className="settings-badge">this machine</span> : null}
            </strong>
          )}
          <p>
            <span className={`machine-status-pill machine-status-pill--${connection.tone}`}>
              {connection.label}
            </span>
            <span className="machine-card-meta-sep" aria-hidden="true">·</span>
            {projectLabel}
          </p>
        </div>
        <div className="machine-card-actions">
          <label className="machines-ceiling" data-settings-target="machines.permission-ceiling">
            <span>Permission ceiling</span>
            <PopoverPicklist
              ariaLabel="Permission ceiling"
              value={host.maxPermissionMode}
              title={`Agents on this machine cannot exceed ${permissionLabel(host.maxPermissionMode)}`}
              onChange={next => {
                onPermissionChange(next as Host['maxPermissionMode']);
              }}
              searchable={false}
              options={[
                { value: 'accept-edits', label: 'Accept edits' },
                { value: 'auto', label: 'Auto' },
                { value: 'full', label: 'Full' }
              ]}
            />
          </label>
          <button
            type="button"
            className="settings-btn"
            onClick={onRenameStart}
            aria-label={`Rename ${host.name}`}
            data-settings-target="machines.machine-actions"
          >
            <Pencil size={13} aria-hidden="true" />
            Rename
          </button>
          {onRepairPairing && !host.isPrimary ? <button type="button" className="settings-btn" onClick={onRepairPairing}>Pair again</button> : null}
          {showReconnect ? (
            <button
              type="button"
              className="settings-btn"
              disabled={reconnecting}
              onClick={onReconnect}
              aria-label={`Reconnect ${host.name}`}
              data-testid={`machine-reconnect-${host.id}`}
            >
              <RefreshCw size={13} aria-hidden="true" className={reconnecting ? 'spinning' : undefined} />
              {reconnecting ? 'Reconnecting…' : 'Reconnect'}
            </button>
          ) : null}
          {showRelaunch ? (
            <button
              type="button"
              className="settings-btn"
              disabled={relaunching}
              onClick={onRelaunch}
              aria-label={`Relaunch the local harness on ${host.name}`}
              data-testid={`machine-relaunch-${host.id}`}
            >
              <RefreshCw size={13} aria-hidden="true" className={relaunching ? 'spinning' : undefined} />
              {relaunching ? 'Relaunching…' : 'Relaunch harness'}
            </button>
          ) : null}
          {showReinstall ? (
            <button
              type="button"
              className="settings-btn"
              disabled={reconnecting}
              onClick={onReinstall}
              aria-label={`Reinstall the host daemon on ${host.name}`}
              title="Upload the current host daemon over SSH and restart it"
              data-testid={`machine-reinstall-${host.id}`}
            >
              <RefreshCw size={13} aria-hidden="true" className={reconnecting ? 'spinning' : undefined} />
              {reconnecting ? 'Reinstalling…' : 'Reinstall daemon'}
            </button>
          ) : null}
          {host.lastRejectedProtocolVersion ? (
            <button type="button" className="settings-btn" onClick={onRetryUpdate}>
              Retry update
            </button>
          ) : null}
          {host.isPrimary ? null : (
            <button
              type="button"
              className="settings-btn danger"
              disabled={reconnecting}
              onClick={onRemove}
              aria-label={`Remove ${host.name}`}
            >
              <Trash2 size={13} aria-hidden="true" />
              Remove
            </button>
          )}
        </div>
      </div>
      {host.isPrimary ? null : (
        <SearchTarget searchId="machines.default-workspace-path" block><div className="settings-field settings-field--mono machine-card-workspace">
          <label>
            <span className="settings-label">Default workspace path</span>
            <input
              type="text"
              placeholder="/path/to/workspaces"
              value={workspacePath}
              onChange={(event) => setWorkspacePath(event.target.value)}
              onBlur={() => onWorkspacePathChange?.(workspacePath.trim())}
              aria-label={`Default workspace path for ${host.name}`}
              data-testid={`machine-workspace-${host.id}`}
            />
          </label>
          <p className="settings-help">
            Start path for SSH projects on this machine that do not set their own.
            Leave blank to fall through to Connectivity’s global default, then the remote home directory.
          </p>
        </div></SearchTarget>
      )}
      {host.status === 'connected' ? (
        <>
          <MachineCliInventory
            hostId={host.id}
            rows={cliRows}
            busyKey={busyKey}
            installErrors={installErrors}
            installLogs={installLogs}
            onInstall={onInstall}
          />
          {reconnectError ? (
            <p className="machine-reconnect-error" role="alert">{reconnectError}</p>
          ) : null}
          {relaunchError ? (
            <p className="machine-reconnect-error" role="alert">{relaunchError}</p>
          ) : null}
        </>
      ) : (
        <div className="machine-cli-offline-wrap">
          <p className="machine-cli-offline">Connect this machine to see harness CLI versions.</p>
          {reconnectError ? (
            <p className="machine-reconnect-error" role="alert">{reconnectError}</p>
          ) : null}
          {relaunchError ? (
            <p className="machine-reconnect-error" role="alert">{relaunchError}</p>
          ) : null}
        </div>
      )}
    </li>
  );
}
