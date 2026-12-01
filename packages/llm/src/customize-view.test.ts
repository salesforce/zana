import { expect, it, vi } from 'vitest';
import type { LlmRunResult } from '@zana-ai/zcc-domain/llm';
import { createViewCustomizer, customizeViewPrompt } from './customize-view.js';

const vars = { request: 'Rename this view to Sales', view: JSON.stringify({ name: 'Sales', home: null, destinations: [], bots: [], canEditBots: false, showContext: null }) };
const result: LlmRunResult = { ok: true, text: '{"name":"Sales"}', ms: 1, provider: 'claude-cli' };

it('sends only the request and view, bounding editable prompt overrides and disabling tools', async () => {
  const run = vi.fn(async () => result);
  const entry = { ...customizeViewPrompt, timeoutMs: 100_000, maxOutputChars: 20_000, model: 'sonnet' };
  const customize = createViewCustomizer(() => entry, run, () => true);
  await expect(customize({ ...vars, arbitrary: true })).resolves.toEqual(result);
  expect(run).toHaveBeenCalledWith({ ...entry, timeoutMs: 60_000, maxOutputChars: 8_000, disableTools: true }, vars);
});

it('rejects missing prompts, empty requests, malformed layouts and over-limit input before inference', async () => {
  const run = vi.fn(async () => result);
  expect((await createViewCustomizer(() => null, run, () => true)(vars)).ok).toBe(false);
  const customize = createViewCustomizer(() => customizeViewPrompt, run, () => true);
  for (const input of [null, [], {}, { ...vars, request: ' ' }, { ...vars, request: 'x'.repeat(2_001) },
    { ...vars, view: 'null' }, { ...vars, view: '[]' }, { ...vars, view: 'bad' },
    { ...vars, view: JSON.stringify({ name: 'x'.repeat(49_152) }) }]) {
    expect((await customize(input)).ok).toBe(false);
  }
  const layout = JSON.parse(vars.view);
  for (const extra of [{ ...layout, connectionId: 'org-alias' },
    { ...layout, destinations: [{ id: 'd0', label: 'Inbox', canBeHome: true, fixedVisible: false, visible: true, href: '/private' }] },
    { ...layout, bots: [{ label: 'Scout', id: '/private', pinned: true }] }]) {
    expect((await customize({ ...vars, view: JSON.stringify(extra) })).ok).toBe(false);
  }
  expect(run).not.toHaveBeenCalled();
  // JSON.parse takes the last duplicate key; send only the parsed result to the provider.
  expect((await customize({ ...vars, view: vars.view.replace('{', '{"name":{"private":"old"},') })).ok).toBe(true);
  expect(run).toHaveBeenCalledWith(expect.anything(), vars);
});

it('accepts only aliases and display names for page authoring and preserves the original request', async () => {
  const suggestion = { ...result, text: '{"editPage":"p0"}' };
  const run = vi.fn(async (_entry: unknown, _input: typeof vars) => suggestion);
  const customize = createViewCustomizer(() => customizeViewPrompt, run, () => true);
  const inventory = JSON.parse(vars.view);
  const request = 'Add the owner to my Renewal Desk.';
  const view = JSON.stringify({ ...inventory, editablePages: [{ id: 'p0', label: 'Renewal Desk' }] });
  expect(await customize({ request, view })).toEqual(suggestion);
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ disableTools: true }), expect.objectContaining({ request }));
  expect(JSON.parse(run.mock.calls[0]![1].view)).toEqual(JSON.parse(view));
  for (const page of [{ id: 'plugin-private-id', label: 'Renewal Desk' }, { id: 'p0', label: 'Desk', projectId: 'secret' }]) {
    expect((await customize({ request, view: JSON.stringify({ ...inventory, editablePages: [page] }) })).ok).toBe(false);
  }
  expect(run).toHaveBeenCalledTimes(1);
  expect(customizeViewPrompt.systemPrompt).toContain('createPage');
  expect(customizeViewPrompt.systemPrompt).toContain('editPage');
});

it('releases busy slots after failures and keeps provider diagnostics off the renderer', async () => {
  const waiting: Array<(value: LlmRunResult) => void> = [];
  const run = vi.fn(() => new Promise<LlmRunResult>(resolve => waiting.push(resolve)));
  const customize = createViewCustomizer(() => customizeViewPrompt, run, () => true);
  const first = customize(vars), second = customize(vars);
  expect(await customize(vars)).toMatchObject({ ok: false, error: expect.stringMatching(/busy/i) });
  waiting[0]!({ ...result, ok: false, error: 'secret diagnostics', text: 'sensitive' });
  waiting[1]!(result);
  expect(await first).toMatchObject({ ok: false, text: '', error: expect.not.stringContaining('secret') });
  expect(await second).toEqual(result);
  run.mockRejectedValueOnce(new Error('private diagnostics'));
  expect(await customize(vars)).toMatchObject({ ok: false, error: expect.not.stringContaining('private') });
  run.mockResolvedValueOnce(result);
  expect(await customize(vars)).toEqual(result);
});
