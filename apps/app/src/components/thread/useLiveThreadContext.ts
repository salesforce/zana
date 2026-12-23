import { useEffect, useState } from 'react';
import type { GitHostPullRequest, WorkspaceStatus } from '@zana-ai/zcc-domain';
import { product } from '../../lib/product-client.js';

const THREAD_CONTEXT_POLL_MS = 3_000;

export function useLiveThreadContext({
  threadId,
  environmentId,
  branchName,
  enabled = true
}: {
  threadId?: string;
  environmentId?: string | null;
  branchName?: string | null;
  enabled?: boolean;
}) {
  const [context, setContext] = useState<{
    threadId: string | undefined;
    environmentId: string;
    // Undefined means no successful live read; null is an authoritative detached/non-repo result.
    branch: string | null | undefined;
    workspaceStatus: WorkspaceStatus | null;
    pullRequest: GitHostPullRequest | null;
  } | null>(null);

  useEffect(() => {
    if (!environmentId) {
      setContext(null);
      return;
    }
    if (!enabled) return;
    // Preserve the expanded files and live branch when the same split pane resumes.
    setContext(current => current?.threadId === threadId && current?.environmentId === environmentId
      ? current
      : { threadId, environmentId, branch: undefined, workspaceStatus: null, pullRequest: null });
    let cancelled = false;
    let statusPending = false;
    let prPending = false;
    const refresh = () => {
      // Independent single-flight reads keep a slow PR from blocking branch updates
      // or accumulating requests. Shared status caching still coalesces other surfaces.
      if (!statusPending) {
        statusPending = true;
        void product.environments.status(environmentId).then((status) => {
          if (cancelled) return;
          const workspaceStatus = status.dirty ? status : null;
          setContext(current => !current || (current.branch === status.branchName && current.workspaceStatus === workspaceStatus)
            ? current : { ...current, branch: status.branchName, workspaceStatus });
        }).catch((err: unknown) => {
          // A transport failure is not a detached checkout: retain the last live branch.
          if (cancelled) return;
          console.error('Failed to fetch environment status:', err);
          setContext(current => current?.workspaceStatus ? { ...current, workspaceStatus: null } : current);
        }).finally(() => { statusPending = false; });
      }
      if (!prPending) {
        prPending = true;
        void product.environments.pullRequest(environmentId).then(({ pullRequest }) => {
          if (!cancelled) setContext(current => current && current.pullRequest !== pullRequest ? { ...current, pullRequest } : current);
        }).catch((err: unknown) => {
          if (cancelled) return;
          console.error('Failed to fetch pull request metadata:', err);
          setContext(current => current?.pullRequest ? { ...current, pullRequest: null } : current);
        }).finally(() => { prPending = false; });
      }
    };
    refresh();
    const timer = window.setInterval(refresh, THREAD_CONTEXT_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [threadId, environmentId, enabled]);

  const live = context?.threadId === threadId && context?.environmentId === environmentId ? context : null;
  const displayedBranch = live?.branch !== undefined ? live.branch : branchName;
  const pullRequest = live?.pullRequest ?? null;

  return { displayedBranch, pullRequest, workspaceStatus: live?.workspaceStatus ?? null };
}
