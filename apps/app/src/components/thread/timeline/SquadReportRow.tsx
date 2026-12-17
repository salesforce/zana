import { Bot, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { hasDesktopBridge } from '../../../lib/app-surface.js';
import { setPendingSquadDetailsTarget } from '../../../lib/squad-details-target.js';
import { useUi } from '../../../store.js';
import type { ThreadSquadReport } from './squad-report.js';

export function SquadReportRow({ id, projectId, report, original }: {
  id: string;
  projectId?: string | null;
  report: ThreadSquadReport;
  original: string;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const open = async () => {
    if (!projectId || loading) return;
    let executionId = report.executionId;
    if (!executionId) {
      // Legacy reports have no id. Never guess from a title alone, or scan
      // the entire history on every thread render.
      setLoading(true);
      setError('');
      try {
        const page = await window.cc.executionBoard.listProject(projectId);
        if (!active.current) return;
        const matches = page.executions.filter(run => run.projectId === projectId && run.retainedWorktree?.branch === report.branch
          && run.jobTitle.replace(/@/g, '＠').replace(/\s+/g, ' ').trim() === report.title);
        if (matches.length !== 1) {
          setError('Couldn’t identify this older run in recent Squads.');
          return;
        }
        executionId = matches[0]!.executionId;
      } catch {
        if (active.current) setError('Couldn’t load run details. Try again.');
        return;
      } finally {
        if (active.current) setLoading(false);
      }
    }
    setPendingSquadDetailsTarget({ projectId, executionId });
    useUi.getState().setNav('agents');
  };

  return (
    <article className="thread-timeline-row thread-squad-report" data-row-id={id} data-testid="thread-squad-report" aria-label="Squad report">
      <span className="thread-squad-icon"><Bot size={17} aria-hidden="true" /></span>
      <div className="thread-squad-body">
        <div className="thread-squad-meta">
          Squad report <span className="thread-squad-state" data-state={report.status}>{report.status}</span>
          {report.duration && <span>{report.duration}</span>}
        </div>
        <strong data-thread-search-content="">{report.title}</strong>
        <div className="thread-squad-detail" data-thread-search-content="">{report.question || report.detail}</div>
        {report.summary && <details><summary>Summary</summary><div data-thread-search-content="">{report.summary}</div></details>}
        <details><summary>Original message</summary><pre>{original}</pre></details>
        {projectId && (report.executionId || report.branch) && hasDesktopBridge() && window.cc.executionBoard &&
          <button className="thread-squad-link" type="button" onClick={() => void open()} disabled={loading}>
            {loading ? 'Finding run…' : 'View run details'} <ChevronRight size={14} aria-hidden="true" />
          </button>}
        <div role="status">{error}</div>
      </div>
    </article>
  );
}
