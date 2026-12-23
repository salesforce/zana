// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ExtensionsView, FollowUpsView, GoalsPanel } from './DeferredDestinations.js';

const modules = vi.hoisted(() => {
  function deferred() {
    let finish!: (value: unknown) => void;
    const pending = new Promise(resolve => { finish = resolve; });
    return { load: vi.fn(() => pending), finish };
  }
  return { plugins: deferred(), followUps: deferred(), goals: deferred() };
});
vi.mock('./extensions/ExtensionsView.js', () => modules.plugins.load());
vi.mock('./follow-ups/FollowUpsView.js', () => modules.followUps.load());
vi.mock('./project/GoalsPanel.js', () => modules.goals.load());
afterEach(cleanup);

it('only requests the active destination and preserves the shell and current page across rerenders', async () => {
  const shell = (page?: React.ReactNode) => <><nav>Sidebar</nav>{page}</>;
  const view = render(shell());
  const rail = screen.getByRole('navigation');
  const cases = [
    { View: ExtensionsView, entry: 'ExtensionsView', label: 'Plugins', css: 'extensions-panel', chunk: modules.plugins },
    { View: FollowUpsView, entry: 'FollowUpsView', label: 'Follow-ups', css: 'followups-panel', chunk: modules.followUps },
    { View: GoalsPanel, entry: 'GoalsPanel', label: 'Goals', css: 'scheduler-panel', chunk: modules.goals }
  ];
  for (const { View, entry, label, css, chunk } of cases) {
    expect(chunk.load).not.toHaveBeenCalled();
    view.rerender(shell(<View />));
    const placeholder = screen.getByRole('region', { name: label });
    expect(placeholder.getAttribute('aria-busy')).toBe('true');
    expect(placeholder.classList.contains(css)).toBe(true);
    await act(async () => { chunk.finish({ [entry]: () => <input aria-label={label} /> }); });
    const input = screen.getByRole('textbox', { name: label });
    view.rerender(shell(<View />));
    expect(screen.getByRole('navigation')).toBe(rail);
    expect(screen.getByRole('textbox', { name: label })).toBe(input);
    expect(screen.queryByRole('region', { name: label })).toBeNull();
    expect(chunk.load).toHaveBeenCalledOnce();
  }
  view.rerender(shell(<ExtensionsView />));
  expect(screen.getByRole('textbox', { name: 'Plugins' })).toBeTruthy();
  expect(modules.plugins.load).toHaveBeenCalledOnce();
});
