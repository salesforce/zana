/** @vitest-environment happy-dom */
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  threads: [] as Array<{ id: string; title: string | null }>,
  setFullScreen: vi.fn(),
  onFullScreenChanged: vi.fn(() => () => undefined)
}));

vi.mock('../lib/product-client.js', () => ({
  product: {
    app: {
      setFullScreen: h.setFullScreen,
      onFullScreenChanged: h.onFullScreenChanged
    }
  }
}));
vi.mock('../thread-store.js', () => ({
  useThreads: (selector: (state: { threads: typeof h.threads }) => unknown) =>
    selector({ threads: h.threads })
}));
vi.mock('../views/threads/DeferredThreadDetail.js', () => ({
  ThreadDetail: ({
    threadId,
    embedded,
    modal
  }: {
    threadId: string;
    embedded?: boolean;
    modal?: boolean;
  }) => (
    <div
      data-testid="thread-detail"
      data-thread-id={threadId}
      data-embedded={embedded ? 'true' : undefined}
      data-modal={modal ? 'true' : undefined}
    />
  )
}));

import {
  applyInspectorFullScreen,
  focusInspectorDialog,
  inspectorModalClassName,
  releaseInspectorFullScreen,
  stopInspectorDialogClick,
  ThreadModal,
  threadModalLabel,
  toggleInspectorFullScreen
} from './ThreadModal.js';
import { readSourceText } from '../__tests__/helpers/source-text.js';

const source = (path: string) => readSourceText(resolve('apps/app/src', path));
const modalSource = source('components/ThreadModal.tsx');
const board = source('views/agents/AgentsBoard.tsx');
const app = source('App.tsx');
const threadHost = source('components/ThreadModalHost.tsx');
const agentHost = source('components/AgentModalHost.tsx');
const store = source('store.ts');
const css = source('styles/global.css');

afterEach(cleanup);

describe('ThreadModal', () => {
  it('hosts ThreadDetail in the agent-inspector overlay chrome', () => {
    expect(modalSource).toContain('data-testid="thread-modal"');
    expect(modalSource).toContain('data-testid="thread-modal-header"');
    expect(modalSource).toContain(': windowState.className}');
    expect(modalSource).toContain('<InspectorResizeHandles');
    expect(modalSource).toContain('className="modal-backdrop"');
    expect(modalSource).toContain('className="modal-header agent-modal-header thread-modal-header"');
    expect(modalSource).not.toContain('agent-modal-title');
    expect(modalSource).toContain('className="agent-modal-body"');
    expect(modalSource).toContain('<ThreadDetail threadId={threadId} modal autoFocusComposer={!fromSplit} />');
    expect(modalSource).not.toContain('embedded');
    expect(modalSource).toContain("FavoriteStar session={{ id: threadId, kind: 'thread' }}");
    expect(modalSource).toContain('className="agent-modal-fav"');
    expect(modalSource).not.toContain('onToggleFullScreen={toggleFullScreen}');
    expect(css).toContain('.agent-modal-body > .thread-detail-view');
    expect(css).toContain('.thread-detail-view--modal');
    expect(css).toContain('.thread-detail-split {');
    expect(css).toContain('.agent-terminal-modal > .modal-header');
    expect(css).toContain('.agent-modal-header.thread-modal-header');
    expect(css).toContain('.inspector-resize-handle');
    expect(css).toContain('.agent-terminal-modal.is-resizing');
    const inspectorModal = css.slice(
      css.indexOf('.agent-terminal-modal {'),
      css.indexOf('.agent-terminal-modal.is-fullscreen {')
    );
    expect(inspectorModal).toContain('background: var(--bg-panel);');
    expect(inspectorModal).toContain('min-width: min(1080px, 94vw);');
    expect(inspectorModal).toContain('max-width: min(1080px, 94vw);');
    expect(inspectorModal).toContain('min-height: 94vh;');
    expect(css).toContain('.thread-detail-view--modal .thread-timeline-current-turn > .thread-timeline-item.is-user {\n  background: var(--bg-panel);\n}');
  });

  it('is opened from the kanban inspect path and hosted beside the agent modal', () => {
    const inspect = board.slice(board.indexOf('const inspect = (item: FleetItem) =>'));
    expect(inspect).toContain('openThread(item.id, item.projectId)');
    expect(inspect).not.toContain('getThreadRoutePath');
    expect(app).toContain('<ThreadModalHost />');
    expect(threadHost).toContain('threadId={threadModal.threadId}');
    expect(threadHost).toContain('if (!threadModal || (fullPageView && !threadModal.split)) return null');
    expect(agentHost).toContain('if (fullPageView || !agentModal) return null');
    expect(agentHost).toContain('inspectRouteProjectId(agentModal.projectId)');
    expect(threadHost).toContain('inspectRouteProjectId(null)');
    expect(agentHost).not.toContain('getAgentSessionRoutePath(agentModal.sessionId, agentModal.projectId)');
    expect(app).toContain('<AgentModalHost />');
    expect(store).toContain('split: { ...split, scopeKey: useSplitWorkspace.getState().scopeKey }');
    expect(store).toContain('set({ agentModal: { sessionId, projectId }, threadModal: null })');
  });

  it('expands the preview when its workspace has no room and restores focus on close', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const onClose = vi.fn();
    const openFullView = vi.fn(() => false);
    try {
      const preview = render(<ThreadModal threadId="t1" onClose={onClose} onOpenFullView={openFullView} />);
      const dialog = screen.getByRole('dialog');
      expect(document.activeElement).toBe(dialog);
      expect(dialog.className).toBe(inspectorModalClassName(false));
      expect(preview.getByTestId('inspector-resize-se')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Open full view' }));
      expect(openFullView).toHaveBeenCalledOnce();
      expect(dialog.classList.contains('is-fullscreen')).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Restore preview' }));
      expect(dialog.classList.contains('is-fullscreen')).toBe(false);
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledOnce();
      preview.unmount();
      expect(document.activeElement).toBe(opener);
    } finally {
      opener.remove();
    }
  });

  it('renders the dialog around the modal thread surface', () => {
    h.threads = [{ id: 't1', title: 'Review the board' }];
    const html = renderToStaticMarkup(<ThreadModal threadId="t1" onClose={() => undefined} />);
    expect(html).toContain('data-testid="thread-modal"');
    expect(html).toContain('aria-label="Review the board"');
    expect(html).toContain('data-testid="thread-modal-header"');
    expect(html).not.toContain('agent-modal-title');
    expect(html).not.toContain('Review the board</span>');
    expect(html).toContain('data-testid="thread-detail"');
    expect(html).toContain('data-thread-id="t1"');
    expect(html).not.toContain('data-embedded="true"');
    expect(html).toContain('data-modal="true"');
    expect(html).toContain('data-testid="thread-modal-close"');
    expect(html).toContain('data-testid="thread-modal-fullscreen"');
    expect(html).toContain('data-testid="inspector-resize-se"');
    expect(html).toContain('aria-label="Resize agent window"');
    expect(html).toContain('favorite-star');
    expect(html).toContain('agent-modal-fav');
    expect(html).toContain('Follow this agent');
    expect(html.indexOf('data-testid="thread-modal-header"')).toBeLessThan(
      html.indexOf('data-testid="thread-detail"')
    );
  });

  it('falls back to Thread when the roster has no title', () => {
    h.threads = [];
    const html = renderToStaticMarkup(<ThreadModal threadId="missing" onClose={() => undefined} />);
    expect(html).toContain('aria-label="Agent"');
  });

  it('labels the dialog from the thread title', () => {
    expect(threadModalLabel('Review the board')).toBe('Review the board');
    expect(threadModalLabel('  ')).toBe('Agent');
    expect(threadModalLabel(null)).toBe('Agent');
    expect(threadModalLabel(undefined)).toBe('Agent');
  });

  it('toggles the shared inspector fullscreen class and OS flag', () => {
    h.setFullScreen.mockClear();
    expect(inspectorModalClassName(false)).toBe('modal agent-terminal-modal');
    expect(inspectorModalClassName(true)).toBe('modal agent-terminal-modal is-fullscreen');
    const setFullScreen = vi.fn();
    expect(toggleInspectorFullScreen(false, setFullScreen)).toBe(true);
    expect(setFullScreen).toHaveBeenCalledWith(true);
    expect(h.setFullScreen).toHaveBeenCalledWith(true);
    applyInspectorFullScreen(false);
    expect(h.setFullScreen).toHaveBeenCalledWith(false);
    releaseInspectorFullScreen(false);
    expect(h.setFullScreen).toHaveBeenCalledTimes(2);
    releaseInspectorFullScreen(true);
    expect(h.setFullScreen).toHaveBeenCalledWith(false);
  });

  it('focuses the dialog when a node is present', () => {
    const focus = vi.fn();
    focusInspectorDialog({ focus });
    expect(focus).toHaveBeenCalledTimes(1);
    focusInspectorDialog(null);
  });

  it('keeps backdrop clicks from closing when the dialog is the target', () => {
    const stopPropagation = vi.fn();
    stopInspectorDialogClick({ stopPropagation });
    expect(stopPropagation).toHaveBeenCalledTimes(1);
  });
});
