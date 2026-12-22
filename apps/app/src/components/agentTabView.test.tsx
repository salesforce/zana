// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { cleanup, render } from '@testing-library/react';
import type { Project, TerminalSession } from '@zana-ai/zcc-domain/product';
import { agentTabView, type AgentTabViewInput } from './agentTabView.js';

afterEach(cleanup);

vi.mock('./thread/pickers/ProviderIcon.js', () => ({
  ProviderIcon: ({ providerId }: { providerId: string }) => <i data-provider={providerId} />
}));

const project = { id: 'p', name: 'Project P' } as Project;
const view = (profile: string, extra: Partial<AgentTabViewInput> = {}) =>
  agentTabView({
    id: 'a1',
    session: { id: 's1', projectId: 'p', title: 'Agent one', profile, status: 'running' } as unknown as TerminalSession,
    project,
    agentState: undefined as never,
    active: false,
    unread: false,
    copyLink: () => {},
    openProject: () => {},
    closeAgent: () => {},
    ...extra
  });
const provider = (tab: ReturnType<typeof view>) =>
  render(<>{tab.harnessMark}</>).container.querySelector('[data-provider]')?.getAttribute('data-provider');

describe('agentTabView harness', () => {
  it('shows distinct marks for Claude and Codex', () => {
    expect(provider(view('claude'))).toBe('claude-code');
    expect(provider(view('codex'))).toBe('codex');
  });

  it('shares the mark across posture and names posture and unread in order', () => {
    expect(provider(view('claude-resume'))).toBe(provider(view('claude')));
    const yolo = view('claude-yolo', { unread: true });
    expect(provider(yolo)).toBe('claude-code');
    expect(yolo.label).toBe('Agent one — Project P — Claude Code (YOLO) — Unread');
    expect(yolo.tooltip).toContain('Project P · Claude Code (YOLO) ·');
    expect(yolo.harness).toBe('Claude Code (YOLO)');
    expect(yolo.title).toBe('Agent one');
    expect(render(<>{yolo.harnessMark}</>).container.querySelector('.application-tab-harness--yolo')).toBeTruthy();
  });

  it('falls back without throwing for shell and unknown profiles', () => {
    const shell = view('shell');
    expect(shell.label).toBe('Agent one — Project P — Shell');
    expect(shell.harnessMark).toBeTruthy();
    const unknown = view('mystery');
    expect(unknown.harnessMark).toBeUndefined();
    expect(unknown.label).not.toMatch(/ — $/);
  });

  it('omits the harness from name and tooltip when the session has no profile', () => {
    const tab = view('');
    expect(tab.harness).toBeUndefined();
    expect(tab.harnessMark).toBeUndefined();
    expect(tab.label).toBe('Agent one — Project P');
    expect(tab.tooltip).toMatch(/^Agent one\nProject P · [^·]+$/);
  });

  it('names untitled agents and appends unread to the tooltip', () => {
    const tab = view('codex', {
      unread: true,
      session: { id: 's1', projectId: 'p', title: '', profile: 'codex', status: 'running' } as unknown as TerminalSession
    });
    expect(tab.title).toBe('Untitled agent');
    expect(tab.label).toBe('Untitled agent — Project P — Codex — Unread');
    expect(tab.tooltip).toMatch(/^Untitled agent\nProject P · Codex · .+ · Unread$/);
  });
});
