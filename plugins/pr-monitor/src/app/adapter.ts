import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { packRpcArgs } from '../../lib/rpc.js';
import type { PluginPanelCache, PluginPanelHost, ProjectInfo } from './host.js';

const cacheStore = new Map<string, unknown>();
const cacheListeners = new Map<string, Set<() => void>>();

function cacheChanged(key: string) {
  cacheListeners.get(key)?.forEach(listener => listener());
}

let badgeRefresh: (() => void) | undefined;
export const PROJECT_REFRESH_MS = 5_000;

export function setBadgeRefresh(fn: (() => void) | undefined): void {
  badgeRefresh = fn;
}

export function sharedPanelCache(): PluginPanelCache {
  return {
    get: <T>(key: string) => cacheStore.get(key) as T | undefined,
    set: (key, value) => {
      if (cacheStore.has(key) && Object.is(cacheStore.get(key), value)) return;
      cacheStore.set(key, value);
      cacheChanged(key);
    },
    delete: (key) => {
      if (cacheStore.delete(key)) cacheChanged(key);
    },
    subscribe(key, listener) {
      const listeners = cacheListeners.get(key) ?? new Set<() => void>();
      cacheListeners.set(key, listeners);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size && cacheListeners.get(key) === listeners) cacheListeners.delete(key);
      };
    },
    refreshBadge: () => badgeRefresh?.()
  };
}

function runtimeToast(message: string, kind?: 'info' | 'error'): void {
  const runtime = (globalThis as { __ZCC_PLUGIN_RUNTIME__?: { toast?: (m: string, k?: 'info' | 'error') => void } })
    .__ZCC_PLUGIN_RUNTIME__;
  runtime?.toast?.(message, kind);
}

export function openSafeExternal(url: string): void {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
    if (typeof window === 'undefined') return;
    window.open(parsed.href, '_blank', 'noopener,noreferrer');
  } catch {
    /* ignore malformed URLs */
  }
}

export function createPluginPanelHost(pluginId: string): PluginPanelHost {
  let projectsCache: ProjectInfo[] = [];
  let refreshingProjects = false;
  let nextProjectRefresh = 0;
  const projectListeners = new Set<(rows: ProjectInfo[]) => void>();
  let projectTimer: ReturnType<typeof setTimeout> | undefined;
  // The SDK exposes a project snapshot. Only poll while a panel is mounted,
  // and never start a second request while a slow first one is pending.
  const scheduleProjects = () => {
    if (!projectListeners.size || refreshingProjects || projectTimer !== undefined) return;
    projectTimer = setTimeout(() => {
      projectTimer = undefined;
      void refreshProjects();
    }, Math.max(0, nextProjectRefresh - Date.now()));
  };
  const refreshProjects = async () => {
    if (refreshingProjects) return;
    if (Date.now() < nextProjectRefresh) { scheduleProjects(); return; }
    refreshingProjects = true;
    try {
      const list = await callPluginRpc(pluginId, 'listProjects');
      if (Array.isArray(list)) {
        projectsCache = list as ProjectInfo[];
        projectListeners.forEach(listener => listener(projectsCache));
      }
    } catch {
      // Preserve the last good list and retry on a later panel read.
    } finally {
      nextProjectRefresh = Date.now() + PROJECT_REFRESH_MS;
      refreshingProjects = false;
      scheduleProjects();
    }
  };
  void refreshProjects();

  return {
    call: <T = unknown>(method: string, ...args: unknown[]) =>
      callPluginRpc(pluginId, method, packRpcArgs(args)) as Promise<T>,
    storage: {
      get: <T>(key: string) => callPluginRpc(pluginId, 'storageGet', key) as Promise<T | undefined>,
      set: async (key, value) => {
        await callPluginRpc(pluginId, 'storageSet', { key, value });
      }
    },
    cache: sharedPanelCache(),
    toast: runtimeToast,
    listProjects: () => {
      void refreshProjects();
      return projectsCache;
    },
    subscribeProjects(listener) {
      projectListeners.add(listener);
      listener(projectsCache);
      scheduleProjects();
      return () => {
        projectListeners.delete(listener);
        if (!projectListeners.size) {
          clearTimeout(projectTimer);
          projectTimer = undefined;
        }
      };
    },
    openExternal: openSafeExternal,
    pushInbox: async (input) => {
      if (!input.projectId) return { id: '' };
      return (await callPluginRpc(pluginId, 'pushInbox', input)) as { id: string };
    }
  };
}
