import { createContext, useContext } from 'react';
import type { PluginViewProfileBinding } from '@zana-ai/zcc-plugin-sdk';
import type { ProfileDestination } from '../../lib/profile-destinations.js';
import type { ViewProfile } from '../../lib/view-profiles.js';

export const ProfileBinding = createContext<{
  provider: string;
  binding: PluginViewProfileBinding;
  destinationsFor?: (profile: ViewProfile) => ProfileDestination[];
  contributors?: ReadonlyMap<string, PluginViewProfileBinding>;
} | undefined>(undefined);

export function usePanelProfileBinding(pluginId: string, pageId?: string, basicHomeFor?: string) {
  const profile = useContext(ProfileBinding);
  const key = pluginId + '/' + pageId;
  if (!profile) return;
  return profile.provider === key || profile.provider === basicHomeFor || profile.binding.id === basicHomeFor
    ? profile.binding
    : profile.contributors?.get(key);
}
