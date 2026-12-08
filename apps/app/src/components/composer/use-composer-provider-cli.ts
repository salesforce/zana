import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ProviderCliInstallActionKind,
  ProviderCliKey,
  ProviderCliStatus,
  ProviderCliStatusResponse
} from '@zana-ai/zcc-contracts/host-rpc';
import { isHostUnavailableError } from '../../lib/host-unavailable.js';
import { product } from '../../lib/product-client.js';
import {
  installProviderCliOnMachine,
  providerCliKeyForProviderId
} from '../../views/settings/machine-provider-clis.js';
import { isBlockingProviderCliStatus } from './ProviderCliBanner.js';

/**
 * Oldest CLI the Modern (stream-json) surface supports, per provider. Applied here only: the
 * host-daemon inventory carries no floor for these so CLI Agent (PTY) tabs are not gated.
 * Keep claudeCode equal to CLAUDE_MINIMUM_SUPPORTED_VERSION (guarded by a test).
 */
export const MODERN_PROVIDER_CLI_FLOORS: Partial<Record<ProviderCliKey, string>> = {
  claudeCode: '2.1.337'
};

function versionBelow(current: string, minimum: string): boolean {
  const parts = (value: string) => (/\d+(?:\.\d+)*/.exec(value)?.[0] ?? '').split('.').map(Number);
  const a = parts(current);
  const b = parts(minimum);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff < 0;
  }
  return false;
}

export function applyModernFloor(status: ProviderCliStatus | null, key: ProviderCliKey | null): ProviderCliStatus | null {
  const floor = key ? MODERN_PROVIDER_CLI_FLOORS[key] : undefined;
  if (!status || !floor || !status.installed || !status.currentVersion) return status;
  if (!versionBelow(status.currentVersion, floor)) return status;
  return { ...status, versionUnsupported: true, minimumSupportedVersion: status.minimumSupportedVersion ?? floor };
}

export type ComposerProviderCliState = {
  status: ProviderCliStatus | null;
  providerKey: ProviderCliKey | null;
  blocked: boolean;
  busy: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  runInstall: () => Promise<void>;
};

export function useComposerProviderCli(input: {
  enabled: boolean;
  hostId: string | undefined;
  providerId: string | undefined;
  /** Host roster status; a flip back to connected re-runs the check. */
  hostConnected?: boolean;
}): ComposerProviderCliState {
  const providerKey = input.providerId
    ? providerCliKeyForProviderId(input.providerId)
    : null;
  const [inventory, setInventory] = useState<ProviderCliStatusResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // An old machine can finish probing after the user has selected another one.
  const scope = useMemo(() => ({ active: false, request: 0 }),
    [input.enabled, input.hostId, input.hostConnected]);

  const refresh = useCallback(async () => {
    if (!scope.active || !input.enabled || !input.hostId) return;
    const request = ++scope.request;
    try {
      const next = await product.hosts.providerCliStatus(input.hostId);
      if (!scope.active || request !== scope.request) return;
      setInventory(next);
      setError(null);
    } catch (err) {
      if (!scope.active || request !== scope.request) return;
      setInventory(null);
      setError(isHostUnavailableError(err)
        ? null
        : err instanceof Error ? err.message : 'Could not check provider CLI status');
    }
  }, [scope, input.enabled, input.hostId]);

  useEffect(() => {
    scope.active = true;
    setInventory(null);
    setError(null);
    void refresh();
    return () => { scope.active = false; };
  }, [scope, refresh]);

  const status = applyModernFloor(providerKey && inventory ? inventory[providerKey] ?? null : null, providerKey);
  const blocked = isBlockingProviderCliStatus(status);

  const runInstall = useCallback(async () => {
    if (!input.hostId || !providerKey || !status?.installAction || busy) return;
    const actionKind: ProviderCliInstallActionKind = status.installAction.kind;
    setBusy(true);
    setError(null);
    try {
      const outcome = await installProviderCliOnMachine({
        hostId: input.hostId,
        provider: providerKey,
        actionKind,
        install: product.hosts.installProviderCli
      });
      if (!scope.active) return;
      if (!outcome.ok) {
        setError(outcome.message);
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  }, [busy, input.hostId, providerKey, refresh, scope, status?.installAction]);

  return {
    status,
    providerKey,
    blocked,
    busy,
    error,
    refresh,
    runInstall
  };
}
