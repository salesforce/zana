import { useEffect, useLayoutEffect } from 'react';
import { saveApplicationTabs, useApplicationTabs } from '../lib/application-tabs.js';

/** Keep the same project confinement for every profile. Engineering keeps its existing keys. */
export function usePersistedTabBucket(scope: string | null, profileId?: string, enabled = true) {
  const bucket = !scope && profileId && profileId !== 'engineering' ? profileId : undefined;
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
