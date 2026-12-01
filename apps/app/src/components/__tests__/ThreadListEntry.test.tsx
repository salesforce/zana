import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { ThreadListEntry } from '../ThreadListEntry.js';

describe('ThreadListEntry', () => {
  const thread = {
    id: '11111111-1111-4111-8111-111111111111',
    projectId: 'p1',
    hostId: 'h1',
    environmentId: null,
    providerId: 'claude-code',
    title: 'Read README',
    createdAt: 1,
    cwd: null,
    branchName: null,
    isWorktree: false
  };

  it('shows a working indicator while the thread is active', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadListEntry thread={{ ...thread, status: 'active' }} />
      </MemoryRouter>
    );
    expect(html).toContain('data-testid="thread-list-entry-working"');
    expect(html).toContain('Planning next move');
    expect(html).toContain('data-kind="thread"');
    expect(html).toContain('Thread');
    expect(html).not.toContain('CLI Agent');
    expect(html).toContain('<svg');
    expect(html).not.toContain('lucide-message-square');
  });

  it('marks a Modern squad member thread with the Thread pill and dotted modifier', () => {
    const modern = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadListEntry thread={{ ...thread, status: 'idle', originPluginId: 'host-modern-squad' }} />
      </MemoryRouter>
    );
    expect(modern).toContain('data-squad-transport="MODERN"');
    expect(modern).toMatch(/class="agents-row is-thread [^"]*is-modern"/);
    expect(modern).toContain('fleet-kind-thread');
    expect(modern).not.toContain('CLI Agent');
    const plain = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadListEntry thread={{ ...thread, status: 'idle', originPluginId: 'side-chat' }} />
      </MemoryRouter>
    );
    expect(plain).not.toContain('is-modern');
    expect(plain).not.toContain('data-squad-transport');
  });

  it('explains the dotted marker in the tooltip, with and without a project name', () => {
    const render = (row: object, projectName?: string) =>
      renderToStaticMarkup(
        <MemoryRouter>
          <ThreadListEntry thread={{ ...thread, status: 'idle', ...row }} projectName={projectName} />
        </MemoryRouter>
      );
    const modern = { originPluginId: 'host-modern-squad' };
    expect(render(modern)).toContain(' · idle · Modern squad member"');
    expect(render(modern, 'Proj')).toContain('— Proj · idle · Modern squad member"');
    expect(render({}, 'Proj')).not.toContain('Modern squad member');
    expect(render({ title: undefined })).toContain('title="Untitled agent · idle"');
  });

  it('shows Needs you instead of Working when a question is pending', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadListEntry thread={{ ...thread, status: 'active', hasPendingInteraction: true }} />
      </MemoryRouter>
    );
    expect(html).toContain('Needs you');
    expect(html).toContain('agents-row-needs-you');
    expect(html).toContain('agent-blocked');
    expect(html).not.toContain('thread-list-entry-working');
    const css = readFileSync(new URL('../../styles/global.css', import.meta.url), 'utf8');
    const needsYou = css.slice(
      css.indexOf('.agents-row-needs-you {'),
      css.indexOf('.agents-row-badge {')
    );
    expect(needsYou).toContain('color: var(--danger);');
  });

  it('shows the raw status when idle', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadListEntry thread={{ ...thread, status: 'idle' }} />
      </MemoryRouter>
    );
    expect(html).not.toContain('thread-list-entry-working');
    expect(html).toContain('Idle');
    expect(html).not.toContain('Needs you');
  });

  it('shows Needs you for a stopped thread with a pending peer review', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadListEntry thread={{ ...thread, status: 'idle', hasPendingPeerReview: true }} />
      </MemoryRouter>
    );
    expect(html).toContain('Needs you');
    expect(html).toContain('agent-blocked');
  });

  it('shows Error instead of Needs you when the thread failed', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadListEntry thread={{ ...thread, status: 'error', hasPendingInteraction: true }} />
      </MemoryRouter>
    );
    expect(html).toContain('Error');
    expect(html).toContain('agent-error');
    expect(html).toContain('agents-row-needs-you');
    expect(html).not.toContain('Needs you');
    expect(html).not.toContain('thread-list-entry-working');
  });

  it('forwards a right-click handler onto the row', () => {
    const source = readFileSync(new URL('../ThreadListEntry.tsx', import.meta.url), 'utf8');
    expect(source).toContain('onContextMenu?: (e: MouseEvent) => void');
    expect(source).toContain('onContextMenu={onContextMenu}');
  });

  it('uses distinct names for the list badge and split minimap', () => {
    const source = readFileSync(new URL('../ThreadListEntry.tsx', import.meta.url), 'utf8');
    expect(source).toContain('const listIndicator = resolveThreadListIndicator');
    expect(source).toContain('const splitIndicator = usePaneContentSplitIndicator');
    expect(source).toContain('data-testid="thread-list-indicator"');
    expect(source).toContain('splitIndicator.miniMap');
  });

  it('splits and opens on the route-scoped project id, not the owning project', () => {
    const source = readFileSync(new URL('../ThreadListEntry.tsx', import.meta.url), 'utf8');
    expect(source).toContain('const routeProjectId = projectId ?? null');
    expect(source).toContain('projectId: routeProjectId');
    expect(source).toContain('if (consumeClick()) return;');
    expect(source).toContain('navigate(getThreadRoutePath(thread.id, projectId))');
    expect(source).not.toContain('projectId ?? thread.projectId');
  });

  it('shows a plan-mode list badge', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadListEntry
          thread={{
            ...thread,
            status: 'idle',
            activity: {
              activePlanModeCount: 1,
              activeWorkflowCount: 0,
              activeBackgroundCommandCount: 0,
              activeBackgroundAgentCount: 0,
              activeGoalCount: 0
            }
          }}
        />
      </MemoryRouter>
    );
    expect(html).toContain('data-testid="thread-list-indicator"');
    expect(html).toContain('data-kind="plan-mode"');
  });

  it('shows a process-count badge instead of the dot while a leftover job is running', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ThreadListEntry
          thread={{
            ...thread,
            status: 'idle',
            activity: {
              activePlanModeCount: 0,
              activeWorkflowCount: 0,
              activeBackgroundCommandCount: 1,
              activeBackgroundAgentCount: 0,
              activeGoalCount: 0
            }
          }}
        />
      </MemoryRouter>
    );
    expect(html).toContain('data-testid="thread-process-badge"');
    expect(html).toContain('1 background process running');
    expect(html).not.toContain('data-kind="background-command"');
  });
});
