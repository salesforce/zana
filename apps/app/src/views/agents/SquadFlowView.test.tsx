/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { choosePicklistValue, openPicklist } from '../../../../../scripts/testing/picklist.js';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import type { ExecutionBoardProjection, SquadFlowGraph, SquadFlowNode } from '@zana-ai/zcc-domain/product';

// The view pulls in the live store + canvas-pan hook + router at import; stub them
// so the pure `nodeActivity` export and the `SquadGraph` render can be tested
// without a running app or a Router provider.
const stores = vi.hoisted(() => ({
  data: {
    terminals: {} as Record<string, unknown[]>,
    projects: [] as Array<{ id: string; name: string; color?: string }>,
    includeScheduledAgentsInAgentView: true,
    flowAllOrganization: 'merged',
    dismissTerminals: vi.fn()
  },
  mesh: { agents: [] as unknown[], messages: [] as unknown[] },
  status: { byId: {} as Record<string, string>, since: {} as Record<string, number> },
  subagents: { byId: {} as Record<string, number> },
  children: { byId: {} as Record<string, unknown[]> },
  threads: [] as unknown[]
}));
vi.mock('@/store', () => ({
  useData: Object.assign((selector: (state: typeof stores.data) => unknown) => selector(stores.data), {
    getState: () => stores.data
  }),
  useAgentMesh: (selector: (state: typeof stores.mesh) => unknown) => selector(stores.mesh),
  useAgentStatus: (selector: (state: typeof stores.status) => unknown) => selector(stores.status),
  useSubagents: (selector: (state: typeof stores.subagents) => unknown) => selector(stores.subagents),
  useSubagentChildren: (selector: (state: typeof stores.children) => unknown) => selector(stores.children),
  agentViewTerminals: (sessions: unknown[] | undefined) => sessions ?? [],
  usePersonas: (selector: (state: { personas: unknown[] }) => unknown) => selector({ personas: [] })
}));
vi.mock('@/thread-store', () => ({
  useThreads: (selector: (state: { threads: unknown[] }) => unknown) => selector({ threads: stores.threads })
}));
vi.mock('@/hooks/useCanvasPan', () => ({ useCanvasPan: () => ({ isPanning: false, canvasPanProps: {} }) }));
const mobile = vi.hoisted(() => ({ compact: false, inspectAgent: vi.fn(), inspectThread: vi.fn() }));
vi.mock('@/hooks/useCompactLayout', () => ({ useCompactLayout: () => mobile.compact }));
vi.mock('@/lib/inspect-session', () => ({
  inspectAgentSession: mobile.inspectAgent,
  inspectThread: mobile.inspectThread
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  stores.data.flowAllOrganization = 'merged';
  stores.data.dismissTerminals.mockReset();
  mobile.compact = false;
  mobile.inspectAgent.mockClear();
  mobile.inspectThread.mockClear();
  stores.data.terminals = {};
  stores.data.projects = [];
  stores.mesh.agents = [];
  stores.mesh.messages = [];
  stores.status.byId = {};
  stores.status.since = {};
  stores.threads = [];
});
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));

import { nodeActivity, squadChipLabel, SquadFlowView, SquadGraph, squadHeaderLabel, STREAMING_FRESH_MS } from './SquadFlowView';
import { readSourceText } from '../../__tests__/helpers/source-text.js';
import { SOLO_GROUP_ICON, SOLO_GROUP_LABEL, type FlowGraph } from '@/lib/squadFlow';
import { BLOCKER_H, NODE_H, nodeHeight } from './squadFlowLayout';

// happy-dom rewrites import.meta.url to a non-file scheme, so resolve source
// files from the repo root (vitest cwd) instead of a relative file URL.
const view = readSourceText(join(process.cwd(), 'apps/app/src/views/agents/SquadFlowView.tsx'));
const css = readSourceText(join(process.cwd(), 'apps/app/src/styles/global.css'));
const layoutSource = readSourceText(join(process.cwd(), 'apps/app/src/views/agents/squadFlowLayout.ts'));

function flowNode(over: Partial<SquadFlowNode>): SquadFlowNode {
  const sessionId = over.sessionId ?? 's';
  return {
    sessionId,
    inspectionTarget: over.inspectionTarget ?? { type: 'terminal', id: sessionId },
    label: 's', state: 'idle', liveSubagents: 0, exited: false, isOrchestrator: false, ...over
  };
}

describe('nodeActivity', () => {
  const now = 1_000_000;

  it('marks a claim with FRESH output progress as working AND streaming (and not "claimed")', () => {
    const node = flowNode({ state: 'working', claim: { claimedAt: 100, progressAt: now - 1_000, leaseExpiresAt: now + 60_000 } });
    expect(nodeActivity(node, now)).toEqual({ working: true, streaming: true, claimed: false });
  });

  it('a live LEASE but STALE progress on an idle dot is CLAIMED, not working — the stuck-worker fix', () => {
    // The agent-state renewal keeps leaseExpiresAt in the future for a silent worker.
    // Under the old rule a bare live lease read as "working" and drew a phantom self-arc;
    // now it must fall through to `claimed` (static chip, no motion).
    const node = flowNode({ claim: { claimedAt: 100, progressAt: now - STREAMING_FRESH_MS - 1, leaseExpiresAt: now + 60_000 } });
    expect(nodeActivity(node, now)).toEqual({ working: false, streaming: false, claimed: true });
  });

  it('a live lease with NO progressAt on an idle dot is CLAIMED, not working', () => {
    const node = flowNode({ claim: { claimedAt: 100, leaseExpiresAt: now + 60_000 } });
    expect(nodeActivity(node, now)).toEqual({ working: false, streaming: false, claimed: true });
  });

  it('a detached (board-synthesized, state:unknown) node with a stale claim is CLAIMED, never working', () => {
    const node = flowNode({ detached: true, state: 'unknown', claim: { claimedAt: 100, leaseExpiresAt: now + 60_000 } });
    expect(nodeActivity(node, now)).toEqual({ working: false, streaming: false, claimed: true });
  });

  it('a detached node WITH fresh progress streams (real output overrides the unknown dot)', () => {
    const node = flowNode({ detached: true, state: 'unknown', claim: { claimedAt: 100, progressAt: now - 500, leaseExpiresAt: now + 60_000 } });
    expect(nodeActivity(node, now)).toEqual({ working: true, streaming: true, claimed: false });
  });

  it('a working agent-state with no claim is working, not streaming, not claimed (self-arc, no live badge)', () => {
    expect(nodeActivity(flowNode({ state: 'working' }), now)).toEqual({ working: true, streaming: false, claimed: false });
  });

  it('an idle node with no claim is none of the three', () => {
    expect(nodeActivity(flowNode({ state: 'idle' }), now)).toEqual({ working: false, streaming: false, claimed: false });
  });

  it('an exited node is never working/streaming/claimed even with a fresh claim', () => {
    const node = flowNode({ exited: true, state: 'working', claim: { progressAt: now, leaseExpiresAt: now + 9_999 } });
    expect(nodeActivity(node, now)).toEqual({ working: false, streaming: false, claimed: false });
  });
});

describe('SquadGraph activity rendering (real DOM)', () => {
  afterEach(cleanup);

  const now = 5_000_000;

  // One graph exercising every tier at once. Bypasses buildSquadFlow so the test
  // owns each node's exact liveness inputs.
  function fourTierGraph(): SquadFlowGraph {
    const nodes: SquadFlowNode[] = [
      // fresh output → streaming (+working)
      flowNode({ sessionId: 'n-stream', label: 'stream', state: 'working', claim: { claimedAt: 1, progressAt: now - 2_000, leaseExpiresAt: now + 60_000 } }),
      // mesh 'working' but no fresh claim output → working only
      flowNode({ sessionId: 'n-work', label: 'work', state: 'working' }),
      // live lease, stale progress, idle dot → claimed (no motion)
      flowNode({ sessionId: 'n-claim', label: 'claim', state: 'idle', claim: { claimedAt: 1, progressAt: now - STREAMING_FRESH_MS - 1, leaseExpiresAt: now + 60_000 } }),
      // nothing → quiet
      flowNode({ sessionId: 'n-idle', label: 'idle', state: 'idle' })
    ];
    return {
      projectId: 'p1',
      nodes,
      edges: [],
      summary: { total: 4, working: 2, blocked: 0, idle: 2, exited: 0 },
      builtAt: now
    };
  }

  it('draws a self-arc ONLY for the two working nodes — never for a stranded claim or an idle node', () => {
    const { container } = render(<SquadGraph graph={fourTierGraph()} />);
    // The stuck-worker bug was a phantom self-arc on a bare claim; assert exactly two arcs.
    expect(container.querySelectorAll('.squad-flow-self-loop')).toHaveLength(2);
  });

  it('dims the self-arc for the mesh-working (no fresh output) node and leaves the streaming arc bright', () => {
    const { container } = render(<SquadGraph graph={fourTierGraph()} />);
    // Exactly one arc carries the dimmed --working variant (n-work); the streaming arc (n-stream) does not.
    expect(container.querySelectorAll('.squad-flow-self-loop--working')).toHaveLength(1);
  });

  it('shows the blue "live" badge only for the streaming node', () => {
    const { container } = render(<SquadGraph graph={fourTierGraph()} />);
    const live = container.querySelectorAll('.squad-flow-live');
    expect(live).toHaveLength(1);
    expect(live[0].textContent).toBe('live');
  });

  it('shows the neutral "no output" chip only for the stranded-claim node, full explanation in its title', () => {
    const { container } = render(<SquadGraph graph={fourTierGraph()} />);
    const chips = container.querySelectorAll<HTMLElement>('.squad-flow-claimed');
    expect(chips).toHaveLength(1);
    expect(chips[0].textContent).toBe('no output');
    expect(chips[0].title).toContain('no recent output');
  });

  it('applies the tier border classes: --streaming (1), --working (2, incl. the streaming node), --claimed (1)', () => {
    const { container } = render(<SquadGraph graph={fourTierGraph()} />);
    expect(container.querySelectorAll('.squad-flow-node--streaming')).toHaveLength(1);
    expect(container.querySelectorAll('.squad-flow-node--working')).toHaveLength(2);
    expect(container.querySelectorAll('.squad-flow-node--claimed')).toHaveLength(1);
  });

  it('labels the stranded-claim node with the "claimed" verb, not "working"', () => {
    const { container } = render(<SquadGraph graph={fourTierGraph()} />);
    const verbs = [...container.querySelectorAll('.squad-flow-state-text')].map((el) => el.textContent ?? '');
    // The claimed node must NOT read "working" (it is not confirmed working).
    expect(verbs.some((v) => v.startsWith('claimed'))).toBe(true);
    // Exactly the two genuinely-working nodes say "working".
    expect(verbs.filter((v) => v.startsWith('working'))).toHaveLength(2);
  });

  it('a quiescent (all-exited) squad renders no self-arc and no live badge', () => {
    const graph = fourTierGraph();
    const exited = graph.nodes.map((n) => ({ ...n, exited: true }));
    const quiescent: SquadFlowGraph = { ...graph, nodes: exited, summary: { total: 4, working: 0, blocked: 0, idle: 0, exited: 4 } };
    const { container } = render(<SquadGraph graph={quiescent} />);
    expect(container.querySelectorAll('.squad-flow-self-loop')).toHaveLength(0);
    expect(container.querySelectorAll('.squad-flow-live')).toHaveLength(0);
  });
});

describe('SquadGraph blocker chip audience', () => {
  afterEach(cleanup);

  const now = 5_000_000;

  function blockerGraph(job: SquadFlowNode['job']): SquadFlowGraph {
    const nodes: SquadFlowNode[] = [flowNode({ sessionId: 'n-blocked', label: 'blocked', state: 'blocked', job })];
    return { projectId: 'p1', nodes, edges: [], summary: { total: 1, working: 0, blocked: 1, idle: 0, exited: 0 }, builtAt: now };
  }

  it('a human-audience blocker renders "Needs you" and not "Coordinator deciding"', () => {
    const { container } = render(
      <SquadGraph graph={blockerGraph({ executionId: 'e1', needsAttention: true, blockerQuestion: 'Which env?', blockerAudience: 'human' })} />
    );
    const needsYou = container.querySelectorAll('.squad-flow-node-blocker');
    expect(needsYou).toHaveLength(1);
    expect(needsYou[0].textContent).toContain('Needs you · Which env?');
    expect(container.querySelectorAll('.squad-flow-node-coord')).toHaveLength(0);
  });

  it('a coordinator-audience blocker renders "Coordinator deciding" and not "Needs you"', () => {
    const { container } = render(
      <SquadGraph graph={blockerGraph({ executionId: 'e1', needsAttention: false, blockerQuestion: 'Retry the failed unit?', blockerAudience: 'coordinator' })} />
    );
    const coord = container.querySelectorAll('.squad-flow-node-coord');
    expect(coord).toHaveLength(1);
    expect(coord[0].textContent).toContain('Coordinator deciding · Retry the failed unit?');
    expect(container.querySelectorAll('.squad-flow-node-blocker')).toHaveLength(0);
  });
});

describe('squad group labels (chip + header)', () => {
  afterEach(cleanup);

  function labelGraph(over: Partial<FlowGraph> = {}, nodes: SquadFlowNode[] = [flowNode({ sessionId: 'w', label: 'worker' })]): FlowGraph {
    return { projectId: 'p1', nodes, edges: [], summary: { total: nodes.length, working: 0, blocked: 0, idle: nodes.length, exited: 0 }, builtAt: 1, ...over };
  }
  const orchNode = flowNode({ sessionId: 'o', label: 'team/lead-agent', isOrchestrator: true });

  it('chip: solo graph is the solo label even with an orchestrator or squad name', () => {
    expect(squadChipLabel(labelGraph({ isSolo: true, squad: { id: 'x', name: 'Named', workerCount: 1 } }, [orchNode]), 1)).toBe(SOLO_GROUP_LABEL);
    expect(SOLO_GROUP_LABEL).toBe('Solo agents');
  });

  it('chip: teamName, then orchestrator label, then squad name, then ordinal', () => {
    expect(squadChipLabel(labelGraph({ teamName: 'Review Team' }, [orchNode]), 1)).toBe('Review Team');
    expect(squadChipLabel(labelGraph({ squad: { id: 'x', name: 'Named', workerCount: 1 } }, [orchNode]), 1)).toBe('lead-agent');
    expect(squadChipLabel(labelGraph({ squad: { id: 'x', name: 'Named', workerCount: 1 } }), 1)).toBe('Named');
    expect(squadChipLabel(labelGraph(), 3)).toBe('Squad 3');
  });

  it('header: solo, run label, teamName, squad name, then "Squad"', () => {
    expect(squadHeaderLabel(labelGraph({ isSolo: true, teamName: 'T' }))).toBe(SOLO_GROUP_LABEL);
    expect(squadHeaderLabel(labelGraph({ teamName: 'Review Team', executionId: 'execution-12345678', executionJobTitle: 'Ship it' })))
      .toBe('Ship it · Review Team · Run 12345678');
    expect(squadHeaderLabel(labelGraph({ teamName: 'Review Team' }))).toBe('Review Team');
    expect(squadHeaderLabel(labelGraph({ squad: { id: 'x', name: 'Named', workerCount: 1 } }, [orchNode]))).toBe('Named');
    expect(squadHeaderLabel(labelGraph())).toBe('Squad');
  });

  it('renders the solo label and solo icon in the header of a solo graph', () => {
    const { container } = render(<SquadGraph graph={labelGraph({ isSolo: true })} />);
    expect(container.querySelector('.squad-flow-name')!.textContent).toBe('Solo agents');
    expect(container.querySelector('.squad-flow-icon')!.textContent).toBe(SOLO_GROUP_ICON);
  });

  it('keeps the team run label in the header of a team graph with an execution', () => {
    const { container } = render(<SquadGraph graph={labelGraph({ teamName: 'Review Team', executionId: 'execution-12345678' })} />);
    expect(container.querySelector('.squad-flow-name')!.textContent).toBe('Review Team · Run 12345678');
    expect(container.querySelector('.squad-flow-icon')!.textContent).toBe('🤖');
  });
});

describe('SquadGraph card height', () => {
  afterEach(cleanup);

  const now = 5_000_000;
  const oneNode = (node: SquadFlowNode): FlowGraph => ({
    projectId: 'p1', nodes: [node], edges: [], summary: { total: 1, working: 0, blocked: 0, idle: 1, exited: 0 }, builtAt: now
  });
  const cardHeight = (container: HTMLElement) => container.querySelector<HTMLElement>('.squad-flow-node')!.style.height;
  const kids = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, status: 'running' as const, startedAt: i, description: `child ${i}` }));
  const blocker = { executionId: 'e1', needsAttention: true, blockerQuestion: 'Which env?', blockerAudience: 'human' as const };

  it('sets the inline card height to nodeHeight for a card with 7 children', () => {
    const node = flowNode({ sessionId: 'p', liveSubagents: 7, subagentChildren: kids(7) });
    const { container } = render(<SquadGraph graph={oneNode(node)} />);
    expect(cardHeight(container)).toBe(`${nodeHeight(node)}px`);
    expect(container.querySelectorAll('.squad-flow-child')).toHaveLength(4);
    expect(container.querySelector('.squad-flow-child-more')!.textContent).toBe('+3 more');
  });

  it('renders the blocker notice as its own line after the status row and adds BLOCKER_H', () => {
    const { container } = render(<SquadGraph graph={oneNode(flowNode({ state: 'blocked', job: blocker }))} />);
    const notice = container.querySelector('.squad-flow-node-blocker')!;
    expect(notice.closest('.squad-flow-node-state')).toBeNull();
    expect(container.querySelector('.squad-flow-node-state')!.nextElementSibling).toBe(notice);
    expect(cardHeight(container)).toBe(`${NODE_H + BLOCKER_H}px`);
  });

  it('renders the coordinator notice as its own line after the status row and adds BLOCKER_H', () => {
    const job = { executionId: 'e1', needsAttention: false, blockerQuestion: 'Retry?', blockerAudience: 'coordinator' as const };
    const { container } = render(<SquadGraph graph={oneNode(flowNode({ job }))} />);
    const notice = container.querySelector('.squad-flow-node-coord')!;
    expect(notice.closest('.squad-flow-node-state')).toBeNull();
    expect(container.querySelector('.squad-flow-node-state')!.nextElementSibling).toBe(notice);
    expect(cardHeight(container)).toBe(`${NODE_H + BLOCKER_H}px`);
  });

  it('keeps live, claimed, role and sub-agent count chips inside the single status row', () => {
    const graph: FlowGraph = {
      projectId: 'p1',
      nodes: [
        flowNode({ sessionId: 'n-live', state: 'working', role: 'worker', claim: { claimedAt: 1, progressAt: now - 1_000, leaseExpiresAt: now + 60_000 } }),
        flowNode({ sessionId: 'n-claim', liveSubagents: 2, claim: { claimedAt: 1, leaseExpiresAt: now + 60_000 } })
      ],
      edges: [], summary: { total: 2, working: 1, blocked: 0, idle: 1, exited: 0 }, builtAt: now
    };
    const { container } = render(<SquadGraph graph={graph} />);
    for (const cls of ['.squad-flow-live', '.squad-flow-claimed', '.squad-flow-node-role', '.squad-flow-subagents']) {
      expect(container.querySelector(cls)!.parentElement!.classList.contains('squad-flow-node-state')).toBe(true);
    }
    for (const card of container.querySelectorAll<HTMLElement>('.squad-flow-node')) expect(card.style.height).toBe(`${NODE_H}px`);
  });

  it('renders the state verb first in the status row and keeps full chip text in titles', () => {
    const graph: FlowGraph = {
      projectId: 'p1',
      nodes: [
        flowNode({ sessionId: 'n-claim', role: 'worker', claim: { claimedAt: now - 12 * 60_000, leaseExpiresAt: now + 60_000 } }),
        flowNode({ sessionId: 'n-orch', isOrchestrator: true, state: 'working', role: 'orchestrator', liveSubagents: 3 })
      ],
      edges: [], summary: { total: 2, working: 1, blocked: 0, idle: 1, exited: 0 }, builtAt: now
    };
    const { container } = render(<SquadGraph graph={graph} />);
    const rows = [...container.querySelectorAll('.squad-flow-node-state')];
    expect(rows.map((row) => row.firstElementChild!.classList.contains('squad-flow-state-text'))).toEqual([true, true]);
    expect(rows.map((row) => row.firstElementChild!.textContent)).toEqual(expect.arrayContaining(['claimed · 12m', 'working']));
    const roles = [...container.querySelectorAll<HTMLElement>('.squad-flow-node-role')];
    expect(roles.map((role) => role.title).sort()).toEqual(['orchestrator', 'worker']);
    expect(container.querySelector<HTMLElement>('.squad-flow-subagents')!.title).toBe('3 sub-agents running');
  });

  it('places every orchestrator, so a second launch\'s lead and its edges still render', () => {
    const graph: FlowGraph = {
      projectId: 'p1',
      nodes: [
        flowNode({ sessionId: 'o1', isOrchestrator: true }),
        flowNode({ sessionId: 'o2', isOrchestrator: true }),
        flowNode({ sessionId: 'w2' })
      ],
      edges: [{ fromSessionId: 'o2', toSessionId: 'w2', count: 1, lastTs: 1, pending: false }],
      summary: { total: 3, working: 0, blocked: 0, idle: 3, exited: 0 }, builtAt: now
    };
    const { container } = render(<SquadGraph graph={graph} />);
    expect(container.querySelectorAll('.squad-flow-node')).toHaveLength(3);
    expect(container.querySelectorAll('.squad-flow-node--orch')).toHaveLength(2);
    expect(container.querySelectorAll('path.squad-flow-edge')).toHaveLength(1);
  });

  it('keeps the card height unchanged for a very long label and blocker question', () => {
    const long = 'x'.repeat(400);
    const short = render(<SquadGraph graph={oneNode(flowNode({ label: 'a', job: blocker }))} />);
    const shortHeight = cardHeight(short.container);
    cleanup();
    const { container } = render(<SquadGraph graph={oneNode(flowNode({ label: long, job: { ...blocker, blockerQuestion: long } }))} />);
    expect(cardHeight(container)).toBe(shortHeight);
  });
});

describe('SquadFlowView card line CSS contract', () => {
  const rule = (selector: string) => {
    const match = css.match(new RegExp(`${selector.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`));
    expect(match, selector).not.toBeNull();
    return match![1];
  };

  it('keeps the label to one ellipsized line', () => {
    expect(rule('.squad-flow-node-label')).toMatch(/white-space:\s*nowrap;[^]*overflow:\s*hidden;[^]*text-overflow:\s*ellipsis;/);
  });

  it('keeps the status row to one clipped line', () => {
    const state = rule('.squad-flow-node-state');
    expect(state).toMatch(/flex-wrap:\s*nowrap;/);
    expect(state).toMatch(/overflow:\s*hidden;/);
    expect(state).toMatch(/white-space:\s*nowrap;/);
    expect(state).toMatch(/min-width:\s*0;/);
  });

  it('never shrinks the state verb; chips shrink first with an ellipsis, role before live/claimed', () => {
    const verb = rule('.squad-flow-state-text');
    expect(verb).toMatch(/flex:\s*0 0 auto;/);
    expect(verb).toMatch(/white-space:\s*nowrap;/);
    const shrink = (selector: string) => Number(rule(selector).match(/flex:\s*0 (\d+) auto;/)?.[1]);
    for (const selector of ['.squad-flow-live', '.squad-flow-claimed', '.squad-flow-node-role', '.squad-flow-subagents']) {
      const chip = rule(selector);
      expect(chip, selector).toMatch(/min-width:\s*0;/);
      expect(chip, selector).toMatch(/overflow:\s*hidden;/);
      expect(chip, selector).toMatch(/text-overflow:\s*ellipsis;/);
      expect(chip, selector).toMatch(/white-space:\s*nowrap;/);
      expect(shrink(selector), selector).toBeGreaterThanOrEqual(1);
    }
    expect(shrink('.squad-flow-node-role')).toBeGreaterThan(shrink('.squad-flow-live'));
    expect(shrink('.squad-flow-node-role')).toBeGreaterThan(shrink('.squad-flow-claimed'));
    expect(shrink('.squad-flow-subagents')).toBeGreaterThan(shrink('.squad-flow-live'));
  });

  it('keeps each notice to one ellipsized block line', () => {
    for (const selector of ['.squad-flow-node-blocker', '.squad-flow-node-coord']) {
      const notice = rule(selector);
      expect(notice).toMatch(/display:\s*block;/);
      expect(notice).toMatch(/white-space:\s*nowrap;/);
      expect(notice).toMatch(/overflow:\s*hidden;/);
      expect(notice).toMatch(/text-overflow:\s*ellipsis;/);
    }
  });

  it('no longer pads the layout with the 140px slack', () => {
    expect(layoutSource).not.toContain('+ 140');
  });
});

describe('SquadFlowView activity CSS contract', () => {
  it('keeps the Flow graph off the kanban card pulse (motion is the chevron, not a breathing node)', () => {
    expect(css).not.toContain('@keyframes squad-flow-pulse');
    expect(css).not.toMatch(/\.squad-flow-node--working \{[^}]*animation:/s);
  });

  it('renders the "claimed" chip in a neutral (non-amber) colour so it never clashes with the gold orchestrator tag', () => {
    expect(css).toMatch(/\.squad-flow-claimed \{[^}]*color:\s*var\(--text-muted\)/s);
    // The old amber detached chip is gone.
    expect(css).not.toContain('.squad-flow-detached {');
  });
});

describe('SquadFlowView execution-board poll refresh', () => {
  it('uses allSettled so one project rejecting cannot blank out every project', () => {
    expect(view).toContain('Promise.allSettled(targets.map((id) => window.cc.executionBoard.listProject(id)))');
    expect(view).not.toContain('Promise.all(targets.map((id) => window.cc.executionBoard.listProject(id)))');
  });

  it('logs a rejected project poll instead of throwing unhandled', () => {
    expect(view).toContain(
      "console.error(\n                `[SquadFlowView] executionBoard.listProject failed for project ${pid}`,\n                result.reason\n              );"
    );
  });

  it('falls back to the project\'s own previously-fetched executions on rejection, not an empty list', () => {
    expect(view).toContain('return prev.filter((execution) => execution.projectId === pid);');
  });

  it('applies fulfilled results directly rather than gating the whole tick on every project succeeding', () => {
    expect(view).toContain('if (result.status === \'fulfilled\') return result.value.executions;');
  });
});

describe('SquadFlowView back-edge routing', () => {
  it('raises PAD_TOP so a top-row target keeps inY on-canvas', () => {
    expect(layoutSource).toContain('const EDGE_OFFSET = 22;');
    expect(layoutSource).toContain('const PAD_TOP = EDGE_OFFSET + 16;');
  });

  it('clamps back-edge inY so a top-row target cannot clip above y=0', () => {
    expect(layoutSource).toContain('const inY = Math.max(ty - EDGE_OFFSET, 4);');
  });
});

describe('SquadFlowView separate Team-run canvases', () => {
  it('uses one pannable scrollport for the full stack instead of nested run scrollports', () => {
    expect(css).toMatch(/\.squad-flow-run-groups \{[^}]*overflow:\s*auto;[^}]*cursor:\s*grab;/s);
    expect(css).toMatch(/\.squad-flow-run-groups \.squad-flow-canvas \{[^}]*overflow:\s*visible;/s);
    expect(view).toContain('Squad run canvases. Drag empty space to pan.');
    expect(view).toContain('Agent canvases. Swipe to explore.');
    expect(view).toContain('pannable={false}');
  });
});


describe('mobile canvas interaction', () => {
  afterEach(cleanup);
  it('leaves touch gestures to native scrolling and opens a tapped agent directly', () => {
    mobile.compact = true;
    const inspectJob = vi.fn();
    const graph: SquadFlowGraph = {
      projectId: 'p1', nodes: [flowNode({ sessionId: 'phone-agent', job: { executionId: 'e1' } })],
      edges: [], summary: { total: 1, working: 0, blocked: 0, idle: 1, exited: 0 }, builtAt: Date.now()
    };
    const { container, getByLabelText, rerender } = render(<SquadGraph graph={graph} onInspectExecution={inspectJob} />);
    const node = container.querySelector<HTMLButtonElement>('.squad-flow-node')!;
    expect(node.title).toContain('Tap to open agent');
    node.setPointerCapture = vi.fn();
    fireEvent.pointerDown(node, { pointerId: 1, pointerType: 'touch', button: 0 });
    fireEvent.pointerMove(node, { pointerId: 1, pointerType: 'touch', clientX: 90 });
    fireEvent.pointerCancel(node, { pointerId: 1 });
    expect(node.setPointerCapture).not.toHaveBeenCalled();
    expect(mobile.inspectAgent).not.toHaveBeenCalled();
    expect(node.classList.contains('squad-flow-node--dragging')).toBe(false);
    const canvas = getByLabelText('Agent canvas. Swipe to explore.');
    expect(canvas.scrollLeft).toBe(Number.parseFloat(node.style.left) + 244 / 2 - canvas.clientWidth / 2);
    canvas.scrollLeft = 17;
    rerender(<SquadGraph graph={{ ...graph, builtAt: graph.builtAt + 1 }} onInspectExecution={inspectJob} />);
    expect(canvas.scrollLeft).toBe(17);
    fireEvent.click(node);
    expect(mobile.inspectAgent).toHaveBeenCalledTimes(1);
    expect(mobile.inspectAgent).toHaveBeenCalledWith('phone-agent', 'p1', expect.any(Function));
    expect(inspectJob).not.toHaveBeenCalled();
  });
});

function modernThread(over: Record<string, unknown> = {}) {
  return {
    id: 'modern-1', projectId: 'p1', hostId: 'host', environmentId: null,
    providerId: 'fake', status: 'idle', title: 'Modern agent', createdAt: 100,
    cwd: '/work/p1', branchName: null, isWorktree: false, ...over
  };
}

describe('SquadFlowView modern thread integration', () => {
  it('opens a Modern Squad member and hides standalone threads', async () => {
    stores.data.projects = [{ id: 'p2', name: 'Other project' }, { id: 'p1', name: 'Modern project' }];
    stores.threads = [
      modernThread({ id: 'solo', projectId: 'p2', title: 'Standalone conversation' }),
      modernThread({ title: 'Needs review', hasPendingInteraction: true })
    ];
    mockRuns([exampleRun({ state: 'RUNNING', modernMembers: [modernWorker('modern-1')] })]);

    const { container } = render(<SquadFlowView projectId="p1" />);

    const row = await screen.findByRole('button', { name: /Needs review/ });
    expect(container.querySelector('.squad-roster-row[data-status="blocked"]')).toBeTruthy();
    fireEvent.click(row);
    const details = screen.getByRole('complementary', { name: 'Agent details' });
    expect(document.activeElement).toBe(within(details).getByRole('heading'));
    fireEvent.click(within(details).getByRole('button', { name: 'Open thread' }));
    expect(mobile.inspectThread).toHaveBeenCalledWith('modern-1', 'p1', expect.any(Function));
    fireEvent.keyDown(details, { key: 'Escape' });
    expect(document.activeElement).toBe(row);
    expect(screen.queryByText('Standalone conversation')).toBeNull();
  });

  it('renders mixed terminal and Modern Squad members with colliding raw ids as separate nodes', async () => {
    stores.data.projects = [{ id: 'p1', name: 'Mixed project' }];
    stores.data.terminals = { p1: [squadTerminal('same', 'CLI agent', 'release-notes', 'orchestrator')] };
    stores.threads = [modernThread({ id: 'same', title: 'Modern same id', activity: { activeBackgroundCommandCount: 1 } })];
    mockRuns([exampleRun({ state: 'RUNNING', modernMembers: [modernWorker('same')] })]);

    const { container } = render(<SquadFlowView projectId="p1" />);

    expect(screen.getByText('CLI agent')).toBeTruthy();
    expect(await screen.findByText('Modern same id')).toBeTruthy();
    expect(container.querySelectorAll('.squad-roster-row')).toHaveLength(2);
    expect(container.querySelectorAll('.squad-roster-row[data-status="working"]')).toHaveLength(1);
  });

  it('shows the global empty state across projects with only standalone threads', () => {
    stores.data.projects = [{ id: 'p1', name: 'Visible project' }];
    stores.threads = [
      modernThread({ id: 'archived', title: 'Archived modern', archivedAt: 123 }),
      modernThread({ id: 'unknown-project', projectId: 'missing', title: 'Unknown project modern' }),
      modernThread({ id: 'visible', title: 'Visible modern' })
    ];

    render(<SquadFlowView />);

    expect(screen.getByText('No Squad runs', { exact: true })).toBeTruthy();
    expect(screen.queryByText('Visible modern')).toBeNull();
    expect(screen.queryByText('Archived modern')).toBeNull();
    expect(screen.queryByText('Unknown project modern')).toBeNull();
  });

  it('draws Modern squad member nodes dotted while plain threads and CLI members stay solid', () => {
    const graph: SquadFlowGraph = {
      projectId: 'p1',
      nodes: [
        flowNode({ sessionId: 'thread:m-1', label: 'Modern member', inspectionTarget: { type: 'thread', id: 'm-1' }, job: { executionId: 'e1' } }),
        flowNode({ sessionId: 'thread:solo', label: 'Solo thread', inspectionTarget: { type: 'thread', id: 'solo' } }),
        flowNode({ sessionId: 'cli-1', label: 'CLI member', job: { executionId: 'e2' } })
      ],
      edges: [], summary: { total: 3, working: 0, blocked: 0, idle: 3, exited: 0 }, builtAt: Date.now()
    };
    render(<SquadGraph graph={graph} />);
    const modern = (label: string) => screen.getByText(label).closest('.squad-flow-node')!.classList.contains('squad-flow-node--modern');
    expect(modern('Modern member')).toBe(true);
    expect(modern('Solo thread')).toBe(false);
    expect(modern('CLI member')).toBe(false);
    const title = (label: string) => screen.getByText(label).closest('.squad-flow-node')!.getAttribute('title') ?? '';
    expect(title('Modern member')).toContain(' · Modern squad member');
    expect(title('Solo thread')).not.toContain('Modern squad member');
    expect(title('CLI member')).not.toContain('Modern squad member');
    // Orchestrator gold and live-state colors are declared after the dotted rule so they still win.
    expect(css.indexOf('.squad-flow-node--modern {')).toBeGreaterThan(-1);
    expect(css.indexOf('.squad-flow-node--modern {')).toBeLessThan(css.indexOf('.squad-flow-node--orch {'));
  });

  it('routes desktop single-click and compact click to thread inspection without double-click reopening', () => {
    const graph: SquadFlowGraph = {
      projectId: 'p1',
      nodes: [flowNode({
        sessionId: 'thread:modern-1', label: 'Modern',
        inspectionTarget: { type: 'thread', id: 'modern-1' }
      })],
      edges: [], summary: { total: 1, working: 0, blocked: 0, idle: 1, exited: 0 }, builtAt: Date.now()
    };
    const { container, rerender } = render(<SquadGraph graph={graph} />);
    let node = container.querySelector<HTMLButtonElement>('.squad-flow-node')!;
    node.setPointerCapture = vi.fn();
    node.releasePointerCapture = vi.fn();
    fireEvent.pointerDown(node, { pointerId: 1, button: 0, timeStamp: 100 });
    fireEvent.pointerUp(node, { pointerId: 1, button: 0, timeStamp: 100 });
    fireEvent.pointerDown(node, { pointerId: 2, button: 0, timeStamp: 200 });
    fireEvent.pointerUp(node, { pointerId: 2, button: 0, timeStamp: 200 });
    fireEvent.doubleClick(node);
    expect(mobile.inspectThread).toHaveBeenCalledTimes(1);
    expect(mobile.inspectThread).toHaveBeenCalledWith('modern-1', 'p1', expect.any(Function));
    expect(mobile.inspectAgent).not.toHaveBeenCalled();

    expect(node.title).toBe('Modern (Click to open thread)');

    mobile.inspectThread.mockClear();
    mobile.compact = true;
    rerender(<SquadGraph graph={graph} />);
    node = container.querySelector<HTMLButtonElement>('.squad-flow-node')!;
    fireEvent.click(node);
    expect(mobile.inspectThread).toHaveBeenCalledOnce();
  });

  it('clears thread double-click suppression when the graph changes', () => {
    const threadNode = flowNode({
      sessionId: 'thread:modern-1', label: 'Modern',
      inspectionTarget: { type: 'thread', id: 'modern-1' }
    });
    const graph = (builtAt: number): SquadFlowGraph => ({
      projectId: 'p1', nodes: [threadNode], edges: [],
      summary: { total: 1, working: 0, blocked: 0, idle: 1, exited: 0 }, builtAt
    });
    const { container, rerender } = render(<SquadGraph graph={graph(1)} />);
    const click = () => {
      const node = container.querySelector<HTMLButtonElement>('.squad-flow-node')!;
      node.setPointerCapture = vi.fn();
      node.releasePointerCapture = vi.fn();
      fireEvent.pointerDown(node, { pointerId: 1, button: 0, timeStamp: 100 });
      fireEvent.pointerUp(node, { pointerId: 1, button: 0, timeStamp: 100 });
    };
    click();
    rerender(<SquadGraph graph={graph(2)} />);
    click();
    expect(mobile.inspectThread).toHaveBeenCalledTimes(2);
  });

  it('preserves terminal job single-click precedence and terminal double-click inspection', () => {
    const inspectJob = vi.fn();
    const graph: SquadFlowGraph = {
      projectId: 'p1',
      nodes: [flowNode({ sessionId: 'cli-1', inspectionTarget: { type: 'terminal', id: 'cli-1' }, job: { executionId: 'job-1', needsAttention: false } })],
      edges: [], summary: { total: 1, working: 0, blocked: 0, idle: 1, exited: 0 }, builtAt: Date.now()
    };
    const { container } = render(<SquadGraph graph={graph} onInspectExecution={inspectJob} />);
    const node = container.querySelector<HTMLButtonElement>('.squad-flow-node')!;
    node.setPointerCapture = vi.fn();
    node.releasePointerCapture = vi.fn();
    fireEvent.pointerDown(node, { pointerId: 1, button: 0 });
    fireEvent.pointerUp(node, { pointerId: 1, button: 0 });
    expect(inspectJob).toHaveBeenCalledWith('p1', 'job-1');
    expect(mobile.inspectAgent).not.toHaveBeenCalled();
    fireEvent.doubleClick(node);
    expect(mobile.inspectAgent).toHaveBeenCalledWith('cli-1', 'p1', expect.any(Function));
  });
});


function mockRuns(executions: ExecutionBoardProjection[], dismiss?: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('cc', { executionBoard: { dismiss, listProject: async (id: string) => ({
    executions: executions.filter((execution) => execution.projectId === id)
  }) } });
}

function exampleRun(over: Partial<ExecutionBoardProjection> = {}): ExecutionBoardProjection {
  return {
    executionId: 'release-notes',
    projectId: 'p1',
    teamName: 'Release Squad',
    jobTitle: 'Prepare release notes',
    state: 'BLOCKED',
    attempt: 1,
    createdAt: 10,
    updatedAt: 20,
    ...over
  };
}

function exampleBlocker(over: Partial<NonNullable<ExecutionBoardProjection['currentBlocker']>> = {}) {
  return { id: 'question', workUnitId: 'write', slotId: 'worker', question: 'Which release branch should I use?', ...over };
}

function modernWorker(threadId: string): NonNullable<ExecutionBoardProjection['modernMembers']>[number] {
  return { threadId, slotId: 'worker', personaId: 'researcher', role: 'worker', live: true };
}

function squadTerminal(id: string, title: string, executionId: string, role: 'worker' | 'orchestrator', createdAt = 100) {
  return {
    id, title, createdAt, profile: 'claude', status: 'running', cwd: '/work/p1',
    cohort: { cohortId: executionId, executionId, teamName: 'Release Squad', role }
  };
}

describe('Squads Overview and Map', () => {
  it('counts an active hidden worker as Working and a lost coordinator as Needs you', async () => {
    stores.data.projects = [{ id: 'p1', name: 'Release project' }];
    mockRuns([
      exampleRun({ state: 'RUNNING', modernMembers: [{ ...modernWorker('hidden'), active: true }] }),
      exampleRun({ executionId: 'lost', jobTitle: 'Lost coordinator', state: 'RUNNING', recoveryAttention: true,
        modernMembers: [{ ...modernWorker('busy'), active: true }] })
    ]);
    render(<SquadFlowView projectId="p1" />);
    const working = await screen.findByRole('button', { name: '1 Working' });
    expect(screen.getByRole('button', { name: '0 Assigned' })).toBeTruthy();
    fireEvent.click(working);
    const run = screen.getByRole('region', { name: 'Prepare release notes' });
    expect(within(run).getByText('Working')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Lost coordinator' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '1 Needs you' }));
    expect(within(screen.getByRole('region', { name: 'Lost coordinator' })).getByText('Coordinator disconnected')).toBeTruthy();
  });

  it('filters runs by a secondary status with the Status picklist', async () => {
    stores.data.projects = [{ id: 'p1', name: 'Release project' }];
    mockRuns([
      exampleRun({ executionId: 'failed', jobTitle: 'Verify build', state: 'FAILED' }),
      exampleRun({ executionId: 'done', jobTitle: 'Publish notes', state: 'COMPLETED' })
    ]);
    render(<SquadFlowView projectId="p1" />);
    const status = await screen.findByRole('button', { name: 'Status', exact: true });
    choosePicklistValue(status, 'exited');
    expect(screen.getByRole('region', { name: 'Verify build' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Publish notes' })).toBeNull();
    choosePicklistValue(status, 'all');
    expect(screen.getByRole('region', { name: 'Publish notes' })).toBeTruthy();
  });

  it('filters Squad runs by status and text and ignores standalone agents', () => {
    stores.data.projects = [{ id: 'p1', name: 'Main project' }, { id: 'p2', name: 'Other project' }];
    stores.data.terminals = { p1: [squadTerminal('lead', 'Release lead', 'run', 'orchestrator')] };
    stores.status.byId = { lead: 'working' };
    stores.threads = [
      modernThread({ id: 'work', title: 'A long task title can be read', status: 'active' }),
      modernThread({ id: 'idle', projectId: 'p2', title: 'Draft follow-up' })
    ];
    const clearSearch = vi.fn();
    const { rerender } = render(<SquadFlowView onClearSearch={clearSearch} />);
    expect(screen.queryByText('A long task title can be read')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '1 Working' }));
    expect(screen.getByRole('button', { name: /Release lead/ })).toBeTruthy();
    rerender(<SquadFlowView searchQuery="long task" onClearSearch={clearSearch} />);
    expect(screen.getByRole('status').textContent).toContain('No matching Squad runs');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(clearSearch).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    rerender(<SquadFlowView onClearSearch={clearSearch} />);
    expect(screen.getByRole('button', { name: '1 All' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /Release lead/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    expect(screen.getByRole('region', { name: 'Squad map' })).toBeTruthy();
    rerender(<SquadFlowView projectId="p2" />);
    expect(screen.getByRole('status').textContent).toContain('No Squad runs in this project');
    expect(screen.queryByText('Draft follow-up')).toBeNull();
    expect(screen.getByRole('button', { name: 'Map' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('defaults to All projects and routes runs and members to their own project', async () => {
    stores.data.projects = [{ id: 'p1', name: 'Atlas website' }, { id: 'p2', name: 'Release templates' }];
    stores.data.terminals = {
      p1: [squadTerminal('shared', 'Atlas coordinator', 'atlas', 'orchestrator')],
      p2: [squadTerminal('shared', 'Release coordinator', 'release', 'orchestrator')]
    };
    const dismiss = vi.fn().mockResolvedValue({ ok: true, value: { dismissedSessionIds: [] } });
    mockRuns([
      exampleRun({ executionId: 'atlas', jobTitle: 'Refresh navigation', currentBlocker: exampleBlocker() }),
      exampleRun({ projectId: 'p2', executionId: 'release', jobTitle: 'Publish notes', state: 'COMPLETED' })
    ], dismiss);
    const inspect = vi.fn();
    const { container, rerender } = render(<SquadFlowView onInspectExecution={inspect} />);
    expect(screen.queryByRole('button', { name: 'Project' })).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    await screen.findByRole('button', { name: '1 Completed' });
    expect(screen.getByRole('button', { name: '2 All' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 Needs you' })).toBeTruthy();
    const release = within(screen.getByRole('region', { name: 'Publish notes' }));
    expect(release.getByText(/Release templates/)).toBeTruthy();

    fireEvent.click(release.getByRole('button', { name: 'Open Squad details for Publish notes' }));
    expect(inspect).toHaveBeenLastCalledWith('p2', 'release');
    fireEvent.click(release.getByRole('button', { name: /Release coordinator/ }));
    const detail = within(screen.getByRole('complementary', { name: 'Agent details' }));
    fireEvent.click(detail.getByRole('button', { name: 'Open terminal' }));
    expect(mobile.inspectAgent).toHaveBeenCalledWith('shared', 'p2', expect.any(Function));

    rerender(<SquadFlowView searchQuery="  RELEASE TEMPLATES  " onInspectExecution={inspect} />);
    expect(screen.getByRole('button', { name: '1 All' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Refresh navigation' })).toBeNull();
    rerender(<SquadFlowView onInspectExecution={inspect} />);
    fireEvent.click(screen.getByRole('button', { name: /Needs you Which release branch/ }));
    expect(inspect).toHaveBeenLastCalledWith('p1', 'atlas');
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    expect(container.querySelectorAll('.squad-flow-canvas')).toHaveLength(2);
    const runPicker = screen.getByRole('button', { name: 'Run' });
    expect(within(openPicklist(runPicker)).getByRole('option', { name: /Release templates · Publish notes/ })).toBeTruthy();
    choosePicklistValue(runPicker, 'p2:release');
    fireEvent.click(screen.getByRole('button', { name: 'Close run and agents for Publish notes' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(dismiss).not.toHaveBeenCalled();

    rerender(<SquadFlowView projectId="p1" onInspectExecution={inspect} />);
    expect(container.querySelectorAll('.squad-flow-canvas')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '1 All' })).toBeTruthy();
    rerender(<SquadFlowView onInspectExecution={inspect} />);
    expect(container.querySelectorAll('.squad-flow-canvas')).toHaveLength(2);
  });

  it('connects same-name workers to their coordinator and keeps worker labels when filtered', () => {
    stores.data.projects = [{ id: 'p1', name: 'Atlas website' }];
    stores.data.terminals = { p1: [
      squadTerminal('worker-1', 'Atlas Researcher', 'atlas', 'worker'),
      squadTerminal('coordinator', 'Atlas coordinator', 'atlas', 'orchestrator'),
      squadTerminal('worker-2', 'Atlas Researcher', 'atlas', 'worker')
    ] };
    const { rerender } = render(<SquadFlowView projectId="p1" />);
    const workers = screen.getByRole('list', { name: 'Workers' });
    expect(workers.getAttribute('data-connected')).toBe('true');
    const coordinator = screen.getByRole('button', { name: /Atlas coordinator Coordinator/ });
    expect(coordinator.getAttribute('data-role')).toBe('coordinator');
    expect(coordinator.nextElementSibling).toBe(workers);
    const firstWorker = within(workers).getByRole('button', { name: /Atlas Researcher Worker 1/ });
    const secondWorker = within(workers).getByRole('button', { name: /Atlas Researcher Worker 2/ });
    expect(firstWorker.getAttribute('data-role')).toBe('worker');

    fireEvent.click(secondWorker);
    const details = screen.getByRole('complementary', { name: 'Agent details' });
    expect(within(details).getByText('Worker 2', { exact: true })).toBeTruthy();
    fireEvent.keyDown(details, { key: 'Escape' });
    expect(document.activeElement).toBe(secondWorker);

    fireEvent.click(secondWorker);
    rerender(<SquadFlowView projectId="p1" searchQuery="atlas researcher" />);
    expect(screen.queryByRole('complementary', { name: 'Agent details' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Atlas coordinator Coordinator/ })).toBeNull();
    expect(screen.getByRole('list', { name: 'Workers' }).getAttribute('data-connected')).toBe('false');
    expect(screen.getByRole('button', { name: /Atlas Researcher Worker 2/ })).toBeTruthy();
  });

  it('merges runs within their own project on Map', () => {
    stores.data.projects = [{ id: 'p1', name: 'Atlas website' }, { id: 'p2', name: 'Release templates' }];
    stores.data.terminals = {
      p1: [
        squadTerminal('shared', 'Atlas coordinator', 'atlas', 'orchestrator'),
        squadTerminal('writer', 'Atlas writer', 'atlas-copy', 'orchestrator')
      ],
      p2: [squadTerminal('shared', 'Release coordinator', 'release', 'orchestrator')]
    };
    stores.mesh.messages = [{ projectId: 'p1', fromSessionId: 'shared', toSessionId: 'writer', ts: 10, deliveredAt: 11 }];
    const { container } = render(<SquadFlowView />);
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    const graphs = container.querySelectorAll('.squad-flow-squad');
    expect(graphs).toHaveLength(2);
    expect(within(graphs[0] as HTMLElement).getByText(/Atlas website · Squad/)).toBeTruthy();
    expect(graphs[0]?.querySelectorAll('.squad-flow-edge')).toHaveLength(1);
    expect(within(graphs[1] as HTMLElement).getByText(/Release templates ·/)).toBeTruthy();
    expect(graphs[1]?.querySelectorAll('.squad-flow-edge')).toHaveLength(0);
  });

  it('pins human questions once, shows coordinator decisions inside details, and opens the right run', async () => {
    stores.data.projects = [{ id: 'p1', name: 'Release project' }];
    const coordinatorRun = exampleRun({
      executionId: 'internal', jobTitle: 'Internal decision',
      currentBlocker: exampleBlocker({ audience: 'coordinator', question: 'Which worker should get this?' })
    });
    mockRuns([
      exampleRun({ currentBlocker: exampleBlocker() }),
      coordinatorRun,
      exampleRun({ executionId: 'completed', jobTitle: 'Completed job', state: 'COMPLETED', currentBlocker: exampleBlocker() })
    ]);
    stores.data.terminals = { p1: [
      squadTerminal('lead', 'Release lead', 'release-notes', 'orchestrator'),
      squadTerminal('worker', 'Release writer', 'release-notes', 'worker'),
      squadTerminal('internal', 'Internal lead', 'internal', 'orchestrator')
    ] };
    const inspect = vi.fn();
    const { rerender } = render(<SquadFlowView projectId="p1" onInspectExecution={inspect} />);
    const banner = await screen.findByRole('button', { name: /Needs you Which release branch/ });
    expect(screen.getAllByText('Which release branch should I use?')).toHaveLength(1);
    expect(await screen.findByRole('heading', { name: 'Completed job' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Prepare release notes' })).getByText('Which release branch should I use?')).toBeTruthy();
    expect(screen.queryByText('Which worker should get this?')).toBeNull();
    fireEvent.click(banner);
    expect(inspect).toHaveBeenLastCalledWith('p1', 'release-notes');
    fireEvent.click(screen.getByRole('button', { name: /Internal lead/ }));
    const details = screen.getByRole('complementary');
    expect(within(details).getByText('Coordinator deciding')).toBeTruthy();
    expect(within(details).getByText('Which worker should get this?')).toBeTruthy();
    fireEvent.click(within(details).getByRole('button', { name: 'Open Squad details' }));
    expect(inspect).toHaveBeenLastCalledWith('p1', 'internal');
    fireEvent.click(within(details).getByRole('button', { name: 'Close agent details' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    rerender(<SquadFlowView projectId="p1" searchQuery="release notes" onInspectExecution={inspect} />);
    expect(screen.getByRole('button', { name: /Release writer/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Internal lead/ })).toBeNull();
  });

  it('counts only matching runs and finds completed runs without live agents', async () => {
    stores.data.projects = [{ id: 'p1', name: 'Release project' }];
    stores.data.terminals = { p1: [
      squadTerminal('lead', 'Release lead', 'release-notes', 'orchestrator'),
      squadTerminal('writer', 'Release writer', 'release-notes', 'worker')
    ] };
    stores.threads = [modernThread({ id: 'solo', title: 'Draft checklist' })];
    mockRuns([
      exampleRun({ currentBlocker: exampleBlocker() }),
      exampleRun({ executionId: 'atlas', jobTitle: 'Build Atlas', currentBlocker: exampleBlocker({ question: 'Which label?' }) }),
      exampleRun({ executionId: 'docs', jobTitle: 'Audit docs', state: 'COMPLETED' })
    ]);
    const inspect = vi.fn();
    const { rerender } = render(<SquadFlowView projectId="p1" onInspectExecution={inspect} />);

    expect(await screen.findByRole('button', { name: '3 All' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '0 Idle' })).toBeTruthy();
    expect(screen.queryByText('Draft checklist')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '2 Needs you' }));
    const runList = screen.getByRole('region', { name: 'Squad runs' });
    expect(within(runList).getAllByRole('heading', { level: 3 })).toHaveLength(2);
    const coordinator = within(runList).getByRole('button', { name: /Release lead/ });
    expect(within(coordinator).getByText('Waiting', { exact: true })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Solo agents' })).toBeNull();
    fireEvent.click(within(runList).getByRole('button', { name: /Needs you Which label/ }));
    expect(inspect).toHaveBeenLastCalledWith('p1', 'atlas');

    rerender(<SquadFlowView projectId="p1" searchQuery="Release writer" onInspectExecution={inspect} />);
    expect(screen.getByRole('button', { name: '1 Needs you' })).toBeTruthy();
    expect(within(runList).getAllByRole('heading', { level: 3 })).toHaveLength(1);
    rerender(<SquadFlowView projectId="p1" onInspectExecution={inspect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    fireEvent.click(screen.getByRole('button', { name: '1 Completed' }));
    expect(screen.getByRole('button', { name: 'Overview' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText('Build Atlas')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Squad details for Audit docs' }));
    expect(inspect).toHaveBeenLastCalledWith('p1', 'docs');
  });

  it('closes a finished run directly from Overview after confirmation', async () => {
    stores.data.projects = [{ id: 'p1', name: 'Release project' }];
    const dismiss = vi.fn().mockResolvedValue({ ok: true, value: { dismissedSessionIds: ['worker'] } });
    const onDismissExecution = vi.fn();
    mockRuns([
      exampleRun({ executionId: 'finished', jobTitle: 'Publish notes', state: 'COMPLETED' }),
      exampleRun({ executionId: 'active', jobTitle: 'Write draft', state: 'RUNNING' })
    ], dismiss);
    render(<SquadFlowView projectId="p1" onDismissExecution={onDismissExecution} />);
    const completed = await screen.findByRole('button', { name: '1 Completed' });
    expect(screen.queryByRole('button', { name: 'Close run and agents for Write draft' })).toBeNull();
    fireEvent.click(completed);
    const close = screen.getByRole('button', { name: 'Close run and agents for Publish notes' });
    fireEvent.click(close);
    const cancel = within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(document.activeElement).toBe(close);
    expect(dismiss).not.toHaveBeenCalled();

    fireEvent.click(close);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close run and agents' }));
    expect(await screen.findByText('No completed Squad runs')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Publish notes' })).toBeNull();
    expect(document.activeElement).toBe(completed);
    expect(dismiss).toHaveBeenCalledExactlyOnceWith('p1', 'finished');
    expect(stores.data.dismissTerminals).toHaveBeenCalledWith(['worker']);
    expect(onDismissExecution).toHaveBeenCalledExactlyOnceWith('finished');
  });

  it('focuses the toolbar filter when closing the last Squad run removes the status buttons', async () => {
    stores.data.projects = [{ id: 'p1', name: 'Release project' }];
    const dismiss = vi.fn().mockResolvedValue({ ok: true, value: { dismissedSessionIds: [] } });
    mockRuns([exampleRun({ executionId: 'finished', jobTitle: 'Publish notes', state: 'COMPLETED' })], dismiss);
    const searchInputRef = createRef<HTMLInputElement>();
    render(<>
      <input aria-label="Filter jobs" ref={searchInputRef} />
      <SquadFlowView projectId="p1" searchInputRef={searchInputRef} />
    </>);

    const close = await screen.findByRole('button', { name: 'Close run and agents for Publish notes' });
    fireEvent.click(close);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close run and agents' }));
    expect(await screen.findByText('No Squad runs in this project')).toBeTruthy();
    expect(document.activeElement).toBe(searchInputRef.current);
  });

  it('offers the same close action in Map when a finished run is selected', async () => {
    stores.data.projects = [{ id: 'p1', name: 'Release project' }];
    stores.data.terminals = { p1: [
      squadTerminal('retained', 'Retained coordinator', 'finished', 'orchestrator'),
      squadTerminal('active', 'Working coordinator', 'draft', 'orchestrator')
    ] };
    mockRuns([
      exampleRun({ executionId: 'finished', jobTitle: 'Publish notes', state: 'COMPLETED' }),
      exampleRun({ executionId: 'draft', jobTitle: 'Write draft', state: 'RUNNING' })
    ]);
    render(<SquadFlowView projectId="p1" />);
    await screen.findByRole('button', { name: 'Close run and agents for Publish notes' });
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    const map = within(screen.getByRole('region', { name: 'Squad map' }));
    const picker = map.getByRole('button', { name: 'Run' });
    expect(map.queryByRole('button', { name: 'Close run and agents for Publish notes' })).toBeNull();
    choosePicklistValue(picker, 'p1:draft');
    expect(map.queryByRole('button', { name: /Close run and agents for/ })).toBeNull();
    choosePicklistValue(picker, 'p1:finished');
    fireEvent.click(map.getByRole('button', { name: 'Close run and agents for Publish notes' }));
    expect(screen.getByRole('dialog', { name: 'Close run and agents?' }).textContent).toContain('Publish notes');
  });

  it('switches the map between runs and removes edges when filtering away an endpoint', () => {
    stores.data.projects = [{ id: 'p1', name: 'Release project' }];
    stores.data.flowAllOrganization = 'team-runs';
    stores.data.terminals = { p1: [
      squadTerminal('lead', 'Release lead', 'release-notes', 'orchestrator', 100),
      squadTerminal('writer', 'Release writer', 'release-notes', 'worker', 110),
      squadTerminal('review', 'Review lead', 'second-run', 'orchestrator', 50),
      { ...squadTerminal('solo-a', 'Standalone planner', 'unused', 'worker'), cohort: undefined },
      { ...squadTerminal('solo-b', 'Standalone reviewer', 'unused', 'worker'), cohort: undefined }
    ] };
    stores.mesh.messages = [
      { projectId: 'p1', fromSessionId: 'lead', toSessionId: 'writer', ts: 10, deliveredAt: 11 },
      { projectId: 'p1', fromSessionId: 'solo-a', toSessionId: 'solo-b', ts: 20, deliveredAt: 21 }
    ];
    const { container, rerender } = render(<SquadFlowView projectId="p1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    expect(container.querySelectorAll('.squad-flow-canvas')).toHaveLength(2);
    expect(container.querySelectorAll('.squad-flow-node')).toHaveLength(3);
    expect(container.querySelectorAll('.squad-flow-edge')).toHaveLength(1);
    expect(screen.queryByText('Standalone planner')).toBeNull();
    expect(screen.getByText('Agent message')).toBeTruthy();
    const picker = screen.getByRole('button', { name: 'Run' });
    choosePicklistValue(picker, 'p1:release-notes');
    expect(container.querySelectorAll('.squad-flow-canvas')).toHaveLength(1);
    expect(container.querySelectorAll('.squad-flow-edge')).toHaveLength(1);
    rerender(<SquadFlowView projectId="p1" searchQuery="writer" />);
    expect(container.querySelectorAll('.squad-flow-node')).toHaveLength(1);
    expect(container.querySelectorAll('.squad-flow-edge')).toHaveLength(0);
    expect(screen.queryByText('Agent message')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    expect(screen.getByRole('button', { name: /Release writer/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Release lead/ })).toBeNull();
  });
});
