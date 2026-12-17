import { afterEach, describe, expect, it } from 'vitest';
import {
  addClosableTab,
  openAgentDraft,
  openPluginTool,
  closeClosableTab,
  closeSecondaryPanel,
  clampWidth,
  emptySecondaryPanelState,
  INFO_PIN_ID,
  loadSecondaryPanelState,
  activateClosableTab,
  openNewTab,
  openSecondaryPanel,
  parseSecondaryPanelState,
  patchClosableTab,
  persistIfThread,
  persistSecondaryPanelState,
  restoreIfThread,
  restoreSecondaryPanel,
  secondaryPanelStatesEqual,
  selectPinnedView,
  openChangesView,
  closeChangesView,
  setSecondaryPanelWidth,
  storageKeyForThread,
  toggleSecondaryPanelMaximized,
  uniqueTabSuffix,
  activePinnedView,
  applySecondaryPanelOpenWidth,
  secondaryPanelOpenWidthPx,
  secondaryPanelWidthForShare,
  secondaryPanelShowsInspectorFooter,
  setClosableTabState,
  MAX_TAB_STATE_BYTES
} from './threadSecondaryPanelState.js';

describe('thread secondary panel state', () => {
  it('retains only valid open file counts on reply tabs and clears the last count', () => {
    const initial = addClosableTab(emptySecondaryPanelState(), { id: 'reply', kind: 'agent', title: 'Reply', botDiscussion: true });
    const state = patchClosableTab(initial, 'reply', { replyFileCount: 2 });
    expect(parseSecondaryPanelState(state).tabs[0]?.replyFileCount).toBe(2);
    expect(patchClosableTab(state, 'reply', { replyFileCount: 2 })).toBe(state);
    const cleared = patchClosableTab(state, 'reply', { replyFileCount: 0 });
    expect(parseSecondaryPanelState(cleared).tabs[0]?.replyFileCount).toBeUndefined();
    expect(parseSecondaryPanelState(patchClosableTab(state, 'reply', { replyFileCount: -1 })).tabs[0]?.replyFileCount).toBeUndefined();
  });
  it('uses native IDs to reuse blank tabs while keeping separate targets at the same URL', () => {
    const first = addClosableTab(emptySecondaryPanelState(), { id: 'native-a', kind: 'browser', title: 'Browser', url: '' });
    const repeated = addClosableTab(first, { id: 'native-a', kind: 'browser', title: 'Browser', url: '' });
    expect(repeated.tabs).toHaveLength(1);
    const navigated = patchClosableTab(repeated, 'native-a', { url: 'https://example.test' });
    expect(addClosableTab(navigated, { id: 'native-a', kind: 'browser', title: 'Browser', url: '' }).tabs).toHaveLength(1);
    expect(addClosableTab(navigated, { id: 'native-b', kind: 'browser', title: 'Browser', url: 'https://example.test' }).tabs).toHaveLength(2);
  });

  it('repairs duplicate persisted tab IDs without dropping distinct tabs at the same URL', () => {
    const state = parseSecondaryPanelState({ ...emptySecondaryPanelState(), activeId: 'native-a', tabs: [
      { id: 'native-a', kind: 'browser', title: 'First', url: '' },
      { id: 'native-a', kind: 'browser', title: 'Duplicate', url: 'https://example.test' },
      { id: 'native-b', kind: 'browser', title: 'Other', url: 'https://example.test' },
    ] });
    expect(state.tabs.map(tab => tab.id)).toEqual(['native-a', 'native-b']);
    expect(state.tabs[0]!.title).toBe('First');
    expect(state.activeId).toBe('native-a');
  });
  afterEach(() => {
    if (typeof localStorage !== 'undefined') localStorage.clear();
  });

  it('clamps width between 288px floor and 70% container max', () => {
    // Desktop container (1440px): 70% is 1008px
    expect(clampWidth(500, 1440)).toBe(500);
    expect(clampWidth(1200, 1440)).toBe(Math.floor(1440 * 0.7));
    expect(clampWidth(100, 1440)).toBe(288);

    // Compact container (1000px): 70% is 700px
    expect(clampWidth(800, 1000)).toBe(700);
    expect(clampWidth(650, 1000)).toBe(650);
    expect(clampWidth(200, 1000)).toBe(288);

    // Small container (350px): 70% is 245px (< 288px floor), so max is clamped to 288px
    expect(clampWidth(150, 350)).toBe(288);
    expect(clampWidth(400, 350)).toBe(288);
  });

  it('returns the same width state when the clamp is a no-op', () => {
    const state = emptySecondaryPanelState();
    expect(setSecondaryPanelWidth(state, state.widthPx)).toBe(state);
    expect(secondaryPanelStatesEqual(state, emptySecondaryPanelState())).toBe(true);
    expect(secondaryPanelStatesEqual(state, { ...state, isOpen: true })).toBe(false);
  });

  it('opens the side panel at 50% normally and 33% in a modal', () => {
    expect(secondaryPanelOpenWidthPx(1000, false)).toBe(500);
    expect(secondaryPanelOpenWidthPx(1000, true)).toBe(330);
    const closed = emptySecondaryPanelState();
    const opened = { ...closed, isOpen: true };
    expect(applySecondaryPanelOpenWidth(closed, opened, {
      containerWidthPx: 1000,
      modal: false
    }).widthPx).toBe(500);
    expect(applySecondaryPanelOpenWidth(closed, opened, {
      containerWidthPx: 1000,
      modal: true
    }).widthPx).toBe(330);
    expect(applySecondaryPanelOpenWidth(opened, opened, {
      containerWidthPx: 1000,
      modal: true
    })).toBe(opened);
    expect(applySecondaryPanelOpenWidth(closed, opened, {
      containerWidthPx: 0,
      modal: false
    })).toBe(opened);
  });

  it('opens onto the Info pin by default', () => {
    const next = openSecondaryPanel(emptySecondaryPanelState());
    expect(next.isOpen).toBe(true);
    expect(next.activeId).toBe(INFO_PIN_ID);
    expect(activePinnedView(next)).toBe('info');
    expect(activePinnedView(selectPinnedView(next, 'diff'))).toBe('diff');
    expect(secondaryPanelShowsInspectorFooter(next)).toBe(true);
    expect(secondaryPanelShowsInspectorFooter(selectPinnedView(next, 'diff'))).toBe(false);
    expect(secondaryPanelShowsInspectorFooter(selectPinnedView(next, 'plan'))).toBe(false);
    const withTab = addClosableTab(next, { kind: 'browser', title: 'Browser', url: 'https://example.com' });
    expect(activePinnedView(withTab)).toBeNull();
    expect(toggleSecondaryPanelMaximized(emptySecondaryPanelState())).toMatchObject({
      isOpen: true,
      isMaximized: true
    });
  });

  it('keeps the Changes view closed until it is opened, and closable afterwards', () => {
    const empty = emptySecondaryPanelState();
    expect(empty.changesOpen).toBeUndefined();
    expect(parseSecondaryPanelState({ version: 1, activeId: 'info', tabs: [] }).changesOpen).toBeUndefined();
    const opened = openChangesView(empty);
    expect(opened).toMatchObject({ isOpen: true, activeId: 'diff', changesOpen: true });
    expect(openChangesView(opened)).toBe(opened);
    expect(parseSecondaryPanelState(opened).changesOpen).toBe(true);
    const closed = closeChangesView(opened);
    expect(closed.changesOpen).toBeUndefined();
    expect(closed.activeId).toBe(INFO_PIN_ID);
    expect(closeChangesView(closed)).toBe(closed);
    const browsing = addClosableTab(opened, { kind: 'browser', title: 'Browser', url: '' });
    const closedBehind = closeChangesView(browsing);
    expect(closedBehind.activeId).toBe(browsing.activeId);
    expect(closedBehind.changesOpen).toBeUndefined();
  });

  it('keeps Changes open for panels saved while it was the active view', () => {
    expect(parseSecondaryPanelState({ version: 1, isOpen: true, activeId: 'diff', tabs: [] }))
      .toMatchObject({ activeId: 'diff', changesOpen: true });
  });

  it('selects the Diff pin and opens the panel', () => {
    const next = selectPinnedView(emptySecondaryPanelState(), 'diff');
    expect(next.isOpen).toBe(true);
    expect(next.activeId).toBe('diff');
    expect(next.changesOpen).toBe(true);
  });

  it('returns the same state when the pin is already active and open', () => {
    const opened = selectPinnedView(emptySecondaryPanelState(), 'diff');
    expect(selectPinnedView(opened, 'diff')).toBe(opened);
    const closed = { ...opened, isOpen: false };
    expect(selectPinnedView(closed, 'diff')).not.toBe(closed);
    expect(selectPinnedView(closed, 'diff')).toMatchObject({ isOpen: true, activeId: 'diff' });
  });

  it('maps a persisted Plan pin onto Plan', () => {
    const parsed = parseSecondaryPanelState({
      version: 1,
      isOpen: true,
      widthPx: 360,
      activeId: 'plan',
      tabs: []
    });
    expect(parsed.activeId).toBe('plan');
    expect(activePinnedView(parsed)).toBe('plan');
  });

  it('restores a persisted Explorer tab', () => {
    const parsed = parseSecondaryPanelState({
      version: 1,
      isOpen: true,
      widthPx: 360,
      activeId: 'explorer:1',
      tabs: [{ id: 'explorer:1', kind: 'explorer', title: 'Explorer' }]
    });
    expect(parsed.activeId).toBe('explorer:1');
    expect(parsed.tabs[0]?.kind).toBe('explorer');
  });

  it('restores a persisted Inbox tab', () => {
    const parsed = parseSecondaryPanelState({
      version: 1,
      isOpen: true,
      widthPx: 360,
      activeId: 'inbox:1',
      tabs: [{ id: 'inbox:1', kind: 'inbox', title: 'Inbox' }]
    });
    expect(parsed.activeId).toBe('inbox:1');
    expect(parsed.tabs[0]?.kind).toBe('inbox');
  });

  it('replaces an active New Tab when opening a file preview', () => {
    const withNew = openNewTab(emptySecondaryPanelState());
    const next = addClosableTab(withNew, { kind: 'file-preview', title: 'README.md', path: '/tmp/README.md' });
    expect(next.tabs).toHaveLength(1);
    expect(next.tabs[0]?.kind).toBe('file-preview');
    expect(next.activeId).toBe(next.tabs[0]?.id);
  });

  it('reuses an existing file preview instead of duplicating it', () => {
    const opened = addClosableTab(emptySecondaryPanelState(), {
      kind: 'file-preview',
      title: 'a.ts',
      path: '/tmp/a.ts'
    });
    const again = addClosableTab(opened, { kind: 'file-preview', title: 'a.ts', path: '/tmp/a.ts' });
    expect(again.tabs).toHaveLength(1);
    expect(again.activeId).toBe(opened.tabs[0]?.id);
    const focused = addClosableTab(opened, {
      kind: 'file-preview',
      title: 'a.ts',
      path: '/tmp/a.ts',
      lineNumber: 9
    });
    expect(focused.tabs[0]?.lineNumber).toBe(9);
  });

  it('falls back to Info after closing the active tab', () => {
    const opened = addClosableTab(emptySecondaryPanelState(), {
      kind: 'browser',
      title: 'Browser',
      url: 'https://example.com'
    });
    const closed = closeClosableTab(opened, opened.tabs[0]!.id);
    expect(closed.tabs).toEqual([]);
    expect(closed.activeId).toBe(INFO_PIN_ID);
  });

  it('restores a persisted preview line number', () => {
    expect(parseSecondaryPanelState({
      version: 1,
      isOpen: true,
      widthPx: 352,
      activeId: 'file-preview:1',
      tabs: [{
        id: 'file-preview:1',
        kind: 'file-preview',
        title: 'a.ts',
        path: 'src/a.ts',
        lineNumber: 14
      }]
    }).tabs[0]?.lineNumber).toBe(14);
  });

  it('clamps persisted width and ignores unknown tabs', () => {
    const parsed = parseSecondaryPanelState({
      version: 1,
      isOpen: true,
      widthPx: 40,
      activeId: 'missing',
      tabs: [{ id: 'x', kind: 'nope', title: 'x' }, { id: 'ok', kind: 'new-tab', title: 'New Tab' }]
    });
    expect(parsed.widthPx).toBeGreaterThanOrEqual(288);
    expect(parsed.activeId).toBe(INFO_PIN_ID);
    expect(parsed.tabs).toHaveLength(1);
  });

  it('round-trips through localStorage', () => {
    const memory = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => { memory.set(key, value); },
      removeItem: (key) => { memory.delete(key); },
      clear: () => memory.clear(),
      key: (index) => [...memory.keys()][index] ?? null,
      get length() { return memory.size; }
    } as Storage;
    const state = setSecondaryPanelWidth(
      toggleSecondaryPanelMaximized(openSecondaryPanel(emptySecondaryPanelState())),
      480
    );
    persistSecondaryPanelState('thread-1', state);
    expect(localStorage.getItem(storageKeyForThread('thread-1'))).toContain('"isOpen":true');
    expect(loadSecondaryPanelState('thread-1')).toMatchObject({
      isOpen: true,
      isMaximized: true,
      widthPx: 480
    });
  });

  it('closes without leaving maximize on', () => {
    const closed = closeSecondaryPanel(toggleSecondaryPanelMaximized(openSecondaryPanel(emptySecondaryPanelState())));
    expect(closed.isOpen).toBe(false);
    expect(closed.isMaximized).toBe(false);
  });

  it('activates an existing closable tab and ignores unknown ids', () => {
    const opened = addClosableTab(emptySecondaryPanelState(), {
      kind: 'browser',
      title: 'Browser',
      url: 'https://example.com'
    });
    const activated = activateClosableTab(opened, opened.tabs[0]!.id);
    expect(activated.activeId).toBe(opened.tabs[0]?.id);
    expect(activated.isOpen).toBe(true);
    expect(activateClosableTab(opened, 'missing')).toBe(opened);
  });

  it('reuses terminal, plugin, and browser tabs by identity', () => {
    const term = addClosableTab(emptySecondaryPanelState(), {
      kind: 'terminal',
      title: 'Terminal',
      sessionId: 's1'
    });
    expect(addClosableTab(term, { kind: 'terminal', title: 'Terminal', sessionId: 's1' }).tabs).toHaveLength(1);
    const plugin = addClosableTab(emptySecondaryPanelState(), {
      kind: 'plugin',
      title: 'Docs',
      moduleId: 'docs'
    });
    expect(addClosableTab(plugin, { kind: 'plugin', title: 'Docs', moduleId: 'docs' }).tabs).toHaveLength(1);
    const panel = addClosableTab(emptySecondaryPanelState(), {
      kind: 'plugin',
      title: 'Tasks',
      moduleId: 'tasks',
      actionId: 'board',
      params: { id: '1' }
    });
    expect(addClosableTab(panel, {
      kind: 'plugin',
      title: 'Tasks',
      moduleId: 'tasks',
      actionId: 'board',
      params: { id: '1' }
    }).tabs).toHaveLength(1);
    expect(addClosableTab(panel, {
      kind: 'plugin',
      title: 'Tasks',
      moduleId: 'tasks',
      actionId: 'board',
      params: { id: '2' }
    }).tabs).toHaveLength(2);
    const browser = addClosableTab(emptySecondaryPanelState(), {
      kind: 'browser',
      title: 'Browser',
      url: 'https://example.com'
    });
    expect(addClosableTab(browser, { kind: 'browser', title: 'Browser', url: 'https://example.com' }).tabs).toHaveLength(1);
    expect(addClosableTab(browser, { kind: 'browser', title: 'Browser', url: 'https://example.com/' }).tabs).toHaveLength(1);
    expect(addClosableTab(browser, { kind: 'browser', title: 'Browser', url: 'https://zana.ai' }).tabs).toHaveLength(2);
    const preview = addClosableTab(emptySecondaryPanelState(), {
      kind: 'browser',
      title: 'localhost',
      url: 'http://localhost:5173/'
    });
    const focused = addClosableTab(preview, {
      kind: 'browser',
      title: 'localhost',
      url: 'http://127.0.0.1:5173/dashboard'
    });
    expect(focused.tabs).toHaveLength(1);
    expect(focused.activeId).toBe(preview.tabs[0]?.id);
    expect(addClosableTab(preview, { kind: 'browser', title: 'localhost', url: 'http://localhost:5174' }).tabs).toHaveLength(2);
    const emptyBrowser = addClosableTab(emptySecondaryPanelState(), { kind: 'browser', title: 'Browser', url: '' });
    expect(addClosableTab(emptyBrowser, { kind: 'browser', title: 'Browser', url: '' }).tabs).toHaveLength(2);
    const explorer = addClosableTab(emptySecondaryPanelState(), { kind: 'explorer', title: 'Explorer' });
    expect(addClosableTab(explorer, { kind: 'explorer', title: 'Explorer' }).tabs).toHaveLength(1);
    const inbox = addClosableTab(emptySecondaryPanelState(), { kind: 'inbox', title: 'Inbox' });
    expect(addClosableTab(inbox, { kind: 'inbox', title: 'Inbox' }).tabs).toHaveLength(1);
  });

  it('reuses a blank agent composer but keeps each started conversation in its own tab', () => {
    const blank = addClosableTab(emptySecondaryPanelState(), { kind: 'agent', title: 'Agent' });
    expect(addClosableTab(blank, { kind: 'agent', title: 'Agent' }).tabs).toHaveLength(1);
    const started = patchClosableTab(blank, blank.activeId, { threadId: 't1' });
    const another = addClosableTab(started, { kind: 'agent', title: 'Agent' });
    expect(another.tabs.map((tab) => tab.threadId)).toEqual(['t1', undefined]);
    const back = addClosableTab(another, { kind: 'agent', title: 'Agent', threadId: 't1' });
    expect(back.tabs).toHaveLength(2);
    expect(back.activeId).toBe(blank.activeId);
  });

  it('round-trips an agent tab thread id and drops an empty one', () => {
    const parsed = parseSecondaryPanelState({
      version: 1,
      isOpen: true,
      activeId: 'agent:1',
      tabs: [
        { id: 'agent:1', kind: 'agent', title: 'Agent', threadId: 't1' },
        { id: 'agent:2', kind: 'agent', title: 'Agent', threadId: '' }
      ]
    });
    expect(parsed.tabs.map((tab) => [tab.kind, tab.threadId])).toEqual([['agent', 't1'], ['agent', undefined]]);
  });

  it.each(['file-preview', 'storage-preview'] as const)('refreshes an explicit repeated %s while retaining the tab identity', (kind) => {
    const opened = addClosableTab(emptySecondaryPanelState(), { kind, path: 'report.md', title: 'Report', lineNumber: 3 });
    const repeated = addClosableTab(opened, { kind, path: 'report.md', title: 'Report' });
    expect(repeated.tabs).toHaveLength(1);
    expect(repeated.tabs[0]).toMatchObject({ id: opened.tabs[0].id, lineNumber: 3, previewRevision: 1 });
    const next = addClosableTab(repeated, { kind, path: 'report.md', title: 'Report', lineNumber: 9 });
    expect(next.tabs[0]).toMatchObject({ id: opened.tabs[0].id, lineNumber: 9, previewRevision: 2 });
  });

  it('leaves inactive tabs in place when closing another tab', () => {
    const first = addClosableTab(emptySecondaryPanelState(), { kind: 'new-tab', title: 'New Tab' });
    const second = addClosableTab(first, { kind: 'new-tab', title: 'New Tab' });
    const closed = closeClosableTab(second, first.tabs[0]!.id);
    expect(closed.tabs).toHaveLength(1);
    expect(closed.activeId).toBe(second.tabs[1]?.id);
  });

  it('patches a closable tab url in place', () => {
    const opened = addClosableTab(emptySecondaryPanelState(), {
      kind: 'browser',
      title: 'Browser',
      url: 'https://example.com'
    });
    const patched = patchClosableTab(opened, opened.tabs[0]!.id, { url: 'https://zana.ai' });
    expect(patched.tabs[0]?.url).toBe('https://zana.ai');
    expect(patched.tabs[0]?.id).toBe(opened.tabs[0]?.id);
    expect(patchClosableTab(patched, patched.tabs[0]!.id, { url: 'https://zana.ai' })).toBe(patched);
    expect(patchClosableTab(patched, 'missing', { title: 'Nope' })).toBe(patched);
  });

  it('falls back when persisted JSON is invalid or storage throws', () => {
    const memory = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (key) => {
        if (key.includes('throw-get')) throw new Error('fail');
        return memory.get(key) ?? null;
      },
      setItem: (key, value) => {
        if (key.includes('throw-set')) throw new Error('fail');
        memory.set(key, value);
      },
      removeItem: (key) => { memory.delete(key); },
      clear: () => memory.clear(),
      key: (index) => [...memory.keys()][index] ?? null,
      get length() { return memory.size; }
    } as Storage;
    localStorage.setItem(storageKeyForThread('bad'), '{');
    expect(loadSecondaryPanelState('bad')).toEqual(emptySecondaryPanelState());
    expect(parseSecondaryPanelState(null)).toEqual(emptySecondaryPanelState());
    expect(parseSecondaryPanelState({ version: 2 })).toEqual(emptySecondaryPanelState());
    expect(() => persistSecondaryPanelState('throw-set', emptySecondaryPanelState())).not.toThrow();
    expect(loadSecondaryPanelState('throw-get')).toEqual(emptySecondaryPanelState());
    expect(loadSecondaryPanelState('never-set')).toEqual(emptySecondaryPanelState());
    const opened = addClosableTab(emptySecondaryPanelState(), {
      kind: 'browser',
      title: 'Browser',
      url: 'https://example.com'
    });
    const patchedUnknown = patchClosableTab(opened, 'missing', { title: 'Nope' });
    expect(patchedUnknown.tabs[0]?.url).toBe('https://example.com');
    expect(uniqueTabSuffix(() => 'fixed')).toBe('fixed');
    expect(uniqueTabSuffix(undefined).length).toBeGreaterThan(4);
    expect(restoreIfThread(undefined)).toEqual(emptySecondaryPanelState());
    persistIfThread(undefined, emptySecondaryPanelState());
    persistIfThread('kept', opened);
    expect(loadSecondaryPanelState('kept').tabs).toHaveLength(1);
    expect(restoreSecondaryPanel('missing', { defaultOpen: true }).isOpen).toBe(true);
    expect(restoreSecondaryPanel('kept', { defaultOpen: true }).tabs).toHaveLength(1);
    const originalStorage = globalThis.localStorage;
    // @ts-expect-error -- simulate a worker without storage
    delete globalThis.localStorage;
    expect(loadSecondaryPanelState('x')).toEqual(emptySecondaryPanelState());
    expect(() => persistSecondaryPanelState('x', emptySecondaryPanelState())).not.toThrow();
    persistIfThread('y', emptySecondaryPanelState());
    globalThis.localStorage = originalStorage;
  });

  it('loads a legacy thread storage key and defaults agents open', () => {
    const memory = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => { memory.set(key, value); },
      removeItem: (key) => { memory.delete(key); },
      clear: () => memory.clear(),
      key: (index) => [...memory.keys()][index] ?? null,
      get length() { return memory.size; }
    } as Storage;
    memory.set('zcc.thread.secondaryPanel.legacy-thread', JSON.stringify({
      version: 1,
      isOpen: true,
      isMaximized: false,
      widthPx: 400,
      activeId: 'info',
      tabs: []
    }));
    expect(loadSecondaryPanelState('legacy-thread')).toMatchObject({ isOpen: true, widthPx: 400 });
    persistSecondaryPanelState('legacy-thread', emptySecondaryPanelState({ isOpen: true }));
    expect(localStorage.getItem(storageKeyForThread('legacy-thread'))).toContain('"isOpen":true');
    expect(emptySecondaryPanelState({ isOpen: true }).isOpen).toBe(true);
    expect(emptySecondaryPanelState().isOpen).toBe(false);
  });
});

describe('openAgentDraft', () => {
  it('opens a new agent tab with the draft, then re-seeds that blank composer', () => {
    const first = openAgentDraft(emptySecondaryPanelState(), { title: 'Doc', draft: 'Review', projectId: 'p1', view: 'dd_1' });
    expect(first.isOpen).toBe(true);
    expect(first.tabs).toHaveLength(1);
    const tab = first.tabs[0]!;
    expect(tab).toMatchObject({ kind: 'agent', title: 'Doc', draft: 'Review', draftProjectId: 'p1', draftView: 'dd_1' });
    expect(first.activeId).toBe(tab.id);

    const away = selectPinnedView(first, 'info');
    const second = openAgentDraft(away, { title: 'Agent', draft: 'Fill gaps' });
    expect(second.tabs).toHaveLength(1);
    expect(second.activeId).toBe(tab.id);
    expect(second.tabs[0]).toMatchObject({ id: tab.id, title: 'Agent', draft: 'Fill gaps', draftRevision: 1 });
    expect(second.tabs[0]!.draftProjectId).toBeUndefined();
    expect(second.tabs[0]!.draftView).toBeUndefined();
    expect(openAgentDraft(second, { title: 'Agent', draft: 'x' }).tabs[0]!.draftRevision).toBe(2);
  });

  it('keeps a bot reply draft in its tab until submission and persists only the started thread', () => {
    const id = 'bot-reply:31';
    const initial = addClosableTab(emptySecondaryPanelState(), {
      id, kind: 'agent', title: 'Scout · The build passed', botReplySourceSeq: 31,
      draftBotReply: { sourceSeq: 31, text: 'The build passed.' }
    });
    const typed = patchClosableTab(initial, id, { draft: 'What changed?' });
    expect(typed.tabs[0]?.draft).toBe('What changed?');
    const hidden = closeSecondaryPanel(typed);
    expect(activateClosableTab(hidden, id).tabs[0]?.draft).toBe('What changed?');
    expect(openAgentDraft(typed, { title: 'Regular agent', draft: 'Different work' }).tabs).toHaveLength(2);
    persistSecondaryPanelState('bot-reply-safety', typed);
    expect(loadSecondaryPanelState('bot-reply-safety').tabs).toEqual([]);
    const started = patchClosableTab(typed, id, { threadId: 'topic', draft: undefined, draftBotReply: undefined });
    persistSecondaryPanelState('bot-reply-safety', started);
    expect(loadSecondaryPanelState('bot-reply-safety').tabs).toEqual([{
      id, kind: 'agent', title: 'Scout · The build passed', botReplySourceSeq: 31, threadId: 'topic'
    }]);
  });

  it('cleans restored routine tab titles without editing other agent tabs', () => {
    const title = 'Scout · **Check**\nBuild failed';
    const parsed = parseSecondaryPanelState({ version: 1, tabs: [
      { kind: 'agent', id: 'reply', title, botReplySourceSeq: 31 },
      { kind: 'agent', id: 'chat', title, botDiscussion: true },
      { kind: 'agent', id: 'ordinary', title }
    ] });
    expect(parsed.tabs.map(tab => tab.title)).toEqual(['Scout · Check Build failed', 'Scout · Check Build failed', title]);
  });

  it('recognizes an older bot discussion tab when reopened and persists its updated type', () => {
    const discussion = { kind: 'agent', title: 'Scout · Release plan', threadId: 'topic' } as const;
    const previous = addClosableTab(emptySecondaryPanelState(), discussion);
    const reopened = addClosableTab(previous, { ...discussion, botDiscussion: true });
    expect(reopened.activeId).toBe(previous.activeId);
    persistSecondaryPanelState('bot-discussion', reopened);
    expect(loadSecondaryPanelState('bot-discussion').tabs).toEqual([
      { ...discussion, id: previous.activeId, botDiscussion: true }
    ]);
  });

  it('never touches a started conversation and never persists the draft', () => {
    const started = addClosableTab(emptySecondaryPanelState(), { kind: 'agent', title: 'Chat', threadId: 't1' });
    const selection = { version: 1 as const, path: 'README.md', text: 'Private snapshot' };
    const next = openAgentDraft(started, { title: 'Doc', draft: 'Private unsent request', selection, references: [{ version: 1, label: 'Selection', text: 'Private snapshot' }] });
    expect(next.tabs[1]?.draftSelection).toEqual(selection);
    expect(next.tabs).toHaveLength(2);
    expect(next.tabs[0]).toMatchObject({ threadId: 't1', title: 'Chat' });
    expect(next.tabs[0]).not.toHaveProperty('draft');
    persistSecondaryPanelState('draft-safety', next);
    const raw = localStorage.getItem(storageKeyForThread('draft-safety'))!;
    expect(raw).not.toContain('Private');
    expect(raw).not.toContain('draft');
    const restored = loadSecondaryPanelState('draft-safety');
    expect(restored.tabs[0]).toMatchObject({ threadId: 't1', title: 'Chat' });
    expect(restored.tabs[1]).not.toHaveProperty('draft');
    expect(restored.tabs[1]).not.toHaveProperty('draftProjectId');
  });
});

describe('openPluginTool', () => {
  it('opens one tab per action, then focuses it and patches only given params', () => {
    const first = openPluginTool(emptySecondaryPanelState(), { pluginId: 'sf', actionId: 'graph', title: 'Graph', layout: 'flush' });
    expect(first.isOpen).toBe(true);
    expect(first.tabs).toHaveLength(1);
    const tab = first.tabs[0]!;
    expect(tab).toMatchObject({ kind: 'plugin', title: 'Graph', moduleId: 'sf', actionId: 'graph', params: null, layout: 'flush' });
    expect(first.activeId).toBe(tab.id);

    const other = openPluginTool(first, { pluginId: 'sf', actionId: 'test', title: 'Test' });
    expect(other.tabs).toHaveLength(2);
    expect(other.tabs[1]).not.toHaveProperty('layout');

    const refocused = openPluginTool(closeSecondaryPanel(other), { pluginId: 'sf', actionId: 'graph', title: 'Ignored' });
    expect(refocused.tabs).toHaveLength(2);
    expect(refocused.isOpen).toBe(true);
    expect(refocused.activeId).toBe(tab.id);
    expect(refocused.tabs[0]).toMatchObject({ title: 'Graph', params: null });

    const patched = openPluginTool(refocused, { pluginId: 'sf', actionId: 'graph', title: 'Graph', params: { node: 'n1' } });
    expect(patched.tabs[0]).toMatchObject({ params: { node: 'n1' } });
    // Another plugin's action with the same id is its own tab.
    expect(openPluginTool(patched, { pluginId: 'gus', actionId: 'graph', title: 'Graph' }).tabs).toHaveLength(3);
  });
});

describe('plugin tab state', () => {
  const open = () => addClosableTab(emptySecondaryPanelState(), {
    kind: 'plugin', title: 'Docs', moduleId: 'm', actionId: 'a', params: { docId: 'd1' }
  });

  it('stores state without changing tab identity', () => {
    const state = open();
    const id = state.tabs[0]!.id;
    const saved = setClosableTabState(state, id, { docId: 'd2' });
    expect(saved.tabs[0]!.tabState).toEqual({ docId: 'd2' });
    expect(saved.tabs[0]!.params).toEqual({ docId: 'd1' });
    // Re-opening with the original params still focuses the same tab.
    const reopened = addClosableTab({ ...saved, activeId: 'info' }, { kind: 'plugin', title: 'Docs', moduleId: 'm', actionId: 'a', params: { docId: 'd1' } });
    expect(reopened.tabs).toHaveLength(1);
    expect(reopened.activeId).toBe(id);
  });

  it('ignores equal, unknown, non-plugin and oversized writes', () => {
    const state = open();
    const id = state.tabs[0]!.id;
    const saved = setClosableTabState(state, id, { a: 1 });
    expect(setClosableTabState(saved, id, { a: 1 })).toBe(saved);
    expect(setClosableTabState(state, 'missing', { a: 1 })).toBe(state);
    const withTerminal = addClosableTab(state, { kind: 'terminal', title: 'T', sessionId: 's' });
    expect(setClosableTabState(withTerminal, withTerminal.activeId, { a: 1 })).toBe(withTerminal);
    expect(setClosableTabState(saved, id, 'x'.repeat(MAX_TAB_STATE_BYTES + 1))).toBe(saved);
    expect(setClosableTabState(saved, id, null).tabs[0]!.tabState).toBeNull();
    // The cap counts UTF-8 bytes: 3-byte characters pass by length but not by size.
    expect(setClosableTabState(saved, id, '€'.repeat(MAX_TAB_STATE_BYTES / 3 + 1))).toBe(saved);
  });

  it('clears state when params change and keeps it otherwise', () => {
    const state = open();
    const id = state.tabs[0]!.id;
    const saved = setClosableTabState(state, id, { a: 1 });
    expect(patchClosableTab(saved, id, { title: 'Renamed' }).tabs[0]!.tabState).toEqual({ a: 1 });
    expect(patchClosableTab(saved, id, { params: { docId: 'd1' } })).toBe(saved);
    const changed = patchClosableTab(saved, id, { params: { docId: 'd9' } });
    expect(changed.tabs[0]!.tabState).toBeUndefined();
    expect(changed.tabs[0]!.params).toEqual({ docId: 'd9' });
  });

  it('persists valid state and drops invalid or oversized stored state', () => {
    const raw = (tabState: unknown) => ({
      version: 1, isOpen: true, isMaximized: false, widthPx: 400, activeId: 'p',
      tabs: [{ id: 'p', kind: 'plugin', title: 'Docs', moduleId: 'm', tabState }]
    });
    expect(parseSecondaryPanelState(raw({ docId: 'd' })).tabs[0]!.tabState).toEqual({ docId: 'd' });
    expect(parseSecondaryPanelState(raw('x'.repeat(MAX_TAB_STATE_BYTES + 1))).tabs[0]!.tabState).toBeUndefined();
    expect(parseSecondaryPanelState(raw(null)).tabs[0]!.tabState).toBeUndefined();
    const notPlugin = { ...raw({ a: 1 }), tabs: [{ id: 't', kind: 'terminal', title: 'T', tabState: { a: 1 } }], activeId: 't' };
    expect(parseSecondaryPanelState(notPlugin).tabs[0]!.tabState).toBeUndefined();
  });
});
it('retains a local preview refresh revision through restoration and ignores malformed revisions', () => {
  const state = { ...emptySecondaryPanelState(), tabs: [{ id: 'html', kind: 'file-preview', title: 'Result', path: 'result.html', previewRevision: 2 }] };
  expect(parseSecondaryPanelState(JSON.parse(JSON.stringify(state))).tabs[0]?.previewRevision).toBe(2);
  for (const previewRevision of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '2', null]) {
    expect(parseSecondaryPanelState({ ...state, tabs: [{ ...state.tabs[0], previewRevision }] }).tabs[0]?.previewRevision).toBeUndefined();
  }
});

describe('secondaryPanelWidthForShare', () => {
  it('keeps the panel share as the container grows or shrinks', () => {
    expect(secondaryPanelWidthForShare(0.5, 1800)).toBe(900);
    expect(secondaryPanelWidthForShare(0.5, 800)).toBe(400);
  });
  it('clamps to the min and max ratio', () => {
    expect(secondaryPanelWidthForShare(0.25, 600)).toBe(288);
    expect(secondaryPanelWidthForShare(0.9, 1000)).toBe(700);
  });
  it('falls back to the minimum width for unusable input', () => {
    expect(secondaryPanelWidthForShare(0, 900)).toBe(288);
    expect(secondaryPanelWidthForShare(0.5, 0)).toBe(288);
  });
});
