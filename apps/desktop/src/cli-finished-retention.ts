import {
  effectiveCliFinishedRetention,
  normalizeCliFinishedRetention,
  selectExpiredFinished,
  type CliFinishedRetention
} from '@zana-ai/zcc-domain/product';

/** How often main re-evaluates age expiry of kept Done cards. */
export const FINISHED_RETENTION_SWEEP_MS = 10 * 60 * 1000;

export interface RetentionLedgerEntry {
  id: string;
  kept?: boolean;
  exitedAt?: number;
  followUpExecutionId?: string;
  request?: { projectId?: string } | null;
}

export interface FinishedRetentionDeps {
  list(): readonly RetentionLedgerEntry[];
  remove(id: string): void;
  getConfig(): { cliFinishedRetention?: CliFinishedRetention } | null | undefined;
  now?: () => number;
  /** Entries awaiting an open-at-quit relaunch (#855): never trimmed while pending. */
  isPending?: (id: string) => boolean;
}

/**
 * Retention for kept (Done) CLI cards in the restore ledger. Main is authoritative: apply and preview share one
 * candidate set and one pure selector, so the confirmation count equals what is removed (Rule 1).
 */
export function createFinishedRetention(deps: FinishedRetentionDeps) {
  const now = deps.now ?? Date.now;

  function select(policy: CliFinishedRetention, projectId?: string): string[] {
    const cards = deps.list()
      .filter((entry) => entry.kept === true && entry.exitedAt != null && !entry.followUpExecutionId && !deps.isPending?.(entry.id)
        && entry.request?.projectId != null && (projectId === undefined || entry.request.projectId === projectId))
      .map((entry) => ({ id: entry.id, projectId: entry.request!.projectId!, finishedAt: entry.exitedAt! }));
    return selectExpiredFinished(cards, policy, now());
  }

  function apply(projectId?: string): number {
    const ids = select(effectiveCliFinishedRetention(deps.getConfig()), projectId);
    for (const id of ids) {
      try { deps.remove(id); } catch { /* a failed write is retried by the next sweep */ }
    }
    return ids.length;
  }

  return {
    /** Drops expired kept entries of one Project. */
    trim: (projectId: string): number => apply(projectId),
    /** Drops expired kept entries of every Project (sweep, startup, config change). */
    trimAll: (): number => apply(),
    /** Count a proposed policy would remove now; the input is untrusted and normalized here. */
    preview(policy: unknown): number {
      const normalized = normalizeCliFinishedRetention(policy);
      return normalized ? select(normalized).length : 0;
    }
  };
}
