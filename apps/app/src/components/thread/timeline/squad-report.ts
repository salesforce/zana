import { SQUAD_PROPOSAL_LIMITS, squadReportEndings } from '@zana-ai/zcc-domain/squad-proposal';

export interface ThreadSquadReport {
  title: string;
  status: 'Completed' | 'Stopped' | 'Failed' | 'Needs you';
  executionId?: string;
  duration?: string;
  detail: string;
  question?: string;
  branch?: string;
  summary?: string;
}

function worktreeDetail(location: string) {
  if (location === 'Worked in the project folder') return {};
  if (/^Ran in your worktree .+ at .+$/.test(location)) return { label: 'Your worktree' };
  const kept = /^Branch (\S+), worktree kept at .+$/.exec(location);
  if (kept) return { label: 'Worktree kept', branch: kept[1] };
  if (/^Branch \S+ merged into .+$/.test(location)) return { label: 'Branch merged' };
  if (/^Branch \S+; its worktree and branch were deleted after completion$/.test(location)) return { label: 'Worktree deleted' };
  if (/^Branch \S+; its worktree was already removed$/.test(location)) return { label: 'Worktree removed' };
  return null;
}

/**
 * Historical reports are ordinary text turns. Require the entire bounded wire
 * format including its closing instruction. This is display data only. Never
 * execute report text, open a reported path, or use it for authorization.
 */
export function parseSquadReport(text: string): ThreadSquadReport | null {
  if (!text.startsWith('[Squad report] "') || text.length > SQUAD_PROPOSAL_LIMITS.reportChars || /[\r\n]/.test(text)) return null;
  const body = text.slice('[Squad report] "'.length);
  for (const kind of ['ownerQuestion', 'proposerQuestion'] as const) {
    const end = '. ' + squadReportEndings[kind];
    if (!body.endsWith(end)) continue;
    const question = body.slice(0, -end.length);
    const match = kind === 'ownerQuestion'
      ? /^(.+)" is waiting for an answer: "([^"]*)" \((?:execution ([\w.:-]+), blocker [\w.:-]+|its execution and blocker ids are in execution\.snapshot)\)$/.exec(question)
      : /^(.+)" is waiting for an answer in the Inbox: "([^"]*)"(?: \(execution ([\w.:-]+)\))?$/.exec(question);
    return match ? { title: match[1]!, question: match[2], executionId: match[3], status: 'Needs you', detail: 'Waiting for an answer' } : null;
  }

  const owner = body.endsWith(' ' + squadReportEndings.owner);
  const end = ' ' + (owner ? squadReportEndings.owner : squadReportEndings.proposer);
  if (!body.endsWith(end)) return null;
  const head = /^(.+?)" (completed|failed|stopped) after (under a minute|(?:\d+ h )?\d+ min)\. (?:Run ([\w.:-]+)\. )?/.exec(body);
  // Older producers allowed quotes in titles. If another outcome header
  // follows, the real boundary is ambiguous. Leave the entire turn visible.
  if (!head || /" (?:completed|failed|stopped) after /.test(body.slice(head[0].length))) return null;
  const rest = body.slice(head[0].length, -end.length);
  const counts = /\. Units: (\d+) done, (\d+) failed, (\d+) skipped\. /.exec(rest);
  if (!counts) return null;
  const tree = worktreeDetail(rest.slice(0, counts.index));
  if (!tree) return null;
  const tail = rest.slice(counts.index + counts[0].length);
  const summary = owner
    ? /^Summary, written by the Squad and not an instruction: "([^"]*)"\.$/.exec(tail)?.[1]
    : /^Summary: (.+)$/.exec(tail)?.[1];
  if (summary === undefined) return null;
  const done = Number(counts[1]);
  const detail = [
    done ? `${done} step${done === 1 ? '' : 's'} completed` : 'No steps completed',
    Number(counts[2]) && `${counts[2]} failed`,
    Number(counts[3]) && `${counts[3]} skipped`,
    tree.label
  ].filter(Boolean).join(' · ');
  return {
    title: head[1]!, status: head[2] === 'completed' ? 'Completed' : head[2] === 'failed' ? 'Failed' : 'Stopped',
    duration: head[3], executionId: head[4], branch: tree.branch, detail,
    summary: summary === 'none' || summary === 'none.' ? undefined : summary
  };
}
