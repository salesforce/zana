/**
 * @vitest-environment happy-dom
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThreadPanelOwnerProvider } from '../../../plugins/thread-panel-owner.js';
import { ConversationRow } from './ConversationRow.js';

const layout = vi.hoisted(() => ({ compact: false }));
vi.mock('../../../hooks/useCompactLayout.js', () => ({ useCompactLayout: () => layout.compact }));

const editMessage = vi.fn(async (_threadId: string, _body: unknown) => ({ ok: true }));

    vi.mock('../../../lib/product-client.js', () => ({
      product: {
        threads: {
          editMessage: (threadId: string, body: unknown) => editMessage(threadId, body),
          createQueuedMessage: vi.fn(async () => ({ ok: true })),
          fork: vi.fn(async () => ({ ok: true })),
          hostFileContent: vi.fn(async () => ({
            content: 'abc',
            encoding: 'base64',
            contentType: 'image/png'
          }))
        }
      }
    }));

const openPluginPanel = vi.hoisted(() => vi.fn(() => true));
vi.mock('../../../plugins/plugin-thread-panel.js', () => ({ openPluginThreadPanel: openPluginPanel }));

const pluginMessageActions = vi.hoisted(() => ({
  current: [] as Array<{
    pluginId: string;
    id: string;
    title: string;
    icon?: string;
    generation: number;
    run: (context: {
      threadId: string;
      message: { text: string };
      selectedText?: string;
      openPanel: (options: { actionId: string }) => boolean;
    }) => void;
  }>
}));

const EMPTY_DIRECTIVES: unknown[] = [];

vi.mock('../../../plugins/plugin-slots.js', () => ({
  subscribePluginSlots: (listener: () => void) => {
    listener();
    return () => undefined;
  },
  listMessageActions: () => pluginMessageActions.current,
  listMessageDirectives: () => EMPTY_DIRECTIVES
}));

const userRow = {
  threadId: 't1',
  turnId: 'turn-1',
  sourceSeqStart: 1,
  sourceSeqEnd: 1,
  startedAt: 1,
  createdAt: 1,
  id: 'u-edit',
  kind: 'conversation' as const,
  role: 'user' as const,
  text: 'hello',
  attachments: null,
  initiator: 'user' as const,
  senderThreadId: null,
  systemMessageKind: 'unlabeled' as const,
  systemMessageSubject: null,
  turnRequest: { isGrouped: false, kind: 'message' as const, status: 'accepted' as const },
  mentions: []
};

function openMessageEditor() {
  fireEvent.click(screen.getByRole('button', { name: 'More message actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Edit message' }));
}

describe('pinned desktop prompts', () => {
  afterEach(cleanup);
  it('keeps attachment counts out of the searchable message and dismisses the preview', () => {
    const { container } = render(<div className="thread-detail-timeline"><div className="thread-timeline-item">
      <ConversationRow row={{ ...userRow, attachments: {
        localFiles: 1, localFilePaths: ['/tmp/one.txt'], localImages: 0, webImages: 0
      } }} />
    </div></div>);
    const toggle = container.querySelector<HTMLButtonElement>('.thread-prompt-summary button')!;
    expect(toggle.getAttribute('aria-label')).toContain('hello, 1 attachment');
    expect(toggle.querySelector('[data-excerpt]')?.getAttribute('data-excerpt')).toBe('hello');
    expect(screen.getByTestId('thread-user-text').contains(toggle)).toBe(false);
    const open = () => {
      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
    };
    open();
    fireEvent.keyDown(toggle, { key: 'Escape' });
    expect(document.activeElement).toBe(toggle);
    open();
    fireEvent.pointerDown(document.body);
    open();
    fireEvent.scroll(container.firstElementChild!);
    open();
    fireEvent.focusIn(document.body);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('does not label a steer or mobile preview as a pinned prompt', () => {
    const { container, rerender } = render(<ConversationRow row={{ ...userRow,
      turnRequest: { ...userRow.turnRequest, kind: 'steer' } }} />);
    expect(container.querySelector('.thread-prompt-summary')).toBeNull();
    layout.compact = true;
    try {
      rerender(<ConversationRow row={{ ...userRow }} />);
      expect(container.querySelector('.thread-prompt-summary')).toBeNull();
    } finally { layout.compact = false; }
  });
});

describe('ConversationRow message edit', () => {
  afterEach(() => {
    cleanup();
    editMessage.mockClear();
  });

  it('opens a themed editor and hides the hover action icons', () => {
    render(
      <ConversationRow
        threadId="t1"
        threadIdle
        onCopy={() => undefined}
        row={userRow}
      />
    );
    expect(screen.queryByTestId('thread-message-edit')).toBeNull();
    openMessageEditor();
    const form = screen.getByTestId('thread-message-edit');
    expect(form.className).toBe('thread-message-edit');
    expect(form.querySelector('.thread-message-edit-actions')).not.toBeNull();
    expect(form.querySelector('button.btn.primary')?.textContent).toBe('Save');
    expect(form.querySelector('button.btn:not(.primary)')?.textContent).toBe('Cancel');
    expect((screen.getByLabelText('Edit message') as HTMLTextAreaElement).value).toBe('hello');
    expect(screen.getByTestId('thread-user-text').className).toContain('is-editing');
    expect(screen.queryByTestId('thread-message-action-bar')).toBeNull();
    expect(screen.queryByTestId('thread-edit-message')).toBeNull();
  });

  it('cancels with Escape and restores the original text', () => {
    render(
      <ConversationRow
        threadId="t1"
        threadIdle
        onCopy={() => undefined}
        row={userRow}
      />
    );
    openMessageEditor();
    const textarea = screen.getByLabelText('Edit message') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'changed' } });
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(screen.queryByTestId('thread-message-edit')).toBeNull();
    expect(screen.getByRole('button', { name: 'More message actions' })).toBeTruthy();
    openMessageEditor();
    expect((screen.getByLabelText('Edit message') as HTMLTextAreaElement).value).toBe('hello');
  });

  it('cancels from the Cancel button', () => {
    render(
      <ConversationRow
        threadId="t1"
        threadIdle
        onCopy={() => undefined}
        row={userRow}
      />
    );
    openMessageEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('thread-message-edit')).toBeNull();
    expect(screen.getByRole('button', { name: 'More message actions' })).toBeTruthy();
  });

  it('saves with Cmd+Enter', async () => {
    render(
      <ConversationRow
        threadId="t1"
        threadIdle
        onCopy={() => undefined}
        row={userRow}
      />
    );
    openMessageEditor();
    fireEvent.change(screen.getByLabelText('Edit message'), { target: { value: 'from keyboard' } });
    fireEvent.keyDown(screen.getByLabelText('Edit message'), { key: 'Enter', metaKey: true });
    await waitFor(() => {
      expect(editMessage).toHaveBeenCalledWith('t1', expect.objectContaining({
        input: [{ type: 'text', text: 'from keyboard', mentions: [] }]
      }));
    });
  });

  it('saves the draft through editMessage', async () => {
    render(
      <ConversationRow
        threadId="t1"
        threadIdle
        onCopy={() => undefined}
        row={userRow}
      />
    );
    openMessageEditor();
    fireEvent.change(screen.getByLabelText('Edit message'), { target: { value: 'updated hello' } });
    fireEvent.submit(screen.getByTestId('thread-message-edit'));
    await waitFor(() => {
      expect(editMessage).toHaveBeenCalledWith('t1', {
        operationId: 'u-edit',
        expectedRequestSequence: 1,
        input: [{ type: 'text', text: 'updated hello', mentions: [] }]
      });
    });
    await waitFor(() => {
      expect(screen.queryByTestId('thread-message-edit')).toBeNull();
    });
  });
});

const assistantRow = {
  ...userRow,
  id: 'a-1',
  role: 'assistant' as const,
  text: 'whole message text',
  sourceSeqEnd: 42,
  initiator: 'agent' as const,
  mentions: undefined
};

describe('ConversationRow browser activity', () => {
  afterEach(cleanup);
  const title = 'Requested final regression test';
  const marker = '::browser-complete{title="' + title + '"}';

  it.each([true, false])('shows a muted browser caption with no raw marker (streaming=%s)', (streaming) => {
    const onCopy = vi.fn();
    render(<ConversationRow row={{ ...assistantRow, text: marker }} streaming={streaming} onCopy={onCopy} />);
    const caption = screen.getByText(title);
    expect(caption.classList.contains('thread-timeline-title')).toBe(true);
    expect(caption.parentElement?.querySelector('.lucide-globe')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByTestId('thread-assistant-text').textContent).not.toContain('::browser-complete');
    if (!streaming) {
      fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));
      expect(onCopy).toHaveBeenCalledWith(title);
    }
  });

  it('renders escaped quotes and Markdown as plain caption text', () => {
    const text = '::browser-complete{title="Checked \\"Docs\\" and [links](https://example.com)"}\r\n';
    render(<ConversationRow row={{ ...assistantRow, text }} />);
    expect(screen.getByText('Checked "Docs" and [links](https://example.com)')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each([
    [userRow, marker],
    [assistantRow, '~~~\n' + marker + '\n~~~'],
    [assistantRow, 'Example ' + marker],
    [assistantRow, '    ' + marker],
    [assistantRow, '::browser-complete{title="   "}'],
    [assistantRow, '::browser-complete{title="Incomplete'],
    [assistantRow, '::browser-complete{title="First" other="Second"}']
  ] as const)('leaves examples and invalid markers literal (%s, %s)', (row, text) => {
    const { container } = render(<ConversationRow row={{ ...row, text }} />);
    expect(container.textContent).toContain('::browser-complete');
    expect(container.querySelector('.thread-timeline-work-glyph')).toBeNull();
  });
});

describe('ConversationRow plugin message actions', () => {
  afterEach(() => {
    cleanup();
    pluginMessageActions.current = [];
    vi.unstubAllGlobals();
  });

  it.each(['inline', 'overflow'])('passes selectedText from a plugin action in the %s layout', (layout) => {
    const run = vi.fn();
    pluginMessageActions.current = [{
      pluginId: 'demo',
      id: 'reply',
      title: 'Reply in side chat',
      generation: 1,
      run
    }];
    vi.stubGlobal('getSelection', () => ({ toString: () => 'just this part' }));
    render(
      <ConversationRow
        threadId="t1"
        threadIdle
        onCopy={() => undefined}
        row={assistantRow}
        postHeader={layout === 'overflow' ? (toolbar => <header>{toolbar}</header>) : undefined}
      />
    );
    if (layout === 'overflow') {
      fireEvent.click(screen.getByRole('button', { name: 'More message actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Reply in side chat' }));
    } else {
      fireEvent.click(screen.getByLabelText('Reply in side chat'));
    }
    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      selectedText: 'just this part',
      message: expect.objectContaining({ text: 'whole message text', sourceSeqEnd: 42 })
    }));
  });

  it.each([true, false])('reveals an embedded reply only after its message panel opens (%s)', opened => {
    const reveal = vi.fn();
    openPluginPanel.mockReturnValueOnce(opened);
    pluginMessageActions.current = [{
      pluginId: 'demo', id: 'notes', title: 'Notes', generation: 1, icon: 'Notebook',
      run: ({ openPanel }) => { openPanel({ actionId: 'notes' }); }
    }];
    render(<ThreadPanelOwnerProvider ownerId="reply" revealPanel={reveal}>
      <ConversationRow threadId="reply" row={assistantRow} />
    </ThreadPanelOwnerProvider>);
    fireEvent.click(screen.getByLabelText('Notes'));
    expect(openPluginPanel).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'reply' }));
    expect(reveal).toHaveBeenCalledTimes(opened ? 1 : 0);
  });

  it('opens a plugin action panel with no selected text and no thread context', () => {
    const run = vi.fn(({ openPanel }: Parameters<(typeof pluginMessageActions.current)[number]['run']>[0]) =>
      openPanel({ actionId: 'notes' })
    );
    pluginMessageActions.current = [{ pluginId: 'demo', id: 'notes', title: 'Notes', icon: 'Notebook', generation: 1, run }];
    vi.stubGlobal('getSelection', () => ({ toString: () => '  ' }));
    render(<ConversationRow row={assistantRow} />);
    fireEvent.click(screen.getByLabelText('Notes'));
    expect(run.mock.calls[0]?.[0]).toMatchObject({ threadId: '', message: { threadId: '' } });
    expect(run.mock.calls[0]?.[0]).not.toHaveProperty('selectedText');
    expect(openPluginPanel).toHaveBeenCalledWith(expect.objectContaining({ threadId: null, actionId: 'notes', params: null }));
  });

  it('hides plugin message actions when includePluginMessageActions is false', () => {
    pluginMessageActions.current = [{
      pluginId: 'demo',
      id: 'reply',
      title: 'Reply in side chat',
      generation: 1,
      run: vi.fn()
    }];
    render(
      <ConversationRow
        threadId="t1"
        threadIdle
        onCopy={() => undefined}
        row={assistantRow}
        includePluginMessageActions={false}
        messageActions={[{
          id: 'send-to-main',
          title: 'Send to main thread',
          roles: ['assistant'],
          run: () => undefined
        }]}
      />
    );
    expect(screen.queryByLabelText('Reply in side chat')).toBeNull();
    expect(screen.getByTestId('thread-chat-message-action-send-to-main')).toBeTruthy();
  });

  it('opens an attached image in a modal', () => {
    render(
      <ConversationRow
        projectId="proj-1"
        onCopy={() => undefined}
        row={{
          ...userRow,
          id: 'u-img',
          text: '',
          attachments: {
            webImages: 0,
            localImages: 1,
            localFiles: 0,
            imageUrls: [],
            localImagePaths: ['shot-1.png'],
            localFilePaths: []
          }
        }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'shot-1.png' }));
    const dialog = screen.getByRole('dialog', { name: 'shot-1.png' });
    expect(dialog.className).toContain('thread-image-modal');
    expect(dialog.querySelector('img')?.getAttribute('src'))
      .toContain('/api/v1/projects/proj-1/attachments/content?path=shot-1.png');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'shot-1.png' })).toBeNull();
  });

  it('opens a markdown image in a modal', () => {
    render(
      <ConversationRow
        onCopy={() => undefined}
        row={{
          ...userRow,
          text: '![cat](https://example.com/cat.png)'
        }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'View cat' }));
    expect(screen.getByRole('dialog', { name: 'cat' })).toBeTruthy();
    expect(screen.getByRole('dialog').querySelector('img')?.getAttribute('src'))
      .toBe('https://example.com/cat.png');
  });

  it('navigates attached images in the lightbox gallery', () => {
    render(
      <ConversationRow
        projectId="proj-1"
        onCopy={() => undefined}
        row={{
          ...userRow,
          id: 'u-gallery',
          text: '',
          attachments: {
            webImages: 0,
            localImages: 2,
            localFiles: 0,
            imageUrls: [],
            localImagePaths: ['shot-1.png', 'shot-2.png'],
            localFilePaths: []
          }
        }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'shot-1.png' }));
    expect(screen.getByTestId('thread-image-lightbox-count').textContent).toBe('1 of 2');
    fireEvent.click(screen.getByRole('button', { name: 'Next image' }));
    expect(screen.getByRole('dialog', { name: 'shot-2.png' })).toBeTruthy();
    expect(screen.getByTestId('thread-image-lightbox-count').textContent).toBe('2 of 2');
  });
});

describe('ConversationRow request labels', () => {
  afterEach(() => {
    cleanup();
  });

  it('does not label an in-flight first message as Pending', () => {
    render(
      <ConversationRow
        onCopy={() => undefined}
        row={{
          ...userRow,
          turnRequest: { isGrouped: false, kind: 'message', status: 'pending' }
        }}
      />
    );
    expect(screen.queryByTestId('thread-message-request-label')).toBeNull();
  });

  it.each(['message', 'steer'] as const)('labels a cancelled %s without calling it rejected', kind => {
    render(<ConversationRow row={{ ...userRow, turnRequest: { isGrouped: false, kind, status: 'cancelled' } }} />);
    expect(screen.getByTestId('thread-message-request-label').textContent).toBe(kind === 'steer' ? 'Steer cancelled' : 'Cancelled');
  });

  it('labels a rejected message and a steer', () => {
    const { rerender } = render(
      <ConversationRow
        onCopy={() => undefined}
        row={{
          ...userRow,
          turnRequest: { isGrouped: false, kind: 'message', status: 'rejected' }
        }}
      />
    );
    expect(screen.getByTestId('thread-message-request-label').textContent).toBe('Rejected');
    rerender(
      <ConversationRow
        onCopy={() => undefined}
        row={{
          ...userRow,
          turnRequest: { isGrouped: false, kind: 'steer', status: 'pending' }
        }}
      />
    );
    expect(screen.getByTestId('thread-message-request-label').textContent).toBe('Steer');
    rerender(
      <ConversationRow
        onCopy={() => undefined}
        row={{
          ...userRow,
          turnRequest: { isGrouped: false, kind: 'steer', status: 'rejected' }
        }}
      />
    );
    expect(screen.getByTestId('thread-message-request-label').textContent).toBe('Steer rejected');
  });
});

describe('ConversationRow mobile previews', () => {
  afterEach(() => { cleanup(); layout.compact = false; vi.restoreAllMocks(); });

  it('keeps the full text for copying, expands once, and leaves editing unclipped', () => {
    layout.compact = true;
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(72);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200);
    const text = 'A long user message. '.repeat(220) + 'Last instruction.';
    const onCopy = vi.fn();
    const onMessageExpand = vi.fn();
    render(<ConversationRow row={{ ...userRow, text }} threadId="t1" threadIdle onCopy={onCopy} onMessageExpand={onMessageExpand} />);
    expect(screen.getAllByRole('button', { name: 'Show more' })).toHaveLength(1);
    expect(screen.queryByText(/Last instruction/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));
    expect(onCopy).toHaveBeenCalledWith(text);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(onMessageExpand).toHaveBeenCalledOnce();
    expect(screen.getByText(/Last instruction/)).toBeTruthy();
    openMessageEditor();
    expect(screen.getByLabelText('Edit message').closest('.mobile-message-preview')).toBeNull();
    expect((screen.getByLabelText('Edit message') as HTMLTextAreaElement).value).toBe(text);
  });

  it('reveals a mobile search result, never collapses assistant replies, and caps huge desktop prompts', () => {
    const text = 'Long message. '.repeat(320) + 'Hidden search match.';
    layout.compact = true;
    const { container, rerender } = render(<ConversationRow row={{ ...userRow, text }} forceExpanded />);
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy();
    expect(screen.getByText(/Hidden search match/)).toBeTruthy();
    rerender(<ConversationRow key="assistant" row={{ ...assistantRow, text }} />);
    expect(container.querySelector('.mobile-message-preview')).toBeNull();
    expect(screen.queryByTestId('thread-message-overflow')).toBeNull();
    expect(screen.getByText(/Hidden search match/)).toBeTruthy();
    layout.compact = false;
    rerender(<ConversationRow key="desktop" row={{ ...userRow, text }} />);
    expect(container.querySelector('.mobile-message-preview')).toBeNull();
    expect(screen.queryByText(/Hidden search match/)).toBeNull();
    fireEvent.click(screen.getByTestId('thread-message-overflow'));
    expect(screen.getByText(/Hidden search match/)).toBeTruthy();
    expect(screen.getByTestId('thread-message-overflow').getAttribute('aria-expanded')).toBe('true');
  });
});

describe('ConversationRow desktop prompt collapse', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('shows the toggle only when the rendered prompt is taller than the clamp', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    const { container, unmount } = render(<ConversationRow row={{ ...userRow, text: 'A short prompt.' }} />);
    expect(screen.queryByTestId('thread-message-overflow')).toBeNull();
    expect(container.querySelector('.thread-message-collapsible')?.getAttribute('data-collapsed')).toBe('true');
    unmount();
    height.mockReturnValue(400);
    const view = render(<ConversationRow row={{ ...userRow, text: 'Line\n'.repeat(40) }} />);
    const toggle = screen.getByTestId('thread-message-overflow');
    expect(toggle.textContent).toBe('Show more');
    expect(view.container.querySelector('.thread-message-collapsible')?.getAttribute('data-overflowing')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.textContent).toBe('Show less');
    expect(view.container.querySelector('.thread-message-collapsible')?.hasAttribute('data-collapsed')).toBe(false);
    expect(screen.getByTestId('thread-message-overflow')).toBe(toggle);
    fireEvent.click(screen.getByTestId('thread-message-overflow'));
    expect(screen.getByTestId('thread-message-overflow').textContent).toBe('Show more');
  });

  it('does not clamp assistant replies however tall they render', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(4000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    const { container } = render(<ConversationRow row={{ ...assistantRow, text: 'Paragraph.\n\n'.repeat(80) }} />);
    expect(screen.queryByTestId('thread-message-overflow')).toBeNull();
    expect(container.querySelector('.thread-message-collapsible')).toBeNull();
  });
});

it('renders recorded context as a compact inspectable snapshot',async()=>{
 const {contextReferencePrompt}=await import('@zana-ai/zcc-domain/thread-runtime');
 const reference={version:1 as const,label:'Passage',text:'exact original paragraph'};
 const block=contextReferencePrompt(reference);
 render(<ConversationRow row={{...userRow,text:'Explain '+block+' please',references:[{start:8,end:8+block.length,reference}]}} />);
 expect(screen.getByTestId('thread-user-text').textContent).not.toContain(reference.text);
 fireEvent.click(screen.getByRole('button',{name:'Inspect Passage'}));
 expect(screen.getByRole('dialog').textContent).toContain(reference.text);
 expect(screen.queryByRole('button',{name:'Remove Passage'})).toBeNull();
});

it('retains unchanged snapshots when editing surrounding text and when expanding a saved message', async () => {
  const {contextReferencePrompt} = await import('@zana-ai/zcc-domain/thread-runtime');
  const reference = {version: 1 as const, label: 'Saved passage', text: 'exact original'};
  const block = contextReferencePrompt(reference);
  const text = 'Before '+block;
  const references = [{start: 7, end: text.length, reference}];
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
  const view = render(<ConversationRow threadId="t1" threadIdle row={{...userRow, text, references}} />);
  fireEvent.click(screen.getAllByRole('button', {name: 'Show more'}).at(-1)!);
  expect(screen.getByRole('button', {name: 'Inspect Saved passage'})).toBeTruthy();
  openMessageEditor();
  fireEvent.change(screen.getByLabelText('Edit message'), {target: {value: 'Prefix '+text}});
  fireEvent.submit(screen.getByTestId('thread-message-edit'));
  await waitFor(() => expect(editMessage).toHaveBeenCalledWith('t1', expect.objectContaining({input: [expect.objectContaining({references: [{start: 14, end: text.length+7, reference}]})]})));
  view.unmount();
  vi.restoreAllMocks();
});

describe('ConversationRow preview buttons', () => {
  afterEach(() => cleanup());
  const assistant = (text: string, extra: Record<string, unknown> = {}) => ({
    ...userRow, id: 'a-1', role: 'assistant' as const, text, ...extra
  });
  const buttons = () => screen.queryAllByTestId('thread-open-file-preview');

  it('offers Preview for workspace-relative paths', () => {
    render(<ConversationRow threadId="t1" onCopy={() => undefined} row={assistant('docs/notes.md')} />);
    expect(buttons()).toHaveLength(1);
  });

  it('hides Preview for an absolute path outside the row preview roots', () => {
    render(<ConversationRow threadId="t1" onCopy={() => undefined} row={assistant('/Users/x/secret/notes.md', { previewRoots: ['/Users/x/project'] })} />);
    expect(buttons()).toHaveLength(0);
  });

  it('hides Preview for an absolute path when the row has no roots', () => {
    render(<ConversationRow threadId="t1" onCopy={() => undefined} row={assistant('/Users/x/secret/notes.md')} />);
    expect(buttons()).toHaveLength(0);
  });

  it('offers Preview for an absolute path inside a row preview root', () => {
    render(<ConversationRow threadId="t1" onCopy={() => undefined} row={assistant('/Users/x/project/notes.md', { previewRoots: ['/Users/x/project'] })} />);
    expect(buttons()).toHaveLength(1);
  });

  it('offers Preview for a Windows drive-letter path inside a row preview root', () => {
    render(<ConversationRow threadId="t1" onCopy={() => undefined} row={assistant('C:\\proj\\notes.md', { previewRoots: ['C:\\proj'] })} />);
    expect(buttons()).toHaveLength(1);
  });

  it('renders a row without text and without roots without offering Preview', () => {
    render(<ConversationRow threadId="t1" onCopy={() => undefined} row={assistant('', { text: undefined })} />);
    expect(buttons()).toHaveLength(0);
  });

  it('does not accept a sibling directory sharing the root prefix', () => {
    render(<ConversationRow threadId="t1" onCopy={() => undefined} row={assistant('/Users/x/project-evil/notes.md', { previewRoots: ['/Users/x/project'] })} />);
    expect(buttons()).toHaveLength(0);
  });

  it('exempts user attachments even when outside the preview roots', () => {
    render(
      <ConversationRow
        threadId="t1"
        onCopy={() => undefined}
        row={{
          ...userRow,
          text: '',
          previewRoots: ['/Users/x/project'],
          attachments: {
            webImages: 0, localImages: 0, localFiles: 1, imageUrls: [], localImagePaths: [],
            localFilePaths: ['/Users/x/.zcc/attachments/p1/report.md']
          }
        }}
      />
    );
    expect(buttons()).toHaveLength(1);
  });
});

describe('ConversationRow peer messages', () => {
  afterEach(() => { cleanup(); });
  it('renders an attributed peer message body without exposing its transport envelope', () => {
    render(<ConversationRow row={{ ...userRow, initiator: 'agent', senderThreadId: 'source',
      text: '[zcc message from thread:source; hops:1; kind:thread]\nPeer: Reviewer\nPlease inspect the parser.' }} />);
    expect(screen.getByRole('link', { name: 'Reviewer' }).getAttribute('href')).toBe('/threads/source');
    expect(screen.getByText('Please inspect the parser.')).toBeTruthy();
    expect(screen.queryByText(/hops:1/)).toBeNull();
    // Same bot-style header as plugin-attributed messages.
    const header = screen.getByTestId('thread-message-source');
    expect(header.dataset.sourceKind).toBe('thread');
    expect(header.querySelector('.thread-message-source-detail')?.textContent).toBe('messaged');
    expect(screen.queryByTestId('thread-peer-message-source')).toBeNull();
    expect(screen.queryByTestId('thread-message-request-label')).toBeNull();
  });

  it('renders a CLI Agent peer message with the bot-style header and no thread link', () => {
    const { container } = render(<ConversationRow row={{ ...userRow, initiator: 'agent', senderThreadId: 'cli-1',
      text: '[zcc message from thread:cli-1; hops:1; kind:cli-agent]\nPeer: Builder\nDone.' }} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.querySelector('.thread-message-source-label')?.textContent).toBe('Builder');
    expect(container.querySelector('.thread-message-source-detail')?.textContent).toBe('CLI Agent');
    expect(container.querySelector('.thread-timeline-row')?.className).toContain('is-sourced');
  });
});

describe('ConversationRow message source', () => {
  afterEach(() => { cleanup(); window.history.replaceState({}, '', '/'); });
  const botSource = { pluginId: 'bots', kind: 'bot' as const, label: 'demo Tester', color: '#7c5cff', detail: 'replied' };

  it('renders an attributed bot header instead of a user prompt', () => {
    const { container } = render(
      <ConversationRow threadId="t1" threadIdle onCopy={() => undefined}
        row={{ ...userRow, text: 'Hi from the bot', messageSource: botSource,
          turnRequest: { isGrouped: false, kind: 'steer', status: 'accepted' } }} />
    );
    const header = screen.getByTestId('thread-message-source');
    expect(header.dataset.sourceKind).toBe('bot');
    expect(header.querySelector('.thread-message-source-avatar')?.textContent).toBe('D');
    expect(header.querySelector('.thread-message-source-label')?.tagName).toBe('SPAN');
    expect(header.querySelector('.thread-message-source-kind')?.textContent).toBe('Bot');
    expect(header.querySelector('.thread-message-source-detail')?.textContent).toBe('replied');
    const row = container.querySelector('.thread-timeline-row') as HTMLElement;
    expect(row.className).toContain('is-sourced');
    expect(row.style.getPropertyValue('--message-source-color')).toBe('#7c5cff');
    expect(screen.queryByTestId('thread-message-request-label')).toBeNull();
    expect(screen.queryByTestId('thread-edit-message')).toBeNull();
  });

  it('links a thread source in-app and ignores an invalid colour', () => {
    const onPop = vi.fn();
    window.addEventListener('popstate', onPop);
    const { container } = render(
      <ConversationRow onCopy={() => undefined}
        row={{ ...userRow, messageSource: { pluginId: 'bots', kind: 'thread', label: 'Reviewer', threadId: 'thr/2', color: 'red' } }} />
    );
    const link = screen.getByRole('link', { name: 'Reviewer' });
    expect(link.getAttribute('href')).toBe('/threads/thr%2F2');
    fireEvent.click(link, { metaKey: true });
    expect(onPop).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(window.location.pathname).toBe('/threads/thr%2F2');
    expect(onPop).toHaveBeenCalledTimes(1);
    window.removeEventListener('popstate', onPop);
    expect((container.querySelector('.thread-timeline-row') as HTMLElement).style.getPropertyValue('--message-source-color')).toBe('');
    expect(screen.queryByText('Thread')).toBeTruthy();
    expect(container.querySelector('.thread-message-source-detail')).toBeNull();
  });
});
