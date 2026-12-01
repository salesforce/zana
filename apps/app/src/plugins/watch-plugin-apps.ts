import { product } from '../lib/product-client.js';
import { subscribeProductWs } from '../lib/product-ws.js';
import { reconcilePluginApps, refreshPluginApps } from './plugin-app-loader.js';

/** Keep standalone dev and browser windows current as well as supervised Electron windows. */
export function watchPluginApps(onChanged?: () => void): () => void {
  let stopped = false;
  const offHost = product.pluginApps.onChanged(entries => {
    if (stopped) return;
    onChanged?.();
    void reconcilePluginApps(entries);
  });
  const offSocket = subscribeProductWs(({ type }) => {
    if (stopped) return;
    if (type === 'plugin-apps:changed' || type === 'product:connected' || type === 'product:reset') {
      onChanged?.();
      void refreshPluginApps();
    }
  });
  return () => { stopped = true; offSocket(); offHost(); };
}
