import type { BotReplyDraftSource } from './BotReplyDraft.js';
import { botDiscussionTitle } from '../../../lib/bot-discussion-title.js';
import type { PanelBotDraft } from './RecordBotComposer.js';
import type { ContextReference } from '@zana-ai/zcc-plugin-sdk/app';
import { browserPreviewIdentity } from '@zana-ai/zcc-desktop-contract';
import type { JsonValue } from '@zana-ai/zcc-domain/thread-runtime';
import type { EditorSelection } from '@zana-ai/zcc-plugin-sdk/app';

export const SECONDARY_PANEL_STORAGE_PREFIX = 'zcc.secondaryPanel.';
export const LEGACY_THREAD_STORAGE_PREFIX = 'zcc.thread.secondaryPanel.';
export const SECONDARY_PANEL_DEFAULT_WIDTH_PX = 352;
export const SECONDARY_PANEL_MIN_WIDTH_PX = 288;
export const SECONDARY_PANEL_MAX_WIDTH_RATIO = 0.7;
export const SECONDARY_PANEL_OPEN_WIDTH_RATIO = 0.5;
export const SECONDARY_PANEL_MODAL_OPEN_WIDTH_RATIO = 0.33;
/** Largest JSON size of a plugin tab's persisted `tabState`. */
export const MAX_TAB_STATE_BYTES = 8 * 1024;

export type PinnedSecondaryView = 'info' | 'diff' | 'plan';

export type ClosableSecondaryTabKind =
  | 'new-tab'
  | 'file-preview'
  | 'storage-preview'
  | 'browser'
  | 'terminal'
  | 'explorer'
  | 'inbox'
  | 'plugin'
  | 'agent';

export interface ClosableSecondaryTab {
  id: string;
  kind: ClosableSecondaryTabKind;
  title: string;
  path?: string;
  url?: string;
  sessionId?: string;
  /** Agent tab: the thread its composer started; absent while still composing. */
  threadId?: string;
  /**
   * Agent tab: text a plugin page asked to prefill the composer with. Transient
   * like any unsent composer text, so it is never persisted.
   */
  draft?: string;
  /** Unsent context snapshot; never persisted with the tab. */
  draftSelection?: EditorSelection;
  /** Agent tab: the project the draft's composer starts on. */
  draftProjectId?: string;
  draftReferences?: ContextReference[];
  draftBot?: PanelBotDraft;
  /** Unsent bot reply context, local to this panel. */
  draftBotReply?: BotReplyDraftSource;
  /** The original Home message of a started bot reply. */
  botReplySourceSeq?: number;
  /** A Bot Home discussion that started without a specific source message. */
  botDiscussion?: true;
  replyFileCount?: number;
  /** Agent tab: the view the draft is about, recorded on the thread it starts. */
  draftView?: string;
  /** Bumped whenever `draft` is replaced, so the composer re-seeds its text. */
  draftRevision?: number;
  moduleId?: string;
  actionId?: string;
  pluginId?: string;
  params?: JsonValue | null;
  /**
   * Plugin tab: small view state the plugin saved with the tab. Kept apart from
   * `params` because tab reuse matches on `params`; cleared when `params` change.
   */
  tabState?: JsonValue | null;
  layout?: 'padded' | 'flush';
  openerKey?: string | null;
  automationTargetId?: string | null;
  lineNumber?: number | null;
  /** Local reload signal for an explicit repeat file-open request. */
  previewRevision?: number;
}

export interface ThreadSecondaryPanelState {
  version: 1;
  isOpen: boolean;
  isMaximized: boolean;
  widthPx: number;
  activeId: string;
  tabs: ClosableSecondaryTab[];
  /**
   * The Changes (workspace diff) view is closed by default. Opening it, from the
   * add-tool menu, a file-change row or an agent `preview_file` diff request,
   * sets this; closing it clears it. Absent means closed.
   */
  changesOpen?: true;
}

export const INFO_PIN_ID = 'info';
export const DIFF_PIN_ID = 'diff';
export const PLAN_PIN_ID = 'plan';

export function secondaryPanelStatesEqual(
  a: ThreadSecondaryPanelState,
  b: ThreadSecondaryPanelState
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function emptySecondaryPanelState(options?: { isOpen?: boolean }): ThreadSecondaryPanelState {
  return {
    version: 1,
    isOpen: options?.isOpen === true,
    isMaximized: false,
    widthPx: SECONDARY_PANEL_DEFAULT_WIDTH_PX,
    activeId: INFO_PIN_ID,
    tabs: []
  };
}

export function storageKeyForOwner(ownerId: string): string {
  return `${SECONDARY_PANEL_STORAGE_PREFIX}${ownerId}`;
}

export function storageKeyForThread(threadId: string): string {
  return storageKeyForOwner(threadId);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonValue(value: unknown): JsonValue | null {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value)) as JsonValue;
  } catch {
    return null;
  }
}

function tabStateWithinCap(value: JsonValue | null): boolean {
  try {
    return new TextEncoder().encode(JSON.stringify(value ?? null) ?? 'null').length <= MAX_TAB_STATE_BYTES;
  } catch {
    return false;
  }
}

function isTabKind(value: unknown): value is ClosableSecondaryTabKind {
  return (
    value === 'new-tab'
    || value === 'file-preview'
    || value === 'storage-preview'
    || value === 'browser'
    || value === 'terminal'
    || value === 'explorer'
    || value === 'inbox'
    || value === 'plugin'
    || value === 'agent'
  );
}

function parseTabState(value: unknown): { tabState: JsonValue } | Record<string, never> {
  const parsed = parseJsonValue(value);
  return parsed !== null && tabStateWithinCap(parsed) ? { tabState: parsed } : {};
}

function parseTab(value: unknown): ClosableSecondaryTab | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !isTabKind(value.kind)) return null;
  if (typeof value.title !== 'string') return null;
  return {
    id: value.id,
    kind: value.kind,
    title: value.kind === 'agent' && (value.botDiscussion === true || typeof value.botReplySourceSeq === 'number')
      ? botDiscussionTitle(value.title) : value.title,
    ...(typeof value.path === 'string' ? { path: value.path } : {}),
    ...(typeof value.url === 'string' ? { url: value.url } : {}),
    ...(typeof value.sessionId === 'string' ? { sessionId: value.sessionId } : {}),
    ...(typeof value.threadId === 'string' && value.threadId.length > 0 ? { threadId: value.threadId } : {}),
    ...(typeof value.botReplySourceSeq === 'number' && Number.isSafeInteger(value.botReplySourceSeq) && value.botReplySourceSeq > 0
      ? { botReplySourceSeq: value.botReplySourceSeq } : {}),
    ...(value.kind === 'agent' && value.botDiscussion === true ? { botDiscussion: true as const } : {}),
    ...(value.kind === 'agent' && typeof value.replyFileCount === 'number' && Number.isSafeInteger(value.replyFileCount) && value.replyFileCount > 0
      ? { replyFileCount: value.replyFileCount } : {}),
    ...(typeof value.moduleId === 'string' ? { moduleId: value.moduleId } : {}),
    ...(typeof value.actionId === 'string' ? { actionId: value.actionId } : {}),
    ...(typeof value.pluginId === 'string' ? { pluginId: value.pluginId } : {}),
    ...(value.layout === 'padded' || value.layout === 'flush' ? { layout: value.layout } : {}),
    ...(value.openerKey === null || typeof value.openerKey === 'string' ? { openerKey: value.openerKey } : {}),
    ...(value.automationTargetId === null || typeof value.automationTargetId === 'string'
      ? { automationTargetId: value.automationTargetId }
      : {}),
    ...(typeof value.lineNumber === 'number' && value.lineNumber > 0
      ? { lineNumber: Math.floor(value.lineNumber) }
      : {}),
    ...(typeof value.previewRevision === 'number' && Number.isSafeInteger(value.previewRevision) && value.previewRevision >= 0
      ? { previewRevision: value.previewRevision }
      : {}),
    ...('params' in value ? { params: parseJsonValue(value.params) } : {}),
    ...(value.kind === 'plugin' && value.tabState != null ? parseTabState(value.tabState) : {})
  };
}

export function parseSecondaryPanelState(raw: unknown): ThreadSecondaryPanelState {
  const fallback = emptySecondaryPanelState();
  if (!isRecord(raw) || raw.version !== 1) return fallback;
  const parsedTabs = Array.isArray(raw.tabs)
    ? raw.tabs.map(parseTab).filter((tab): tab is ClosableSecondaryTab => tab !== null)
    : [];
  const seenIds = new Set<string>();
  const tabs = parsedTabs.filter((tab) => {
    if (seenIds.has(tab.id)) return false;
    seenIds.add(tab.id);
    return true;
  });
  const activeId = typeof raw.activeId === 'string' ? raw.activeId : INFO_PIN_ID;
  // Saved panels that were showing Changes before it became opt-in keep it open.
  const changesOpen = raw.changesOpen === true || activeId === DIFF_PIN_ID;
  const known = new Set<string>([INFO_PIN_ID, DIFF_PIN_ID, PLAN_PIN_ID, ...tabs.map((tab) => tab.id)]);
  return {
    version: 1,
    isOpen: raw.isOpen === true,
    isMaximized: raw.isMaximized === true,
    widthPx: clampWidth(typeof raw.widthPx === 'number' ? raw.widthPx : fallback.widthPx),
    activeId: known.has(activeId) ? activeId : INFO_PIN_ID,
    tabs,
    ...(changesOpen ? { changesOpen: true as const } : {})
  };
}

export function clampWidth(widthPx: number, containerWidthPx = 1200): number {
  const max = Math.max(
    SECONDARY_PANEL_MIN_WIDTH_PX,
    Math.floor(containerWidthPx * SECONDARY_PANEL_MAX_WIDTH_RATIO)
  );
  return Math.min(max, Math.max(SECONDARY_PANEL_MIN_WIDTH_PX, Math.round(widthPx)));
}

/** Pixel width for a panel that holds `share` (width / container) of a container, clamped (#886). */
export function secondaryPanelWidthForShare(share: number, containerPx: number): number {
  if (!(share > 0) || !(containerPx > 0)) return SECONDARY_PANEL_MIN_WIDTH_PX;
  return clampWidth(share * containerPx, containerPx);
}

export function secondaryPanelOpenWidthPx(containerWidthPx: number, modal: boolean): number {
  const ratio = modal ? SECONDARY_PANEL_MODAL_OPEN_WIDTH_RATIO : SECONDARY_PANEL_OPEN_WIDTH_RATIO;
  return containerWidthPx * ratio;
}

export function applySecondaryPanelOpenWidth(
  previous: ThreadSecondaryPanelState,
  next: ThreadSecondaryPanelState,
  layout: { containerWidthPx: number; modal: boolean }
): ThreadSecondaryPanelState {
  if (previous.isOpen || !next.isOpen) return next;
  if (!(layout.containerWidthPx > 0)) return next;
  return setSecondaryPanelWidth(
    next,
    secondaryPanelOpenWidthPx(layout.containerWidthPx, layout.modal),
    layout.containerWidthPx
  );
}

function readStoredPanelRaw(ownerId: string): string | null {
  return localStorage.getItem(storageKeyForOwner(ownerId))
    ?? localStorage.getItem(`${LEGACY_THREAD_STORAGE_PREFIX}${ownerId}`);
}

export function hasStoredSecondaryPanel(ownerId: string): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return readStoredPanelRaw(ownerId) != null;
  } catch {
    return false;
  }
}

export function loadSecondaryPanelState(
  ownerId: string,
  fallback: ThreadSecondaryPanelState = emptySecondaryPanelState()
): ThreadSecondaryPanelState {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = readStoredPanelRaw(ownerId);
    if (!raw) return fallback;
    return parseSecondaryPanelState(JSON.parse(raw) as unknown);
  } catch {
    return fallback;
  }
}

export function persistSecondaryPanelState(ownerId: string, state: ThreadSecondaryPanelState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const persisted = {
      ...state,
      tabs: state.tabs.filter(tab => (!tab.draftBot && !tab.draftBotReply) || tab.threadId).map(({ draftBotReply: _reply, draftBot: _bot, draft: _draft, draftSelection: _selection, draftReferences: _references,
        draftProjectId: _project, draftView: _view, draftRevision: _revision, ...tab }) => tab)
    };
    localStorage.setItem(storageKeyForOwner(ownerId), JSON.stringify(persisted));
  } catch {
    /* quota / private mode */
  }
}

export function uniqueTabSuffix(randomUUID?: () => string): string {
  return typeof randomUUID === 'function'
    ? randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function restoreSecondaryPanel(
  ownerId: string | undefined,
  options?: { defaultOpen?: boolean }
): ThreadSecondaryPanelState {
  const fallback = emptySecondaryPanelState({ isOpen: options?.defaultOpen === true });
  return loadSecondaryPanelState(ownerId ?? 'pending', fallback);
}

export function persistSecondaryPanel(
  ownerId: string | undefined,
  state: ThreadSecondaryPanelState
): void {
  if (!ownerId) return;
  persistSecondaryPanelState(ownerId, state);
}

export function restoreIfThread(threadId: string | undefined): ThreadSecondaryPanelState {
  return restoreSecondaryPanel(threadId);
}

export function persistIfThread(threadId: string | undefined, state: ThreadSecondaryPanelState): void {
  persistSecondaryPanel(threadId, state);
}

function mintTabId(kind: ClosableSecondaryTabKind): string {
  return `${kind}:${uniqueTabSuffix(globalThis.crypto?.randomUUID?.bind(globalThis.crypto))}`;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]));
  }
  return value;
}

/** JSON text of a value with object keys sorted, so key order never makes equal values differ. */
export function stableParams(value: unknown): string {
  try {
    return JSON.stringify(sortKeys(value ?? null)) ?? 'null';
  } catch {
    return 'null';
  }
}

export function openSecondaryPanel(state: ThreadSecondaryPanelState): ThreadSecondaryPanelState {
  return { ...state, isOpen: true };
}

export function closeSecondaryPanel(state: ThreadSecondaryPanelState): ThreadSecondaryPanelState {
  return { ...state, isOpen: false, isMaximized: false };
}

export function toggleSecondaryPanelMaximized(state: ThreadSecondaryPanelState): ThreadSecondaryPanelState {
  if (!state.isOpen) return { ...state, isOpen: true, isMaximized: true };
  return { ...state, isMaximized: !state.isMaximized };
}

export function selectPinnedView(
  state: ThreadSecondaryPanelState,
  pin: PinnedSecondaryView
): ThreadSecondaryPanelState {
  if (pin === DIFF_PIN_ID) return openChangesView(state);
  if (state.isOpen && state.activeId === pin) return state;
  return { ...state, isOpen: true, activeId: pin };
}

/** Show the Changes view, adding it to the panel when it is closed. */
export function openChangesView(state: ThreadSecondaryPanelState): ThreadSecondaryPanelState {
  if (state.isOpen && state.activeId === DIFF_PIN_ID && state.changesOpen) return state;
  return { ...state, isOpen: true, activeId: DIFF_PIN_ID, changesOpen: true };
}

/** Remove the Changes view from the panel; it can be reopened at any time. */
export function closeChangesView(state: ThreadSecondaryPanelState): ThreadSecondaryPanelState {
  if (!state.changesOpen && state.activeId !== DIFF_PIN_ID) return state;
  const { changesOpen: _closed, ...rest } = state;
  return state.activeId === DIFF_PIN_ID ? { ...rest, activeId: INFO_PIN_ID } : rest;
}

export function setSecondaryPanelWidth(
  state: ThreadSecondaryPanelState,
  widthPx: number,
  containerWidthPx?: number
): ThreadSecondaryPanelState {
  const nextWidth = clampWidth(widthPx, containerWidthPx);
  if (state.widthPx === nextWidth) return state;
  return { ...state, widthPx: nextWidth };
}

export function addClosableTab(
  state: ThreadSecondaryPanelState,
  input: Omit<ClosableSecondaryTab, 'id'> & { id?: string }
): ThreadSecondaryPanelState {
  const existing = matchExistingTab(state.tabs, input);
  if (existing) {
    const nextLine = input.lineNumber !== undefined ? input.lineNumber : existing.lineNumber;
    const refreshPreview = input.kind === 'file-preview' || input.kind === 'storage-preview';
    const markBotDiscussion = input.botDiscussion && !existing.botDiscussion;
    if (refreshPreview || nextLine !== existing.lineNumber || markBotDiscussion) {
      return {
        ...state,
        isOpen: true,
        activeId: existing.id,
        tabs: state.tabs.map((tab) => (tab.id === existing.id ? {
          ...tab,
          lineNumber: nextLine,
          ...(markBotDiscussion ? { botDiscussion: true } : {}),
          ...(refreshPreview ? { previewRevision: (tab.previewRevision ?? 0) + 1 } : {})
        } : tab))
      };
    }
    return { ...state, isOpen: true, activeId: existing.id };
  }
  const tab: ClosableSecondaryTab = {
    ...input,
    id: input.id ?? mintTabId(input.kind)
  };
  const tabs = replaceConsumedNewTab(state, tab);
  return { ...state, isOpen: true, activeId: tab.id, tabs };
}

function matchExistingTab(
  tabs: ClosableSecondaryTab[],
  input: Omit<ClosableSecondaryTab, 'id'> & { id?: string }
): ClosableSecondaryTab | undefined {
  return tabs.find((tab) => {
    if (tab.kind !== input.kind) return false;
    // Native tab identity takes precedence over URL reuse, including blank tabs.
    if (input.id !== undefined) return tab.id === input.id;
    if (input.kind === 'explorer' || input.kind === 'inbox') return true;
    if (input.kind === 'file-preview' || input.kind === 'storage-preview') return tab.path === input.path;
    if (input.kind === 'terminal') return tab.sessionId === input.sessionId;
    // A blank agent composer is reused; each started conversation is its own tab.
    if (input.kind === 'agent') return !tab.draftBotReply && (tab.threadId ?? null) === (input.threadId ?? null);
    if (input.kind === 'plugin') {
      if (input.actionId) {
        return (
          tab.moduleId === input.moduleId
          && tab.actionId === input.actionId
          && stableParams(tab.params) === stableParams(input.params)
        );
      }
      return tab.moduleId === input.moduleId && !tab.actionId;
    }
    if (input.kind === 'browser') {
      const next = browserPreviewIdentity(input.url ?? '');
      return next !== null && browserPreviewIdentity(tab.url ?? '') === next;
    }
    return false;
  });
}

function replaceConsumedNewTab(
  state: ThreadSecondaryPanelState,
  next: ClosableSecondaryTab
): ClosableSecondaryTab[] {
  if (next.kind === 'new-tab') return [...state.tabs, next];
  const active = state.tabs.find((tab) => tab.id === state.activeId);
  if (active?.kind === 'new-tab') {
    return state.tabs.map((tab) => (tab.id === active.id ? next : tab));
  }
  return [...state.tabs, next];
}

export function closeClosableTab(
  state: ThreadSecondaryPanelState,
  tabId: string
): ThreadSecondaryPanelState {
  const tabs = state.tabs.filter((tab) => tab.id !== tabId);
  if (state.activeId !== tabId) return { ...state, tabs };
  return { ...state, tabs, activeId: INFO_PIN_ID };
}

export function activateClosableTab(
  state: ThreadSecondaryPanelState,
  tabId: string
): ThreadSecondaryPanelState {
  if (!state.tabs.some((tab) => tab.id === tabId)) return state;
  return { ...state, isOpen: true, activeId: tabId };
}

/**
 * A plugin page asked for a prefilled composer: the blank composer tab is
 * re-seeded (not stacked), otherwise a new agent tab opens with the draft.
 * Started conversations are never touched.
 */
export function openAgentDraft(
  state: ThreadSecondaryPanelState,
  input: { title: string; draft: string; bot?: PanelBotDraft; projectId?: string; view?: string; references?: ContextReference[]; selection?: EditorSelection }
): ThreadSecondaryPanelState {
  const seeded = { draftBot: input.bot, draftReferences: input.references, draftSelection: input.selection, title: input.title, draft: input.draft, draftProjectId: input.projectId, draftView: input.view };
  const blank = state.tabs.find((tab) => tab.kind === 'agent' && !tab.threadId && !tab.draftBotReply);
  if (!blank) return addClosableTab(state, { kind: 'agent', ...seeded });
  return {
    ...state,
    isOpen: true,
    activeId: blank.id,
    tabs: state.tabs.map((tab) => (tab.id === blank.id
      ? { ...tab, ...seeded, draftRevision: (tab.draftRevision ?? 0) + 1 }
      : tab))
  };
}

/**
 * A plugin page asked for one of its side-panel tools: one tab per action, so
 * an open tab is focused and takes the new params rather than stacking.
 */
export function openPluginTool(
  state: ThreadSecondaryPanelState,
  input: { pluginId: string; actionId: string; title: string; params?: JsonValue | null; layout?: 'padded' | 'flush' }
): ThreadSecondaryPanelState {
  const open = state.tabs.find((tab) => tab.kind === 'plugin' && tab.moduleId === input.pluginId && tab.actionId === input.actionId);
  if (!open) {
    return addClosableTab(state, {
      kind: 'plugin',
      title: input.title,
      moduleId: input.pluginId,
      actionId: input.actionId,
      params: input.params ?? null,
      ...(input.layout ? { layout: input.layout } : {})
    });
  }
  const focused = { ...state, isOpen: true, activeId: open.id };
  return input.params === undefined ? focused : patchClosableTab(focused, open.id, { params: input.params });
}

export function patchClosableTab(
  state: ThreadSecondaryPanelState,
  tabId: string,
  patch: Partial<Omit<ClosableSecondaryTab, 'id' | 'kind'>>
): ThreadSecondaryPanelState {
  const tab = state.tabs.find((candidate) => candidate.id === tabId);
  if (!tab || patchAlreadyApplied(tab, patch)) return state;
  const paramsChanged = patch.params !== undefined && stableParams(tab.params) !== stableParams(patch.params);
  return {
    ...state,
    tabs: state.tabs.map((candidate) => {
      if (candidate.id !== tabId) return candidate;
      const { tabState: _dropped, ...rest } = candidate;
      return { ...(paramsChanged ? rest : candidate), ...patch };
    })
  };
}

/**
 * Save a plugin tab's view state. Never touches `params`, so tab identity and
 * reuse are unchanged. Oversized, unknown-tab and non-plugin writes are ignored.
 */
export function setClosableTabState(
  state: ThreadSecondaryPanelState,
  tabId: string,
  value: JsonValue | null
): ThreadSecondaryPanelState {
  const tab = state.tabs.find((candidate) => candidate.id === tabId);
  if (!tab || tab.kind !== 'plugin') return state;
  if (!tabStateWithinCap(value)) return state;
  if (stableParams(tab.tabState) === stableParams(value)) return state;
  return {
    ...state,
    tabs: state.tabs.map((candidate) => (candidate.id === tabId ? { ...candidate, tabState: value } : candidate))
  };
}

function patchAlreadyApplied(
  tab: ClosableSecondaryTab,
  patch: Partial<Omit<ClosableSecondaryTab, 'id' | 'kind'>>
): boolean {
  if (patch.title !== undefined && patch.title !== tab.title) return false;
  if (patch.path !== undefined && patch.path !== tab.path) return false;
  if (patch.url !== undefined && patch.url !== tab.url) return false;
  if (patch.sessionId !== undefined && patch.sessionId !== tab.sessionId) return false;
  if (patch.threadId !== undefined && patch.threadId !== tab.threadId) return false;
  if (patch.replyFileCount !== undefined && patch.replyFileCount !== (tab.replyFileCount ?? 0)) return false;
  if ('draft' in patch && patch.draft !== tab.draft) return false;
  if ('draftBotReply' in patch && patch.draftBotReply !== tab.draftBotReply) return false;
  if (patch.moduleId !== undefined && patch.moduleId !== tab.moduleId) return false;
  if (patch.actionId !== undefined && patch.actionId !== tab.actionId) return false;
  if (patch.pluginId !== undefined && patch.pluginId !== tab.pluginId) return false;
  if (patch.layout !== undefined && patch.layout !== tab.layout) return false;
  if (patch.openerKey !== undefined && patch.openerKey !== tab.openerKey) return false;
  if (patch.automationTargetId !== undefined && patch.automationTargetId !== tab.automationTargetId) return false;
  if (patch.params !== undefined && stableParams(tab.params) !== stableParams(patch.params)) return false;
  if (patch.lineNumber !== undefined && patch.lineNumber !== tab.lineNumber) return false;
  return true;
}

export function openNewTab(state: ThreadSecondaryPanelState): ThreadSecondaryPanelState {
  return addClosableTab(state, { kind: 'new-tab', title: 'New Tab' });
}

export function activePinnedView(state: ThreadSecondaryPanelState): PinnedSecondaryView | null {
  if (state.activeId === INFO_PIN_ID) return 'info';
  if (state.activeId === DIFF_PIN_ID) return 'diff';
  if (state.activeId === PLAN_PIN_ID) return 'plan';
  return null;
}

/** Inspector lifecycle actions (Archive / summarize) belong on Info, not Diff. */
export function secondaryPanelShowsInspectorFooter(state: ThreadSecondaryPanelState): boolean {
  return activePinnedView(state) === 'info';
}

export function activeClosableTab(state: ThreadSecondaryPanelState): ClosableSecondaryTab | null {
  return state.tabs.find((tab) => tab.id === state.activeId) ?? null;
}
