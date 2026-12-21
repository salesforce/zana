import type { SettingsSearchEntry } from '../types';

export const entries: readonly SettingsSearchEntry[] = [
  { id: 'updates.app', section: 'updates', anchor: 'updates-app', label: 'Zana app', kind: 'subsection',
    keywords: ['check for updates', 'download', 'restart', 'version'] },
  { id: 'updates.plugins', section: 'updates', anchor: 'updates-plugins', label: 'Plugin updates', kind: 'subsection',
    keywords: ['update all plugins', 'independent', 'compatibility'] },
  { id: 'updates.tools', section: 'updates', anchor: 'updates-tools', label: 'CLI tools', kind: 'subsection',
    keywords: ['update all CLI tools', 'machines', 'harness'] }
];
