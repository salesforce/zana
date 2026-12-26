// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PromptsView } from './PromptsView.js';
import { entries } from '../../lib/settings-search/entries/prompts.js';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  providers: vi.fn(async (): Promise<unknown[]> => [{ id: 'claude-cli', available: true }]),
  onChanged: vi.fn(() => () => undefined),
  test: vi.fn(),
  save: vi.fn(async (_entry: unknown) => undefined),
  remove: vi.fn(async (_id: string) => undefined)
}));
vi.mock('../../lib/product-client.js', () => ({
  product: { llmPrompts: { list: mocks.list, providers: mocks.providers, onChanged: mocks.onChanged, save: mocks.save, delete: mocks.remove, test: mocks.test } }
}));

afterEach(() => {
  cleanup();
  mocks.providers.mockReset().mockResolvedValue([{ id: 'claude-cli', available: true }]);
});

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

  it('shows the view customization prompt by default', async () => {
    const base = { source: 'builtin', provider: 'claude-cli', systemPrompt: 'Style', userTemplate: 'plain' };
    mocks.list.mockResolvedValue([{ ...base, id: 'builtin:customize-view', label: 'Customize view' }, { ...base, id: 'builtin:tab-namer', label: 'Tab namer' }]);
    render(<PromptsView />);
    fireEvent.click(await screen.findByText('Customize view'));
    expect(screen.getByDisplayValue('Customize view')).toBeTruthy();
    expect(screen.getByText(/OPENAI_API_KEY.*GEMINI_API_KEY/)).toBeTruthy();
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

  it.each([
    [{ id: 'codex', available: true }, 'Codex login', false],
    [{ id: 'codex', available: true, reason: 'unverified' }, 'Codex login — login checked on first use', false],
    [{ id: 'codex', available: false, reason: 'no-login' }, 'Codex login — no Codex login found', true],
    [{ id: 'codex', available: false }, 'Codex login — unavailable', true],
    [{ id: 'openai', available: false, reason: 'no-api-key' }, 'OpenAI — no API key', true]
  ])('offers a provider only when it can run: %o', async (status, label, disabled) => {
    // Once on mount and again when the picker opens.
    mocks.providers.mockResolvedValue([{ id: 'claude-cli', available: true }, status]);
    mocks.list.mockResolvedValue([
      { id: 'user:x', label: 'X', source: 'user', provider: 'claude-cli', systemPrompt: 's', userTemplate: 'plain' }
    ]);
    render(<PromptsView />);
    fireEvent.click(await screen.findByRole('button', { name: /^Provider/ }));
    const option = await screen.findByRole('option', { name: label });
    expect(option.getAttribute('aria-disabled') === 'true' || (option as HTMLButtonElement).disabled === true).toBe(disabled);
    const unsupported = screen.getByRole('option', { name: /^OpenCode — not available/ });
    expect(unsupported.getAttribute('aria-disabled') === 'true' || (unsupported as HTMLButtonElement).disabled).toBe(true);
  });

  it('says checking until main answers and unavailable when it cannot', async () => {
    mocks.list.mockResolvedValue([
      { id: 'user:x', label: 'X', source: 'user', provider: 'claude-cli', systemPrompt: 's', userTemplate: 'plain' }
    ]);
    const labels = async () => {
      fireEvent.click(await screen.findByRole('button', { name: /^Provider/ }));
      return (await screen.findAllByRole('option')).map((option) => option.textContent ?? '');
    };
    const shipped = ['Codex login', 'OpenAI', 'Gemini'];
    const expectState = (rows: string[], state: string) => {
      for (const name of shipped) expect(rows.some((row) => row.includes(`${name} — ${state}`)), name).toBe(true);
      expect(rows.filter((row) => row.includes('coming soon'))).toEqual([expect.stringContaining('Anthropic SDK')]);
    };

    let fail!: (error: Error) => void;
    mocks.providers.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    render(<PromptsView />);
    expectState(await labels(), 'checking…');
    await act(async () => { fail(new Error('ipc')); });
    expectState(screen.getAllByRole('option').map((option) => option.textContent ?? ''), 'unavailable');
    cleanup();

    // Main's own fallback reports only Claude.
    mocks.providers.mockResolvedValueOnce([{ id: 'claude-cli', available: true }]);
    render(<PromptsView />);
    await act(async () => {});
    expectState(await labels(), 'unavailable');
  });

  it('offers Codex when the picker is reopened after a login, then saves it', async () => {
    mocks.list.mockResolvedValue([
      { id: 'user:x', label: 'X', source: 'user', provider: 'claude-cli', systemPrompt: 's', userTemplate: 'plain' }
    ]);
    const claude = { id: 'claude-cli', available: true };
    mocks.providers.mockResolvedValue([claude, { id: 'codex', available: false, reason: 'no-login' }]);
    render(<PromptsView />);
    const trigger = await screen.findByRole('button', { name: /^Provider/ });
    fireEvent.click(trigger);
    expect((await screen.findByRole('option', { name: 'Codex login — no Codex login found' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();

    mocks.providers.mockResolvedValue([claude, { id: 'codex', available: true }]);
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('option', { name: 'Codex login' }));
    mocks.save.mockRejectedValueOnce(new Error('disk full'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/disk full/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'user:x', provider: 'codex' }));
  });
});
