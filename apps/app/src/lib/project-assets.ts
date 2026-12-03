import { useEffect } from 'react';
import { create } from 'zustand';
import type { AssetCatalog } from '@zana-ai/zcc-desktop-contract';
import { ipcErrorMessage } from './ipc-error.js';

export const assetBridge = () => (typeof window !== 'undefined' ? window.cc?.projectAssets : undefined);
export const assetsPath = (id: string) => '/project-assets/' + encodeURIComponent(id);
export const useAssetCatalog = create<{
  data: AssetCatalog | null;
  loaded: boolean;
  error: string;
  revision: number;
}>(() => ({
  data: null,
  loaded: false,
  error: '',
  revision: 0
}));
let sequence = 0;
export async function refreshAssets(clear = false) {
  const request = ++sequence;
  if (clear) useAssetCatalog.setState({ data: null, error: '', loaded: false });
  try {
    const data = (await assetBridge()?.catalog()) ?? null;
    if (request === sequence)
      useAssetCatalog.setState((s) => ({ data, loaded: true, error: '', revision: s.revision + 1 }));
  } catch (error) {
    if (request === sequence)
      useAssetCatalog.setState({
        data: null,
        loaded: true,
        error: ipcErrorMessage(error, 'Could not load shared projects.')
      });
  }
}
export function useAssetUpdates() {
  useEffect(() => {
    const api = assetBridge();
    void refreshAssets();
    if (!api) return;
    const focus = () => {
      void refreshAssets();
    };
    const unsubscribe = api.onChanged((changed) => {
      void refreshAssets(changed);
    });
    window.addEventListener('focus', focus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', focus);
    };
  }, []);
}
