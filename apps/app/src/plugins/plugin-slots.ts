/**
 * Client-side plugin slot registry.
 *
 * Registrations are replaced wholesale per plugin id — never appended — so a
 * reload cannot duplicate a sidebar row. Every registration carries a
 * generation that mount sites fold into the React key.
 */

import type {
  ComposerCustomization,
  PluginContentScriptRegistration,
  PluginFileOpenerRegistration,
  PluginHomepageSectionRegistration,
  PluginMessageActionRegistration,
  PluginAgentCardActionRegistration,
  PluginThreadCardActionRegistration,
  PluginAgentsBoardActionRegistration,
  PluginAgentsBoardThreadToggleRegistration,
  PluginCliAgentTerminalRegistration,
  PluginAgentsViewRegistration,
  PluginCommandPaletteActionRegistration,
  PluginMessageDirectiveRegistration,
  PluginNavPanelRegistration,
  PluginNewThreadPanelActionRegistration,
  PluginPendingInteractionRegistration,
  PluginProjectTabRegistration,
  PluginProjectMenuActionRegistration,
  PluginCreateProjectActionRegistration,
  PluginProviderIconRegistration,
  PluginRegistrationSet,
  PluginSettingsSectionRegistration,
  PluginNotificationSoundProviderRegistration,
  PluginSidebarFooterActionRegistration,
  PluginProjectStatusbarItemRegistration,
  PluginThreadHeaderActionRegistration,
  PluginBrowserToolbarActionRegistration,
  PluginThreadListRegistration,
  PluginThreadPanelActionRegistration,
  PluginTimelineRendererRegistration
} from '@zana-ai/zcc-plugin-sdk';
import { collectPluginApp, emptyRegistrationSet, isPluginAppDefinition, navPanelListsInExtensionsHub, navPanelListsInSidebar } from '@zana-ai/zcc-plugin-sdk';

const sets = new Map<string, PluginRegistrationSet>();
const generations = new Map<string, number>();
const listeners = new Set<() => void>();

/**
 * `useSyncExternalStore` compares snapshots by reference. Keep each derived
 * slot list stable until a registration changes; rebuilding it in a getter
 * makes every render look like a store update and can recurse indefinitely.
 * That includes filtered views (`sidebarNavPanels`, `extensionsHubPanels`) —
 * `.filter()` in a list getter is a new array every call.
 */
let snapshot = emptySnapshot();

function emptySnapshot() {
  return {
    sets: [] as PluginRegistrationSet[],
    navPanels: [] as PluginNavPanelRegistration[],
    sidebarNavPanels: [] as PluginNavPanelRegistration[],
    extensionsHubPanels: [] as PluginNavPanelRegistration[],
    homepageSections: [] as PluginHomepageSectionRegistration[],
    settingsSections: [] as PluginSettingsSectionRegistration[],
    notificationSoundProviders: [] as PluginNotificationSoundProviderRegistration[],
    projectTabs: [] as PluginProjectTabRegistration[],
    projectMenuActions: [] as PluginProjectMenuActionRegistration[],
    createProjectActions: [] as PluginCreateProjectActionRegistration[],
    sidebarFooterActions: [] as PluginSidebarFooterActionRegistration[],
    projectStatusbarItems: [] as PluginProjectStatusbarItemRegistration[],
    pendingInteractions: [] as PluginPendingInteractionRegistration[],
    threadPanelActions: [] as PluginThreadPanelActionRegistration[],
    newThreadPanelActions: [] as PluginNewThreadPanelActionRegistration[],
    threadLists: [] as PluginThreadListRegistration[],
    threadHeaderActions: [] as PluginThreadHeaderActionRegistration[],
    browserToolbarActions: [] as PluginBrowserToolbarActionRegistration[],
    fileOpeners: [] as PluginFileOpenerRegistration[],
    messageDirectives: [] as PluginMessageDirectiveRegistration[],
    messageActions: [] as PluginMessageActionRegistration[],
    agentCardActions: [] as PluginAgentCardActionRegistration[],
    threadCardActions: [] as PluginThreadCardActionRegistration[],
    agentsBoardActions: [] as PluginAgentsBoardActionRegistration[],
    agentsBoardThreadToggles: [] as PluginAgentsBoardThreadToggleRegistration[],
    cliAgentTerminals: [] as PluginCliAgentTerminalRegistration[],
    agentsViews: [] as PluginAgentsViewRegistration[],
    timelineRenderers: [] as PluginTimelineRendererRegistration[],
    commandPaletteActions: [] as PluginCommandPaletteActionRegistration[],
    providerIcons: [] as PluginProviderIconRegistration[],
    composerCustomizations: [] as ComposerCustomization[],
    contentScripts: [] as PluginContentScriptRegistration[]
  };
}

function rebuildSnapshot(): void {
  const orderedSets = [...sets.values()].sort((a, b) => a.pluginId.localeCompare(b.pluginId));
  const navPanels = orderedSets.flatMap((set) => set.navPanels);
  snapshot = {
    sets: orderedSets,
    navPanels,
    sidebarNavPanels: navPanels.filter((panel) => navPanelListsInSidebar(panel.placement)),
    extensionsHubPanels: navPanels.filter((panel) => navPanelListsInExtensionsHub(panel.placement)),
    homepageSections: orderedSets.flatMap((set) => set.homepageSections),
    settingsSections: orderedSets.flatMap((set) => set.settingsSections),
    notificationSoundProviders: orderedSets.flatMap((set) => set.notificationSoundProviders),
    projectTabs: orderedSets.flatMap((set) => set.projectTabs),
    projectMenuActions: orderedSets.flatMap((set) => set.projectMenuActions),
    createProjectActions: orderedSets.flatMap((set) => set.createProjectActions),
    sidebarFooterActions: orderedSets.flatMap((set) => set.sidebarFooterActions),
    projectStatusbarItems: orderedSets.flatMap((set) => set.projectStatusbarItems),
    pendingInteractions: orderedSets.flatMap((set) => set.pendingInteractions),
    threadPanelActions: orderedSets.flatMap((set) => set.threadPanelActions),
    newThreadPanelActions: orderedSets.flatMap((set) => set.newThreadPanelActions),
    threadLists: orderedSets.flatMap((set) => set.threadLists),
    threadHeaderActions: orderedSets.flatMap((set) => set.threadHeaderActions),
    browserToolbarActions: orderedSets.flatMap((set) => set.browserToolbarActions ?? []),
    fileOpeners: orderedSets.flatMap((set) => set.fileOpeners),
    messageDirectives: orderedSets.flatMap((set) => set.messageDirectives),
    messageActions: orderedSets.flatMap((set) => set.messageActions),
    agentCardActions: orderedSets.flatMap((set) => set.agentCardActions),
    threadCardActions: orderedSets.flatMap((set) => set.threadCardActions),
    agentsBoardActions: orderedSets.flatMap((set) => set.agentsBoardActions),
    agentsBoardThreadToggles: orderedSets.flatMap((set) => set.agentsBoardThreadToggles ?? []),
    cliAgentTerminals: orderedSets.flatMap((set) => set.cliAgentTerminals ?? []),
    agentsViews: orderedSets.flatMap((set) => set.agentsViews),
    timelineRenderers: orderedSets.flatMap((set) => set.timelineRenderers),
    commandPaletteActions: orderedSets.flatMap((set) => set.commandPaletteActions),
    providerIcons: orderedSets.flatMap((set) => set.providerIcons),
    composerCustomizations: orderedSets.flatMap((set) => set.composerCustomizations),
    contentScripts: orderedSets.flatMap((set) => set.contentScripts)
  };
}

function bump(pluginId: string): number {
  const next = (generations.get(pluginId) ?? 0) + 1;
  generations.set(pluginId, next);
  return next;
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribePluginSlots(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function replacePluginSlots(pluginId: string, set: PluginRegistrationSet): void {
  sets.set(pluginId, set);
  rebuildSnapshot();
  emit();
}

export function clearPluginSlots(pluginId: string): void {
  if (!sets.delete(pluginId)) return;
  rebuildSnapshot();
  emit();
}

export function interpretPluginApp(pluginId: string, exported: unknown, pluginName?: string): PluginRegistrationSet {
  const generation = bump(pluginId);
  if (!isPluginAppDefinition(exported)) {
    const empty = emptyRegistrationSet(pluginId, generation);
    replacePluginSlots(pluginId, empty);
    return empty;
  }
  const set = collectPluginApp(pluginId, generation, exported);
  for (const action of [...set.threadPanelActions, ...set.newThreadPanelActions]) {
    action.category ??= pluginName?.trim() || pluginId;
  }
  replacePluginSlots(pluginId, set);
  return set;
}

export function getPluginRegistrationSets(): PluginRegistrationSet[] {
  return snapshot.sets;
}

export function listNavPanels(): PluginNavPanelRegistration[] {
  return snapshot.navPanels;
}

export function listSidebarNavPanels(): PluginNavPanelRegistration[] {
  return snapshot.sidebarNavPanels;
}

export function listExtensionsHubPanels(): PluginNavPanelRegistration[] {
  return snapshot.extensionsHubPanels;
}

export function listHomepageSections(): PluginHomepageSectionRegistration[] {
  return snapshot.homepageSections;
}

export function listNotificationSoundProviders(): PluginNotificationSoundProviderRegistration[] {
  return snapshot.notificationSoundProviders;
}

export function listSettingsSections(): PluginSettingsSectionRegistration[] {
  return snapshot.settingsSections;
}

export function listProjectTabs(): PluginProjectTabRegistration[] {
  return snapshot.projectTabs;
}

export function listProjectMenuActions(): PluginProjectMenuActionRegistration[] {
  return snapshot.projectMenuActions;
}

export function listCreateProjectActions(): PluginCreateProjectActionRegistration[] {
  return snapshot.createProjectActions;
}

export function projectTabView(
  tab: PluginProjectTabRegistration,
  tabs: readonly PluginProjectTabRegistration[]
): string {
  const first = tabs.find((row) => row.pluginId === tab.pluginId);
  return first?.id === tab.id ? tab.pluginId : `${tab.pluginId}:${tab.id}`;
}

export function listSidebarFooterActions(): PluginSidebarFooterActionRegistration[] {
  return snapshot.sidebarFooterActions;
}

export function listProjectStatusbarItems(): PluginProjectStatusbarItemRegistration[] {
  return snapshot.projectStatusbarItems;
}

export function listPendingInteractionSlots(): PluginPendingInteractionRegistration[] {
  return snapshot.pendingInteractions;
}

export function listThreadPanelActions(): PluginThreadPanelActionRegistration[] {
  return snapshot.threadPanelActions;
}

export function listNewThreadPanelActions(): PluginNewThreadPanelActionRegistration[] {
  return snapshot.newThreadPanelActions;
}

export function listThreadLists(): PluginThreadListRegistration[] {
  return snapshot.threadLists;
}

export function listThreadHeaderActions(): PluginThreadHeaderActionRegistration[] {
  return snapshot.threadHeaderActions;
}

export function listFileOpeners(): PluginFileOpenerRegistration[] {
  return snapshot.fileOpeners;
}

export function listMessageDirectives(): PluginMessageDirectiveRegistration[] {
  return snapshot.messageDirectives;
}

export function listMessageActions(): PluginMessageActionRegistration[] {
  return snapshot.messageActions;
}

export function listAgentCardActions(): PluginAgentCardActionRegistration[] {
  return snapshot.agentCardActions;
}

export function listThreadCardActions(): PluginThreadCardActionRegistration[] {
  return snapshot.threadCardActions;
}

export function listAgentsBoardActions(): PluginAgentsBoardActionRegistration[] {
  return snapshot.agentsBoardActions;
}

export function listAgentsBoardThreadToggles(): PluginAgentsBoardThreadToggleRegistration[] {
  return snapshot.agentsBoardThreadToggles;
}

export function listTimelineRenderers(): PluginTimelineRendererRegistration[] {
  return snapshot.timelineRenderers;
}

export function listCommandPaletteActions(): PluginCommandPaletteActionRegistration[] {
  return snapshot.commandPaletteActions;
}

export function listProviderIcons(): PluginProviderIconRegistration[] {
  return snapshot.providerIcons;
}

export function listComposerCustomizations(): ComposerCustomization[] {
  return snapshot.composerCustomizations;
}

export function listContentScripts(): PluginContentScriptRegistration[] {
  return snapshot.contentScripts;
}

/**
 * `arrangePluginNavPanels`: never-ordered panels append in registry order;
 * stored keys that are not currently registered keep their slot so a slow load
 * does not shorten the user's saved order.
 */
export function arrangePluginNavPanels(
  panels: readonly PluginNavPanelRegistration[],
  storedOrder: readonly string[],
  hiddenKeys: ReadonlySet<string>
): { visible: PluginNavPanelRegistration[]; hidden: PluginNavPanelRegistration[]; normalizedOrder: string[] } {
  const keyOf = (panel: PluginNavPanelRegistration) => `${panel.pluginId}/${panel.path ?? panel.id}`;
  const byKey = new Map(panels.map((panel) => [keyOf(panel), panel]));
  const normalizedOrder = [...storedOrder];
  for (const panel of panels) {
    const key = keyOf(panel);
    if (!normalizedOrder.includes(key)) normalizedOrder.push(key);
  }
  const visible: PluginNavPanelRegistration[] = [];
  const hidden: PluginNavPanelRegistration[] = [];
  for (const key of normalizedOrder) {
    const panel = byKey.get(key);
    if (!panel) continue;
    if (hiddenKeys.has(key)) hidden.push(panel);
    else visible.push(panel);
  }
  return { visible, hidden, normalizedOrder };
}

/** Only one component may own a PTY display. Registrations are ordered by plugin id. */
export function getCliAgentTerminal(): PluginCliAgentTerminalRegistration | undefined {
  return snapshot.cliAgentTerminals[0];
}

export function listAgentsViews(): PluginAgentsViewRegistration[] {
  return snapshot.agentsViews;
}

export function listBrowserToolbarActions(): PluginBrowserToolbarActionRegistration[] { return snapshot.browserToolbarActions; }
