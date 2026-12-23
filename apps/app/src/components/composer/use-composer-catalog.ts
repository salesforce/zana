import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { apiJson } from '../../lib/fetch-with-app-surface.js';
import { COMPOSER_COMMANDS_RELOAD_EVENT } from '../../lib/composer-commands-reload.js';
import { isHostUnavailableError } from '../../lib/host-unavailable.js';
import { nativeCapabilities } from '../../lib/native-capabilities.js';
import { product } from '../../lib/product-client.js';
import { subscribeProductWs } from '../../lib/product-ws.js';
import { hasDesktopBridge } from '../../lib/app-surface.js';
import {
  commandsFromComposerActions, commandsFromPluginSkills, filterCliComposerCommands, mergeCommandCatalogs,
  type ComposerCommandRow
} from './filter-composer-suggestions.js';
import type { ComposerSlashCatalog } from './use-composer-prompt-field.js';
import type { MentionProviderRow } from './use-composer-suggestions.js';

interface Contributions {
  mentionProviders?: MentionProviderRow[];
  pluginSkills?: Parameters<typeof commandsFromPluginSkills>[0];
}

let revision = { plugins: 0, commands: 0, waiting: false };
const listeners = new Set<() => void>();
const getRevision = () => revision;
let disconnect: (() => void) | undefined;
let quiet: ReturnType<typeof setTimeout> | undefined;
let deadline: ReturnType<typeof setTimeout> | undefined;

function update(next: typeof revision) {
  revision = next;
  for (const notify of listeners) notify();
}

function cancelRefresh() {
  clearTimeout(quiet);
  clearTimeout(deadline);
}

function invalidate() {
  cancelRefresh();
  update({ plugins: revision.plugins + 1, commands: revision.commands + 1, waiting: false });
}

function refreshSkills() {
  if (!revision.waiting) return;
  cancelRefresh();
  update({ ...revision, waiting: false });
}

// The desktop watches native skill folders and MCP settings, which can fire
// repeatedly during setup. Hide invalidated commands immediately, then share
// one rescan after a quiet second. A continuous stream cannot starve refresh.
function skillsChanged() {
  clearTimeout(quiet);
  quiet = setTimeout(refreshSkills, 1_000);
  if (revision.waiting) return;
  deadline = setTimeout(refreshSkills, 3_000);
  update({ ...revision, commands: revision.commands + 1, waiting: true });
}

// One change subscription per renderer. All mounted fields see the same
// revision, including when the server reconnects without a plugin push.
function subscribe(notify: () => void) {
  listeners.add(notify);
  if (!disconnect) {
    const offApps = product.pluginApps.onChanged(invalidate);
    const offSkills = product.skills.onChanged(skillsChanged);
    const offSocket = subscribeProductWs(({ type, payload }) => {
      if (type === 'product:reset' || (type === 'product:connected' && (payload as { reconnected?: boolean })?.reconnected)
        || (type === 'plugin-apps:changed' && !hasDesktopBridge())) invalidate();
    });
    window.addEventListener(COMPOSER_COMMANDS_RELOAD_EVENT, invalidate);
    disconnect = () => {
      offApps();
      offSkills();
      offSocket();
      window.removeEventListener(COMPOSER_COMMANDS_RELOAD_EVENT, invalidate);
    };
  }
  return () => {
    listeners.delete(notify);
    if (listeners.size === 0) {
      disconnect?.();
      disconnect = undefined;
      invalidate();
    }
  };
}

// A response lives only as long as its exact scope has subscribers. Failed
// reads are evicted immediately, even when another field is still mounted.
function catalogRead<T>() {
  const reads = new Map<string, { promise: Promise<T>; users: number }>();
  return (key: string, load: () => Promise<T>) => {
    let read = reads.get(key);
    if (!read) {
      read = { promise: load(), users: 0 };
      reads.set(key, read);
      void read.promise.catch(() => { if (reads.get(key) === read) reads.delete(key); });
    }
    read.users++;
    return {
      promise: read.promise,
      release() {
        if (--read.users === 0 && reads.get(key) === read) reads.delete(key);
      }
    };
  };
}

const contributions = catalogRead<Contributions>();
const projectCommands = catalogRead<Awaited<ReturnType<typeof product.threads.commands>>>();
const nativeCommands = catalogRead<Awaited<ReturnType<typeof nativeCapabilities>>>();
const noProviders: MentionProviderRow[] = [];

export function useComposerCatalog(
  slashCatalog: ComposerSlashCatalog,
  context: { projectId: string; projectRoot?: string | null; hostId?: string; hostConnected?: boolean; environmentId?: string },
  onError: { current?: (message: string | null) => void },
  commandsOpen = false
) {
  const { plugins: epoch, commands: commandsEpoch, waiting } = useSyncExternalStore(subscribe, getRevision, getRevision);
  useEffect(() => {
    if (commandsOpen && waiting) refreshSkills();
  }, [commandsOpen, waiting]);
  const { projectId, projectRoot, hostId, hostConnected, environmentId } = context;
  const { kind, providerId, localCommands, composerActions, providerDisplayName } = slashCatalog;
  const [plugins, setPlugins] = useState<{ epoch: number; data: Contributions }>();
  useEffect(() => {
    let active = true;
    const read = contributions(String(epoch), () => apiJson<Contributions>('/plugins/contributions'));
    void read.promise.then(data => {
      if (active) setPlugins({ epoch, data });
    }, () => {});
    return () => { active = false; read.release(); };
  }, [epoch]);

  // A provider catalogue can publish fresh arrays as each model resolves.
  // Re-merge those local descriptions without another host or network scan.
  const scope = useMemo(() => ({ key: JSON.stringify([commandsEpoch, projectId, projectRoot, hostId, hostConnected, environmentId, providerId, kind]) }),
    [commandsEpoch, projectId, projectRoot, hostId, hostConnected, environmentId, providerId, kind]);
  const [remote, setRemote] = useState<{ scope: typeof scope; rows: ComposerCommandRow[] }>();
  const [native, setNative] = useState<{ scope: typeof scope; rows: ComposerCommandRow[] }>();

  useEffect(() => {
    if (waiting || kind !== 'thread' || !projectId) return;
    let active = true;
    const read = projectCommands(scope.key, () => product.threads.commands(projectId));
    void read.promise.then(body => {
      if (!active) return;
      const rows = body.commands.filter(row => !row.providerId || row.providerId === providerId)
        .map(row => ({ name: row.name, description: row.description ?? '' }));
      setRemote({ scope, rows });
    }, () => {});
    return () => { active = false; read.release(); };
  }, [waiting, scope, kind, projectId, providerId]);

  useEffect(() => {
    if (waiting || !projectId || !providerId) return;
    let active = true;
    const read = nativeCommands(scope.key, () => nativeCapabilities({ projectId, providerId, hostId, environmentId }));
    void read.promise.then(body => {
      if (active) setNative({ scope, rows: body.commands.map(row => ({ name: row.name, description: row.description ?? '' })) });
    }, error => {
      if (active && !isHostUnavailableError(error)) onError.current?.(error instanceof Error ? error.message : String(error));
    });
    return () => { active = false; read.release(); };
  }, [waiting, scope, projectId, providerId, hostId, environmentId, onError]);

  const data = plugins?.epoch === epoch ? plugins.data : undefined;
  const commands = useMemo(() => {
    const provider = kind === 'thread' ? commandsFromComposerActions(composerActions ?? [], providerDisplayName) : [];
    const fallback = mergeCommandCatalogs([localCommands ?? [], provider]);
    return mergeCommandCatalogs([
      kind === 'cli' ? filterCliComposerCommands(fallback) : fallback,
      commandsFromPluginSkills(data?.pluginSkills ?? []),
      kind === 'thread' && remote?.scope === scope ? remote.rows : [],
      native?.scope === scope ? native.rows : []
    ]);
  }, [scope, kind, localCommands, composerActions, providerDisplayName, data, remote, native]);
  return { commands, mentionProviders: data?.mentionProviders ?? noProviders };
}
