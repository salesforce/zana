import { lazy, Suspense, type ComponentType } from 'react';
import { DelayedStencilList } from '../components/ui/Skeleton.js';

// Keep the navigation rail and all other open surfaces mounted during a route
// change. The fallback occupies the same grid columns as the requested page.
function deferredDestination(label: string, panelClass: string, load: () => Promise<{ default: ComponentType }>) {
  const Page = lazy(load);
  return function Destination() {
    return (
      <Suspense fallback={
        <section className={`settings-panel ${panelClass}`} aria-label={label} aria-busy="true">
          <div className="settings-inner"><DelayedStencilList label={`Loading ${label}`} /></div>
        </section>
      }>
        <Page />
      </Suspense>
    );
  };
}

export const ExtensionsView = deferredDestination('Plugins', 'extensions-panel', () =>
  import('./extensions/ExtensionsView.js').then(m => ({ default: m.ExtensionsView }))
);
export const FollowUpsView = deferredDestination('Follow-ups', 'scheduler-panel followups-panel', () =>
  import('./follow-ups/FollowUpsView.js').then(m => ({ default: m.FollowUpsView }))
);
export const GoalsPanel = deferredDestination('Goals', 'scheduler-panel', () =>
  import('./project/GoalsPanel.js').then(m => ({ default: m.GoalsPanel }))
);
