import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { PluginSlotBoundary } from '../plugins/PluginSlotBoundary.js';
import { listNavPanels, subscribePluginSlots } from '../plugins/plugin-slots.js';
import { useData, useInboxScopeProjectId, useUi } from '../store.js';
import { FavoriteAgentsDrawer } from './FavoriteAgentsDrawer.js';
import { NotificationsDrawer } from './NotificationsDrawer.js';
import { QuickAccessPanel, QuickAccessPanelContent } from './QuickAccessPanel.js';

function ActivityContribution({ panel, projectId, countKey, onCountChange, onNavigate }: {
  panel: PluginNavPanelRegistration;
  projectId: string | null;
  countKey: string;
  onCountChange(key: string, count: number): void;
  onNavigate(): void;
}) {
  const reportCount = useCallback((count: number) => onCountChange(countKey, count), [onCountChange, countKey]);
  useEffect(() => () => reportCount(0), [reportCount]);
  const Section = panel.experimental_activityPanel!;
  return <PluginSlotBoundary pluginId={panel.pluginId} generation={panel.generation}>
    <Section projectId={projectId} onNavigate={onNavigate} onWorkingCountChange={reportCount} />
  </PluginSlotBoundary>;
}

export function QuickAccessDrawers() {
  const favoritesOpen = useUi(s => s.favoritesDrawerOpen);
  const notificationsOpen = useUi(s => s.notificationsDrawerOpen);
  return favoritesOpen || notificationsOpen ? <OpenQuickAccess favoritesOpen={favoritesOpen} /> : null;
}

function OpenQuickAccess({ favoritesOpen }: { favoritesOpen: boolean }) {
  const notificationTab = useUi(s => s.notificationsDrawerTab);
  const setNotificationsOpen = useUi(s => s.setNotificationsDrawerOpen);
  const projectId = useInboxScopeProjectId();
  const projectName = useData(s => s.projects.find(p => p.id === projectId)?.name);
  const panels = useSyncExternalStore(subscribePluginSlots, listNavPanels, listNavPanels);
  const sources = panels.filter(panel => panel.experimental_activityPanel);
  const hasActivity = sources.length > 0;
  const kind = favoritesOpen ? 'favorites' : hasActivity ? notificationTab : 'notifications';
  const [counts, setCounts] = useState<Record<string, number>>({});
  const contributions = sources.map(panel => ({
    panel,
    key: JSON.stringify([panel.pluginId, panel.id, panel.generation, projectId])
  }));
  const workingCount = contributions.reduce((total, { key }) => total + (counts[key] ?? 0), 0);

  const setCount = useCallback((key: string, count: number) => setCounts(current => {
    if ((current[key] ?? 0) === count) return current;
    const next = { ...current };
    if (count > 0) next[key] = count;
    else delete next[key];
    return next;
  }), []);
  const closeActivity = useCallback(() => setNotificationsOpen(false), [setNotificationsOpen]);

  return <QuickAccessPanel kind={kind} hasActivity={hasActivity} workingCount={workingCount}>
    {kind === 'notifications' && <NotificationsDrawer />}
    {kind === 'favorites' && <FavoriteAgentsDrawer />}
    {hasActivity && <div className="quick-access-view" hidden={kind !== 'activity'}>
      <QuickAccessPanelContent summary={projectId ? projectName ?? 'This project' : 'All projects'}>
        {contributions.map(({ panel, key }) => (
          <ActivityContribution key={key} countKey={key} panel={panel} projectId={projectId}
            onCountChange={setCount} onNavigate={closeActivity} />
        ))}
      </QuickAccessPanelContent>
    </div>}
  </QuickAccessPanel>;
}
