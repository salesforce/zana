// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { ContextReferenceBadge } from './editor-selection-extension.js';
import { ContextReferenceMessage } from './ContextReferenceMessage.js';
import { contextReferencePrompt, type ContextReference } from '@zana-ai/zcc-plugin-sdk/app';
import { DEEP_LINK_KNOWN_SCHEMES } from '@zana-ai/zcc-desktop-contract';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const reference = { version: 1 as const, label: 'Introduction', text: 'Original passage', comment: 'Shorten it', source: { kind: 'thread' as const, threadId: 'source', messageId: 'msg', sourceSeqEnd: 9 } };

it.each(['ctrlKey', 'metaKey'] as const)('saves an edited annotation with %s+Enter and leaves ordinary keys alone', (modifier) => {
  const onUpdate = vi.fn();
  render(<ContextReferenceBadge reference={reference} onUpdate={onUpdate} />);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect Introduction' }));
  const input = screen.getByRole('textbox', { name: 'Edit annotation comment' });
  fireEvent.change(input, { target: { value: '  Open with chat  ' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'a', [modifier]: true });
  expect(onUpdate).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter', [modifier]: true });
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith({ ...reference, comment: 'Open with chat' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

function pluginReference(path?: string): ContextReference {
  return { version: 1, label: 'Project shell', text: 'original shell output', source: { kind: 'plugin', pluginId: 'workspace', resourceId: 'shell', path } };
}

it.each(DEEP_LINK_KNOWN_SCHEMES)('opens a same-plugin %s source through the desktop host without submitting the draft', async scheme => {
  const open = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('cc', { deepLinks: { open } });
  const onSubmit = vi.fn();
  const onEditorKey = vi.fn();
  const path = `${scheme}://plugin/workspace/pane?d=abc`;
  render(<form onSubmit={onSubmit} onKeyDown={onEditorKey}><ContextReferenceBadge reference={pluginReference(path)} /></form>);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect Project shell' }));
  const action = screen.getByRole('button', { name: 'Open source' });
  fireEvent.keyDown(action, { key: 'Enter', metaKey: true });
  expect(onEditorKey).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog').textContent).not.toContain(path);
  fireEvent.click(action);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(open).toHaveBeenCalledExactlyOnceWith(path);
  expect(onSubmit).not.toHaveBeenCalled();
});

it.each([undefined, 'relative/file.txt', 'https://plugin/workspace/pane', 'zana://plugin/foreign/pane', 'zana://plugin/workspace/a%2Fb', 'zana://plugin/workspace/view?command=open'])(
  'keeps a plugin reference with path %s inspectable as text', path => {
    render(<ContextReferenceBadge reference={pluginReference(path)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Inspect Project shell' }));
    expect(screen.getByText('original shell output')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open source' })).toBeNull();
  }
);

it('retains the sent snapshot and offers retry if its source plugin is unavailable', async () => {
  const open = vi.fn().mockResolvedValueOnce({ ok: false, reason: 'unavailable' }).mockResolvedValueOnce({ ok: true });
  vi.stubGlobal('cc', { deepLinks: { open } });
  const path = 'zana://plugin/workspace/pane';
  const copied = pluginReference(path);
  const text = contextReferencePrompt(copied);
  render(<ContextReferenceMessage text={text} references={[{ start: 0, end: text.length, reference: copied }]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect Project shell' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open source' }));
  expect((await screen.findByRole('status')).textContent).toContain('unavailable');
  expect(screen.getByText('original shell output')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open source' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(open).toHaveBeenCalledTimes(2);
});

it('does not treat a file path beginning with a deep link as a plugin source', () => {
  render(<ContextReferenceBadge reference={{ ...reference, source: { kind: 'file', path: 'zana://plugin/workspace/pane' } }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect Introduction' }));
  expect(screen.queryByRole('button', { name: 'Open source' })).toBeNull();
});

it('shows immutable sent comments and a usable source link without an editor', () => {
  const view = render(<ContextReferenceBadge reference={reference} />);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect Introduction' }));
  expect(screen.getByText('Shorten it', { selector: 'p' })).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByRole('link', { name: 'Show in thread' }).getAttribute('href')).toBe('/threads/source?message=9');
  view.unmount();
  render(<MemoryRouter><ContextReferenceBadge reference={reference} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect Introduction' }));
  fireEvent.click(screen.getByRole('link', { name: 'Show in thread' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});
