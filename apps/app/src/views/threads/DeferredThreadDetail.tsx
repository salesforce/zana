import { lazy, Suspense, type ComponentProps } from 'react';
import { DelayedStencilList } from '../../components/ui/Skeleton.js';

const Conversation = lazy(() =>
  import('./ThreadDetailView.js').then(({ ThreadDetail }) => ({ default: ThreadDetail }))
);

/** Share one chunk across the split, monitor and modal without suspending their chrome. */
export function ThreadDetail(props: ComponentProps<typeof Conversation>) {
  return (
    <Suspense fallback={<DelayedStencilList label="Loading conversation" className="zcc-stencil-padded" />}>
      <Conversation {...props} />
    </Suspense>
  );
}
