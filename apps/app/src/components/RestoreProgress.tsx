import { X } from 'lucide-react';
import type { OpenAtQuitSkipReason } from '@zana-ai/zcc-domain/product';
import { useData, type RestoreCardReason } from '@/store';
import { ZanaSpinner } from './fairy/ZanaSpinner.js';
import './RestoreProgress.css';

const SKIP_TEXT: Record<OpenAtQuitSkipReason, string> = {
  'no-session': 'no saved conversation',
  'permissions-broader': 'project permissions are now broader than when this agent was open',
  'needs-approval': 'this project asks for approval before launching agents',
  'folder-unavailable': 'its working folder is no longer available',
  unavailable: "couldn't be reopened"
};

/** One-line Done-card reason for an agent the restore run did not reopen. */
export function restoreReasonText(reason: RestoreCardReason | undefined): string | null {
  if (!reason) return null;
  if (reason.kind === 'failed') return reason.message;
  return SKIP_TEXT[reason.reason] ?? null;
}

export function restoreSummary(done: number, stay: number, failed: number): string {
  const parts = [`Restored ${done} ${done === 1 ? 'agent' : 'agents'}.`];
  if (stay > 0) {
    parts.push(`${stay} stay in Done (no saved conversation, over the limit of 20, or needs approval).`);
  }
  if (failed > 0) parts.push(`${failed} failed to start.`);
  return parts.join(' ');
}

/** Board banner: indeterminate while loading, N of M while running, dismissible summary when done. */
export function RestoreBanner() {
  const state = useData((s) => s.restoringAgents);
  const dismiss = useData((s) => s.dismissRestoringAgents);
  if (!state) return null;
  const { phase, total, done, failed, stay } = state;
  const finished = done + failed;
  const summary = restoreSummary(done, stay, failed);
  const tone = phase === 'done' ? (failed > 0 || stay > 0 ? 'warn' : 'ok') : 'active';
  // The only live region: announces start and end, never each increment.
  const announcement = phase === 'done' ? summary : 'Restoring agents';
  return (
    <div className={`restore-banner restore-banner--${tone}`} data-testid="restore-banner" data-phase={phase}>
      <span className="sr-only" role="status" aria-live="polite" data-testid="restore-live">{announcement}</span>
      {phase !== 'done' && <ZanaSpinner size={14} className="gus-spin" aria-hidden="true" />}
      <div className="restore-banner-body">
        {phase === 'loading' && (
          <>
            <strong>Restoring agents…</strong>
            <small>Looking up the agents that were open when you quit.</small>
            <div className="restore-bar restore-bar--indeterminate" aria-hidden="true"><i /></div>
          </>
        )}
        {phase === 'running' && (
          <>
            <strong aria-hidden="true">Restoring {Math.min(finished, total)} of {total}</strong>
            <small aria-hidden="true">Reopening on the same conversations. You can keep working; your tabs are not changed.</small>
            <div
              className="restore-bar"
              role="progressbar"
              aria-label="Restoring agents"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={Math.min(finished, total)}
            >
              <i style={{ width: `${total > 0 ? Math.round((Math.min(finished, total) / total) * 100) : 0}%` }} />
            </div>
          </>
        )}
        {phase === 'done' && (
          <>
            <strong aria-hidden="true">{summary}</strong>
            <small aria-hidden="true">Agents that were not reopened are in Done.</small>
          </>
        )}
      </div>
      {phase === 'done' && (
        <button type="button" className="btn" onClick={dismiss} aria-label="Dismiss restore summary">
          <X size={12} aria-hidden="true" /> Dismiss
        </button>
      )}
    </div>
  );
}

/** Title-bar chip (trailing `status` slot). Hidden outside loading/running. */
export function RestoreChip({ onOpen }: { onOpen: () => void }) {
  const state = useData((s) => s.restoringAgents);
  if (!state || state.phase === 'done') return null;
  const text = state.phase === 'running'
    ? `Restoring ${Math.min(state.done + state.failed, state.total)} of ${state.total}`
    : 'Restoring agents…';
  return (
    <button
      type="button"
      className="restore-chip"
      data-testid="restore-chip"
      title={`${text} — open the Agents board`}
      aria-label={`${text}. Open the Agents board.`}
      onClick={onOpen}
    >
      <ZanaSpinner size={12} className="gus-spin" aria-hidden="true" />
      <span className="restore-chip-text">{text}</span>
    </button>
  );
}
