// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PromptsView } from './PromptsView.js';
import { entries } from '../../lib/settings-search/entries/prompts.js';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  availableProviders: vi.fn(async () => ['claude-cli']),
  onChanged: vi.fn(() => () => undefined),
  test: vi.fn()
}));
vi.mock('../../lib/product-client.js', () => ({
  product: { llmPrompts: { list: mocks.list, availableProviders: mocks.availableProviders, onChanged: mocks.onChanged, save: vi.fn(), delete: vi.fn(), test: mocks.test } }
}));

afterEach(cleanup);

describe('PromptsView settings-search targets', () => {
  it('renders every indexed prompts entry once a prompt is selected', async () => {
    mocks.list.mockResolvedValue([
      { id: 'builtin:tab-namer', label: 'Tab namer', source: 'builtin', provider: 'claude-cli', model: 'haiku', systemPrompt: 's', userTemplate: 'Name: {{prompt}}' }
    ]);
    const { container } = render(<PromptsView />);
    await waitFor(() => expect(screen.getByText('System prompt')).toBeTruthy());
    const rendered = new Set([...container.querySelectorAll('[data-settings-target]')].map((e) => e.getAttribute('data-settings-target')));
    for (const e of entries) expect(rendered, e.id).toContain(e.id);
  });

  it('shows the view customization prompt only while the experiment is enabled', async () => {
    const base = { source: 'builtin', provider: 'claude-cli', systemPrompt: 'Style', userTemplate: 'plain' };
    mocks.list.mockResolvedValue([{ ...base, id: 'builtin:customize-view', label: 'Customize view' }, { ...base, id: 'builtin:tab-namer', label: 'Tab namer' }]);
    const { rerender } = render(<PromptsView />);
    await screen.findByText('Tab namer');
    expect(screen.queryByText('Customize view')).toBeNull();
    rerender(<PromptsView customViewsEnabled />);
    fireEvent.click(screen.getByText('Customize view'));
    expect(screen.getByDisplayValue('Customize view')).toBeTruthy();
    rerender(<PromptsView />);
    expect(screen.queryByDisplayValue('Customize view')).toBeNull();
    expect(screen.getByDisplayValue('Tab namer')).toBeTruthy();
  });

  it('renders the intro target and the no-placeholder test panel', async () => {
    mocks.list.mockResolvedValue([
      { id: 'user:x', label: 'X', source: 'user', provider: 'claude-cli', systemPrompt: 's', userTemplate: 'plain' }
    ]);
    const { container } = render(<PromptsView />);
    await waitFor(() => expect(container.querySelector('[data-settings-target="prompts.test"]')).toBeTruthy());
    expect(container.textContent).toContain('to fill');
    expect(container.querySelector('[data-settings-target="prompts.intro"]')).toBeTruthy();
    expect(container.querySelector('[data-settings-target="prompts.test"]')).toBeTruthy();
  });

  it('shows the fairy spinner while a test run is in flight', async () => {
    mocks.list.mockResolvedValue([
      { id: 'user:x', label: 'X', source: 'user', provider: 'claude-cli', systemPrompt: 's', userTemplate: 'plain' }
    ]);
    let finish!: (value: unknown) => void;
    mocks.test.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { container } = render(<PromptsView />);
    const button = await screen.findByRole('button', { name: 'Test' });
    expect(button.querySelector('.fairy-spinner')).toBeNull();
    fireEvent.click(button);
    const running = await screen.findByRole('button', { name: 'Running…' });
    expect(running.querySelector('svg.fairy-spinner.prompts-spin')).toBeTruthy();
    await act(async () => { finish({ ok: true, text: 'done', provider: 'claude-cli', ms: 1 }); });
    expect(container.querySelector('.fairy-spinner')).toBeNull();
  });
});
