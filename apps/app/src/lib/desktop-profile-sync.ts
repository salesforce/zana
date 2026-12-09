import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { DEFAULT_VIEW_ID, type ViewProfilePreferences } from '@zana-ai/zcc-domain';
import { hasDesktopBridge } from './app-surface.js';
import {
  PROFILE_WRITE_EVENT, localProfilePreferences, replaceLocalProfilePreferences
} from './view-profiles.js';

type ConfigHost = Pick<typeof window.cc.config, 'get' | 'set' | 'onChanged'>;
export function desktopProfileHost(): ConfigHost | undefined {
  if (hasDesktopBridge() && typeof window.cc.config?.get === 'function') return window.cc.config;
}

/** The desktop config owner merges one profile at a time. Local storage is its synchronous UI mirror. */
export function syncDesktopProfiles(host: ConfigHost, ready: () => void, failed: () => void) {
  let alive = true;
  let pending = 0;
  let writes = Promise.resolve();
  let epoch = 0;
  const restore = (preferences?: ViewProfilePreferences) => {
    if (alive && !pending && preferences) replaceLocalProfilePreferences(preferences);
  };
  const changed = (config: AppConfig) => {
    if (!config.viewProfilePreferences) return;
    epoch++;
    restore(config.viewProfilePreferences);
  };
  const unsubscribe = host.onChanged(changed);
  const persist = (patch: ViewProfilePreferences) => {
    pending++;
    writes = writes.then(async () => {
      let snapshot: ViewProfilePreferences | undefined;
      try { snapshot = (await host.set({ viewProfilePreferences: patch })).viewProfilePreferences; }
      catch {
        if (alive) failed();
        try { snapshot = (await host.get()).viewProfilePreferences ?? { entries: {} }; }
        catch { /* Keep the local mirror available during an outage. */ }
      } finally { pending--; }
      try { restore(snapshot); } catch { if (alive) failed(); }
    });
    return writes;
  };
  const onWrite = (event: Event) => { void persist((event as CustomEvent<ViewProfilePreferences>).detail); };
  window.addEventListener(PROFILE_WRITE_EVENT, onWrite);
  const initial = epoch;
  void Promise.resolve().then(() => host.get()).then(async config => {
    if (!alive || initial !== epoch || pending) return;
    if (config.viewProfilePreferences) restore(config.viewProfilePreferences);
    else {
      const local = localProfilePreferences();
      if (Object.keys(local.entries).length || local.defaultId !== DEFAULT_VIEW_ID) await persist(local);
    }
  }).catch(() => { if (alive) failed(); }).finally(() => { if (alive) ready(); });
  return () => {
    alive = false;
    unsubscribe();
    window.removeEventListener(PROFILE_WRITE_EVENT, onWrite);
  };
}
