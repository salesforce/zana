import type { SettingsSearchEntry } from '../types';

/** Settings > Browsers (cookie import into the in-app browser). Source rows are runtime data, not indexed. */
export const entries: readonly SettingsSearchEntry[] = [
  {
    id: 'browser.import-intro',
    section: 'browser',
    anchor: 'browsers',
    label: 'Browsers',
    help: 'Import cookies from another browser on this machine. Manual and agent-opened tabs in the desktop app use the same sign-ins.',
    keywords: ['import cookies', 'chrome', 'safari', 'firefox', 'edge', 'brave', 'logged in', 'sessions', 'in-app browser', 'refresh', 'rescan', 'detect browsers'],
    kind: 'subsection'
  }
];
