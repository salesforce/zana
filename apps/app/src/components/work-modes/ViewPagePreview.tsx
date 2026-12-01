import { useSyncExternalStore } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { listNavPanels, subscribePluginSlots } from '../../plugins/plugin-slots.js';
import { usePublishedPluginLoad } from '../../plugins/plugin-app-loader.js';
import { PluginSlotBoundary } from '../../plugins/PluginSlotBoundary.js';
import { getThreadRoutePath } from '../../lib/route-paths.js';
import { usePanelProfileBinding } from './profile-binding.js';
import { hasDesktopBridge } from '../../lib/app-surface.js';
import { openThreadViewWindow } from '../../lib/thread-view-windows.js';
import type { AuthoredViewPage } from '../../lib/view-page-authoring.js';

export function ViewPagePreview({ page, threadId, status, ready, busy, viewName, canPlace, added, basicHome, onPlace }: {
  page: AuthoredViewPage; threadId?: string; status?: string; ready: boolean; busy: boolean; viewName: string; canPlace: boolean; added: boolean; basicHome: boolean;
  onPlace(makeHome: boolean): void;
}) {
  const panels = useSyncExternalStore(subscribePluginSlots, listNavPanels, listNavPanels);
  const panel = panels.find(row => row.pluginId === page.pluginId && row.id === 'main');
  const binding = usePanelProfileBinding(page.pluginId, 'main');
  const Component = panel?.component;
  const loaded = usePublishedPluginLoad(page.pluginId, page.appUrl);
  const broken = ready && (loaded === 'failed' || (loaded === 'ready' && !Component));
  return <section className="view-page-result" aria-label={page.name + ' preview'}>
    <header><strong>{page.name}</strong>{threadId && <a href={getThreadRoutePath(threadId, page.projectId)} target="_blank" rel="noreferrer"
      onClick={event => {
        if (hasDesktopBridge()) { event.preventDefault(); void openThreadViewWindow({ threadId, projectId: page.projectId }); }
      }}>Build thread <ArrowUpRight size={13} aria-hidden="true"/></a>}</header>
    {broken ? <p role="alert">The published plugin could not open its main page. Check the build thread for details.</p>
      : ready && loaded !== 'waiting' && panel && Component ? <PluginSlotBoundary key={page.pluginId + '/' + panel.generation} pluginId={page.pluginId} generation={panel.generation}>
      <div className="view-page-preview module-panel-slot panel-body--full">
        <Component pluginId={page.pluginId} subPath="" viewProfile={binding}/>
      </div>
      <div className="view-ai-actions">
        <button type="button" className="btn small" disabled={!canPlace || added} onClick={() => onPlace(false)}>{added ? 'Added to ' : 'Add to '}{viewName}</button>
        <button type="button" className="btn small" disabled={!canPlace || basicHome} onClick={() => onPlace(true)}>{basicHome ? 'Basic home selected' : 'Make Basic home'}</button>
      </div>
    </PluginSlotBoundary> : <p role="status">{busy ? 'Starting the page builder…' : ready ? 'Waiting for the plugin panel to load.' :
      status === 'error' ? 'The build stopped. Open the build thread to see what happened.' :
      status === 'idle' ? 'No new build has been published. Open the build thread to review the result.' :
      threadId ? 'Waiting for the builder to publish the page. You can return to this editor later.' : 'The page has no published build yet.'}</p>}
  </section>;
}
