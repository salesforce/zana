// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useData, useInboxDetailedSummary } from '../store.js';
import { InboxSummaryModal } from './InboxSummaryModal.js';

afterEach(cleanup);

it('lets the user review and edit the suggested New Chat prompt for the resolved project', async () => {
  const data = useData.getState();
  const summary = useInboxDetailedSummary.getState();
  const project = { id: 'release', name: 'Release', path: '/release', createdAt: 1, lastActiveAt: 1 };
  const createTerminal = vi.fn().mockResolvedValue(null);
  useData.setState({ projects: [project], createTerminal });
  summary.setItem(project.id, { digest: { headline: 'Follow up', sections: [{
    title: 'Release work', points: [{ kind: 'attention', text: 'Check the build', projectId: project.id, suggestedPrompt: 'Review build' }]
  }] } });
  try {
    render(<InboxSummaryModal scopeProjectId={project.id} entries={[]} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spawn agent' }));
    expect(screen.getByText('New Chat in').textContent).toContain('Release');
    const prompt = screen.getByRole('textbox', { name: 'Prompt for the new chat' }) as HTMLTextAreaElement;
    expect(prompt.value).toBe('Review build');
    fireEvent.change(prompt, { target: { value: 'Check release 2.8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Spawn', exact: true }));
    await waitFor(() => expect(createTerminal).toHaveBeenCalledWith(project.id, 'claude', 80, 24, { prompt: 'Check release 2.8' }));
  } finally {
    useData.setState({ projects: data.projects, createTerminal: data.createTerminal });
    useInboxDetailedSummary.setState({ byScope: summary.byScope });
  }
});
