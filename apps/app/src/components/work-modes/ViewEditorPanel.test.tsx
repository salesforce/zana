// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useContext, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ViewAiDraft, ViewAiOptions } from '../../lib/view-ai-customization.js';
import type { BrowserTabDeckProps } from '../thread/secondary-panel/BrowserTabDeck.js';
import { PanelAgentDraftContext, type PanelAgentDraftContextValue } from '../thread/secondary-panel/PanelAgentDraftContext.js';
import type { ThreadSecondaryPanel as SharedPanel } from '../thread/secondary-panel/ThreadSecondaryPanel.js';
import { ViewEditorPanel } from './ViewEditorPanel.js';
import { readViewEditorReply } from './view-editor-agent.js';

const state = vi.hoisted(() => ({ context: null as PanelAgentDraftContextValue | null }));
vi.mock('../../lib/app-surface.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/app-surface.js')>(),
  hasDesktopBridge: () => true
}));
vi.mock('../thread/secondary-panel/PanelAgentTab.js', () => ({
  PanelAgentTab({ threadId, onCreated }: { threadId?: string; onCreated(id: string): void }) {
    state.context = useContext(PanelAgentDraftContext);
    return threadId ? <p>Agent chat {threadId}</p>
      : <button onClick={() => onCreated('my-thread')}>Create agent conversation</button>;
  }
}));
vi.mock('../thread/secondary-panel/ThreadSecondaryPanel.js', () => ({
  ThreadSecondaryPanel: ({ children, onNewTab, onHide, state: panel }: React.ComponentProps<typeof SharedPanel>) => <aside>
    <button onClick={onNewTab}>New panel tab</button>
    <button onClick={onHide}>Hide right panel</button>
    <span data-testid="open-panel-tabs">{panel.tabs.map(tab => tab.title).join(', ')}</span>
    {children}
  </aside>
}));
vi.mock('../thread/secondary-panel/BrowserTabDeck.js', () => ({
  BrowserTabDeck: ({ activeBrowserTabId, onUpdate }: BrowserTabDeckProps) => activeBrowserTabId
    ? <button onClick={() => onUpdate({ tabId: activeBrowserTabId, url: 'https://example.com', title: null })}>Open test URL</button>
    : null
}));

const initial: ViewAiDraft = {
  name: 'Engineering', home: 'app:agents', pins: [], context: true,
  rows: [{ id: 'app:agents', label: 'Agents', icon: 'Bot', href: '/agents', available: true, visible: true }]
};
const options: ViewAiOptions = {
  provider: 'engineering', supportsRecordContext: false,
  directory: { bots: [], providers: [], errors: [], loading: false, refresh() {} }
};

function Editor() {
  const [draft, setDraft] = useState(initial);
  return <ViewEditorPanel viewId="engineering" title="Customize view" draft={draft} options={options} onApply={setDraft}>{showAgent => <>
    <button onClick={showAgent}>Customize with AI</button>
    <input aria-label="View name" value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
  </>}</ViewEditorPanel>;
}

function open() {
  render(<Editor />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
}

function request(): string {
  const prompt = state.context!.capturePromptContext()!;
  expect(prompt).toContain('Current View draft:');
  return /^VIEW_DRAFT_TOKEN: ([\da-f-]{36})$/m.exec(prompt)![1]!;
}

function reply(token: string, patch: string): string {
  return 'I have a change.\n```view-draft\n' + JSON.stringify({ token }).slice(0, -1) + ',"patch":' + patch + '}\n```';
}

afterEach(() => {
  cleanup();
  state.context = null;
  localStorage.clear();
});

describe('the View editor Agent panel', () => {
  it('opens the normal panel tools and resumes the existing agent after hiding it', () => {
    render(<Editor />);
    fireEvent.click(screen.getByRole('button', { name: 'Show right panel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open browser' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open test URL' }));
    expect(screen.getByTestId('open-panel-tabs').textContent).toContain('example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Customize with AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create agent conversation' }));
    fireEvent.click(screen.getByRole('button', { name: 'New panel tab' }));
    fireEvent.click(screen.getByRole('button', { name: 'Customize with AI' }));
    expect(screen.getByText('Agent chat my-thread')).toBeTruthy();
    expect(screen.getByTestId('open-panel-tabs').textContent?.match(/Agent/g)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Hide right panel' }));
    expect(screen.queryByText('Agent chat my-thread')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
    expect(screen.getByText('Agent chat my-thread')).toBeTruthy();
  });

  it('reviews a proposal and applies it to the current draft once', () => {
    open();
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'View name' });
    const token = request();
    act(() => state.context!.onAssistantReply(reply(crypto.randomUUID(), '{"name":"Untargeted"}')));
    expect(screen.queryByRole('button', { name: 'Apply to draft' })).toBeNull();
    const result = reply(token, '{"name":"Daily review"}');
    act(() => state.context!.onAssistantReply(result));
    expect(screen.getByRole('region', { name: 'Proposed View changes' }).textContent).toContain('Daily review');
    expect(field.value).toBe('Engineering');
    fireEvent.click(screen.getByRole('button', { name: 'Apply to draft' }));
    expect(field.value).toBe('Daily review');
    act(() => state.context!.onAssistantReply(result));
    expect(screen.queryByRole('button', { name: 'Apply to draft' })).toBeNull();
  });

  it('guards newer manual edits during and after a proposal', () => {
    open();
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'View name' });
    const pending = request();
    fireEvent.change(field, { target: { value: 'Edited by me' } });
    act(() => state.context!.onAssistantReply(reply(pending, '{"name":"First suggestion"}')));
    expect(screen.getByRole('status').textContent).toContain('draft changed');
    const current = request();
    act(() => state.context!.onAssistantReply(reply(current, '{"name":"Second suggestion"}')));
    fireEvent.change(field, { target: { value: 'My final edit' } });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Apply to draft' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('region', { name: 'Proposed View changes' })).toBeNull();
    expect(field.value).toBe('My final edit');
  });

  it('undoes a reviewed edit while the applied draft is current', () => {
    open();
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'View name' });
    const first = request();
    act(() => state.context!.onAssistantReply(reply(first, '{"name":"Daily review"}')));
    fireEvent.click(screen.getByRole('button', { name: 'Apply to draft' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo AI changes' }));
    expect(field.value).toBe('Engineering');
    expect(screen.getByRole('status').textContent).toBe('AI changes undone.');

    const next = request();
    act(() => state.context!.onAssistantReply(reply(next, '{"name":"Focus desk"}')));
    fireEvent.click(screen.getByRole('button', { name: 'Apply to draft' }));
    expect(field.value).toBe('Focus desk');
    fireEvent.change(field, { target: { value: 'My desk' } });
    expect(screen.queryByRole('button', { name: 'Undo AI changes' })).toBeNull();
  });

  it('rejects conflicting patch members and multiple fenced proposals', () => {
    open();
    const token = request();
    const repeated = reply(token, '{"name":"One","name":"Two"}');
    act(() => state.context!.onAssistantReply(repeated));
    expect(screen.getByRole('status').textContent).toContain('repeats a change');
    expect(readViewEditorReply(repeated + '\n' + repeated)).toBeUndefined();
    expect(readViewEditorReply('x'.repeat(65 * 1024))).toBeUndefined();
  });
});
