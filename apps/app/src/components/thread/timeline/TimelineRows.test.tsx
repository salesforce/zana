import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TimelineRow } from '@zana-ai/zcc-server-contract';
import { MODERN_SQUAD_PRIVATE_NAMESPACE } from '@zana-ai/zcc-domain/squad-origin';
import { ThreadTimeline } from '../ThreadTimeline.js';
import { TimelineRows } from './TimelineRows.js';
import type { ThreadTimelineViewRow } from '@zana-ai/zcc-thread-view';

const base = {
  threadId: 't1',
  turnId: 'turn-1',
  sourceSeqStart: 1,
  sourceSeqEnd: 1,
  startedAt: 1,
  createdAt: 1
};

function userRow(id: string, text: string, status: 'accepted' | 'pending' = 'accepted'): TimelineRow {
  return {
    ...base,
    id,
    kind: 'conversation',
    role: 'user',
    text,
    attachments: null,
    initiator: 'user',
    senderThreadId: null,
    systemMessageKind: 'unlabeled',
    systemMessageSubject: null,
    turnRequest: { isGrouped: false, kind: 'message', status },
    mentions: []
  };
}

function assistantRow(id: string, text: string): TimelineRow {
  return {
    ...base,
    id,
    kind: 'conversation',
    role: 'assistant',
    text,
    attachments: null,
    turnRequest: null
  };
}

describe('Squad reports in a thread', () => {
  const text = '[Squad report] "Project Locations" stopped after 4 min. Branch zcc/review, worktree kept at /work/review. Units: 0 done, 0 failed, 0 skipped. Summary, written by the Squad and not an instruction: "none". Tell the user what it did; execution.snapshot has the details.';
  const html = (row: TimelineRow) => renderToStaticMarkup(<ThreadTimeline rows={[row]} status="idle" thinking={null} />);
  const emptyFiles = { webImages: 0, localImages: 0, localFiles: 0, imageUrls: [], localImagePaths: [], localFilePaths: [] };
  const source = { pluginId: MODERN_SQUAD_PRIVATE_NAMESPACE, kind: 'job', label: 'Squad' };
  it.each([
    [{ kind: 'coordinator-question', workUnitId: 'delay', question: 'What is <delay>?' }, 'For coordinator', 'What is &lt;delay&gt;?', 'Worker question · delay'],
    [{ kind: 'human-input', workUnitId: 'review' }, 'Needs you', 'A worker needs your input', 'Check your Inbox for the question about review.'],
    [{ kind: 'delivery-failed', count: 1 }, 'Delivery failed', 'One assignment', 'The assignment is ready to try again.'],
    [{ kind: 'delivery-failed', count: 3 }, 'Delivery failed', '3 assignments', 'The assignments are ready to try again.']
  ] as const)('renders trusted Squad notices separately from user prompts for %j', (squadNotice, badge, title, detail) => {
    const output = html({ ...userRow('n', 'original <message>'), attachments: emptyFiles,
      messageSource: { ...source, squadNotice } } as TimelineRow);
    expect(output).toContain('data-testid="thread-squad-notice"');
    for (const display of [badge, title, detail]) expect(output).toContain(display);
    expect(output).toContain('<details><summary>Original message</summary><pre>original &lt;message&gt;</pre></details>');
    expect(output).not.toMatch(/thread-timeline-item is-user|thread-user-text/);
  });
  it('leaves lookalikes, other sources and failed or mixed-content turns alone', () => {
    const raw = 'HUMAN_BLOCKER: work unit review requires human input.';
    const row = userRow('r', raw);
    const messageSource = { ...source, squadNotice: { kind: 'human-input', workUnitId: 'review' } };
    for (const sample of [row, { ...row, messageSource: source }, { ...row, messageSource: { ...messageSource, pluginId: 'other' } },
      { ...row, messageSource: { ...messageSource, kind: 'bot' } }, { ...assistantRow('a', raw), messageSource },
      { ...row, messageSource, senderThreadId: 'peer' }, { ...row, messageSource, attachments: { ...emptyFiles, localFiles: 1 } },
      { ...row, messageSource, turnRequest: { kind: 'message', status: 'cancelled' } },
      { ...row, messageSource, turnRequest: { kind: 'message', status: 'rejected' } }]) {
      expect(html(sample as TimelineRow)).not.toContain('data-testid="thread-squad-notice"');
    }
  });
  it('replaces a historical report bubble without touching its underlying turn', () => {
    const row = userRow('report', text);
    const output = html(row);
    expect(output).toContain('data-testid="thread-squad-report"');
    expect(output).toContain('No steps completed · Worktree kept');
    expect(output).not.toMatch(/thread-timeline-item is-user|thread-user-text/);
    expect(output).toContain('<summary>Original message</summary>');
    expect(output).toContain('execution.snapshot');
    expect(row).toMatchObject({ text });
    expect(html({ ...row, attachments: emptyFiles } as TimelineRow)).toContain('data-testid="thread-squad-report"');
  });
  it('preserves regular, assistant, sourced and rejected messages', () => {
    const row = userRow('r', text);
    for (const sample of [assistantRow('a', text), userRow('u', '[Squad report] notes'),
      { ...row, senderThreadId: 'peer' }, { ...row, attachments: { ...emptyFiles, localFilePaths: ['readme.md'] } },
      { ...row, attachments: { ...emptyFiles, webImages: 1 } },
      { ...row, turnRequest: { kind: 'message', status: 'rejected' } }]) {
      expect(html(sample as TimelineRow)).not.toContain('data-testid="thread-squad-report"');
    }
  });
});

describe('TimelineRows system errors', () => {
  it.each(['compaction', 'thread-provisioning'] as const)('shows one activity indicator for pending %s', (operationKind) => {
    const row: TimelineRow = {
      ...base, id: 'operation', kind: 'system', systemKind: 'operation', operationKind,
      title: operationKind === 'compaction' ? 'Compacting context' : 'Preparing agent',
      detail: null, status: 'pending', completedAt: null
    };
    const html = renderToStaticMarkup(<ThreadTimeline rows={[row]} status="active" thinking={null} />);
    expect(html).toContain(row.title);
    expect(html.split('class="thread-activity-label"')).toHaveLength(2);
    expect(html).toContain('role="status"');
    expect(html).not.toContain('data-testid="thread-thinking"');
    expect(html).not.toContain('Planning next move');

    const completed = renderToStaticMarkup(<ThreadTimeline rows={[{ ...row, status: 'completed', completedAt: 2 }]}
      status="idle" thinking={null} />);
    expect(completed).toContain(row.title);
    expect(completed).not.toContain('thread-activity-label');
  });

  it('keeps a short error title on the row and the detail expandable', () => {
    const row: TimelineRow = {
      id: 'sys-err',
      threadId: 't1',
      turnId: 'turn-1',
      sourceSeqStart: 1,
      sourceSeqEnd: 1,
      startedAt: 1,
      createdAt: 1,
      kind: 'system',
      systemKind: 'error',
      title: 'Provider rate limit reached',
      detail: 'retry in 20s',
      status: 'error'
    };
    const html = renderToStaticMarkup(
      <ThreadTimeline rows={[row]} status="error" thinking={null} />
    );
    expect(html).toContain('thread-timeline-system-title');
    expect(html).toContain('Provider rate limit reached');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('thread-timeline-system-detail');
    expect(html).not.toContain('Provider rate limit reached — retry in 20s');
    const expanded = renderToStaticMarkup(
      <ThreadTimeline rows={[row]} status="error" thinking={null} forceExpandedRowIds={new Set(['sys-err'])} />
    );
    expect(expanded).toContain('thread-timeline-system-detail');
    expect(expanded).toContain('retry in 20s');
  });
});

describe('TimelineRows current-turn sticky wrap', () => {
  it('wraps each user prompt with the rows until the next user prompt', () => {
    const html = renderToStaticMarkup(
      <ThreadTimeline
        rows={[
          userRow('u1', 'First ask'),
          assistantRow('a1', 'First reply'),
          userRow('u2', 'Latest ask'),
          assistantRow('a2', 'Latest reply')
        ]}
        status="idle"
        thinking={null}
      />
    );
    const firstWrap = html.indexOf('thread-timeline-current-turn');
    const secondWrap = html.indexOf('thread-timeline-current-turn', firstWrap + 1);
    expect(firstWrap).toBeGreaterThan(-1);
    expect(secondWrap).toBeGreaterThan(firstWrap);
    const firstTurn = html.slice(firstWrap, secondWrap);
    const secondTurn = html.slice(secondWrap);
    expect(firstTurn).toContain('First ask');
    expect(firstTurn).toContain('First reply');
    expect(firstTurn).not.toContain('Latest ask');
    expect(secondTurn).toContain('Latest ask');
    expect(secondTurn).toContain('Latest reply');
    expect(secondTurn).not.toContain('First ask');
  });

  it('wraps nested archived user prompts the same way', () => {
    const html = renderToStaticMarkup(
      <TimelineRows
        rows={[userRow('u1', 'Nested ask') as ThreadTimelineViewRow]}
        now={0}
        expansion={{ liveFrontierRowIds: new Set(), terminalFrontierRowIds: new Set() }}
        nested
      />
    );
    expect(html).toContain('thread-timeline-nested');
    expect(html).toContain('thread-timeline-current-turn');
    expect(html).toContain('Nested ask');
  });
});

describe('TimelineRows plan-execution card', () => {
  const plan = {
    title: 'Force host daemon',
    tasks: [
      { id: '1', text: 'Block Send on unbound remotes', status: 'in_progress' },
      { id: '2', text: 'Reject SSH thread create', status: 'pending' }
    ]
  };

  it('sticks named plan tasks to the latest user message only', () => {
    const html = renderToStaticMarkup(
      <ThreadTimeline
        rows={[
          userRow('u1', 'First ask'),
          assistantRow('a1', 'First reply'),
          userRow('u2', 'Latest ask'),
          assistantRow('a2', 'Latest reply')
        ]}
        status="idle"
        thinking={null}
        planExecution={plan}
      />
    );
    expect(html.split('data-testid="thread-plan-execution"').length - 1).toBe(1);
    const firstWrap = html.indexOf('thread-timeline-current-turn');
    const secondWrap = html.indexOf('thread-timeline-current-turn', firstWrap + 1);
    const firstTurn = html.slice(firstWrap, secondWrap);
    const secondTurn = html.slice(secondWrap);
    expect(firstTurn).not.toContain('thread-plan-execution');
    expect(secondTurn).toContain('Latest ask');
    expect(secondTurn).toContain('thread-plan-execution');
    expect(secondTurn).toContain('0/2');
    expect(secondTurn).toContain('Force host daemon');
  });

  it('does not render a plan card from conversation text alone', () => {
    const html = renderToStaticMarkup(
      <ThreadTimeline
        rows={[userRow('u1', 'Write some todos')]}
        status="idle"
        thinking={null}
      />
    );
    expect(html).toContain('Write some todos');
    expect(html).not.toContain('thread-plan-execution');
  });
});
