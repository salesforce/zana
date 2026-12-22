import { playAgentSound } from './native/agent-sound-player.js';
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import { IPC } from '@zana-ai/zcc-desktop-contract';
import { parseRpcErrorEnvelope, rpcErrorFrom } from '@zana-ai/zcc-contracts/rpc-error';
import type {
  CcApi,
  DesktopBrowserApi,
  DesktopBrowserAutomationOpenRequest,
  DesktopBrowserControlState,
  DesktopBrowserFindResult,
  DesktopBrowserOpenTabRequest,
  DesktopBrowserRevealRequest,
  DesktopBrowserScopedOpenTabRequest,
  DesktopBrowserSnapshot,
  DesktopBrowserState,
  DesktopBrowserTabRef,
  DesktopBrowserViewBounds,
  PluginApprovalSheetRequest,
  PluginViewTarget,
  ThreadViewTarget
} from '@zana-ai/zcc-desktop-contract';
import {
  parseDesktopBrowserAutomationOpenRequest,
  parseDesktopBrowserControlState,
  parseDesktopBrowserFindResult,
  parseDesktopBrowserOpenTabRequest,
  parseDesktopBrowserRevealRequest,
  parseDesktopBrowserScopedOpenTabRequest,
  parseDesktopBrowserSnapshot,
  parseDesktopBrowserState,
  parseDesktopBrowserTabRef
} from '@zana-ai/zcc-desktop-contract';
import { seedDocumentTheme } from './window/window-theme.js';

// Paint the first frame in the window's theme: main passes it in argv
// (`--zcc-theme=`), and the renderer's applyTheme takes over once the config loads.
seedDocumentTheme(process.argv, globalThis.document, globalThis.MutationObserver);

// `ipcRenderer` is a single process-wide EventEmitter shared by every subscriber
// in the renderer. High-fan-out channels — chiefly `terminals:onData`/`onExit`,
// which each mounted terminal tab subscribes to (plus the app-level, workspace,
// and per-extension-panel subscribers) — routinely cross Node's default cap of
// 10 concurrent listeners, emitting a spurious MaxListenersExceededWarning even
// though every subscriber cleans up on unmount. Raise the cap once here to match
// the concurrent-tab reality (mirrors the `setMaxListeners(50)` convention used
// across the main-side stores).
ipcRenderer.setMaxListeners(50);
// Main chooses exactly one window, so multiple project windows never double-play.
ipcRenderer.on(IPC.app.onAgentSound, (_event, kind, volume, clip) => {
  if ((kind === 'done' || kind === 'idle' || kind === 'needs-you') && typeof volume === 'number') {
    void playAgentSound(kind, volume, clip).catch(error => console.warn('[agent sound]', error));
  }
});
import type {
  AgentMessage,
  AgentState,
  AppConfig,
  AutonomousRun,
  CatchUpSummaryResult,
  CliPlanFile,
  CreateTerminalRequest,
  ExtensionEntry,
  IdleTriageResult,
  InboxEntry,
  LibraryDoc,
  OverseerActivity,
  LlmPromptEntry,
  McpServerEntry,
  MenubarSnapshot,
  CompanionOpenTarget,
  CompanionPanelKind,
  CompanionPanelState,
  CompanionSnapshot,
  CompanionTooltip,
  CompanionTooltipView,
  Persona,
  PluginAppEntry,
  PluginEntry,
  Project,
  QuickPrompt,
  SubagentChild,
  SavedRecord,
  Suggestion,
  Team,
  TeamJobLaunchInput,
  TerminalSession,
  UpdateProgress,
  UpdateStatus,
  ReleaseNote,
  WhatsNewEvent,
  SetupStatus,
  DependencyProgress
} from '@zana-ai/zcc-domain/product';

const browserStateListeners = new Set<(state: DesktopBrowserState) => void>();
const browserClosedListeners = new Set<(tab: DesktopBrowserTabRef) => void>();
const browserOpenTabListeners = new Set<(request: DesktopBrowserOpenTabRequest) => void>();
const browserScopedOpenTabListeners = new Set<(request: DesktopBrowserScopedOpenTabRequest) => void>();
const browserSnapshotListeners = new Set<(snapshot: DesktopBrowserSnapshot) => void>();
const browserAutomationOpenListeners = new Set<(request: DesktopBrowserAutomationOpenRequest) => void>();
const browserRevealListeners = new Set<(request: DesktopBrowserRevealRequest) => void>();
const browserControlListeners = new Set<(state: DesktopBrowserControlState) => void>();
const browserFindResultListeners = new Set<(result: DesktopBrowserFindResult) => void>();
const browserAppCommandListeners = new Set<(command: string) => void>();

// Round inward so the native view never paints over the borders around it.
function browserViewBoundsAtWindowScale(bounds: DesktopBrowserViewBounds): DesktopBrowserViewBounds {
  const zoomFactor = webFrame.getZoomFactor();
  if (zoomFactor === 1) return bounds;
  const x = Math.ceil(bounds.x * zoomFactor);
  const y = Math.ceil(bounds.y * zoomFactor);
  return {
    x,
    y,
    width: Math.max(0, Math.floor((bounds.x + bounds.width) * zoomFactor) - x),
    height: Math.max(0, Math.floor((bounds.y + bounds.height) * zoomFactor) - y)
  };
}

function createDesktopBrowserApi(): DesktopBrowserApi {
  return {
    attach(request) {
      ipcRenderer.send(IPC.browser.attach, {
        ...request,
        bounds: browserViewBoundsAtWindowScale(request.bounds)
      });
    },
    detach(tabId) {
      ipcRenderer.send(IPC.browser.detach, { tabId });
    },
    navigate(request) {
      ipcRenderer.send(IPC.browser.navigate, request);
    },
    goBack(tabId) {
      ipcRenderer.send(IPC.browser.goBack, { tabId });
    },
    goForward(tabId) {
      ipcRenderer.send(IPC.browser.goForward, { tabId });
    },
    reload(tabId) {
      ipcRenderer.send(IPC.browser.reload, { tabId });
    },
    stop(tabId) {
      ipcRenderer.send(IPC.browser.stop, { tabId });
    },
    setBounds(request) {
      ipcRenderer.send(IPC.browser.setBounds, {
        ...request,
        bounds: browserViewBoundsAtWindowScale(request.bounds)
      });
    },
    setVisible(request) {
      ipcRenderer.send(IPC.browser.setVisible, request);
    },
    setVisibleWithoutFocus(request) {
      ipcRenderer.send(IPC.browser.setVisibleWithoutFocus, request);
    },
    focus(tabId) {
      ipcRenderer.send(IPC.browser.focus, { tabId });
    },
    findInPage(request) {
      ipcRenderer.send(IPC.browser.findInPage, request);
    },
    stopFindInPage(request) {
      ipcRenderer.send(IPC.browser.stopFindInPage, request);
    },
    onFindResult(listener) {
      browserFindResultListeners.add(listener);
      return () => {
        browserFindResultListeners.delete(listener);
      };
    },
    onAppCommand(listener) {
      browserAppCommandListeners.add(listener);
      return () => {
        browserAppCommandListeners.delete(listener);
      };
    },
    getControl(tabId) {
      return ipcRenderer.invoke(IPC.browser.getControl, { tabId });
    },
    onState(listener) {
      browserStateListeners.add(listener);
      return () => {
        browserStateListeners.delete(listener);
      };
    },
    onClosed(listener) {
      browserClosedListeners.add(listener);
      return () => { browserClosedListeners.delete(listener); };
    },
    evaluate(request) { return ipcRenderer.invoke(IPC.browser.evaluate, request); },
    onPageMessage(listener) {
      const handler = (_event: Electron.IpcRendererEvent, message: import('@zana-ai/zcc-desktop-contract').DesktopBrowserPageMessage) => listener(message);
      ipcRenderer.on(IPC.browser.pageMessage, handler);
      return () => { ipcRenderer.off(IPC.browser.pageMessage, handler); };
    },
    getClosedTabs() {
      return ipcRenderer.invoke(IPC.browser.getClosedTabs);
    },
    onOpenTab(listener) {
      browserOpenTabListeners.add(listener);
      return () => {
        browserOpenTabListeners.delete(listener);
      };
    },
    onScopedOpenTab(listener) {
      browserScopedOpenTabListeners.add(listener);
      return () => {
        browserScopedOpenTabListeners.delete(listener);
      };
    },
    onSnapshot(listener) {
      browserSnapshotListeners.add(listener);
      return () => {
        browserSnapshotListeners.delete(listener);
      };
    },
    onAutomationOpen(listener) {
      browserAutomationOpenListeners.add(listener);
      return () => {
        browserAutomationOpenListeners.delete(listener);
      };
    },
    registerAutomationTarget(request) {
      return ipcRenderer.invoke(IPC.browser.registerAutomationTarget, request);
    },
    unregisterAutomationTarget(targetId) {
      return ipcRenderer.invoke(IPC.browser.unregisterAutomationTarget, targetId);
    },
    stopAutomation(targetId) {
      return ipcRenderer.invoke(IPC.browser.stopAutomation, targetId);
    },
    onReveal(listener) {
      browserRevealListeners.add(listener);
      return () => {
        browserRevealListeners.delete(listener);
      };
    },
    onControl(listener) {
      browserControlListeners.add(listener);
      return () => {
        browserControlListeners.delete(listener);
      };
    },
    listImportSources() {
      return ipcRenderer.invoke(IPC.browser.listImportSources);
    },
    importCookies(request) {
      return ipcRenderer.invoke(IPC.browser.importCookies, request);
    },
    openFullDiskAccessSettings() {
      return ipcRenderer.invoke(IPC.browser.openFullDiskAccessSettings);
    },
    releaseControl(tabId) {
      return ipcRenderer.invoke(IPC.browser.releaseControl, { tabId });
    }
  };
}

ipcRenderer.on(IPC.browser.state, (_event, payload: unknown) => {
  const parsed = parseDesktopBrowserState(payload);
  if (!parsed.success) return;
  for (const listener of browserStateListeners) listener(parsed.data);
});
ipcRenderer.on(IPC.browser.closed, (_event, payload: unknown) => {
  const parsed = parseDesktopBrowserTabRef(payload);
  if (!parsed.success) return;
  for (const listener of browserClosedListeners) listener(parsed.data);
});
ipcRenderer.on(IPC.browser.openTab, (_event, payload: unknown) => {
  const parsed = parseDesktopBrowserOpenTabRequest(payload);
  if (!parsed.success) return;
  for (const listener of browserOpenTabListeners) listener(parsed.data);
});
ipcRenderer.on(IPC.browser.scopedOpenTab, (_event, payload: unknown) => {
  const parsed = parseDesktopBrowserScopedOpenTabRequest(payload);
  if (!parsed.success) return;
  for (const listener of browserScopedOpenTabListeners) listener(parsed.data);
});
ipcRenderer.on(IPC.browser.snapshot, (_event, payload: unknown) => {
  const parsed = parseDesktopBrowserSnapshot(payload);
  if (!parsed.success) return;
  for (const listener of browserSnapshotListeners) listener(parsed.data);
});
ipcRenderer.on(IPC.browser.automationOpen, (_event, payload: unknown) => {
  const parsed = parseDesktopBrowserAutomationOpenRequest(payload);
  if (!parsed.success) return;
  for (const listener of browserAutomationOpenListeners) listener(parsed.data);
});
ipcRenderer.on(IPC.browser.reveal, (_event, payload: unknown) => {
  const parsed = parseDesktopBrowserRevealRequest(payload);
  if (!parsed.success) return;
  for (const listener of browserRevealListeners) listener(parsed.data);
});
ipcRenderer.on(IPC.browser.control, (_event, payload: unknown) => {
  const parsed = parseDesktopBrowserControlState(payload);
  if (!parsed.success) return;
  for (const listener of browserControlListeners) listener(parsed.data);
});
ipcRenderer.on(IPC.browser.findResult, (_event, payload: unknown) => {
  const parsed = parseDesktopBrowserFindResult(payload);
  if (!parsed.success) return;
  for (const listener of browserFindResultListeners) listener(parsed.data);
});
ipcRenderer.on(IPC.browser.appCommand, (_event, payload: unknown) => {
  if (typeof payload !== 'string' || payload.length === 0) return;
  for (const listener of browserAppCommandListeners) listener(payload);
});

const api: CcApi = {
  startup: {
    state: () => ipcRenderer.invoke(IPC.startup.state),
    retry: () => ipcRenderer.invoke(IPC.startup.retry),
    diagnostics: () => ipcRenderer.invoke(IPC.startup.diagnostics),
    quit: () => ipcRenderer.invoke(IPC.startup.quit)
  },
  namedChecks: {
    get: (scope) => ipcRenderer.invoke(IPC.namedChecks.get, scope),
    set: (scope, checks) => ipcRenderer.invoke(IPC.namedChecks.set, scope, checks),
    onChanged: (callback) => {
      const handler = () => callback();
      ipcRenderer.on(IPC.namedChecks.onChanged, handler);
      return () => ipcRenderer.off(IPC.namedChecks.onChanged, handler);
    }
  },
  projectSettings: {
    get: (id) => ipcRenderer.invoke(IPC.projectSettings.get, id),
    set: (id, patch) => ipcRenderer.invoke(IPC.projectSettings.set, id, patch),
    onChanged: (callback) => {
      const handler = (_event: unknown, projectId: string) => callback(projectId);
      ipcRenderer.on(IPC.projectSettings.onChanged, handler);
      return () => ipcRenderer.off(IPC.projectSettings.onChanged, handler);
    }
  },
  executionConsent: {
    listProject: (projectId) => ipcRenderer.invoke(IPC.executionConsent.listProject, projectId),
    revokeProject: (projectId, grantId) =>
      ipcRenderer.invoke(IPC.executionConsent.revokeProject, projectId, grantId)
  },
  executionBoard: {
    listProject: (projectId, before, limit) => ipcRenderer.invoke(IPC.executionBoard.listProject, projectId, before, limit),
    snapshot: (projectId, executionId, after) => ipcRenderer.invoke(IPC.executionBoard.snapshot, projectId, executionId, after),
    readArtifact: (projectId, executionId, artifactId) => ipcRenderer.invoke(IPC.executionBoard.readArtifact, projectId, executionId, artifactId),
    dismiss: (projectId, executionId) => ipcRenderer.invoke(IPC.executionBoard.dismiss, projectId, executionId),
    stop: (projectId, executionId, expectedStateVersion, force) =>
      ipcRenderer.invoke(IPC.executionBoard.stop, projectId, executionId, expectedStateVersion, force),
    stopAndFixPlan: (projectId, executionId, blockerId) => ipcRenderer.invoke(IPC.executionBoard.stopAndFixPlan, projectId, executionId, blockerId),
    retry: (projectId, executionId, expectedStateVersion) =>
      ipcRenderer.invoke(IPC.executionBoard.retry, projectId, executionId, expectedStateVersion),
    retryWork: (projectId, executionId, expectedStateVersion, workUnitId, assignedSlotId) =>
      ipcRenderer.invoke(IPC.executionBoard.retryWork, projectId, executionId, expectedStateVersion, workUnitId, assignedSlotId),
    releaseWork: (projectId, executionId, expectedStateVersion, workUnitId) =>
      ipcRenderer.invoke(IPC.executionBoard.releaseWork, projectId, executionId, expectedStateVersion, workUnitId),
    reassignWork: (projectId, executionId, expectedStateVersion, workUnitId, assignedSlotId) =>
      ipcRenderer.invoke(IPC.executionBoard.reassignWork, projectId, executionId, expectedStateVersion, workUnitId, assignedSlotId),
    // `allowLatestVersion` is the explicit opt-in required to honor the
    // `expectedStateVersion === -1` "use current stateVersion" sentinel — main
    // rejects -1 outright unless this is `true` (see execution-board.ts). Always
    // sent as a real boolean (never left `undefined`) so main can distinguish it
    // from the compat blockerId/clientRequestId/message string tail.
    respond: (projectId, executionId, expectedStateVersion, blockerId, clientRequestId, message, allowLatestVersion) =>
      ipcRenderer.invoke(IPC.executionBoard.respond, projectId, executionId, expectedStateVersion, blockerId, clientRequestId, message, allowLatestVersion === true),
    resume: (projectId, executionId, expectedStateVersion, blockerId, clientRequestId, message, allowLatestVersion) =>
      ipcRenderer.invoke(IPC.executionBoard.resume, projectId, executionId, expectedStateVersion, blockerId, clientRequestId, message, allowLatestVersion === true),
    retryDelivery: (projectId, executionId, expectedStateVersion, blockerId, deliveryId) =>
      ipcRenderer.invoke(IPC.executionBoard.retryDelivery, projectId, executionId, expectedStateVersion, blockerId, deliveryId),
    recoverTimedOut: (projectId, executionId, expectedStateVersion, clientRequestId) =>
      ipcRenderer.invoke(IPC.executionBoard.recoverTimedOut, projectId, executionId, expectedStateVersion, clientRequestId),
    recoverRetainedSquad: (projectId, executionId, expectedStateVersion, mode) =>
      ipcRenderer.invoke(IPC.executionBoard.recoverRetained, projectId, executionId, expectedStateVersion, mode),
    worktreeAction: (projectId, executionId, expectedStateVersion, action, instruction, personaId) =>
      ipcRenderer.invoke(IPC.executionBoard.worktreeAction, projectId, executionId, expectedStateVersion, action, instruction, personaId),
    clearResumeToken: (projectId, executionId) => ipcRenderer.invoke(IPC.executionBoard.clearResumeToken, projectId, executionId),
    relaunchMonitor: (projectId, executionId) => ipcRenderer.invoke(IPC.executionBoard.relaunchMonitor, projectId, executionId)
  },
  harnessAuth: {
    status: () => ipcRenderer.invoke(IPC.harnessAuth.status),
    set: (key, patch) => ipcRenderer.invoke(IPC.harnessAuth.set, key, patch)
  },
  harness: {
    verify: () => ipcRenderer.invoke(IPC.harness.verify),
    descriptors: () => ipcRenderer.invoke(IPC.harness.descriptors),
    agentDescriptors: (projectId, profile, refresh = false) =>
      ipcRenderer.invoke(IPC.harness.agentDescriptors, projectId, profile, refresh === true),
    effectiveDefault: (projectId) => ipcRenderer.invoke(IPC.harness.effectiveDefault, projectId)
  },
  editor: {
    verify: () => ipcRenderer.invoke(IPC.editor.verify)
  },
  projects: {
    list: () => ipcRenderer.invoke(IPC.projects.list),
    add: (path, _opts) => ipcRenderer.invoke(IPC.projects.add, path),
    remove: (id) => ipcRenderer.invoke(IPC.projects.remove, id),
    update: (id, patch) => ipcRenderer.invoke(IPC.projects.update, id, patch),
    touch: (id) => ipcRenderer.invoke(IPC.projects.touch, id),
    reorder: (orderedIds) => ipcRenderer.invoke(IPC.projects.reorder, orderedIds),
    pickDirectory: () => ipcRenderer.invoke(IPC.projects.pickDirectory),
    addRemote: (input) => ipcRenderer.invoke(IPC.projects.addRemote, input),
    clone: (input) => ipcRenderer.invoke(IPC.projects.clone, input),
    cloneRoot: () => ipcRenderer.invoke(IPC.projects.cloneRoot),
    onCloneProgress: (cb) => {
      const handler = (_e: unknown, line: string) => cb(line);
      ipcRenderer.on(IPC.projects.cloneProgress, handler);
      return () => ipcRenderer.off(IPC.projects.cloneProgress, handler);
    },
    ensureQuickAgent: () => ipcRenderer.invoke(IPC.projects.ensureQuickAgent),
    onChanged: (cb) => {
      const handler = (_e: unknown, projects: Project[]) => cb(projects);
      ipcRenderer.on(IPC.projects.onChanged, handler);
      return () => ipcRenderer.off(IPC.projects.onChanged, handler);
    },
    paths: async () => ({ paths: [], truncated: false }),
    listProcesses: async () => ({ processes: [], truncated: false, supported: true }),
    killProcesses: async () => ({ killed: [] })
  },
  ssh: {
    listHosts: () => ipcRenderer.invoke(IPC.ssh.listHosts),
    syncHosts: () => ipcRenderer.invoke(IPC.ssh.syncHosts)
  },
  hosts: {
    createJoinCode: async () => {
      throw new Error('hosts.createJoinCode is served over product HTTP');
    },
    list: async () => [],
    get: async () => {
      throw new Error('hosts.get is served over product HTTP');
    },
    update: async () => {
      throw new Error('hosts.update is served over product HTTP');
    },
    updatePermissionCeiling: async () => {
      throw new Error('hosts.updatePermissionCeiling is served over product HTTP');
    },
    retryUpdate: async () => ({ ok: true as const }),
    remove: async () => ({ ok: true as const }),
    bootstrap: async () => [],
    bootstrapBySsh: async () => [],
    repair: async () => [],
    updateSshIdentity: async () => {
      throw new Error('hosts.updateSshIdentity is served over product HTTP');
    },
    directory: async () => ({ directory: '/', parent: null, entries: [] }),
    pathsExist: async () => ({ existence: {} }),
    pickFolder: async () => ({ path: null }),
    cloneDefaultPath: async () => ({ path: '/' }),
    providerCliStatus: async () => ({}),
    installProviderCli: async () => [],
    onChanged: () => () => {},
    relaunchLocal: () => ipcRenderer.invoke(IPC.hosts.relaunchLocal)
  },
  projectAssets: {
    onChanged: callback => {
      const notify = (_event: Electron.IpcRendererEvent, changed: boolean) => callback(changed);
      ipcRenderer.on(IPC.projectAssets.changed, notify);
      return () => { ipcRenderer.removeListener(IPC.projectAssets.changed, notify); };
    },
    catalog: () => ipcRenderer.invoke(IPC.projectAssets.catalog),
    members: (id) => ipcRenderer.invoke(IPC.projectAssets.members, id),
    create: (input) => ipcRenderer.invoke(IPC.projectAssets.create, input),
    directory: (id, path) => ipcRenderer.invoke(IPC.projectAssets.directory, id, path),
    open: (id, view, file) => ipcRenderer.invoke(IPC.projectAssets.open, id, view, file),
    upload: (id, directory) => ipcRenderer.invoke(IPC.projectAssets.upload, id, directory),
    publishThread: (file) => ipcRenderer.invoke(IPC.projectAssets.publishThread, file)
  },
  sharedClient: {
    list: () => ipcRenderer.invoke(IPC.sharedClient.list),
    account: () => ipcRenderer.invoke(IPC.sharedClient.account),
    signIn: () => ipcRenderer.invoke(IPC.sharedClient.signIn),
    cancelSignIn: () => ipcRenderer.invoke(IPC.sharedClient.cancelSignIn),
    openAccount: () => ipcRenderer.invoke(IPC.sharedClient.openAccount),
    select: (id: string) => ipcRenderer.invoke(IPC.sharedClient.select, id),
    local: () => ipcRenderer.invoke(IPC.sharedClient.local),
    signOut: () => ipcRenderer.invoke(IPC.sharedClient.signOut)
  },
  mobile: {
    enroll: (address) => ipcRenderer.invoke(IPC.mobile.enroll, address),
    pollEnrollment: () => ipcRenderer.invoke(IPC.mobile.pollEnrollment),
    cancelEnrollment: () => ipcRenderer.invoke(IPC.mobile.cancelEnrollment),
    disconnectAccount: () => ipcRenderer.invoke(IPC.mobile.disconnectAccount),
    browserAddress: () => ipcRenderer.invoke(IPC.mobile.browserAddress),
    redeemComputerCode: (address, code) => ipcRenderer.invoke(IPC.mobile.redeemComputerCode, address, code),
    status: () => ipcRenderer.invoke(IPC.mobile.status),
    pair: () => ipcRenderer.invoke(IPC.mobile.pair),
    devices: () => ipcRenderer.invoke(IPC.mobile.devices),
    revoke: (id) => ipcRenderer.invoke(IPC.mobile.revoke, id)
  },
  marketplaces: {
    list: () => ipcRenderer.invoke(IPC.marketplaces.list),
    add: async () => {
      throw new Error('marketplaces.add is served over product HTTP');
    },
    refresh: async () => {
      throw new Error('marketplaces.refresh is served over product HTTP');
    },
    remove: async () => ({ ok: true as const })
  },
  pluginPacks: {
    list: () => ipcRenderer.invoke(IPC.pluginPacks.list),
    plan: (identity) => ipcRenderer.invoke(IPC.pluginPacks.plan, identity),
    install: (request) => ipcRenderer.invoke(IPC.pluginPacks.install, request),
    listInstalled: () => ipcRenderer.invoke(IPC.pluginPacks.listInstalled),
    forget: (identity) => ipcRenderer.invoke(IPC.pluginPacks.forget, identity)
  },
  cliSkills: {
    status: async () => ({ machines: [] }),
    install: async () => ({ results: [] })
  },
  threads: {
    history: async () => ({ rows: [] }),
    unarchive: async () => { throw new Error("threads require the product server"); },
    create: async () => ({
      ok: false as const,
      code: 'desktop-use-terminals',
      message: 'desktop launches use terminals.create'
    }),
    spawn: async () => ({
      ok: false as const,
      code: 'desktop-use-terminals',
      message: 'desktop launches use terminals.create'
    }),
    list: async () => [],
    get: async () => ({ thread: {} }),
    send: async () => ({ ok: false }),
    move: async () => { throw new Error('threads require the product server'); },
    stop: async () => ({ ok: false }),
    stopBackground: async () => ({ ok: false }),
    implementPlan: async () => ({ ok: false }),
    cancelPlan: async () => ({ ok: false }),
    plan: async () => ({ ok: false }),
    updatePlan: async () => ({ ok: false }),
    addPlanTask: async () => ({ ok: false }),
    flushNextTurn: async () => ({ ok: false }),
    sendNextTurn: (threadId, itemId) => ipcRenderer.invoke(IPC.uiSend, threadId, itemId),
    updateSettings: (threadId, input) => ipcRenderer.invoke(IPC.threadSettings, threadId, input),
    nextTurn: async () => ({ items: [] }),
    holdNextTurnForEdit: async () => {
      throw new Error('threads require the product server');
    },
    releaseNextTurnEditHold: async () => {
      throw new Error('threads require the product server');
    },
    updateNextTurn: async () => {
      throw new Error('threads require the product server');
    },
    compact: async () => ({ ok: false }),
    promptHistory: async () => ({ entries: [] }),
    pin: async () => ({ thread: {} }),
    unpin: async () => ({ thread: {} }),
    notificationLevel: async () => {
      throw new Error('threads require the product server');
    },
    setNotificationLevel: async () => {
      throw new Error('threads require the product server');
    },
    search: async () => ({ threads: [] }),
    childSummary: async () => ({ total: 0, live: 0 }),
    resume: async () => ({ ok: false }),
    timeline: async () => ({ rows: [], status: 'unknown' }),
    read: async () => ({ thread: {} }),
    unread: async () => ({ thread: {} }),
    rename: async () => ({ thread: {} }),
    panelConversations: async () => [],
    openAsThread: async () => ({ thread: {} }),
    conversationOutline: async () => ({ items: [], maxSeq: 0 }),
    timelineTurnSummaryDetails: async () => ({ rows: [] }),
    queuedMessages: async () => [],
    createQueuedMessage: async () => {
      throw new Error('threads require the product server');
    },
    updateQueuedMessage: async () => {
      throw new Error('threads require the product server');
    },
    deleteQueuedMessage: async () => {
      throw new Error('threads require the product server');
    },
    deleteNextTurn: async () => {
      throw new Error('threads require the product server');
    },
    sendQueuedMessage: async () => {
      throw new Error('threads require the product server');
    },
    reorderQueuedMessage: async () => {
      throw new Error('threads require the product server');
    },
    editMessage: async () => {
      throw new Error('threads require the product server');
    },
    readMarkdown: async () => { throw new Error('Thread Markdown requires the product client'); },
    writeMarkdown: async () => { throw new Error('Thread Markdown requires the product client'); },
    hostFileContent: async () => {
      throw new Error('threads require the product server');
    },
    resolvePreviewPath: async () => {
      throw new Error('threads require the product server');
    },
    storageFiles: async () => ({ files: [], truncated: false, storageRootPath: '' }),
    storageContent: async () => {
      throw new Error('threads require the product server');
    },
    tabs: async () => ({ revision: 0, tabs: [] }),
    updateTabs: async () => ({ revision: 0, tabs: [] }),
    onTabs: (cb) => {
      void cb;
      return () => undefined;
    },
    open: async () => ({ delivered: 0 }),
    onOpen: (cb) => {
      void cb;
      return () => {};
    },
    onModelCatalogChanged: (cb) => {
      void cb;
      return () => {};
    },
    events: async () => ({ events: [] }),
    executionOptions: async () => ({
      providers: [],
      models: [],
      selectedOnlyModels: [],
      permissionCeiling: 'full',
      modelLoadError: null
    }),
    providers: async () => ({ providers: [] }),
    commands: async () => ({ commands: [] }),
    onUpdated: (cb) => {
      void cb;
      return () => {};
    },
    onEvent: (cb) => {
      void cb;
      return () => {};
    },
    interactions: {
      list: async () => [],
      get: async () => {
        throw new Error('threads require the product server');
      },
      resolve: async () => {
        throw new Error('threads require the product server');
      },
      respond: (threadId, interactionId, value) => ipcRenderer.invoke('interactions:respond', { threadId, interactionId, value }),
      respondSession: (sessionId, interactionId, value) => ipcRenderer.invoke('interactions:respond', { sessionId, interactionId, value }),
      cancel: async () => {
        throw new Error('threads require the product server');
      }
    },
    archive: async () => ({ ok: false }),
    closeFollowup: async () => ({ ok: false, summarized: 0, followedUp: 0 }),
    fork: async () => ({
      ok: false as const,
      code: 'desktop-use-terminals',
      message: 'desktop launches use terminals.create'
    })
  },
    environments: {
      list: async () => [],
      status: async () => {
        throw new Error('environments require the product server');
      },
      diff: async () => {
        throw new Error('environments require the product server');
      },
      diffFiles: async () => {
        throw new Error('environments require the product server');
      },
      diffPatch: async () => {
        throw new Error('environments require the product server');
      },
      pullRequest: async () => ({ pullRequest: null }),
      action: async () => ({ ok: false }),
      cancelProvision: async () => ({ ok: false }),
      destroy: async () => ({ ok: false }),
      listProcesses: async () => ({ processes: [], truncated: false, supported: true }),
      killProcesses: async () => ({ killed: [] })
    },
  terminals: {
    list: (projectId) => ipcRenderer.invoke(IPC.terminals.list, projectId),
    verifyTmux: () => ipcRenderer.invoke(IPC.terminals.verifyTmux),
    listTmuxRestoreCandidates: () => ipcRenderer.invoke(IPC.terminals.listTmuxRestoreCandidates),
    listRememberedSessions: () => ipcRenderer.invoke(IPC.terminals.listRememberedSessions),
    listKeptFinishedSessions: () => ipcRenderer.invoke(IPC.terminals.listKeptFinishedSessions),
    listOpenAtQuitCandidates: () => ipcRenderer.invoke(IPC.terminals.listOpenAtQuitCandidates),
    create: (req: CreateTerminalRequest) => ipcRenderer.invoke(IPC.terminals.create, req),
    restore: (input) => ipcRenderer.invoke(IPC.terminals.restore, input),
    reconnectRemote: (input) => ipcRenderer.invoke(IPC.terminals.reconnectRemote, input),
    write: (id, data) => ipcRenderer.invoke(IPC.terminals.write, id, data),
    reply: (id, text) => ipcRenderer.invoke(IPC.terminals.reply, id, text),
    resize: (id, cols, rows) => ipcRenderer.invoke(IPC.terminals.resize, id, cols, rows),
    close: (id, options) => ipcRenderer.invoke(IPC.terminals.close, id, options),
    backlog: (id) => ipcRenderer.invoke(IPC.terminals.backlog, id),
    openAttachment: (projectId, sessionId) => ipcRenderer.invoke(IPC.terminals.openAttachment, projectId, sessionId),
    closeAttachment: (id) => ipcRenderer.invoke(IPC.terminals.closeAttachment, id),
    cliPlan: (id) => ipcRenderer.invoke(IPC.terminals.cliPlan, id),
    cliPlanWatch: (id) => ipcRenderer.invoke(IPC.terminals.cliPlanWatch, id),
    cliPlanUnwatch: (id) => ipcRenderer.invoke(IPC.terminals.cliPlanUnwatch, id),
    summarizeIdle: (projectId, sessionIds) =>
      ipcRenderer.invoke(IPC.terminals.summarizeIdle, projectId, sessionIds),
    summarizeSession: (projectId, sessionId) =>
      ipcRenderer.invoke(IPC.terminals.summarizeSession, projectId, sessionId),
    restartSquadWorker: (sessionId) =>
      ipcRenderer.invoke(IPC.terminals.restartSquadWorker, sessionId),
    closeFollowup: (projectId, sessionIds) =>
      ipcRenderer.invoke(IPC.terminals.closeFollowup, projectId, sessionIds),
    sessionStats: (projectId, sessionId) =>
      ipcRenderer.invoke(IPC.terminals.sessionStats, projectId, sessionId),
    setHeadless: (id, headless) =>
      ipcRenderer.invoke(IPC.terminals.setHeadless, id, headless),
    setHeartbeat: (id, on) =>
      ipcRenderer.invoke(IPC.terminals.setHeartbeat, id, on),
    setActiveSession: (id) =>
      ipcRenderer.invoke(IPC.terminals.setActiveSession, id),
    setFavorites: (keys) =>
      ipcRenderer.invoke(IPC.terminals.setFavorites, keys),
    agentStatusSnapshot: () => ipcRenderer.invoke(IPC.terminals.agentStatusSnapshot),
    agentStatusSince: (sinceSeq: number) =>
      ipcRenderer.invoke(IPC.terminals.agentStatusSince, sinceSeq),
    subagentSnapshot: () => ipcRenderer.invoke(IPC.terminals.subagentSnapshot),
    subagentChildrenSnapshot: () => ipcRenderer.invoke(IPC.terminals.subagentChildrenSnapshot),
    onData: (cb) => {
      const handler = (_e: unknown, id: string, data: string) => cb(id, data);
      ipcRenderer.on(IPC.terminals.onData, handler);
      return () => ipcRenderer.off(IPC.terminals.onData, handler);
    },
    onExit: (cb) => {
      const handler = (_e: unknown, id: string, code: number) => cb(id, code);
      ipcRenderer.on(IPC.terminals.onExit, handler);
      return () => ipcRenderer.off(IPC.terminals.onExit, handler);
    },
    onWake: (cb) => {
      const handler = () => cb();
      ipcRenderer.on(IPC.terminals.onWake, handler);
      return () => ipcRenderer.off(IPC.terminals.onWake, handler);
    },
    onTitle: (cb) => {
      const handler = (_e: unknown, id: string, title: string, source?: 'osc' | 'llm') =>
        cb(id, title, source);
      ipcRenderer.on(IPC.terminals.onTitle, handler);
      return () => ipcRenderer.off(IPC.terminals.onTitle, handler);
    },
    onUpdated: (cb) => {
      const handler = (_e: unknown, session: TerminalSession) => cb(session);
      ipcRenderer.on(IPC.terminals.onUpdated, handler);
      return () => ipcRenderer.off(IPC.terminals.onUpdated, handler);
    },
    onAgentStatus: (cb) => {
      const handler = (_e: unknown, id: string, state: AgentState, seq: number) =>
        cb(id, state, seq);
      ipcRenderer.on(IPC.terminals.onAgentStatus, handler);
      return () => ipcRenderer.off(IPC.terminals.onAgentStatus, handler);
    },
    onSubagents: (cb) => {
      const handler = (_e: unknown, id: string, count: number) => cb(id, count);
      ipcRenderer.on(IPC.terminals.onSubagents, handler);
      return () => ipcRenderer.off(IPC.terminals.onSubagents, handler);
    },
    onSubagentChildren: (cb) => {
      const handler = (_e: unknown, id: string, children: SubagentChild[]) => cb(id, children);
      ipcRenderer.on(IPC.terminals.onSubagentChildren, handler);
      return () => ipcRenderer.off(IPC.terminals.onSubagentChildren, handler);
    },
    onIdleTriage: (cb) => {
      const handler = (_e: unknown, result: IdleTriageResult) => cb(result);
      ipcRenderer.on(IPC.terminals.onIdleTriage, handler);
      return () => ipcRenderer.off(IPC.terminals.onIdleTriage, handler);
    },
    onCatchUpSummary: (cb) => {
      const handler = (_e: unknown, result: CatchUpSummaryResult) => cb(result);
      ipcRenderer.on(IPC.terminals.onCatchUpSummary, handler);
      return () => ipcRenderer.off(IPC.terminals.onCatchUpSummary, handler);
    },
    generateCatchUpSummary: (projectId, sessionId) =>
      ipcRenderer.invoke(IPC.terminals.generateCatchUpSummary, projectId, sessionId),
    clearAgentBlocked: (projectId, sessionId) =>
      ipcRenderer.invoke(IPC.terminals.clearAgentBlocked, projectId, sessionId),
    onOverseerActivity: (cb) => {
      const handler = (_e: unknown, activity: OverseerActivity) => cb(activity);
      ipcRenderer.on(IPC.terminals.onOverseerActivity, handler);
      return () => ipcRenderer.off(IPC.terminals.onOverseerActivity, handler);
    },
    onCliPlan: (cb) => {
      const handler = (_e: unknown, id: string, snapshot: CliPlanFile | null) => cb(id, snapshot);
      ipcRenderer.on(IPC.terminals.onCliPlan, handler);
      return () => ipcRenderer.off(IPC.terminals.onCliPlan, handler);
    }
  },
  config: {
    get: () => ipcRenderer.invoke(IPC.config.get),
    set: (patch) => ipcRenderer.invoke(IPC.config.set, patch),
    dismissWorkerExit: (sessionId) => ipcRenderer.invoke(IPC.config.dismissWorkerExit, sessionId),
    previewCliFinishedRetention: (policy) => ipcRenderer.invoke(IPC.config.previewCliFinishedRetention, policy),
    addTrustedPreviewFolder: () => ipcRenderer.invoke(IPC.config.addTrustedPreviewFolder),
    removeTrustedPreviewFolder: (path) => ipcRenderer.invoke(IPC.config.removeTrustedPreviewFolder, path),
    onChanged: (cb) => {
      const handler = (_e: unknown, config: AppConfig) => cb(config);
      ipcRenderer.on(IPC.config.onChanged, handler);
      return () => ipcRenderer.off(IPC.config.onChanged, handler);
    }
  },
  apiErrorResume: {
    check: (input) => ipcRenderer.invoke(IPC.apiErrorResume.check, input)
  },
  overseer: {
    recent: (limit) => ipcRenderer.invoke(IPC.overseer.recent, limit)
  },
  claude: {
    listSessions: (projectId) => ipcRenderer.invoke(IPC.claude.listSessions, projectId)
  },
  opencode: {
    listSessions: (projectId) => ipcRenderer.invoke(IPC.opencode.listSessions, projectId)
  },
  history: {
    transcript: (snapshotId, historyId) => ipcRenderer.invoke(IPC.history.transcript, snapshotId, historyId),
    start: (input) => ipcRenderer.invoke(IPC.history.start, input),
    refresh: (snapshotId) => ipcRenderer.invoke(IPC.history.refresh, snapshotId),
    page: (snapshotId, opaquePageCursor) => ipcRenderer.invoke(IPC.history.page, snapshotId, opaquePageCursor),
    release: (snapshotId) => ipcRenderer.invoke(IPC.history.release, snapshotId),
    resume: (snapshotId, historyId) => ipcRenderer.invoke(IPC.history.resume, snapshotId, historyId)
  },
  fs: {
    pickFiles: () => ipcRenderer.invoke(IPC.fs.pickFiles),
    listDir: (path) => ipcRenderer.invoke(IPC.fs.listDir, path),
    readFile: (path) => ipcRenderer.invoke(IPC.fs.readFile, path),
    resolveDoc: (root, reportedPath, originCwd) =>
      ipcRenderer.invoke(IPC.fs.resolveDoc, root, reportedPath, originCwd),
    writeFile: (path, content) => ipcRenderer.invoke(IPC.fs.writeFile, path, content),
    walkFiles: (path) => ipcRenderer.invoke(IPC.fs.walkFiles, path),
    walkFilesWithStatus: (path) => ipcRenderer.invoke(IPC.fs.walkFilesWithStatus, path),
    searchFiles: (path, query, opts, requestId) =>
      ipcRenderer.invoke(IPC.fs.searchFiles, path, query, opts, requestId),
    cancelSearch: (requestId) => ipcRenderer.invoke(IPC.fs.cancelSearch, requestId),
    readDataUrl: (path) => ipcRenderer.invoke(IPC.fs.readDataUrl, path),
    createFile: (root, path) => ipcRenderer.invoke(IPC.fs.createFile, root, path),
    createDir: (root, path) => ipcRenderer.invoke(IPC.fs.createDir, root, path),
    rename: (root, from, to) => ipcRenderer.invoke(IPC.fs.rename, root, from, to),
    delete: (root, path) => ipcRenderer.invoke(IPC.fs.delete, root, path),
    remoteRoot: (projectId) => ipcRenderer.invoke(IPC.fs.remoteRoot, projectId),
    listDirRemote: (projectId, path) => ipcRenderer.invoke(IPC.fs.listDirRemote, projectId, path),
    readFileRemote: (projectId, path) => ipcRenderer.invoke(IPC.fs.readFileRemote, projectId, path),
    writeFileRemote: (projectId, path, content) => ipcRenderer.invoke(IPC.fs.writeFileRemote, projectId, path, content),
    createFileRemote: (projectId, path) => ipcRenderer.invoke(IPC.fs.createFileRemote, projectId, path),
    createDirRemote: (projectId, path) => ipcRenderer.invoke(IPC.fs.createDirRemote, projectId, path),
    renameRemote: (projectId, from, to) => ipcRenderer.invoke(IPC.fs.renameRemote, projectId, from, to),
    deleteRemote: (projectId, path) => ipcRenderer.invoke(IPC.fs.deleteRemote, projectId, path),
    uploadToRemote: (projectId, localPath, destDir) =>
      ipcRenderer.invoke(IPC.fs.uploadToRemote, projectId, localPath, destDir),
    uploadProjectAttachmentToRemote: (projectId, relativePath) =>
      ipcRenderer.invoke(IPC.fs.uploadProjectAttachmentToRemote, projectId, relativePath),
    downloadFromRemote: (projectId, remotePath) =>
      ipcRenderer.invoke(IPC.fs.downloadFromRemote, projectId, remotePath)
  },
  executionSources: {
    pick: (projectId) => ipcRenderer.invoke(IPC.executionSources.pick, projectId)
  },
  openers: {
    fileLocation: (input) => ipcRenderer.invoke(IPC.openers.fileLocation, input),
    revealFile: (input) => ipcRenderer.invoke(IPC.openers.revealFile, input),
    openIn: (target, path, options) => ipcRenderer.invoke(IPC.openers.openIn, target, path, options)
  },
  clipboard: {
    writeText: (text) => ipcRenderer.invoke(IPC.clipboard.writeText, text)
  },
  git: {
    status: (path, scope) => ipcRenderer.invoke(IPC.git.status, path, scope),
    showHead: (path) => ipcRenderer.invoke(IPC.git.showHead, path),
    discard: (path) => ipcRenderer.invoke(IPC.git.discard, path),
    previewCommit: (projectId) => ipcRenderer.invoke(IPC.git.previewCommit, projectId),
    commitProject: (previewId, message) => ipcRenderer.invoke(IPC.git.commitProject, previewId, message),
    pushProject: (projectId) => ipcRenderer.invoke(IPC.git.pushProject, projectId),
    isRepo: (path) => ipcRenderer.invoke(IPC.git.isRepo, path),
    listWorktrees: (path) => ipcRenderer.invoke(IPC.git.listWorktrees, path),
    listBranches: (path) => ipcRenderer.invoke(IPC.git.listBranches, path),
    removeWorktree: (projectPath, worktreePath, force) =>
      ipcRenderer.invoke(IPC.git.removeWorktree, projectPath, worktreePath, force)
  },
  files: {
    pathForFile: (file) => webUtils.getPathForFile(file),
    read: async () => {
      throw new Error('product.files.read is served over HTTP');
    },
    list: async () => {
      throw new Error('product.files.list is served over HTTP');
    },
    listPaths: async () => {
      throw new Error('product.files.listPaths is served over HTTP');
    }
  },
  inbox: {
    history: (opts) => ipcRenderer.invoke(IPC.inbox.history, opts),
    delete: (id) => ipcRenderer.invoke(IPC.inbox.delete, id),
    deleteMany: (ids) => ipcRenderer.invoke(IPC.inbox.deleteMany, ids),
    exportPdf: (input) => ipcRenderer.invoke(IPC.inbox.exportPdf, input),
    summarize: (projectId) => ipcRenderer.invoke(IPC.inbox.summarize, projectId ?? null),
    summarizeDetailed: (projectId) =>
      ipcRenderer.invoke(IPC.inbox.summarizeDetailed, projectId ?? null),
    classifyNoise: (projectId) => ipcRenderer.invoke(IPC.inbox.classifyNoise, projectId ?? null),
    getReadState: () => ipcRenderer.invoke(IPC.inbox.getReadState),
    markRead: (id) => ipcRenderer.invoke(IPC.inbox.markRead, id),
    markUnread: (id) => ipcRenderer.invoke(IPC.inbox.markUnread, id),
    markAllRead: (ids) => ipcRenderer.invoke(IPC.inbox.markAllRead, ids),
    pruneRead: (ids) => ipcRenderer.invoke(IPC.inbox.pruneRead, ids),
    migrateCurrentOriginReadIds: (ids) => ipcRenderer.invoke(IPC.inbox.migrateReadState, ids),
    hostActions: {
      list: () => ipcRenderer.invoke(IPC.inbox.hostActions.list),
      get: (entryId) => ipcRenderer.invoke(IPC.inbox.hostActions.get, entryId),
      run: (entryId, input) => ipcRenderer.invoke(IPC.inbox.hostActions.run, entryId, input),
      readDecisionArtifact: (entryId, path) => ipcRenderer.invoke(IPC.inbox.hostActions.readDecisionArtifact, entryId, path)
    },
    onAppended: (cb) => {
      const handler = (_e: unknown, entry: InboxEntry) => cb(entry);
      ipcRenderer.on(IPC.inbox.onAppended, handler);
      return () => ipcRenderer.off(IPC.inbox.onAppended, handler);
    },
    onRemoved: (cb) => {
      const handler = (_e: unknown, id: string) => cb(id);
      ipcRenderer.on(IPC.inbox.onRemoved, handler);
      return () => ipcRenderer.off(IPC.inbox.onRemoved, handler);
    },
    onUpdated: (cb) => {
      const handler = (_e: unknown, entry: InboxEntry) => cb(entry);
      ipcRenderer.on(IPC.inbox.onUpdated, handler);
      return () => ipcRenderer.off(IPC.inbox.onUpdated, handler);
    },
    onPruned: (cb) => {
      const handler = (_e: unknown, ids: string[]) => cb(ids);
      ipcRenderer.on(IPC.inbox.onPruned, handler);
      return () => ipcRenderer.off(IPC.inbox.onPruned, handler);
    }
  },
  usage: {
    getSummary: () => ipcRenderer.invoke(IPC.usage.getSummary),
    getMemoCounters: () => ipcRenderer.invoke(IPC.usage.getMemoCounters)
  },
  suggestions: {
    list: (projectId) => ipcRenderer.invoke(IPC.suggestions.list, projectId ?? undefined),
    dismiss: (id) => ipcRenderer.invoke(IPC.suggestions.dismiss, id),
    run: (id) => ipcRenderer.invoke(IPC.suggestions.run, id),
    onAppended: (cb) => {
      const handler = (_e: unknown, entry: Suggestion) => cb(entry);
      ipcRenderer.on(IPC.suggestions.onAppended, handler);
      return () => ipcRenderer.off(IPC.suggestions.onAppended, handler);
    },
    onRemoved: (cb) => {
      const handler = (_e: unknown, id: string) => cb(id);
      ipcRenderer.on(IPC.suggestions.onRemoved, handler);
      return () => ipcRenderer.off(IPC.suggestions.onRemoved, handler);
    },
    onUpdated: (cb) => {
      const handler = (_e: unknown, entry: Suggestion) => cb(entry);
      ipcRenderer.on(IPC.suggestions.onUpdated, handler);
      return () => ipcRenderer.off(IPC.suggestions.onUpdated, handler);
    },
    onPruned: (cb) => {
      const handler = (_e: unknown, ids: string[]) => cb(ids);
      ipcRenderer.on(IPC.suggestions.onPruned, handler);
      return () => ipcRenderer.off(IPC.suggestions.onPruned, handler);
    }
  },
  agents: {
    list: () => ipcRenderer.invoke(IPC.agents.list),
    messages: (projectId) => ipcRenderer.invoke(IPC.agents.messages, projectId),
    onRegistryChanged: (cb) => {
      const handler = () => cb();
      ipcRenderer.on(IPC.agents.onRegistryChanged, handler);
      return () => ipcRenderer.off(IPC.agents.onRegistryChanged, handler);
    },
    onMessage: (cb) => {
      const handler = (_e: unknown, msg: AgentMessage) => cb(msg);
      ipcRenderer.on(IPC.agents.onMessage, handler);
      return () => ipcRenderer.off(IPC.agents.onMessage, handler);
    },
    onMessagesPruned: (cb) => {
      const handler = (_e: unknown, removedIds: string[]) => cb(removedIds);
      ipcRenderer.on(IPC.agents.onMessagesPruned, handler);
      return () => ipcRenderer.off(IPC.agents.onMessagesPruned, handler);
    }
  },
  saved: {
    save: (input) => ipcRenderer.invoke(IPC.saved.save, input),
    list: () => ipcRenderer.invoke(IPC.saved.list),
    delete: (id) => ipcRenderer.invoke(IPC.saved.delete, id),
    onChanged: (cb) => {
      const handler = (_e: unknown, records: SavedRecord[]) => cb(records);
      ipcRenderer.on(IPC.saved.onChanged, handler);
      return () => ipcRenderer.off(IPC.saved.onChanged, handler);
    }
  },
  personas: {
    list: () => ipcRenderer.invoke(IPC.personas.list),
    loadWarnings: () => ipcRenderer.invoke(IPC.personas.loadWarnings),
    revealDir: () => ipcRenderer.invoke(IPC.personas.revealDir),
    save: (input) => ipcRenderer.invoke(IPC.personas.save, input),
    duplicate: (id) => ipcRenderer.invoke(IPC.personas.duplicate, id),
    delete: (id) => ipcRenderer.invoke(IPC.personas.delete, id),
    onChanged: (cb) => {
      const handler = (_e: unknown, personas: Persona[]) => cb(personas);
      ipcRenderer.on(IPC.personas.onChanged, handler);
      return () => ipcRenderer.off(IPC.personas.onChanged, handler);
    }
  },
  teams: {
    list: () => ipcRenderer.invoke(IPC.teams.list),
    revealDir: () => ipcRenderer.invoke(IPC.teams.revealDir),
    save: (input) => ipcRenderer.invoke(IPC.teams.save, input),
    duplicate: (id) => ipcRenderer.invoke(IPC.teams.duplicate, id),
    delete: (id) => ipcRenderer.invoke(IPC.teams.delete, id),
    launch: (teamId, projectId) => ipcRenderer.invoke(IPC.teams.launch, teamId, projectId),
    cancel: (launchRequestId) => ipcRenderer.invoke(IPC.teams.cancel, launchRequestId),
    startJob: (input: TeamJobLaunchInput) => ipcRenderer.invoke(IPC.teams.startJob, input),
    preview: (input) => ipcRenderer.invoke(IPC.teams.preview, input),
    reviewProposal: (proposalId: string) => ipcRenderer.invoke(IPC.teams.reviewProposal, proposalId),
    recheckProposalPlan: (proposalId: string) => ipcRenderer.invoke(IPC.teams.recheckProposalPlan, proposalId),
    messageProposer: (proposalId: string) => ipcRenderer.invoke(IPC.teams.messageProposer, proposalId),
    launchAutonomous: (teamId, projectId, goal) =>
      ipcRenderer.invoke(IPC.teams.launchAutonomous, teamId, projectId, goal),
    stopAutonomous: (runId) => ipcRenderer.invoke(IPC.teams.stopAutonomous, runId),
    exportBundle: (teamId) => ipcRenderer.invoke(IPC.teams.exportBundle, teamId),
    importBundle: () => ipcRenderer.invoke(IPC.teams.importBundle),
    onChanged: (cb) => {
      const handler = (_e: unknown, teams: Team[]) => cb(teams);
      ipcRenderer.on(IPC.teams.onChanged, handler);
      return () => ipcRenderer.off(IPC.teams.onChanged, handler);
    }
  },
  autonomousRuns: {
    list: () => ipcRenderer.invoke(IPC.autonomousRuns.list),
    onChanged: (cb) => {
      const handler = (_e: unknown, runs: AutonomousRun[]) => cb(runs);
      ipcRenderer.on(IPC.autonomousRuns.onChanged, handler);
      return () => ipcRenderer.off(IPC.autonomousRuns.onChanged, handler);
    }
  },
  quickPrompts: {
    list: () => ipcRenderer.invoke(IPC.quickPrompts.list),
    save: (entry) => ipcRenderer.invoke(IPC.quickPrompts.save, entry),
    delete: (id) => ipcRenderer.invoke(IPC.quickPrompts.delete, id),
    revealDir: () => ipcRenderer.invoke(IPC.quickPrompts.revealDir),
    onChanged: (cb) => {
      const handler = (_e: unknown, prompts: QuickPrompt[]) => cb(prompts);
      ipcRenderer.on(IPC.quickPrompts.onChanged, handler);
      return () => ipcRenderer.off(IPC.quickPrompts.onChanged, handler);
    }
  },
  llmPrompts: {
    list: () => ipcRenderer.invoke(IPC.llmPrompts.list),
    save: (entry) => ipcRenderer.invoke(IPC.llmPrompts.save, entry),
    delete: (id) => ipcRenderer.invoke(IPC.llmPrompts.delete, id),
    test: (id, vars) => ipcRenderer.invoke(IPC.llmPrompts.test, id, vars),
    customizeView: (input) => ipcRenderer.invoke(IPC.llmPrompts.customizeView, input),
    revealDir: () => ipcRenderer.invoke(IPC.llmPrompts.revealDir),
    availableProviders: () => ipcRenderer.invoke(IPC.llmPrompts.availableProviders),
    onChanged: (cb) => {
      const handler = (_e: unknown, prompts: LlmPromptEntry[]) => cb(prompts);
      ipcRenderer.on(IPC.llmPrompts.onChanged, handler);
      return () => ipcRenderer.off(IPC.llmPrompts.onChanged, handler);
    }
  },
  voice: {
    transcribe: (audio, mimeType) => ipcRenderer.invoke(IPC.voice.transcribe, audio, mimeType),
    ensureMicAccess: () => ipcRenderer.invoke(IPC.voice.ensureMicAccess)
  },
  library: {
    list: () => ipcRenderer.invoke(IPC.library.list),
    snapshot: () => ipcRenderer.invoke(IPC.library.snapshot),
    readAsset: (scope, relPath, projectId) => ipcRenderer.invoke(IPC.library.readAsset, scope, relPath, projectId),
    importFile: input => ipcRenderer.invoke(IPC.library.importFile, input),
    onSnapshotChanged: (cb) => {
      const handler = (_e: unknown, snapshot: import('@zana-ai/zcc-domain/product').LibrarySnapshot) => cb(snapshot);
      ipcRenderer.on(IPC.library.onSnapshotChanged, handler);
      return () => ipcRenderer.off(IPC.library.onSnapshotChanged, handler);
    },
    add: (input) => ipcRenderer.invoke(IPC.library.add, input),
    update: (id, patch, location) => ipcRenderer.invoke(IPC.library.update, id, patch, location),
    remove: (id, location) => ipcRenderer.invoke(IPC.library.remove, id, location),
    reveal: (scope, projectId) => ipcRenderer.invoke(IPC.library.reveal, scope, projectId),
    search: (query) => ipcRenderer.invoke(IPC.library.search, query),
    read: (scope, relPath, projectId) => ipcRenderer.invoke(IPC.library.read, scope, relPath, projectId),
    write: (scope, relPath, content, projectId, expectedSha256) =>
      ipcRenderer.invoke(IPC.library.write, scope, relPath, content, projectId, expectedSha256),
    createFolder: (scope, relPath, projectId) =>
      ipcRenderer.invoke(IPC.library.createFolder, scope, relPath, projectId),
    move: (from, to) => ipcRenderer.invoke(IPC.library.move, from, to),
    deleteEntry: (scope, relPath, projectId) =>
      ipcRenderer.invoke(IPC.library.deleteEntry, scope, relPath, projectId),
    onChanged: (cb) => {
      const handler = (_e: unknown, docs: LibraryDoc[]) => cb(docs);
      ipcRenderer.on(IPC.library.onChanged, handler);
      return () => ipcRenderer.off(IPC.library.onChanged, handler);
    }
  },
  mcp: {
    list: (projectPath) => ipcRenderer.invoke(IPC.mcp.list, projectPath),
    setEnabled: (projectPath, name, enabled) =>
      ipcRenderer.invoke(IPC.mcp.setEnabled, projectPath, name, enabled),
    listAll: () => ipcRenderer.invoke(IPC.mcp.listAll),
    catalogue: () => ipcRenderer.invoke(IPC.mcp.catalogue),
    setEnabledById: (id, enabled) =>
      ipcRenderer.invoke(IPC.mcp.setEnabledById, id, enabled),
    reveal: (id) => ipcRenderer.invoke(IPC.mcp.reveal, id),
    onChanged: (cb) => {
      const handler = (_e: unknown, entries: McpServerEntry[]) => cb(entries);
      ipcRenderer.on(IPC.mcp.onChanged, handler);
      return () => ipcRenderer.off(IPC.mcp.onChanged, handler);
    }
  },
  plugins: {
    list: () => ipcRenderer.invoke(IPC.plugins.list),
    setEnabled: (id, enabled) => ipcRenderer.invoke(IPC.plugins.setEnabled, id, enabled),
    reveal: (id) => ipcRenderer.invoke(IPC.plugins.reveal, id),
    onChanged: (cb) => {
      const handler = (_e: unknown, entries: PluginEntry[]) => cb(entries);
      ipcRenderer.on(IPC.plugins.onChanged, handler);
      return () => ipcRenderer.off(IPC.plugins.onChanged, handler);
    }
  },
  pluginApps: {
    list: () => ipcRenderer.invoke(IPC.pluginApps.list),
    setEnabled: (id, enabled) => ipcRenderer.invoke(IPC.pluginApps.setEnabled, id, enabled),
    callRpc: async (pluginId, method, args) => {
      const channel = method.startsWith('desktop.') ? IPC.pluginApps.callDesktopRpc : IPC.pluginApps.callRpc;
      const result = await ipcRenderer.invoke(channel, pluginId, method, args);
      // Main resolves expected domain errors as an envelope (no main-process error log); surface
      // them as a plain rejection with the bare message and optional `code`.
      const expected = parseRpcErrorEnvelope(result);
      if (expected) throw rpcErrorFrom(expected.message, expected.code);
      return result;
    },
    getSettings: (pluginId, options) => ipcRenderer.invoke(IPC.pluginApps.getSettings, pluginId, options),
    setSettings: (pluginId, values) => ipcRenderer.invoke(IPC.pluginApps.setSettings, pluginId, values),
    checkUpdates: () => ipcRenderer.invoke(IPC.pluginApps.checkUpdates),
    applyUpdate: (id) => ipcRenderer.invoke(IPC.pluginApps.applyUpdate, id),
    applyAllUpdates: () => ipcRenderer.invoke(IPC.pluginApps.applyAllUpdates),
    remove: (id) => ipcRenderer.invoke(IPC.pluginApps.remove, id),
    reload: (id) => ipcRenderer.invoke(IPC.pluginApps.reload, id),
    repair: (id, action) => ipcRenderer.invoke(IPC.pluginApps.repair, id, action),
    onChanged: (cb) => {
      const handler = (_e: unknown, entries: PluginAppEntry[]) => cb(entries);
      ipcRenderer.on(IPC.pluginApps.onChanged, handler);
      return () => ipcRenderer.off(IPC.pluginApps.onChanged, handler);
    }
  },
  extensions: {
    list: () => ipcRenderer.invoke(IPC.extensions.list),
    setEnabled: (id, enabled) => ipcRenderer.invoke(IPC.extensions.setEnabled, id, enabled),
    reveal: (id) => ipcRenderer.invoke(IPC.extensions.reveal, id),
    readRendererEntry: (id) => ipcRenderer.invoke(IPC.extensions.readRendererEntry, id),
    grantConsent: (id) => ipcRenderer.invoke(IPC.extensions.grantConsent, id),
    addPermission: (id, permission) =>
      ipcRenderer.invoke(IPC.extensions.addPermission, id, permission),
    removePermission: (id, permission) =>
      ipcRenderer.invoke(IPC.extensions.removePermission, id, permission),
    relaunch: (id) => ipcRenderer.invoke(IPC.extensions.relaunch, id),
    rescan: () => ipcRenderer.invoke(IPC.extensions.rescan),
    install: (source) => ipcRenderer.invoke(IPC.extensions.install, source),
    uninstall: (id) => ipcRenderer.invoke(IPC.extensions.uninstall, id),
    checkUpdates: () => ipcRenderer.invoke(IPC.extensions.checkUpdates),
    marketplaceList: () => ipcRenderer.invoke(IPC.extensions.marketplaceList),
    createLocal: (req) => ipcRenderer.invoke(IPC.extensions.createLocal, req),
    adoptLocal: () => ipcRenderer.invoke(IPC.extensions.adoptLocal),
    adoptLocalGit: (req) => ipcRenderer.invoke(IPC.extensions.adoptLocalGit, req),
    reinstallLocal: (id) => ipcRenderer.invoke(IPC.extensions.reinstallLocal, id),
    reinstallFromGit: (id) => ipcRenderer.invoke(IPC.extensions.reinstallFromGit, id),
    localInfo: (id) => ipcRenderer.invoke(IPC.extensions.localInfo, id),
    prepareShare: (id) => ipcRenderer.invoke(IPC.extensions.prepareShare, id),
    redeployCapabilities: () => ipcRenderer.invoke(IPC.extensions.redeployCapabilities),
    onInstallProgress: (cb) => {
      const handler = (_e: unknown, line: string) => cb(line);
      ipcRenderer.on(IPC.extensions.installProgress, handler);
      return () => ipcRenderer.off(IPC.extensions.installProgress, handler);
    },
    onChanged: (cb) => {
      const handler = (_e: unknown, entries: ExtensionEntry[]) => cb(entries);
      ipcRenderer.on(IPC.extensions.onChanged, handler);
      return () => ipcRenderer.off(IPC.extensions.onChanged, handler);
    }
  },
  claudeSettings: {
    read: (projectId, scope) => ipcRenderer.invoke(IPC.claudeSettings.read, projectId, scope),
    write: (projectId, scope, patch, expectedHash) =>
      ipcRenderer.invoke(IPC.claudeSettings.write, projectId, scope, patch, expectedHash),
    openFile: (projectId, fileId) => ipcRenderer.invoke(IPC.claudeSettings.openFile, projectId, fileId)
  },
  codexSettings: {
    read: (projectId) => ipcRenderer.invoke(IPC.codexSettings.read, projectId),
    write: (projectId, patch, expectedHash) => ipcRenderer.invoke(IPC.codexSettings.write, projectId, patch, expectedHash)
  },
  openCodeSettings: {
    read: (projectId) => ipcRenderer.invoke(IPC.openCodeSettings.read, projectId),
    write: (projectId, patch, expectedHash) => ipcRenderer.invoke(IPC.openCodeSettings.write, projectId, patch, expectedHash)
  },
  skills: {
    list: (projectPath?: string) => ipcRenderer.invoke(IPC.skills.list, projectPath),
    setEnabled: (name: string, enabled: boolean) =>
      ipcRenderer.invoke(IPC.skills.setEnabled, name, enabled),
    setManyEnabled: (updates) => ipcRenderer.invoke(IPC.skills.setManyEnabled, updates),
    setState: (updates) => ipcRenderer.invoke(IPC.skills.setState, updates),
    readHooks: () => ipcRenderer.invoke(IPC.skills.readHooks),
    reveal: (skillId: string, projectPath?: string) =>
      ipcRenderer.invoke(IPC.skills.reveal, skillId, projectPath),
    onChanged: (cb) => {
      const handler = () => cb();
      ipcRenderer.on(IPC.skills.onChanged, handler);
      return () => ipcRenderer.off(IPC.skills.onChanged, handler);
    },
    bundles: {
      list: () => ipcRenderer.invoke(IPC.skills.bundles.list),
      create: (input) => ipcRenderer.invoke(IPC.skills.bundles.create, input),
      update: (id, patch) => ipcRenderer.invoke(IPC.skills.bundles.update, id, patch),
      delete: (id) => ipcRenderer.invoke(IPC.skills.bundles.delete, id),
      apply: (id, mode, projectPath) =>
        ipcRenderer.invoke(IPC.skills.bundles.apply, id, mode, projectPath),
      onChanged: (cb) => {
        const handler = (_e: unknown, bundles: Parameters<typeof cb>[0]) => cb(bundles);
        ipcRenderer.on(IPC.skills.bundles.onChanged, handler);
        return () => ipcRenderer.off(IPC.skills.bundles.onChanged, handler);
      }
    }
  },
  commands: {
    list: (projectPath?: string) => ipcRenderer.invoke(IPC.commands.list, projectPath)
  },
  deepLinks: {
    config: () => ipcRenderer.invoke(IPC.deepLinks.config),
    open: (raw: string) => ipcRenderer.invoke(IPC.deepLinks.open, raw),
    onLink: (cb) => {
      const handler = (_e: unknown, delivery: Parameters<typeof cb>[0]) => cb(delivery);
      ipcRenderer.on(IPC.deepLinks.onLink, handler);
      return () => ipcRenderer.off(IPC.deepLinks.onLink, handler);
    }
  },
  scheduler: {
    list: () => ipcRenderer.invoke(IPC.scheduler.list),
    get: (id) => ipcRenderer.invoke(IPC.scheduler.get, id),
    reload: (id) => ipcRenderer.invoke(IPC.scheduler.reload, id),
    create: (input) => ipcRenderer.invoke(IPC.scheduler.create, input),
    update: (id, patch) => ipcRenderer.invoke(IPC.scheduler.update, id, patch),
    delete: (id) => ipcRenderer.invoke(IPC.scheduler.delete, id),
    setEnabled: (id, enabled) =>
      ipcRenderer.invoke(IPC.scheduler.setEnabled, id, enabled),
    runNow: (id) => ipcRenderer.invoke(IPC.scheduler.runNow, id),
    previewTeamLaunch: (id) => ipcRenderer.invoke(IPC.scheduler.previewTeamLaunch, id),
    runReviewedTeamNow: (id, previewToken) => ipcRenderer.invoke(IPC.scheduler.runReviewedTeamNow, id, previewToken),
    queryRuns: (query) => ipcRenderer.invoke(IPC.scheduler.queryRuns, query),
    retryRuns: (refs) => ipcRenderer.invoke(IPC.scheduler.retryRuns, refs),
    resumeRun: (input) => ipcRenderer.invoke(IPC.scheduler.resumeRun, input),
    dismissRuns: (refs) => ipcRenderer.invoke(IPC.scheduler.dismissRuns, refs),
    reconcile: (id) => ipcRenderer.invoke(IPC.scheduler.reconcile, id),
    onChanged: (cb) => {
      const handler = (_e: unknown, tasks: Parameters<typeof cb>[0]) => cb(tasks);
      ipcRenderer.on(IPC.scheduler.onChanged, handler);
      return () => ipcRenderer.off(IPC.scheduler.onChanged, handler);
    },
    listTemplates: () => ipcRenderer.invoke(IPC.scheduler.listTemplates),
    onTemplatesChanged: (cb) => {
      const handler = (_e: unknown, templates: Parameters<typeof cb>[0]) => cb(templates);
      ipcRenderer.on(IPC.scheduler.onTemplatesChanged, handler);
      return () => ipcRenderer.off(IPC.scheduler.onTemplatesChanged, handler);
    },
    revealTemplatesDir: () => ipcRenderer.invoke(IPC.scheduler.revealTemplatesDir),
    groups: {
      list: () => ipcRenderer.invoke(IPC.scheduler.groupsList),
      create: (input) => ipcRenderer.invoke(IPC.scheduler.groupsCreate, input),
      update: (id, patch) => ipcRenderer.invoke(IPC.scheduler.groupsUpdate, id, patch),
      delete: (id) => ipcRenderer.invoke(IPC.scheduler.groupsDelete, id),
      reorder: (orderedIds) => ipcRenderer.invoke(IPC.scheduler.groupsReorder, orderedIds),
      onChanged: (cb) => {
        const handler = (_e: unknown, groups: Parameters<typeof cb>[0]) => cb(groups);
        ipcRenderer.on(IPC.scheduler.groupsOnChanged, handler);
        return () => ipcRenderer.off(IPC.scheduler.groupsOnChanged, handler);
      }
    }
  },
  goals: {
    list: () => ipcRenderer.invoke(IPC.goals.list),
    create: (input) => ipcRenderer.invoke(IPC.goals.create, input),
    update: (id, patch) => ipcRenderer.invoke(IPC.goals.update, id, patch),
    delete: (id) => ipcRenderer.invoke(IPC.goals.delete, id),
    setStatus: (id, status) => ipcRenderer.invoke(IPC.goals.setStatus, id, status),
    runNow: (id) => ipcRenderer.invoke(IPC.goals.runNow, id),
    resumeIteration: (input) => ipcRenderer.invoke(IPC.goals.resumeIteration, input),
    reconcile: (id) => ipcRenderer.invoke(IPC.goals.reconcile, id),
    onChanged: (cb) => {
      const handler = (_e: unknown, goals: Parameters<typeof cb>[0]) => cb(goals);
      ipcRenderer.on(IPC.goals.onChanged, handler);
      return () => ipcRenderer.off(IPC.goals.onChanged, handler);
    }
  },
  followups: {
    list: () => ipcRenderer.invoke(IPC.followups.list),
    create: (input) => ipcRenderer.invoke(IPC.followups.create, input),
    update: (id, patch) => ipcRenderer.invoke(IPC.followups.update, id, patch),
    delete: (id) => ipcRenderer.invoke(IPC.followups.delete, id),
    setStatus: (id, status, resolution) =>
      ipcRenderer.invoke(IPC.followups.setStatus, id, status, resolution),
    markSpawned: (id) => ipcRenderer.invoke(IPC.followups.markSpawned, id),
    onChanged: (cb) => {
      const handler = (_e: unknown, followups: Parameters<typeof cb>[0]) => cb(followups);
      ipcRenderer.on(IPC.followups.onChanged, handler);
      return () => ipcRenderer.off(IPC.followups.onChanged, handler);
    }
  },
  feed: {
    list: (projectId, opts) => ipcRenderer.invoke(IPC.feed.list, projectId, opts),
    refresh: (projectId, opts) => ipcRenderer.invoke(IPC.feed.refresh, projectId, opts),
    digest: (projectId) => ipcRenderer.invoke(IPC.feed.digest, projectId),
    onChanged: (cb) => {
      const handler = (_e: unknown, projectId: Parameters<typeof cb>[0]) => cb(projectId);
      ipcRenderer.on(IPC.feed.onChanged, handler);
      return () => ipcRenderer.off(IPC.feed.onChanged, handler);
    }
  },
  modules: {
    call: (moduleId, capability, args) =>
      ipcRenderer.invoke(IPC.modules.call, moduleId, capability, args),
    storageGet: (moduleId, key) => ipcRenderer.invoke(IPC.modules.storageGet, moduleId, key),
    storageSet: (moduleId, key, value) =>
      ipcRenderer.invoke(IPC.modules.storageSet, moduleId, key, value),
    pushInbox: (moduleId, msg) => ipcRenderer.invoke(IPC.modules.pushInbox, moduleId, msg),
    // ctx.stream push direction (wiring (a)): core relays each live frame /
    // terminal signal here keyed by the opaque subId. The renderer host fans
    // these out to per-subId subscribers; each returns an unsubscribe fn.
    onStreamFrame: (cb: (subId: string, frame: unknown) => void) => {
      const handler = (_e: unknown, subId: string, frame: unknown) => cb(subId, frame);
      ipcRenderer.on(IPC.modules.streamFrame, handler);
      return () => ipcRenderer.off(IPC.modules.streamFrame, handler);
    },
    onStreamDone: (cb: (subId: string, reason: { ok: boolean; error?: string }) => void) => {
      const handler = (_e: unknown, subId: string, reason: { ok: boolean; error?: string }) =>
        cb(subId, reason);
      ipcRenderer.on(IPC.modules.streamDone, handler);
      return () => ipcRenderer.off(IPC.modules.streamDone, handler);
    },
    // W1-4 trust inversion: core pushes a host command (toast/navigate/select/
    // launch) core→renderer, keyed by the authenticated moduleId. Returns an
    // unsubscribe fn, same shape as onStreamFrame.
    onHostCommand: (
      cb: (cmd: { moduleId: string; kind: string; payload: unknown }) => void
    ) => {
      const handler = (
        _e: unknown,
        cmd: { moduleId: string; kind: string; payload: unknown }
      ) => cb(cmd);
      ipcRenderer.on(IPC.modules.hostCommand, handler);
      return () => ipcRenderer.off(IPC.modules.hostCommand, handler);
    },
    // W1-4 durable park: pull + CLEAR every parked launch from main (on mount +
    // on each launchParked nudge) so a launch requested while no panel was
    // listening is delivered on the next attach, never dropped.
    drainParkedLaunches: () => ipcRenderer.invoke(IPC.modules.drainParkedLaunches),
    // W1-5 main-reachable host UX: reply the human's confirm/notify answer back
    // to main, keyed by the dialog's requestId, so the relay resolves the main
    // module's pending Promise. Fire-and-forget (the answer already updated the
    // renderer's own state); a late/unknown id is a no-op main-side.
    replyHostDialog: (requestId: string, answer: unknown) =>
      ipcRenderer.invoke(IPC.modules.replyHostDialog, requestId, answer)
  },
  app: {
    /* v8 ignore next -- preload bridge; exercised through the built app in e2e/windows-titlebar-overlay-theme.spec.ts */
    setModalOpen: async (open, alpha) => { await ipcRenderer.invoke(IPC.app.setModalOpen, open === true, alpha); },
    testDesktopNotification: () => ipcRenderer.invoke(IPC.app.testDesktopNotification),
    previewAgentSound: async (kind) => {
      const result = await ipcRenderer.invoke(IPC.app.previewAgentSound, kind);
      if (!result || typeof result.volume !== 'number') throw new Error('Sound preview unavailable');
      await playAgentSound(kind, result.volume, result.clip);
    },
    getAgentSoundFiles: () => ipcRenderer.invoke(IPC.app.getAgentSoundFiles),
    chooseAgentSoundFile: kind => ipcRenderer.invoke(IPC.app.chooseAgentSoundFile, kind),
    clearAgentSoundFile: kind => ipcRenderer.invoke(IPC.app.clearAgentSoundFile, kind),
    onMenuEvent: (cb: (event: string) => void) => {
      const events = [
        'app:openSettings',
        'app:newClaudeTab',
        'app:reopenTab',
        'app:closeTab',
        'app:toggleProjectView',
        'app:openPalette',
        'app:openShortcuts',
        'app:openHome',
        'app:toggleInbox'
      ];
      const handlers = events.map((name) => {
        const h = () => cb(name);
        ipcRenderer.on(name, h);
        return { name, h };
      });
      return () => {
        for (const { name, h } of handlers) ipcRenderer.off(name, h);
      };
    },
    homedir: () => ipcRenderer.invoke(IPC.app.homedir),
    performance: () => ipcRenderer.invoke(IPC.app.performance),
    version: () => ipcRenderer.invoke(IPC.app.version),
    microVmSupported: () => ipcRenderer.invoke(IPC.app.microVmSupported),
    onFocusSession: (cb: (sessionId: string, projectId: string) => void) => {
      const handler = (_e: unknown, sessionId: string, projectId: string) =>
        cb(sessionId, projectId);
      ipcRenderer.on('app:focusSession', handler);
      return () => ipcRenderer.off('app:focusSession', handler);
    },
    onOpenScheduler: (cb: (taskId?: string) => void) => {
      const handler = (_e: unknown, taskId?: string) => cb(taskId);
      ipcRenderer.on('app:openScheduler', handler);
      return () => ipcRenderer.off('app:openScheduler', handler);
    },
    onOpenAgents: (cb: () => void) => {
      const handler = () => cb();
      ipcRenderer.on('app:openAgents', handler);
      return () => ipcRenderer.off('app:openAgents', handler);
    },
    onFavoritesChanged: (cb: (keys: string[]) => void) => {
      const handler = (_e: unknown, keys: string[]) => cb(keys);
      ipcRenderer.on('app:favoritesChanged', handler);
      return () => ipcRenderer.off('app:favoritesChanged', handler);
    },
    onFocusInboxEntry: (cb: (entryId: string, projectId: string) => void) => {
      const handler = (_e: unknown, entryId: string, projectId: string) => cb(entryId, projectId);
      ipcRenderer.on('app:focusInboxEntry', handler);
      return () => ipcRenderer.off('app:focusInboxEntry', handler);
    },
    setFullScreen: (flag: boolean) => ipcRenderer.invoke(IPC.app.setFullScreen, flag),
    isFullScreen: () => ipcRenderer.invoke(IPC.app.isFullScreen),
    onFullScreenChanged: (cb: (isFullScreen: boolean) => void) => {
      const handler = (_e: unknown, isFullScreen: boolean) => cb(isFullScreen);
      ipcRenderer.on(IPC.app.onFullScreenChanged, handler);
      return () => ipcRenderer.off(IPC.app.onFullScreenChanged, handler);
    },
    rendererReady: () => ipcRenderer.invoke(IPC.app.rendererReady),
    saveCrashReport: (input) => ipcRenderer.invoke(IPC.app.saveCrashReport, input)
  },
  menubar: {
    request: () => ipcRenderer.invoke(IPC.menubar.request),
    onSnapshot: (cb: (snapshot: MenubarSnapshot) => void) => {
      const handler = (_e: unknown, snapshot: MenubarSnapshot) => cb(snapshot);
      ipcRenderer.on(IPC.menubar.onSnapshot, handler);
      return () => ipcRenderer.off(IPC.menubar.onSnapshot, handler);
    },
    focusAgent: (kind: 'cli' | 'thread', agentId: string, projectId: string) =>
      ipcRenderer.invoke(IPC.menubar.focusAgent, kind, agentId, projectId),
    focusSession: (sessionId: string, projectId: string) =>
      ipcRenderer.invoke(IPC.menubar.focusSession, sessionId, projectId),
    setFavorite: (sessionId: string, favorite: boolean) =>
      ipcRenderer.invoke(IPC.menubar.setFavorite, sessionId, favorite),
    reply: (sessionId: string, text: string) =>
      ipcRenderer.invoke(IPC.menubar.reply, sessionId, text),
    open: (view: 'dashboard' | 'agents' | 'settings' | 'scheduler') =>
      ipcRenderer.invoke(IPC.menubar.open, view),
    hide: () => ipcRenderer.invoke(IPC.menubar.hide),
    quit: () => ipcRenderer.invoke(IPC.menubar.quit)
  },
  companion: {
    request: () => ipcRenderer.invoke(IPC.companion.request),
    onSnapshot: (cb: (snapshot: CompanionSnapshot) => void) => {
      const handler = (_e: unknown, snapshot: CompanionSnapshot) => cb(snapshot);
      ipcRenderer.on(IPC.companion.onSnapshot, handler);
      return () => ipcRenderer.off(IPC.companion.onSnapshot, handler);
    },
    enter: () => ipcRenderer.invoke(IPC.companion.enter),
    exit: () => ipcRenderer.invoke(IPC.companion.exit),
    openPanel: (kind: CompanionPanelKind, focusRequestId?: string) =>
      ipcRenderer.invoke(IPC.companion.openPanel, kind, focusRequestId),
    closePanel: () => ipcRenderer.invoke(IPC.companion.closePanel),
    panelState: () => ipcRenderer.invoke(IPC.companion.panelState),
    onPanel: (cb: (state: CompanionPanelState) => void) => {
      const handler = (_e: unknown, state: CompanionPanelState) => cb(state);
      ipcRenderer.on(IPC.companion.onPanel, handler);
      return () => ipcRenderer.off(IPC.companion.onPanel, handler);
    },
    onPanelClosed: (cb: () => void) => {
      const handler = () => cb();
      ipcRenderer.on(IPC.companion.onPanelClosed, handler);
      return () => ipcRenderer.off(IPC.companion.onPanelClosed, handler);
    },
    tooltip: (tip: CompanionTooltip | null) => ipcRenderer.invoke(IPC.companion.tooltip, tip),
    onTooltip: (cb: (tip: CompanionTooltipView | null) => void) => {
      const handler = (_e: unknown, tip: CompanionTooltipView | null) => cb(tip);
      ipcRenderer.on(IPC.companion.onTooltip, handler);
      return () => ipcRenderer.off(IPC.companion.onTooltip, handler);
    },
    tooltipState: () => ipcRenderer.invoke(IPC.companion.tooltipState),
    dragStart: () => ipcRenderer.invoke(IPC.companion.dragStart),
    dragEnd: () => ipcRenderer.invoke(IPC.companion.dragEnd),
    answer: (requestId: string, text: string) =>
      ipcRenderer.invoke(IPC.companion.answer, requestId, text),
    open: (target: CompanionOpenTarget) => ipcRenderer.invoke(IPC.companion.open, target),
    runSchedule: (taskId: string) => ipcRenderer.invoke(IPC.companion.runSchedule, taskId)
  },
  windows: {
    secondary: process.argv.includes('--zcc-secondary-window'),
    openNew: (projectId?: string, uiMode?: 'basic' | 'advanced') => ipcRenderer.invoke(IPC.windows.openNew, projectId, uiMode),
    leaveProject: (destination: 'projects' | 'settings' | 'home') => ipcRenderer.invoke(IPC.windows.leaveProject, destination),
    openProject: (projectId: string) =>
      ipcRenderer.invoke(IPC.windows.openProject, projectId),
    openPluginView: (target: PluginViewTarget) =>
      ipcRenderer.invoke(IPC.windows.openPluginView, target),
    closePluginView: (target: PluginViewTarget) =>
      ipcRenderer.invoke(IPC.windows.closePluginView, target),
    pluginViewCloseReady: (ready: boolean) => ipcRenderer.invoke(IPC.windows.pluginViewCloseReady, ready),
    pluginViewCloseComplete: (requestId: string, result: { ok: boolean; error?: string }) => ipcRenderer.invoke(IPC.windows.pluginViewCloseComplete, requestId, result),
    onPluginViewCloseRequest: (cb: (request: { requestId?: string; error?: string }) => void) => {
      const handler = (_e: unknown, request: { requestId?: string; error?: string }) => cb(request);
      ipcRenderer.on(IPC.windows.onPluginViewCloseRequest, handler);
      return () => ipcRenderer.off(IPC.windows.onPluginViewCloseRequest, handler);
    },
    listPluginViews: () => ipcRenderer.invoke(IPC.windows.listPluginViews),
    onPluginViewsChanged: (cb: (views: PluginViewTarget[]) => void) => {
      const handler = (_e: unknown, views: PluginViewTarget[]) => cb(views);
      ipcRenderer.on(IPC.windows.onPluginViewsChanged, handler);
      return () => ipcRenderer.off(IPC.windows.onPluginViewsChanged, handler);
    },
    openThreadView: (target: ThreadViewTarget) =>
      ipcRenderer.invoke(IPC.windows.openThreadView, target),
    closeThreadView: (target: ThreadViewTarget) =>
      ipcRenderer.invoke(IPC.windows.closeThreadView, target),
    listThreadViews: () => ipcRenderer.invoke(IPC.windows.listThreadViews),
    onThreadViewsChanged: (cb: (views: ThreadViewTarget[]) => void) => {
      const handler = (_e: unknown, views: ThreadViewTarget[]) => cb(views);
      ipcRenderer.on(IPC.windows.onThreadViewsChanged, handler);
      return () => ipcRenderer.off(IPC.windows.onThreadViewsChanged, handler);
    },
    showInMain: (path: string) => ipcRenderer.invoke(IPC.windows.showInMain, path),
    onNavigate: (cb: (path: string) => void) => {
      const handler = (_e: unknown, path: string) => cb(path);
      ipcRenderer.on(IPC.windows.onNavigate, handler);
      return () => ipcRenderer.off(IPC.windows.onNavigate, handler);
    }
  },
  pluginApprovals: {
    request: (input: PluginApprovalSheetRequest) => ipcRenderer.invoke(IPC.pluginApprovals.request, input)
  },
  updates: {
    check: () => ipcRenderer.invoke(IPC.updates.check),
    download: (opts?: { installNow?: boolean }) => ipcRenderer.invoke(IPC.updates.download, opts),
    skip: (version: string) => ipcRenderer.invoke(IPC.updates.skip, version),
    quitAndInstall: () => ipcRenderer.invoke(IPC.updates.quitAndInstall),
    simulate: (version: string) => ipcRenderer.invoke(IPC.updates.simulate, version),
    getStatus: (): Promise<UpdateStatus> => ipcRenderer.invoke(IPC.updates.getStatus),
    onStatus: (cb: (status: UpdateStatus) => void) => {
      const handler = (_e: unknown, status: UpdateStatus) => cb(status);
      ipcRenderer.on(IPC.updates.onStatus, handler);
      return () => ipcRenderer.off(IPC.updates.onStatus, handler);
    },
    onProgress: (cb: (progress: UpdateProgress) => void) => {
      const handler = (_e: unknown, progress: UpdateProgress) => cb(progress);
      ipcRenderer.on(IPC.updates.onProgress, handler);
      return () => ipcRenderer.off(IPC.updates.onProgress, handler);
    },
    getReleaseNotes: (range?: {
      fromVersion?: string | null;
      toVersion?: string | null;
    }): Promise<ReleaseNote[]> => ipcRenderer.invoke(IPC.updates.getReleaseNotes, range),
    consumeWhatsNew: (): Promise<WhatsNewEvent | null> =>
      ipcRenderer.invoke(IPC.updates.consumeWhatsNew)
  },
  deps: {
    get: () => ipcRenderer.invoke(IPC.deps.get),
    check: () => ipcRenderer.invoke(IPC.deps.check),
    install: () => ipcRenderer.invoke(IPC.deps.install),
    dismiss: () => ipcRenderer.invoke(IPC.deps.dismiss),
    onStatus: (cb: (status: SetupStatus) => void) => {
      const handler = (_e: unknown, status: SetupStatus) => cb(status);
      ipcRenderer.on(IPC.deps.onStatus, handler);
      return () => ipcRenderer.off(IPC.deps.onStatus, handler);
    },
    onProgress: (cb: (progress: DependencyProgress) => void) => {
      const handler = (_e: unknown, progress: DependencyProgress) => cb(progress);
      ipcRenderer.on(IPC.deps.onProgress, handler);
      return () => ipcRenderer.off(IPC.deps.onProgress, handler);
    }
  },
  browser: createDesktopBrowserApi()
};

contextBridge.exposeInMainWorld('cc', api);
// OS chrome that remains after product I/O moves to loopback HTTP. The full
// `cc` bridge is still exposed during the migration so existing desktop
// families keep working; new product APIs should land on HTTP first.
contextBridge.exposeInMainWorld('zccDesktop', {
  app: api.app,
  windows: api.windows,
  updates: api.updates,
  menubar: api.menubar,
  companion: api.companion
});

// E2E test-observability bridge (GATED). Exposed ONLY when main launched this
// window with `--zcc-e2e` (see createWindow additionalArguments) — the sandboxed
// preload reads argv, not env. In production the branch is dead and
// `window.__zccTest` is undefined, so there is no test surface. Backed by the
// gated `test:*` IPC handlers → the ring buffer in src/main/test-tap.ts.
if (process.argv.includes('--zcc-e2e')) {
  contextBridge.exposeInMainWorld('__zccTest', {
    drainEvents: (cursor: number) => ipcRenderer.invoke(IPC.test.drainEvents, cursor),
    snapshot: () => ipcRenderer.invoke(IPC.test.snapshot),
    reset: () => ipcRenderer.invoke(IPC.test.reset),
    mcpRoute: (sessionId: string) => ipcRenderer.invoke(IPC.test.mcpRoute, sessionId)
  });
}
