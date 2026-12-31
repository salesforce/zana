import type { ClosableSecondaryTab } from './threadSecondaryPanelState.js';

export function tabCloseActions(tabs: readonly ClosableSecondaryTab[], menuTabId: string | null | undefined, menuPinnedTab: boolean) {
  const menuTabIndex = tabs.findIndex(tab => tab.id === menuTabId);
  return [
    { id: 'close-others', label: 'Close other tabs', tabs: tabs.filter(tab => tab.id !== menuTabId) },
    { id: 'close-left', label: 'Close tabs to the left', tabs: tabs.slice(0, Math.max(0, menuTabIndex)) },
    { id: 'close-right', label: 'Close tabs to the right', tabs: menuPinnedTab ? tabs : menuTabIndex < 0 ? [] : tabs.slice(menuTabIndex + 1) },
    { id: 'close-all', label: 'Close all tabs', tabs: tabs }
  ];
}
