import { useEffect, useLayoutEffect } from 'react';
import { DEFAULT_VIEW_ID } from '@zana-ai/zcc-domain';
import { saveApplicationTabs, useApplicationTabs } from '../lib/application-tabs.js';

/** Default uses the existing main-window tab bucket. Other Views have their own. */
export function usePersistedTabBucket(scope: string | null, profileId?: string, enabled = true) {
  const bucket = !scope && profileId && profileId !== DEFAULT_VIEW_ID ? profileId : undefined;
  useLayoutEffect(() => {
    if (!enabled) return;
    const store = useApplicationTabs.getState();
    store.initialize(sessionStorage, scope, bucket);
  }, [enabled, scope, bucket]);
  useEffect(() => {
    if (!enabled) return;
    const persist = (state: ReturnType<typeof useApplicationTabs.getState>) => {
      if (state.initializedScope === scope && state.initializedProfile === bucket)
        saveApplicationTabs(sessionStorage, state, bucket);
    };
    persist(useApplicationTabs.getState());
    return useApplicationTabs.subscribe(persist);
  }, [enabled, scope, bucket]);
}
