import { useLayoutEffect, useRef, useState } from 'react';
import type { PluginThreadPanelProps } from '@zana-ai/zcc-plugin-sdk/app';

export type ReviewTab = 'comments' | 'history';
type Target = { tab: ReviewTab; element: HTMLDivElement };
type Bridge = { target?: Target; publish?: (value: Target | undefined) => void };

// The page and its tool are siblings, sometimes mounted in either order.
// Portal the live editor's own review controls into that host only. Tab
// params never carry source, quotes or callbacks. Detached windows and
// multiple copies of a project cannot see one another's selection.
const hosts = new WeakMap<Element, Bridge>();
function bridge(element: Element | null) {
  const host = element?.closest('.plugin-panel-host-layout');
  if (!host) return;
  if (!hosts.has(host)) hosts.set(host, {});
  return hosts.get(host)!;
}

export function useReviewTarget() {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [target, setTarget] = useState<Target>();
  useLayoutEffect(() => {
    const link = bridge(root);
    if (!link) return;
    link.publish = setTarget;
    setTarget(link.target);
    return () => { if (link.publish === setTarget) delete link.publish; };
  }, [root]);
  return { setRoot, target };
}

function ReviewOutlet({ tab, active }: { tab: ReviewTab; active?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const link = bridge(element);
    if (!element || !link || active === false) return;
    const target = { tab, element };
    link.target = target;
    link.publish?.(target);
    return () => {
      if (link.target !== target) return;
      delete link.target;
      link.publish?.(undefined);
    };
  }, [tab, active]);
  return <div className="dd-root dd-review-outlet" ref={ref} aria-label={tab === 'comments' ? 'Comments' : 'History'} />;
}

export const CommentsTool = ({ active }: PluginThreadPanelProps) => <ReviewOutlet tab="comments" active={active} />;
export const HistoryTool = ({ active }: PluginThreadPanelProps) => <ReviewOutlet tab="history" active={active} />;
