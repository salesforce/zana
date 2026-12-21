import type { SquadMemberStatus } from '@zana-ai/zcc-contracts/runtime';
import type { BrowserWindow } from 'electron';
import type { WrapUpCloseService } from '@zana-ai/zcc-server/services/followups/wrap-up-close';

type SafeHandle = <TArgs extends unknown[], TResult>(
  channel: string,
  handler: (...args: TArgs) => TResult | Promise<TResult>,
  onError: (err: unknown, ...args: TArgs) => TResult
) => void;

type SafeHandleFromWindow = <TArgs extends unknown[], TResult>(
  channel: string,
  handler: (win: BrowserWindow, ...args: TArgs) => TResult | Promise<TResult>,
  onError: (err: unknown, ...args: TArgs) => TResult
) => void;

/** Compatibility IPC host bindings. Bound once by apps/desktop/src/host.ts before family registration. */
export interface IpcCtx {
  invalidateLibrary: () => Promise<void>;
  E2E_TAP_ENABLED: any;
  MENUBAR_REPLY_MAX_CHARS: any;
  activeForegroundSessionId: any;
  activeProjectSkillsId: any;
  adoptLocalSource: any;
  agentMessageLog: any;
  agentRegistry: any;
  agentStatus: any;
  agentSounds: import('../native/agent-sounds.js').AgentSounds;
  displayAgentState: any;
  autoCloseIdle: any;
  autonomousRuns: any;
  boundsControllers: any;
  builtinIds: any;
  cancelTeamLaunch: any;
  catchUpSummary: any;
  cloneAndRegisterProject: any;
  closeSummary: any;
  wrapUpClose: WrapUpCloseService;
  companion: any;
  conversationHistory: any;
  createInteractiveTerminal: any;
  createLocalExtension: any;
  createTerminalConfined: any;
  diskSpecsById: any;
  doctor: any;
  emitExtensionsChanged: any;
  extensionEntries: any;
  emitMcpChanged: any;
  emitPluginsChanged: any;
  executionArtifacts: any;
  executionConsentManagement: any;
  executionDeliveryDrain: any;
  exactNativeRecoveryAvailability: any;
  executionHandoffs: any;
  executionResumeGrants: any;
  executionResumeTokens: any;
  executionSources: any;
  resolveSquadComposerPreview: (
    input: Parameters<import('@zana-ai/zcc-desktop-contract').CcApi['teams']['preview']>[0],
    caller: { kind: 'window'; windowId: number } | { kind: 'shared-owner' }
  ) => Promise<import('@zana-ai/zcc-domain/squad-proposal').SquadLaunchPreview & { previewToken: string }>;
  previewScheduledTeamLaunch: (scheduleId: string, windowId: number) => Promise<import('@zana-ai/zcc-domain/squad-proposal').SquadLaunchPreview & { previewToken: string }>;
  runReviewedScheduledTeamNow: (scheduleId: string, previewToken: string, windowId: number) => Promise<import('@zana-ai/zcc-domain/product').ScheduledTask>;
  squadProposals: any;
  executionStore: any;
  exitedSessionStats: any;
  extProcessHost: any;
  favoriteAgentKeys: any;
  feedNoiseClassifier: any;
  feedService: any;
  feedStore: any;
  feedSummary: any;
  followups: any;
  getTeamLaunch: any;
  goals: any;
  handleLoudInboxEntry: any;
  heartbeat: any;
  hostCommandRelay: any;
  inboxStore: any;
  inboxReadStore: any;
  inboxActionRegistry: any;
  planCorrection: any;
  inboxSummary: any;
  memoCounters: () => Record<string, import('@zana-ai/zcc-llm').WorkloadMemoCounters>;
  invalidateLlmReuse: () => void;
  admitPtyDispatch: any;
  isTeamWorkerRestore: any;
  keepAwake: any;
  launchAuthorizedTerminal: any;
  launchAutonomousTeam: any;
  launchTeam: any;
  libraryStore: any;
  localProjects: () => import('@zana-ai/zcc-domain/product').Project[];
  llmService: any;
  logMainError: any;
  mainWindow: any;
  markRendererReady: any;
  menubar: any;
  menubarPopoverEnabled: any;
  openMenubarThread: any;
  mobileGateway: any;
  moduleRouter: any;
  offLoudInboxAppended: any;
  openProjectWindow: any;
  openNewWindow: (win: import('electron').BrowserWindow, projectId?: unknown, uiMode?: unknown) => boolean;
  leaveProjectWindow: (win: import('electron').BrowserWindow, destination: unknown) => Promise<boolean>;
  overseerAudit: any;
  apiErrorResume: any;
  packAndInstallLocal: any;
  pendingWhatsNew: any;
  permissionBroker: any;
  personas: any;
  personaTeamRegistry: any;
  projectPathToOptions: any;
  promptRegistry: any;
  ptys: any;
  quickPrompts: any;
  readLiveSessionStats: any;
  /** Re-colour every window's Windows caption buttons for the current theme. */
  refreshTitleBarOverlays: () => void;
  refreshWorkspaceVibrancy: () => void;
  registerExtensionProject: any;
  reportTeamTask: any;
  resolveTheme: any;
  resolveWorktreeForRequest: any;
  resolvedAppVersion: any;
  restoreCapabilities: any;
  getAuthoritativeProjectSettings: (projectId: string) => Promise<{ permissionMode?: string; codexSandbox?: string; codexApproval?: string; launchApproval?: 'review' | 'direct' }>;
  resolveFrameworkPersona: (frameworkIds: string[], includeInitialPrompt: boolean) => any;
  isWithinTrustedWorkspace: (realPath: string) => boolean;
  finishedRetention: Pick<ReturnType<typeof import('../cli-finished-retention.js').createFinishedRetention>, 'trimAll' | 'preview'>;
  restoreSquadWorktreeFollowUpClaim: any;
  restorePrincipal: any;
  runDiskSync: any;
  productServerCredential: () => string;
  runtimeSupervisor: any;
  safeHandle: SafeHandle;
  safeHandleFromWindow: SafeHandleFromWindow;
  safeSend: any;
  sanitizeRendererTerminalRequest: any;
  savedStore: any;
  scheduleGroups: any;
  scheduler: any;
  setActiveProjectSkillsWatcher: any;
  showMainWindow: any;
  sendToMainWindow(channel: string, ...args: unknown[]): Promise<boolean>;
  ensureMainWindowReady: any;
  skillBundles: any;
  squadExecutionService: any;
  squadWorktreeAction: any;
  retirePlanHandoff: (projectId: string, executionId: string) => Promise<void>;
  sshHostProviderRegistry: any;
  stampFeedEvent: any;
  startTeamJobFromUi: any;
  stopAutonomousRun: any;
  suggestionsStore: any;
  syncCompanionMenu: any;
  teams: any;
  teamLifecycle: any;
  squadMemberStatus: (threadId: string) => SquadMemberStatus | undefined;
  squadWorkerRestarter: any;
  /** Starts a new session for a Squad worker whose session is over (`respawn(recordId, slotId)`). */
  squadWorkerRespawner: any;
  templates: any;
  terminateSession: any;
  tray: any;
  updater: any;
  usageService: any;
  voiceService: any;
  windows: any;
  worktreeBySession: any;
  worktreeInUse: any;
}

export let ctx = {} as IpcCtx;

export function bindIpcCtx(next: IpcCtx): void {
  ctx = next;
}
