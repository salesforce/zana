import { useEffect, useState } from 'react';
import { product } from './product-client.js';

/**
 * Whether the experimental "install plugins from a local folder" opt-in is on
 * (issue #1053). Advisory for the UI only; the server and main enforce it.
 */
export function useFolderInstallEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let cancelled = false;
    product.config?.get?.()?.then((next) => {
      if (!cancelled) setEnabled(next?.pluginFolderInstallEnabled === true);
    }).catch(() => {});
    const unsub = product.config?.onChanged?.((next) => {
      if (!cancelled) setEnabled(next?.pluginFolderInstallEnabled === true);
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, []);
  return enabled;
}
