// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryDoc, Project } from '@zana-ai/zcc-domain/product';
import type { ModuleHost } from '@zana-ai/zcc-extension-sdk/renderer';
import { DocsPanel } from './DocsPanel.js';
import { LibraryPanel } from './LibraryPanel.js';
import { LibraryView } from './LibraryView.js';
import type { LibraryDeepLink } from './library-deep-link.js';
import { fileManagerName } from '../../lib/file-manager.js';
import { droppedPathsFromDataTransfer, isComposerPathDrag, mentionContentForDroppedPaths } from '../../components/composer/composer-file-drop.js';
import { FS_ENTRY_DRAG_MIME, parseFsEntryDrag } from '../../lib/fs-entry-drag.js';

const state = vi.hoisted(() => ({
  compact: true,
  library: { docs: [] as LibraryDoc[], loading: false },
  ui: { pushToast: vi.fn(), revealLibraryDocId: null },
  data: { projects: [{ id: 'p', name: 'My project' }] },
  search: vi.fn(async () => ({ hits: [] })),
  reveal: vi.fn(async (_scope: string, _projectId?: string) => ({ ok: true })),
}));
vi.mock('../../hooks/useCompactLayout.js', () => ({ useCompactLayout: () => state.compact }));
vi.mock('../../store', () => ({
  useLibrary: (select: Function) => select(state.library),
  useUi: (select: Function) => select(state.ui),
  useData: (select: Function) => select(state.data),
}));
vi.mock('../../lib/product-client.js', () => ({ product: { library: { search: state.search, reveal: state.reveal } } }));
vi.mock('../../components/AgentLauncher', () => ({
  AgentLauncher: ({ initialPrompt }: { initialPrompt: string }) => <div role="dialog">{initialPrompt}</div>
}));
vi.mock('../../components/PromptModal', () => ({ PromptModal: () => null }));
vi.mock('../../lib/inspect-session', () => ({ inspectAgentSession: vi.fn() }));
vi.mock('./library/DocPreview.js', () => ({ DocPreview: ({ doc, fragment, onOpenDocument }: any) => <>
  <article>{doc.title} content{fragment ? ` ${fragment}` : ''}</article>
  <button onClick={() => onOpenDocument({ path: 'other.md', fragment: 'section-2' })}>Open linked document</button>
  <button onClick={() => onOpenDocument({ path: 'missing.md', fragment: '' })}>Open missing document</button>
</> }));
const project = { id: 'p', name: 'My project', path: '/project' } as Project;
const note = { id: 'a', title: 'Readable note', kind: 'md', relPath: 'notes/reading.md', scope: 'global', createdAt: 1, updatedAt: 1 } as LibraryDoc;
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  state.compact = true;
  state.library = { docs: [note, { ...note, id: 'b', title: 'Other', relPath: 'other.md' }], loading: false };
});

for (const kind of ['global', 'project'] as const) {
  describe(`${kind} library mobile navigation`, () => {
    const element = (deepLink?: LibraryDeepLink) => <MemoryRouter>{kind === 'global' ? <LibraryPanel deepLink={deepLink} /> : <LibraryView project={project} deepLink={deepLink} />}</MemoryRouter>;
    it('shows title, path, source and tags on demand and resets details for the next document', () => {
      state.compact = false;
      state.library.docs[0] = {
        ...note, tags: ['research'], source: { kind: 'agent', sessionId: '123456789' }
      };
      const view = render(element({ scope: 'global', relPath: note.relPath }));
      const details = view.getByRole('button', { name: 'Document details: reading.md' });
      expect(details.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(details);
      expect(view.getByText('Global / notes/reading.md')).toBeTruthy();
      expect(view.getByText('Source: agent · 1234567')).toBeTruthy();
      expect(view.getByText('research')).toBeTruthy();
      fireEvent.click(view.getByRole('button', { name: 'other.md' }));
      expect(view.getByRole('button', { name: 'Document details: other.md' }).getAttribute('aria-expanded')).toBe('false');
      expect(view.queryByText('research')).toBeNull();
    });

    it('targets the selected project document for desktop actions and retains it on cancelled deletion', () => {
      state.compact = false;
      const absPath = '/project/.zcc/library/notes/reading.md';
      state.library.docs = [{ ...note, absPath, scope: 'project', projectId: project.id, projectName: project.name }];
      const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
      const confirm = vi.fn(() => false);
      vi.stubGlobal('confirm', confirm);
      const view = render(element({ scope: 'project', projectId: project.id, relPath: note.relPath }));
      fireEvent.click(view.getByRole('button', { name: 'Document details: reading.md' }));
      expect(view.getByText('My project / notes/reading.md')).toBeTruthy();
      fireEvent.click(view.getByRole('button', { name: 'Copy reference' }));
      expect(copy).toHaveBeenCalledWith(`@${absPath}`);
      fireEvent.click(view.getByTitle(`Reveal in ${fileManagerName()}`));
      expect(state.reveal).toHaveBeenLastCalledWith('project', project.id);
      fireEvent.click(view.getByTitle('Delete'));
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining(note.title));
      expect(view.getByRole('article').textContent).toContain(note.title);
      fireEvent.click(view.getByRole('button', { name: 'Spawn a new chat seeded with this document' }));
      expect(view.getByRole('dialog').textContent).toContain(`@${absPath}`);
    });

    it('uses the global directory for legacy documents with no scope', () => {
      state.compact = false;
      state.library.docs = [{ ...note, scope: undefined }];
      const confirm = vi.fn(() => false);
      vi.stubGlobal('confirm', confirm);
      const view = render(element({ scope: 'global', relPath: note.relPath }));
      fireEvent.click(view.getByTitle(`Reveal in ${fileManagerName()}`));
      expect(state.reveal).toHaveBeenLastCalledWith('global', undefined);
      fireEvent.click(view.getByTitle('Delete'));
      expect(confirm).toHaveBeenCalledOnce();
    });

    it('limits the split to keep the reader usable and restores the saved width', () => {
      state.compact = false;
      const key = kind === 'global' ? 'zcc.libraryPanelTreeWidth' : 'zcc.libraryListWidth';
      localStorage.setItem(key, '520');
      let width = 680;
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
      let measure!: () => void;
      vi.stubGlobal('ResizeObserver', class {
        constructor(callback: () => void) { measure = callback; }
        observe() {}
        disconnect() {}
      });
      try {
        const view = render(element());
        const divider = view.getByRole('separator');
        expect(divider.getAttribute('aria-valuemax')).toBe('280');
        expect(divider.style.left).toBe('280px');
        width = 960;
        act(() => measure());
        expect(divider.style.left).toBe('520px');
        width = 680;
        act(() => measure());
        fireEvent.mouseDown(divider);
        fireEvent.mouseMove(window, { clientX: 530 });
        fireEvent.mouseUp(window);
        expect(localStorage.getItem(key)).toBe('280');
        fireEvent.doubleClick(divider);
        width = 960;
        act(() => measure());
        expect(divider.style.left).toBe(kind === 'global' ? '320px' : '300px');
        width = 420;
        act(() => measure());
        const root = view.container.querySelector('.library-view')!;
        expect(root.getAttribute('data-mobile-pane')).toBe('documents');
        expect(root.hasAttribute('data-mobile')).toBe(false);
      } finally {
        localStorage.removeItem(key);
        vi.unstubAllGlobals();
      }
    });

    it('hides and restores the desktop list without resetting the reader, filters or split', () => {
      state.compact = false;
      const view = render(element({ scope: 'global', relPath: note.relPath }));
      const root = view.container.querySelector<HTMLElement>('.library-view')!;
      const tree = root.querySelector<HTMLElement>('.library-tree')!;
      const input = view.getByRole('textbox') as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'Readable' } });
      const divider = view.getByRole('separator');
      fireEvent.mouseDown(divider);
      fireEvent.mouseMove(window, { clientX: 365 });
      fireEvent.mouseUp(window);
      const storageKey = kind === 'global' ? 'zcc.libraryPanelTreeWidth' : 'zcc.libraryListWidth';
      try {
        const reader = view.getByRole('article');
        const hide = view.getByRole('button', { name: 'Hide document list' });
        expect(hide.getAttribute('aria-controls')).toBe(root.querySelector('.explorer-tree')!.id);
        expect(hide.getAttribute('aria-expanded')).toBe('true');
        tree.scrollTop = 97;
        hide.focus();
        fireEvent.click(hide);
        expect(view.queryByRole('textbox')).toBeNull();
        expect(view.queryByRole('separator')).toBeNull();
        expect(view.getByRole('article')).toBe(reader);
        expect(root.style.gridTemplateColumns).toBe('minmax(0, 1fr)');
        expect(root.hasAttribute('data-mobile-pane')).toBe(false);
        expect(root.hasAttribute('data-list-collapsed')).toBe(true);
        const show = view.getByRole('button', { name: 'Show document list' });
        expect(show.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(show);
        tree.scrollTop = 0;
        fireEvent.click(show);
        expect(document.activeElement).toBe(hide);
        expect(view.getByRole('textbox')).toBe(input);
        expect(input.value).toBe('Readable');
        expect(tree.scrollTop).toBe(97);
        expect(view.getByRole('button', { name: 'reading.md' }).getAttribute('aria-current')).toBe('true');
        expect(root.style.gridTemplateColumns).toBe('365px minmax(0, 1fr)');
        expect(view.getByRole('separator').getAttribute('aria-valuenow')).toBe('365');
        expect(localStorage.getItem(storageKey)).toBe('365');
      } finally {
        localStorage.removeItem(storageKey);
      }
    });

    it('keeps a linked document full width and respects Back after switching to compact mode', () => {
      state.compact = false;
      const link = { scope: 'global' as const, relPath: note.relPath };
      const view = render(element(link));
      fireEvent.click(view.getByRole('button', { name: 'Hide document list' }));
      fireEvent.click(view.getByRole('button', { name: 'Open linked document' }));
      expect(view.getByRole('article').textContent).toBe('Other content section-2');
      expect(view.getByRole('button', { name: 'Show document list' })).toBeTruthy();
      state.compact = true;
      view.rerender(element(link));
      expect(view.queryByRole('button', { name: 'Show document list' })).toBeNull();
      fireEvent.click(view.getByRole('button', { name: 'Back to documents' }));
      expect(document.activeElement).toBe(view.getByRole('button', { name: 'other.md' }));
      state.compact = false;
      view.rerender(element(link));
      expect(view.getByRole('separator')).toBeTruthy();
      expect(view.getByRole('button', { name: 'Hide document list' })).toBeTruthy();
    });

    it('opens documents without an absolute path for reading but cannot drag them', () => {
      state.compact = false;
      state.library.docs = [{ ...note, relPath: 'reading.md', scope: kind, projectId: kind === 'project' ? project.id : undefined, absPath: undefined }];
      const view = render(element());
      const row = view.getByRole('button', { name: 'reading.md' });
      expect(row.getAttribute('draggable')).toBe('false');
      const dataTransfer = new DataTransfer();
      fireEvent(row, Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer }));
      expect(dataTransfer.types).toHaveLength(0);
      fireEvent.click(row);
      expect(view.getByRole('article').textContent).toContain('Readable note content');
    });

    it('turns a nested Library file drag into a composer mention without opening the reader', () => {
      const absPath = `${kind === 'project' ? project.path : '/home/user'}/.zcc/library/${note.relPath}`;
      state.library.docs = [{ ...note, scope: kind, projectId: kind === 'project' ? project.id : undefined, absPath }];
      const view = render(element());
      const folder = view.getByRole('button', { name: /notes/ });
      expect(folder.getAttribute('draggable')).toBe('false');
      fireEvent.click(folder);
      const row = view.getByRole('button', { name: 'reading.md' });
      expect(row.getAttribute('draggable')).toBe('true');
      const dataTransfer = new DataTransfer();
      fireEvent(row, Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer }));
      expect(isComposerPathDrag(dataTransfer.types)).toBe(true);
      const paths = droppedPathsFromDataTransfer({
        types: dataTransfer.types,
        files: [],
        getData: type => dataTransfer.getData(type),
        pathForFile: () => '',
        projectRoot: project.path
      });
      const path = kind === 'project' ? `.zcc/library/${note.relPath}` : absPath;
      expect(mentionContentForDroppedPaths(paths)).toMatchObject([
        { type: 'mention', attrs: { serializedText: `@${path}`, resource: { path, entryKind: 'file', label: 'reading.md' } } },
        { type: 'text', text: ' ' }
      ]);
      fireEvent.dragEnd(row);
      fireEvent.click(row);
      expect(dataTransfer.effectAllowed).toBe('copy');
      expect(dataTransfer.getData('text/plain')).toBe(absPath);
      expect(parseFsEntryDrag(dataTransfer.getData(FS_ENTRY_DRAG_MIME))).toEqual([{ path: absPath, kind: 'file' }]);
      expect(view.queryByRole('article')).toBeNull();
      fireEvent.click(row);
      expect(view.getByRole('article').textContent).toContain('Readable note content');
    });

    it('opens a full document, preserves search, folders and scroll on Back, then reopens the same document', () => {
      const view = render(element());
      const root = view.container.querySelector('.library-view')!;
      const tree = view.container.querySelector<HTMLElement>('.library-tree')!;
      expect(root.getAttribute('data-mobile-pane')).toBe('documents');
      expect(root.hasAttribute('data-mobile')).toBe(true);
      expect(view.queryByRole('button', { name: 'Back to documents' })).toBeNull();
      const input = view.getByRole('textbox') as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'Readable' } });
      fireEvent.click(view.getByRole('button', { name: /notes/ }));
      const row = view.getByRole('button', { name: 'reading.md' });
      tree.scrollTop = 123;
      fireEvent.click(row);
      expect(root.getAttribute('data-mobile-pane')).toBe('document');
      expect(view.queryByRole('textbox')).toBeNull();
      expect(view.getByRole('article').textContent).toContain('Readable note content');
      const back = view.getByRole('button', { name: 'Back to documents' });
      expect(document.activeElement).toBe(back);
      expect(view.queryByRole('button', { name: `Reveal in ${fileManagerName()}` })).toBeNull();
      tree.scrollTop = 0; // A browser may reset a hidden scroller.
      fireEvent.click(back);
      expect(root.getAttribute('data-mobile-pane')).toBe('documents');
      expect(input.value).toBe('Readable');
      expect(tree.scrollTop).toBe(123);
      expect(document.activeElement).toBe(row);
      expect(row.getAttribute('aria-current')).toBe('true');
      expect(view.queryByRole('article')).toBeNull();
      fireEvent.click(row);
      expect(root.getAttribute('data-mobile-pane')).toBe('document');
    });

    it('opens incoming deep links directly and keeps both panes on desktop', () => {
      const view = render(element({ scope: 'global', relPath: note.relPath }));
      const root = view.container.querySelector('.library-view')!;
      expect(root.getAttribute('data-mobile-pane')).toBe('document');
      expect(view.getByRole('article').textContent).toContain('Readable note content');
      state.compact = false;
      view.rerender(element());
      expect(root.hasAttribute('data-mobile-pane')).toBe(false);
      expect(view.getByRole('textbox')).toBeTruthy();
      expect(view.getByRole('article')).toBeTruthy();
      expect(view.queryByRole('button', { name: 'Back to documents' })).toBeNull();
      expect(view.getByRole('button', { name: `Reveal in ${fileManagerName()}` })).toBeTruthy();
      state.compact = true;
      view.rerender(element());
      expect(root.getAttribute('data-mobile-pane')).toBe('document');
    });

    it('stays in the list for missing links and empty libraries', () => {
      state.library.docs = [];
      const view = render(element({ scope: 'global', relPath: 'missing.md' }));
      expect(view.getByText('No documents yet')).toBeTruthy();
      expect(view.container.querySelector('.library-view')?.getAttribute('data-mobile-pane')).toBe('documents');
    });

    it('follows a document link and forwards its heading without losing the library surface', () => {
      const view = render(element({ scope: 'global', relPath: note.relPath }));
      fireEvent.click(view.getByRole('button', { name: 'Back to documents' }));
      fireEvent.change(view.getByRole('textbox'), { target: { value: 'Readable' } });
      fireEvent.click(view.getByRole('button', { name: 'reading.md' }));
      fireEvent.click(view.getByRole('button', { name: 'Open linked document' }));
      expect(view.getByRole('article').textContent).toContain('Other content section-2');
      fireEvent.click(view.getByRole('button', { name: 'Open missing document' }));
      expect(state.ui.pushToast).toHaveBeenCalledWith('Linked document was not found in this library', 'error');
      expect(view.getByRole('article').textContent).toContain('Other content section-2');
    });
  });
}

it('does not replay an unchanged document link on a parent refresh after Back', async () => {
  const host = { getScopedProjectId: () => null } as ModuleHost;
  const panel = () => (
    <MemoryRouter initialEntries={['/plugins/docs/panel/global/notes/reading.md']}>
      <DocsPanel host={host} />
    </MemoryRouter>
  );
  const view = render(panel());
  fireEvent.click(await view.findByRole('button', { name: 'Back to documents' }));
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'Readable' } });
  view.rerender(panel());
  expect(view.queryByRole('article')).toBeNull();
  expect(view.getByRole<HTMLInputElement>('textbox').value).toBe('Readable');
});

it('keeps active tag filters visible by count when collapsed and clears them on demand', () => {
  state.library.docs = [{ ...note, tags: ['design', 'research'] }, state.library.docs[1]];
  const view = render(<MemoryRouter><LibraryView project={project} /></MemoryRouter>);
  const toggle = view.getByRole('button', { name: 'Tags' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  const tag = view.getByRole('button', { name: /design/ });
  fireEvent.click(tag);
  expect(tag.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(toggle);
  expect(toggle.textContent).toContain('Tags (1)');
  expect(view.queryByRole('button', { name: /design/ })).toBeNull();
  expect(view.queryByRole('button', { name: 'other.md' })).toBeNull();
  fireEvent.click(toggle);
  fireEvent.click(view.getByRole('button', { name: 'Clear' }));
  expect(view.getByRole('button', { name: 'other.md' })).toBeTruthy();
  expect(toggle.textContent).toBe('Tags');
});

it('does not reopen the reader when filtering out a previous selection', () => {
  const view = render(<MemoryRouter><LibraryView project={project} deepLink={{ scope: 'global', relPath: note.relPath }} /></MemoryRouter>);
  fireEvent.click(view.getByRole('button', { name: 'Back to documents' }));
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'Other' } });
  expect(view.container.querySelector('.library-view')?.getAttribute('data-mobile-pane')).toBe('documents');
  expect(view.queryByRole('button', { name: 'Back to documents' })).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'other.md' }));
  expect(view.getByRole('article').textContent).toBe('Other content');
});

it('retains desktop project auto-selection', () => {
  state.compact = false;
  const view = render(<MemoryRouter><LibraryView project={project} /></MemoryRouter>);
  expect(view.getByRole('article').textContent).toBe('Readable note content');
  expect(view.getByRole('textbox')).toBeTruthy();
});

it('keeps an auto-selected document open when narrowed and restores navigation if the file disappears', () => {
  state.compact = false;
  const element = () => <MemoryRouter><LibraryView project={project} /></MemoryRouter>;
  const view = render(element());
  fireEvent.click(view.getByRole('button', { name: 'Hide document list' }));
  state.compact = true;
  view.rerender(element());
  expect(view.getByRole('article').textContent).toBe('Readable note content');
  state.compact = false;
  view.rerender(element());
  expect(view.getByRole('button', { name: 'Show document list' })).toBeTruthy();
  state.library.docs = [];
  view.rerender(element());
  expect(view.getByRole('textbox')).toBeTruthy();
  expect(view.getByText('No documents yet')).toBeTruthy();
  expect(view.queryByRole('button', { name: /document list/ })).toBeNull();
});

it('opens both panes in a wide desktop Library when ResizeObserver is unavailable', () => {
  state.compact = false;
  vi.stubGlobal('ResizeObserver', undefined);
  try {
    const view = render(<MemoryRouter><LibraryView project={project} /></MemoryRouter>);
    expect(view.getByRole('textbox')).toBeTruthy();
    expect(view.getByRole('article').textContent).toBe('Readable note content');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('retains desktop folder toggling and document context actions with native tree buttons', () => {
  state.compact = false;
  const view = render(<MemoryRouter><LibraryPanel /></MemoryRouter>);
  const folder = view.getByRole('button', { name: /notes/ });
  expect(folder.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(folder);
  expect(folder.getAttribute('aria-expanded')).toBe('true');
  fireEvent.contextMenu(view.getByRole('button', { name: 'reading.md' }), { clientX: 100, clientY: 200 });
  expect(view.getByRole('button', { name: 'Rename / move…' })).toBeTruthy();
  expect(view.getByText(`Reveal in ${fileManagerName()}`)).toBeTruthy();
  fireEvent.click(document.body);
  expect(view.queryByRole('button', { name: 'Rename / move…' })).toBeNull();
  fireEvent.click(folder);
  expect(view.queryByRole('button', { name: 'reading.md' })).toBeNull();
});

it('offers Reveal in the project library tree context menu', () => {
  state.compact = false;
  const view = render(<MemoryRouter><LibraryView project={project} /></MemoryRouter>);
  fireEvent.contextMenu(view.getByRole('button', { name: 'reading.md' }), { clientX: 100, clientY: 200 });
  expect(view.getByText(`Reveal in ${fileManagerName()}`)).toBeTruthy();
});

it('browses the owning project in a narrow desktop pane and adapts when widened', () => {
  state.compact = false;
  const own = { ...note, id: 'mine', scope: 'project' as const, projectId: 'p', relPath: 'project-note.md' };
  state.library.docs = [own, { ...own, id: 'theirs', projectId: 'another', relPath: 'private-note.md' }];
  let width = 639;
  const size = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  let measure!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback; }
    observe() {}
    disconnect = disconnect;
  });
  try {
    const view = render(<MemoryRouter><LibraryView project={project} /></MemoryRouter>);
    const root = view.container.querySelector('.library-view')!;
    expect(root.getAttribute('data-mobile-pane')).toBe('documents');
    expect(view.queryByRole('button', { name: 'private-note.md' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'project-note.md' }));
    expect(root.getAttribute('data-mobile-pane')).toBe('document');
    fireEvent.click(view.getByRole('button', { name: 'Back to documents' }));
    expect(root.getAttribute('data-mobile-pane')).toBe('documents');
    width = 0;
    act(() => measure());
    expect(root.getAttribute('data-mobile-pane')).toBe('documents');
    width = 640;
    act(() => measure());
    expect(root.hasAttribute('data-mobile-pane')).toBe(false);
    expect(view.getByRole('article').textContent).toContain('Readable note content');
    view.unmount();
    expect(disconnect).toHaveBeenCalled();
  } finally {
    size.mockRestore();
    vi.unstubAllGlobals();
  }
});
