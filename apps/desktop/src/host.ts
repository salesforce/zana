import { launchFailure } from './launch-pre-spawn.js';
import { waitForSessionExit } from './session-exit-wait.js';
import { MAX_MAIN_CEILING_MS } from '@zana-ai/zcc-domain/native-tool-policy-budget';
import { createInboxNotifications } from './native/inbox-notifications.js';
import { startAgentSoundEvents } from './native/agent-sound-events.js';
import { AgentSounds } from './native/agent-sounds.js';
import { AgentSoundFiles } from './native/agent-sound-files.js';
import { registerAgentSoundIpc } from './native/agent-sound-ipc.js';
import { createThreadPeerRuntime } from './runtime/thread-peer-runtime.js';
import { createQuitGuard, readQuitThreadCount } from './runtime/quit-guard.js';
import { olderKeptSameConversation } from '@zana-ai/zcc-host-daemon/remembered-sessions';
import { createHostCliDiscovery } from './runtime/cli-discovery.js';
import { ProjectCatalogs } from './runtime/project-catalogs.js';
import { runtimeLibraryAgentApi } from './runtime/library-agent-api.js';
import { createSnapshotNotifications } from './runtime/snapshot-notifications.js';
import {
  createNativeToolPolicyHook,
  firstToolPolicyDecider,
  inventoryDemandsVeto,
  productRouteToolPolicyDecider,
  productRouteToolPolicyInventory,
  supervisorToolPolicyDecider,
  warnNativeToolPolicy
} from './runtime/native-tool-policy.js';
import { createNativeToolSettledHook, createToolStartTracker } from '@zana-ai/zcc-server/plugins/native-tool-settled-hook';
import {
  createMainDispatchAdmission,
  dispatchEntryForPrincipal,
  dispatchOriginForPrincipal,
  productRouteDispatchAdmissionDecider
} from './runtime/dispatch-admission.js';
import { createPtySessionInstructionsResolver, productRoutePtySessionInstructions } from './runtime/pty-session-instructions.js';
import { createPtySessionTools, productRoutePtySessionToolCall, productRoutePtySessionTools } from './runtime/pty-session-tools.js';
import { createPtyLifecycleEmitter, productRoutePtyLifecycleSink } from './runtime/pty-lifecycle-events.js';
import { localMetadataProjects, localProjectPathOptions } from '@zana-ai/zcc-server/services/projects/project-metadata';
import { invokeSharedProduct } from './ipc/shared-product-registry.js';
import {
  createAdmittedTerminalReply,
  createNativeToolPolicyRequiredResolver,
  createToolWindowResolver,
  mainSpawnBindings,
  providerNativeToolPolicyRequired,
  recordAllowedToolStart,
  releaseRefusedSquadStart,
  replyJobTeamPty,
  resolveLaunchPluginInstructions,
  supervisedChannel,
  supervisedOrDevRoute,
  devProductRoute,
  prefixedWarn
} from './runtime/host-plugin-gates.js';
import { createInteractionResponder } from './interaction-proof.js';
import {
  createAgentStateProbe,
  createTerminalPromptOps,
  requestRegisteredSubmitApproval,
  setSubmitApprovalHandler,
  withInputState
} from './runtime/cli-agent-prompt-ops.js';
import { registerInteractionResponseIpc } from './ipc/interaction-response.js';
import { registerTerminalAttachmentIpc } from './ipc/terminal-attachments.js';
import { cliHostProblem, teamHostProblem } from './ipc/cli-host-guard.js';
import { SHARED_PRODUCT_EVENTS } from '@zana-ai/zcc-contracts/shared-product';
import { registerConnectIpc } from './ipc/connect.js';
import { registerGoogleCalendarBroker } from './window/google-calendar-broker.js';
import { SharedClient, allowsSharedNavigation } from './window/shared-client.js';
import { createHistoryProviders, invalidateHarnessModelCatalog } from '@zana-ai/zcc-host-daemon/harness/registry';
import { RendererReadiness } from './window/renderer-readiness.js';
import { installAppPermissions } from './window/app-permissions.js';
import { fullscreenMenuItem, windowMenuTail } from './window/window-menu.js';
import { runStartupDependencyDoctor } from './startup-dependency-doctor.js';
/**
 * Compatibility IPC host. Window/tray/updater/preload live alongside this file
 * in `apps/desktop`; Electron-free helpers live in workspace packages and
 * `apps/server`. electron-vite loads this module through `apps/desktop/src/main.ts`.
 * This remains the `createWindow` / PTY / inbox authority until those handlers
 * move behind the runtime supervisor. Do not re-add re-export shims for
 * relocated modules — import the package or `apps/desktop` path instead.
 */
import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  screen,
  Menu,
  nativeImage,
  powerMonitor,
  powerSaveBlocker,
  session,
  nativeTheme,
  systemPreferences,
  clipboard,
  type MessageBoxOptions
} from 'electron';
import { join, isAbsolute, resolve, sep, basename, relative, dirname } from 'node:path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { resolveAllLaunch, launchOptionsSchema, type LaunchOptions, type SquadLaunchLocation } from '@zana-ai/zcc-domain/launch-options';
import { squadLaunchPreviewSchema, type SquadLaunchPreview } from '@zana-ai/zcc-domain/squad-proposal';
import { createProjectSettingsStore } from '@zana-ai/zcc-server/project-settings-store';
import { NamedCheckScopeSchema, NamedChecksSchema, type NamedCheckScope, type NamedCheck } from '@zana-ai/zcc-contracts/project-settings';
import { createNamedCheckRunner } from '@zana-ai/zcc-server/services/execution/check-runner';
import { confineSource, readConfinedSource, sourceScope } from './squad-proposals/sources.js';
import { existsSync, realpathSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { watchRendererRecovery } from './window/renderer-recovery.js';
import { isTrustedRendererUrl, productServerUrl, rendererUrl, setProductionRendererOrigin } from './window/renderer-url.js';
import { refreshRemoteStartPathHosts, stampedProjectRemote } from './remote-workspace.js';
import { resolveIconPath } from './resolve-icon-path.js';
import { createProductRouteSquadRuntime, startRuntimeSupervisor, type RuntimeSupervisor } from './runtime/runtime-supervisor.js';
import { createAgentStatusReseeder } from './agent-status-reseed.js';
import { createRuntimeRecovery } from './runtime/runtime-recovery.js';
import { createTeamProductOps } from './team-product-ops.js';
import { judgeInferredPlan } from './plan-correction/findings.js';
import { boundRecoveryMonitor, CliCommandReviews, cliReviewTarget, commandReviewMessage } from './squad-command-review.js';
import { jobCoordinatorPrompt, rosterWithTiers, type RosterEntry } from './team-coordinator-prompt.js';
import {
  createDesktopNativeRecovery, gateInvalidProvidedPlan, recoverSquadStateAtBoot, runSpawnLifecycle, slotRecoveryLaunch,
  sweepUnretainedSquadWorktrees, teamAdmissionRequirements, teamJobFailureResponse, withProposalLaunch, findProposalExecution, type ProposalLaunchDeps,
  withRenewedSources, scopedSourceRenewal, splitProposedGoalSources,
  allWorkersUnresolvedReasons, unknownPersonaMessage, UnknownPersonaError, admissionSlotRouteFacts
} from './team-launch-support.js';
import { warnUnknownPersonaModels } from './persona-model-check.js';
import { modernRecoverySnapshot } from './team-native-recovery.js';
import { openExecutionStorage } from './execution-storage.js';
import { createPlanCorrectionHandoff, createPlanCorrectionHost } from './plan-correction/host.js';
import {
  cleanupOrchestratorOnExit, createFollowUpClaims, createModernNativeRecoveryCapture, createNativeRecoveryCapture, createPlanHandoffRetirement,
  teardownTerminalExecutionOnExit
} from './squad-session-lifecycle.js';
import { createSquadWorktreeRuntime, trustedSquadWorktreeRoot, isWithinSquadWorktreeBase, SQUAD_WORKTREE_ACTION } from './squad-worktree-runtime.js';
import { createTriggeredSquadLauncher, goalSquadTrigger, scheduledSquadTrigger } from './triggered-squad.js';
import { MAX_HANDOFF_FILE_BYTES, TeamPlanHandoff, authoredPlanRelPath, correctedPlanRelPath, correctionProseRelPath, createPlanTraceSink, createStallNotice, observeOrchestratorEdge, planHandoffDiagnostics, warnLog, cleanupHandoffFiles, handoffPromptPath, readAuthoredPlan, writeSourceMirror } from './team-plan-handoff.js';
import { PlanCorrectionService } from './plan-correction/service.js';
import { planCorrectionSubmitter } from './plan-correction/wiring.js';
import { onOrchestratorIdle } from './coordinator-idle.js';
import { finalSessionStats } from './session-stats-cache.js';
import { applyPluginAgentCapabilities } from '@zana-ai/zcc-server/services/extensions/plugin-agent-sync';
import { runtimeHostAvailable, setRuntimeHostSupervisor } from '@zana-ai/zcc-host-daemon/harness/execution-environment';
import { IPC, resolveDeepLinkChannel, type PluginViewTarget, type ThreadViewTarget } from '@zana-ai/zcc-desktop-contract';
import { createDeepLinkHost, registerDeepLinkIpc, registerDeepLinkScheme, wantsSingleInstanceLock } from './deep-link-host.js';
import { signUiSend } from '@zana-ai/zcc-server/http/ui-send-proof';
import { peerDeliverConfirmation } from '@zana-ai/zcc-contracts/peer-deliver-confirmation';
import { registerThreadSettingsIpc, showFullAccessDialog } from './ipc/thread-settings.js';
import { MenubarThreadOpenResultSchema, MenubarThreadsListResultSchema, SQUAD_START_REFUSED_PREFIX, type SquadMemberStatus } from '@zana-ai/zcc-contracts/runtime';
import { createDesktopBrowserViewManager } from './desktop-browser-view.js';
import { registerDesktopBrowserIpc } from './desktop-browser-main-ipc.js';
import {
  DESKTOP_BROWSER_DEFAULT_KEYBINDINGS,
  resolveDesktopBrowserAppCommand
} from './desktop-browser-shortcuts.js';
import { createDesktopBrowserAutomationHost } from './desktop-browser-automation.js';
import { createDesktopBrowserBroker } from './desktop-browser-broker.js';
import { createDesktopBrowserBrokerClient } from './desktop-browser-broker-client.js';
import { createBrowserImportService } from './browser-import/browser-import.js';
import { setBrowserAutomationHost } from '@zana-ai/zcc-server/services/threads/browser-automation';
import { setDesktopBrowserBroker } from '@zana-ai/zcc-server/services/threads/desktop-browser-broker-registry';
import { registerIpcFamilies } from './ipc/register.js';
import type { IpcCtx } from './ipc/ctx.js';
import { sanitizeExtraArgs } from '@zana-ai/zcc-domain/launch-sanitize';
import { teamRunNamerInput } from './team-run-title.js';
import { MANAGED_WORKTREE_DIR_NAME, PERSONAL_WORKSPACE_DIR_NAME, type MenubarThreadAgent } from '@zana-ai/zcc-domain';
import { providerCapabilities, harnessFamilyOf, harnessFamilyForThreadProviderId, resolveThreadProviderDefault, isClaudeProfile, isCodexProfile, isOpenCodeProfile, seedPromptArgs } from '@zana-ai/zcc-domain/launch-provider';
import { canonicalThreadProviderId, getThreadProvider, personaEffortForProvider } from '@zana-ai/zcc-server/services/threads/thread-provider-catalog';
import { EXTENSION_PROJECT_CATEGORY, store, scratchWorkspaceRoot, worktreeRoot, worktreeTargetDir } from '@zana-ai/zcc-server/services/projects/store';
import { assertGitInstallAllowed, createLocalPolicyRefusal } from './extensions/git-install-gate.js';
import { electronZccDataDir } from '@zana-ai/zcc-server/electron-data-dir';
import { resolveModernMcpAllowlist } from '@zana-ai/zcc-server/services/threads/persona-mcp-allowlist';
import { narrowAutomatedSkillIds, providerSkillAllowlist, resolvePersonaSkillSelection } from '@zana-ai/zcc-server/services/threads/persona-skill-selection';
import { resolveSkillSettings } from '@zana-ai/zcc-host-daemon/skill-allowlist-settings';
import type { SkillSettings } from '@zana-ai/zcc-host-daemon/harness/registration';
import { createFinishedRetention, FINISHED_RETENTION_SWEEP_MS } from './cli-finished-retention.js';
import { effectiveRoles, effectiveSkills, isCliFriendlyMode, isOrchestratorSlotId, TEAM_PLAN_TEXT_MAX_CHARS } from '@zana-ai/zcc-domain/product';
import { PtyManager } from '@zana-ai/zcc-host-daemon/pty';
import { AgentLivenessCache } from '@zana-ai/zcc-host-daemon/harness/agent-liveness';
import { resolveMaxLiveSessions } from '@zana-ai/zcc-host-daemon/capacity';
import { projectIdentityDigest, projectsForStoreRevision, revalidateLaunchCommit as revalidateCommonLaunchCommit } from '@zana-ai/zcc-server/services/launch/commit-revalidation';
import { LaunchAuthorizationService } from '@zana-ai/zcc-server/services/launch/authorization';
import { createLaunchCoordinator, LaunchSpawnError } from '@zana-ai/zcc-server/services/launch/coordinator';
import { createLaunchLedgerStore } from '@zana-ai/zcc-server/services/launch/ledger-store';
import { collectTeamAdmissionInventory, evaluateTeamAdmission, finalizeLaunchPreflight, preflightLaunch, summarizePlanTierFit } from '@zana-ai/zcc-server/services/launch/preflight';
import { planNormalizationNote, resolveSquadPlan } from './team-trigger-semantics.js';
import { renderCanonicalPlan } from '@zana-ai/zcc-server/services/execution/portable-plan-render';
import type { PortablePlanWorkUnitInput } from '@zana-ai/zcc-server/services/execution/portable-plan';
import { coldStartCanceled, createDeferredSeatHooks, createDeferredSeatRegistry, createSeatApprovals, createSeatRecycler, createSeatStarter, createWorkerRespawner, workerRespawnUnsupported, deferredSeatsOf, freshContextSeatsOf, lateSeatApprovalProblem, lifecycleRecycleOps, preissuedDeadlineMatches, respawnApproval, respawnLaunchShape, seatApprovalId, seatApprovalWindow, seatBindExtras, seatLaunchMode, seatLaunchProblem, seatRecovery, seatRosterEntry } from './on-demand-seat.js';
import { createSquadSourceSnapshotter, launchSquad, type SquadLaunchDeps, type SquadSourceProvider } from './squad-launch-core.js';
import { launchDigest } from '@zana-ai/zcc-server/services/launch/digest';
import { preflightTerminalExecution } from '@zana-ai/zcc-server/services/launch/execution-routing';
import { launchExecutionScope, usesCliRemoteToolProxy } from './cli-remote-tool-proxy.js';
import { SQUAD_SEAT_MARKER, seatDenyForCall, squadSeatRefusal } from './squad-seat-launch.js';
import { createRestoreCapabilityStore, type RestoreCapability } from '@zana-ai/zcc-server/services/launch/restore-capability-store';
import { createTeamLifecycleIntegration, createTeamLifecycleStore, type TeamLifecycleRecord, type TeamModernWorkerObservation } from '@zana-ai/zcc-server/services/launch/team-lifecycle-store';
import { createRemoteReapLedger, remoteReapOrphans, type RemoteReapEntry } from '@zana-ai/zcc-server/services/launch/remote-reap-ledger';
import { boundReason, SLOT_REASON_MAX, isTerminalExecutionState, createExecutionStore, isUserOwnedSquadWorktree, recordedLevelPolicy, WORK_CLAIM_LEASE_MS, type ExecutionRecord, type SquadWorktreeRecord } from '@zana-ai/zcc-server/services/execution/store';
import { executionBoardProjection, projectExecutionProjection } from '@zana-ai/zcc-server/services/execution/projection';
import { resolveExecutionMessageArgs } from '@zana-ai/zcc-server/services/execution/message-compat';
import { squadConcurrentCap, withSquadLimits } from '@zana-ai/zcc-server/services/execution/squad-limits-policy';
import { KeyedColdStartSemaphore, SquadExecutionService, type ExecutionRequestV1, type SquadDeliveryContext } from '@zana-ai/zcc-server/services/execution/service';
import type { ExecutionWorkUnitInput, ResolvedModelSnapshotV1 } from '@zana-ai/zcc-server/services/execution/store';
import { verifyHarnesses } from '@zana-ai/zcc-host-daemon/harness/harness-verify';
import { IdleGatedInjector, suppressesInteractiveBlocked } from '@zana-ai/zcc-server/services/execution/idle-gated-injector';
import { createExecutionArtifactStore } from '@zana-ai/zcc-server/services/execution/artifact-store';
import { createExecutionSourceRegistry, ExecutionSourceError, type ExecutionSourcePathDescriptor } from '@zana-ai/zcc-server/services/execution/source-registry';
import { resolveSourcePolicy, sourceRefusal, type SourcePolicy } from '@zana-ai/zcc-server/services/execution/source-policy';
import { createExecutionHandoffStore } from '@zana-ai/zcc-server/services/execution/handoff-store';
import { createResumeGrantStore } from '@zana-ai/zcc-server/services/execution/resume-grant-store';
import { createResumeTokenStore } from '@zana-ai/zcc-server/services/execution/resume-token-store';
import { createInboxActionRegistry } from './inbox-actions/registry.js';
import { createSquadWorkerRestarter } from './squad-worker-restart.js';
import { restartSquadWorkerForOwner } from './squad-worker-card-restart.js';
import { lifecycleClaimOps } from './terminal-restore-launch.js';
import { createSquadWorktreeTerminalRetrier, squadWorktreeHasActiveFollowUp, withSquadWorktreeLifecycleLock, type SquadWorktreeTerminalOutcome } from './squad-worktree-lifecycle.js';
import { recoverCoordinator } from './squad-monitor.js';
import { preflightWorkflowProfile } from '@zana-ai/zcc-server/services/agents/squad-bundle';
import { expandTeamSlots } from '@zana-ai/zcc-server/services/agents/team-slot-expansion';
import { bindLaunchPrincipal, type LaunchAuthorizationBinding, type LaunchPrincipal, type LaunchPrincipalRef } from '@zana-ai/zcc-server/services/launch/types';
import type { TerminalLaunchOptions } from '@zana-ai/zcc-server/services/launch/terminal-launcher';
import * as testTap from './test-tap.js';
import { teamCloseUnverifiableFault, testFaultActive, testNoTurnWarnWindowMs, testVisibilityWindowMs, workerSpawnFaultFor } from './test-faults.js';
import { AgentStatusTracker } from '@zana-ai/zcc-server/services/agents/agent-status';
import { OutputActivityMonitor } from '@zana-ai/zcc-host-daemon/output-activity';
import { ScreenScanBlockedDetector } from '@zana-ai/zcc-server/services/agents/screen-scan-blocked-detector';
import { HARNESS_REGISTRATIONS, providerFor, registrationFor, harnessAdapterDescriptorsFromVerify, refreshDynamicHarnessCatalogs } from '@zana-ai/zcc-host-daemon/harness/registry';
import { engineModelSources, liveScopedProviderFor, memoizedLiveScopedProviderFor, resolveSlotModel, threadSlotModels } from './team-model-routing.js';
import { withInstalledEngine } from '@zana-ai/zcc-host-daemon/harness/launch-provider';
import { resolveRoutingEnforcement, routingPolicyOf } from './team-routing-enforcement.js';
import { extraArgsPinSession } from '@zana-ai/zcc-spawn-plan';
import { authorizeExternalResume, checkResumeAtSpawn, isExternalResumePrincipal } from './resume-session-validation.js';
import { createExecutionConsentStore } from '@zana-ai/zcc-host-daemon/harness/execution-consent-store';
import { createExecutionConsentManagement } from '@zana-ai/zcc-host-daemon/harness/execution-consent-management';
import { ExecutionConsentService } from '@zana-ai/zcc-host-daemon/harness/execution-consent';
import { runHarnessRoutingMigration } from '@zana-ai/zcc-server/services/harness-routing/migrator';
import { reconcileOpenCodeStartupRouting, selectOpenCodeProbeCwd } from '@zana-ai/zcc-server/services/harness-routing/opencode-startup-reconciler';
import { MigrationRepairRequiredError } from '@zana-ai/zcc-server/services/harness-routing/journal';
import { markStartup } from './startup-marks.js';
import { runStartupGate, type StartupState } from './startup-gate.js';
import { DEFAULT_RENDERER_ZOOM_FACTOR, bindWheelZoom, zoomMenuItems } from './window/window-zoom.js';
import { resolveLaunchSelection } from '@zana-ai/zcc-host-daemon/harness/launch-selection';
import { resolveEffectiveHarnessDefault } from '@zana-ai/zcc-host-daemon/harness/effective-default';
import { applyUnattendedScheduledLaunch, profilePostureOf, squadRequestsFull } from '@zana-ai/zcc-host-daemon/harness/unattended-launch';
import {
  adapterBindsInitialTask,
  initialTaskDeliveryState,
  stdinOpeningPrompt
} from '@zana-ai/zcc-host-daemon/harness/initial-task';
import { resolveExecutionState, resolveRoleTarget, type AuthorizedModelTarget } from '@zana-ai/zcc-host-daemon/harness/target-resolution';
import { compareCommitExecution } from './launch-execution-commit.js';
import { listClaudeSessions } from '@zana-ai/zcc-server/services/projects/claude';
import { ConversationHistoryService } from '@zana-ai/zcc-host-daemon/conversation-history';
import { listDir, readFile as fsReadFile, writeFile as fsWriteFile, walkFiles, searchFiles, readDataUrl, createFile as fsCreateFile, createDir as fsCreateDir, renamePath as fsRename, deletePath as fsDelete, resolveDoc as fsResolveDoc, confine } from '@zana-ai/zcc-server/services/projects/fs';
import {
  remoteRoot as fsRemoteRoot,
  listDirRemote as fsListDirRemote,
  readFileRemote as fsReadFileRemote,
  writeFileRemote as fsWriteFileRemote,
  createFileRemote as fsCreateFileRemote,
  createDirRemote as fsCreateDirRemote,
  renameRemote as fsRenameRemote,
  deleteRemote as fsDeleteRemote,
  execRemote as fsExecRemote,
  globRemote as fsGlobRemote,
  grepRemote as fsGrepRemote,
  resolveAndExecRemote,
  resolveAndReadRemote,
  resolveAndWriteRemote,
  resolveAndListRemote,
  resolveAndGlobRemote,
  resolveAndGrepRemote
} from '@zana-ai/zcc-host-daemon/remote-fs';
import { uploadToRemote as fsUploadToRemote, downloadFromRemote as fsDownloadFromRemote } from '@zana-ai/zcc-host-daemon/remote-transfer';
import { openIn } from './native/openers.js';
import {
  getGitStatus,
  showHead,
  discardChanges,
  listWorktrees,
  listBranches,
  gitCommonDir,
  removeWorktree,
  deleteBranch,
  commitAllWorktreeChanges,
  hasChangesBeyondZcc,
  mergeWorktree,
  sweepManagedWorktrees,
  withWorktreeLock,
  worktreeState,
  createWorktree,
  setWorktreePushProtection,
  sanitizeBranchSlug,
  isGitRepo,
  previewProjectCommit,
  commitProjectChanges,
  pushProjectBranch
} from '@zana-ai/zcc-server/services/projects/git';
import {
  createInboxStore,
  createInboxReadStore,
  defaultInboxFile,
  defaultInboxReadStateFile,
  type IInboxStore,
  type IInboxReadStore
} from '@zana-ai/zcc-server';
import {
  createSuggestionsStore,
  type ISuggestionsStore,
  type Suggestion
} from '@zana-ai/zcc-server';
import { runSuggestion } from '@zana-ai/zcc-server/services/suggestions/run-suggestion';
import { mapAskUserQuestion, type AskUserQuestionInput } from '@zana-ai/zcc-server/services/inbox/ask-user-question-schema';
import {
  agentLabel,
  createAgentRegistryStore,
  type IAgentRegistryStore
} from '@zana-ai/zcc-server';
import { createAgentMessageLog, type IAgentMessageLog } from '@zana-ai/zcc-server/services/agents/agent-message-log';
import { confirmLocalTmuxSessionGone, killLocalTmuxSession, listLocalTmuxSessionIds, reapOrphanTmuxSessions, prepareTmuxAvailability, verifyTmux } from '@zana-ai/zcc-host-daemon/tmux';
import { createAgentTerminalBudget } from './runtime/agent-terminal-budget.js';
import { workerRecoveryEvidence, type InspectWorkerLaunch } from '@zana-ai/zcc-server/services/launch/worker-recovery';
import { exportInboxPdf } from './native/inbox-pdf.js';
import { createSavedStore, type ISavedStore } from '@zana-ai/zcc-server';
import { ABOUT_CREDITS, REPORT_BUG_URL, isDurableCoordination, type SavedRecord, type SavedRecordInput } from '@zana-ai/zcc-domain/product';
import type { ExecutionBoardProjection, ExecutionBoardSnapshot, ExecutionSourceSnapshot, SquadTransport } from '@zana-ai/zcc-domain/product';
import { isRestfulAgentState, decayUnreliableAgentState, validateSquadExecutionTarget } from '@zana-ai/zcc-domain/product';
import type { TeamJobLaunchInput, TeamJobLaunchResponse } from '@zana-ai/zcc-domain/product';
import { parseLaunchSection } from '@zana-ai/zcc-server/services/execution/portable-plan';
import type { ConversationHistorySnapshot } from '@zana-ai/zcc-domain/product';
import { TransportPins, pinTeamTransport, resolveTeamTransport, toPinned, type PinnedTransport } from './squad-transport-pin.js';
import type { CancelTeamLaunchResult, LaunchTeamResult, TeamLaunchAuthorizationInputSlot, TeamLaunchAuthorizationResult, TeamLaunchRequestInput, TeamFailedWorkerSlot, TeamLaunchedWorker } from '@zana-ai/zcc-domain/product';
import type { SubagentChild } from '@zana-ai/zcc-domain/product';
import type { FeedEvent, FeedEventInput, FeedDigestResult } from '@zana-ai/zcc-domain/product';
import type { LlmPromptEntry, LlmProviderId, LlmRunResult } from '@zana-ai/zcc-domain/product';
import type { QuickPrompt } from '@zana-ai/zcc-domain/product';
import type { InboxOrigin } from '@zana-ai/zcc-domain/product';
import { LibraryStore, type ILibraryStore } from '@zana-ai/zcc-server/services/library/library-store';
import { createBoundsStateController, restoreWindowState } from './window/bounds-state.js';
import {
  pluginViewKey,
  pluginViewRendererParams,
  pluginViewWindowGeometry,
  readPluginViewBounds,
  writePluginViewBounds
} from './window/plugin-view-windows.js';
import { createPluginViewHost } from './window/plugin-view-host.js';
import { bindPluginViewCloseLifecycle, createPluginViewCloseGuard, registerPluginViewCloseIpc } from './window/plugin-view-close.js';
import {
  cascadeThreadViewPosition,
  readThreadViewBounds,
  threadViewRendererParams,
  writeThreadViewBounds
} from './window/thread-view-windows.js';
import { createThreadViewHost } from './window/thread-view-host.js';
import { findUnscopedWindow, isUnscopedRegistration, leaveProjectWindow, newShellWindowStart } from './window/main-window-registry.js';
import { createWindowsTitleBarOverlays } from './window/titlebar-overlay.js';
import { resolveThemeSetting, windowThemeOptions } from './window/window-theme.js';
import { bindWorkspaceVibrancy, supportsMacosWorkspaceVibrancy } from './window/macos-workspace-vibrancy.js';
import { registerPluginViewIpc, registerThreadViewIpc } from './ipc/windows.js';
import { showApprovalSheet } from './window/approval-sheet.js';
import { startPeerUsePrompts } from './ipc/peer-use-prompts.js';
import { createAgentSubmitApproval } from './ipc/agent-submit-approval.js';
import { createPromptAudit } from './runtime/cli-agent-prompt-audit.js';
import { createPluginApprovalHandler } from './ipc/plugin-approvals.js';
import { listPluginAppsFromProductServer } from './ipc/plugin-apps-loopback.js';
import { createLoopbackPluginCommands } from './control/plugin-commands-loopback.js';
import type { LibraryDoc, LibraryAddInput, LibraryScope } from '@zana-ai/zcc-domain/product';
import { startMcpServer, type McpServerHandle } from '@zana-ai/zcc-server/services/mcp/mcp-server';
import { MobileGatewayManager } from '@zana-ai/zcc-server/mobile/manager';
import { MobileConnectionStore } from '@zana-ai/zcc-server/mobile/connection';
import { MobileDeviceStore } from '@zana-ai/zcc-server/mobile/device-store';
import { readMcpPort, writeMcpPort } from '@zana-ai/zcc-server';
import { startControlPlane, type ControlPlaneHandle, type ControlPlaneDeps } from './control/control-plane.js';
import { controlCredentialForSession, verifySessionControlCredential } from '@zana-ai/zcc-host-daemon/control-credential';
import { ensureMcpConfigForProject, rebuildExtensionServers } from '@zana-ai/zcc-host-daemon/mcp-config';
import { redeployBundledSkills, syncExtensionSkills, removeSkillsForExtension } from '@zana-ai/zcc-server/services/skills/skill-installer';
import { listMcpServers, setMcpServerEnabled } from '@zana-ai/zcc-server/services/mcp/mcp';
import {
  listMcpServersAll,
  revealMcpServer,
  setMcpServerEnabledById
} from '@zana-ai/zcc-server/services/mcp/mcp-catalogue';
import { listPlugins, revealPlugin, setPluginEnabled } from '@zana-ai/zcc-server/services/extensions/plugins';
import { claudeProjectFilePath, readClaudeProjectSettings, writeClaudeProjectSettings } from '@zana-ai/zcc-server/services/projects/claude-settings';
import {
  listSkills,
  setSkillEnabled,
  setManyEnabled as setManySkillsEnabled,
  readHooks,
  revealSkillDir
} from '@zana-ai/zcc-server/services/skills/skills';
import { SkillBundlesStore } from '@zana-ai/zcc-server/services/skills/skill-bundles-store';
import { listCommands } from '@zana-ai/zcc-server/services/skills/commands';
import { ScheduleGroupsStore } from '@zana-ai/zcc-server/services/scheduler/schedule-groups-store';
import { watch as fsWatch, mkdirSync, type FSWatcher } from 'node:fs';
import { lstat, open as openFile, realpath, rm } from 'node:fs/promises';
import { canAuthorAndRegisterPlan, planAuthoringTransportOf, resolveLaunchApproval, type SquadPlanBinding, type SquadPlanFinding, type SquadProposalInput } from '@zana-ai/zcc-domain/squad-proposal';
import { buildPlanFindings, hardFindingCounts, planBindings } from '@zana-ai/zcc-server/services/launch/plan-findings';
import { createSquadProposalStore } from './squad-proposals/store.js';
import { createStagingStore, SQUAD_STAGING_DIR_NAME, SQUAD_STAGING_PARENT_DIR_NAME } from './squad-proposals/staging.js';
import { createSquadProposalService, SQUAD_LAUNCH_PROPOSAL_ACTION, SquadPreviewAdmissionError, SquadPreviewFixableError, type SquadProposalServiceDeps } from './squad-proposals/service.js';
import { createSquadProposalNotifier } from './squad-proposals/notifier.js';
import { goalMentionPaths } from './squad-proposals/sources.js';
import { parseSshConfig } from '@zana-ai/zcc-server/services/projects/ssh-config';
import {
  SshHostProviderRegistry,
  asSshHosts,
  asSshSyncResult,
  mergeSshHosts
} from './extensions/ssh-host-provider-registry.js';
import { augmentPath, ensureProcessPath } from '@zana-ai/zcc-host-daemon/env';
import { SchedulerManager } from '@zana-ai/zcc-server/services/scheduler/scheduler';
import { GoalManager } from '@zana-ai/zcc-server/services/goals/goal-manager';
import { FollowUpManager } from '@zana-ai/zcc-server/services/followups/followup-manager';
import { ProjectRecordStore } from '@zana-ai/zcc-server/services/projects/project-record-store';
import { listAllSchedules, saveSchedule, readSchedule, deleteSchedule } from '@zana-ai/zcc-server/services/scheduler/scheduler-store';
import { validateScheduleFile } from '@zana-ai/zcc-server/services/scheduler/schedule-validation';
import { slimRunQueryResult } from '@zana-ai/zcc-server/services/scheduler/schedule-run-schemas';
import { listAllGoals, saveGoal, deleteGoal, validateGoalFile } from '@zana-ai/zcc-server/services/goals/goal-store';
import { listAllFollowUps, saveFollowUp, deleteFollowUp, validateFollowUpFile } from '@zana-ai/zcc-server/services/followups/followup-store';
import { readClaudeLoops } from '@zana-ai/zcc-server/services/misc/claude-loops-store';
import { TrayController } from './tray.js';
import { MenubarController, isRepliable } from './menu.js';
import { CompanionController } from './companion.js';
import { createCompanionController, createCompanionHost, onVisibleParent } from './companion-host.js';
import { createUpdater, type Updater } from './updater.js';
import { getReleaseNotes } from './release-notes.js';
import { compareVersions } from '@zana-ai/zcc-extension-sdk';
import { createDoctor, hasMissingDeps, type Doctor } from '@zana-ai/zcc-server/services/projects/dependency-doctor';
import { TemplateStore } from '@zana-ai/zcc-server/services/library/template-store';
import { QuickPromptStore } from '@zana-ai/zcc-server/services/library/quick-prompt-store';
import { resolveRulesGuidance } from '@zana-ai/zcc-server/services/projects/rules-file';
import { mainClaudeBinary, mainClaudeBinaryGetter } from './main-claude-binary.js';
import { createDesktopCodexClient } from './llm-codex-client.js';
import { PromptRegistry, LlmService, WorkloadMemo, ClaudeCliProvider, CodexProvider, OpenAiProvider, GeminiProvider, resolveNamedTitle, runTabNamerOnce, redactTranscript, type LlmProvider } from '@zana-ai/zcc-llm';
import { VoiceService } from './native/voice/voice-service.js';
import { OpenAiVoiceProvider } from './native/voice/openai-provider.js';
import { getOpenAiKey, getGeminiKey } from './native/voice/secrets.js';
import { IdleTriageService } from '@zana-ai/zcc-server/services/followups/idle-triage';
import { HeldQuestionService, HELD_QUESTION_MAX_HOLD_MS } from '@zana-ai/zcc-server/services/inbox/held-questions';
import { CatchUpSummaryService } from '@zana-ai/zcc-server/services/followups/catch-up-summary';
import { AutoReportLinkerService } from '@zana-ai/zcc-server/services/inbox/auto-report-linker';
import { Overseer, type OverseerToolEvent } from '@zana-ai/zcc-server/services/followups/overseer';
import { OverseerAuditRing } from '@zana-ai/zcc-server/services/followups/overseer-audit';
import { ContentScreen, type ContentScreenEvent, buildWarningText } from './window/content-screen.js';
import { HeartbeatService } from '@zana-ai/zcc-server/services/followups/heartbeat';
import { apiErrorProducerLookup, createApiErrorDispatchCtx, createApiErrorResume } from './api-error-resume-wiring.js';
import { createWorkerApiErrorRecovery, routeApiErrorStop, workerApiErrorRecoveryEnabled } from './worker-api-error-recovery-wiring.js';
import { armOnBusyEdge, armQuietCheck, disarm, dispatchApiErrorStop, forgetSession as forgetApiErrorDispatch, touch as touchApiErrorDispatch, type DispatchCtx } from './api-error-dispatch.js';
import { createWrapUpClose } from './wrap-up-close-wiring.js';
import { LocalExtensionWatcher } from '@zana-ai/zcc-server/services/extensions/local-extension-watcher';
import { AutonomousRunSupervisor, AUTONOMOUS_DEFAULTS } from '@zana-ai/zcc-server/services/agents/autonomous-run-supervisor';
import { AutoCloseIdleService } from '@zana-ai/zcc-server/services/followups/auto-close-idle';
import { AgentMailDrainService } from '@zana-ai/zcc-server/services/agents/agent-mail-drain';
import { ExecutionDeliveryDrainService } from '@zana-ai/zcc-server/services/execution/execution-delivery-drain';
import { KeepAwakeService, KEEP_AWAKE_DEFAULT_GRACE_MS } from './native/keep-awake.js';
import { CloseSummaryService } from '@zana-ai/zcc-server/services/followups/close-summary';
import { InboxSummaryService } from '@zana-ai/zcc-server';
import { UsageService } from '@zana-ai/zcc-server/services/agents/usage-service';
import type { UsageSummary } from '@zana-ai/zcc-domain/telemetry-events';
import { FeedNoiseClassifier } from '@zana-ai/zcc-server/services/feed/feed-noise-classifier';
import { ProjectFeedStore } from './runtime/project-feed-store.js';
import { FeedService } from '@zana-ai/zcc-server/services/feed/feed-service';
import { FeedSummaryService } from '@zana-ai/zcc-server/services/feed/feed-summary';
import {
  transcriptPath,
  readSessionStats,
  type SessionStats
} from '@zana-ai/zcc-host-daemon/harness/claude/transcript-reader';
import { TranscriptSource } from '@zana-ai/zcc-server/services/misc/transcript-source';
import type { HarnessAuthKey, HarnessAuthStatusInfo } from '@zana-ai/zcc-domain/product';
import { getHarnessAuth, getHarnessAuthStatus, setHarnessAuth } from '@zana-ai/zcc-host-daemon/harness-auth';
import { microVmPlatformSupported } from '@zana-ai/zcc-host-daemon/harness/microvm-environment';
import { installedHarnessVersion, memoizeInstalledVersion } from '@zana-ai/zcc-host-daemon/harness/harness-verify';
import { verifyEditors } from '@zana-ai/zcc-server/services/projects/editor-verify';
import { PersonaStore, resolvePersonaLaunch } from '@zana-ai/zcc-server/services/agents/persona-store';
import { TeamStore } from '@zana-ai/zcc-server/services/agents/team-store';
import { buildSquadBundle, validateSquadBundle } from '@zana-ai/zcc-server/services/agents/squad-bundle';
import { PersonaTeamRegistry, TEAM_SLOT_MAX } from './extensions/persona-team-registry.js';
import { MainModuleHost } from './modules/registry.js';
import { loadExtensions } from './extensions/loader.js';
import { ExtensionProcessHost, type DiskExtensionSpec } from './extensions/process-host.js';
import { spawnUtilityChild } from './extensions/spawn-child.js';
import { ModuleRouter } from './extensions/module-router.js';
import { PermissionBroker, grantFromManifest } from './extensions/permission-broker.js';
import { ReviewerBroker } from './extensions/reviewer-broker.js';
import { ReviewerApprovalService } from '@zana-ai/zcc-server/services/extensions/reviewer-approval';
import { createBrokerCapabilities } from './extensions/broker-caps.js';
import { pushInboxOnBehalfOf } from './extensions/inbox-broker.js';
import { MicroVmPool } from '@zana-ai/zcc-host-daemon/microvm/pool';
import { StreamRelay } from './extensions/stream-relay.js';
import { HostCommandRelay } from './extensions/host-command-relay.js';
import {
  readConsentMap,
  effectivePermissions,
  grantConsent,
  revokeConsent,
  pruneConsentedPermission,
  type ConsentMap
} from './extensions/consent.js';
import {
  setExtensionEnabled,
  readRendererEntry,
  extensionDir,
  addExtensionPermission,
  removeExtensionPermission,
  getExtensionsDir,
  markLocal,
  clearLocal,
  getLocalRecord,
  findLocalRecordByCwd,
  markGit,
  clearGit,
  getGitRecord
} from './extensions/discovery.js';
import { isWithin } from '@zana-ai/zcc-path-confine';
import { isKeepableCapability, resolveLaunchPermissionIntent, resolveRequestFrameworkPersona, selectQuitMarks } from './open-at-quit.js';
import {
  seedBundledExtensions,
  installFromDir,
  installFromArchiveFile,
  installFromBundled,
  installFromGit,
  locateManifestDir,
  listBundledCatalog,
  uninstallExtension
} from '@zana-ai/zcc-server/services/extensions/extension-installer';
import {
  mintLocalId,
  workingDirFor,
  scaffoldLocalExtension,
  packLocalExtension,
  prepareShareDir,
  clampLocalKind,
  readWorkingDirId,
  isZccPluginWorkingDir
} from '@zana-ai/zcc-server/services/extensions/local-extension';
import {
  maybeCheckRemoteUpdates,
  listMarketplace,
  resolveMarketplaceRelease,
  applyRelease
} from '@zana-ai/zcc-server/services/extensions/extension-registry';
import { syncDiskExtensions } from './extensions/sync.js';
import type {
  AgentPresetView,
  ExtensionEntry,
  ExtensionInstallSource,
  ExtensionUpdateOutcome,
  MarketplaceEntry,
  CreateLocalExtensionRequest,
  CreateLocalExtensionResult,
  AdoptLocalExtensionGitRequest
} from '@zana-ai/zcc-domain/product';
import { MAIN_MODULES } from './modules/index.js';
import { homedir } from 'node:os';
import { resolveZccDataDir } from '@zana-ai/zcc-host-daemon/host-config';
import { createLocalHostIdResolver, createPersistedHostIdDeps } from './runtime/local-host-id.js';
import {
  AUTO_CLOSE_IDLE_DEFAULTS,
  HEARTBEAT_DEFAULTS,
  toPersonaSummary,
  toProjectSummary,
  toTeamSummary
} from '@zana-ai/zcc-domain/product';
import type {
  CreateTerminalRequest,
  SessionWorktree,
  Result,
  Project,
  CloneProjectResult,
  OpenTarget,
  OpenResult,
  SearchOptions,
  FsMutateResult,
  ProjectRemote,
  AppConfig,
  ProjectSettings,
  ClaudeProjectSettings,
  ClaudeProjectFileId,
  ClaudeSettingsResult,
  ClaudeSettingsScope,
  CodexProjectSettings,
  CodexSettingsResult,
  OpenCodeProjectSettings,
  OpenCodeSettingsResult,
  ScheduleCreateInput,
  ScheduleUpdateInput,
  ScheduleRunQuery,
  ScheduleRunQueryResult,
  ScheduleRunRef,
  ScheduleRetryResult,
  ScheduledTask,
  ScheduleGroup,
  ScheduleGroupInput,
  Goal,
  GoalCreateInput,
  GoalUpdateInput,
  GoalStatus,
  FollowUp,
  FollowUpCreateInput,
  FollowUpUpdateInput,
  FollowUpStatus,
  SkillBundleInput,
  SkillBundleApplyMode,
  InboxPdfExport,
  InboxSummaryResult,
  DetailedInboxSummaryResult,
  FeedNoiseResult,
  TerminalSession,
  AgentState,
  LaunchProfileId,
  IdleTriageResult,
  MenubarReplyResult,
  CatchUpSummaryResult,
  OverseerActivity,
  OverseerAuditEntry,
  Persona,
  PersonaInput,
  Team,
  TeamInput,
  SquadBundle,
  UpdateStatus,
  ReleaseNote,
  WhatsNewEvent,
  SetupStatus
} from '@zana-ai/zcc-domain/product';
import {
  readCodexProjectSettings,
  readOpenCodeProjectSettings,
  writeCodexProjectSettings,
  writeOpenCodeProjectSettings
} from '@zana-ai/zcc-server/services/misc/harness-settings';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Gate for the e2e test-observability tap (`test-tap.ts`). Default OFF — the tap
 * is armed via `testTap.enable()` at boot ONLY when this is set, and the `test:*`
 * IPC handlers / `window.__zccTest` bridge exist ONLY then. Matches the existing
 * `ZCC_*` env-flag convention; inert in production.
 */
const E2E_TAP_ENABLED = process.env.ZCC_E2E === '1' || process.env.ZCC_E2E === 'true';

// True for EVERY E2E app launch. The Playwright fixture always sets
// ZCC_E2E_HOME (launchApp), whereas E2E_TAP_ENABLED (ZCC_E2E) is only set when a
// spec opts into the event tap with `test.use({ e2e: true })`. Focus
// suppression must cover ALL E2E launches, so it keys off this signal — never
// set in production.
const E2E_LAUNCH = Boolean(process.env.ZCC_E2E_HOME);
/* v8 ignore next -- only read by built-Electron E2E fixture configuration */
/** Manual fixtures need a visible isolated Electron window; automated E2E stays hidden. */
const E2E_VISIBLE = process.env.ZCC_E2E_VISIBLE === '1';

// E2E-ONLY durable-execution timing overrides. The built-Electron reclaim spec
// needs the 90s claim lease (store) and 30s reconcile sweep compressed to
// seconds to prove the wall-clock backstop reclaims a stuck non-restful worker
// in bounded wall time. Honored ONLY under an E2E temp HOME (ZCC_E2E_HOME), so
// production timing is never env-tunable and defaults are byte-unchanged.
function e2eTimingOverrideMs(name: string): number | undefined {
  if (!E2E_LAUNCH) return undefined;
  const raw = process.env[name];
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

// E2E ONLY: become an accessory (menu-bar-only, no-Dock, NON-ACTIVATING) app at
// the earliest point in the main process — at module load, BEFORE
// app.whenReady() and before any window — so launching the test app never
// brings it to the macOS foreground and steals the developer's focus. The
// activation policy must be set this early: Electron activates a `regular` app
// on process launch, so setting it later (e.g. in claimDock during window
// creation) is too late. Playwright drives the renderer over CDP and never
// needs the app focused. Production (not an E2E launch) stays regular (see
// claimDock + the dock-icon guard).
if (E2E_LAUNCH && process.platform === 'darwin') {
  app.setActivationPolicy('accessory');
}

export function logMainInfo(context: string, message: string) {
  testTap.recordLog('info', context, message);
  console.info(`[main] ${context}: ${message}`);
}

export function logMainError(context: string, err: unknown) {
  const message = err instanceof Error ? err.stack || err.message : String(err);
  testTap.recordLog('error', context, message);
  console.error(`[main] ${context}: ${message}`);
}

/**
 * Resolve the stored tri-state `theme` to a concrete 'dark' | 'light' for
 * main-owned surfaces (tray, menubar popover, a new window's background) that
 * can't read the renderer's CSS cascade. 'system' follows the OS via electron `nativeTheme` (WARP-A2).
 */
function resolveTheme(): 'dark' | 'light' {
  return resolveThemeSetting(store.getConfig().theme, () => nativeTheme.shouldUseDarkColors);
}

/** Resolve `projectPath` (passed by the renderer) to listSkills options. */
function projectPathToOptions(projectPath?: string) {
  return localProjectPathOptions(store.listProjects(), localHostId(), projectPath);
}

function emitSkillsChangedDebounced() {
  if (skillChangeDebounce) clearTimeout(skillChangeDebounce);
  skillChangeDebounce = setTimeout(() => {
    skillChangeDebounce = null;
    safeSend(IPC.skills.onChanged);
    // Plugins and MCP share the same on-disk roots (~/.claude/plugins/ and
    // ~/.claude/settings.json) — fan out the same debounced tick to them
    // instead of installing duplicate watchers.
    void emitPluginsChanged();
    void emitMcpChanged();
  }, 250);
}

async function emitPluginsChanged() {
  try {
    const entries = await listPlugins();
    safeSend(IPC.plugins.onChanged, entries);
  } catch (err) {
    logMainError('emit plugins changed', err);
  }
}

/**
 * Re-discover runtime extensions and push the fresh list to the renderer.
 * Used after an enable/disable so the panel reflects the new state. Runs in
 * RE-DISCOVERY mode — it does NOT re-import or re-run setupAll. Instead it
 * stamps each main-bearing extension's `mainActive` from the host's currently-
 * live modules: a main module is relaunch-required to (re)activate (an ESM
 * import is URL-cached, so a re-import after teardown returns the same stale
 * instance). So a re-enabled-but-not-relaunched extension reads
 * `mainActive:false` and the renderer surfaces a relaunch hint rather than
 * mounting a panel whose `host.call()` would reject. Renderer-only extensions
 * reconcile fully live. Disable tears the main side down live in the handler.
 */
async function emitExtensionsChanged() {
  try {
    // Refresh the consent map FIRST so the GrantProvider + the re-discovered
    // `consented`/`needsConsent` stamping reflect any just-granted consent.
    consentMap = await readConsentMap();
    const { entries } = await loadExtensions({
      log: logMainError,
      activeMainIds: moduleRouter.liveModuleIds(),
      reservedIds: builtinIds
    });
    extensionEntries = entries;
    rebuildExtensionServers(extensionEntries);
    void syncExtensionSkills(extensionEntries, logMainError).then(() => safeSend(IPC.skills.onChanged));
    safeSend(IPC.extensions.onChanged, extensionEntries);
  } catch (err) {
    logMainError('emit extensions changed', err);
  }
}

/**
 * The HEAVY "disk changed" path: reconcile live disk-extension children against
 * what discovery now wants (a freshly installed / changed / removed / re-consented
 * extension). Shared by BOOT, the explicit "Reload" button (`extensions:rescan`),
 * and the `~/.zcc/extensions` file-watcher — one code path so the three can't
 * diverge. `emitExtensionsChanged` stays the LIGHT path (enable/disable/consent
 * re-stamp only, no spawn/teardown).
 *
 * Trust (rules #1/#2): every input here comes from trusted on-disk discovery
 * (which already validates id/containment), never from renderer data — the
 * rescan IPC carries no payload. Bounded (rule #5): only the small main-bearing
 * spec set is respawned; we never hash whole dirs on the main loop.
 */
let diskSyncChain: Promise<void> = Promise.resolve();

function runDiskSync(): Promise<void> {
  const run = diskSyncChain.then(runDiskSyncOnce, runDiskSyncOnce);
  diskSyncChain = run.catch(() => {});
  return run;
}

async function runDiskSyncOnce(): Promise<void> {
  try {
    // Refresh consent first so only CONSENTED exts yield a spawn spec (P3-D) and
    // the GrantProvider reflects any just-granted consent (mirrors the light path).
    consentMap = await readConsentMap();
    const result = await syncDiskExtensions(diskSpecsById, {
      loadBoot: () => loadExtensions({ log: logMainError, reservedIds: builtinIds }),
      loadReStamp: (live) =>
        loadExtensions({ log: logMainError, activeMainIds: live, reservedIds: builtinIds }),
      // DISK-ext ids only — NOT `moduleRouter.liveModuleIds()`, which unions in
      // trusted in-process built-ins. `syncDiskExtensions` tears down anything
      // live that isn't a desired DISK spec, so feeding it the built-ins would
      // tear them down on every boot/reload. The reconcile only owns disk children.
      liveModuleIds: () => extProcessHost.liveModuleIds(),
      spawn: (spec) => extProcessHost.spawn(spec),
      teardown: (id) => moduleRouter.teardown(id),
      log: logMainError
    });
    extensionEntries = result.entries;
    rebuildExtensionServers(extensionEntries);
    void syncExtensionSkills(extensionEntries, logMainError).then(() => safeSend(IPC.skills.onChanged));
    diskSpecsById.clear();
    for (const [id, spec] of result.diskSpecsById) diskSpecsById.set(id, spec);
    if (result.spawned.length || result.tornDown.length) {
      console.log(
        `[main] extension sync: spawned [${result.spawned.join(', ')}], torn down [${result.tornDown.join(', ')}]`
      );
    }
    safeSend(IPC.extensions.onChanged, extensionEntries);
  } catch (err) {
    logMainError('runDiskSync', err);
  }
}

async function emitMcpChanged() {
  try {
    const entries = await listMcpServersAll(localMetadataStore.listProjects());
    safeSend(IPC.mcp.onChanged, entries);
  } catch (err) {
    logMainError('emit mcp changed', err);
  }
}

function watchSkillsTarget(target: string): FSWatcher | null {
  if (!existsSync(target)) return null;
  try {
    return fsWatch(target, { persistent: false, recursive: true }, () =>
      emitSkillsChangedDebounced()
    );
  } catch {
    try {
      return fsWatch(target, { persistent: false }, () => emitSkillsChangedDebounced());
    } catch {
      // Watcher unsupported on this fs — panel still works without live updates.
      return null;
    }
  }
}

function startSkillsWatchers() {
  const home = homedir();
  const configHome = process.env.XDG_CONFIG_HOME?.trim() || join(home, '.config');
  const targets = [
    join(home, '.claude', 'skills'),
    join(home, '.claude', 'plugins'),
    join(home, '.claude', 'settings.json'),
    // ~/.claude.json is the canonical source for user-scope MCP servers;
    // without watching it, McpPanel goes stale after `claude mcp add`.
    join(home, '.claude.json'),
    join(configHome, 'opencode', 'skills')
  ];
  for (const target of targets) {
    const w = watchSkillsTarget(target);
    if (w) skillWatchers.push(w);
  }
}

function stopSkillsWatchers() {
  for (const w of skillWatchers) {
    try {
      w.close();
    } catch {
      /* ignore */
    }
  }
  skillWatchers.length = 0;
  stopActiveProjectSkillsWatcher();
  if (skillChangeDebounce) {
    clearTimeout(skillChangeDebounce);
    skillChangeDebounce = null;
  }
}

/**
 * Debounced disk-extension reconcile. An install/upgrade writes several files
 * into the watched dir, so a 400ms window (higher than skills' 250ms) coalesces
 * that burst into one `runDiskSync`. Self-fire is safe: the second tick finds no
 * spec/consent delta, so the idempotent diff respawns nothing new — a cheap
 * re-stamp. (Rule #5: bounded — one debounced reconcile per burst.)
 */
function syncExtensionsDebounced() {
  if (extensionsChangeDebounce) clearTimeout(extensionsChangeDebounce);
  extensionsChangeDebounce = setTimeout(() => {
    extensionsChangeDebounce = null;
    void runDiskSync().catch((err) => logMainError('extensions watcher sync', err));
  }, 400);
}

/**
 * Start the single `~/.zcc/extensions` watcher (Rule #3 — called ONCE from
 * bootstrap, not createWindow). Mirrors `watchSkillsTarget`: prefer a recursive
 * watch, fall back to a flat one, and degrade gracefully (the "Reload" button
 * still works) if the fs can't watch. No-op when the dir doesn't exist yet.
 */
function startExtensionsWatcher() {
  const target = getExtensionsDir();
  // Ensure the dir exists so the watcher arms on FIRST boot too: on a fresh
  // install ~/.zcc/extensions doesn't exist yet at bootstrap (seedBundled
  // creates it later, async), and `fsWatch` on a missing path throws — which
  // would silently leave hot-reload dead until an app restart. Creating it here
  // is idempotent and harmless (discovery already treats an empty dir as "none").
  try {
    mkdirSync(target, { recursive: true });
  } catch {
    // Can't create it (perms / odd fs) — fall through; if it still doesn't
    // exist the watch below no-ops and the manual Reload button covers us.
  }
  if (!existsSync(target)) return;
  try {
    extensionsWatcher = fsWatch(target, { persistent: false, recursive: true }, () =>
      syncExtensionsDebounced()
    );
  } catch {
    try {
      extensionsWatcher = fsWatch(target, { persistent: false }, () =>
        syncExtensionsDebounced()
      );
    } catch {
      extensionsWatcher = null; // unsupported fs — manual Reload still works
    }
  }
}

/** Release the extensions watcher + its debounce timer (Rule #3 shutdown). */
function stopExtensionsWatcher() {
  if (extensionsWatcher) {
    try {
      extensionsWatcher.close();
    } catch {
      /* ignore */
    }
    extensionsWatcher = null;
  }
  if (extensionsChangeDebounce) {
    clearTimeout(extensionsChangeDebounce);
    extensionsChangeDebounce = null;
  }
}

function stopActiveProjectSkillsWatcher() {
  for (const w of activeProjectSkillsWatchers) {
    try {
      w.close();
    } catch {
      /* ignore */
    }
  }
  activeProjectSkillsWatchers = [];
  activeProjectSkillsPath = null;
  activeProjectSkillsId = null;
}

/**
 * The per-project skill directories to watch, across every agent tool. Kept in
 * sync with the `SKILL_PROVIDERS` registry's project-scope roots — Claude's
 * `.claude/skills`, Cursor's `.cursor/rules`, and OpenCode's `.opencode/skills`.
 * Listed here (rather than imported from the providers) because a watcher only
 * needs the well-known relative dirs, not the discovery logic; if a new tool
 * adds a project root, add it here too so live updates light up.
 */
const PROJECT_SKILL_WATCH_DIRS: readonly string[][] = [
  ['.claude', 'skills'],
  ['.cursor', 'rules'],
  ['.opencode', 'skills']
];

/**
 * Re-point the per-project skills watchers at the currently active project.
 * Called from the `projects.touch` IPC handler so that switching projects
 * (or selecting one for the first time) lights up live updates for files
 * dropped into `<project>/.claude/skills/`, `<project>/.cursor/rules/`, or
 * `<project>/.opencode/skills/`.
 */
function setActiveProjectSkillsWatcher(
  projectPath: string | null,
  projectId: string | null
) {
  const local = localMetadataStore.listProjects().some(project => project.id === projectId && project.path === projectPath);
  if (!local) { stopActiveProjectSkillsWatcher(); return; }
  // Key on the project path/id (not the individual dirs) so switching to the
  // same project is a no-op even though we now arm multiple watchers.
  if (projectPath === activeProjectSkillsPath && projectId === activeProjectSkillsId) return;
  stopActiveProjectSkillsWatcher();
  if (!projectPath) return;
  for (const segments of PROJECT_SKILL_WATCH_DIRS) {
    const w = watchSkillsTarget(join(projectPath, ...segments));
    if (w) activeProjectSkillsWatchers.push(w);
  }
  activeProjectSkillsPath = projectPath;
  activeProjectSkillsId = projectId;
}

/**
 * Live app windows. Replaces the old single `win` so the app can open several
 * windows at once — the primary window and independent windows that can start
 * in the global shell or in a project. The optional
 * `projectId` is the project a window is locked to; `undefined` is the full,
 * unscoped shell. Entries are added in `createWindow` and removed on `closed`,
 * so the map only ever holds live, non-destroyed windows.
 *
 * `safeSend` fans every main→renderer push out across this set, so the ~30
 * existing broadcast call sites are unchanged — each window's renderer already
 * keys terminal/agent state by project and ignores sessions it isn't showing.
 *
 * Note this fan-out is deliberately UNFILTERED: a scoped window receives every
 * project's pushes and merely declines to display the irrelevant ones. Window
 * scope is a display lock, not an isolation boundary (see windowScope.ts). If a
 * real per-project isolation guarantee is ever required, filter here by the
 * target window's `projectId` for the project-bearing channels.
 *
 * A plugin view window (`view`) shows one plugin project tab. It also carries
 * the tab's `projectId`, so it is scoped like a project window.
 *
 * A thread view window (`threadView`) shows one thread and its side panel. A
 * thread may have no project, so it is never the unscoped main window either.
 */
// Activation can replace a window while a migration retry is in flight.
// Only a repair document or a pre-server file URL needs a second navigation.
const startupDocuments = new WeakSet<BrowserWindow>();
const windows = new Map<number, {
  win: BrowserWindow;
  projectId?: string;
  view?: PluginViewTarget;
  threadView?: ThreadViewTarget;
  secondary: boolean;
  refreshGlass?: () => void;
}>();
function refreshWorkspaceVibrancy(): void {
  for (const entry of windows.values()) entry.refreshGlass?.();
}
// Windows caption buttons (minimize / maximize / close) follow the effective
// theme: new windows take `current()`, open ones are re-coloured on a Theme
// setting change (ipc/config.ts) and on OS appearance changes (`bind()`).
const titleBarOverlays = createWindowsTitleBarOverlays({
  get platform() { return process.platform; },
  windows,
  repairing: () => startupState.mode === 'repair-required',
  theme: resolveTheme,
  // Lazy: host-loading unit tests mock electron without these.
  electron: () => ({ nativeTheme, systemPreferences }),
  logError: logMainError
});
let stopTitleBarOverlayTheme: (() => void) | null = null;
const boundsControllers = new Map<number, ReturnType<typeof createBoundsStateController>>();
const rendererReadiness = new RendererReadiness();

function markRendererReady(win: BrowserWindow): void {
  /* v8 ignore next -- registry wiring; isUnscopedRegistration is unit-tested */
  if (!isUnscopedRegistration(windows.get(win.id), win)) return;
  rendererReadiness.markReady(win.id);
}
/**
 * The unscoped "main" window, kept as a hint for the dock-reactivate and
 * tray "show window" paths (which want *a* window, preferring the full shell).
 * Always re-derived from `windows` when read, never trusted if destroyed.
 */
function mainWindow(): BrowserWindow | null {
  // Prefer an unscoped window; fall back to any live window.
  return unscopedWindow() ?? anyWindow();
}
/** The live unscoped (full-shell) window, or null if only scoped ones exist. */
function unscopedWindow(): BrowserWindow | null {
  /* v8 ignore next -- registry wiring; findUnscopedWindow is unit-tested */
  return findUnscopedWindow(windows.values());
}
/** Any live window, scoped or not. */
function anyWindow(): BrowserWindow | null {
  for (const { win } of windows.values()) {
    if (!win.isDestroyed()) return win;
  }
  return null;
}
const ptys = new PtyManager({ resolveHarnessAuth: getHarnessAuth });
const desktopBrowserViewManager = createDesktopBrowserViewManager({
  appCommands: {
    dispatchAppCommand({ command, hostWebContentsId }) {
      const browserWindow = BrowserWindow.getAllWindows().find(
        (candidate) => candidate.webContents.id === hostWebContentsId
      );
      if (browserWindow === undefined || browserWindow.isDestroyed()) return;
      browserWindow.webContents.send(IPC.browser.appCommand, command);
    },
    focusHostWebContents(hostWebContentsId) {
      const browserWindow = BrowserWindow.getAllWindows().find(
        (candidate) => candidate.webContents.id === hostWebContentsId
      );
      if (browserWindow !== undefined && !browserWindow.isDestroyed()) {
        browserWindow.webContents.focus();
      }
    },
    resolveAppCommand(input) {
      return resolveDesktopBrowserAppCommand({
        input,
        isMac: process.platform === 'darwin',
        keybindings: DESKTOP_BROWSER_DEFAULT_KEYBINDINGS
      });
    }
  }
});
const browserImportService = createBrowserImportService({
  context: { platform: process.platform, home: homedir() },
  log(message, details) {
    logMainError(`[desktop-browser] ${message}`, details ? JSON.stringify(details) : undefined);
  }
});
const desktopBrowserBroker = createDesktopBrowserBroker({
  manager: desktopBrowserViewManager,
  product: `Chrome/${process.versions.chrome}`,
  browserImport: browserImportService
});
desktopBrowserBroker.setHostId('local');
setDesktopBrowserBroker(desktopBrowserBroker);
const desktopBrowserBrokerClient = createDesktopBrowserBrokerClient({
  broker: desktopBrowserBroker,
  dataDir: electronZccDataDir(),
  getServerUrl: () => productServerUrl()
});
setBrowserAutomationHost(createDesktopBrowserAutomationHost(desktopBrowserBroker));
const conversationHistory = new ConversationHistoryService({
  projects: () => store.listProjects(),
  providers: createHistoryProviders({ home: app.getPath('home'), dataDir: electronZccDataDir() })
});
// One serialized durable ledger for every coordinator-owned terminal launch.
const launchLedger = createLaunchLedgerStore({
  filePath: join(app.getPath('userData'), 'launch-ledger.json')
});
const launchLedgerEntriesBySession = new Map<string, string>();
// Durable ledger of remote-agent reap recipes (Rule 1: main owns it, never the
// renderer). A remote CLI that ignores SIGHUP (OpenCode) outlives the local ssh
// proxy that a normal close kills; the pty layer SIGKILLs it by PID on close, but
// a QUIT/hard-crash can't complete that async ssh before the app dies. This
// ledger backstops that case — the next boot SIGKILLs any ledgered remote agent
// not recovered as a live re-attached session (see the boot orphan-reap below).
const remoteReapLedger = createRemoteReapLedger({
  filePath: join(app.getPath('userData'), 'remote-reap-ledger.json')
});
// In-memory mirror of what we've ledgered: dedupes the per-`sessionUpdated` write
// (that event fires often) and provides the recipe for the confirmed exit reap.
const remoteReapBySession = new Map<string, RemoteReapEntry>();
const teamLifecycle = createTeamLifecycleStore({
  filePath: join(app.getPath('userData'), 'team-lifecycle.json')
});
const executionStorage = openExecutionStorage({
  userDataDir: app.getPath('userData'),
  backendEnv: process.env.ZCC_EXECUTION_STORE,
  warn: (message) => console.warn(message)
});
const executionDatabase = executionStorage.database;
const executionStore = createExecutionStore({
  filePath: join(app.getPath('userData'), 'squad-executions.json'),
  database: executionDatabase,
  createInJson: executionStorage.createInJson,
  workClaimLeaseMs: e2eTimingOverrideMs('ZCC_WORK_CLAIM_LEASE_MS')
});
executionStorage.warnIfSqliteSuperseded();
// A cohort worker renews its claim lease from observed PTY output activity (see the
// `ptys.on('data')` hook below → `squadExecutionService.renewWorkerLease`). Throttle the
// renew attempts to a fraction of the lease so a live, streaming worker always refreshes
// well before expiry while a hot output stream isn't calling the store per byte. Scales
// with the (E2E-overridable) lease so the 2s test lease renews sub-second and the 90s
// production lease renews on a ~10s cadence.
const WORKER_LEASE_MS = e2eTimingOverrideMs('ZCC_WORK_CLAIM_LEASE_MS') ?? WORK_CLAIM_LEASE_MS;
const WORKER_LEASE_RENEW_THROTTLE_MS = Math.min(10_000, Math.max(250, Math.floor(WORKER_LEASE_MS / 4)));
/** How long a non-cohort-worker session's "skip renew" verdict is cached. A hot,
 * non-worker output stream short-circuits {@link maybeRenewWorkerLease} for this long
 * without a repeat `getSession` lookup; long enough to matter, short enough that a
 * session that later becomes a cohort worker is re-evaluated. */
const NON_WORKER_LEASE_CACHE_TTL_MS = 3_600_000;
/** Per-session next-allowed renew time (or a far-future sentinel for a non-worker session,
 * so a hot non-cohort stream short-circuits without a repeat `getSession` lookup). */
const workerLeaseRenewAt = new Map<string, number>();
const captureNativeRecoverySnapshot = createNativeRecoveryCapture({
  executionStore,
  nativeConversationIdFor: (session) => registrationFor(session.profile)?.nativeConversationId?.(session),
  logError: logMainError
});
function maybeRenewWorkerLease(sessionId: string): void {
  const nowMs = Date.now();
  const next = workerLeaseRenewAt.get(sessionId);
  if (next !== undefined && nowMs < next) return;
  const cohort = ptys.getSession(sessionId)?.cohort;
  if (!cohort?.executionId || cohort.role !== 'worker' || !cohort.slotId) {
    workerLeaseRenewAt.set(sessionId, nowMs + NON_WORKER_LEASE_CACHE_TTL_MS); // not a cohort worker — skip cheaply
    return;
  }
  workerLeaseRenewAt.set(sessionId, nowMs + WORKER_LEASE_RENEW_THROTTLE_MS);
  void squadExecutionService.renewWorkerLease(cohort.executionId, cohort.slotId, sessionId).catch((error) =>
    logMainError(`execution worker lease renew ${sessionId}`, error)
  );
}
const executionArtifacts = createExecutionArtifactStore({
  filePath: join(app.getPath('userData'), 'squad-execution-artifacts.json'),
  executionFilePath: join(app.getPath('userData'), 'squad-executions.json'),
  database: executionDatabase
});
const executionSources = createExecutionSourceRegistry({
  rootDir: join(app.getPath('userData'), 'squad-execution-sources')
});
const executionHandoffs = createExecutionHandoffStore({
  filePath: join(app.getPath('userData'), 'squad-execution-handoffs.json'),
  executionFilePath: join(app.getPath('userData'), 'squad-executions.json'),
  database: executionDatabase
});
const executionResumeGrants = createResumeGrantStore({
  filePath: join(app.getPath('userData'), 'squad-execution-resume-grants.json'),
  executionFilePath: join(app.getPath('userData'), 'squad-executions.json'),
  database: executionDatabase
});
const executionResumeTokens = createResumeTokenStore({
  filePath: join(app.getPath('home'), '.zcc', 'execution-resume.enc'),
  // E2E-only: a headless macOS runner has no Keychain session, so
  // safeStorage.isEncryptionAvailable() blocks the main thread forever and
  // wedges every durable launch. Store plaintext base64 under a throwaway HOME.
  insecure: Boolean(process.env.ZCC_E2E_HOME)
});
const restoreCapabilities = createRestoreCapabilityStore({
  filePath: join(app.getPath('userData'), 'restore-capabilities.json')
});
const mcpPortFile = join(app.getPath('userData'), app.isPackaged ? 'mcp-port.json' : 'mcp-port-dev.json');

function refreshRestoreCapability(session: TerminalSession): void {
  if (!session.restoreCapabilityId) return;
  const capability = restoreCapabilities.get(session.restoreCapabilityId);
  if (!capability) return;
  const registration = registrationFor(session.profile);
  const projection = registration?.restoreProjection?.({
    session,
    extraArgs: capability.request.extraArgs
  });
  const request: CreateTerminalRequest = {
    ...capability.request,
    title: session.title,
    profile: projection?.profile ?? session.profile,
    prompt: undefined,
    extraArgs: projection?.extraArgs ?? capability.request.extraArgs,
    resumeSessionId: projection?.resumeSessionId
  };
  restoreCapabilities.put({
    ...capability,
    request,
    sessionId: session.id,
    sessionProfile: session.profile,
    sessionTitle: session.title,
    remoteTmuxId: session.remoteTmuxId ?? capability.remoteTmuxId,
    exitedAt: session.status === 'exited' ? Date.now() : undefined
  });
}

const squadFollowUpClaims = createFollowUpClaims({ restoreCapabilities, listLiveSessionIds: listLocalTmuxSessionIds });

function isTeamWorkerRestore(request: CreateTerminalRequest): boolean {
  return request.cohort?.role === 'worker';
}

function restorePrincipal(capability: { id: string; request: CreateTerminalRequest }): LaunchPrincipalRef {
  return isTeamWorkerRestore(capability.request)
    ? { kind: 'team', id: `restore:${capability.id}` }
    : { kind: 'automation', id: `restore:${capability.id}` };
}

const squadWorkerRestarter = createSquadWorkerRestarter({
  getSession: (id) => ptys.getSession(id) ?? undefined,
  getProject: (projectId) => store.listProjects().find((project) => project.id === projectId),
  getExecution: (projectId, executionId) => executionStore.getInProject(projectId, executionId),
  resolveUserTarget: (projectId, selector) => squadWorktreeRuntime.resolveUserTarget(store.listProjects().find(project => project.id === projectId), selector),
  teamLaunchEnabled: () => store.getConfig().teamLaunchEnabled === true,
  restoreCapabilities,
  followUp: lifecycleClaimOps((capability) => squadFollowUpClaims.restoreClaim(capability)),
  restorePrincipal,
  isTeamWorkerRestore,
  launchAuthorizedTerminal,
  closeSession: async (id) => {
    ptys.closeExpected(id);
    await killLocalTmuxSession(id);
  },
  sessionGone: async (id) => !(await listLocalTmuxSessionIds()).includes(id),
  // The restarter refuses a session without a cohort, so a relaunched worker always has one.
  onRelaunched: (session) => { teamLaunchSessions.set(session.id, session.cohort!.cohortId); }
});

async function withPreparedNativeSession<T extends { profile: LaunchProfileId; resumeSessionId?: string; extraArgs?: string[] }>(
  req: T,
  cwd: string,
  config: AppConfig
): Promise<T> {
  // Resume profiles already pin the conversation (`--continue` / `--resume` with
  // no id). Minting a fresh Cursor chat here would replace that blunt restore.
  if (
    req.resumeSessionId ||
    extraArgsPinSession(req.extraArgs) ||
    providerFor(req.profile).baseArgsPinSession(req.profile)
  ) {
    return req;
  }
  try {
    const prepared = await registrationFor(req.profile)?.prepareNativeSession?.({
      config,
      cwd,
      profile: req.profile
    });
    if (!prepared?.id) return req;
    return { ...req, resumeSessionId: prepared.id };
  } catch {
    return req;
  }
}

const launchAuthorizationBySession = new Map<string, string>();
const launchPrincipals = new Map<string, LaunchPrincipal>();
/** Spawners for Squad seats that start on demand, keyed by lifecycle record; empty unless a team opts in. */
const deferredSeats = createDeferredSeatRegistry({
  log: (message, error) => logMainError(message, error),
  // No spawner for this run (the app restarted, or the run ended): fail the seat once, visibly, so its units are not re-offered forever.
  onOrphan: async (recordId, slotId) => {
    const current = await teamLifecycle.get(recordId);
    // A run that is already ending is finished by its own teardown, not by this message.
    if (current?.state !== 'active' || current.workers.find((worker) => worker.slotId === slotId)?.sessionId !== undefined) return;
    // The seat is failed and the engine then takes it out of rotation: its unit goes to another seat or to a person.
    const failed = await teamLifecycle.failDeferredSeat(recordId, slotId,
      'This seat could not start because the app restarted and lost track of it. Resume the run to start it.');
    if (failed) teamLifecycleIntegration.track(failed);
  }
});
const launchAuthorization = new LaunchAuthorizationService({
  resolvePrincipal: (id) => launchPrincipals.get(id)
});
/**
 * True when the ledger holds a resumable entry for this session. Mirrors the gate in
 * `terminals.restore`: a Squad worker seat is only ever relaunched by its run, so its entry is
 * never kept. Main decides this; the renderer's flag is only a request (Rule 1).
 */
function isKeepableSession(sessionId: string): boolean {
  // Same set the Done list shows (isRememberedCapability): a shell, a scheduled run or a background run has no
  // card to Dismiss, so keeping it would only eat the per-Project cap.
  return isKeepableCapability(restoreCapabilities.findSession(sessionId));
}

const finishedRetention = createFinishedRetention({
  list: () => restoreCapabilities.list(),
  remove: (id) => restoreCapabilities.remove(id),
  getConfig: () => store.getConfig(),
  isPending: (id) => restoreCapabilities.holdsOpenAtQuit(id)
});

/** Drops kept entries of a Project that fall outside the configured retention (count and age), so the ledger cannot grow without bound. */
function trimKeptResumable(projectId: string): void {
  finishedRetention.trim(projectId);
}

/** One Done card per conversation (#853): a resume leaves the older kept entry behind; drop it. */
function dropOlderKeptWithSameConversation(sessionId: string): void {
  for (const id of olderKeptSameConversation(restoreCapabilities.list(), sessionId)) restoreCapabilities.remove(id);
}

function keepAndTrim(sessionId: string, projectId: string, openAtQuit?: number): void {
  // The open-at-quit marker lands in the same write as the kept flag, before any trimming (#855).
  restoreCapabilities.markExited(sessionId, Date.now(), { kept: true, ...(openAtQuit != null ? { openAtQuit } : {}) });
  dropOlderKeptWithSameConversation(sessionId);
  trimKeptResumable(projectId);
}

/**
 * Closes a session whose launch failed after spawn. A relaunch reuses the Done card's session id
 * (preallocated), and `removeSession` drops every entry with that id, so the failed restore would delete the
 * card it was resuming (#855). Keep an exited entry for that id; anything else is removed as before.
 */
function terminateSpawnedLaunch(sessionId: string, preallocatedSessionId?: string): Promise<boolean> {
  const preserve = preallocatedSessionId === sessionId && restoreCapabilities.findSession(sessionId)?.exitedAt != null;
  return terminateSession(sessionId, true, preserve ? { preserveLedgerEntry: true } : {});
}

async function terminateSession(
  sessionId: string,
  expected = true,
  opts: { keepResumable?: boolean; preserveLedgerEntry?: boolean } = {}
): Promise<boolean> {
  const keep = opts.keepResumable === true && isKeepableSession(sessionId);
  const keptProjectId = keep ? restoreCapabilities.findSession(sessionId)?.request?.projectId : undefined;
  const dropEntry = !keep && opts.preserveLedgerEntry !== true;
  if (dropEntry) restoreCapabilities.removeSession(sessionId);
  await killLocalTmuxSession(sessionId);
  const session = ptys.getSession(sessionId);
  if (!session) {
    if (keptProjectId) keepAndTrim(sessionId, keptProjectId);
    return true;
  }
  const project = store.listProjects().find((candidate) => candidate.id === session.projectId);
  if (project?.remote && session.remoteTmuxId && !await ptys.killRemoteTmux(sessionId)) return false;
  if (dropEntry) restoreCapabilities.removeSession(sessionId);
  const closed = expected ? ptys.closeExpected(sessionId) : (ptys.close(sessionId), true);
  if (project && !project.remote) await killLocalTmuxSession(sessionId);
  if (keptProjectId) keepAndTrim(sessionId, keptProjectId);
  return closed;
}

/**
 * Closes sessions by id when a launch cannot be recorded. Each close is independent: one stuck
 * session never leaves the others running. Returns the ids that could not be confirmed closed.
 */
export async function closeStartedSessionsById(sessionIds: readonly string[]): Promise<string[]> {
  const survivors: string[] = [];
  await Promise.all([...new Set(sessionIds)].map(async (sessionId) => {
    try {
      if (!await terminateSession(sessionId)) survivors.push(sessionId);
    } catch (error) {
      logMainError(`close started session ${sessionId}`, error);
      survivors.push(sessionId);
    }
  }));
  return survivors;
}

export function sanitizeRendererTerminalRequest(req: CreateTerminalRequest): CreateTerminalRequest {
  const {
    cohort: _cohort,
    headless: _headless,
    worktreeInfo: _worktreeInfo,
    workspaceEnvironmentId: _workspaceEnvironmentId,
    ...safe
  } = req;
  return safe;
}
const teamLifecycleIntegration = createTeamLifecycleIntegration({
  store: teamLifecycle,
  isLiveSession: (sessionId) => {
    if (teamCloseUnverifiableFault()) return true;
    const session = ptys.getSession(sessionId);
    return !!session && session.status !== 'exited';
  },
  closeSession: (sessionId) => (teamCloseUnverifiableFault() ? Promise.resolve(false) : terminateSession(sessionId)),
  isLiveModernThread: (threadId, projectId, generation) =>
    squadRuntime().isSquadMemberLive(threadId, projectId, generation),
  closeModernThread: async (threadId, projectId, generation) => {
    // Capture while the member is live (before the stop can retire it or the execution turns terminal), then once more after the confirmed stop.
    await captureModernNativeRecoveryByThread(threadId, projectId, generation);
    const closed = await squadRuntime().stopSquadMember(threadId, projectId, generation);
    if (closed) await captureModernNativeRecoveryByThread(threadId, projectId, generation);
    return closed;
  },
  releaseCapacity: (authorizationId) => launchAuthorization.complete(authorizationId),
  restoreCapacity: (capacity, activeAuthorizationIds) => {
    launchPrincipals.set(capacity.principal.id, capacity.principal);
    launchAuthorization.restoreCapacity(capacity.principal, capacity.launched, activeAuthorizationIds);
  }
});
/** Lifecycle steps of a recycle, with the lifecycle record kept tracked. */
const seatLifecycle = lifecycleRecycleOps(teamLifecycle, teamLifecycleIntegration.track);
/** Replaces a finished session with a fresh one between two units of a seat that asks for it (#579). */
const seatRecycler = createSeatRecycler({
  stateOf: (sessionId) => agentStatus.get(sessionId),
  sessionOf: seatLifecycle.sessionOf,
  sampleUsage: (executionId, sessionId, slotId) => squadExecutionService.observeSessionUsage(executionId, sessionId, 'terminal', slotId),
  detach: seatLifecycle.detach,
  clearRecovery: async (executionId, slotId) => { await executionStore.clearNativeRecoverySnapshot(executionId, slotId); },
  queuedFor: (sessionId) => workerInjector.pendingCount(sessionId),
  close: terminateSession,
  log: (message, error) => logMainError(message, error)
});
/** Starts a new session for a worker slot whose session is over, on the coordinator's request. Commits through the deferred-seat spawn. */
const workerRespawner = createWorkerRespawner({
  lifecycle: teamLifecycle,
  hasSpawner: (recordId) => deferredSeats.has(recordId),
  unsupported: (seat) => workerRespawnUnsupported(seat, store.listProjects()),
  closeSession: (sessionId) => terminateSession(sessionId),
  sessionGone: async (sessionId) => !(await listLocalTmuxSessionIds()).includes(sessionId),
  spawn: (recordId, slotId) => deferredSeats.spawn(recordId, slotId),
  track: (record) => teamLifecycleIntegration.track(record),
  log: (message, error) => logMainError(message, error)
});
/** A run's spawners and recyclers are forgotten together when it ends, is stopped or is dismissed. */
function releaseRunSeats(recordId: string): void {
  deferredSeats.release(recordId);
  seatRecycler.release(recordId);
}
const executionConsentStore = createExecutionConsentStore({
  filePath: join(app.getPath('userData'), 'execution-consent.json')
});
const executionConsentManagement = createExecutionConsentManagement({
  store: executionConsentStore,
  projectExists: (projectId) => store.listProjects().some((project) => project.id === projectId)
});
const executionConsentService = new ExecutionConsentService({
  store: executionConsentStore
});
function workspaceTrustRoots(): string[] {
  const dataDir = electronZccDataDir();
  return [
    worktreeRoot(),
    join(dataDir, MANAGED_WORKTREE_DIR_NAME),
    join(dataDir, PERSONAL_WORKSPACE_DIR_NAME)
  ];
}

function isWithinTrustedWorkspace(realPath: string): boolean {
  for (const root of workspaceTrustRoots()) {
    try {
      if (isWithin(realPath, realpathSync(root))) return true;
    } catch {
      /* root may not exist yet */
    }
  }
  return false;
}

// Rule 2 / 0.4: supply the registered-project roots so PtyManager can re-confine
// a local spawn cwd (realpath) at the moment of spawn — a lazy closure, so it
// always reflects the current project set and has no boot-ordering dependency.
// App-managed checkout roots (`~/zcc-worktrees`, `~/.zcc/worktrees`,
// `~/.zcc/personal-workspaces`) are included as trust anchors so an isolated
// or New-worktree launch (cwd under those roots) passes the spawn gate.
ptys.setProjectRoots(() => [
  ...localMetadataStore.listProjects().flatMap((project) => [project.path, join(project.path, '.worktrees')]),
  ...workspaceTrustRoots()
]);
// WARP-C5: resolve the operator's layered RULES.md (~/.zcc/RULES.md +
// <project>/.zcc/RULES.md) for each launch. Maps the projectId to the registered
// project's path HERE (main authorizes — Rule 1), where the store is available;
// `resolveRulesGuidance` confines the project read against that root (Rule 2) and
// returns the composed system-prompt block (or null when no rules files exist).
// A lazy closure so edits to a RULES.md take effect on the next launch with no
// restart, and so it always reflects the current project set.
ptys.setRulesResolver((projectId) => {
  const path = localMetadataStore.listProjects().find((p) => p.id === projectId)?.path;
  return resolveRulesGuidance(path);
});
const agentStatus = new AgentStatusTracker();
// #861: the host-daemon PtyManager does not track agent state itself. Without this probe
// `insert`/`submit` fail closed (AGENT_BUSY / state_unknown). Registered once at module init.
ptys.setAgentStateProbe(createAgentStateProbe({
  getSession: (id) => ptys.getSession(id),
  getState: (id) => agentStatus.get(id)
}));
/**
 * Output-activity heuristic (B6) for agents that DON'T emit OSC status glyphs
 * (codex, cursor). Claude drives its own working/idle via OSC titles; a
 * non-Claude agent would otherwise sit at `unknown` forever, so everything that
 * keys off the status stream (Agents board, auto-close-idle, heartbeat,
 * idle-triage, catch-up) never fires for it. This reports `working` on any
 * output and `idle` after a short silence into the SAME AgentStatusTracker sink,
 * so the fusion/debounce/ring stay unchanged. Fed only from the pty `data`
 * handler for `isAgent && !emitsOscStatus` sessions (below).
 */
const outputActivity = new OutputActivityMonitor({
  sink: agentStatus,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle),
  // Harnesses with a body-less API-error producer and no turn-start hook are armed from the busy edge.
  // Hook harnesses (Claude, Codex) keep arming from their own UserPromptSubmit callback.
  onBusyEdge: (sessionId) => {
    armOnBusyEdge(
      apiErrorDispatchCtx, sessionId, ptys.getSession(sessionId),
      (session) => providerFor(session.profile as LaunchProfileId).adapter.status,
      transcriptRefForSession
    );
  }
});
/**
 * Screen-scan blocked detector (LAS-07 — the "needs-you" slice for non-Claude
 * harnesses). Claude signals blocked via its Notification hook; a harness with
 * NEITHER an OSC status glyph NOR a lifecycle hook (`emitsOscStatus:false` +
 * `supportsHooks:false` — OpenCode/cursor/pi) instead goes QUIET at a permission
 * prompt, which `outputActivity` would read as plain `idle`. This scans each such
 * session's settled screen text and, when it matches the provider's blocking-
 * prompt pattern (`detectBlockedPrompt` — the concrete harness string lives in the
 * provider, Rule 6), sets the SAME sticky blocked overlay the hook path uses. It
 * auto-clears when the agent resumes (output edge → `report('working')`). Fed from
 * the same pty `data` gate as `outputActivity` (below).
 */
const screenScanBlocked = new ScreenScanBlockedDetector({
  sink: agentStatus,
  detect: (sessionId, recentText) => {
    const session = ptys.getSession(sessionId);
    if (!session) return false;
    return providerFor(session.profile as LaunchProfileId)
      .adapter.status?.detectBlockedPrompt?.(recentText) ?? false;
  },
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle)
});
const inboxStore: IInboxStore = createInboxStore();
// Host actions are deliberately inert without the configured execution SQLite
// store. No renderer-provided action payload can create or alter a durable row.
const inboxActionRegistry = createInboxActionRegistry(executionDatabase);
const { planCorrection, launchBinding: planCorrectionLaunchBinding } = createPlanCorrectionHost({
  userDataDir: app.getPath('userData'),
  database: executionDatabase,
  inboxStore,
  inboxActionRegistry,
  nudge: (sessionId, text) => ptys.reply(sessionId, text),
  wakeCoordinator: (executionId, text, confirmation) => squadExecutionService.wakeCoordinatorForPlanCorrection(executionId, text, confirmation),
  stopExecution: async (executionId) => { await squadExecutionService.stopForPlanCorrection(executionId); },
  resume: async (ctx) => teamPlanHandoff.onCoordinatorIdle(ctx),
  executionStore,
  get scheduler() { return scheduler; },
  get goals() { return goals; },
  logError: logMainError,
  logInfo: logMainInfo
});
const inboxReadStore: IInboxReadStore = createInboxReadStore({
  filePath: defaultInboxReadStateFile(defaultInboxFile()),
  inbox: inboxStore
});
// Suggested Actions launcher backing store (afl-03). Durable JSONL sibling of
// the inbox: holds runnable next actions an agent proposes for the operator.
const suggestionsStore: ISuggestionsStore = createSuggestionsStore();
// Inter-agent discovery registry (Phase 0 of the agent mesh). In-memory only:
// records are seeded when a pty spawns and dropped when it exits (see
// wireBridgeListeners), so they never outlive a live session — no persistence
// to drift. Exposed to claude sessions via the session-scoped MCP route.
const agentRegistry: IAgentRegistryStore = createAgentRegistryStore();
// Agent↔agent message channel (Phase 1 of the mesh). This is the audit log AND
// the per-target pull queue for agent_send / agent_inbox. Deliberately SEPARATE
// from inboxStore: peer traffic is never written to the user inbox. In-memory
// for the same reason as the registry (messages reference live session ids that
// don't survive a restart).
const agentMessageLog: IAgentMessageLog = createAgentMessageLog();
/**
 * Maps sessionId → teamLaunchId for every session spawned as part of a team
 * launch (both manual and autonomous). This scopes handle dedup and peer
 * discovery in the agent registry so two squads using the same personas in the
 * same project each get their own isolated namespace. Entries are removed on
 * pty exit (same lifecycle as the registry record).
 */
const teamLaunchSessions = new Map<string, string>();
/** Drop agent↔agent messages older than this. Peer traffic is ephemeral
 *  coordination chatter, so a short window keeps the audit strip current and
 *  the in-memory log bounded. */
const AGENT_MESSAGE_MAX_AGE_MS = 60 * 60 * 1000; // 1h
/** Sweep cadence for {@link AGENT_MESSAGE_MAX_AGE_MS}. Cleared in before-quit. */
const AGENT_MESSAGE_PRUNE_INTERVAL_MS = 5 * 60 * 1000; // every 5 min
let agentMessagePruneTimer: NodeJS.Timeout | null = null;
/**
 * Independent cadence for {@link PtyManager.reapDeadSessions}. Previously this
 * only ran as a side effect of an auto-firing schedule (scheduler.ts `fire()`),
 * so a quiet period with no recurring schedules let zombie sessions (child
 * reaped across sleep/wake, `onExit` lost) pin their master /dev/ptmx fd open
 * indefinitely — macOS caps pty slots at kern.tty.ptmx_max (default 511), so
 * enough of these eventually make every new spawn throw "posix_spawnp failed."
 * This timer sweeps regardless of schedule activity so the leak can't outrun
 * it. Cleared in before-quit.
 */
const PTY_REAP_INTERVAL_MS = 5 * 60 * 1000; // every 5 min
let ptyReapTimer: NodeJS.Timeout | null = null;
let finishedRetentionTimer: NodeJS.Timeout | null = null;
let conversationHistoryEvictTimer: NodeJS.Timeout | null = null;
/**
 * Delay before the boot-time tmux orphan reap, giving the renderer's
 * session-restore time to re-spawn (and thus re-attach) its tabs first — a
 * re-attached session is live and so not an orphan. Generous: a missed reap
 * just leaves a dead `cc-*` server until the next boot, harmless.
 */
const TMUX_REAP_GRACE_MS = 10_000;
let teamLifecycleReconcileTimer: NodeJS.Timeout | null = null;
const EXECUTION_CLAIM_RECONCILE_INTERVAL_MS =
  e2eTimingOverrideMs('ZCC_EXECUTION_RECONCILE_INTERVAL_MS') ?? 30_000;
let executionClaimReconcileTimer: NodeJS.Timeout | null = null;
let devSquadProgressTimer: NodeJS.Timeout | undefined;

export async function flushBlockerNoticesAtBoot(
  service: { flushBlockerNotices: () => Promise<void> },
  logError: (context: string, error: unknown) => void
): Promise<() => void> {
  await service.flushBlockerNotices();
  return () => void service.flushBlockerNotices().catch((error) => logError('execution.flushBlockerNotices', error));
}
const savedStore: ISavedStore = createSavedStore();
const localMetadataStore = { ...store, listProjects: () => localMetadataProjects(store.listProjects(), localHostId()) };
const libraryStore: ILibraryStore = new LibraryStore(() => localMetadataStore.listProjects());
const scheduler = new SchedulerManager();
export const scheduleAgentApi = {
  list: () => scheduler.list(),
  get: (id: string) => scheduler.get(id),
  update: (id: string, patch: ScheduleUpdateInput) => scheduler.update(id, patch),
  reload: (id: string) => scheduler.reload(id),
  runNow: (id: string) => {
    if (scheduler.get(id).kind === 'team') throw new Error('Review launch settings in Scheduler before running this Team schedule');
    return scheduler.runNow(id);
  },
  queryRuns: async (query: ScheduleRunQuery) => slimRunQueryResult(await scheduler.queryRuns(query)),
  retryRuns: (refs: ScheduleRunRef[]) => scheduler.retryRuns(refs),
  dismissRuns: (refs: ScheduleRunRef[]) => scheduler.dismissRuns(refs),
  setEnabled: (id: string, enabled: boolean) => scheduler.setEnabled(id, enabled)
};
export const scheduleControlApi: Pick<ControlPlaneDeps, 'getSchedule' | 'reloadSchedule' | 'updateSchedule' | 'queryScheduleRuns' | 'retryScheduleRuns' | 'dismissScheduleRuns'> = {
  getSchedule: async (id) => {
    try { return { ok: true, value: scheduler.get(id) }; }
    catch (error) { return { ok: false, code: 'GET_FAILED', message: String(error) }; }
  },
  reloadSchedule: async (id) => {
    try { return { ok: true, value: await scheduler.reload(id) }; }
    catch (error) { return { ok: false, code: 'RELOAD_FAILED', message: String(error) }; }
  },
  updateSchedule: async (id, patch) => {
    try { return { ok: true, value: await scheduler.update(id, patch) }; }
    catch (error) { return { ok: false, code: 'UPDATE_FAILED', message: String(error) }; }
  },
  queryScheduleRuns: async (query) => {
    try { return { ok: true, value: slimRunQueryResult(await scheduler.queryRuns(query)) }; }
    catch (error) { return { ok: false, code: 'QUERY_FAILED', message: String(error) }; }
  },
  retryScheduleRuns: async (refs) => {
    try { return { ok: true, value: await scheduler.retryRuns(refs) }; }
    catch (error) { return { ok: false, code: 'RETRY_FAILED', message: String(error) }; }
  },
  dismissScheduleRuns: async (refs) => {
    try { return { ok: true, value: await scheduler.dismissRuns(refs) }; }
    catch (error) { return { ok: false, code: 'DISMISS_FAILED', message: String(error) }; }
  }
};
// Persistent project goals: an event-driven loop that spawns a worker, evaluates
// it, and re-spawns with feedback until the success criteria pass (or it caps
// out / stalls). Deps wired at boot next to the scheduler (Rule 3).
const goals = new GoalManager();
// Follow-ups: agent-parked questions / decisions awaiting a human — the durable
// twin of the ephemeral "Needs you" idle badge. No loop (a follow-up is inert
// until acted on); deps wired at boot alongside goals (Rule 3).
const followups = new FollowUpManager();
let tray: TrayController | null = null;
let menubar: MenubarController | null = null;
/** Command Center rail + quick panel (opt-in, `companionEnabled`). */
let companion: CompanionController | null = null;
const companionHost = createCompanionHost({
  platform: process.platform,
  flag: () => store.getConfig().companionEnabled === true,
  companion: () => companion,
  focusedWindow: () => BrowserWindow.getFocusedWindow(),
  mainWindow: () => mainWindow(),
  applicationMenu: () => Menu.getApplicationMenu(),
  refreshTray: () => tray?.refreshSurface()
});
const companionEnabled = companionHost.enabled;
const syncCompanionMenu = companionHost.syncMenu;
const focusedAppWindow = companionHost.focusedAppWindow;

/** macOS + config flag: the frameless-card menu-bar popover is the tray surface. */
function menubarPopoverEnabled(): boolean {
  return process.platform === 'darwin' && store.getConfig().menubarPopoverEnabled === true;
}
// Created in whenReady (needs `app` ready); a no-op shim in dev. Module-level
// so the IPC handlers can reach it.
let updater: Updater | null = null;
// Set once the user has confirmed a quit (or an update restart already
// consented via "Restart now"). Shared with `before-quit` so an in-flight
// auto-update cannot be cancelled by the live-sessions prompt.
let quitConfirmed = false;
let windowShutdownStarted = false;
let doctor: Doctor | null = null;
/**
 * Pending "What's New" window, computed once at boot when the running version
 * overtakes the persisted `lastSeenVersion`. Consumed (and cleared, with the
 * baseline advanced) by the first renderer to call `IPC.updates.consumeWhatsNew`
 * — a pull, so a late-attaching listener can't miss it. Null when there's
 * nothing new to show (first-ever launch, or already up to date).
 */
let pendingWhatsNew: WhatsNewEvent | null = null;
const templates = new TemplateStore(() => localMetadataStore.listProjects(), () => projectCatalogs.sources('templates'), () => store.listProjects().map(project => project.id));
const quickPrompts = new QuickPromptStore();
// LLM micro-call layer: an editable prompt registry + a provider-agnostic
// dispatcher. v1 registers only the claude-cli provider (a headless
// `claude --print` that reuses the user's Claude Code login). The claude binary
// is resolved from config on every run, so a binary change takes effect without a restart.
const promptRegistry = new PromptRegistry({
  homeDir: () => app.getPath('home'),
  revealPath: (path) => shell.openPath(path)
});
const llmService = new LlmService(new Map<LlmProviderId, LlmProvider>(), refreshLlmReuseForProviderConfig);
const microCallMemo = new WorkloadMemo();
promptRegistry.on('changed', () => microCallMemo.clear());
/** Single provider-registration path. Rebuilds the LLM providers from config.
 *  `claude-cli` resolves its binary from `store.getConfig()` on every run
 *  (config.json is re-read, so a change from any writer applies without a
 *  restart). The HTTP providers
 *  (`openai`/`gemini`) are registered unconditionally with a LAZY key getter —
 *  they read the encrypted key from safeStorage at call time and resolve to an
 *  honest `ok:false` "no API key configured" when absent, so a key added/removed
 *  later takes effect without a re-register. */
function rebuildProviders(): void {
  llmService.setProvider(new ClaudeCliProvider(mainClaudeBinaryGetter(store, join(electronZccDataDir(), 'config.json'))));
  llmService.setProvider(new OpenAiProvider(() => getOpenAiKey()));
  llmService.setProvider(new GeminiProvider(() => getGeminiKey()));
  llmService.setProvider(new CodexProvider(createDesktopCodexClient(() => runtimeSupervisor)));
}
const voiceProviders = new Map([['openai', new OpenAiVoiceProvider(getOpenAiKey)]]);
const voiceService = new VoiceService(voiceProviders);
/** Sessions already named by the tab-namer — fire the LLM micro-call once each. */
const llmNamedSessions = new Set<string>();
/**
 * Idle-agent triage add-on (off by default; spends tokens). Classifies WHY an
 * agent is idle — waiting on you / done / paused — from its transcript's last
 * turn, once per idle spell. All collaborators injected so the service stays
 * Electron-free and unit-testable; semantic HTTP work is gated by the config
 * flag, verified monitor capability, and a "no transcript text → no call" bail
 * (see {@link IdleTriageService}).
 */
/**
 * Provider-agnostic transcript seam shared by every transcript consumer (idle
 * triage, catch-up, close/turn summaries, and the sessionStats handler). Routes
 * each read to the right per-provider reader by capability — Claude derives its
 * path from cwd + claudeSessionId; Codex lazily resolves its rollout by session
 * id + spawn time. One instance so the Codex resolver cache is shared; released
 * per session on pty exit via `transcriptSource.forget(id)` (Rule 5).
 */
const transcriptSource = new TranscriptSource((ptyId, patch) => {
  // Native ids originate from a main-owned adapter resolver, never the renderer.
  ptys.setNativeSessionFields(ptyId, patch);
}, () => store.getConfig().opencodeBinary || 'opencode');
const EXITED_SESSION_STATS_MAX = 200;
const exitedSessionStats = new Map<string, { projectId: string; stats: SessionStats | null; pending?: Promise<SessionStats | null> }>();
const LIVE_SESSION_STATS_TTL_MS = 4_000;
const LIVE_SESSION_STATS_NEGATIVE_TTL_MS = 1_000;
const LIVE_SESSION_STATS_MAX = 200;
const liveSessionStats = new Map<string, { value?: SessionStats | null; expiresAt?: number; pending?: Promise<SessionStats | null>; generation?: number }>();

/**
 * True when a session runs its harness on a remote host over `ssh -t` (NOT the
 * local-agent + remote-tools proxy, whose CLI + stores are local). Anchored to
 * the session's registered project's `remote` config and gated on
 * `!remoteToolProxy`. Shared by {@link transcriptRefForSession} (remote stats
 * over ssh) and {@link sessionHasUnreliableStatusChannel}.
 */
function isTrueSshRemoteSession(session: TerminalSession): boolean {
  if (session.remoteToolProxy) return false;
  const project = session.projectId
    ? store.listProjects().find((candidate) => candidate.id === session.projectId)
    : undefined;
  return Boolean(project?.remote);
}

/**
 * A session whose live status is derived ONLY from the output-activity /
 * screen-scan heuristics (no OSC glyph, no lifecycle hook) AND runs on a true
 * ssh-remote host has no reliable "done" channel: its output reaches us over an
 * ssh pipe, so silence can't be told apart from a slow remote round-trip.
 * `working` (recent bytes) and `blocked` (text-detected prompt) are still real,
 * but a resting `idle`/`waiting`/`done` is a guess. See {@link displayAgentState}.
 */
function sessionHasUnreliableStatusChannel(session: TerminalSession): boolean {
  if (!isTrueSshRemoteSession(session)) return false;
  const mode = providerFor(session.profile as LaunchProfileId).adapter.status?.mode;
  return mode === 'output-activity' || mode === 'screen-scan';
}

/**
 * Harnesses whose status comes from output-activity / screen-scan heuristics (Codex, Cursor, Pi,
 * OpenCode) have no OSC glyph and rest in `waiting`, so `waiting` is a deliverable rest state for
 * them. Headless cohort workers rest deliverable too (see {@link suppressesInteractiveBlocked}).
 */
export function sessionRestsInWaiting(session: TerminalSession | null | undefined): boolean {
  if (!session) return false;
  if (suppressesInteractiveBlocked(session)) return true;
  const mode = providerFor(session.profile as LaunchProfileId).adapter.status?.mode;
  return mode === 'output-activity' || mode === 'screen-scan';
}

/**
 * Map a RAW resolved agent state to the value SHOWN in the renderer for a
 * session. For a session with no reliable done-channel
 * ({@link sessionHasUnreliableStatusChannel}) the can't-confirm resting states
 * (`idle`/`waiting`/`done`) decay to a neutral `unknown`, so the Agents/Flow
 * chip never asserts a false "done" (or a stale "working") for a headless remote
 * squad worker. DISPLAY ONLY — the raw `agentStatus` stream the idle-gated
 * injector, coordinator-wake, usage-capture and auto-close key off is untouched
 * (a remote worker still delivers its next cascade unit on the real `idle` edge,
 * where `unknown` would be treated as busy and strand the queue).
 */
function displayAgentState(sessionId: string, state: AgentState): AgentState {
  if (state !== 'idle' && state !== 'waiting' && state !== 'done') return state;
  const session = ptys.getSession(sessionId);
  return decayUnreliableAgentState(state, Boolean(session && sessionHasUnreliableStatusChannel(session)));
}

function transcriptRefForSession(session: TerminalSession) {
  // A true SSH-remote session (spawned via `ssh -t`, NOT the local-agent +
  // remote-tools proxy) keeps its harness store on the remote host, so its
  // transcript adapter must run its native CLI there. `remoteToolProxy` marks
  // the local-agent case, whose opencode.db is local — leave `remote` unset for
  // it so it reads locally as before.
  const project = session.projectId
    ? store.listProjects().find((candidate) => candidate.id === session.projectId)
    : undefined;
  const remote = project?.remote && !session.remoteToolProxy
    ? {
        host: project.remote.host,
        ...(project.remote.user ? { user: project.remote.user } : {}),
        ...(project.remote.proxyJump ? { proxyJump: project.remote.proxyJump } : {})
      }
    : undefined;
  return {
    id: session.id,
    profile: session.profile,
    cwd: session.cwd,
    claudeSessionId: session.claudeSessionId,
    codexSessionId: session.codexSessionId,
    openCodeSessionId: session.openCodeSessionId,
    nativeConversationId: session.nativeConversationId,
    createdAt: session.createdAt,
    ...(remote ? { remote } : {})
  };
}

function retainExitedSessionStats(session: TerminalSession, pending?: Promise<SessionStats | null>, cached?: SessionStats | null, previousPending?: Promise<SessionStats | null>): void {
  const entry: { projectId: string; stats: SessionStats | null; pending?: Promise<SessionStats | null> } = {
    projectId: session.projectId,
    stats: null
  };
  entry.pending = (pending ?? transcriptSource.readStats(transcriptRefForSession(session))).then(async (stats) => {
    entry.stats = await finalSessionStats(stats, cached, previousPending);
    return entry.stats;
  }).catch(() => null);
  exitedSessionStats.set(session.id, entry);
  while (exitedSessionStats.size > EXITED_SESSION_STATS_MAX) {
    exitedSessionStats.delete(exitedSessionStats.keys().next().value!);
  }
}

async function readLiveSessionStats(session: TerminalSession, options: { fresh?: boolean } = {}): Promise<SessionStats | null> {
  const cached = liveSessionStats.get(session.id);
  if (!options.fresh && cached?.pending) return cached.pending;
  if (!options.fresh && cached?.value !== undefined && cached.expiresAt && cached.expiresAt > Date.now()) return cached.value;

  const entry = cached ?? {};
  const generation = (entry.generation ?? 0) + 1;
  entry.generation = generation;
  const read = (): Promise<SessionStats | null> => transcriptSource.readStats(transcriptRefForSession(session));
  entry.pending = read().then((stats) => {
    if (entry.generation === generation) {
      entry.pending = undefined;
      entry.value = stats;
      entry.expiresAt = Date.now() + (stats ? LIVE_SESSION_STATS_TTL_MS : LIVE_SESSION_STATS_NEGATIVE_TTL_MS);
    }
    return stats;
  }, () => {
    if (entry.generation === generation) {
      entry.pending = undefined;
      entry.value = null;
      entry.expiresAt = Date.now() + LIVE_SESSION_STATS_NEGATIVE_TTL_MS;
    }
    return null;
  });
  liveSessionStats.set(session.id, entry);
  while (liveSessionStats.size > LIVE_SESSION_STATS_MAX) {
    liveSessionStats.delete(liveSessionStats.keys().next().value!);
  }
  return entry.pending;
}
const idleTriage = new IdleTriageService({
  isEnabled: () => store.getConfig().idleTriageEnabled === true,
  delaySeconds: () => store.getConfig().idleTriageDelaySeconds ?? 20,
  getSession: (sessionId) => {
    const s = ptys.getSession(sessionId);
    return s
      ? {
          profile: s.profile,
          cwd: s.cwd,
          claudeSessionId: s.claudeSessionId,
          openCodeSessionId: s.openCodeSessionId,
          createdAt: s.createdAt,
          status: s.status,
          scheduled: s.scheduled,
          headless: s.headless,
          cohortRole: s.cohort?.role
        }
      : null;
  },
  hasTranscript: (profile) => providerCapabilities(profile as LaunchProfileId).hasTranscript,
  readLastTurn: (ref) => transcriptSource.readLastTurn(ref),
  runTriage: (lastTurn, dedupeKey) => {
    const entry = promptRegistry.get('builtin:idle-triage');
    if (!entry) {
      return Promise.resolve({ ok: false, text: '', error: 'no idle-triage prompt', provider: 'claude-cli', ms: 0 });
    }
    // Redact obvious secrets from the transcript before it reaches the provider:
    // this prompt feeds raw agent-transcript prose to a coding harness, so any
    // credential the agent printed must never be forwarded verbatim (security).
    return llmService.run(entry, { lastTurn: redactTranscript(lastTurn) }, `idle-triage:${dedupeKey}`);
  },
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle)
});
/**
 * Held-questions gate (the "quiet questions" feature; default ON). Suppresses a
 * BLOCKING inbox question while its originating agent is still `working` and
 * flushes it on the working→idle/blocked edge (or a ~10-min deadline), so a busy
 * fleet stops filling the inbox with half-relevant questions it often resolves
 * itself before it ever stops. It spends NO tokens — pure gating + a deferred
 * append. `observe` is wired to the agent-status edge and `remove` to pty exit
 * (Rule 3), mirroring {@link IdleTriageService}. The gate is passed into the MCP
 * inbox tools (`inbox_push`) so they can park a question at push
 * time; `getAgentState` reads the live tracker (never renderer-supplied, Rule 1).
 */
const heldQuestions = new HeldQuestionService({
  isEnabled: () => store.getConfig().heldQuestionsEnabled !== false,
  getAgentState: (sessionId) => agentStatus.get(sessionId),
  append: (input) => inboxStore.append(input),
  maxHoldMs: () => HELD_QUESTION_MAX_HOLD_MS,
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle)
});
/**
 * Catch-up summary add-on (EXPERIMENTAL, off by default; spends tokens). When an
 * agent settles into idle OR enters a blocked state (keyboard-choice / permission),
 * it reads the session transcript digest and runs the `builtin:catch-up-summary`
 * LLM micro-call to generate a tight catch-up: a one-line headline + up to ~4
 * bullets of "where are we / what changed". When the trigger is 'blocked', the
 * summary SHOULD include a recommended option + why. Emits {@link CatchUpSummaryResult}
 * the renderer surfaces under the terminal in the agent modal. All collaborators
 * injected so the service stays Electron-free and unit-testable (mirrors
 * {@link IdleTriageService}).
 */
const catchUpSummary = new CatchUpSummaryService({
  isEnabled: () => store.getConfig().catchUpSummaryEnabled === true,
  delaySeconds: () => store.getConfig().catchUpSummaryDelaySeconds ?? 20,
  getSession: (sessionId) => {
    const s = ptys.getSession(sessionId);
    return s
      ? {
          projectId: s.projectId,
          profile: s.profile,
          cwd: s.cwd,
          claudeSessionId: s.claudeSessionId,
          openCodeSessionId: s.openCodeSessionId,
          createdAt: s.createdAt,
          status: s.status,
          scheduled: s.scheduled,
          headless: s.headless,
          cohortRole: s.cohort?.role
        }
      : null;
  },
  hasTranscript: (profile) => providerCapabilities(profile as LaunchProfileId).hasTranscript,
  readDigest: (ref) => transcriptSource.readDigest(ref),
  runSummary: (digest, trigger, dedupeKey) => {
    const entry = promptRegistry.get('builtin:catch-up-summary');
    if (!entry) {
      return Promise.resolve({ ok: false, text: '', error: 'no catch-up-summary prompt', provider: 'claude-cli', ms: 0 });
    }
    // Redact obvious secrets from the transcript digest before it reaches the
    // provider: this prompt feeds raw agent-transcript prose to a coding harness,
    // so any credential the agent printed must never be forwarded verbatim (security).
    return llmService.run(entry, { digest: redactTranscript(digest), trigger }, `catch-up-summary:${dedupeKey}`);
  },
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle)
});
/**
 * Auto-report linker (ON by default — pure filename heuristic, no LLM spend).
 * See {@link AutoReportLinkerService} for the full rationale.
 */
const autoReportLinker = new AutoReportLinkerService({
  isEnabled: () => store.getConfig().autoReportLinkEnabled !== false,
  getSession: (sessionId) => {
    const s = ptys.getSession(sessionId);
    return s
      ? {
          projectId: s.projectId,
          profile: s.profile,
          cwd: s.cwd,
          claudeSessionId: s.claudeSessionId,
          openCodeSessionId: s.openCodeSessionId,
          createdAt: s.createdAt,
          scheduled: s.scheduled,
          headless: s.headless
        }
      : null;
  },
  hasTranscript: (profile) => providerCapabilities(profile as LaunchProfileId).hasTranscript,
  readStats: (ref) => transcriptSource.readStats(ref),
  projectRoot: (projectId) => store.listProjects().find((p) => p.id === projectId)?.path,
  toProjectRelative: (root, absPath) => {
    const c = confine(root, absPath);
    if (!c.ok) return null;
    const rel = relative(root, c.path);
    return rel.startsWith('..') ? null : rel.split(sep).join('/');
  },
  projectLabel: (projectId) => store.listProjects().find((p) => p.id === projectId)?.name,
  resolveOrigin: resolveInboxOrigin,
  alreadyLinked: async (sessionId, rel) => {
    const projectId = ptys.getSession(sessionId)?.projectId;
    if (!projectId) return false;
    const { entries } = await inboxStore.read({ projectId, limit: 500 });
    return entries.some((e) => e.sessionId === sessionId && e.docs?.some((d) => d.path === rel));
  },
  appendInbox: (input) => inboxStore.append(input).then((e) => ({ id: e.id }))
});
/**
 * Overseer auto-approval cascade (EXPERIMENTAL, off by default). When armed, the
 * synchronous PreToolUse hook (wired in pty.ts) routes each tool call here; the
 * cascade auto-approves provably-safe calls and hands everything else back to
 * the normal prompt. Fail-open everywhere — see {@link Overseer}. All deps are
 * injected (config read live; the LLM tier reuses the same micro-call service as
 * the tab-namer / idle-triage). Decisions are emitted as a `[overseer]`
 * diagnostic console line (see onOverseerHook); a bounded in-memory ring + a
 * dry-run audit pane is the documented next increment (docs/overseer-auto-approval.md),
 * deliberately not built yet — no `audit` dep is wired, so nothing accumulates.
 */
/**
 * Overseer decision-timeout ceilings (ms), the server-side fail-open guard on
 * the synchronous hook exchange. The FAST bound keeps the everyday path snappy;
 * the DEEP bound is used only while the "think harder" tier is enabled, so an
 * escalated call can afford a stronger model's reasoning. Both MUST stay under
 * the hook's own `curl -m` (see pty.ts, which picks its `-m` from the same
 * deep-tier flag) so a hung server degrades to the normal prompt, never a wedge.
 */
const OVERSEER_FAST_DECISION_TIMEOUT_MS = 8_000;
const OVERSEER_DEEP_DECISION_TIMEOUT_MS = 24_000;

const overseer = new Overseer({
  getConfig: () => {
    const c = store.getConfig();
    return {
      mode: c.overseerMode ?? 'off',
      llmTierEnabled: c.overseerLlmTierEnabled === true,
      deepTierEnabled: c.overseerDeepTierEnabled === true,
      denyPatterns: c.overseerDenyPatterns ?? []
    };
  },
  runJudge: (event: OverseerToolEvent, dedupeKey: string) =>
    runOverseerJudge('builtin:overseer-judge', event, dedupeKey),
  runJudgeDeep: (event: OverseerToolEvent, dedupeKey: string) =>
    runOverseerJudge('builtin:overseer-judge-deep', event, dedupeKey),
  // Deterministic path-confinement (rule 2): a Write/Edit is auto-approvable
  // only if its target's REALPATH stays inside the session cwd's realpath. We
  // realpath both sides (falling back to the lexical resolve for a not-yet-
  // existing target, whose *parent* we realpath) so a symlink can't smuggle the
  // write outside the tree. Any throw → false (not confined) — the never-throw
  // wrapper in Overseer.safeConfine backs this up too.
  confinePath: (targetPath: string, cwd: string): boolean => {
    try {
      if (!targetPath || !cwd) return false;
      const absTarget = isAbsolute(targetPath) ? targetPath : resolve(cwd, targetPath);
      let realRoot: string;
      try {
        realRoot = realpathSync(cwd);
      } catch {
        return false;
      }
      // The target file may not exist yet (a fresh Write); realpath its nearest
      // existing ancestor so a symlinked parent dir is still resolved, then keep
      // the lexical tail. This prevents `<cwd>/link-to-/etc/x` escaping the tree.
      let probe = absTarget;
      let real: string | null = null;
      // Walk up at most a bounded number of parents to find one that exists.
      for (let i = 0; i < 64 && probe && probe !== dirname(probe); i++) {
        try {
          const realProbe = realpathSync(probe);
          real = probe === absTarget ? realProbe : resolve(realProbe, relative(probe, absTarget));
          break;
        } catch {
          probe = dirname(probe);
        }
      }
      if (!real) return false;
      return isWithin(real, realRoot);
    } catch {
      return false;
    }
  }
});

/**
 * Content Screen (EXPERIMENTAL, off by default) — inbound prompt-injection
 * defense, the PostToolUse counterpart to the Overseer above. When armed, the
 * synchronous PostToolUse hook (wired in pty.ts) routes the RESULT of
 * WebFetch/WebSearch/third-party-MCP tool calls here; a `suspicious` verdict
 * adds a warning to the agent's context (never a block — see {@link
 * ContentScreen}). Fail-open everywhere. The classifier tier reuses the same
 * micro-call service (llmService/promptRegistry) as the Overseer's judge and
 * the tab-namer.
 */
const CONTENT_SCREEN_DECISION_TIMEOUT_MS = 8_000;

// OBL-004: fail-CLOSED ceiling on the whole native-tool-policy exchange — the
// inverse of Overseer/ContentScreen's fail-OPEN guards above, since a denied
// tool call degrades safely but a silently-allowed one does not. It covers the
// decision phase plus the largest human approval wait for an `ask`, and sits
// below every relay's own timeout so main's deny always arrives first.
const NATIVE_TOOL_POLICY_DECISION_TIMEOUT_MS = MAX_MAIN_CEILING_MS;

const contentScreen = new ContentScreen({
  getConfig: () => ({ mode: store.getConfig().contentScreenMode ?? 'off' }),
  runClassify: (event: ContentScreenEvent, dedupeKey: string) => {
    const entry = promptRegistry.get('builtin:content-screen');
    if (!entry) {
      return Promise.resolve({
        ok: false,
        text: '',
        error: 'no builtin:content-screen prompt',
        provider: 'claude-cli' as const,
        ms: 0
      });
    }
    return llmService.run(
      entry,
      {
        toolName: event.toolName,
        cwd: event.cwd,
        // Clamp is already applied by extractResponseText upstream; toString
        // covers the (rare) non-string toolResponse that slips through.
        toolResponse:
          typeof event.toolResponse === 'string' ? event.toolResponse : JSON.stringify(event.toolResponse)
      },
      dedupeKey
    );
  },
  audit: (event: ContentScreenEvent, decision) => {
    // Diagnostic only, mirrors the overseer/notify/subagent hook lines — no
    // bounded ring or UI pane yet (documented next increment, same posture the
    // Overseer's audit trail started from).
    console.log(
      `[content-screen] tool=${event.toolName} tier=${decision.tier} ` +
        `computed=${decision.computed} warn=${decision.warn} reason=${decision.reason}`
    );
  }
});

/**
 * Run one Overseer judge micro-call (fast or deep) by prompt id. Shared by the
 * two `runJudge*` deps so the input-clamping and missing-prompt fallback live in
 * one place. Never throws (provider contract).
 */
function runOverseerJudge(promptId: string, event: OverseerToolEvent, dedupeKey: string) {
  const entry = promptRegistry.get(promptId);
  if (!entry) {
    return Promise.resolve({ ok: false, text: '', error: `no ${promptId} prompt`, provider: 'claude-cli' as const, ms: 0 });
  }
  return llmService.run(
    entry,
    {
      toolName: event.toolName,
      cwd: event.cwd,
      // Clamp the serialized input so a huge Write body can't bloat the prompt.
      toolInput: JSON.stringify(event.toolInput).slice(0, 4_000)
    },
    dedupeKey
  );
}
/**
 * Bounded audit trail of the Overseer's decisions (the documented next increment
 * — see docs/overseer-auto-approval.md). Recorded in {@link onOverseerHook},
 * where the session/project ids are in scope (the cascade itself is UI-agnostic).
 * Two readers: the `overseer.recent` IPC (dry-run review pane) and a debounced
 * per-session rollup pushed over `onOverseerActivity` for the card badge. Capped,
 * so a chatty long-running session can't grow it unbounded (Rule 5).
 */
const overseerAudit = new OverseerAuditRing();
/**
 * Debounce the per-session Overseer-activity push so a burst of tool calls
 * coalesces into one renderer update (the badge only shows counts, so it never
 * needs every intermediate). Keyed by session; the trailing edge sends the
 * current rollup. Mirrors the agent-status debounce already on the hot path.
 */
const overseerActivityTimers = new Map<string, NodeJS.Timeout>();
function pushOverseerActivity(sessionId: string): void {
  if (overseerActivityTimers.has(sessionId)) return; // a trailing send is already armed
  const timer = setTimeout(() => {
    overseerActivityTimers.delete(sessionId);
    const rollup = overseerAudit.rollup(sessionId);
    if (rollup) safeSend(IPC.terminals.onOverseerActivity, rollup);
  }, 250);
  overseerActivityTimers.set(sessionId, timer);
}
/**
 * Agent Heartbeat: nudges an opted-in, non-background agent to keep going when
 * it sits idle for the configured delay (types the configured message into the
 * session, submitted like an inbox reply). Gated by the `heartbeatEnabled`
 * master switch and the per-session `heartbeat` flag; a runaway cap
 * auto-disables it and notifies. All collaborators injected so the timer logic
 * stays Electron-free and unit-testable (see {@link HeartbeatService}).
 */
const heartbeat = new HeartbeatService({
  isEnabled: () => store.getConfig().heartbeatEnabled === true,
  getSession: (sessionId) => {
    const s = ptys.getSession(sessionId);
    // An agent that is wrapping up belongs to that close: no nudge, armed or new, may type into it.
    return s && !wrapUpClose.isWrappingUp(sessionId)
      ? {
          heartbeat: s.heartbeat,
          scheduled: s.scheduled,
          headless: s.headless,
          status: s.status,
          projectId: s.projectId,
          title: s.title,
          liveSubagents: agentStatus.subagents(sessionId)
        }
      : null;
  },
  delaySeconds: () => store.getConfig().heartbeatDelaySeconds ?? HEARTBEAT_DEFAULTS.delaySeconds,
  maxNudges: () => store.getConfig().heartbeatMaxNudges ?? HEARTBEAT_DEFAULTS.maxNudges,
  message: () => {
    const m = store.getConfig().heartbeatMessage;
    return m && m.trim() ? m : HEARTBEAT_DEFAULTS.message;
  },
  reply: (sessionId, text) => ptys.reply(sessionId, text),
  setHeartbeat: (sessionId, on) => {
    ptys.setHeartbeat(sessionId, on);
  },
  pushInbox: (input) => {
    void inboxStore.append(input).catch((err) => logMainError('heartbeat pushInbox', err));
  },
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle)
});
/** Resume after API errors by user rule (Settings → Agents). Absent config = off. */
const apiErrorResume = createApiErrorResume({ getConfig: () => store.getConfig(), ptys, agentStatus, inboxStore, suppressesInteractiveBlocked, logMainError });
/**
 * Autonomous team runs: orchestrator + workers driven toward a goal until the
 * orchestrator declares done (it ends its own session via
 * close_session_with_summary). The supervisor nudges idle agents and enforces
 * the max-rounds / timeout backstops. Injected deps keep it Electron-free and
 * unit-testable. Subscribed once here at init (Rule 3); released on run stop and
 * on pty exit.
 */
export const autonomousRuns = new AutonomousRunSupervisor({
  reply: (sessionId, text) => ptys.reply(sessionId, text),
  closeSession: (sessionId) => {
    if (!ptys.getSession(sessionId)) return false;
    ptys.close(sessionId);
    return true;
  },
  pushInbox: (input) => {
    void inboxStore.append(input).catch((err) => logMainError('autonomous pushInbox', err));
  },
  nudgeDelaySeconds: () =>
    store.getConfig().autonomousNudgeDelaySeconds ?? AUTONOMOUS_DEFAULTS.nudgeDelaySeconds,
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle)
});
autonomousRuns.on('changed', () => {
  safeSend(IPC.autonomousRuns.onChanged, autonomousRuns.list());
});
/**
 * The foreground/active tab id, reported by the renderer over
 * `terminals.setActiveSession`. Advisory ONLY — auto-close-idle reads it to
 * SPARE the tab the user is currently viewing; it can never authorize a close,
 * so a stale/forged value from the untrusted renderer is harmless (Rule 1).
 */
let activeForegroundSessionId: string | null = null;
/**
 * The set of favorite (starred/followed) agent keys, reported by the renderer
 * over `terminals.setFavorites`. Keyed the same way the renderer persists them
 * ({@link favoriteKey}: the stable `claudeSessionId` when present, else the
 * session id), so it reattaches across a restore. Advisory ONLY — auto-close-idle
 * reads it to SPARE a pinned agent; it can never authorize a close, so a
 * stale/forged value from the untrusted renderer is harmless (Rule 1).
 */
let favoriteAgentKeys = new Set<string>();
/**
 * Cache of each session's most recent idle-triage verdict, fed off the same
 * `triage` edge that drives the live badge. Auto-close reads it at fire time to
 * decide — at zero token cost — whether the agent had parked a question worth
 * turning into a durable follow-up before the silent close. Bounded (FIFO) so a
 * long-lived, many-session run can't grow it unbounded (Rule 5); an entry is
 * dropped on pty exit alongside the other per-session state.
 */
const lastTriageBySession = new Map<string, IdleTriageResult>();
const TRIAGE_CACHE_CAP = 200;

/**
 * Latest auto-title per live session (the OSC `✳ summary` idle title, or the
 * LLM tab-namer / `/rename` title — whichever last flowed through the `onTitle`
 * channel). Snapshotted onto an inbox entry's `origin.title` at push time so the
 * inbox can name the originating task even after the tab dies. Display-only,
 * bounded like the triage cache, and dropped on pty exit.
 */
const lastTitleBySession = new Map<string, string>();
const TITLE_CACHE_CAP = 400;

/**
 * Isolated worktrees minted for a session, so the `exit` handler can prune them
 * after the session is gone. Keyed by session id → the resolved worktree + the
 * owning project's root (needed to run `git worktree remove` from the repo).
 * Populated in {@link createTerminalConfined} for a worktree launch, consumed +
 * dropped on pty exit (Rule 3). Bounded like the other per-session caches.
 */
const worktreeBySession = new Map<string, { worktree: SessionWorktree; projectPath: string }>();
const pendingWorktreeUsers = new Map<string, number>();
/** Managed Environment occupancy for CLI Agent New worktree / reuse / personal. */
const environmentBySession = new Map<string, string>();

function worktreeUseKey(path: string): string {
  return path;
}

function reserveWorktree(path: string): () => void {
  const key = worktreeUseKey(path);
  pendingWorktreeUsers.set(key, (pendingWorktreeUsers.get(key) ?? 0) + 1);
  return () => {
    const next = (pendingWorktreeUsers.get(key) ?? 1) - 1;
    if (next > 0) pendingWorktreeUsers.set(key, next);
    else pendingWorktreeUsers.delete(key);
  };
}

function worktreeInUse(path: string): boolean {
  return (pendingWorktreeUsers.get(worktreeUseKey(path)) ?? 0) > 0
    || [...worktreeBySession.values()].some((rec) => rec.worktree.path === path);
}
function cacheSessionTitle(sessionId: string, title: string): void {
  const t = title.trim();
  if (!t) return;
  lastTitleBySession.delete(sessionId);
  lastTitleBySession.set(sessionId, t);
  if (lastTitleBySession.size > TITLE_CACHE_CAP) {
    const oldest = lastTitleBySession.keys().next().value;
    if (oldest !== undefined) lastTitleBySession.delete(oldest);
  }
}

/**
 * Name a tab from its opening instruction via `runTabNamerOnce` (`builtin:tab-namer`).
 * Shared by the Claude `UserPromptSubmit` hook route AND the OpenCode spawn-time
 * trigger (OpenCode has no hook surface to deliver this over — see CLAUDE.md's
 * harness-provider notes — so main fires it directly from the prompt text it
 * already has at spawn). One-shot per session via `llmNamedSessions`; safe to
 * call repeatedly (bails once fired, until the call resolves failed/thrown and
 * releases the guard for a retry).
 */
function fireTabNamer(sessionId: string, text: string): void {
  if (store.getConfig().autoRenameTabs === false) return;
  const session = ptys.getSession(sessionId);
  if (!session || session.status === 'exited') return;
  if (session.profile === 'shell') return;
  void runTabNamerOnce({
    id: sessionId,
    prompt: text,
    namedIds: llmNamedSessions,
    enabled: true,
    getEntry: (id) => promptRegistry.get(id),
    run: (entry, vars, dedupeKey) => llmService.run(entry, vars, dedupeKey),
    stillLive: () => Boolean(ptys.getSession(sessionId)),
    onError: (err) => logMainError('tab-namer', err)
  }).then((title) => {
    if (!title) return;
    cacheSessionTitle(sessionId, title);
    safeSend(IPC.terminals.onTitle, sessionId, title, 'llm');
  });
}

async function nameTeamExecution(launchId: string, objective: string, explicitTitle?: string, sourceTexts?: readonly (string | undefined)[]): Promise<string> {
  const { prompt, fallbackTitle: fallback } = teamRunNamerInput(objective, sourceTexts);
  const title = await resolveNamedTitle({
    id: launchId,
    prompt,
    namedIds: llmNamedSessions,
    enabled: store.getConfig().autoRenameTabs !== false,
    explicitTitle,
    fallbackTitle: fallback,
    getEntry: (id) => promptRegistry.get(id),
    run: (entry, vars, dedupeKey) => llmService.run(entry, vars, dedupeKey),
    onError: (err) => logMainError('team-run-namer', err)
  });
  return title.slice(0, 256);
}
/**
 * Host-resolved resume coordinates for an inbox entry (Rule 1) — the shared
 * implementation behind `inbox_push`'s `resolveOrigin` and the auto-report
 * linker, both of which need to stamp an entry with the SAME origin shape a
 * manual push would carry. Resolved from the live pty; null when the session
 * is unknown or isn't a resumable claude tab.
 */
function resolveInboxOrigin(sessionId: string): InboxOrigin | null {
  const s = ptys.getSession(sessionId);
  if (!s) return null;
  const title = lastTitleBySession.get(sessionId)?.trim() || undefined;
  return {
    claudeSessionId: s.claudeSessionId,
    profile: s.profile,
    personaId: s.personaId,
    cwd: s.cwd,
    ...(title ? { title } : {})
  };
}
/** Cap on a single menu-bar light reply — one short answer, not a paste dump. */
const MENUBAR_REPLY_MAX_CHARS = 2000;
function cacheTriage(result: IdleTriageResult): void {
  // Refresh-in-place keeps insertion order stable; a genuinely new key that
  // overflows the cap evicts the oldest (first inserted).
  lastTriageBySession.delete(result.sessionId);
  lastTriageBySession.set(result.sessionId, result);
  if (lastTriageBySession.size > TRIAGE_CACHE_CAP) {
    const oldest = lastTriageBySession.keys().next().value;
    if (oldest !== undefined) lastTriageBySession.delete(oldest);
  }
}
/**
 * Auto-close idle agents (OFF by default; one-click master toggle). Closes an
 * opted-in fleet's non-background, non-delegating agents after they sit idle for
 * the configured dwell — silently, but only after turning any parked question
 * into a durable follow-up via the cached idle-triage verdict, so the user never
 * loses an agent that was waiting on them. All collaborators injected so the
 * timer logic stays Electron-free and unit-testable (see {@link AutoCloseIdleService}).
 */
const autoCloseIdle = new AutoCloseIdleService({
  isEnabled: () => store.getConfig().autoCloseIdleEnabled === true,
  delayMinutes: () => store.getConfig().autoCloseIdleMinutes ?? AUTO_CLOSE_IDLE_DEFAULTS.minutes,
  getSession: (sessionId) => {
    const s = ptys.getSession(sessionId);
    return s
      ? {
          status: s.status,
          projectId: s.projectId,
          title: s.title,
          profile: s.profile,
          scheduled: s.scheduled,
          headless: s.headless,
          liveSubagents: agentStatus.subagents(sessionId),
          lastInputAt: s.lastInputAt,
          cohortRole: s.cohort?.role
        }
      : null;
  },
  activeSessionId: () => activeForegroundSessionId,
  // Starred agents are pinned by the user, so the idle timer never reclaims them.
  // Resolve the session's persisted favorite key (stable `claudeSessionId` when
  // present, else the session id — mirrors the renderer's `favoriteKey`) and
  // check it against the renderer-reported star set. Advisory / spare-only.
  isFavorite: (sessionId) => {
    const s = ptys.getSession(sessionId);
    if (!s) return false;
    // An agent that rests on an API error hasn't finished; spare it until its next turn.
    return favoriteAgentKeys.has(s.claudeSessionId ?? sessionId) || apiErrorResume.restedOnApiError(sessionId) || wrapUpClose.isWrappingUp(sessionId);
  },
  now: () => Date.now(),
  // Expected close ⇒ exit code 0 (this was the app's decision, not a crash).
  closeSession: (sessionId) => ptys.closeExpected(sessionId),
  // Best-effort, zero-token: re-run the idle→follow-up bridge from the cached
  // verdict so a parked question survives the close. createFromIdle dedups on
  // (session, open question), so calling it again is idempotent.
  preserveParkedQuestion: async (sessionId) => {
    const verdict = lastTriageBySession.get(sessionId);
    if (!verdict || verdict.resolution !== 'awaiting-reply') return false;
    try {
      return (await followups.createFromIdle(verdict)) != null;
    } catch (err) {
      logMainError('autoCloseIdle preserveParkedQuestion', err);
      throw err;
    }
  },
  pushInbox: (input) => {
    void inboxStore.append(input).catch((err) => logMainError('autoCloseIdle pushInbox', err));
  },
  // OFF by default: an idle auto-close doesn't drop an inbox breadcrumb unless the
  // user opts in (a preserved parked question still surfaces regardless). Read live.
  shouldNotifyInbox: () => store.getConfig().autoCloseIdleNotifyInbox === true,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle)
});
/**
 * Agent mesh mail-drain: on the idle/done edge, nudge an agent to read any
 * queued peer messages it was sent while busy (it would otherwise never know to
 * call `agent_inbox`). Announce-only — the {@link agentMessageLog} queue stays
 * authoritative; this just injects "you have N unread, run agent_inbox". Driven
 * off the same resolved-state edge as idle-triage/heartbeat below.
 */
const mailDrain = new AgentMailDrainService({
  // Queued peer mail waits while the agent wraps up, and is delivered later if it stays open.
  pending: (sessionId) => wrapUpClose.isWrappingUp(sessionId)
    ? []
    : agentMessageLog.pull(sessionId).map((m) => ({ id: m.id, fromHandle: m.fromHandle })),
  reply: (sessionId, text) => ptys.reply(sessionId, text)
});
  const executionDeliveryDrain = new ExecutionDeliveryDrainService({
  pending: async (sessionId) => {
    const session = ptys.getSession(sessionId);
    const cohort = session?.cohort;
    const modern = !session ? (await teamLifecycle.list()).flatMap(record => record.state === 'active' ? record.workers : [])
      .find(worker => worker.transport === 'MODERN' && worker.threadId === sessionId && worker.bindingState === 'BOUND') : undefined;
    const projectId = session?.projectId ?? modern?.projectId;
    const executionId = cohort?.executionId ?? modern?.modernContext?.executionId;
    const slotId = cohort?.slotId ?? modern?.slotId;
    if (!projectId || !executionId || !slotId) return [];
    const record = await executionStore.getInProject(projectId, executionId);
    return (record?.deliveries ?? [])
      .filter((delivery) => delivery.slotId === slotId && delivery.state === 'PENDING')
      .map((delivery) => ({ id: delivery.id, executionId: record!.id, attempt: delivery.attempt, manualRetryCount: delivery.manualRetryCount }));
  },
  isRestful: sessionId => {
    const status = modernMemberStatus.get(sessionId);
    return status ? status.live && status.status === 'idle' && !status.hasPendingInteraction : isRestfulAgentState(agentStatus.get(sessionId));
  },
  canSteer: sessionId => {
    const status = modernMemberStatus.get(sessionId);
    return !!status?.live && status.status === 'active' && !status.hasPendingInteraction;
  },
  reply: replyToSquadMemberForDrain,
  onStalled: async (_sessionId, deliveries) => {
    const executionIds = [...new Set(deliveries.map(delivery => delivery.executionId))];
    for (const executionId of executionIds) {
      await squadExecutionService.announceDeliveryStall(executionId, deliveries.filter(delivery => delivery.executionId === executionId).map(delivery => delivery.id));
    }
  },
  isReplyIdempotent: sessionId => !ptys.getSession(sessionId)
});
let stopAgentSoundEvents: (() => void) | undefined;
const agentSoundFiles = new AgentSoundFiles(join(app.getPath('userData'), 'notification-sounds'));
const agentSounds = new AgentSounds({
  config: () => store.getConfig(),
  play: (kind, volume) => {
    const win = unscopedWindow() ?? [...windows.values()].find(({ win }) => !win.isDestroyed() && !win.webContents.isDestroyed())?.win;
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      const clip = agentSoundFiles.current(kind);
      win.webContents.send(IPC.app.onAgentSound, kind, volume, ...(clip ? [clip] : []));
    }
  }
});

/**
 * Keep-awake: hold a `prevent-app-suspension` power-save block while any agent
 * is actively `working`, so locking the Mac (which doesn't kill us) can't let
 * the system idle-sleep out from under an in-flight turn. Driven off the same
 * resolved-status edge as the add-ons above; released (after a grace window)
 * once every agent goes quiet, and on app teardown (Rule 3 — see before-quit).
 */
const keepAwake = new KeepAwakeService({
  // Default ON: absent config ⇒ keep awake. Only an explicit `false` disables it.
  isEnabled: () => store.getConfig().keepAwakeWhileWorking !== false,
  startBlocker: () => powerSaveBlocker.start('prevent-app-suspension'),
  stopBlocker: (id) => {
    // stop() warns if the id is already stopped; guard so a raced release is silent.
    if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id);
  },
  graceMs: () => KEEP_AWAKE_DEFAULT_GRACE_MS,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle),
  onChange: (active) =>
    console.log(`[keep-awake] ${active ? 'engaged — Mac will not idle-sleep' : 'released'}`)
});
/**
 * Close-idle work summary (optional step of the Agents board's Close-idle
 * action). Independent of the idle-triage add-on above: it runs a fresh
 * `builtin:close-summary` micro-call per agent at close time, folds them into
 * one inbox entry, and re-confines every renderer-supplied session id to the
 * target project before reading its transcript (CLAUDE.md #1). Injected deps so
 * the orchestration stays Electron-free and unit-testable.
 */
const closeSummary = new CloseSummaryService({
  getSession: (sessionId) => {
    const s = ptys.getSession(sessionId);
    return s
      ? {
          projectId: s.projectId,
          profile: s.profile,
          cwd: s.cwd,
          claudeSessionId: s.claudeSessionId,
          openCodeSessionId: s.openCodeSessionId,
          createdAt: s.createdAt,
          title: s.title
        }
      : null;
  },
  hasTranscript: (profile) => providerCapabilities(profile as LaunchProfileId).hasTranscript,
  readLastTurn: (ref) => transcriptSource.readLastTurn(ref),
  runSummary: (lastTurn, dedupeKey) => {
    const entry = promptRegistry.get('builtin:close-summary');
    if (!entry) {
      return Promise.resolve({
        ok: false,
        text: '',
        error: 'no close-summary prompt',
        provider: 'claude-cli',
        ms: 0
      });
    }
    return llmService.run(entry, { lastTurn }, dedupeKey);
  },
  runTurnSummary: (lastTurn, dedupeKey) => {
    const entry = promptRegistry.get('builtin:turn-summary');
    if (!entry) {
      return Promise.resolve({
        ok: false,
        text: '',
        error: 'no turn-summary prompt',
        provider: 'claude-cli',
        ms: 0
      });
    }
    return llmService.run(entry, { lastTurn }, dedupeKey);
  },
  readDigest: (ref) => transcriptSource.readDigest(ref),
  runSessionSummary: (digest, dedupeKey) => {
    const entry = promptRegistry.get('builtin:session-summary');
    if (!entry) {
      return Promise.resolve({
        ok: false,
        text: '',
        error: 'no session-summary prompt',
        provider: 'claude-cli',
        ms: 0
      });
    }
    return llmService.run(entry, { digest }, dedupeKey);
  },
  appendInbox: (input) =>
    inboxStore
      .append({
        projectId: input.projectId,
        projectLabel: input.projectLabel,
        sessionId: input.sessionId,
        comments: input.comments
      })
      .then((e) => ({ id: e.id })),
  projectLabel: (projectId) => store.listProjects().find((p) => p.id === projectId)?.name,
  log: logMainError,
  // Used only by summarizeAndClose (the CLI `term close-summary` path). Same
  // close primitive the control plane / IPC use; returns false on an unknown id.
  closeTerminal: (sessionId) => {
    if (!ptys.getSession(sessionId)) return false;
    ptys.close(sessionId);
    return true;
  },
  // Used only by summarizeAndFollowUp (the Agents view's "Close & follow up").
  // Origin/session are host-stamped here (Rule 1) — the follow-up is attributed
  // to the agent being closed, not agent free-text. `note` kind: it's an
  // informational reminder about work left, not a live question awaiting reply.
  createFollowUp: async ({ projectId, sessionId, title, detail }) => {
    try {
      const f = await followups.create({
        projectId,
        title,
        detail,
        kind: 'note',
        origin: { source: 'agent', sessionId },
        sessionId,
        scope: { projectId }
      });
      return f.id;
    } catch (err) {
      logMainError('closeSummary createFollowUp', err);
      return null;
    }
  }
});
/** "Wrap up before closing" (Experimental): asks resting Claude agents to wrap up before Close with follow-up. */
const wrapUpClose = createWrapUpClose({ store, ptys, agentStatus, closeSummary, providerCapabilities, isRemoteSession: isTrueSshRemoteSession, suppressesInteractiveBlocked });
const threadPeerRuntime = createThreadPeerRuntime({ serverUrl: productServerUrl, credential: ensureProductServerCredential,
  store, ptys, teamLaunchSessions, registry: agentRegistry, log: agentMessageLog, agentStatus, wrapUpClose });
/** Backs the Inbox "AI Summary" card — reads main's own inbox store (the source
 *  of truth, not the renderer's filtered view) and runs the
 *  `builtin:inbox-summary` micro-call to distill a standup-style digest, whole
 *  or scoped to one project. Deps injected so it stays Electron-free + testable. */
const inboxSummary = new InboxSummaryService({
  readEntries: async (projectId, limit) => {
    const { entries } = await inboxStore.read({
      limit,
      ...(projectId ? { projectId } : {})
    });
    return entries;
  },
  runSummary: (entries, dedupeKey) => {
    const entry = promptRegistry.get('builtin:inbox-summary');
    if (!entry) {
      return Promise.resolve({
        ok: false,
        text: '',
        error: 'no inbox-summary prompt',
        provider: 'claude-cli',
        ms: 0
      });
    }
    // The service collapses every failure into a generic "summary-failed" the
    // card shows as "Couldn't generate a summary right now." Log the REAL reason
    // here (timeout / non-zero exit / auth) so an intermittent failure is
    // diagnosable instead of silently swallowed.
    return llmService.run(entry, { entries }, dedupeKey).then((r) => {
      if (!r.ok) logMainError('inbox-summary', `${r.error ?? 'unknown'} (${r.ms}ms)`);
      return r;
    });
  },
  requestIdentity: (entries) => {
    const entry = promptRegistry.get('builtin:inbox-summary');
    return entry ? llmService.requestIdentity(entry, { entries }) : '';
  },
  memo: microCallMemo,
  runDetailedSummary: (entries, dedupeKey) => {
    const entry = promptRegistry.get('builtin:inbox-summary-detailed');
    if (!entry) {
      return Promise.resolve({
        ok: false,
        text: '',
        error: 'no inbox-summary-detailed prompt',
        provider: 'claude-cli',
        ms: 0
      });
    }
    return llmService.run(entry, { entries }, dedupeKey).then((r) => {
      if (!r.ok) logMainError('inbox-summary-detailed', `${r.error ?? 'unknown'} (${r.ms}ms)`);
      return r;
    });
  },
  projectLabel: (projectId) => store.listProjects().find((p) => p.id === projectId)?.name,
  // Rule-1 trust seam for click-to-spawn: map a model-echoed project NAME to a
  // canonical id against main's own list (case-insensitive, exact match on name),
  // or null when nothing matches — a hallucinated/stale name gets no spawn.
  resolveProjectByName: (name) => {
    const needle = name.trim().toLowerCase();
    if (!needle) return null;
    const match = store.listProjects().find((p) => p.name.trim().toLowerCase() === needle);
    return match?.id ?? null;
  }
});
/** Backs the Usage / cost dashboard (WARP R2 B7). Aggregates a privacy-safe
 *  {@link UsageSummary} across all registered projects from their Claude
 *  transcripts — a main-only read (Rule 1) that maps each project's registered
 *  (already-confined) path to its transcript stats. Bounded per Rule 5 (project
 *  / per-project session / total-transcript caps inside the service). Deps
 *  injected so it stays Electron-free + testable; never throws. This PR wires
 *  only the data layer — the renderer view lands in a follow-up. */
const usageService = new UsageService({
  listProjects: () => store.listProjects().map((p) => ({ id: p.id, name: p.name, path: p.path })),
  listSessions: (projectPath) => listClaudeSessions(projectPath),
  readStats: (projectPath, sessionId) => {
    const path = transcriptPath(projectPath, sessionId);
    return path ? readSessionStats(path) : Promise.resolve(null);
  },
  log: (msg) => console.log(`[main] ${msg}`)
});
/** Backs the OPTIONAL "Routine" feed-noise demotion (Settings → Experimental →
 *  off by default; the IPC handler also re-checks the flag). Reads main's own
 *  inbox store, gates to comment-only report candidates, runs the
 *  `builtin:feed-noise-classifier` micro-call, and returns the ids to fold.
 *  Deps injected; never throws (a failure yields an empty demotion set). */
const feedNoiseClassifier = new FeedNoiseClassifier({
  readEntries: async (projectId, limit) => {
    const { entries } = await inboxStore.read({ limit, ...(projectId ? { projectId } : {}) });
    return entries;
  },
  runClassify: (entries, dedupeKey) => {
    const entry = promptRegistry.get('builtin:feed-noise-classifier');
    if (!entry) {
      return Promise.resolve({
        ok: false,
        text: '',
        error: 'no feed-noise-classifier prompt',
        provider: 'claude-cli',
        ms: 0
      });
    }
    return llmService.run(entry, { entries }, dedupeKey).then((r) => {
      if (!r.ok) logMainError('feed-noise-classifier', `${r.error ?? 'unknown'} (${r.ms}ms)`);
      return r;
    });
  },
  requestIdentity: (entries) => {
    const entry = promptRegistry.get('builtin:feed-noise-classifier');
    return entry ? llmService.requestIdentity(entry, { entries }) : '';
  },
  memo: microCallMemo
});
/** The "Approve for me" reviewer — a fail-closed micro-call that may downgrade an
 *  otherwise-denied extension capability request to auto-approve. DI + never-throws,
 *  the same shape as {@link feedNoiseClassifier}; wired into the permission broker
 *  below via {@link ReviewerBroker}. */
const reviewerApproval = new ReviewerApprovalService({
  runReview: (req, dedupeKey) => {
    const entry = promptRegistry.get('builtin:approve-reviewer');
    if (!entry) {
      return Promise.resolve({
        ok: false,
        text: '',
        error: 'no approve-reviewer prompt',
        provider: 'claude-cli',
        ms: 0
      });
    }
    return llmService
      .run(entry, { summary: req.summary, permission: req.permission, moduleId: req.moduleId }, dedupeKey)
      .then((r) => {
        if (!r.ok) logMainError('approve-reviewer', `${r.error ?? 'unknown'} (${r.ms}ms)`);
        return r;
      });
  }
});
promptRegistry.on('changed', () => reviewerApproval.clear());
let activeClaudeBinary: string | undefined;
function invalidateLlmReuse(): void {
  llmService.invalidateProviderIdentity();
  microCallMemo.clear();
  reviewerApproval.clear();
}
function refreshLlmReuseForProviderConfig(): void {
  const next = mainClaudeBinary(store.getConfig());
  if (activeClaudeBinary !== undefined && activeClaudeBinary !== next) invalidateLlmReuse();
  activeClaudeBinary = next;
}
/** Per-project Activity Feed — the PERSISTED slice (git commits + extension /
 *  project lifecycle) that has no other durable home. All other feed events are
 *  DERIVED live by {@link FeedService} from the inbox / followups / goals /
 *  library stores, so nothing is duplicated. Emits `'changed'` per projectId. */
const feedStore = new ProjectFeedStore({
  projects: () => store.listProjects(), primaryHostId: () => localHostId(),
  request: request => {
    if (!runtimeSupervisor) throw new Error('Activity feed runtime is unavailable');
    return runtimeSupervisor.projectFeed(request);
  },
  log: logMainError
});
/** Assembles a project's feed on demand: persisted slice + derived milestones +
 *  on-demand `git log` snapshot → merged, sorted newest-first, paginated. Reads
 *  main's own stores (Rule 1); never throws. */
const feedService = new FeedService({
  store: feedStore,
  readInbox: async (projectId, limit) => {
    const { entries } = await inboxStore.read({ limit, projectId });
    return entries;
  },
  listFollowups: () => followups.list(),
  listGoals: () => goals.list(),
  listLibrary: async () => {
    if (!runtimeSupervisor) throw new Error('Library runtime is unavailable');
    return runtimeSupervisor.libraryDocument({ action: 'list' }) as Promise<import('@zana-ai/zcc-domain/product').LibraryDoc[]>;
  },
  getRecentCommits: (projectId, limit) => {
    if (!runtimeSupervisor) throw new Error('Project history runtime is unavailable');
    return runtimeSupervisor.projectHistory({ projectId, limit });
  },
  resolveProject: (projectId) => {
    const p = store.listProjects().find((proj) => proj.id === projectId);
    return p ? { name: p.name } : undefined;
  },
  logger: logMainError
});
/** Backs the Feed "recap" card — reads main's own feed (via {@link feedService})
 *  and runs the `builtin:feed-digest` micro-call. Deps injected; never throws. */
const feedSummary = new FeedSummaryService({
  readEvents: async (projectId, limit) => {
    const page = await feedService.list(projectId, { limit });
    return page.events;
  },
  runSummary: (entries, dedupeKey) => {
    const entry = promptRegistry.get('builtin:feed-digest');
    if (!entry) {
      return Promise.resolve({
        ok: false,
        text: '',
        error: 'no feed-digest prompt',
        provider: 'claude-cli',
        ms: 0
      });
    }
    return llmService.run(entry, { entries }, dedupeKey);
  },
  requestIdentity: (entries) => {
    const entry = promptRegistry.get('builtin:feed-digest');
    return entry ? llmService.requestIdentity(entry, { entries }) : '';
  },
  memo: microCallMemo
});
/** Stamp a greenfield feed event (project / extension lifecycle) into the
 *  persisted slice. Best-effort + idempotent via dedupeKey — a write failure or
 *  duplicate is a no-op, never a thrown error into the calling IPC handler. */
function stampFeedEvent(
  projectId: string,
  kind: FeedEventInput['kind'],
  title: string,
  dedupeKey: string,
  detail?: string
) {
  try {
    void feedStore.append({ projectId, kind, ts: Date.now(), title, detail, dedupeKey }).catch(error => logMainError('stampFeedEvent', error));
  } catch (err) {
    logMainError('stampFeedEvent', err);
  }
}
/** Latest discovered runtime extensions; refreshed on boot + enable/disable.
 *  Declared early so the persona/team registry can resolve an extension's title
 *  from its id at registration time. */
let extensionEntries: ExtensionEntry[] = [];
/** Disk-extension spawn specs from the last load, keyed by id — retained so a
 *  single extension can be relaunched (teardown + respawn its child) without a
 *  full re-discovery. Refreshed on every loadExtensions. */
const diskSpecsById = new Map<string, DiskExtensionSpec>();
// Shared in-memory registry for extension-contributed personas/teams (design
// §3a). Both module hosts write to it (keyed by the authenticated moduleId);
// the persona/team stores read from it and re-emit `changed` on (de)registration.
const personaTeamRegistry = new PersonaTeamRegistry(() => extensionEntries);
const sshHostProviderRegistry = new SshHostProviderRegistry();
const personas = new PersonaStore(() => localMetadataStore.listProjects(), personaTeamRegistry, () => projectCatalogs.sources('personas'), () => store.listProjects().map(project => project.id));
const teams = new TeamStore(() => localMetadataStore.listProjects(), personaTeamRegistry, () => projectCatalogs.sources('teams'), () => store.listProjects().map(project => project.id));
teams.setPersonaRoleLookup((personaId) => personas.list().find((persona) => persona.id === personaId)?.roles);

// --- microVM playground pool (Rule 3/7) ------------------------------------
// A host-managed pool of persistent, isolated microVM guests a NATIVE agent
// drives from OUTSIDE via the `microvm_exec` MCP tool (clone/build/run untrusted
// code in a VM with no host filesystem access). Constructed ONCE here; disposed
// on shutdown. The SDK is confined to `microvm/pool.ts` (Rule 7) and loaded
// lazily, so an Intel Mac / addon-less build never touches it — the pool just
// fails closed. `enabled` re-reads the live config each call so the Settings
// toggle takes effect without a restart; `platformSupported` gates before any
// SDK load.
const microVmPool = new MicroVmPool({
  enabled: () => store.getConfig().microVmEnabled === true,
  platformSupported: microVmPlatformSupported,
  log: logMainError
});

// Host-managed live-stream relay backs the brokered `ctx.stream` capability.
// Its endpoint registry remains host-owned so extensions cannot name arbitrary
// sockets or URLs; it is empty until core exposes another approved transport.
const streamSink = {
  frame: (subId: string, frame: unknown) => safeSend(IPC.modules.streamFrame, subId, frame),
  done: (subId: string, reason: { ok: boolean; error?: string }) =>
    safeSend(IPC.modules.streamDone, subId, reason)
};
const streamRelay = new StreamRelay({
  endpoints: [],
  sink: streamSink,
  log: logMainError
});
const moduleHost = new MainModuleHost({
  log: logMainError,
  // Back the built-in `ctx.resolveProjectRoot` confinement gate (A3).
  listProjects: () => store.listProjects(),
  home: app.getPath('home'),
  // Back `ctx.personas` / `ctx.teams` for the in-process built-in tier. The host
  // stamps provenance from `mod.id` (never self-declared); cleared on teardown.
  registry: personaTeamRegistry,
  // Back the generic built-in `ctx.summarizeSession`.
  // Confinement (CLAUDE.md #1): resolve the supplied id to a LIVE session and
  // take projectId FROM that session — never from the caller — then summarizeTurn
  // re-confines before reading. An unknown id → {ok:false}, never a read.
  summarizeSession: async (sessionId) => {
    const s = ptys.getSession(sessionId);
    if (!s) {
      console.log(`[summarizeSession] session=${sessionId.slice(0, 8)} → no live session`);
      return { ok: false };
    }
    console.log(
      `[summarizeSession] session=${sessionId.slice(0, 8)} project=${s.projectId} ` +
        `profile=${s.profile} claudeSessionId=${s.claudeSessionId ? s.claudeSessionId.slice(0, 8) : 'NONE'} cwd=${s.cwd}`
    );
    const res = await closeSummary.summarizeTurn(s.projectId, sessionId);
    console.log(
      `[summarizeSession] session=${sessionId.slice(0, 8)} → ok=${res.ok} len=${res.text?.length ?? 0}`
    );
    return res;
  }
});
/**
 * Cached consent map (`~/.zcc/extensions/consent.json`), refreshed
 * whenever `extensionEntries` is. The GrantProvider reads it synchronously to
 * intersect declared ∩ consented; `refreshExtensionState()` keeps both in sync.
 */
let consentMap: ConsentMap = {};
// P3-B/P3-D: ENFORCE the declared ExtensionPermission union as deny-by-default
// gates, intersected with what the user CONSENTED to. Built-in MAIN_MODULES
// are TRUSTED → `can()` always allows them (tier on provenance).
// Disk extensions are not registered here; they are broker-gated at runtime.
//
// P3-D FLIP: the granted set is now `declared ∩ consented` (the consent map),
// not bare `declared`. An ext with no consent record → empty effective perms →
// everything denied (and it isn't spawned/mounted in the first place — see the
// loader). The broker / caps / handleBroker / renderer gate are UNCHANGED; only
// this provider changed, exactly as the P3-B seam was designed for.
const builtinIds = new Set<string>(MAIN_MODULES.map((m) => m.id));
const permissionBroker = new PermissionBroker({
  builtinIds,
  grants: (moduleId) => {
    if (builtinIds.has(moduleId)) return null; // built-ins never gated here
    const entry = extensionEntries.find((e) => e.id === moduleId);
    if (!entry || !entry.manifest) return null; // unknown / no manifest → deny
    // Effective granted = declared ∩ consented. No consent → [] → all denied.
    const granted = effectivePermissions(entry.manifest.permissions, consentMap, moduleId);
    return grantFromManifest(granted, entry.manifest.permissionScopes, entry.path);
  },
  audit: (a) =>
    logMainError(
      'permission-audit',
      `${a.allow ? 'ALLOW' : 'DENY'} ${a.moduleId} ${a.permission}${a.scope ? ` ${a.scope}` : ''}`
    )
});
// "Approve for me" gate — a decorator over the deterministic broker. In 'ask'
// (default) / 'fullAccess' mode it is a pure passthrough; in 'approveForMe' it
// may downgrade a narrow, eligible deny to allow on a cached reviewer verdict.
// It NEVER upgrades a hard/structural deny. The mode thunk re-reads config each
// call so a live toggle takes effect without re-wiring (rule 1: main authorizes).
const gatedBroker = new ReviewerBroker(
  permissionBroker,
  () => store.getConfig().reviewerApprovalMode ?? 'ask',
  reviewerApproval
);
// W1-4 trust inversion: the core-owned relay backing `ctx.host.*`. It pushes
// ephemeral shell nudges core→renderer via `IPC.modules.hostCommand`, and holds
// the DURABLE per-module parked-launch queue (Rule 5 bounded, Rule 3 cleared on
// child exit via caps.streamCloseAll). Constructed ONCE here (Rule 3). Park is
// enforced HERE off the authenticated tier — only a built-in may issue an
// immediate launch; a disk ext is always parked (its `autoLaunch` ignored).
const hostCommandRelay = new HostCommandRelay({
  send: (cmd) => safeSend(IPC.modules.hostCommand, cmd),
  isBuiltin: (moduleId) => builtinIds.has(moduleId),
  genId: () => randomUUID(),
  // W1-5 main-reachable confirm/notify fail closed when no window can render the
  // dialog — an unanswerable confirm resolves `false`, never hangs the child.
  canDeliverDialog: () => windows.size > 0,
  showConfirm: async (moduleId, spec) => {
    const parent = BrowserWindow.getFocusedWindow() ?? undefined;
    const options = {
      type: spec.danger ? 'warning' as const : 'question' as const,
      title: spec.title || 'Extension confirmation',
      message: spec.title || 'Extension confirmation',
      detail: `${spec.body ? `${spec.body}\n\n` : ''}Requested by extension: ${moduleId}`,
      buttons: [spec.confirmLabel || 'Confirm', spec.cancelLabel || 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    };
    const result = parent && !parent.isDestroyed()
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    return result.response === 0;
  }
});
// P3-A: untrusted DISK extensions run OUT-OF-PROCESS, one `utilityProcess` each.
// Disk extensions run out-of-process through the broker. The
// process host's storage broker reuses moduleHost's KV store, so disk-ext and
// built-in storage share one on-disk implementation; the anti-spoof guarantee
// is that a disk-ext CHILD reaches storage only via its broker, where the host
// substitutes the authenticated id (`process-host.ts` handleBroker). P3-B: the
// brokered exec/fs/fetch caps are gated against `permissionBroker` keyed by that
// same authenticated id.
let extProcessHost: ExtensionProcessHost;
let moduleRouter: ModuleRouter;
extProcessHost = new ExtensionProcessHost({
  spawn: spawnUtilityChild,
  storage: {
    get: (id, key) => moduleHost.storageGet(id, key),
    set: (id, key, value) => moduleHost.storageSet(id, key, value)
  },
  caps: createBrokerCapabilities(gatedBroker, {
    // Brokered `ctx.stream`: the core-owned relay above owns the live connection;
    // the cap gates (`stream` perm + `streamAllowlist`) and delegates to it. On a
    // child teardown/crash the process host calls `caps.streamCloseAll(id)` →
    // `relay.closeForModule(id)`, releasing every subscription the ext held.
    streamRelay,
    // W1-3 `ctx.emit`: reuse the SAME sink StreamRelay sends through so frames go
    // core→renderer via IPC.modules.streamFrame. The cap namespaces topic to
    // `ext:<moduleId>:<topic>` (authenticated) and bounds frames (≤128KiB, ~50fps).
    sink: streamSink,
    // Epic C brokered `ctx.llm`: reuse the host's own micro-call engine, gated
    // by the global `extensionLlmEnabled` kill switch (ships OFF). The thunk
    // re-reads config so a live toggle flips it without re-wiring the caps.
    llmService,
    llmEnabled: () => store.getConfig().extensionLlmEnabled === true,
    // W1-4 trust inversion `ctx.host.*`: the caps layer gates (session:launch /
    // projects:select) and delegates the renderer-only action to this relay.
    hostCommands: hostCommandRelay,
    remoteDefaults: {
      get: () => {
        const remoteDefaultPath = store.getConfig().remoteDefaultPath;
        return remoteDefaultPath ? { remoteDefaultPath } : {};
      },
      set: (input) => {
        store.setConfig({ remoteDefaultPath: input.remoteDefaultPath });
        const remoteDefaultPath = store.getConfig().remoteDefaultPath;
        return remoteDefaultPath ? { remoteDefaultPath } : {};
      }
    },
    installExtensionFromGit: async ({ url }) => {
      /* v8 ignore next -- SDK git-install capability; gate logic unit-tested in git-install-gate.test.ts */
      assertGitInstallAllowed(store.getConfig().pluginFolderInstallEnabled === true);
      const gitRes = await installFromGit(
        url,
        { onProgress: (line) => safeSend(IPC.extensions.installProgress, line) },
        { reservedIds: builtinIds, log: logMainError }
      );
      if (!gitRes.ok) throw new Error(gitRes.message);
      const rec = await markGit(gitRes.value.id, {
        ...gitRes.value.provenance,
        installedAt: new Date().toISOString()
      });
      if (!rec.ok) {
        await uninstallExtension(gitRes.value.id, { reservedIds: builtinIds, log: logMainError }).catch(() => {});
        throw new Error('Could not record extension provenance');
      }
      extProcessHost.markPendingInstall(gitRes.value.id);
      await runDiskSync();
      return { id: gitRes.value.id };
    },
    // Phase B: brokered `ctx.inbox.push`. Gated by the same `inbox:push` token
    // as the renderer-panel path; `projectExists` re-authorizes the target
    // (Rule 1/2) so a grant to push isn't a grant to target any projectId.
    inbox: { inboxStore, projectExists: (id) => store.listProjects().some((p) => p.id === id) }
  }),
  // Disk-ext persona/team contribution routes here; the host stamps provenance
  // from the authenticated `state.moduleId` bound to the child's port.
  registry: personaTeamRegistry,
  listInstalledExtensions: () =>
    extensionEntries
      .filter((entry) => entry.manifest)
      .map((entry) => ({ id: entry.id })),
  log: logMainError
});
// The single dispatch entry the `modules:call` IPC handler routes through:
// built-in id → in-process moduleHost; disk-ext id → out-of-process child.
moduleRouter = new ModuleRouter(moduleHost, extProcessHost);
// Register (or heal) the dedicated Extensions-category project for a local
// extension and fire the SAME side effects a normal `projects.add` does — the
// cross-store rebinds AND the `projects:onChanged` push so the sidebar shows
// the new "Extensions" group live (createLocal is an extensions IPC, so the
// renderer wouldn't otherwise re-pull the project list). Idempotent: on a
// reload/continue against an already-registered project it's a cheap no-op
// beyond the refresh.
const registerExtensionProject = async (workingDir: string, name: string): Promise<Project> => {
  const projects = runtimeSupervisor
    ? await runtimeSupervisor.listProjects() as Project[]
    : store.listProjects();
  const existed = projects.some((p) => p.path === workingDir);
  const label = `Ext: ${name}`.slice(0, 256);
  // The server add path recognizes well-formed extension sources. Follow it with
  // the explicit category/name projection so the local-source record remains the
  // authority for a self-heal, matching the legacy ensureExtensionProject contract.
  // Never fall back after a runtime error: either server mutation may have committed.
  const project = runtimeSupervisor
    ? await runtimeSupervisor.addProject(workingDir) as Project
    : store.ensureExtensionProject(workingDir, name);
  const categorized = runtimeSupervisor && (project.category !== EXTENSION_PROJECT_CATEGORY || project.name !== label)
    ? await runtimeSupervisor.updateProject(project.id, { category: EXTENSION_PROJECT_CATEGORY, name: label }) as Project | null
    : project;
  if (!categorized) throw new Error('extension project disappeared during registration');
  if (!existed) {
    ensureMcpConfigForProject(categorized.id).catch((err) =>
      logMainError(`ensureMcpConfigForProject(${categorized.id})`, err)
    );
    templates.rebindProjects();
    personas.rebindProjects();
    teams.rebindProjects();
    libraryStore.rebindProjects?.();
    scheduler.rebindWatchers();
    goals.rebindWatchers();
    followups.rebindWatchers();
  }
  safeSend(
    IPC.projects.onChanged,
    runtimeSupervisor ? await runtimeSupervisor.listProjects() as Project[] : store.listProjects()
  );
  return categorized;
};
// Pack a local extension's source working dir + install it through the
// trusted seam + reconcile — the shared tail of `createLocal`, `reinstallLocal`,
// the `install_local_extension` MCP tool, and the hot-reload watcher. One code
// path so the four triggers can't diverge on the actual install mechanics.
const packAndInstallLocal = async (
  id: string,
  workingDir: string
): Promise<Result<{ id: string }>> => {
  const packedId = await readWorkingDirId(workingDir);
  if (packedId !== id) {
    return {
      ok: false,
      code: 'ID_MISMATCH',
      message: `Working dir id "${packedId ?? '(none)'}" does not match "${id}"`
    };
  }
  if (isZccPluginWorkingDir(workingDir)) {
    if (!runtimeSupervisor) {
      return { ok: false, code: 'NO_RUNTIME', message: 'plugin host is unavailable' };
    }
    try {
      await runtimeSupervisor.reloadPlugin(id);
    } catch {
      await runtimeSupervisor.installPlugin(workingDir);
    }
    return { ok: true, value: { id } };
  }
  const packed = await packLocalExtension(workingDir);
  if (!packed.ok) return packed;
  try {
    const installed = await installFromDir(packed.value.stagingDir, {
      reservedIds: builtinIds,
      log: logMainError
    });
    if (!installed.ok) return installed;
    await runDiskSync();
    return installed;
  } finally {
    await rm(packed.value.stagingDir, { recursive: true, force: true }).catch(() => {});
  }
};
// Create a LOCAL (in-app authored) extension. Caller supplies only display
// intent (name/description/kind) — main mints the id and derives every path
// (Rule 1). Flow: mint unique id → scaffold source template into the scratch
// working dir → packAndInstallLocal (SAME manifest/id/api/reserved gates as any
// install) → markLocal → reconcile → register the dedicated Extensions-category
// project. Shared by the `createLocal` IPC handler and the `create_local_extension`
// MCP tool so the two entry points can't diverge. The agent's source dir is
// INERT; only the packed, gate-checked bytes install. Consent still applies (the
// template declares no permissions, so a bare panel installs consent-free;
// adding one later re-prompts).
const createLocalExtension = async (
  req: { name: string; description?: string; kind?: unknown }
): Promise<Result<CreateLocalExtensionResult>> => {
  /* v8 ignore start -- gate covered by built-Electron E2E e2e/create-local-install-policy.spec.ts; logic unit-tested in git-install-gate.test.ts */
  const refusal = createLocalPolicyRefusal(store.getConfig().pluginFolderInstallEnabled === true);
  if (refusal) return refusal;
  /* v8 ignore stop */
  const name = (req?.name ?? '').trim();
  if (!name) return { ok: false, code: 'BAD_NAME', message: 'A name is required' };
  // Mint an id unique against BOTH installed ids and reserved built-ins so it
  // can never shadow a trusted module or collide with an existing install.
  const taken = new Set<string>([...builtinIds, ...extensionEntries.map((e) => e.id)]);
  const id = mintLocalId({ name, taken });
  // Working dir under the scratch workspace — never HOME/a project/~/.zcc.
  const workingDir = workingDirFor(scratchWorkspaceRoot(), id);
  const scaffolded = await scaffoldLocalExtension(workingDir, {
    id,
    name,
    description: req.description,
    // Clamp the caller-supplied kind to a known template (Rule 1).
    kind: clampLocalKind(req.kind)
  });
  if (!scaffolded.ok) return scaffolded;
  const installed = await packAndInstallLocal(id, workingDir);
  if (!installed.ok) return installed;
  // Record the local pointer + mark-install so onInstall fires. Done AFTER
  // install so the freshly-discovered entry is already stamped source:'local'.
  await markLocal(id, workingDir).catch((err) => logMainError(`markLocal ${id}`, err));
  extProcessHost.markPendingInstall(id);
  // A dedicated project rooted at the extension's working dir, grouped under
  // the "Extensions" category so the Creator agent has a stable home (rather
  // than sharing the flat Quick Agent scratch). The dir exists (scaffold
  // mkdir'd it); the working dir is scratch-confined, so the project root is
  // too. Terminal spawn confines cwd to this project root (Rule 2). Wiring +
  // the projects:onChanged push (so the sidebar shows the new "Extensions"
  // group live) go through the shared helper.
  const project = await registerExtensionProject(workingDir, name);
  // Feed: a local extension has a real per-project home (its Extensions-
  // category project), so its lifecycle IS observable in that project's feed.
  // Global (marketplace/bundled/dir) installs have no project home, so they
  // aren't stamped — the feed is strictly per-project (Rule 1).
  stampFeedEvent(
    project.id,
    'extension-installed',
    `Plugin created: ${name}`,
    `extension-installed:${id}`
  );
  return { ok: true, value: { id, workingDir, projectId: project.id } };
};
// Register an already-existing source directory as local authoring source. Both
// the native-folder and repository-clone entry points terminate here so their
// validation, rollback, install, and project-registration behavior stays equal.
const adoptLocalSource = async (workingDir: string): Promise<Result<CreateLocalExtensionResult>> => {
  const id = await readWorkingDirId(workingDir);
  if (!id) {
    return { ok: false, code: 'NO_MANIFEST', message: 'Selected folder has no valid plugin id' };
  }
  if (builtinIds.has(id)) {
    return { ok: false, code: 'RESERVED_ID', message: `"${id}" is a built-in and cannot be imported` };
  }

  // Preserve an existing source pointer if a failed import attempts to adopt a
  // replacement directory for the same installed extension.
  const previous = await getLocalRecord(id);
  const marked = await markLocal(id, workingDir);
  if (!marked.ok) return marked;
  const installed = await packAndInstallLocal(id, workingDir);
  if (!installed.ok) {
    if (previous) await markLocal(id, previous.workingDir).catch(() => {});
    else await clearLocal(id).catch(() => {});
    return installed;
  }

  const name = extensionEntries.find((entry) => entry.id === id)?.manifest?.title ?? id;
  const project = await registerExtensionProject(workingDir, name);
  return { ok: true, value: { id, workingDir, projectId: project.id } };
};
// Hot-reload for a local extension being actively developed: while a live
// terminal session's cwd sits inside its working dir, watch `dist/` and
// auto pack+reinstall on change (reuses packAndInstallLocal — no new install
// logic). Bounded per Rule 5: armed/released per-session via
// onSessionMaybeLocal/onSessionExit inside wireBridgeListeners(), never a
// permanent watch on every scaffolded extension.
const localExtensionWatcher = new LocalExtensionWatcher({
  isEnabled: () => store.getConfig().localExtensionHotReloadEnabled ?? true,
  findLocalRecordByCwd,
  readWorkingDirId,
  reinstall: (id, workingDir) => packAndInstallLocal(id, workingDir),
  onFailure: (id, workingDir, message) => {
    logMainError(`localExtensionWatcher ${id}`, message);
    // Best-effort breadcrumb into the extension's own project (if it has one),
    // mirroring HeartbeatDeps.pushInbox's "silent background action needs a
    // human-visible trace" pattern.
    const project = store.listProjects().find((p) => p.path === workingDir);
    if (!project) return;
    void inboxStore
      .append({
        projectId: project.id,
        subject: `Hot-reload failed — ${project.name}`,
        comments: `**Hot-reload failed** for "${project.name}": ${message}`,
        dedupeKey: `local-extension-hot-reload-failed:${id}`
      })
      .catch((err) => logMainError('localExtensionWatcher pushInbox', err));
  }
});
const skillBundles = new SkillBundlesStore();
const scheduleGroups = new ScheduleGroupsStore();
const skillWatchers: FSWatcher[] = [];
let activeProjectSkillsWatchers: FSWatcher[] = [];
let activeProjectSkillsPath: string | null = null;
let activeProjectSkillsId: string | null = null;
let skillChangeDebounce: NodeJS.Timeout | null = null;
// Hot-reload of disk extensions: a single watcher on ~/.zcc/extensions + its
// debounce timer. Rule #3 — init ONCE at bootstrap (never createWindow), store
// the single handle + timer at module scope, release both on shutdown.
let extensionsWatcher: FSWatcher | null = null;
let extensionsChangeDebounce: NodeJS.Timeout | null = null;
let mcpServer: McpServerHandle | null = null;
let controlPlane: ControlPlaneHandle | null = null;
// Zana Mobile gateway — one instance (Rule 3): started/stopped from the config
// reactor, closed on quit.
const mobileGateway = new MobileGatewayManager({
  dataDir: electronZccDataDir(),
  // Private E2E launches must not compete with the installed app's phone port.
  ...(E2E_LAUNCH && /^\d+$/.test(process.env.ZCC_E2E_MOBILE_PORT ?? '') &&
    Number(process.env.ZCC_E2E_MOBILE_PORT) > 0 && Number(process.env.ZCC_E2E_MOBILE_PORT) <= 65535
    ? { port: Number(process.env.ZCC_E2E_MOBILE_PORT) } : {}),
  connectionStore: new MobileConnectionStore(join(electronZccDataDir(), 'mobile', 'connection.json')),
  devices: new MobileDeviceStore(join(electronZccDataDir(), 'mobile', 'devices.json')),
  // Resolve after the runtime has selected its actual port (including fallback ports).
  upstream: productServerUrl,
  signQueuedSend: signMobileQueuedSend
});
let runtimeSupervisor: RuntimeSupervisor | null = null;
const localHostId = createLocalHostIdResolver({
  supervisorHostId: () => runtimeSupervisor?.hostId,
  devAttach: () => Boolean(process.env.ELECTRON_RENDERER_URL),
  ...createPersistedHostIdDeps(() => resolveZccDataDir(process.env, app.getPath('home')))
});
export function discoveryForRegisteredLaunch(
  supervisor: Pick<RuntimeSupervisor, 'cliDiscovery' | 'hostId'> | null,
  project: Pick<Project, 'id' | 'remote' | 'hostId'>,
  launch: { worktree?: unknown; scratch?: unknown; cwd: string },
  request: Pick<CreateTerminalRequest, 'hostId'>,
  profile: CreateTerminalRequest['profile'],
  nativeAgentDiscoveryEnabled: boolean
) {
  return supervisor && (project.remote ? Boolean(project.hostId) : !launch.worktree && !launch.scratch)
    ? createHostCliDiscovery(rpc => supervisor.cliDiscovery(rpc), {
        projectId: project.id, hostId: project.remote ? project.hostId : request.hostId ?? project.hostId ?? supervisor.hostId,
        ...(project.remote ? {} : { cwd: launch.cwd }), profile,
        nativeAgentDiscoveryEnabled
      })
    : undefined;
}

export function signMobileQueuedSend(threadId: string, itemId: string): string {
  return signUiSend(ensureProductServerCredential(), threadId, itemId, Date.now(), 'mobile-ui');
}
const libraryNotifications = createSnapshotNotifications(async () => {
  if (!runtimeSupervisor) throw new Error('Library runtime is unavailable');
  return runtimeSupervisor.libraryDocument({ action: 'snapshot' }) as Promise<import('@zana-ai/zcc-domain/product').LibrarySnapshot>;
}, snapshot => {
  safeSend(IPC.library.onSnapshotChanged, snapshot);
  if (snapshot.complete) safeSend(IPC.library.onChanged, snapshot.docs);
});
const projectCatalogs = new ProjectCatalogs({
  projects: () => store.listProjects(), primaryHostId: () => localHostId(),
  read: request => {
    if (!runtimeSupervisor) throw new Error('Project catalogue runtime is unavailable');
    return runtimeSupervisor.projectCatalogs(request);
  },
  changed: () => { templates.refresh(); personas.refresh(); teams.refresh(); },
  log: (id, error) => logMainError(`project catalogue ${id}`, error)
});
let metadataProjectSignature = '';
const projectsNotifications = createSnapshotNotifications(async () => {
  if (!runtimeSupervisor) throw new Error('Project runtime is unavailable');
  return runtimeSupervisor.listProjects();
}, projects => {
  const signature = JSON.stringify((projects as Project[]).map(project => [project.id, project.name, project.path, project.hostId]).sort());
  if (signature !== metadataProjectSignature) {
    templates.rebindProjects(); personas.rebindProjects(); teams.rebindProjects();
    libraryStore.rebindProjects?.(); scheduler.rebindWatchers(); goals.rebindWatchers(); followups.rebindWatchers();
    setActiveProjectSkillsWatcher(activeProjectSkillsPath, activeProjectSkillsId);
    void projectCatalogs.refresh();
    metadataProjectSignature = signature;
  }
  safeSend(IPC.projects.onChanged, projects);
});
/** Boot-injected, env-only. Never written to disk, never assigned onto process.env (PTY children inherit that). */
let productServerCredential = '';

function ensureProductServerCredential(): string {
  if (!productServerCredential) {
    const fromEnv = process.env.ZCC_PRODUCT_SERVER_CREDENTIAL;
    productServerCredential =
      typeof fromEnv === 'string' && fromEnv.length >= 32 ? fromEnv : randomBytes(32).toString('hex');
    // Drop the inherited copy so PTY children never see the skip-confirm secret.
    delete process.env.ZCC_PRODUCT_SERVER_CREDENTIAL;
  }
  return productServerCredential;
}

// In development the launcher supplies this to multiple processes. Remove it
// before any main-owned agent/utility can be spawned, not on the first UI click.
ensureProductServerCredential();
const productRouteSquadRuntime = createProductRouteSquadRuntime({
  serverUrl: productServerUrl, credential: ensureProductServerCredential
});
function squadRuntime() {
  return runtimeSupervisor ?? productRouteSquadRuntime;
}
type ObservedMember = SquadMemberStatus & { offeredTo?: string };
const modernMemberStatus = new Map<string, ObservedMember>();

function recoveryMonitor(record: TeamLifecycleRecord, execution: ExecutionRecord) {
  return execution.effectiveOwnerPrincipalIds?.find(id => boundRecoveryMonitor(execution, record, ptys.getSession(id)));
}

// The offer is tied to an active claim, both live seats and one provider request.
// Recompute the same fence when the coordinator answers, including after a restart.
function commandReviewTarget(record: TeamLifecycleRecord, execution: ExecutionRecord, slotId: string) {
  if (record.autonomy === 'supervised' || record.state !== 'active' || execution.state !== 'RUNNING' || record.launchRequestId !== execution.teamLaunchRequestId
    || record.callerPrincipalId !== execution.callerPrincipalId) return;
  const seat = (role: 'orchestrator' | 'worker') => record.workers.find(candidate =>
    candidate.transport === 'MODERN' && candidate.bindingState === 'BOUND' && candidate.process === 'running'
    && !candidate.capacityReleased && candidate.projectId === execution.projectId && candidate.modernContext?.executionId === execution.id
    && candidate.modernContext.role === role && (role === 'worker' ? candidate.slotId === slotId
      : candidate.threadId === record.launchResult.orchestratorSessionId));
  const worker = seat('worker');
  const coordinator = seat('orchestrator');
  const coordinatorId = coordinator?.threadId ?? recoveryMonitor(record, execution);
  const unit = execution.workUnits?.find(candidate => candidate.state === 'CLAIMED' && candidate.assignedSlotId === slotId);
  if (!worker?.threadId || !worker.generation || !coordinatorId || (coordinator && !coordinator.generation) || !unit?.claimId) return;
  const status = modernMemberStatus.get(worker.threadId);
  if (!status?.live || status.generation !== worker.generation || !status.commandReview) return;
  if (unit.claimedBy?.sessionId && unit.claimedBy.sessionId !== worker.threadId) return;
  if (unit.claimedAt && status.commandReview.createdAt < unit.claimedAt) return;
  if (Date.now() - status.commandReview.createdAt >= 60_000) return;
  const key = createHash('sha256').update(JSON.stringify([
    coordinatorId, coordinator?.generation ?? execution.recoveryGeneration, unit.claimId, unit.claimGeneration, status.commandReview.reviewId
  ])).digest('hex');
  return { workerId: worker.threadId, generation: worker.generation, coordinatorId, unit, status, review: status.commandReview, key };
}

async function offerWorkerCommand(record: TeamLifecycleRecord, worker: TeamLifecycleRecord['workers'][number], previous?: ObservedMember) {
  const executionId = worker.modernContext?.executionId;
  if (!executionId || worker.modernContext?.role !== 'worker') return;
  const execution = await executionStore.getInProject(worker.projectId, executionId);
  const target = execution && commandReviewTarget(record, execution, worker.slotId);
  if (!target) return;
  const { status, key, review, coordinatorId, unit } = target;
  if (previous?.offeredTo === key) { status.offeredTo = key; return; }
  // A recovered lead is a PTY. Never type into a busy terminal.
  if (ptys.getSession(coordinatorId) && !isRestfulAgentState(agentStatus.get(coordinatorId))) return;
  const message = commandReviewMessage(executionId, worker.slotId, unit, review, key);
  if (await replyToSquadMember(coordinatorId, message, { assignmentId: key, idempotencyKey: 'review:' + key })) status.offeredTo = key;
}

const cliCommandReviews = new CliCommandReviews({
  async resolve(projectId, workerId) {
    const session = ptys.getSession(workerId);
    const executionId = session?.cohort?.executionId;
    if (!session || session.projectId !== projectId || session.cohort?.role !== 'worker' || !executionId) return;
    const projectSettings = await getAuthoritativeProjectSettings(projectId);
    const persona = personas.list().find(item => item.id === session.personaId);
    if (!persona || !providerFor(session.profile).canReviewSquadCommands?.({
      profile: session.profile, config: store.getConfig(), projectSettings, persona, extraArgs: session.extraArgs ?? []
    })) return;
    const execution = await executionStore.getInProject(projectId, executionId);
    if (!execution) return;
    const record = await teamLifecycle.findRequest(execution.callerPrincipalId, execution.teamLaunchRequestId);
    const worker = ptys.getSession(workerId);
    const coordinatorId = record && (recoveryMonitor(record, execution) ?? record.launchResult.orchestratorSessionId);
    if (record?.autonomy === 'supervised') return;
    if (worker && record && coordinatorId) return cliReviewTarget(execution, record, worker, ptys.getSession(coordinatorId));
  },
  idle: id => isRestfulAgentState(agentStatus.get(id)),
  send: replyToSquadMember
});

// A prepared Thread is deliberately non-live until its first turn is accepted.
// The launch owns that interval, including any failure before activation.
const activatingModernMembers = new Set<string>();
/** Threads whose status failure was already logged; cleared on the next success so a flapping runtime logs once per outage. */
const modernStatusFailureLogged = new Set<string>();
let modernReconcilePending: Promise<void> | undefined;
let modernReconcileCursor = 0;

const captureModernNativeRecovery = createModernNativeRecoveryCapture({ executionStore, logError: logMainError });
function modernNativeRecoveryMember(worker: TeamLifecycleRecord['workers'][number]) {
  const context = worker.modernContext;
  if (worker.transport !== 'MODERN' || !worker.threadId || !worker.generation || !context?.executionId) return undefined;
  return { projectId: worker.projectId, executionId: context.executionId, slotId: worker.slotId, role: context.role,
    personaId: worker.personaId, profileId: context.personaSnapshot.profile, threadId: worker.threadId,
    generation: worker.generation, providerId: context.providerId, hostId: context.hostId, environmentPath: context.worktreePath };
}
async function captureModernNativeRecoveryByThread(threadId: string, projectId: string, generation: number): Promise<void> {
  try {
    const worker = (await teamLifecycle.list()).flatMap(record => record.workers)
      .find(candidate => candidate.threadId === threadId && candidate.generation === generation);
    const member = worker && modernNativeRecoveryMember(worker);
    if (!member) return;
    const status = await squadRuntime().getSquadMemberStatus({ bindingId: threadId, generation, projectId });
    await captureModernNativeRecovery(member, status);
  } catch (error) { logMainError(`modern native recovery capture ${threadId}`, error); }
}

/** Only exact runtime binding evidence releases capacity. Missing runtime stays uncertain. */
function recoverAfterCoordinatorLoss(projectId: string, executionId: string, sessionId: string) {
  if (windowShutdownStarted) return;
  void recoverCoordinator(projectId, executionId, sessionId, () => windowShutdownStarted).then(result => {
    if (!result.ok && result.code !== 'CANCELED') logMainError('Squad coordinator recovery', new Error(result.message));
  }).catch(error => logMainError('Squad coordinator recovery', error));
}

export async function reconcileModernMembers(records?: readonly TeamLifecycleRecord[]): Promise<void> {
  if (!records && modernReconcilePending) return modernReconcilePending;
  const run = async () => {
    const candidates = (records ?? await teamLifecycle.list()).flatMap(record => record.workers
      .filter(worker => worker.transport === 'MODERN' && worker.threadId && worker.generation && !worker.capacityReleased)
      .map(worker => ({ record, worker })));
    const page = records ? candidates : candidates.slice(modernReconcileCursor, modernReconcileCursor + 100);
    if (!records) modernReconcileCursor = modernReconcileCursor + 100 >= candidates.length ? 0 : modernReconcileCursor + 100;
    for (let offset = 0; offset < page.length; offset += 100) {
      const observations: TeamModernWorkerObservation[] = [];
      for (const { record, worker } of page.slice(offset, offset + 100)) {
        const reference = { recordId: record.id, slotId: worker.slotId, generation: worker.generation!, threadId: worker.threadId! };
        // The resuming launch owns this binding: the runtime is still on the old generation and stopped.
        if (worker.bindingState === 'RESUMING') continue;
        // A background read can race acknowledge → activate and demote a valid
        // BOUND member to UNCERTAIN. Explicit cancellation still needs stop evidence.
        const activating = record.state === 'active' && (worker.bindingState === 'CREATING'
          || activatingModernMembers.has(reference.threadId));
        try {
          const status = await squadRuntime().getSquadMemberStatus({ bindingId: reference.threadId,
            generation: reference.generation, projectId: worker.projectId });
          const previous = modernMemberStatus.get(reference.threadId);
          modernMemberStatus.set(reference.threadId, status);
          if (status.commandReview && status.live) {
            await offerWorkerCommand(record, worker, previous).catch(error => logMainError('squad command review', error));
          }
          const recoveryMember = modernNativeRecoveryMember(worker);
          if (recoveryMember) await captureModernNativeRecovery(recoveryMember, status);
          modernStatusFailureLogged.delete(reference.threadId);
          if (status.status === 'stopped' || status.live || !activating) {
            observations.push({ ...reference, state: status.status === 'stopped' ? 'terminal' : status.live ? 'bound' : 'unknown' });
          }
          if (status.live) {
            if (worker.sessionId) {
              // Clearing an interaction must wake the drain even within the same turn.
              const state = status.hasPendingInteraction ? 'blocked' : status.status === 'idle' ? 'idle'
                : status.status === 'active' ? 'working' : 'unknown';
              executionDeliveryDrain.observe(worker.sessionId, state);
            }
            if (status.eventSequence > (previous?.eventSequence ?? 0) && status.status === 'active' && worker.modernContext?.executionId) {
              // No PTY session id on the modern member path: unfenced by session (slot identity only).
              await squadExecutionService.renewWorkerLease(worker.modernContext.executionId, worker.slotId);
            }
          } else if (worker.sessionId) executionDeliveryDrain.remove(worker.sessionId);
          if (status.status === 'stopped') { modernMemberStatus.delete(reference.threadId); modernStatusFailureLogged.delete(reference.threadId); }
        } catch (error) {
          if (!modernStatusFailureLogged.has(reference.threadId)) {
            modernStatusFailureLogged.add(reference.threadId);
            logMainError(`modern squad member status ${reference.threadId}`, error);
          }
          modernMemberStatus.delete(reference.threadId);
          if (!activating) observations.push({ ...reference, state: 'unknown' });
        }
      }
      await teamLifecycleIntegration.reconcileModernWorkers(observations);
      for (const observation of observations) {
        if (observation.state !== 'terminal') continue;
        const seat = page.find(({ record, worker }) => record.id === observation.recordId && worker.threadId === observation.threadId)?.worker;
        if (seat?.modernContext?.role === 'orchestrator' && seat.modernContext.executionId) {
          recoverAfterCoordinatorLoss(seat.projectId, seat.modernContext.executionId, observation.threadId);
        }
      }
    }
  };
  if (records) return run();
  modernReconcilePending = run().finally(() => { modernReconcilePending = undefined; });
  return modernReconcilePending;
}

async function replyToSquadMember(sessionId: string, text: string, context?: SquadDeliveryContext): Promise<boolean> {
  return (await replyToSquadMemberForDrain(sessionId, text, context)) !== false;
}

/** Same delivery as replyToSquadMember, but surfaces an 'uncertain' receipt so the delivery drain can retry and report a stall. */
async function replyToSquadMemberForDrain(sessionId: string, text: string, context?: SquadDeliveryContext, coordinationMessage = true): Promise<boolean | 'uncertain'> {
  const session = ptys.getSession(sessionId);
  if (session) {
    return replyJobTeamPty({ admit: admitPtyDispatch, reply: (id, body) => ptys.reply(id, body) }, { id: sessionId, projectId: session.projectId }, text);
  }
  const binding = (await teamLifecycle.list()).flatMap(record => record.state === 'active' ? record.workers : [])
    .find(worker => worker.transport === 'MODERN' && worker.threadId === sessionId && worker.bindingState === 'BOUND'
      && worker.process === 'running' && !worker.capacityReleased);
  if (!binding?.threadId || !binding.generation) return false;
  const correlation = context && 'assignmentId' in context ? context : undefined;
  const squadNotice = context && 'kind' in context ? context : correlation?.squadNotice;
  const id = correlation?.assignmentId ?? randomUUID();
  const receipt = await squadRuntime().deliverSquadMember({ bindingId: binding.threadId, generation: binding.generation,
    projectId: binding.projectId, assignmentId: id, idempotencyKey: correlation?.idempotencyKey ?? id, message: text,
    ...(squadNotice ? { squadNotice } : {}), ...(coordinationMessage ? { coordinationMessage: true } : {}) });
  return receipt.state === 'rejected' ? false : receipt.state === 'uncertain' ? 'uncertain' : true;
}
// Main's /hook/nativetool handler (OBL-004), wired into the MCP server in
// bootstrapNormal. Identity comes from the live PTY record; the decision comes
// over the supervised runtime channel. electron-vite dev never starts one (the
// product server is its own `pnpm dev` process), so only there it asks that
// server's signed product route. Elsewhere a missing supervisor fails closed.
const productRouteNativeToolPolicy = productRouteToolPolicyDecider({
  serverUrl: productServerUrl,
  credential: ensureProductServerCredential
});
const nativeToolStarts = createToolStartTracker();
export const nativeToolPolicyHook = createNativeToolPolicyHook({
  getSession: (id) => ptys.getSession(id),
  // No new route or contract: main reads the seat's persona from its own live session record (#804).
  seatDeny: (session, call) => seatDenyForCall({ getSession: (id) => ptys.getSession(id), personas: () => personas.list() }, session.id, call),
  onAllowed: recordAllowedToolStart(nativeToolStarts),
  decider: firstToolPolicyDecider(
    supervisorToolPolicyDecider(() => runtimeSupervisor),
    () => (process.env.ELECTRON_RENDERER_URL ? productRouteNativeToolPolicy : null)
  ),
  log: warnNativeToolPolicy
});

// OBL-011 settled events: observational, fire-and-forget. Needs the supervised
// runtime; dev (no supervisor) simply has no sink and the event is dropped.
export const nativeToolSettledHook = createNativeToolSettledHook({
  getSession: (id) => ptys.getSession(id),
  sink: supervisedChannel(() => runtimeSupervisor, 'emitToolSettled'),
  starts: nativeToolStarts,
  log: warnNativeToolPolicy
});

/**
 * Per-claim signal: a cohort worker's own settled Write/Edit/MultiEdit/NotebookEdit call is recorded
 * on its claim (confined to the Squad worktree; never a worktree watcher, since sibling units share it).
 * Identity comes from the live PTY record, never the body (rule 1). Observational: errors are dropped.
 */
export function recordClaimWriteFromSettledEvent(
  service: Pick<SquadExecutionService, 'recordWorkerToolEvent'>,
  session: { projectId: string; cohort?: { executionId?: string; role?: string; slotId?: string } } | null | undefined,
  projectId: string,
  body: string,
  sessionId?: string
): Promise<void> {
  const cohort = session?.cohort;
  if (!session || session.projectId !== projectId || !cohort?.executionId || cohort.role !== 'worker' || !cohort.slotId) return Promise.resolve();
  try {
    const event: unknown = JSON.parse(body);
    if (!event || typeof event !== 'object') return Promise.resolve();
    const { tool_name: toolName, tool_input: input, hook_event_name: hookEvent } = event as Record<string, unknown>;
    return Promise.resolve(service.recordWorkerToolEvent(cohort.executionId, cohort.slotId, { toolName, input, failed: hookEvent === 'PostToolUseFailure', ...(sessionId ? { sessionId } : {}) })).then(() => undefined, () => undefined);
  } catch { return Promise.resolve(); }
}
const claimSignalSettledHook = async (projectId: string, sessionId: string, body: string): Promise<void> => {
  await recordClaimWriteFromSettledEvent(squadExecutionService, ptys.getSession(sessionId), projectId, body, sessionId);
  await nativeToolSettledHook(projectId, sessionId, body);
};

const productRouteNativeToolPolicyInventory = productRouteToolPolicyInventory({
  serverUrl: productServerUrl,
  credential: ensureProductServerCredential
});

const productRouteDispatchAdmission = productRouteDispatchAdmissionDecider({
  serverUrl: productServerUrl,
  credential: ensureProductServerCredential
});

/**
 * Plugin dispatch admission for PTY input main forwards (initial prompt, reply,
 * Job Team task). Same decider order as {@link nativeToolPolicyHook}. Returns
 * null to proceed or the refusal; unreachable admission refuses. Raw keystrokes
 * (`term.write`) are not dispatches and are never admitted.
 */
export const admitPtyDispatch = createMainDispatchAdmission({
  supervised: supervisedChannel(() => runtimeSupervisor, 'admitDispatch'),
  productRoute: devProductRoute(productRouteDispatchAdmission),
  log: warnNativeToolPolicy
});

/**
 * #861 plugin text into a CLI Agent prompt (`term.insert` / `term.submit`). Main owns the
 * local PtyManager, so it validates the project and session itself (rule 1/2), admits via
 * {@link admitPtyDispatch}, and for submit waits on the registered approval hook
 * (fail-closed APPROVAL_UNAVAILABLE until the approval sheet registers one).
 */
const promptAudit = createPromptAudit({
  dir: join(electronZccDataDir(), 'cli-agent-prompts'),
  log: (message) => warnNativeToolPolicy(message)
});
const terminalPromptOps = createTerminalPromptOps({
  audit: promptAudit,
  pty: ptys,
  getProject: (projectId) => {
    const project = store.listProjects().find((candidate) => candidate.id === projectId);
    return project ? { path: project.path, remote: Boolean(project.remote) } : null;
  },
  realpath: (path) => realpathSync(path),
  admit: admitPtyDispatch,
  requestSubmitApproval: requestRegisteredSubmitApproval,
  log: warnNativeToolPolicy
});

const productRoutePtyLifecycle = productRoutePtyLifecycleSink({
  serverUrl: productServerUrl,
  credential: ensureProductServerCredential
});

/**
 * Plugin lifecycle events for the PTYs main owns. Moments are queued and delivered
 * off the PTY path (bounded, with a per-delivery timeout). Fed once from
 * {@link wireBridgeListeners} and the lifecycle hooks; disposed in before-quit.
 */
export const ptyLifecycle = createPtyLifecycleEmitter({
  supervised: supervisedChannel(() => runtimeSupervisor, 'emitPtyLifecycle'),
  productRoute: devProductRoute(productRoutePtyLifecycle),
  log: prefixedWarn('pty-lifecycle')
});

const productRoutePtySessionInstructionsSource = productRoutePtySessionInstructions({
  serverUrl: productServerUrl,
  credential: ensureProductServerCredential
});

/**
 * Standing plugin instructions for a PTY about to spawn, evaluated per session by
 * the plugin host. Additive: any failure launches the session without them.
 */
export const resolvePtyPluginInstructions = createPtySessionInstructionsResolver({
  supervised: supervisedChannel(() => runtimeSupervisor, 'ptySessionInstructions'),
  productRoute: devProductRoute(productRoutePtySessionInstructionsSource),
  log: prefixedWarn('pty-instructions')
});

const productRoutePtySessionToolsSource = productRoutePtySessionTools({
  serverUrl: productServerUrl,
  credential: ensureProductServerCredential
});
const productRoutePtySessionToolCallSource = productRoutePtySessionToolCall({
  serverUrl: productServerUrl,
  credential: ensureProductServerCredential
});

/**
 * Plugin tools for the live PTYs, served on each session's zcc-inbox route.
 * Identity comes from the live PTY record; the plugin host applies the
 * main-owned tool policy before it runs a tool. Same decider order as
 * {@link nativeToolPolicyHook}: the supervised channel, then the signed product
 * route in electron-vite dev.
 */
export const ptyPluginTools = createPtySessionTools({
  getSession: (id) => ptys.getSession(id),
  listSource: supervisedOrDevRoute(() => runtimeSupervisor, 'ptySessionTools', productRoutePtySessionToolsSource),
  callSource: supervisedOrDevRoute(() => runtimeSupervisor, 'ptySessionToolCall', productRoutePtySessionToolCallSource),
  log: prefixedWarn('pty-plugin-tools')
});

/**
 * Whether the native-tool veto must be reachable for a provider spawn (OBL-018).
 * Reads the same inventory shape the squad preflight uses: a non-empty `required`
 * means at least one enabled plugin owns tool policy, so the spawn must fail
 * closed if it can't reach the hook. Mirrors {@link nativeToolPolicyHook}'s
 * decider order — supervised runtime channel first, then the signed product route
 * in electron-vite dev. If neither answers, fail closed (treat as required) so a
 * torn or unreachable inventory never silently drops the veto.
 */
const resolveNativeToolPolicyRequired = createNativeToolPolicyRequiredResolver({
  source: supervisedOrDevRoute(
    () => runtimeSupervisor, 'toolPolicyReadiness', productRouteNativeToolPolicyInventory),
  log: warnNativeToolPolicy
});

function verifyProductServerCredential(credential: unknown): boolean {
  const expected = productServerCredential;
  if (!expected || typeof credential !== 'string') return false;
  const left = Buffer.from(credential);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  try {
    return timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

/**
 * Owner-session liveness probe for the Modern/ACP loopback owner-auth gate when
 * Electron-main runs NO in-process runtime supervisor. In dev the conversation
 * thread store lives in the standalone product server (not a forked child), so
 * we ask it over the same loopback HTTP main already uses for thread ops. The
 * canonical liveness rule stays server-side (`isThreadLiveInProject`); we only
 * read the boolean. Any failure ⇒ false (never authorizes on error).
 */
async function probeConversationThreadLive(threadId: string, projectId: string): Promise<boolean> {
  try {
    const url = new URL(`api/v1/threads/${encodeURIComponent(threadId)}/live`, productServerUrl());
    url.searchParams.set('projectId', projectId);
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return false;
    const body = await response.json() as { live?: boolean };
    return body.live === true;
  } catch {
    return false;
  }
}

const MENUBAR_THREAD_FETCH_TIMEOUT_MS = 2_000;
const MAIN_RENDERER_READY_TIMEOUT_MS = 15_000;

async function listMenubarThreads(): Promise<MenubarThreadAgent[]> {
  if (runtimeSupervisor) return (await runtimeSupervisor.listMenubarThreads(100)).agents;
  try {
    const response = await fetch(new URL('api/v1/menubar/threads?limit=100', productServerUrl()), {
      signal: AbortSignal.timeout(MENUBAR_THREAD_FETCH_TIMEOUT_MS)
    });
    if (!response.ok) {
      logMainError('listMenubarThreads dev fallback', `HTTP ${response.status}`);
      return [];
    }
    const parsed = MenubarThreadsListResultSchema.safeParse(await response.json());
    if (!parsed.success) {
      logMainError('listMenubarThreads dev fallback', parsed.error);
      return [];
    }
    return parsed.data.agents.filter((agent) => agent.kind === 'thread');
  } catch (error) {
    logMainError('listMenubarThreads dev fallback', error);
    return [];
  }
}

async function openMenubarThread(threadId: string, projectId: string): Promise<{ ok: boolean; reason?: string }> {
  if (runtimeSupervisor) return runtimeSupervisor.openMenubarThread(threadId, projectId);
  try {
    const response = await fetch(
      new URL(`api/v1/menubar/threads/${encodeURIComponent(threadId)}/open`, productServerUrl()),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId }),
        signal: AbortSignal.timeout(MENUBAR_THREAD_FETCH_TIMEOUT_MS)
      }
    );
    const parsed = MenubarThreadOpenResultSchema.safeParse(await response.json());
    if (!parsed.success) {
      logMainError('openMenubarThread dev fallback', parsed.error);
      return { ok: false, reason: 'invalid thread response' };
    }
    return parsed.data;
  } catch (error) {
    logMainError('openMenubarThread dev fallback', error);
    return { ok: false, reason: 'thread service unavailable' };
  }
}

function resolvedAppVersion(): string {
  const version = app.getVersion();
  const e2eVersion = process.env.ZCC_E2E_APP_VERSION;
  return version === '0.0' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(e2eVersion ?? '')
    ? e2eVersion!
    : version;
}

const runtimeRecovery = createRuntimeRecovery({
  showDialog: async service => {
    const result = await dialog.showMessageBox({
      type: 'error', title: 'Background service stopped',
      message: `Zana’s ${service} stopped unexpectedly.`,
      detail: 'Restart Zana to reconnect. Your saved projects and conversations are still on disk. Restarting ends any remaining running agents and terminals.',
      buttons: ['Restart Zana', 'Keep open'], defaultId: 0, cancelId: 1
    });
    return result.response === 0;
  },
  restart: () => { quitConfirmed = true; app.relaunch(); app.quit(); },
  log: service => logMainError('runtime unavailable', service)
});

async function ensureRendererStaticHost(): Promise<void> {
  if (process.env.ELECTRON_RENDERER_URL || runtimeSupervisor) return;
  // electron-vite emits renderer assets beside the main bundle. Electron's asar
  // filesystem support keeps this usable in packaged builds without exposing a
  // broad filesystem server.
  const rootDir = join(__dirname, '../renderer');
  // The server's CLI Agent state cache is edge-fed; re-publish on start and after a forwarder reset.
  const agentStatusReseed = createAgentStatusReseeder({
    agentStatus,
    publish: (channel, args) => runtimeSupervisor?.publishProductEvent(channel, args) ?? Promise.resolve(),
    display: displayAgentState,
    isLive: (sessionId) => Boolean(ptys.getSession(sessionId)),
    onError: (error) => logMainError('agentStatus.reseed', error)
  });
  runtimeSupervisor = await startRuntimeSupervisor({
    rendererRoot: rootDir,
    dataDir: resolveZccDataDir(process.env, app.getPath('home')),
    runtimeDir: __dirname,
    version: resolvedAppVersion(),
    productServerCredential: ensureProductServerCredential(),
    onLocalThreadWork: (working) => keepAwake.observe('modern-threads', working ? 'working' : 'idle'),
    onUnexpectedExit: runtimeRecovery.notify,
    onProductReset: () => { void agentStatusReseed.reseed(); }
  });
  void agentStatusReseed.reseed();
  runtimeSupervisor.onProjectSettingsChanged((projectId) => {
    safeSend(IPC.projectSettings.onChanged, projectId);
  });
  runtimeSupervisor.onLibraryChanged(() => { void libraryNotifications.invalidate(); });
  runtimeSupervisor.onMenubarThreadsChanged(() => {
    void reconcileModernMembers().catch(error => logMainError('squad modern progress', error));
  });
  runtimeSupervisor.onProjectsChanged(() => {
    void projectsNotifications.invalidate();
    void libraryNotifications.invalidate();
  });
  runtimeSupervisor.onPluginCapabilitiesChanged((contributors) => {
    void applyPluginAgentCapabilities(contributors, logMainError).then(() => safeSend(IPC.skills.onChanged));
  });
  runtimeSupervisor.onPluginAppsChanged((apps) => {
    safeSend(IPC.pluginApps.onChanged, apps);
  });
  if (mcpServer) {
    runtimeSupervisor.setMcpBaseUrl(
      mcpServer.url,
      store.getConfig().teamLaunchEnabled === true,
      teamExecutionEnabled()
    );
  }
  setRuntimeHostSupervisor(runtimeSupervisor);
  setProductionRendererOrigin(runtimeSupervisor.rendererUrl);
  void refreshRemoteStartPathHosts(productServerUrl());
}

/**
 * Launch authorization must read the same settings authority that accepts the
 * write. The legacy store remains the development-mode fallback until its
 * runtime replacement is available there as well.
 */
async function getAuthoritativeProjectSettings(projectId: string): Promise<ProjectSettings> {
  return runtimeSupervisor
    ? await runtimeSupervisor.getProjectSettings(projectId) as ProjectSettings
    : store.getProjectSettings(projectId);
}

const localNamedCheckSettings = createProjectSettingsStore({ projectSettingsFile: join(electronZccDataDir(), 'project-settings.json') });

function registeredCheckScope(input: NamedCheckScope): NamedCheckScope {
  const scope = NamedCheckScopeSchema.parse(input);
  if (scope.kind === 'project' && !store.listProjects().some(project => project.id === scope.projectId)) throw new Error('named checks project is not registered');
  return scope;
}

export const namedChecksSettings = {
  async get(input: NamedCheckScope): Promise<NamedCheck[]> {
    const scope = registeredCheckScope(input);
    return NamedChecksSchema.parse(runtimeSupervisor ? await runtimeSupervisor.getNamedChecks(scope) : localNamedCheckSettings.getNamedChecks(scope));
  },
  async set(input: NamedCheckScope, checks: NamedCheck[]): Promise<NamedCheck[]> {
    const scope = registeredCheckScope(input);
    const values = NamedChecksSchema.parse(checks);
    return runtimeSupervisor ? runtimeSupervisor.setNamedChecks(scope, values) : localNamedCheckSettings.setNamedChecks(scope, values);
  }
};

const pendingSquadPreviews = new Map<string, { preview: SquadLaunchPreview; expiresAt: number }>();
const PENDING_SQUAD_PREVIEW_TTL_MS = 5 * 60_000;
const PENDING_SQUAD_PREVIEW_MAX = 200;
const reviewedSchedulePreviews = new Map<string, SquadLaunchPreview>();
const composerPreviewTokens = new Map<string, { key: string; preview: SquadLaunchPreview; expiresAt: number }>();
const COMPOSER_PREVIEW_TTL_MS = 5 * 60_000;
const COMPOSER_PREVIEW_MAX = 200;
function composerPreviewKey(input: Parameters<import('@zana-ai/zcc-desktop-contract').CcApi['teams']['preview']>[0], caller: { kind: 'window'; windowId: number } | { kind: 'shared-owner' }): string {
  return JSON.stringify([caller, input.projectId, input.teamId, input.goal.trim(), (input.planText ?? '').trim(), input.coordinationMode ?? 'structured', input.sourceCapabilityIds ?? [],
    launchOptionsSchema.parse({ worktree: input.worktree, onComplete: input.onComplete, push: input.push, checks: input.checks, failurePolicyDefault: input.failurePolicyDefault, target: input.target })]);
}
function pruneComposerPreviewTokens(): void {
  for (const [token, entry] of composerPreviewTokens) if (entry.expiresAt <= Date.now()) composerPreviewTokens.delete(token);
  while (composerPreviewTokens.size > COMPOSER_PREVIEW_MAX) composerPreviewTokens.delete(composerPreviewTokens.keys().next().value!);
}
function pendingSquadPreview(launchRequestId: string | undefined): SquadLaunchPreview | undefined {
  if (!launchRequestId) return undefined;
  for (const [id, entry] of pendingSquadPreviews) if (entry.expiresAt <= Date.now()) pendingSquadPreviews.delete(id);
  return pendingSquadPreviews.get(launchRequestId)?.preview;
}
function retainPendingSquadPreview(launchRequestId: string, preview: SquadLaunchPreview): void {
  pendingSquadPreview(launchRequestId);
  while (pendingSquadPreviews.size >= PENDING_SQUAD_PREVIEW_MAX) pendingSquadPreviews.delete(pendingSquadPreviews.keys().next().value!);
  pendingSquadPreviews.set(launchRequestId, { preview, expiresAt: Date.now() + PENDING_SQUAD_PREVIEW_TTL_MS });
}
export async function resolveSquadLaunchOptions(projectId: string, request: Pick<ExecutionRequestV1, 'teamId' | 'worktree' | 'onComplete' | 'target' | 'push' | 'checks' | 'failurePolicyDefault' | 'planLaunch'> & { launchRequestId?: string }) {
  if (!store.listProjects().some(project => project.id === projectId)) throw new Error('project not registered');
  const team = teams.list().find(candidate => candidate.id === request.teamId);
  if (!team) throw new Error('Squad not found');
  const settings = await getAuthoritativeProjectSettings(projectId);
  const resolved = resolveAllLaunch({
    launch: launchOptionsSchema.parse({ worktree: request.worktree, onComplete: request.onComplete, push: request.push, checks: request.checks, failurePolicyDefault: request.failurePolicyDefault, target: request.target }),
    plan: request.planLaunch ? { ...request.planLaunch, checks: request.planLaunch.checks ? [...request.planLaunch.checks] : undefined } : undefined,
    squad: { worktreeIsolation: team.worktreeIsolation, worktreeOnComplete: team.worktreeOnComplete, push: team.push, checks: team.checks, failurePolicyDefault: team.failurePolicyDefault },
    fallback: { worktree: settings.worktreeIsolation ?? store.getConfig().worktreeIsolationDefault }
  });
  const preview = pendingSquadPreview(request.launchRequestId);
  if (preview) {
    const project = store.listProjects().find(project => project.id === projectId)!;
    if ((await resolveSquadLaunchLocation(project, preview.launchOptions, resolved)).fingerprint !== preview.fingerprint) throw new Error('Launch settings or target changed before claim');
  }
  return resolved;
}

export async function resolveSquadLaunchPreview(input: import('./squad-proposals/service.js').SquadLaunchPreviewRequest): Promise<SquadLaunchPreview> {
  const project = store.listProjects().find(candidate => candidate.id === input.projectId);
  if (!project) throw new Error('TARGET_UNAVAILABLE');
  const parsedOptions = launchOptionsSchema.safeParse(input.launchOptions);
  if (!parsedOptions.success) throw new SquadPreviewAdmissionError('Invalid launch options or target selector.');
  const launchOptions = parsedOptions.data;
  const targetCheck = validateSquadExecutionTarget(launchOptions);
  if (!targetCheck.ok) throw new SquadPreviewAdmissionError(targetCheck.message);
  const fs = { realpath, lstat, open: (path: string, flags: number) => openFile(path, flags) };
  const scope = await sourceScope(fs, project.path, squadSourceBases(), { remote: Boolean(project.remote) });
  if (!scope) throw new Error('TARGET_UNAVAILABLE');
  const texts: string[] = [];
  for (const path of input.sourcePaths) {
    const confined = await confineSource(fs, scope, path);
    if (!confined.ok) throw new Error(confined.message);
    texts.push(await readConfinedSource(fs, scope, { source: confined.source, identity: confined.identity }));
  }
  texts.push(...input.attachments.map(attachment => attachment.text), input.goal);
  const plan = resolveSquadPlan(input.planning, texts);
  if (plan.planError) throw new SquadPreviewAdmissionError(plan.planError);
  const resolvedLaunch = await resolveSquadLaunchOptions(project.id, { teamId: input.teamId, ...launchOptions, planLaunch: plan.launch });
  return resolveSquadLocationPreview(project, launchOptions, resolvedLaunch);
}

export async function resolveSquadComposerPreview(input: Parameters<import('@zana-ai/zcc-desktop-contract').CcApi['teams']['preview']>[0], caller: { kind: 'window'; windowId: number } | { kind: 'shared-owner' }): Promise<SquadLaunchPreview & { previewToken: string }> {
  const project = store.listProjects().find(project => project.id === input.projectId);
  if (!project) throw new Error('TARGET_UNAVAILABLE');
  if (teamHostProblem(project, localHostId())) throw new SquadPreviewAdmissionError('Project host is unavailable for this launch.');
  const launchOptions = launchOptionsSchema.parse({ worktree: input.worktree, onComplete: input.onComplete, push: input.push, checks: input.checks, failurePolicyDefault: input.failurePolicyDefault, target: input.target });
  if (input.planText !== undefined && (typeof input.planText !== 'string' || input.planText.length > TEAM_PLAN_TEXT_MAX_CHARS)) throw new SquadPreviewAdmissionError(`planText must be a string of at most ${TEAM_PLAN_TEXT_MAX_CHARS} characters.`);
  const sourceIds = input.sourceCapabilityIds ?? [];
  if (sourceIds.length && caller.kind !== 'window') throw new Error('Execution source capabilities require a trusted window');
  const sourceBases = squadSourceBases();
  const goalSources = project.remote ? [] : await goalExecutionSourcePaths(input.goal, project.path, sourceBases.home, sourceBases);
  if (goalSources.length && caller.kind !== 'window') throw new Error('Goal execution sources require a trusted window');
  const goalCapabilities = goalSources.length && caller.kind === 'window'
    ? await executionSources.issue({
      windowId: caller.windowId, projectId: project.id, paths: goalSources.map(source => source.exactPath),
      policy: await resolveSourcePolicy(realpath, { projectRoot: project.path, ...sourceBases })
    }) : [];
  const capabilityIds = [...new Set([...sourceIds, ...goalCapabilities.map(source => source.id)])];
  const inspected = capabilityIds.length && caller.kind === 'window'
    ? await executionSources.inspect({ windowId: caller.windowId, projectId: project.id, capabilityIds }) : undefined;
  // planText is plan content only: it is never scanned for source paths above.
  const texts = [...(inspected?.sources ?? []).map(source => source.extractedText), ...(input.planText ? [input.planText] : []), input.goal];
  const plan = resolveSquadPlan(input.coordinationMode === 'freeform' ? 'infer' : 'provided', texts);
  // Attended malformed DAGs retain the existing correction flow, but bad launch declarations never become defaults.
  if (plan.planError) {
    for (const text of texts) {
      const declarations = parseLaunchSection(text ?? '');
      if (!declarations.ok) throw new Error(declarations.reason);
      // `Squad:` is advisory and never a launch default, so it alone must not trip the guard.
      const { declaredSquad: _declaredSquad, ...defaulting } = declarations.launch;
      if (Object.keys(defaulting).length) throw new Error('Correct the supplied plan before previewing its launch declarations');
    }
    if (caller.kind !== 'window') throw new SquadPreviewAdmissionError(plan.planError);
  }
  const resolved = await resolveSquadLaunchOptions(project.id, { teamId: input.teamId, ...launchOptions, planLaunch: plan.launch });
  const preview = await resolveSquadLocationPreview(project, launchOptions, resolved);
  pruneComposerPreviewTokens();
  const key = composerPreviewKey(input, caller);
  const existing = [...composerPreviewTokens].find(([, entry]) => entry.key === key && entry.preview.fingerprint === preview.fingerprint);
  const previewToken = existing?.[0] ?? randomUUID();
  composerPreviewTokens.set(previewToken, { key, preview, expiresAt: Date.now() + COMPOSER_PREVIEW_TTL_MS });
  pruneComposerPreviewTokens();
  return { ...preview, previewToken };
}

async function claimSquadComposerPreview(
  input: Parameters<import('@zana-ai/zcc-desktop-contract').CcApi['teams']['preview']>[0],
  previewToken: unknown,
  caller: { kind: 'window'; windowId: number } | { kind: 'shared-owner' }
): Promise<SquadLaunchPreview> {
  pruneComposerPreviewTokens();
  const entry = typeof previewToken === 'string' ? composerPreviewTokens.get(previewToken) : undefined;
  if (!entry || entry.key !== composerPreviewKey(input, caller)) throw new Error('Launch preview expired or does not match this window and input');
  // Reserve before revalidation so concurrent callers cannot share this token.
  composerPreviewTokens.delete(previewToken as string);
  const current = await resolveSquadComposerPreview(input, caller);
  composerPreviewTokens.delete(current.previewToken);
  if (current.fingerprint !== entry.preview.fingerprint) throw new Error('Launch settings or target changed. Prepare the launch again.');
  return entry.preview;
}

/** Plain-text reason a project checkout cannot take worktree, push or check settings, with the fix. `needs` lists the refused settings. */
export function notEligibleMessage(needs: string[], quickAgent: boolean, detached: boolean, isRepo: boolean): string {
  const cause = quickAgent ? 'this is a quick-agent project'
    : !isRepo ? 'this folder is not a git repository'
      : detached ? 'this repository is on a detached HEAD'
        : 'this repository has no checked-out branch';
  const fix = quickAgent ? 'use a regular project' : !isRepo ? 'run git init and make a first commit (a project whose repository is in a subfolder needs that folder added as the project)' : 'check out a branch';
  const many = needs.length > 1;
  const list = many ? `${needs.slice(0, -1).join(', ')} and ${needs[needs.length - 1]}` : needs[0]!;
  return `${list[0]!.toUpperCase()}${list.slice(1)} ${many ? 'need' : 'needs'} a checked-out branch, but ${cause}. Turn ${many ? 'them' : 'it'} off for this launch, or ${fix}.`;
}

/**
 * Launch-time callers (claim, prepare, validate) keep the bare TARGET_UNAVAILABLE code the server maps to a
 * launch error code; only the composer preview shows the long fix text.
 */
async function resolveSquadLaunchLocation(...args: Parameters<typeof resolveSquadLocationPreview>): Promise<SquadLaunchPreview> {
  try { return await resolveSquadLocationPreview(...args); }
  catch (error) {
    if (error instanceof SquadPreviewFixableError) throw new Error('TARGET_UNAVAILABLE');
    throw error;
  }
}

async function resolveSquadLocationPreview(project: Project, launchOptions: LaunchOptions, resolvedLaunch: Awaited<ReturnType<typeof resolveSquadLaunchOptions>>): Promise<SquadLaunchPreview> {
  let location: SquadLaunchLocation;
  let path: string | undefined;
  let branch: string | undefined;
  let head: string | undefined;
  if (project.remote) {
    if (launchOptions.target || launchOptions.worktree === true || resolvedLaunch.worktree.source === 'plan' && resolvedLaunch.worktree.value || resolvedLaunch.push.value || resolvedLaunch.checks.value.length) throw new SquadPreviewAdmissionError('Remote target, generated worktree, checks, or push preview is unavailable on this host.');
    const projection = { launchOptions, resolvedLaunch, location: { kind: 'project-root' as const, projectId: project.id }, path: project.path };
    return squadLaunchPreviewSchema.parse({ ...projection, fingerprint: createHash('sha256').update(JSON.stringify({ ...projection, remote: project.remote, hostId: project.hostId })).digest('hex') });
  }
  await resolveSquadNamedChecks(project.id, resolvedLaunch.checks.value.map(reference => reference.startsWith('check:') ? reference : `check:${reference}`));
  const checked = validateSquadExecutionTarget({ ...launchOptions, worktree: resolvedLaunch.worktree.value, onComplete: resolvedLaunch.onComplete.value });
  if (!checked.ok) throw new SquadPreviewAdmissionError(checked.message);
  if (launchOptions.target) {
    let target: Awaited<ReturnType<typeof squadWorktreeRuntime.resolveUserTarget>>;
    try { target = await squadWorktreeRuntime.resolveUserTarget(project, launchOptions.target); }
    catch (error) {
      if (error instanceof Error && error.message === 'TARGET_UNAVAILABLE') throw new SquadPreviewAdmissionError('TARGET_UNAVAILABLE: selected checkout is unavailable; prepare a new launch.');
      throw error;
    }
    path = target.path; branch = target.branch;
    location = launchOptions.target.kind === 'worktree'
      ? { kind: 'worktree', projectId: project.id, branch, ownership: 'user' }
      : { kind: 'project-root', projectId: project.id };
  } else {
    const root = await realpath(project.path);
    const status = await getGitStatus(root);
    const isRepo = await isGitRepo(root);
    const eligible = !project.quickAgent && isRepo && !!status?.branch && !status.detached;
    if (!eligible) {
      const needs = [
        launchOptions.worktree === true || resolvedLaunch.worktree.source === 'plan' && resolvedLaunch.worktree.value ? 'worktree isolation' : '',
        resolvedLaunch.push.value ? 'push' : '',
        resolvedLaunch.checks.value.length ? 'named checks' : ''
      ].filter(Boolean);
      if (needs.length) throw new SquadPreviewFixableError(notEligibleMessage(needs, project.quickAgent === true, status?.detached === true, isRepo));
    }
    location = resolvedLaunch.worktree.value && eligible
      ? { kind: 'new-worktree', projectId: project.id, baseBranch: status!.branch!, isolationSource: resolvedLaunch.worktree.source }
      : { kind: 'project-root', projectId: project.id };
    if (location.kind === 'project-root') { path = root; branch = status?.detached ? undefined : status?.branch ?? undefined; }
  }
  const checkout = path ?? await realpath(project.path);
  // A repository with no commit reports an all-zero HEAD; it is not a commit to branch from.
  const reportedHead = (await listWorktrees(checkout)).find(entry => entry.path === checkout)?.head;
  head = reportedHead && !/^0+$/.test(reportedHead) ? reportedHead : undefined;
  if (location.kind === 'new-worktree' && !head) throw new SquadPreviewFixableError('Worktree isolation needs a commit to branch from, and this repository has none yet. Make an initial commit or turn worktree isolation off.');
  const projection = { launchOptions, resolvedLaunch, location, ...(path ? { path, ...(branch ? { branch } : {}) } : {}), ...(head ? { head } : {}) };
  return squadLaunchPreviewSchema.parse({ ...projection, fingerprint: createHash('sha256').update(JSON.stringify(projection)).digest('hex') });
}

function productIconLookup() {
  return {
    packaged: app.isPackaged,
    moduleDir: __dirname,
    resourcesPath: process.resourcesPath,
    cwd: process.cwd()
  };
}

function productIconPath(): string | null {
  return resolveIconPath(productIconLookup());
}

function productIconImage() {
  const iconFile = productIconPath();
  if (!iconFile) return undefined;
  const image = nativeImage.createFromPath(iconFile);
  return image.isEmpty() ? undefined : image;
}

function applyDockIcon() {
  // Packaged builds must not call dock.setIcon: it replaces the bundle icon
  // (already channel-correct via electron-builder) with a raw NSImage that
  // bypasses the macOS appearance pipeline, so dark mode shows the light
  // rendering. Dev runs still need it so the DEV-badged icon-dev.png replaces
  // both Electron's atom and the shipping Zana icon.
  if (process.platform !== 'darwin' || !app.dock || app.isPackaged) return;
  const image = productIconImage();
  if (!image) return;
  try {
    app.dock.setIcon(image);
  } catch (err) {
    logMainError('dock.setIcon', err);
  }
}

function safeSend(channel: string, ...args: unknown[]) {
  if ([...SHARED_PRODUCT_EVENTS.values()].includes(channel)) {
    void runtimeSupervisor?.publishProductEvent(channel, args).catch(error => logMainError('sharedProduct.event', error));
  }
  // E2E tap: no-op export when ZCC_E2E is unset (one call into an empty fn — no
  // allocation, no push — so production timing is unaffected). See test-tap.ts.
  testTap.record(channel, args);
  for (const { win } of windows.values()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    try {
      win.webContents.send(channel, ...args);
    } catch (err) {
      logMainError(`send ${channel}`, err);
    }
  }
}

/**
 * Send a menu/accelerator event to the window the user is currently acting on.
 * Menu items (new tab, toggle workspace mode, …) must hit the focused window —
 * a scoped project window included — not always the main one. Falls back to the
 * main window when nothing is focused (e.g. the menu fired while unfocused).
 */
function sendToFocused(channel: string, ...args: unknown[]) {
  const target = focusedAppWindow();
  /* v8 ignore next -- menu routing runs in built Electron; routeMenu is unit-tested */
  if (pluginViews.routeMenu(target, channel, args) || threadViews.routeMenu(target, channel, args)) return;
  if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return;
  try {
    target.webContents.send(channel, ...args);
  } catch (err) {
    logMainError(`sendToFocused ${channel}`, err);
  }
}

/**
 * Bring the full-shell (unscoped) window forward, recreating it if none is live.
 * Deliberately targets the UNSCOPED window: if only scoped project windows are
 * open, the tray/menu "show window" must give the user back the full shell, not
 * focus a single-project window they can't navigate out of.
 */
/**
 * Re-assert "regular" (Dock-present) activation on macOS. We ship NO
 * `LSUIElement` in Info.plist, yet the app can end up accessory/menu-bar-only —
 * LaunchServices can cache a stale `UIElement` classification for our bundle id
 * (common with many local dev builds sharing one bundle id),
 * and the policy can also drift to accessory during a long-lived session. This
 * is idempotent and a no-op when already regular, so it's safe to call on every
 * window surface — not just at boot — which is what keeps the Dock icon from
 * silently vanishing mid-session (the boot-only claim never recovered it). Only
 * matters on macOS.
 */
function claimDock() {
  if (process.platform !== 'darwin') return;
  // E2E: the accessory (non-activating, no-Dock) policy is set once at module
  // load; never claim the Dock or foreground here or the run steals focus.
  if (E2E_LAUNCH) return;
  try {
    app.setActivationPolicy('regular');
    app.dock?.show();
  } catch (err) {
    logMainError('dock.claim', err);
  }
}

function showMainWindow() {
  companionHost.onAppOpened();
  if (sharedClient.showSelected()) return;
  claimDock();
  const win = unscopedWindow();
  if (!win) {
    createWindow(undefined, startupState.mode === 'repair-required');
    return;
  }
  // E2E: leave the window hidden so a local run never grabs macOS focus.
  if (E2E_LAUNCH) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

async function readyMainWindow(): Promise<BrowserWindow | null> {
  let win = unscopedWindow();
  if (!win) {
    createWindow(undefined, startupState.mode === 'repair-required');
    win = unscopedWindow();
  }
  if (!win || win.webContents.isDestroyed()) return null;
  const ready = await rendererReadiness.wait(win.id, MAIN_RENDERER_READY_TIMEOUT_MS);
  return ready && !win.isDestroyed() && !win.webContents.isDestroyed() ? win : null;
}

async function ensureMainWindowReady(): Promise<boolean> {
  return (await readyMainWindow()) !== null;
}

async function sendToMainWindow(channel: string, ...args: unknown[]): Promise<boolean> {
  try {
    const win = await readyMainWindow();
    if (!win) return false;
    win.webContents.send(channel, ...args);
    return true;
  } catch (error) {
    logMainError(`sendToMainWindow ${channel}`, error);
    return false;
  }
}

/**
 * Open (or focus) a window scoped to a single project. Re-uses an existing
 * window already showing that project rather than spawning a duplicate, so the
 * gesture is idempotent. The `projectId` is validated against the store before
 * a window opens — the renderer is untrusted (CLAUDE.md #1), so an unknown id
 * is rejected here, not just advisory-checked in the renderer.
 */
function openProjectWindow(projectId: string) {
  if (!store.listProjects().some((p) => p.id === projectId)) {
    logMainError('openProjectWindow', `unknown projectId ${projectId}`);
    return;
  }
  // Plugin and thread view windows carry the project id too, but they are not the project's window.
  /* v8 ignore next -- project windows open through built-Electron IPC (E2E) */
  for (const { win, projectId: pid, view, threadView } of windows.values()) {
    if (pid === projectId && !view && !threadView && !win.isDestroyed()) {
      if (E2E_LAUNCH) return; // E2E: keep hidden, never steal focus
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return;
    }
  }
  createWindow(projectId);
}

function openNewWindow(opener: BrowserWindow | undefined, projectId?: unknown, uiMode?: unknown): boolean {
  const source = opener && windows.get(opener.id);
  const start = newShellWindowStart(source, projectId, rendererUrl(), id => store.listProjects().some(project => project.id === id));
  if (!start) return false;
  const url = start.url ?? rendererUrl({ projectId: start.projectId });
  let startUrl = url ?? undefined;
  if (url && (uiMode === 'basic' || uiMode === 'advanced')) {
    const target = new URL(url);
    if (uiMode === 'basic') target.searchParams.set('ui', 'basic');
    else target.searchParams.delete('ui');
    startUrl = target.href;
  }
  createWindow(start.projectId, false, { secondary: true, opener, startUrl });
  return true;
}

/* v8 ignore next -- wiring to Electron windows; createPluginViewHost is unit-tested and the windows are covered by built-Electron E2E */
const pluginViewCloseGuard = createPluginViewCloseGuard();
const pluginViews = createPluginViewHost({
  windows,
  listApps: () => runtimeSupervisor ? runtimeSupervisor.listPluginApps() : listPluginAppsFromProductServer(),
  projectIds: () => store.listProjects().map((project) => project.id),
  createWindow: (view) => createWindow(view.projectId, false, { view }),
  ensureMainWindowReady,
  mainWindow: unscopedWindow,
  showMainWindow,
  broadcast: safeSend,
  logError: logMainError,
  keepHidden: E2E_LAUNCH
});

/* v8 ignore next -- wiring to Electron windows; createThreadViewHost is unit-tested and the windows are covered by built-Electron E2E */
const threadViews = createThreadViewHost({
  windows,
  projectIds: () => store.listProjects().map((project) => project.id),
  createWindow: (target) => createWindow(target.projectId, false, { threadView: target }),
  sendToMainWindow: (channel, args) => {
    void sendToMainWindow(channel, ...args).then(sent => {
      if (sent) showMainWindow();
    });
  },
  broadcast: safeSend,
  logError: logMainError,
  keepHidden: E2E_LAUNCH
});

let offLoudInboxAppended: (() => void) | null = null;
/** Stops the once-started core stream of plugin-use approvals owed by this computer's owner. */
let stopPeerUsePrompts: (() => void) | null = null;
let disposeAgentSubmitApproval: (() => void) | null = null;

const inboxNotifications = createInboxNotifications({
  config: () => store.getConfig(),
  focused: () => [...windows.values()].some(({ win }) => !win.isDestroyed() && win.isFocused()),
  badge: value => { if (process.platform === 'darwin') app.dock?.setBadge(value); },
  open: (id, projectId) => {
    showMainWindow();
    void sendToMainWindow('app:focusInboxEntry', id, projectId);
  },
  failed: error => logMainError('inboxNotification', error)
});

const sharedClient = new SharedClient(() => showMainWindow(), () => { unscopedWindow()?.hide(); });

function safeHandle<TArgs extends unknown[], TResult>(
  channel: string,
  handler: (...args: TArgs) => TResult | Promise<TResult>,
  onError: (err: unknown, ...args: TArgs) => TResult
) {
  ipcMain.handle(channel, async (_event, ...args: TArgs) => {
    try {
      return await handler(...args);
    } catch (err) {
      logMainError(`ipc ${channel}`, err);
      return onError(err, ...args);
    }
  });
}

function safeHandleFromWindow<TArgs extends unknown[], TResult>(
  channel: string,
  handler: (win: BrowserWindow, ...args: TArgs) => TResult | Promise<TResult>,
  onError: (err: unknown, ...args: TArgs) => TResult
) {
  ipcMain.handle(channel, async (event, ...args: TArgs) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || !windows.has(win.id)) throw new Error('calling window is unavailable');
      if (event.senderFrame !== event.sender.mainFrame || !isTrustedRendererUrl(event.sender.getURL())) {
        throw new Error('calling renderer is unavailable');
      }
      return await handler(win, ...args);
    } catch (err) {
      logMainError(`ipc ${channel}`, err);
      return onError(err, ...args);
    }
  });
}

/**
 * Resolve a framework-preset launch (Advanced Quick Agent) into ONE synthetic,
 * host-stamped {@link Persona}. Each id in `frameworkIds` names an installed
 * extension; main reads that extension's `agentPreset` from its OWN copy of the
 * discovered manifest view ({@link ExtensionManifestView.agentPreset}) — never
 * from any renderer-supplied text — and MERGES their primers, in order, into a
 * single persona whose `appendSystemPrompt` is the joined framework primer.
 * Launching that persona routes the primer through the existing, audited
 * `personaArgs_build` → `--append-system-prompt` path (pty.ts), so there is NO
 * bespoke per-framework injection code and no extension id in core launch logic
 * (Rule 6). Provenance is stamped `{ extensionId }` from the (first) authenticated
 * entry id, mirroring extension-contributed personas.
 *
 * Returns undefined when NO id resolves to a preset with a non-empty primer — the
 * caller then falls back to a bare launch. `personaId` takes precedence over
 * `frameworkIds` and is handled by the normal persona path, so this is only
 * consulted when no explicit persona was chosen.
 *
 * `includeInitialPrompt` gates the presets' opening prompt: the pty writes a
 * persona's `initialPrompt` to the session after first data, which would collide
 * with the user's own task (delivered as the positional argv turn). So the
 * caller passes `false` when the user typed a task — the primers still inject,
 * but the frameworks' kickoff prompt is dropped so the user's turn runs alone.
 * When the box was empty, the FIRST framework's kickoff IS the first turn.
 */
export function resolveFrameworkPersona(
  frameworkIds: string[],
  includeInitialPrompt: boolean
): Persona | undefined {
  return frameworkPersonaFromEntries(extensionEntries, frameworkIds, includeInitialPrompt);
}

/**
 * Pure core of {@link resolveFrameworkPersona} — takes the entry list explicitly
 * so it's unit-testable without the module-scoped `extensionEntries` closure.
 * Reads the primer only from the passed entries (main's trusted copy), never
 * from renderer input. Accepts a single id or a list; unknown / preset-less /
 * empty-primer ids are silently dropped from the merge.
 */
export function frameworkPersonaFromEntries(
  entries: ExtensionEntry[],
  frameworkIds: string | string[],
  includeInitialPrompt: boolean
): Persona | undefined {
  const ids = (Array.isArray(frameworkIds) ? frameworkIds : [frameworkIds]).filter(Boolean);
  // Resolve each id → its trusted preset, dropping unknown / primer-less ones.
  const resolved = ids
    .map((id) => {
      const entry = entries.find((e) => e.id === id);
      const preset = entry?.manifest?.agentPreset;
      if (!preset || !preset.systemPrompt?.trim()) return null;
      return { id, preset, title: entry?.manifest?.title ?? id };
    })
    .filter((r): r is { id: string; preset: AgentPresetView; title: string } => r !== null);
  if (resolved.length === 0) return undefined;

  // Single-framework launch keeps the original 1:1 shape (name/icon/id are the
  // one extension's) — byte-identical to the pre-multi behavior.
  if (resolved.length === 1) {
    const { id, preset, title } = resolved[0];
    return {
      id: `framework:${id}`,
      name: preset.label || title,
      icon: preset.icon,
      description: preset.description,
      baseProfile: preset.baseProfile ?? 'claude',
      model: preset.model,
      appendSystemPrompt: preset.systemPrompt,
      initialPrompt: includeInitialPrompt ? preset.initialPrompt : undefined,
      source: { extensionId: id, extensionTitle: title }
    };
  }

  // Multi-framework launch: MERGE the primers into one persona. The primers are
  // joined in selection order under labelled separators so the model can tell the
  // stacked frameworks apart. baseProfile/model/icon take the FIRST present value
  // (a single spawn has one base command + one model); the kickoff prompt is the
  // first framework that declares one. Provenance stamps the first extension.
  const first = resolved[0];
  const names = resolved.map((r) => r.preset.label || r.title);
  const mergedPrompt = resolved
    .map((r) => `## Framework: ${r.preset.label || r.title}\n\n${r.preset.systemPrompt.trim()}`)
    .join('\n\n');
  const kickoff = resolved.map((r) => r.preset.initialPrompt).find((p) => p?.trim());
  return {
    id: `framework:${resolved.map((r) => r.id).join('+')}`,
    name: names.join(' + '),
    icon: first.preset.icon,
    description: `Merged frameworks: ${names.join(', ')}`,
    baseProfile: resolved.map((r) => r.preset.baseProfile).find(Boolean) ?? 'claude',
    model: resolved.map((r) => r.preset.model).find((m) => m && m !== 'default'),
    appendSystemPrompt: mergedPrompt,
    initialPrompt: includeInitialPrompt ? kickoff : undefined,
    source: { extensionId: first.id, extensionTitle: first.title }
  };
}

/**
 * Turn a CLI Agent `workspace` choice (New worktree / reuse / personal) into a
 * concrete checkout via the product Environment API — same host provision as
 * Modern threads, without creating a Thread. Renderer never supplies a path.
 */
async function provisionWorkspaceForRequest(
  req: CreateTerminalRequest
): Promise<Result<{ path: string; branch?: string; environmentId: string }>> {
  try {
    const url = new URL(`api/v1/projects/${encodeURIComponent(req.projectId)}/environments`, productServerUrl());
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace: req.workspace })
    });
    const body = await response.json() as {
      ok?: boolean;
      environment?: { id?: string; path?: string | null; branchName?: string | null };
      code?: string;
      message?: string;
    };
    const path = body.environment?.path;
    const environmentId = body.environment?.id;
    if (!response.ok || !path || !environmentId) {
      return {
        ok: false,
        code: body.code ?? 'WORKTREE_CREATE_FAILED',
        message: body.message ?? 'Could not prepare workspace'
      };
    }
    return {
      ok: true,
      value: {
        path,
        branch: body.environment?.branchName ?? undefined,
        environmentId
      }
    };
  } catch (error) {
    return {
      ok: false,
      code: 'WORKTREE_CREATE_FAILED',
      message: error instanceof Error ? error.message : String(error)
    };
  }
}

async function destroyProvisionedEnvironment(environmentId: string): Promise<void> {
  try {
    const url = new URL(`api/v1/environments/${encodeURIComponent(environmentId)}`, productServerUrl());
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch(url, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      });
      if (response.ok || response.status === 404) return;
      if (response.status !== 409 || attempt === 2) {
        logMainError(
          'destroyProvisionedEnvironment',
          new Error(`DELETE ${environmentId} failed: ${response.status}`)
        );
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  } catch (error) {
    logMainError('destroyProvisionedEnvironment', error);
  }
}

/**
 * ASYNC pre-step for an isolated-worktree / CLI Agent workspace launch: resolve
 * `req.workspace` or `req.worktree` into a concrete `req.worktreeInfo` so the
 * synchronous {@link createTerminalConfined} can use it as the cwd without
 * itself shelling git. Runs ONLY in the `terminals:create` IPC handler.
 *
 * `workspace` (CLI Agent New worktree / reuse / personal) provisions a host
 * Environment under `~/.zcc/worktrees` — never a product Thread. Legacy
 * `worktree` still mints under `~/zcc-worktrees`.
 *
 * Ineligible targets preserve existing behavior and return the request unchanged.
 * Named requests fail closed when the name is invalid or git cannot create/reuse
 * the checkout; legacy boolean requests retain generated fallback behavior.
 * main re-authorizes everything — renderer never supplies a path (Rule 1). Any
 * renderer-set `worktreeInfo` / `workspaceEnvironmentId` is stripped first so it
 * cannot smuggle a cwd.
 */
export async function resolveWorktreeForRequest(
  req: CreateTerminalRequest
): Promise<Result<CreateTerminalRequest>> {
  const hostProblem = cliHostProblem(req, store.listProjects().find(project => project.id === req.projectId), localHostId());
  if (hostProblem) return { ok: false, code: 'HOST_UNSUPPORTED', message: hostProblem };
  // Strip any untrusted pre-set worktreeInfo / environment id — only THIS
  // function may set them.
  const { worktreeInfo: _ignored, workspaceEnvironmentId: _ignoredEnv, ...base } = req;
  if (req.cwd || req.isolateScratch) return { ok: true, value: base };

  const wantsManagedWorkspace = req.workspace && req.workspace.kind !== 'unmanaged';
  if (wantsManagedWorkspace) {
    const project = store.listProjects().find((p) => p.id === req.projectId);
    if (!project || project.remote || project.quickAgent) return { ok: true, value: base };
    const provisioned = await provisionWorkspaceForRequest(req);
    if (!provisioned.ok) return provisioned;
    return {
      ok: true,
      value: {
        ...base,
        worktreeInfo: {
          path: provisioned.value.path,
          branch: provisioned.value.branch ?? 'worktree'
        },
        workspaceEnvironmentId: provisioned.value.environmentId
      }
    };
  }

  if (!req.worktree) return { ok: true, value: base };
  const requested =
    typeof req.worktree === 'object' && req.worktree.branch ? req.worktree.branch : undefined;
  const explicitName = typeof req.worktree === 'object';
  const derived =
    requested ?? req.title ?? (req.prompt ? req.prompt.slice(0, 60) : undefined);
  const sanitized = sanitizeBranchSlug(derived);
  if (explicitName && !sanitized) {
    return { ok: false, code: 'INVALID', message: 'Worktree name required.' };
  }
  const project = store.listProjects().find((p) => p.id === req.projectId);
  if (!project || project.remote || project.quickAgent) return { ok: true, value: base };
  if (!(await isGitRepo(project.path))) {
    return explicitName
      ? { ok: false, code: 'WORKTREE_UNAVAILABLE', message: 'Worktree isolation requires a Git repository.' }
      : { ok: true, value: base };
  }

  // Branch: an explicit pin (object form) wins; else derive from the launch
  // title/prompt; else a stable fallback. Sanitized to a git-legal slug.
  const slug = sanitized ?? `agent_${randomUUID().slice(0, 8)}`;
  const branchSlug = `zcc/${slug}`;
  const targetDir = worktreeTargetDir(project, slug);

  const res = await createWorktree(project.path, targetDir, branchSlug, worktreeRoot());
  if (!res.ok) {
    logMainError('resolveWorktreeForRequest', new Error(`worktree add failed: ${res.reason}`));
    if (explicitName) {
      return {
        ok: false,
        code: 'WORKTREE_CREATE_FAILED',
        message: `Could not prepare worktree "${slug}": ${res.reason}`
      };
    }
    return { ok: true, value: base };
  }
  return {
    ok: true,
    value: { ...base, worktreeInfo: { path: res.path, branch: res.branch } }
  };
}

/**
 * On a worktree-launched session's exit, decide the fate of its isolated
 * checkout: PRUNE it when the agent left nothing behind (clean tree + no unique
 * commits — {@link worktreeState}.prunable), otherwise KEEP it and post an inbox
 * breadcrumb so the user can find/merge/discard the work themselves. Best-effort
 * and never throws — a failed read/remove just leaves the worktree in place
 * (the safe direction: we never force-delete work). Consumes + drops the cache
 * entry (Rule 3 cleanup); a no-worktree session is a cheap no-op.
 */
export async function maybePruneWorktreeOnExit(sessionId: string): Promise<void> {
  const rec = worktreeBySession.get(sessionId);
  worktreeBySession.delete(sessionId);
  if (!rec) return;
  const { worktree, projectPath } = rec;
  try {
    await withWorktreeLock(projectPath, worktree.branch, async () => {
      // Reused names deliberately let multiple sessions share one checkout. The
      // check occurs inside the same lifecycle lock as allocation/removal so a
      // relaunch cannot adopt it between this check and `git worktree remove`.
      if (worktreeInUse(worktree.path)) {
        return;
      }
      const state = await worktreeState(worktree.path);
      if (state.prunable) {
        const res = await removeWorktree(projectPath, worktree.path, false);
        if (!res.ok) {
          logMainError('maybePruneWorktreeOnExit', new Error(res.message ?? 'worktree remove failed'));
        }
        return;
      }
      // Uncommitted or unmerged work — keep the checkout and tell the user where
      // it is. Skip when the project row is gone (uninstalled mid-session).
      const project = store.listProjects().find((p) => p.path === projectPath);
      if (!project) return;
      const why = state.dirty
        ? 'has uncommitted changes'
        : `has ${state.commits} unmerged commit${state.commits === 1 ? '' : 's'}`;
      void inboxStore
        .append({
          projectId: project.id,
          subject: `Worktree kept — ${worktree.branch}`,
          comments:
            `An isolated agent finished on branch \`${worktree.branch}\` — its worktree ${why}, ` +
            `so it was kept (not pruned).\n\nWorktree: \`${worktree.path}\`\n\n` +
            `Merge it (\`git merge ${worktree.branch}\`) or, once done, remove it with ` +
            `\`git worktree remove ${worktree.path}\`.`
        })
        .catch((err) => logMainError('maybePruneWorktreeOnExit inbox', err));
    });
  } catch (err) {
    logMainError('maybePruneWorktreeOnExit', err);
  }
}

async function maybeDestroyManagedEnvironmentOnExit(sessionId: string): Promise<void> {
  const environmentId = environmentBySession.get(sessionId);
  environmentBySession.delete(sessionId);
  if (!environmentId) return;
  const stillLive = ptys.listAll().some((session) => (
    session.id !== sessionId
    && session.workspaceEnvironmentId === environmentId
    && session.status !== 'exited'
  ));
  if (stillLive) return;
  await destroyProvisionedEnvironment(environmentId);
}

interface EffectiveLaunch {
  projectRoot: string;
  cwd: string;
  /** Path whose canonical target selected cwd. Re-resolved at commit to detect retargeting. */
  trustedPath: string;
  /** Main-owned scratch intent. Materialized only after authorization reaches spawn. */
  scratch?: { label?: string };
  worktree?: SessionWorktree;
}

/** Resolve launch cwd once from main-owned project state and confined request intent. */
export function resolveEffectiveLaunch(
  req: Pick<CreateTerminalRequest, 'cwd' | 'isolateScratch' | 'title' | 'worktreeInfo'>,
  project: Project
): EffectiveLaunch {
  const rooted = project.remote
    ? (store.ensureRemoteProjectLocalDir?.(project) ?? project)
    : project;
  const projectRoot = rooted.remote ? rooted.path : realpathSync(rooted.path);
  let cwd = projectRoot;
  let trustedPath = rooted.path;
  const scratch = req.isolateScratch && !req.cwd && rooted.quickAgent && !rooted.remote
    ? { label: typeof req.isolateScratch === 'string' ? req.isolateScratch : req.title }
    : undefined;
  const requestedCwd = scratch ? undefined : req.cwd;
  if (!rooted.remote && requestedCwd) {
    try {
      const realCwd = realpathSync(requestedCwd);
      if (isWithin(realCwd, projectRoot)) {
        cwd = realCwd;
        trustedPath = requestedCwd;
      }
    } catch {
      /* missing or escaping cwd falls back to the registered project root */
    }
  }
  if (
    req.worktreeInfo?.path &&
    !rooted.remote &&
    !req.isolateScratch &&
    !req.cwd &&
    !rooted.quickAgent
  ) {
    try {
      const realWt = realpathSync(req.worktreeInfo.path);
      // A project-contained checkout (a user-owned squad target) is as trusted as the root.
      if (isWithinTrustedWorkspace(realWt) || isWithinSquadWorktreeBase(realWt, projectRoot) || isWithin(realWt, projectRoot)) {
        return {
          projectRoot,
          cwd: realWt,
          trustedPath: req.worktreeInfo.path,
          worktree: { path: realWt, branch: req.worktreeInfo.branch }
        };
      }
    } catch {
      /* missing or escaping worktree falls back to the registered project root */
    }
  }
  return { projectRoot, cwd, trustedPath, ...(scratch ? { scratch } : {}) };
}

/** Materialize authorized scratch intent and canonical-confine its resulting cwd. */
function materializeEffectiveLaunch(effective: EffectiveLaunch): EffectiveLaunch {
  if (!effective.scratch) return effective;
  const trustedPath = store.createScratchSubfolder(effective.scratch.label);
  const cwd = realpathSync(trustedPath);
  if (!isWithin(cwd, effective.projectRoot)) {
    throw new Error('minted scratch cwd escaped registered project root');
  }
  return { ...effective, cwd, trustedPath };
}

/** Re-resolve launch trust anchors at commit; any symlink retarget fails closed. */
export function revalidateEffectiveLaunch(
  effective: EffectiveLaunch,
  project: Project
): { ok: true } | { ok: false; reason: string } {
  if (project.remote) {
    return project.path === effective.projectRoot && effective.cwd === effective.projectRoot
      ? { ok: true }
      : { ok: false, reason: 'project canonical root changed after preflight' };
  }
  try {
    if (realpathSync(project.path) !== effective.projectRoot) {
      return { ok: false, reason: 'project canonical root changed after preflight' };
    }
    if (realpathSync(effective.trustedPath) !== effective.cwd) {
      return { ok: false, reason: 'effective launch path changed after preflight' };
    }
  } catch {
    return { ok: false, reason: 'effective launch path changed after preflight' };
  }
  const trustedRoot = effective.worktree
    ? workspaceTrustRoots().map((root) => {
      try {
        return realpathSync(root);
      } catch {
        return null;
      }
    }).find((root) => root && isWithin(effective.cwd, root))
      ?? trustedSquadWorktreeRoot(effective.cwd, effective.projectRoot)
      ?? (isWithin(effective.cwd, effective.projectRoot) ? effective.projectRoot : null)
    : effective.projectRoot;
  if (!trustedRoot) {
    return { ok: false, reason: 'effective launch path changed after preflight' };
  }
  return isWithin(effective.cwd, trustedRoot)
    ? { ok: true }
    : { ok: false, reason: 'effective launch path changed after preflight' };
}

/**
 * Resolve the persona's skill allowlist into Claude CLI `--settings` trimming on the
 * machine that runs the agent (local fs, or the project's ssh host). Same main-side
 * resolver as the Modern path. `undefined` = unrestricted or not applicable; an
 * unreadable inventory is logged, surfaced as an inbox notice, and the launch
 * proceeds unrestricted (a context filter, not a gate).
 */
export async function resolveCliSkillSettings(input: {
  profile: CreateTerminalRequest['profile'];
  req: Pick<CreateTerminalRequest, 'cohort' | 'projectId'>;
  project: Project;
  config: AppConfig;
  persona: Persona | undefined;
  cwd: string | undefined;
}): Promise<SkillSettings | undefined> {
  if (!input.persona) return undefined;
  const team = input.req.cohort ? teams.list().find((candidate) => candidate.id === input.req.cohort?.teamId) : undefined;
  const slotRole = input.req.cohort?.role ?? 'worker';
  if (!isClaudeProfile(input.profile)) {
    // Only Claude honours a skill allowlist at launch; tell the user rather than launch silently unrestricted.
    if (input.profile !== 'shell' && effectiveSkills(team, input.persona, slotRole) !== undefined) {
      void inboxStore
        .append({
          projectId: input.project.id,
          projectLabel: input.project.name,
          subject: 'Skill restriction not enforced',
          comments: `Persona "${input.persona.name}" restricts skills, but the ${input.profile} agent does not support skill restriction. It launched with all of its skills available.`,
          dedupeKey: `skill-restriction-unsupported:${input.project.id}:${input.persona.id}:${input.profile}`
        })
        .catch((err) => logMainError('cli skill allowlist unsupported inbox', err));
    }
    return undefined;
  }
  const mapped = resolvePersonaSkillSelection(electronZccDataDir(), team, input.persona, slotRole);
  const allowlist = providerSkillAllowlist(mapped.automatedSkillIds, mapped.allowedSkillNames);
  if (allowlist === undefined) return undefined;
  const useRemoteTools = usesCliRemoteToolProxy(input.project, input.req as CreateTerminalRequest, input.config);
  const remote = useRemoteTools ? undefined : stampedProjectRemote(input.project, input.config.remoteDefaultPath);
  const result = await resolveSkillSettings({ allowlist, cwd: input.cwd, ...(remote ? { remote } : {}) });
  if (result.unavailable) {
    logMainError('cli skill allowlist', new Error(result.unavailable));
    // Visible, not just logged: the launch proceeds unrestricted, so tell the user via the inbox.
    void inboxStore
      .append({
        projectId: input.project.id,
        projectLabel: input.project.name,
        subject: 'Skill restriction skipped',
        comments: `Skill restriction skipped: skill inventory unreadable (${result.unavailable}). The agent launched with all skills available.`,
        dedupeKey: `skill-restriction-skipped:${input.project.id}:${input.persona.id}`
      })
      .catch((err) => logMainError('cli skill allowlist inbox', err));
  }
  if (result.disabledMixedPlugins.length) {
    logMainInfo('cli skill allowlist', `disabled whole plugins (incl. hooks/MCP/agents): ${result.disabledMixedPlugins.join(', ')}`);
  }
  if (result.bestEffortPlugins.length) logMainInfo('cli skill allowlist', `best-effort (not trimmable): ${result.bestEffortPlugins.join(', ')}`);
  return result.settings;
}

/**
 * Durable routing for the PTY layer's `launchWarning` event (persona MCP
 * allowlist notices: ignored on a harness or SSH host that cannot apply it,
 * allowlisted server not found, servers that could not be disabled). The
 * terminal banner is transient, so each event also lands in the inbox, deduped
 * per project, persona and warning set (the `resolveCliSkillSettings` pattern).
 * Warnings carry names and reasons only, never a credential. Subscribed once at
 * app init in `wireBridgeListeners`, never in `createWindow`.
 */
export function routeLaunchWarningToInbox(event: {
  projectId: string;
  personaId?: string;
  warnings: ReadonlyArray<{ code: string; message: string; server?: string }>;
}): void {
  if (event.warnings.length === 0) return;
  const project = store.listProjects().find((candidate) => candidate.id === event.projectId);
  const persona = event.personaId ? personas.list().find((candidate) => candidate.id === event.personaId) : undefined;
  const fingerprint = event.warnings.map((warning) => `${warning.code}:${warning.server ?? ''}`).sort().join(',');
  void inboxStore
    .append({
      projectId: event.projectId,
      projectLabel: project?.name ?? event.projectId,
      subject: 'MCP server allowlist not fully applied',
      comments: `${persona ? `Persona "${persona.name}": ` : ''}${event.warnings.map((warning) => warning.message).join(' ')}`,
      dedupeKey: `mcp-allowlist-launch:${event.projectId}:${event.personaId ?? 'none'}:${fingerprint}`
    })
    .catch((err) => logMainError('mcp allowlist launch warning inbox', err));
}

/**
 * Spawn a terminal with the cwd confined to its project (CLAUDE.md #2). Shared
 * by the `terminals:create` IPC handler AND the CLI control plane so there is
 * exactly ONE copy of the confinement gate — a renderer- or CLI-supplied `cwd`
 * is honored only when `isWithin(cwd, project.path)`, otherwise it falls back to
 * the project root. main authorizes; the caller never pre-trusts the path.
 *
 * For an isolated-worktree launch the checkout is minted upstream by
 * {@link resolveWorktreeForRequest} (async git) and handed in via
 * `req.worktreeInfo`; this function only re-validates it sits under the managed
 * root and uses it as the cwd. It never itself shells git, so it stays sync.
 */
export function createTerminalConfined(
  req: CreateTerminalRequest,
  opts?: {
    autonomous?: boolean;
    coordinationMode?: import('@zana-ai/zcc-domain/product').TeamCoordinationMode;
    suppressPersonaInitialPrompt?: boolean;
    /** Host-derived absolute plan-handoff files; MAIN-only exact-file edit grants. */
    authoredPlanPaths?: readonly string[];
    /** Wake reconnect (remote only): original session id to re-attach as the
     *  remote `cc-<id>` tmux session. MAIN-only; never from the renderer req. */
    reconnectTmuxId?: string;
    /** Fold `--continue` into a remote claude reconnect. MAIN-only. */
    resume?: boolean;
    /** Coordinator-owned identity. MAIN-only; never read from renderer request. */
    preallocatedSessionId?: string;
    /**
     * Thread binding main resolved for this session. MAIN-only; never read from
     * the renderer request. Absent for a PTY with no bound thread, in which case
     * the session carries project identity only and resolves the rest through
     * the authenticated session lookup.
     */
    threadId?: string;
    /**
     * Per-session plugin guidance main resolved from the plugin host. MAIN-only;
     * never read from the renderer request.
     */
    pluginInstructions?: string;
    /** Immutable main-owned preflight snapshot. Prevents settings/persona TOCTOU. */
    launchSnapshot?: {
      project: Project;
      config: AppConfig;
      projectSettings: ProjectSettings;
      personas: Persona[];
      frameworkPersona?: Persona;
    };
    /** Main-resolved cwd shared by discovery authorization and spawn. */
    effectiveLaunch?: EffectiveLaunch;
    /**
     * MAIN-only pre-spawn native-tool veto gate (OBL-018). The async caller read
     * the tool-policy inventory and set this true when an enabled plugin owns
     * tool policy; the pty layer then fails closed if the native-tool hook is
     * unreachable. Omitted defaults to required for a provider launch.
     */
    nativeToolPolicyRequired?: boolean;
    /** MAIN-only text for OpenCode's spawn-time tab namer. Null suppresses it. */
    tabNamerPrompt?: string | null;
    /** Keep a main-owned retained squad worktree after this agent exits. */
    retainWorktree?: boolean;
    /** MAIN-only (#675): this launch is a Squad seat; PtyManager applies the seat contract. */
    squadSeat?: true;
    squadAutonomy?: Team['autonomy'];
    /**
     * MAIN-only: the digest-bound model id the launch preflight resolved for a
     * portable model level. Spawn uses it verbatim (local, SSH remote, and the
     * runtime-host lane all receive it in the assembled argv); never from `req`.
     */
    authorizedModel?: AuthorizedModelTarget;
    /** MAIN-only: resolved skill-allowlist trimming for the CLI settings payload. Never from `req`. */
    skillSettings?: SkillSettings;
    /**
     * MAIN-only: `req.resumeSessionId` came from an external caller (HTTP, `zcc`),
     * so it gets the full validator. Absent = an id main stored itself (restore,
     * recovery, history resume), held to the shared floor.
     */
    externalResume?: true;
  }
): Result<TerminalSession> {
  // Cheap PATH repair so Electron CLI Agent spawns resolve `claude` /
  // `opencode` the same way host-daemon threads do. Does not re-run the
  // login-shell probe (that stays a boot-time ensureProcessPath()).
  process.env.PATH = augmentPath(process.env.PATH);
  const project = opts?.launchSnapshot?.project
    ?? store.listProjects().find((p) => p.id === req.projectId);
  if (!project) return { ok: false, code: 'NOT_FOUND', message: 'project not found' };
  const hostProblem = cliHostProblem(req, project, localHostId());
  if (hostProblem) return { ok: false, code: 'HOST_UNSUPPORTED', message: hostProblem };
  // The one resume-id validator every entry point reaches (rule 1).
  const resumeCheck = checkResumeAtSpawn(req, project, localHostId(), opts?.externalResume === true);
  if (!resumeCheck.ok) return resumeCheck;
  try {
    // Remote projects ignore req.cwd entirely — the cwd is on the remote host
    // and is set via the in-shell `cd` we inject into the ssh argv.
    //
    // Confinement (CLAUDE.md #2): a caller-supplied cwd is honored ONLY when its
    // realpath resolves inside the project's realpath. We realpath BOTH sides so
    // a symlink inside the project that points out (e.g. `<project>/link → /`)
    // can't smuggle the cwd outside the tree — a lexical isWithin alone would be
    // fooled. Any resolution failure or escape falls back to the project root.
    const effectiveLaunch = materializeEffectiveLaunch(
      opts?.effectiveLaunch ?? resolveEffectiveLaunch(req, project)
    );
    const { cwd } = effectiveLaunch;
    // Isolated worktree: the `terminals:create` handler already minted/adopted
    // the checkout (async git) and handed us the RESOLVED path in `worktreeInfo`.
    // Honor it as the cwd directly — a worktree lives OUTSIDE the project root by
    // design, so the project-root `isWithin` above doesn't (and shouldn't) accept
    // it. Trust is upheld at spawn: the path sits under the app-managed
    // `~/zcc-worktrees` root, which is a trust anchor in `assertCwdConfined` (a
    // symlink escaping it still realpath-fails the gate). We re-realpath here and
    // require it to resolve under that managed root before accepting — never
    // trusting the field raw (Rule 1/2). Skipped for remote/scratch/explicit-cwd.
    const worktreeInfo = effectiveLaunch.worktree;
    // Resolve the persona (if any) + opening-prompt wiring via the shared seam
    // (resolvePersonaLaunch) so this path, the control plane, and any future MCP
    // spawn tool agree on persona resolution and the prompt-as-argv convention.
    // We still pass req.profile (NOT the helper's internal effectiveProfile) to
    // ptys.create — the pty layer re-derives the effective profile from the
    // persona itself, so substituting it here would double-apply baseProfile.
    // MAIN is the authority for the launch-arg denylist (CLAUDE.md #1). The
    // renderer host.ts sanitize is advisory; the zcc control plane applies none,
    // so strip denied flags from the UNTRUSTED req.extraArgs here — the one gate
    // both entry points share. resolvePersonaLaunch then appends the trusted
    // prompt positional; pty.ts synthesizes the trusted persona/project/global
    // flag layers (which legitimately include --permission-mode etc.) from store
    // data — those are NOT routed through this denylist.
    const { args: safeExtraArgs, removed } = sanitizeExtraArgs(req.extraArgs);
    if (removed.length > 0) {
      logMainError(
        'createTerminalConfined',
        new Error(`stripped denied launch flags: ${removed.join(', ')}`)
      );
    }
    const safeReq: CreateTerminalRequest = { ...req, extraArgs: safeExtraArgs };
    const { persona: explicitPersona } = resolvePersonaLaunch(
      { ...safeReq, prompt: undefined },
      opts?.launchSnapshot?.personas ?? personas.list()
    );
    // Framework preset (Advanced Quick Agent): only when the caller chose NO
    // explicit persona. A synthetic persona built from the extension's own
    // manifest primer, routed through the same `persona` slot so its
    // `appendSystemPrompt` is injected via `--append-system-prompt` by
    // personaArgs_build — no bespoke framework code path (Rule 6). The prompt
    // stays positional (req.profile is claude-family for an Advanced launch, so
    // resolvePersonaLaunch already appended it), and the synthetic persona's
    // baseProfile only overrides the base command inside pty.ts.
    const userGaveTask = !!(req.prompt?.trim() || (safeExtraArgs && safeExtraArgs.length > 0));
    const persona = explicitPersona ?? opts?.launchSnapshot?.frameworkPersona;
    const selection = resolveLaunchSelection({
      config: opts?.launchSnapshot?.config ?? store.getConfig(),
      project,
      personas: opts?.launchSnapshot?.personas ?? personas.list(),
      requestedProfile: req.profile,
      requestedSource: req.profileSource,
      requestedPersonaId: persona?.id,
      persona
    });
    if (!selection.ok) {
      return { ok: false, code: selection.code, message: selection.message };
    }
    const selectedPersona = selection.personaId
      ? (opts?.launchSnapshot?.personas ?? personas.list()).find((candidate) => candidate.id === selection.personaId)
      : undefined;
    const effectivePersona = persona ?? selectedPersona;
    const promptArgs = req.prompt ? seedPromptArgs(selection.profile, req.prompt) : [];
    let extraArgs = promptArgs.length
      ? [...safeExtraArgs, ...promptArgs]
      : safeExtraArgs.length ? [...safeExtraArgs] : [];
    if (selection.profile === 'shell') {
      const command = req.prompt?.trim();
      if (command) {
        extraArgs.push('-lc', command.length > 10_000 ? command.slice(0, 10_000) : command);
      }
    }
    const extraArgsOrUndef = extraArgs.length > 0 ? extraArgs : undefined;
    // microVM image override chain (env `'microvm'` only): explicit launcher
    // hint > persona default > project default > (builder allowlist default when
    // all absent). Every candidate is ADVISORY — the microVM builder re-resolves
    // the winner against the closed image allowlist before spawn (Rule 1), so a
    // stale/unknown persona or project value is rejected there, not honored.
    // All production launches arrive with the immutable authorized snapshot.
    // Keep the legacy sync fallback for narrow direct-call tests and development
    // tools that deliberately exercise this low-level helper in isolation.
    const projectMicroVmSettings = opts?.launchSnapshot?.projectSettings
      ?? store.getProjectSettings(req.projectId);
    const launchConfig = opts?.launchSnapshot?.config ?? store.getConfig();
    const useRemoteTools = usesCliRemoteToolProxy(project, req, launchConfig);
    const extraPinsResume = safeExtraArgs.some(
      (a) =>
        a === '--resume' ||
        a === '-r' ||
        a === '--continue' ||
        a === '-c' ||
        a.startsWith('--resume=') ||
        a.startsWith('--continue=')
    );
    const openingPrompt = stdinOpeningPrompt({
      provider: providerFor(selection.profile),
      profile: selection.profile,
      prompt: req.prompt,
      scope: project.remote && !useRemoteTools ? 'remote' : 'local',
      resume:
        profilePostureOf(selection.profile) === 'resume' ||
        Boolean(req.resumeSessionId) ||
        Boolean(opts?.resume) ||
        extraPinsResume
    });
    const resolvedMicroVmImage =
      req.microVmImage ?? effectivePersona?.microVmImage ?? projectMicroVmSettings.microVmImage;
    // Pre-spawn native-tool veto gate (OBL-018). A plain shell runs no provider
    // agent, so no native tool policy applies. For a provider launch, the async
    // caller resolved the tool-policy inventory (this fn is sync — git resolution
    // already happened upstream) and passed `opts.nativeToolPolicyRequired`: when
    // any enabled plugin owns tool policy, the spawn must reach the native-tool
    // hook, and the pty layer fails closed on this flag when it can't. Absent
    // (an internal caller that didn't resolve it) defaults to required for a
    // provider so the veto is never silently dropped.
    const nativeToolPolicyRequired = providerNativeToolPolicyRequired(selection.profile, opts?.nativeToolPolicyRequired);
    const session = ptys.create({
      nativeToolPolicyRequired,
      preallocatedSessionId: opts?.preallocatedSessionId,
      ...mainSpawnBindings(opts),
      projectId: req.projectId,
      profile: selection.profile,
      persona: effectivePersona,
      cwd,
      cols: req.cols,
      rows: req.rows,
      config: launchConfig,
      projectSettings: projectMicroVmSettings,
      extraArgs: extraArgsOrUndef,
      openingPrompt,
      harnessRouting: req.harnessRouting,
      authorizedModel: opts?.authorizedModel,
      ...(opts?.skillSettings ? { skillSettings: opts.skillSettings } : {}),
      title: req.title,
      remote: useRemoteTools ? undefined : stampedProjectRemote(project, launchConfig.remoteDefaultPath),
      remoteToolProxy: useRemoteTools || undefined,
      cohort: req.cohort,
      headless: req.headless,
      // Main only. The PTY harness selects the unattended profile and applies
      // its own question and permission policy. Never sourced from the renderer.
      autonomous: opts?.autonomous === true,
      coordinationMode: opts?.coordinationMode,
      squadSeat: opts?.squadSeat,
      squadAutonomy: opts?.squadAutonomy,
      ...(opts?.authoredPlanPaths?.length ? { authoredPlanPaths: opts.authoredPlanPaths } : {}),
      suppressPersonaInitialPrompt: opts?.suppressPersonaInitialPrompt,
      // MAIN-only wake-reconnect params (remote only). The pty layer UUID-checks
      // reconnectTmuxId before it reaches the tmux command string.
      reconnectTmuxId: opts?.reconnectTmuxId,
      resume: opts?.resume,
      // Provider-native exact-session resume (codex `resume <uuid>`): the id the
      // renderer captured on this tab and asks to reopen on restore. Only selects
      // WHICH prior session the CLI reopens (the CLI validates it), never a path
      // (Rule 1). Absent on a fresh launch.
      resumeSessionId: req.resumeSessionId,
      worktree: worktreeInfo,
      workspaceEnvironmentId: req.workspaceEnvironmentId,
      // Execution environment (WHERE it runs): renderer INTENT, re-resolved by
      // the pty layer through `environmentFor` (Rule 1 — the value only SELECTS a
      // registered environment, it can't define one). A kernel sandbox that can't
      // be enforced degrades to a verbatim spawn with an honest isolationStatus.
      environment: req.environment,
      sandboxDenyNetwork: req.sandboxDenyNetwork,
      // microVM advisory hints (env `'microvm'`): re-authorized in the microVM
      // builder (Rule 1 — image resolved against a closed allowlist, cpu/mem
      // clamped). Ignored by local/sandbox. The image is the resolved override
      // chain (launcher > persona > project > global); cpu/mem stay launcher-only hints.
      microVmImage: resolvedMicroVmImage,
      microVmCpus: req.microVmCpus,
      microVmMemoryMib: req.microVmMemoryMib,
      // Kept off while this first lane is verified through a dedicated internal
      // control path. Public terminal IPC remains behaviorally unchanged.
      runtimeHost: process.env.ZCC_RUNTIME_HOST === '1' && runtimeHostAvailable()
    });
    // A main-owned title (Team worker label or canonical execution title) is
    // immutable against every provider's later first-prompt naming callback.
    if (opts?.tabNamerPrompt === null) llmNamedSessions.add(session.id);
    // Remember the worktree so the exit handler can prune it once the agent is
    // done (the `exit` event fires after the live session is dropped, so we
    // can't recover it from the session record then). Cache the owning project
    // root too — `git worktree remove` runs from the repo, not the worktree.
    if (req.workspaceEnvironmentId) {
      environmentBySession.delete(session.id);
      environmentBySession.set(session.id, req.workspaceEnvironmentId);
    } else if (worktreeInfo && !req.cohort?.executionId && !opts?.retainWorktree) {
      // Legacy ~/zcc-worktrees isolation — prune on exit. Managed Environments
      // are destroyed via maybeDestroyManagedEnvironmentOnExit instead.
      worktreeBySession.delete(session.id);
      worktreeBySession.set(session.id, { worktree: worktreeInfo, projectPath: project.path });
    }
    // OpenCode has no hook surface to deliver the first-prompt callback (see
    // CLAUDE.md's harness-provider notes), so fire the SAME tab-namer call
    // directly from the spawn-time prompt text main already has here. Guarded
    // by req.prompt being non-empty — a bare TUI launch or a resume relaunch
    // (which carries no prompt today) is naturally excluded, matching the "not
    // scheduled" requirement since this path is interactive-only. The explicit
    // !resumeSessionId/!opts?.resume check is a belt-and-suspenders guard: a
    // future "continue this session with a new instruction" launch could pass
    // BOTH a resume identity and a fresh prompt, which must not re-fire a
    // rename on a tab that already has a name.
    const tabNamerPrompt = opts?.tabNamerPrompt === undefined
      ? req.prompt?.trim()
      : opts.tabNamerPrompt?.trim();
    if (
      isOpenCodeProfile(selection.profile) &&
      tabNamerPrompt &&
      !req.resumeSessionId &&
      !opts?.resume
    ) {
      fireTabNamer(session.id, tabNamerPrompt);
    }
    return { ok: true, value: session };
  } catch (err) {
    // The 50-session cap surfaces as a distinct RESOURCE_LIMIT code so a CLI /
    // script can branch on "too many sessions" (exit 4) vs a real spawn failure.
    const message = String(err);
    const code = /cap reached/.test(message) ? 'RESOURCE_LIMIT' : 'PTY_SPAWN_FAILED';
    return { ok: false, code, message };
  }
}

/** Generic new-launch path. Principal and spawn-only metadata come from main callers. */
async function launchAuthorizedTerminal(
  req: CreateTerminalRequest,
  principal: LaunchPrincipalRef,
  spawnOpts?: Parameters<typeof createTerminalConfined>[1],
  teamId?: string,
  onCommitted?: (identity: { authorizationId: string; sessionId: string }) => void | Promise<void>,
  preissuedAuthorizationId?: string,
  preissuedInitialTask?: string,
  deadlineAt?: number,
  legacyPersonaFacetCompatibility = false,
   spawnLifecycle?: {
     maySpawn: () => Promise<boolean>;
     claimRunning: () => Promise<boolean>;
     withSpawnLock?: <T>(spawn: () => Promise<T>) => Promise<T>;
     /** Runs under `withSpawnLock` immediately after PtyManager creates session. */
     onSessionCreated?: (session: TerminalSession) => void;
   },
   /** Retained squad execution protected by this terminal's durable restore capability. */
   followUpExecutionId?: string
): Promise<Result<TerminalSession>> {
  const projects = store.listProjects();
  const foundProject = projects.find((candidate) => candidate.id === req.projectId);
  if (!foundProject) return { ok: false, code: 'NOT_FOUND', message: 'project not found' };
  const project = foundProject;
  // A resume id from the control plane (HTTP `POST /api/v1/cli-agents`, `zcc`) is untrusted:
  // validate it, prove it belongs to this project, then rewrite it into the profile's resume dialect.
  const externalResume = req.resumeSessionId !== undefined && isExternalResumePrincipal(principal.id);
  if (externalResume) {
    const authorized = await authorizeExternalResume(req, project, localHostId(), conversationHistory);
    if (!authorized.ok) return authorized;
    req = authorized.value;
  }
  // Opening prompt of a fresh launch: admitted before anything is authorized or spawned.
  // A restore re-attaches existing work and carries no new dispatch.
  if (req.prompt?.trim() && (!req.resumeSessionId || externalResume) && !spawnOpts?.resume && !spawnOpts?.reconnectTmuxId
    && !spawnOpts?.preallocatedSessionId) {
    const refusal = await admitPtyDispatch({
      projectId: project.id,
      entry: dispatchEntryForPrincipal(principal),
      origin: dispatchOriginForPrincipal(principal),
      promptText: preissuedInitialTask ?? req.prompt
    });
    if (refusal) return { ok: false, code: refusal.code, message: refusal.message };
  }
  if (project.remote) await refreshRemoteStartPathHosts(productServerUrl());
  const config = store.getConfig();
  const personaSnapshot = personas.list();
  const projectSettings = await getAuthoritativeProjectSettings(req.projectId);
  const effectiveLaunch = resolveEffectiveLaunch(req, project);
  const executionScope = launchExecutionScope(project, req, config);
  const frameworkPersona = resolveRequestFrameworkPersona(req, resolveFrameworkPersona);
  const resolvedPersonas = frameworkPersona ? [...personaSnapshot, frameworkPersona] : personaSnapshot;
  const plan = preflightLaunch(req, {
    principal: () => principal,
    // Capability-backed local tmux restore reuses the host-minted identity so
    // `tmux new-session -A -s cc-<id>` attaches to the surviving process.
    sessionId: spawnOpts?.preallocatedSessionId
      ? () => spawnOpts.preallocatedSessionId!
      : undefined,
    binding: () => ({
      consumerKind: principal.id.startsWith('control-plane:orchestrator:')
        ? 'orchestrator-child'
        : req.cohort ? 'team-slot' : 'terminal',
      personaId: req.personaId,
      teamId: req.cohort?.teamId,
      slotId: req.cohort?.slotId,
      scope: executionScope,
      autonomous: spawnOpts?.autonomous === true,
      deadlineAt
    }),
    resolve: () => ({
      project,
      // Full values are intentionally snapshotted into digest. Spawn path still
      // re-resolves and re-confines them as defense in depth.
      requestedCwd: req.cwd,
      requestedProfile: req.profile,
      requestedPersonaId: req.personaId,
      config,
      projectSettings,
      personas: resolvedPersonas,
      frameworkPersona,
      effectiveLaunch,
      storeRevision: launchDigest({ projects: projectsForStoreRevision(projects), config, projectSettings, personas: resolvedPersonas })
    })
  });
  const selection = resolveLaunchSelection({
    config,
    project,
    personas: personaSnapshot,
    requestedProfile: req.profile,
    requestedSource: req.profileSource,
    requestedPersonaId: frameworkPersona?.id ?? req.personaId,
    persona: frameworkPersona
  });
  if (!selection.ok) return { ok: false, code: selection.code, message: selection.message };
  // Discovery follows the checkout; the SSH PTY still belongs to this machine.
  // Legacy unbound SSH and main-owned scratch/worktrees keep their existing path.
  const hostDiscovery = discoveryForRegisteredLaunch(runtimeSupervisor, project, effectiveLaunch, req, selection.profile, config.nativeAgentDiscoveryEnabled === true);
  const installedVersion = hostDiscovery?.installedVersion ?? memoizeInstalledVersion(
    (adapterId) => installedHarnessVersion(config, adapterId)
  );
  const executionAuthorization = await preflightTerminalExecution({
    config,
    profile: selection.profile,
    persona: selection.personaId
      ? resolvedPersonas.find((candidate) => candidate.id === selection.personaId)
      : undefined,
    projectSettings,
    harnessRouting: req.harnessRouting,
    extraArgs: req.extraArgs,
    projectId: project.id,
    projectPath: effectiveLaunch.cwd,
    scope: executionScope,
    mode: principal.kind === 'interactive-user' ? 'interactive' : 'unattended',
    idempotencyKey: plan.idempotencyKey,
    legacyPersonaFacetCompatibility
  }, {
    consentStore: executionConsentStore,
    consentService: executionConsentService,
    installedVersion,
    discovery: hostDiscovery?.discovery
  }).catch((error) => ({ decision: 'blocked' as const, reason: error instanceof Error ? error.message : 'CLI discovery failed' }));
  if (executionAuthorization.decision === 'blocked') {
    return { ok: false, code: 'DENIED', message: `Structured execution unavailable: ${executionAuthorization.reason}` };
  }
  const principalBudget = resolveMaxLiveSessions(config);
  const existingPrincipal = launchPrincipals.get(principal.id);
  // Team policy is bound once by authorizeTeamLaunch/launchTeam. Reuse that
  // main-owned principal here so per-request limits such as 1/1 are not widened
  // to the generic ceiling while each slot enters the shared launch path.
  const boundPrincipal = principal.kind === 'team' && existingPrincipal?.kind === 'team'
    ? existingPrincipal
    : bindLaunchPrincipal(principal, {
        id: principal.id,
        allowedProjectIds: principal.kind === 'interactive-user'
          ? projects.map((candidate) => candidate.id)
          : [project.id],
        maxConcurrent: principal.kind === 'team' ? 32 : principalBudget,
        // Fixed interactive/control-plane/chat principals represent a launch source,
        // not one action. Bound each active burst by the same machine/session budget;
        // complete() resets non-team run accounting once the burst drains.
        maxLaunchesPerRun: principal.kind === 'team' ? 32 : principalBudget
      }, teamId);
  if (!boundPrincipal) return { ok: false, code: 'DENIED', message: 'principal binding unavailable' };
  // Only team policy needs to stay fixed once bound (see comment above) — other
  // principal kinds (interactive-user, schedule, automation) legitimately get a
  // fresh binding on every call (e.g. allowedProjectIds tracks the live project
  // list), so comparing against the previously cached binding would falsely
  // deny a launch whenever a project is added/removed/reordered between calls.
  if (principal.kind === 'team' && existingPrincipal
    && launchDigest(existingPrincipal) !== launchDigest(boundPrincipal)) {
    return { ok: false, code: 'DENIED', message: 'principal binding changed during run' };
  }
  launchPrincipals.set(principal.id, boundPrincipal);
  const finalPlan = finalizeLaunchPreflight(plan, executionAuthorization);
  const preissuedAuthorization = preissuedAuthorizationId
    ? launchAuthorization.get(preissuedAuthorizationId)
    : undefined;
  if (preissuedAuthorizationId && !preissuedAuthorization) {
    return { ok: false, code: 'DENIED', message: 'unknown authorization' };
  }
  if (preissuedAuthorization) {
    const expected = {
      principal,
      projectId: project.id,
      teamId: req.cohort?.teamId,
      slotId: req.cohort?.slotId,
      personaId: req.personaId,
      profileId: selection.profile,
      scope: executionScope,
      autonomous: spawnOpts?.autonomous === true,
      initialTaskDigest: launchDigest(preissuedInitialTask ?? req.prompt ?? '')
    };
    const actual = preissuedAuthorization.binding;
    if (preissuedAuthorization.principal.id !== expected.principal.id
      || preissuedAuthorization.principal.kind !== expected.principal.kind
      || preissuedAuthorization.projectId !== expected.projectId
      || actual.teamId !== expected.teamId
      || actual.slotId !== expected.slotId
      || actual.personaId !== expected.personaId
      || actual.profileId !== expected.profileId
      || actual.scope !== expected.scope
      || actual.autonomous !== expected.autonomous
      || actual.initialTaskDigest !== expected.initialTaskDigest) {
      return { ok: false, code: 'DENIED', message: 'preissued authorization binding mismatch' };
    }
  }
  let currentAuthorizationId = preissuedAuthorizationId;
  let jitPreissuedAuthorization = preissuedAuthorization;
  if (preissuedAuthorizationId && preissuedAuthorization) {
    const respawnOf = launchAuthorization.respawnPriorOf(preissuedAuthorizationId);
    launchAuthorization.revoke(preissuedAuthorizationId);
    const JITExpiresAt = Math.min(Date.now() + TEAM_AUTHORIZATION_TTL_MS, preissuedAuthorization.binding.deadlineAt ?? Infinity);
    const JITDecision = launchAuthorization.authorize({
      principal: preissuedAuthorization.principal,
      projectId: preissuedAuthorization.projectId,
      launchDigest: preissuedAuthorization.launchDigest,
      binding: preissuedAuthorization.binding,
      expiresAt: JITExpiresAt,
      respawnOf
    });
    if (JITDecision.decision === 'denied') {
      return { ok: false, code: 'DENIED', message: JITDecision.reason };
    }
    currentAuthorizationId = JITDecision.authorization.id;
    jitPreissuedAuthorization = launchAuthorization.get(currentAuthorizationId);
  }
  const coordinator = createLaunchCoordinator<CreateTerminalRequest, typeof plan.resolved, TerminalSession>({
    ledger: launchLedger,
    executionConsent: executionConsentStore,
    authorize: launchAuthorization,
    revalidate: async (authorizedPlan) => revalidateTerminalCommit(
      { ...authorizedPlan, executionAuthorization: finalPlan.executionAuthorization },
      selection.profile,
      selection.personaId ? resolvedPersonas.find((candidate) => candidate.id === selection.personaId) : undefined
    ),
    spawn: async (authorizedPlan) => {
      if (authorizedPlan.resolved.config.tmuxScope === 'all') await prepareTmuxAvailability();
      const request = await withPreparedNativeSession(
        authorizedPlan.request,
        authorizedPlan.resolved.effectiveLaunch.cwd,
        authorizedPlan.resolved.config
      );
      const skillSettings = await resolveCliSkillSettings({
        profile: selection.profile,
        req: request,
        project: authorizedPlan.resolved.project,
        config: authorizedPlan.resolved.config,
        persona: selection.personaId
          ? authorizedPlan.resolved.personas.find((candidate) => candidate.id === selection.personaId)
          : authorizedPlan.resolved.frameworkPersona,
        cwd: authorizedPlan.resolved.effectiveLaunch.cwd
      });
      const spawn = async () => {
      // Resolve the native-tool veto gate here (async) so the sync
      // createTerminalConfined can consume it (OBL-018). Shell launches need no
      // policy; a provider launch requires the hook be reachable when a plugin
      // owns tool policy, and the pty layer fails closed on the flag.
      const nativeToolPolicyRequired =
        request.profile !== 'shell' && (await resolveNativeToolPolicyRequired());
      const pluginInstructions = await resolveLaunchPluginInstructions(resolvePtyPluginInstructions, {
        sessionId: authorizedPlan.sessionId, threadId: spawnOpts?.threadId, projectId: request.projectId, profile: request.profile
      });
      const result = createTerminalConfined(request, {
        ...spawnOpts,
        ...(externalResume ? { externalResume: true as const } : {}),
        nativeToolPolicyRequired,
        // Main-resolved only; overrides any caller-supplied field.
        pluginInstructions,
        preallocatedSessionId: authorizedPlan.sessionId,
        launchSnapshot: {
          project: authorizedPlan.resolved.project,
          config: authorizedPlan.resolved.config,
          projectSettings: authorizedPlan.resolved.projectSettings,
          personas: authorizedPlan.resolved.personas,
          frameworkPersona: authorizedPlan.resolved.frameworkPersona
        },
        effectiveLaunch: authorizedPlan.resolved.effectiveLaunch,
        // Bound into finalPlan.digest; never re-mapped at spawn.
        authorizedModel: finalPlan.executionAuthorization.modelPin,
        skillSettings
      });
      if (!result.ok) throw new LaunchSpawnError(result.code, result.message);
      spawnLifecycle?.onSessionCreated?.(result.value);
      // Block the slot until the spawned session reports ready, so launchTeam's
      // per-slot loop serializes (each worker is durably recorded before the
      // next starts) and the request stays `in-progress` for the readiness
      // window (an exact retry gets IN_PROGRESS, not a premature completed
      // replay). The pre-spawn deadline gate in launchTeam already refuses a
      // launch whose deadline elapsed, so readiness no longer races a timeout.
      try {
        return await ptys.waitForReady(result.value.id, 30_000);
      } catch (error) {
        await terminateSpawnedLaunch(result.value.id, spawnOpts?.preallocatedSessionId);
        throw error;
      }
      };
      return runSpawnLifecycle(spawnLifecycle, spawn);
    },
    onCommitted: ({ authorizationId, sessionId }) => onCommitted?.({ authorizationId, sessionId }),
    beforeSpawn: spawnLifecycle?.maySpawn,
    afterSpawn: spawnLifecycle?.claimRunning,
    terminateSpawned: (session) => terminateSpawnedLaunch(session.id, spawnOpts?.preallocatedSessionId),
    onLaunched: ({ ledgerEntryId, authorizationId, session }) => {
      launchLedgerEntriesBySession.set(session.id, ledgerEntryId);
      launchAuthorizationBySession.set(session.id, authorizationId);
      const restoreCapabilityId = randomUUID();
      restoreCapabilities.put({
        id: restoreCapabilityId,
        request: finalPlan.request,
        sessionId: session.id,
        sessionProfile: session.profile,
        sessionTitle: session.title,
        remoteTmuxId: session.remoteTmuxId,
        followUpExecutionId,
        createdAt: Date.now(),
        permissionIntent: resolveLaunchPermissionIntent({
          request: finalPlan.request,
          config,
          projectSettings,
          persona: selection.personaId
            ? resolvedPersonas.find((candidate) => candidate.id === selection.personaId)
            : frameworkPersona
        })
      });
      if (ptys.getSession(session.id)) ptys.setRestoreCapabilityId(session.id, restoreCapabilityId);
      const status = providerFor(session.profile as LaunchProfileId).adapter.status;
      if (status?.mode === 'output-activity' || status?.mode === 'screen-scan') {
        outputActivity.onTurnStart(session.id);
      }
    },
    onLedgerError: (error) => logMainError('launch ledger post-spawn transition', error)
  });
  return coordinator.launch(jitPreissuedAuthorization && currentAuthorizationId
    ? { ...finalPlan, preissuedAuthorization: { id: currentAuthorizationId, binding: jitPreissuedAuthorization.binding } }
    : finalPlan) as Promise<Result<TerminalSession>>;

  async function revalidateTerminalCommit(
    authorizedPlan: typeof finalPlan,
    profile: LaunchProfileId,
    persona: Persona | undefined
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const currentProjects = store.listProjects();
    const currentProject = currentProjects.find((candidate) => candidate.id === project.id);
    if (!currentProject) return { ok: false, reason: 'project identity changed after preflight' };
    const currentConfig = store.getConfig();
    const currentSettings = await getAuthoritativeProjectSettings(project.id);
    const currentPersonaCatalog = personas.list();
    const currentFrameworkPersona = !authorizedPlan.request.personaId && authorizedPlan.request.frameworkIds?.length
      ? resolveFrameworkPersona(
          authorizedPlan.request.frameworkIds,
          !(authorizedPlan.request.prompt?.trim() || authorizedPlan.request.extraArgs?.length)
        )
      : undefined;
    const currentPersonas = currentFrameworkPersona
      ? [...currentPersonaCatalog, currentFrameworkPersona]
      : currentPersonaCatalog;
    const currentRevision = launchDigest({ projects: projectsForStoreRevision(currentProjects), config: currentConfig, projectSettings: currentSettings, personas: currentPersonas });
    const common = revalidateCommonLaunchCommit(authorizedPlan, {
      project: currentProject,
      storeRevision: currentRevision,
      liveCount: currentLaunchCapacityUsage(),
      capacity: resolveMaxLiveSessions(currentConfig)
    });
    if (!common.ok) return common;
    const currentEffectiveLaunch = revalidateEffectiveLaunch(authorizedPlan.resolved.effectiveLaunch, currentProject);
    if (!currentEffectiveLaunch.ok) return currentEffectiveLaunch;
    const currentExecution = await preflightTerminalExecution({
      config: currentConfig,
      profile,
      persona: currentFrameworkPersona ?? (persona?.id
        ? currentPersonas.find((candidate) => candidate.id === persona.id)
        : undefined),
      projectSettings: currentSettings,
      harnessRouting: authorizedPlan.request.harnessRouting, extraArgs: authorizedPlan.request.extraArgs,
      projectId: project.id, projectPath: authorizedPlan.resolved.effectiveLaunch.cwd, scope: launchExecutionScope(currentProject, authorizedPlan.request, currentConfig),
      mode: principal.kind === 'interactive-user' ? 'interactive' : 'unattended',
      idempotencyKey: authorizedPlan.idempotencyKey,
      legacyPersonaFacetCompatibility
    }, {
      consentStore: executionConsentStore,
      installedVersion,
      discovery: hostDiscovery?.discovery
    });
    if (currentExecution.decision === 'blocked') return { ok: false, reason: currentExecution.reason };
    return compareCommitExecution(currentExecution, authorizedPlan.binding, authorizedPlan.executionAuthorization);
  }
}

/** Interactive renderer launch: main derives identity, authorizes once, then commits. */
const agentTerminalBudget = createAgentTerminalBudget(id => {
  const session = ptys.getSession(id);
  return !!session && session.status !== 'exited';
});

export async function createInteractiveTerminal(req: CreateTerminalRequest): Promise<Result<TerminalSession>> {
  if (req.agentOwnerId !== undefined) {
    const ownerId = req.agentOwnerId;
    if (typeof ownerId !== 'string' || req.profile !== 'shell') return { ok: false, code: 'DENIED', message: 'Invalid agent shell owner' };
    return agentTerminalBudget.launch(ownerId, async () => {
      const local = ptys.getSession(ownerId);
      if (local) return local.projectId === req.projectId && local.status !== 'exited';
      try {
        const response = await fetch(new URL(`api/v1/threads/${encodeURIComponent(ownerId)}`, productServerUrl()), { signal: AbortSignal.timeout(2000) });
        if (!response.ok) return false;
        const body = await response.json() as { thread?: { id?: string; projectId?: string } };
        return body.thread?.id === ownerId && body.thread.projectId === req.projectId;
      } catch { return false; }
    }, () => createInteractiveTerminalUnbudgeted(req));
  }
  return createInteractiveTerminalUnbudgeted(req);
}

async function createInteractiveTerminalUnbudgeted(req: CreateTerminalRequest): Promise<Result<TerminalSession>> {
  const release = req.worktreeInfo ? reserveWorktree(req.worktreeInfo.path) : undefined;
  try {
    const launched = await launchAuthorizedTerminal(req, { kind: 'interactive-user', id: 'interactive:local' });
    if (!launched.ok && req.workspaceEnvironmentId) {
      await destroyProvisionedEnvironment(req.workspaceEnvironmentId);
    }
    return launched;
  } catch (error) {
    if (req.workspaceEnvironmentId) await destroyProvisionedEnvironment(req.workspaceEnvironmentId);
    throw error;
  } finally {
    release?.();
  }
}

const inspectWorkerLaunch: InspectWorkerLaunch = async (projectId, sessionId, principal) => {
  // The managers supply all identities from their own durable reservation.
  // Missing or pruned evidence remains unknown; an absent process is not proof.
  return workerRecoveryEvidence(await launchLedger.list(), store.listProjects().find(project => project.id === projectId), sessionId, principal);
};

/** Scheduler/Goal Manager path: options and principal are main-derived before authorization. */
async function launchBackgroundTerminal(
  opts: TerminalLaunchOptions,
  principal: LaunchPrincipalRef
): Promise<TerminalSession> {
  let spawnAttempted = false;
  try {
  opts = applyUnattendedScheduledLaunch(opts);
  const projects = store.listProjects();
  const project = projects.find((candidate) => candidate.id === opts.projectId);
  if (!project) throw new LaunchSpawnError('NOT_FOUND', 'project not found');
  const hostProblem = cliHostProblem({}, project, localHostId());
  if (hostProblem) throw new LaunchSpawnError('HOST_UNSUPPORTED', hostProblem);
  const effectiveLaunch = resolveEffectiveLaunch(opts, project);
  const projectSettings = await getAuthoritativeProjectSettings(project.id);
  const executionScope = launchExecutionScope(project, opts, opts.config);
  const plan = preflightLaunch(opts, {
    principal: () => principal,
    // Managers persist this main-owned identity before execution so an
    // interrupted acknowledgement can be correlated with its worker.
    sessionId: () => opts.preallocatedSessionId ?? randomUUID(),
    binding: () => ({
      consumerKind: opts.cohort ? 'team-slot' : 'terminal', personaId: opts.persona?.id,
      teamId: opts.cohort?.teamId, slotId: opts.cohort?.slotId,
      scope: executionScope, autonomous: opts.autonomous === true
    }),
    resolve: () => ({
      project,
      requestedCwd: opts.cwd,
      requestedProfile: opts.profile,
      requestedPersonaId: opts.persona?.id,
      config: opts.config,
      projectSettings,
      effectiveLaunch,
      storeRevision: launchDigest({
        projects: projectsForStoreRevision(projects),
        config: opts.config,
        projectSettings,
        persona: opts.persona
      })
    })
  });
  const installedVersion = memoizeInstalledVersion(
    (adapterId) => installedHarnessVersion(opts.config, adapterId)
  );
  const executionAuthorization = await preflightTerminalExecution({
    config: opts.config,
    profile: opts.profile,
    persona: opts.persona,
    projectSettings,
    harnessRouting: opts.harnessRouting,
    extraArgs: opts.extraArgs,
    projectId: project.id,
    projectPath: effectiveLaunch.cwd,
    scope: executionScope,
    mode: opts.scheduled || opts.autonomous ? 'unattended' : 'headless',
    idempotencyKey: plan.idempotencyKey
  }, {
    consentStore: executionConsentStore,
    installedVersion
  });
  if (executionAuthorization.decision === 'blocked') {
    throw new LaunchSpawnError('DENIED', `Structured execution unavailable: ${executionAuthorization.reason}`);
  }
  const boundPrincipal = bindLaunchPrincipal(principal, {
    id: principal.id, allowedProjectIds: [project.id],
    maxConcurrent: resolveMaxLiveSessions(opts.config),
    maxLaunchesPerRun: resolveMaxLiveSessions(opts.config)
  }, opts.cohort?.teamId);
  if (!boundPrincipal) throw new LaunchSpawnError('DENIED', 'principal binding unavailable');
  launchPrincipals.set(principal.id, boundPrincipal);
  const finalPlan = finalizeLaunchPreflight(plan, executionAuthorization);
  const coordinator = createLaunchCoordinator<TerminalLaunchOptions, typeof plan.resolved, TerminalSession>({
    ledger: launchLedger,
    executionConsent: executionConsentStore,
    authorize: launchAuthorization,
    revalidate: async (authorizedPlan) => {
      const currentProjects = store.listProjects();
      const currentProject = currentProjects.find((candidate) => candidate.id === project.id);
      if (!currentProject) return { ok: false as const, reason: 'project identity changed after preflight' };
      const currentConfig = store.getConfig();
      const currentSettings = await getAuthoritativeProjectSettings(project.id);
      const currentPersona = opts.persona?.id
        ? personas.list().find((candidate) => candidate.id === opts.persona!.id)
        : undefined;
      const currentRevision = launchDigest({
        projects: projectsForStoreRevision(currentProjects),
        config: currentConfig,
        projectSettings: currentSettings,
        persona: currentPersona
      });
      const common = revalidateCommonLaunchCommit(authorizedPlan, {
        project: currentProject,
        storeRevision: currentRevision,
        liveCount: currentLaunchCapacityUsage(),
        capacity: resolveMaxLiveSessions(currentConfig)
      });
      if (!common.ok) return common;
      const currentEffectiveLaunch = revalidateEffectiveLaunch(authorizedPlan.resolved.effectiveLaunch, currentProject);
      if (!currentEffectiveLaunch.ok) return currentEffectiveLaunch;
      const currentExecution = await preflightTerminalExecution({
        config: currentConfig,
        profile: authorizedPlan.request.profile,
        persona: currentPersona,
        projectSettings: currentSettings,
        harnessRouting: authorizedPlan.request.harnessRouting,
        extraArgs: authorizedPlan.request.extraArgs,
        projectId: currentProject.id,
        projectPath: authorizedPlan.resolved.effectiveLaunch.cwd,
        scope: launchExecutionScope(currentProject, authorizedPlan.request, currentConfig),
        mode: authorizedPlan.request.scheduled || authorizedPlan.request.autonomous ? 'unattended' : 'headless',
        idempotencyKey: authorizedPlan.idempotencyKey
      }, {
        consentStore: executionConsentStore,
        installedVersion
      });
      if (currentExecution.decision === 'blocked') return { ok: false as const, reason: currentExecution.reason };
      return compareCommitExecution(currentExecution, authorizedPlan.binding, finalPlan.executionAuthorization);
    },
    spawn: async (authorizedPlan) => {
      const spawnLaunch = materializeEffectiveLaunch(authorizedPlan.resolved.effectiveLaunch);
      if (authorizedPlan.resolved.config.tmuxScope === 'all') await prepareTmuxAvailability();
      const request = await withPreparedNativeSession(
        authorizedPlan.request,
        spawnLaunch.cwd,
        authorizedPlan.resolved.config
      );
      const pluginInstructions = await resolveLaunchPluginInstructions(resolvePtyPluginInstructions, {
        sessionId: authorizedPlan.sessionId, threadId: request.threadId, projectId: request.projectId, profile: request.profile
      });
      spawnAttempted = true;
      // Scheduler/background launches honour the persona skill allowlist exactly like interactive ones.
      const skillSettings = await resolveCliSkillSettings({
        profile: authorizedPlan.request.profile,
        req: { cohort: authorizedPlan.request.cohort, projectId: authorizedPlan.request.projectId },
        project: authorizedPlan.resolved.project,
        config: authorizedPlan.resolved.config,
        persona: authorizedPlan.request.persona,
        cwd: spawnLaunch.cwd
      });
      const session = createTerminalFromAuthorizedPlan({
        ...request,
        // Main-resolved only; never carried over from the request.
        pluginInstructions,
        cwd: spawnLaunch.cwd,
        ...(skillSettings ? { skillSettings } : {}),
        projectSettings: authorizedPlan.resolved.projectSettings,
        preallocatedSessionId: authorizedPlan.sessionId,
        // Always the digest-bound preflight value — overrides any caller field.
        authorizedModel: finalPlan.executionAuthorization.modelPin
      });
      return ptys.waitForReady(session.id);
    },
    onLaunched: ({ ledgerEntryId, authorizationId, session }) => {
      launchLedgerEntriesBySession.set(session.id, ledgerEntryId);
      launchAuthorizationBySession.set(session.id, authorizationId);
    },
    onLedgerError: (error) => logMainError('launch ledger post-spawn transition', error)
  });
  const result = await coordinator.launch(finalPlan);
  if (!result.ok) throw new LaunchSpawnError(result.code, result.message);
      const session = result.value;
      const restoreCapabilityId = randomUUID();
      session.restoreCapabilityId = restoreCapabilityId;
      restoreCapabilities.put({
        id: restoreCapabilityId,
        request: {
          ...finalPlan.request,
          environment: finalPlan.request.environment === 'runtime-host' ? 'local' : finalPlan.request.environment
        },
        sessionId: session.id,
        sessionProfile: session.profile,
        sessionTitle: session.title,
        remoteTmuxId: session.remoteTmuxId,
        createdAt: Date.now()
      });
      return session;
  } catch (error) {
    // Once process creation was attempted, a readiness/persistence error cannot
    // establish that execution never started. Managers retain their reservation.
    throw launchFailure(spawnAttempted, error);
  }

}

function createTerminalFromAuthorizedPlan(opts: TerminalLaunchOptions): TerminalSession {
  return ptys.create(opts);
}

function currentLaunchCapacityUsage(): number {
  const manager = ptys as PtyManager & {
    liveCount?: () => number;
    listAll?: () => TerminalSession[];
  };
  return manager.liveCount?.() ?? manager.listAll?.().length ?? 0;
}

/**
 * Assemble the orchestrator's opening prompt: the team's own `initialPrompt`
 * (if any) followed by a roster of the workers just launched, so the
 * orchestrator can delegate to them by session id via `agent_send`. Every
 * worker auto-seeds into the discovery registry on spawn (see the
 * `sessionUpdated` handler), so a raw session id is immediately addressable —
 * the agent doesn't need the worker to `register_agent` first.
 *
 * Returns the team prompt verbatim when there are no workers (a solo
 * orchestrator), so a promptless team still launches cleanly.
 */
function orchestratorPrompt(
  team: Team,
  roster: RosterEntry[],
  goal?: string
): string {
  const base = team.initialPrompt?.trim() ?? '';
  // Autonomous run: fold the goal + the unattended-run contract into the prompt
  // so the orchestrator holds the goal and knows to call complete_autonomous_run
  // when it's met. The goal arrives already trimmed/capped from the caller.
  const goalBriefing = goal
    ? `Autonomous team run. Goal: ${goal}. This run is UNATTENDED: the user is not ` +
      `watching and cannot answer questions. Never ask the user — do NOT use ` +
      `AskUserQuestion; make reasonable assumptions, decide, and proceed, noting any ` +
      `assumptions in your final summary. When (and only when) the goal is fully ` +
      `achieved, post your final summary and call complete_autonomous_run with a ` +
      `markdown overview of what the team accomplished — this closes the workers and ` +
      `records the result while leaving your tab open for review. Do not stop until ` +
      `the goal is met.`
    : '';
  // No workers → a solo orchestrator; still fold in the goal briefing if any.
  if (roster.length === 0) {
    return [base, goalBriefing].filter(Boolean).join('\n\n');
  }
  const lines = roster.filter((r) => r.sessionId).map((r) => `- ${r.label} — session \`${r.sessionId}\``);
  const briefing = [
    `You are the orchestrator of the "${team.name}" team. Your workers are already running:`,
    ...lines,
    '',
    'Delegate to a worker by sending it a message with the `agent_send` tool, addressing it by its session id (the `to` field). Do not poll `agent_inbox`; replies inject when idle. Call `agent_inbox` only after an injected notification. Coordinate the work, then summarise the outcome.'
  ].join('\n');
  return [base, goalBriefing, briefing].filter(Boolean).join('\n\n');
}

// The standby line defers the snapshot until the prompt settles; a resumed worker
// snapshots immediately, so it gets the immediate variant instead of a conflicting pair.
const WORKER_SNAPSHOT_AFTER_STANDBY = 'After your standby prompt settles, call `execution.snapshot` once for this execution.';
const WORKER_SNAPSHOT_NOW = 'Call `execution.snapshot` once for this execution now (see Recovery resume below).';

export function jobWorkerPrompt(input: {
  executionId?: string;
  slotId: string;
  label: string;
  personaName: string;
  recoveryResume?: boolean;
  transport?: SquadTransport;
}): string {
  // Thread messages queue behind the active turn. The PTY snapshot workaround
  // can keep that turn busy indefinitely, starving the already queued assignment.
  const standby = input.transport === 'MODERN' && !input.recoveryResume
    ? 'Reply only "Ready" and end this turn immediately without calling tools. Your assignment arrives as a separate message in this thread.'
    : (input.recoveryResume ? WORKER_SNAPSHOT_NOW : WORKER_SNAPSHOT_AFTER_STANDBY)
      + ' If it shows a work unit CLAIMED for your slot, execute that unit using its task and claim fence even when no pasted assignment is visible; this recovers a launch-time terminal-input race.';
  const lines = [
    `Team worker standby. You are ${input.label} (${input.personaName}), slot \`${input.slotId}\`${input.executionId ? ` in execution \`${input.executionId}\`` : ''}.`,
    'Your working directory is the trusted project workspace. Wait for an assignment for this slot; each assignment carries a fully-specified work unit — its task is the complete instruction. When it arrives, EXECUTE it: do the task using the file scope, the upstream results included in the assignment, and your own reading of the project workspace. Do the work yourself; do not wait for extra "source context" to be pushed to you and do not ask the coordinator to re-explain a task you can carry out. Do not, however, start the overall job or units not assigned to this slot.',
    'Do not poll `agent_inbox`. ' + standby + ' Execute only bounded work assigned to this slot. If required material is unavailable, use execution.work.block to request it. Never report unperformed work as complete. Keep the result within 2048 characters and omit structuredResult unless the unit declares an output. Close every unit through exactly one structured outcome: `execution.work.complete`, `execution.work.fail`, `execution.work.block`, or `execution.work.release`. Call the ZCC execution MCP tool exposed in your own tool list, not a separate Python bridge or a colon-form tool name. On OpenCode, `execution.work.complete` is exposed as `zcc-inbox_execution_work_complete`. Do not use `agent_send` for routine progress or results.',
    'Handle routine setup and verification yourself. Check project instructions, scripts, installed tools and permitted alternatives before escalating. Use the provider approval flow for command or directory access. Ask the coordinator first for setup, verification or scope decisions. Never duplicate a permission prompt as a human blocker or treat a chat reply as permission. Respect denials. If a required check remains impossible, report what you tried and the exact unresolved constraint. After opening a blocker, end the turn immediately so the answer can arrive.',
    'Use `execution.work.block` ONLY when you genuinely cannot proceed, and pick the audience: `audience: "coordinator"` for routine decisions including ONE specific, decidable plan/spec choice from the coordinator (e.g. which of two interfaces to target, an ambiguous path) — phrase it as a single concrete question the coordinator can answer, and the worker resumes automatically once answered; `audience: "human"` only when a real human decision or credential is required. Do not block just because a task looks large or under-detailed — attempt it. Do not use AskUserQuestion. While blocked, do not poll `execution.delivery.pull`. Responses arrive as a notification. Call `execution.delivery.pull` only after an injected notification. Delivery is at-least-once and may repeat after a crash: use the stable deliveryId as an idempotency key, apply side effects idempotently or transactionally where possible, and persist a completed-application marker only after successful application (or atomically with it). If that completed marker already exists, do not apply the payload again. A crash before that marker may replay delivery, so do not claim exactly-once processing. Then call `execution.delivery.ack` with the deliveryId and leaseId: set `delivered: true` once you have applied the response in this session, and set `delivered: false` with an error ONLY when applying the payload genuinely failed. Pulling then acking IS the entire way to consume a response — never call `execution.resume` or `execution.respond` to accept your own delivered answer. Those are owner-only control tools; a worker or coordinator calling them fails with "execution not found for caller", and that authorization denial is NOT an application failure — do not report it as a delivery `error` or you will loop the response forever.'
  ];
  if (input.recoveryResume) {
    lines.push(`Recovery resume: this worker reopened its own native session for slot \`${input.slotId}\`${input.executionId ? ` in execution \`${input.executionId}\`` : ''}. Your earlier conversation is prior context, not current authority. Call execution.snapshot once now. Continue only a unit currently CLAIMED for this slot, using its current claim fence; prior claim ids are invalid. Do not redo work the snapshot shows COMPLETED, and do not resume units not claimed for this slot.`);
  }
  return lines.join('\n\n');
}

/**
 * A Team goal can name source files directly. Main resolves any file the operator
 * names that the shared source policy allows (under the project root, HOME or the
 * clone root, never a credential store or Zana's own state) and sends it through the
 * same registry as picker-selected sources. The location of a named plan/source NEVER
 * constrains where execution happens (that is always the project); it is only a read
 * input to snapshot, so a plan kept outside the project (e.g. a doc vault under HOME)
 * resolves too. Write confinement is enforced separately at execution time.
 */
export async function goalExecutionSourcePaths(
  goal: string,
  home: string,
  userHome: string = homedir(),
  /** The clone root, Zana's data folders and other protected paths: the rest of the source policy's bases. */
  opts: { cloneRoot?: string; dataDirs?: readonly string[]; protectedRoots?: readonly string[] } = {}
): Promise<ExecutionSourcePathDescriptor[]> {
  const paths = new Map<string, ExecutionSourcePathDescriptor>();
  // Allowed READ bases follow Rule 2's trust anchors (the project root, HOME and the clone
  // root); a base that doesn't resolve (a remote project root) is dropped. Secrets inside
  // them stay refused. One policy with Squad proposals and the source registry.
  const policy = await resolveSourcePolicy(realpath, { projectRoot: home, home: userHome, ...opts });
  const rawCandidates: string[] = [];
  // 1. Quoted paths (preserves spaces in "C:\Program Files\..." or '/path with space/...')
  for (const m of goal.matchAll(/["'`]((?:[A-Za-z]:[/\\]|\/|~\/)[^"'`]+)["'`]/g)) {
    if (m[1]) rawCandidates.push(m[1]);
  }
  // 2. Unquoted paths
  for (const m of goal.matchAll(/(?:^|[\s(])((?:[A-Za-z]:[/\\]|\/|~\/)[^\s`'"),;:]+)/g)) {
    if (m[1]) rawCandidates.push(m[1]);
  }
  // 3. `@path` mentions, as the composer writes a dropped, picked or typeahead file:
  // project-relative inside the project, absolute outside it. Same policy checks below.
  rawCandidates.push(...goalMentionPaths(goal, home));
  for (const match of rawCandidates) {
    const trimmed = match.trim().replace(/^[`'"(]+|[`'"),;:]+$/g, '');
    // A leading `~/` names the user's HOME, which the shell would have expanded.
    const raw = trimmed.startsWith('~/') ? join(userHome, trimmed.slice(2)) : trimmed;
    const candidates = [raw];
    if (raw.endsWith('.')) candidates.push(raw.slice(0, -1));
    for (const candidate of candidates) {
      try {
        const real = await realpath(candidate);
        // The link walk sees a link into a protected location, which the realpath alone does not.
        if (await sourceRefusal(candidate, real, policy)) continue;
        // realpath does not resolve hard links; the registry refuses a linked file at Launch, which would fail the whole launch.
        const linked = await lstat(real);
        // Launch attaches regular files only (a folder fails NOT_REGULAR_FILE) and refuses a hard-linked one.
        if (!linked.isFile() || linked.nlink > 1) continue;
        const representations = new Set([candidate, real]);
        for (const path of [...representations]) {
          if (path.startsWith('/private/var/')) representations.add(path.slice('/private'.length));
          else if (path.startsWith('/var/')) representations.add(`/private${path}`);
        }
        const existing = paths.get(real);
        paths.set(real, {
          exactPath: existing?.exactPath ?? candidate,
          canonicalPath: real,
          representations: [...new Set([...(existing?.representations ?? []), ...representations])]
        });
        break;
      } catch {
        // Try a terminal sentence-period-free form before ignoring this token.
      }
    }
  }
  return [...paths.values()];
}

/**
 * The team dies with its lead. Given the id of a session that just exited and a
 * snapshot of every live session, close every OTHER still-live member of the
 * exiting session's cohort — but ONLY when the exiting session was the
 * orchestrator (host-stamped `role:'orchestrator'` at launch, never
 * self-declared). A worker exit tears down nothing; a non-team session has no
 * cohort and is a no-op.
 *
 * Pure over its injected deps so the cascade is unit-testable without the pty
 * exit closure. `getSession` must still resolve the exiting session (safe on the
 * real path: finalizeExit emits `exit` BEFORE dropping it from the live map).
 * `close` should be idempotent (closeExpected is), so re-closing a member the
 * autonomous supervisor already tore down is a harmless no-op, and workers can
 * never re-enter this branch — so there is no cascade loop. Returns the closed
 * member ids (for logging/tests).
 */
export function cascadeCloseTeamOnOrchestratorExit(deps: {
  exitedSessionId: string;
  getSession: (id: string) => TerminalSession | null;
  listAll: () => TerminalSession[];
  close: (id: string) => boolean;
}): { teamName: string; cohortId: string; closed: string[] } | null {
  const cohort = deps.getSession(deps.exitedSessionId)?.cohort;
  if (cohort?.role !== 'orchestrator') return null;
  if (cohort.executionId) return null;
  const closed: string[] = [];
  for (const member of deps.listAll()) {
    if (member.id === deps.exitedSessionId) continue;
    if (member.cohort?.cohortId !== cohort.cohortId) continue;
    if (member.status === 'exited') continue;
    if (deps.close(member.id)) closed.push(member.id);
  }
  return { teamName: cohort.teamName, cohortId: cohort.cohortId, closed };
}

const TEAM_AUTHORIZATION_TTL_MS = 2 * 60_000;
const teamColdStarts = new KeyedColdStartSemaphore(1);

function resolvedTeamProfile(
  project: Project, personaSnapshot: readonly Persona[], persona: Persona, transport: SquadTransport | undefined
): LaunchProfileId {
  if (persona.baseProfile) return persona.baseProfile;
  const config = store.getConfig();
  const selected = resolveLaunchSelection({
    config, project, personas: personaSnapshot,
    requestedProfile: 'claude', requestedSource: 'seeded-default',
    requestedPersonaId: persona.id, persona
  });
  // Only replace the compatibility fallback. Explicit persona and harness
  // choices (including their permission posture) keep their existing precedence.
  if (transport === 'MODERN' && selected.ok && selected.source === 'adapter-compatibility') {
    const { providerId } = resolveThreadProviderDefault(project.defaultThreadProviderId, config.defaultThreadProviderId);
    const family = providerId && harnessFamilyForThreadProviderId(providerId);
    if (family) return family;
  }
  return selected.ok ? selected.profile : 'claude';
}

/** Trusted desktop-only exact-native recovery facts. Native ids never leave main. */
const desktopNativeRecovery = createDesktopNativeRecovery({
  projects: store,
  teams,
  personas,
  expandTeamSlots,
  resolveTeamProfile: resolvedTeamProfile,
  neverStartedSlots: (record) => teamLifecycle.neverStartedSlotsSync(record.callerPrincipalId, record.teamLaunchRequestId),
  modernSlotExpectation: (record, project, profile) => {
    // Main-side existence check: a Modern resume needs the retained checkout on disk.
    try {
      const environmentPath = realpathSync(record.squadWorktree?.path ?? project.path);
      if (!statSync(environmentPath).isDirectory()) return undefined;
      return { providerId: canonicalThreadProviderId(harnessFamilyOf(profile) ?? profile),
        ...(project.hostId ? { hostId: project.hostId } : {}), environmentPath };
    } catch { return undefined; }
  }
});

/** Advisory only: surface tier-fit warnings for a submitted plan; never blocks registration. */
export function logPlanTierFit(
  executionId: string,
  workUnits: readonly ExecutionWorkUnitInput[],
  resolvedModels: readonly ResolvedModelSnapshotV1[] | undefined
): void {
  if (!resolvedModels?.length) return;
  const { findings } = summarizePlanTierFit(workUnits, resolvedModels.map((model) => ({ ...model, personaId: model.personaId ?? '' })));
  if (findings.length === 0) return;
  logMainInfo('plan tier fit', `execution ${executionId}: ${findings.map((finding) => `${finding.kind}: ${finding.detail}`).join('; ')}`);
}

/** Plan fact for admission: the slot's resolved skill allowlist; absent for an unrestricted slot. */
export function slotSkillAllowlistFact(
  team: Pick<Team, 'leanWorkers'> | undefined,
  personaSnapshot: readonly Pick<Persona, 'id' | 'skills'>[],
  personaId: string | undefined,
  slotId: string
): { skillAllowlist?: string[] } {
  const persona = personaSnapshot.find((candidate) => candidate.id === personaId);
  if (!persona) return {};
  const skillAllowlist = effectiveSkills(team, persona, isOrchestratorSlotId(slotId) ? 'orchestrator' : 'worker');
  return skillAllowlist === undefined ? {} : { skillAllowlist };
}

/**
 * Plan fact for admission: the slot's effective MCP allowlist (includes `zcc-inbox`); absent for an
 * unrestricted slot, or (D7) when the slot's harness cannot deliver MCP at all (shell, remote CLI
 * sessions) so a list there is not a restriction the launch can honour.
 */
export function slotMcpAllowlistFact(
  team: Pick<Team, 'leanWorkers'> | undefined,
  personaSnapshot: readonly Pick<Persona, 'id' | 'mcpServers'>[],
  personaId: string | undefined,
  slotId: string,
  delivery: { provider: string | undefined; remoteCli: boolean }
): { mcpServers?: string[] } {
  if (delivery.provider === 'shell' || delivery.remoteCli) return {};
  const persona = personaSnapshot.find((candidate) => candidate.id === personaId);
  if (!persona) return {};
  const mcpServers = resolveModernMcpAllowlist(persona, isOrchestratorSlotId(slotId) ? 'orchestrator' : 'worker');
  return mcpServers === undefined ? {} : { mcpServers };
}

/** Resolve Team slot route facts in main before durable execution is claimed. */
async function resolveTeamModelSnapshots(
  projectId: string,
  request: { teamId: string; slots: readonly { initialTask: string }[]; launchRequestId?: string }
): Promise<ResolvedModelSnapshotV1[]> {
  const project = store.listProjects().find((candidate) => candidate.id === projectId);
  const rawTeam = teams.list().find((candidate) => candidate.id === request.teamId);
  if (!project || !rawTeam) throw new Error('team or project not found');
  const pinnedModels = pinTransportForLaunch(rawTeam, project, request.launchRequestId);
  if (!pinnedModels.ok) throw new Error(pinnedModels.message);
  const team = pinnedModels.team;
  const hostProblem = teamHostProblem(project, localHostId());
  if (hostProblem) throw new Error(hostProblem);
  const slots = expandTeamSlots(team);
  if (slots.length !== request.slots.length) throw new Error('task count does not match host-expanded Team slots');
  const config = store.getConfig();
  const projectSettings = await getAuthoritativeProjectSettings(projectId);
  const personaSnapshot = personas.list();
  const missingPersonas = slots.filter((slot) => !personaSnapshot.some((candidate) => candidate.id === slot.personaId)).map((slot) => slot.personaId);
  if (missingPersonas.length > 0) throw new UnknownPersonaError(missingPersonas);
  const verified = await verifyHarnesses(config);
  const observedAt = Date.now();
  // One engine-tagged version read per harness for the whole snapshot, shared by every slot.
  const installedVersionOf = memoizeInstalledVersion((adapterId) => installedHarnessVersion(config, adapterId));
  const resolveThreadModel = threadSlotModels(projectId);
  return Promise.all(slots.map(async (slot, index) => {
    const persona = personaSnapshot.find((candidate) => candidate.id === slot.personaId);
    if (!persona) throw new Error(`unknown persona: ${slot.personaId}`);
    const profile = resolvedTeamProfile(project, personaSnapshot, persona, team.transport);
    const sharedProvider = providerFor(profile);
    const input = { config, persona, projectSettings, profile, extraArgs: [], scope: launchExecutionScope(project, {}, config) };
    // Slots resolve concurrently: each gets its own live-inventory view.
    const provider = team.transport === 'MODERN' ? sharedProvider : await liveScopedProviderFor(sharedProvider, { cwd: project.path, config });
    const engine = engineModelSources(sharedProvider, installedVersionOf, { cwd: project.path, config }, project);
    const { model, provider: routedProvider } = team.transport === 'MODERN'
      ? await resolveThreadModel(provider, input, undefined, engine)
      : await resolveSlotModel(provider, input, { cwd: project.path, config }, undefined, engine);
    const role = resolveRoleTarget(routedProvider, input);
    const roleOwnedModel = !!role.targetId && routedProvider.nativeRolePinsModel;
    const target = routedProvider.adapter.descriptor.targets?.models.find((candidate) => candidate.id === model.targetId);
    const verifiedProvider = verified.find((candidate) => candidate.family === provider.adapter.descriptor.id);
    const providerAvailable = provider.adapter.descriptor.id === 'shell'
      || (verifiedProvider?.enabled === true && verifiedProvider.installed);
    return {
      // Execution MCP supplies opaque ordered tasks; index disambiguates duplicate personas.
      slotId: slots[index].slotId,
      personaId: slot.personaId,
      ...(slot.label !== undefined ? { label: slot.label } : {}),
      ...(effectiveRoles(slot, persona) !== undefined ? { roles: effectiveRoles(slot, persona) } : {}),
      provider: team.transport === 'MODERN' ? canonicalThreadProviderId(harnessFamilyOf(profile) ?? profile) : provider.adapter.descriptor.id,
      ...(roleOwnedModel || !model.targetId ? {} : { model: model.targetId }),
      ...(model.level ? { level: model.level } : {}),
      ...(target?.level ? { level: target.level } : {}),
      health: providerAvailable ? 'available' as const : 'unknown' as const,
      observedAt,
      maxAgeMs: 30_000,
      ...(roleOwnedModel ? { roleOwnedModel: true } : {}),
      // Dispatch-time skill reach: absent for an unrestricted slot so those records stay byte-identical.
      ...slotSkillAllowlistFact(team, personaSnapshot, slot.personaId, slots[index].slotId),
      ...slotMcpAllowlistFact(team, personaSnapshot, slot.personaId, slots[index].slotId,
        { provider: provider.adapter.descriptor.id, remoteCli: team.transport !== 'MODERN' && !!project.remote })
    };
  }));
}

/** Identity-only Modern fence for authorization binding; provider/host/worktree are re-fenced at launch. */
function modernSnapshotIdentityOk(
  team: Team, snapshot: NonNullable<ExecutionRecord['nativeRecoverySnapshots']>[number] | undefined,
  slotId: string, role: 'worker' | 'orchestrator', personaId: string, profile: LaunchProfileId
): boolean {
  return team.transport === 'MODERN' && snapshot?.transport === 'MODERN' && modernRecoverySnapshot({
    snapshots: [snapshot], slotId, role, personaId, profile, teamTransport: 'MODERN',
    expected: { providerId: snapshot.providerId ?? '', environmentPath: snapshot.environmentPath ?? '' }
  }) !== undefined;
}

const transportPins = new TransportPins();

/**
 * Resolve the Squad transport once per launch request and reuse it for every
 * later read (authorize, launch, model snapshots, digest recheck). The renderer
 * is not trusted; the caller kind comes from the pin set by main.
 */
function pinTransportForLaunch<T extends { transport?: SquadTransport | 'CALLER' }>(
  team: T,
  project: { remote?: unknown },
  launchRequestId: string | undefined
): { ok: true; team: T & { transport: SquadTransport }; pin: PinnedTransport } | { ok: false; message: string } {
  let pin = transportPins.get(launchRequestId);
  if (!pin) {
    const resolution = resolveTeamTransport({ team, config: store.getConfig(), project, source: 'agent' });
    if (!resolution.ok) return { ok: false, message: resolution.refusal };
    pin = toPinned(resolution)!;
    if (launchRequestId) transportPins.set(launchRequestId, pin);
  }
  return { ok: true, team: pinTeamTransport(team, pin), pin };
}

/** Caller transport for a launch principal: a live PTY is CLI, a live conversation thread is Modern. */
async function callerTransportOf(principalId: string, projectId: string): Promise<SquadTransport | undefined> {
  const proposer = await lookupProposer(principalId, projectId);
  if (!proposer) return undefined;
  return proposer.kind === 'pty' ? 'CLI' : 'MODERN';
}

/** Resolves and pins the transport with the caller known, then authorizes. */
async function authorizeTeamLaunchForCaller(
  ...args: Parameters<typeof authorizeTeamLaunch>
): Promise<Result<TeamLaunchAuthorizationResult>> {
  const [callerPrincipalId, teamId, projectId, launchRequestId] = args;
  const team = teams.list().find((candidate) => candidate.id === teamId);
  const project = store.listProjects().find((candidate) => candidate.id === projectId);
  if (team && project && launchRequestId.trim() && !transportPins.get(launchRequestId)) {
    const callerTransport = await callerTransportOf(callerPrincipalId, projectId);
    const resolution = resolveTeamTransport({ team, config: store.getConfig(), project, callerTransport, source: 'agent' });
    if (!resolution.ok) return { ok: false, code: 'TRANSPORT_UNAVAILABLE', message: resolution.refusal };
    transportPins.set(launchRequestId, toPinned(resolution)!);
  }
  return authorizeTeamLaunch(...args);
}

export function authorizeTeamLaunch(
  callerPrincipalId: string,
  teamId: string,
  projectId: string,
  launchRequestId: string,
  policy: { deadlineMs?: number; maxConcurrent?: number; maxLaunches?: number },
  slots: TeamLaunchAuthorizationInputSlot[],
  coordinationMode?: import('@zana-ai/zcc-domain/product').TeamCoordinationMode,
  admissionDigest?: string,
  nativeRecovery?: NonNullable<ExecutionRecord['nativeRecoverySnapshots']>
): Result<TeamLaunchAuthorizationResult> {
  launchAuthorization.pruneExpired();
  for (const [principalId, principal] of launchPrincipals) {
    if (principal.kind === 'team' && launchAuthorization.forgetPrincipal(principalId)) {
      launchPrincipals.delete(principalId);
    }
  }
  if (!callerPrincipalId.trim() || !launchRequestId.trim()) return { ok: false, code: 'DENIED', message: 'missing caller principal or launch request id' };
  const rawTeam = teams.list().find((candidate) => candidate.id === teamId);
  if (!rawTeam) return { ok: false, code: 'NOT_FOUND', message: `team not found: ${teamId}` };
  const project = store.listProjects().find((candidate) => candidate.id === projectId);
  if (!project) return { ok: false, code: 'NOT_FOUND', message: 'project not found' };
  const hostProblem = teamHostProblem(project, localHostId());
  if (hostProblem) return { ok: false, code: 'HOST_UNSUPPORTED', message: hostProblem };
  const pinned = pinTransportForLaunch(rawTeam, project, launchRequestId);
  if (!pinned.ok) return { ok: false, code: 'TRANSPORT_UNAVAILABLE', message: pinned.message };
  const team = pinned.team;
  const autonomous = coordinationMode === 'autonomous-team'
    || (coordinationMode === 'freeform' && store.getConfig().teamLaunchEnabled === true);
  const personaSnapshot = personas.list();
  const known = new Map(personaSnapshot.map((persona) => [persona.id, persona]));
  const expectedSlots: Array<{ slotId: string; personaId: string }> = [];
  const orchestratorId = team.orchestratorPersonaId;
  const hasOrchestrator = !!orchestratorId && known.has(orchestratorId);
  const workerCeiling = hasOrchestrator ? 31 : 32;
  outer: for (const [rowIndex, slot] of team.slots.entries()) {
    if (orchestratorId && slot.personaId === orchestratorId) continue;
    const quantity = Math.max(1, Math.min(TEAM_SLOT_MAX, slot.quantity ?? 1));
    for (let index = 0; index < quantity; index += 1) {
      if (expectedSlots.length >= workerCeiling) break outer;
      expectedSlots.push({ slotId: `${rowIndex}:${slot.personaId}:${index}`, personaId: slot.personaId });
    }
  }
  if (orchestratorId && expectedSlots.length < 32) {
    expectedSlots.push({ slotId: `orchestrator:${orchestratorId}`, personaId: orchestratorId });
  }
  if (slots.length !== expectedSlots.length) {
    return { ok: false, code: 'INVALID', message: 'task count does not match host-expanded Team slots' };
  }
  if (slots.some((slot) => !slot.initialTask.trim() || Buffer.byteLength(slot.initialTask, 'utf8') > 64 * 1_024
    || slot.automatedSkillIds !== undefined && (slot.automatedSkillIds.length > 64
      || slot.automatedSkillIds.some((skillId) => !skillId.trim() || skillId.length > 256)
      || new Set(slot.automatedSkillIds).size !== slot.automatedSkillIds.length))) {
    return { ok: false, code: 'INVALID', message: 'invalid initial task' };
  }
  if (team.transport !== 'MODERN' && slots.some((slot) => slot.automatedSkillIds !== undefined)) {
    return { ok: false, code: 'INVALID', message: 'automated skill selection requires Modern Team transport' };
  }
  const principalRef = { kind: 'team' as const, id: `team:${team.id}:${callerPrincipalId}:${launchRequestId}` };
  const maxLaunches = Math.min(policy.maxLaunches ?? 32, 32);
  const maxConcurrent = squadConcurrentCap(Math.min(policy.maxConcurrent ?? maxLaunches, maxLaunches), team.limits);
  if (expectedSlots.length > maxLaunches) {
    return { ok: false, code: 'RESOURCE_LIMIT', message: `team launch requests ${expectedSlots.length} slots but limit is ${maxLaunches}` };
  }
  const principal = bindLaunchPrincipal(principalRef, {
    id: principalRef.id,
    allowedProjectIds: [project.id],
    maxConcurrent,
    maxLaunchesPerRun: maxLaunches
  }, team.id)!;
  const existing = launchPrincipals.get(principal.id);
  if (existing && launchDigest(existing) !== launchDigest(principal)) {
    return { ok: false, code: 'DENIED', message: 'principal binding changed during run' };
  }
  launchPrincipals.set(principal.id, principal);
  const authorizedAt = Date.now();
  const expiresAt = authorizedAt + TEAM_AUTHORIZATION_TTL_MS;
  const deadlineAt = policy.deadlineMs === undefined ? undefined : authorizedAt + policy.deadlineMs;
  const authorized: TeamLaunchAuthorizationResult['slots'] = [];
  const profileFor = (persona: Persona): LaunchProfileId => {
    return resolvedTeamProfile(project, personaSnapshot, persona, team.transport);
  };
  for (const expected of expectedSlots) {
    if (!known.has(expected.personaId)) {
      return { ok: false, code: 'DENIED', message: `unknown persona: ${expected.personaId}` };
    }
  }
  // Seats that start on demand keep this approval until they start (see on-demand-seat.ts).
  const waitingSlotIds = new Set(deferredSeatsOf(team, expectedSlots.map((slot) => ({ ...slot, role: isOrchestratorSlotId(slot.slotId) ? 'orchestrator' as const : 'worker' as const }))).map((slot) => slot.slotId));
  for (const [index, expected] of expectedSlots.entries()) {
    const persona = known.get(expected.personaId)!;
    const window = seatApprovalWindow(waitingSlotIds.has(expected.slotId), authorizedAt, { expiresAt, deadlineAt });
    const requestedRecovery = nativeRecovery?.find((snapshot) => snapshot.slotId === expected.slotId);
    const projection = slotRecoveryLaunch({
      nativeRecovery: requestedRecovery,
      slotId: expected.slotId,
      role: isOrchestratorSlotId(expected.slotId) ? 'orchestrator' : 'worker',
      personaId: expected.personaId,
      profile: profileFor(persona)
    });
    const profileId = projection.profile;
    const binding: LaunchAuthorizationBinding = {
      consumerKind: 'team-slot', teamId: team.id, slotId: expected.slotId, personaId: expected.personaId,
      profileId, initialTaskDigest: launchDigest(slots[index].initialTask),
      ...(slots[index].automatedSkillIds === undefined ? {} : { automatedSkillIds: slots[index].automatedSkillIds }),
      scope: launchExecutionScope(project, {}, store.getConfig()),
      storeRevision: launchDigest({ team, personas: personaSnapshot }),
      projectIdentityDigest: projectIdentityDigest(project), autonomous, expiresAt: window.expiresAt, deadlineAt: window.deadlineAt
      , admissionDigest
    };
    const decision = launchAuthorization.authorize({
      principal: principalRef, projectId: project.id,
      launchDigest: launchDigest({ principal: principalRef, projectId: project.id, binding }),
      binding, expiresAt: window.expiresAt
    });
    if (decision.decision === 'denied') {
      for (const slot of authorized) launchAuthorization.revoke(slot.authorizationId);
      return { ok: false, code: 'DENIED', message: decision.reason };
    }
    authorized.push({
      ...slots[index],
      ...expected,
      authorizationId: decision.authorization.id,
      // Only a snapshot that passed the current slot's identity fence reaches
      // the launch payload. launchTeam consumes this main-issued slot data.
      ...((projection.recoveryResume || modernSnapshotIdentityOk(team, requestedRecovery, expected.slotId,
        isOrchestratorSlotId(expected.slotId) ? 'orchestrator' : 'worker', expected.personaId, profileFor(persona)))
        && requestedRecovery ? { nativeRecovery: requestedRecovery } : {})
    });
  }
  return {
    ok: true,
    value: {
      teamId: team.id,
      projectId: project.id,
      slots: authorized,
      admissionDigest,
      resolvedTransport: pinned.pin,
      context: {
        version: 1,
        principalId: principalRef.id,
        authorizedAt,
        expiresAt,
        slots: authorized.map(({ slotId, personaId, authorizationId }) => ({ slotId, personaId, authorizationIdDigest: launchDigest(authorizationId) }))
      }
    }
  };
}

/**
 * Launch a Team into a project (design §4d — no daemon, cockpit hand-off):
 * workers open FIRST, then the orchestrator LAST carrying the team prompt + a
 * roster of the workers' session ids (see {@link orchestratorPrompt}). Each tab
 * opens through the same confined `createTerminalConfined` path, so argv is
 * sanitized by the existing main-side denylist. Workers open as their persona
 * with no prompt; the orchestrator carries the briefing. A slot whose
 * `personaId` no longer resolves against the persona store is SKIPPED (not
 * trusted). `projectId` falls back to the team's `defaultProjectId`.
 *
 * Returns the count of tabs opened + the launch's `cohortId`. main authorizes
 * throughout: the team is looked up from the store (not trusted from the
 * renderer), the project is validated by `createTerminalConfined`, and personaId
 * existence is checked here against the live persona list.
 */
/**
 * Reconstruct the raw source requirement text host-side for the Flow B/C source
 * mirror. The durable launch record deliberately carries only STRIPPED metadata
 * (no `extractedText`, so raw source never lands in the ledger or argv), but the
 * file handoff needs the actual text on disk for the sandboxed coordinator to
 * read. This reads it back from the immutable content store by `contentRef` —
 * keeping the sandbox workaround entirely in the host/desktop layer rather than
 * threading raw text back through the server launch payload. Bounded by the
 * whole-mirror byte cap (writeSourceMirror truncates again on write) and
 * best-effort: a read/integrity failure yields fewer/no blocks, and the
 * coordinator falls back to authoring from the goal + metadata.
 */
async function collectHandoffSourceTexts(bundle: {
  contentRef: string;
  sources: ReadonlyArray<{ id: string; name?: string }>;
}): Promise<Array<{ name?: string; extractedText: string }>> {
  const expected = bundle.sources as ReadonlyArray<Omit<ExecutionSourceSnapshot, 'extractedText'>>;
  // Read every source concurrently (each source's own pages stay sequential — a
  // page's nextOffset is only known after the prior read). Each source is
  // independently bounded to the whole-mirror cap so a single source cannot blow
  // the budget; the CUMULATIVE budget is then applied in declared source order
  // below, preserving the prior semantics (and writeSourceMirror truncates the
  // assembled mirror once more on write).
  const perSource = await Promise.all(
    bundle.sources.map(async (meta) => {
      let text = '';
      let offset = 0;
      for (;;) {
        const page = await executionSources.read(bundle.contentRef, meta.id, { offset, maxBytes: 64 * 1024 }, expected);
        text += page.content;
        if (Buffer.byteLength(text, 'utf8') >= MAX_HANDOFF_FILE_BYTES || page.nextOffset === undefined) break;
        offset = page.nextOffset;
      }
      return { name: meta.name, text };
    })
  );
  const out: Array<{ name?: string; extractedText: string }> = [];
  let budget = MAX_HANDOFF_FILE_BYTES;
  for (const { name, text } of perSource) {
    if (budget <= 0) break;
    if (text) {
      out.push({ name, extractedText: text });
      budget -= Buffer.byteLength(text, 'utf8');
    }
  }
  return out;
}

/**
 * Durable coordinator handoff preparation (Flow B/C). Mirror the captured
 * (untrusted) source requirements into a project-confined `.zana/` file the
 * coordinator can read natively, and compute the plan-file path it WRITES to —
 * the sandbox-immune substitute for the blocked `execution.source.read` +
 * `execution.plan.register` chain. Best-effort: a reconstruct/mirror-write
 * failure just omits the source file, and the coordinator still authors from the
 * goal + metadata. Always returns the plan-file path so the coordinator knows
 * where to write.
 */
async function prepareCoordinatorHandoff(args: {
  executionId: string;
  projectId: string;
  projectRoot?: string;
  sourceBundle?: { contentRef: string; sources: ReadonlyArray<{ id: string; name?: string }> };
}): Promise<{ planFilePath: string; planFileAbsPath?: string; planWriteAbsPaths?: string[]; sourceFilePath?: string }> {
  const planFilePath = authoredPlanRelPath(args.executionId);
  const handoffRoot = args.projectRoot ?? store.listProjects().find((candidate) => candidate.id === args.projectId)?.path;
  // Host-derived from the registered root + the safe-token relative paths (never
  // renderer input); used only for the exact-file plan-authoring grants: the
  // authored plan plus the two plan-correction files the host asks the same
  // coordinator to write (corrected plan, assumptions note).
  const confined = (rel: string) => {
    const abs = handoffRoot && isAbsolute(handoffRoot) ? resolve(handoffRoot, rel) : undefined;
    return abs && isWithin(abs, handoffRoot!) ? abs : undefined;
  };
  const planFileAbsPath = confined(planFilePath);
  const planWriteAbsPaths = planFileAbsPath
    ? [planFileAbsPath, ...[correctedPlanRelPath(args.executionId), correctionProseRelPath(args.executionId)].map(confined).filter((abs): abs is string => !!abs)]
    : undefined;
  // The prompt names the absolute file: the coordinator's cwd can differ from the handoff root.
  const base = { planFilePath: handoffPromptPath(handoffRoot, planFilePath), planFileAbsPath, planWriteAbsPaths };
  const bundle = args.sourceBundle;
  // The durable record carries only stripped metadata; reconstruct the raw
  // requirement text host-side from the immutable content store so the mirror has
  // real bodies to write (metadata alone would produce an empty file).
  if (!(handoffRoot && bundle?.contentRef && bundle.sources.length)) return base;
  try {
    const handoffSources = await collectHandoffSourceTexts({ contentRef: bundle.contentRef, sources: bundle.sources });
    if (handoffSources.length) {
      const sourceFilePath = await writeSourceMirror(handoffRoot, args.executionId, handoffSources);
      return { ...base, sourceFilePath };
    }
  } catch (error) {
    logMainError('[team-launch] source mirror write failed', error instanceof Error ? error : new Error(String(error)));
  }
  return base;
}

export const squadWorktreeRuntime = createSquadWorktreeRuntime({
  executionStore,
  inboxStore,
  inboxActionRegistry,
  projects: store,
  teams,
  personas,
  config: store,
  getProjectSettings: getAuthoritativeProjectSettings,
  resolveTeamProfile: resolvedTeamProfile,
  cancelTeamLaunch,
  launchFollowUpTerminal: (request, lifecycle, executionId) => launchAuthorizedTerminal(
    request, { kind: 'interactive-user', id: `squad-follow-up:${executionId}` }, { retainWorktree: true },
    undefined, undefined, undefined, undefined, undefined, false, lifecycle, executionId
  ),
  git: { getGitStatus, setWorktreePushProtection, createWorktree, mergeWorktree, removeWorktree, deleteBranch, commitAllWorktreeChanges, hasChangesBeyondZcc, worktreeState, isGitRepo, sanitizeBranchSlug, listWorktrees, gitCommonDir },
  isTrustedWorkspacePath: isWithinTrustedWorkspace
});
inboxActionRegistry.register(SQUAD_WORKTREE_ACTION, squadWorktreeRuntime.handleInboxAction);

/**
 * Flow A seeded-plan kickoff: dispatch the pre-registered ready units host-side so
 * the coordinator makes ZERO kickoff tool calls. Fully isolated and best-effort —
 * the coordinator + workers are already launched, so NEITHER a rejected dispatch
 * (an uncaught reject would fail launchTeam with a partially launched team) NOR a
 * non-ok Result may disturb the successful launch: the Flow-A prompt guidance
 * stays in place, the planless watchdog is never armed for a seeded plan, and the
 * engine cascades re-dispatch as work completes.
 */
async function dispatchSeededPlanKickoff(args: {
  executionId: string;
  projectId: string;
  slotId: string;
  principalId: string;
}): Promise<void> {
  try {
    const dispatched = await squadExecutionService.dispatchReady({
      role: 'orchestrator',
      slotId: args.slotId,
      executionId: args.executionId,
      projectId: args.projectId,
      principalId: args.principalId
    });
    if (!dispatched.ok) {
      logMainError('[team-launch] host kickoff dispatch failed', new Error(`${dispatched.code}: ${dispatched.message}`));
    }
  } catch (error) {
    logMainError(
      `[team-launch] host kickoff dispatch threw (execution ${args.executionId} slot ${args.slotId})`,
      error instanceof Error ? error : new Error(String(error))
    );
  }
}

export async function launchTeam(
  teamId: string,
  projectId?: string,
  opts?: { goal?: string; callerPrincipalId?: string; onComplete?: 'leave' | 'merge' | 'delete' } | TeamLaunchRequestInput
): Promise<Result<LaunchTeamResult>> {
  const rawTeam = teams.list().find((t) => t.id === teamId);
  if (!rawTeam) return { ok: false, code: 'NOT_FOUND', message: `team not found: ${teamId}` };
  const targetProjectId = projectId ?? rawTeam.defaultProjectId;
  if (!targetProjectId) {
    return { ok: false, code: 'INVALID', message: 'no projectId and team has no defaultProjectId' };
  }
  const project = store.listProjects().find((p) => p.id === targetProjectId);
  if (!project) return { ok: false, code: 'NOT_FOUND', message: 'project not found' };
  const hostProblem = teamHostProblem(project, localHostId());
  if (hostProblem) return { ok: false, code: 'HOST_UNSUPPORTED', message: hostProblem };
  const pinnedLaunch = pinTransportForLaunch(rawTeam, project, opts && 'launchRequestId' in opts ? opts.launchRequestId : undefined);
  if (!pinnedLaunch.ok) return { ok: false, code: 'TRANSPORT_UNAVAILABLE', message: pinnedLaunch.message };
  const team = pinnedLaunch.team;
  const currentConfig = store.getConfig();

  const personaSnapshot = personas.list();
  const known = new Set(personaSnapshot.map((p) => p.id));
  const personaName = (id: string) => personas.list().find((p) => p.id === id)?.name ?? id;

  // Autonomous CLI launches can select an unrestricted profile. A goal on
  // a structured job alone must never set that flag. Modern permissions are
  // resolved per seat below, separately from the CLI launch profile.
  const goal = opts?.goal?.trim() || undefined;
  const coordinationMode = opts && 'coordinationMode' in opts && opts.coordinationMode
    ? opts.coordinationMode
    : goal ? 'autonomous-team' : 'interactive-team';
  const autonomous = coordinationMode === 'autonomous-team'
    || (coordinationMode === 'freeform' && store.getConfig().teamLaunchEnabled === true);
  const durableCoordination = coordinationMode === 'job-team' || coordinationMode === 'structured' || coordinationMode === 'freeform';
  let orchestratorSessionId: string | undefined;
  const workerSessionIds: string[] = [];

  // One cohort per launch (per-launch identity, not a per-team singleton):
  // relaunching the same team mints a fresh id, so two live runs are managed
  // separately on the board. The orchestrator's `role` (stamped below) is the
  // sole source of truth for the control-plane orchestrator gate — no side Set.
  const cohortId = randomUUID();
  const structured = opts && 'launchRequestId' in opts ? opts : undefined;
  if (structured?.executionId) {
    // ExecutionService has claimed `executionId`, but no terminal exists yet.
    // Bind consent before a coordinator can ever write or hand off a plan.
    await planCorrectionLaunchBinding.bindExecution(structured.launchRequestId, structured.executionId, planCorrection);
  }
  const squadExecution = durableCoordination && structured?.executionId
    ? await executionStore.getInProject(targetProjectId, structured.executionId)
    : undefined;
  // Never take unattended consent from a project file, plugin, or launch request.
  const squadAutonomy = squadExecution && team.source === 'user' ? team.autonomy : undefined;
  let squadWorktree: { path: string; branch: string; baseBranch?: string } | undefined = squadExecution?.squadWorktree;
  if (squadExecution?.request.target && !isUserOwnedSquadWorktree(squadExecution.squadWorktree)) {
    // A selected target that was never bound must not launch in any other checkout.
    return { ok: false, code: 'TARGET_UNAVAILABLE', message: 'Selected Squad target was not prepared before launch.' };
  }
  if (squadExecution && isUserOwnedSquadWorktree(squadExecution.squadWorktree)) {
    // Revalidate a user-owned target directly before any member spawns; it binds
    // every member's cwd, and a moved or retargeted checkout refuses the launch.
    try {
      const target = await squadWorktreeRuntime.revalidateUserTarget(squadExecution);
      squadWorktree = { path: target.path, branch: target.branch };
    } catch {
      return { ok: false, code: 'TARGET_UNAVAILABLE', message: 'Selected Squad target is unavailable or changed before launch.' };
    }
  }
  const cohortBase = {
    cohortId,
    teamId: team.id,
    teamName: team.name,
    ...(structured?.executionId ? { executionId: structured.executionId } : {}),
    ...(structured?.executionJobTitle ? { executionJobTitle: structured.executionJobTitle } : {}),
    ...(structured?.origin ? { origin: structured.origin } : {})
    , coordinationMode
  };
  const cohortFor = (profile: LaunchProfileId) => ({ ...cohortBase, configuredProfile: profile });

  // Workers open FIRST so the orchestrator (opened last) can be handed a roster
  // of their live session ids in its opening prompt — turning the team into a
  // pre-wired mesh it can `agent_send` to, not strangers sharing a project. The
  // orchestrator slot itself is deferred out of this loop; a standalone
  // orchestrator persona (not a slot) is never a worker.
  const orchestratorId = team.orchestratorPersonaId;

  // Conservative ceiling on total tabs opened by one launch (Rule 5): bound the
  // Σ quantity so a malformed/huge team can't spawn an unbounded fleet. We
  // reserve ONE slot of headroom for the orchestrator so a huge team can't crowd
  // it out (the fleet driver must always get its tab).
  const MAX_TABS_PER_LAUNCH = 32;
  const hasOrchestrator = !!orchestratorId && known.has(orchestratorId);
  if (durableCoordination && !hasOrchestrator) {
    return { ok: false, code: 'NO_ORCHESTRATOR', message: 'Team requires a valid orchestrator' };
  }
  const workerCeiling = hasOrchestrator ? MAX_TABS_PER_LAUNCH - 1 : MAX_TABS_PER_LAUNCH;
  let launched = 0;
  // Roster handed to the orchestrator: each opened worker's id + display label.
  const roster: RosterEntry[] = [];
  const workers: TeamLaunchedWorker[] = [];
  const failedSlots: TeamFailedWorkerSlot[] = [];
  const joinedSlotReasons = (fallback: string) => boundReason(failedSlots.map((slot) => `${slot.slotId}: ${slot.reason}`).join('; ') || fallback);
  const launchRequestId = structured?.launchRequestId ?? randomUUID();
  const callerPrincipalId = structured?.callerPrincipalId ?? opts?.callerPrincipalId ?? `legacy:${launchRequestId}`;
  const teamPrincipalRef = {
    kind: 'team' as const,
    id: structured ? `team:${team.id}:${callerPrincipalId}:${launchRequestId}` : `team:${team.id}:${cohortId}`
  };
  const expectedSlots: Array<{ slotId: string; personaId: string; label?: string; role: 'worker' | 'orchestrator' }> = [];
  let expectedCount = 0;
  outerExpansion: for (const [rowIndex, slot] of team.slots.entries()) {
    if (orchestratorId && slot.personaId === orchestratorId) continue;
    const quantity = Math.max(1, Math.min(TEAM_SLOT_MAX, slot.quantity ?? 1));
    for (let i = 0; i < quantity; i++) {
      if (expectedCount >= workerCeiling) break outerExpansion;
      expectedSlots.push({ slotId: `${rowIndex}:${slot.personaId}:${i}`, personaId: slot.personaId, label: slot.label, role: 'worker' });
      expectedCount += 1;
    }
  }
  if (orchestratorId && expectedCount < MAX_TABS_PER_LAUNCH) {
    expectedSlots.push({ slotId: `orchestrator:${orchestratorId}`, personaId: orchestratorId, role: 'orchestrator' });
  }
  if (structured) {
    if (!structured.callerPrincipalId?.trim() || !structured.launchRequestId?.trim()) {
      return { ok: false, code: 'INVALID', message: 'callerPrincipalId and launchRequestId are required' };
    }
    if (structured.slots.length !== expectedSlots.length
      || structured.slots.some((slot, index) => slot.slotId !== expectedSlots[index]?.slotId)) {
      return { ok: false, code: 'INVALID', message: 'structured slots do not match host-expanded Team slots' };
    }
    if (structured.requirePreauthorization && structured.slots.some((slot) => !slot.authorizationId?.trim())) {
      return { ok: false, code: 'DENIED', message: 'structured slot is missing authorizationId' };
    }
  }
  let launchDeadlineAt = structured?.policy?.deadlineMs === undefined
    ? undefined
    : Date.now() + structured.policy.deadlineMs;
  const taskFor = (slotId: string, fallback = '') => structured?.slots.find((slot) => slot.slotId === slotId)?.initialTask ?? fallback;
  // Teams reference Personas, not a harness. Pinned Personas retain their exact
  // profile; neutral Personas follow Project -> Global -> compatibility routing.
  const profileFor = (personaId: string): LaunchProfileId => {
    const persona = personaSnapshot.find((candidate) => candidate.id === personaId);
    return persona ? resolvedTeamProfile(project, personaSnapshot, persona, team.transport) : 'claude';
  };
  /** Modern slots whose snapshot passed the full identity/provider/host/worktree fence (filled before any launch). */
  const modernResumeSnapshots = new Map<string, NonNullable<ExecutionRecord['nativeRecoverySnapshots']>[number]>();
  const recoveryFor = (slotId: string, role: 'worker' | 'orchestrator', personaId: string) => {
    const cli = slotRecoveryLaunch({
      nativeRecovery: structured?.slots.find((slot) => slot.slotId === slotId)?.nativeRecovery,
      slotId, role, personaId, profile: profileFor(personaId)
    });
    return modernResumeSnapshots.has(slotId) ? { ...cli, recoveryResume: true } : cli;
  };
  const taskBindingFailure = (personaId: string): string | undefined => {
    if (!structured) return undefined;
    // ACP member creation supplies the first turn through the trusted runtime.
    // PTY adapter spawn-binding capability does not apply to this transport.
    if (team.transport === 'MODERN') return undefined;
    const provider = providerFor(profileFor(personaId));
    const scope = project.remote ? 'remote' : 'local';
    return adapterBindsInitialTask(provider, scope)
      ? undefined
      : `adapter "${provider.adapter.descriptor.id}" cannot bind initial task at spawn`;
  };
  if (structured && structured.slots.some((slot) => !slot.initialTask.trim() || Buffer.byteLength(slot.initialTask, 'utf8') > 64 * 1_024
    || slot.automatedSkillIds !== undefined && (slot.automatedSkillIds.length > 64
      || slot.automatedSkillIds.some((skillId) => !skillId.trim() || skillId.length > 256)
      || new Set(slot.automatedSkillIds).size !== slot.automatedSkillIds.length))) {
    return { ok: false, code: 'INVALID', message: 'invalid initial task' };
  }
  if (team.transport !== 'MODERN' && structured?.slots.some((slot) => slot.automatedSkillIds !== undefined)) {
    return { ok: false, code: 'INVALID', message: 'automated skill selection requires Modern Team transport' };
  }
  const authorizationBindings = expectedSlots.map(({ slotId, personaId, role }) => {
    const projection = recoveryFor(slotId, role, personaId);
    return {
      slotId,
      authorizationBinding: launchDigest({
        consumerKind: 'team-slot', teamId: team.id, slotId, personaId,
        projectId: targetProjectId, scope: launchExecutionScope(project, {}, currentConfig),
        profile: projection.profile, autonomous
      })
    };
  });
  const payloadDigest = launchDigest({
    teamId, projectId: targetProjectId, callerPrincipalId, launchRequestId,
    policy: {
      autonomous, goal: goal ?? null,
      onComplete: structured?.onComplete ?? opts?.onComplete ?? null,
      deadlineMs: structured?.policy?.deadlineMs ?? null,
      maxConcurrent: structured?.policy?.maxConcurrent ?? 32,
      maxLaunches: structured?.policy?.maxLaunches ?? 32
    },
    slots: (structured?.slots ?? expectedSlots.map(({ slotId }) => ({ slotId, initialTask: taskFor(slotId), automatedSkillIds: undefined })))
      .map((slot, index) => ({
        slotId: slot.slotId,
        initialTask: slot.initialTask,
        ...(slot.automatedSkillIds === undefined ? {} : { automatedSkillIds: slot.automatedSkillIds }),
        authorizationBinding: authorizationBindings[index]?.authorizationBinding
      })),
    admissionDigest: structured?.admissionDigest
  });
  const existingRequest = await teamLifecycle.findRequest(callerPrincipalId, launchRequestId);
  if (existingRequest?.payloadDigest !== undefined && existingRequest.payloadDigest !== payloadDigest) {
    return { ok: false, code: 'CONFLICT', message: 'launch request id reused with changed payload' };
  }
  if (existingRequest?.outcome.status === 'in-progress') {
    return { ok: false, code: 'IN_PROGRESS', message: 'team launch request is still in progress' };
  }
  if (existingRequest?.outcome.status === 'completed') {
    for (const slot of structured?.slots ?? []) {
      if (slot.authorizationId) launchAuthorization.revoke(slot.authorizationId);
    }
    const replay = existingRequest.outcome.result;
    if (!replay.ok) return replay;
    return { ok: true, value: {
      ...replay.value,
      orchestratorSessionId: replay.value.orchestratorSessionId,
      workerSessionIds: replay.value.workerSessionIds ?? []
    } };
  }
  const onDemandSeats = deferredSeatsOf(team, expectedSlots);
  const waitingSlotIds = new Set(onDemandSeats.map((seat) => seat.slotId));
  if (structured?.requirePreauthorization) {
    const currentStoreRevision = launchDigest({ team, personas: personaSnapshot });
    const currentProjectIdentity = projectIdentityDigest(project);
    for (const [index, expected] of expectedSlots.entries()) {
      const requested = structured.slots[index];
      const authorization = launchAuthorization.get(requested.authorizationId!);
      if (!authorization) return { ok: false, code: 'DENIED', message: 'unknown authorization' };
      const projection = slotRecoveryLaunch({
        nativeRecovery: requested.nativeRecovery,
        slotId: expected.slotId, role: expected.role, personaId: expected.personaId, profile: profileFor(expected.personaId)
      });
      const expectedProfile = projection.profile;
      const binding = authorization.binding;
      if (authorization.principal.id !== teamPrincipalRef.id
        || authorization.principal.kind !== teamPrincipalRef.kind
        || authorization.projectId !== targetProjectId
        || binding.consumerKind !== 'team-slot'
        || binding.teamId !== team.id
        || binding.slotId !== expected.slotId
        || binding.personaId !== expected.personaId
        || binding.profileId !== expectedProfile
        || binding.scope !== launchExecutionScope(project, {}, currentConfig)
        || binding.autonomous !== autonomous
        || !preissuedDeadlineMatches(waitingSlotIds.has(expected.slotId), binding, structured.policy?.deadlineMs, TEAM_AUTHORIZATION_TTL_MS)
        || binding.initialTaskDigest !== launchDigest(requested.initialTask)
        || launchDigest(binding.automatedSkillIds ?? []) !== launchDigest(requested.automatedSkillIds ?? [])
        || binding.storeRevision !== currentStoreRevision
        || binding.projectIdentityDigest !== currentProjectIdentity
        || binding.admissionDigest !== structured.admissionDigest
        || binding.evidenceDigest !== undefined
        || binding.consentReservation !== undefined) {
        revokeRequestAuthorizations();
        return { ok: false, code: 'DENIED', message: 'preissued authorization binding mismatch' };
      }
      const valid = launchAuthorization.validatePreissued(requested.authorizationId!, {
        principal: teamPrincipalRef, projectId: targetProjectId, binding
      });
      if (!valid.ok) {
        revokeRequestAuthorizations();
        return { ok: false, code: 'DENIED', message: valid.reason };
      }
    }
    // A waiting seat's approval has no launch deadline, so read it from a seat that starts now.
    const startingNow = structured.slots.find((slot) => !waitingSlotIds.has(slot.slotId)) ?? structured.slots[0];
    launchDeadlineAt = launchAuthorization.get(startingNow.authorizationId!)?.binding.deadlineAt;
    if (launchDeadlineAt !== undefined && launchDeadlineAt <= Date.now()) {
      revokeRequestAuthorizations();
      return { ok: false, code: 'DEADLINE_EXCEEDED', message: 'team launch deadline elapsed before spawn' };
    }
  }
  const freshSlotIds = new Set(freshContextSeatsOf(team, expectedSlots).map((seat) => seat.slotId));
  const seatApprovals = createSeatApprovals(new Set([...freshSlotIds, ...expectedSlots.filter((slot) => slot.role === 'worker').map((slot) => slot.slotId)]));
  const onDemandProblem = seatLaunchProblem(team, expectedSlots, { durable: durableCoordination, structured: !!structured }, structured?.requirePreauthorization === true);
  if (onDemandProblem) {
    revokeRequestAuthorizations();
    return { ok: false, code: 'UNSUPPORTED', message: onDemandProblem };
  }
  const runLimit = Math.min(structured?.policy?.maxLaunches ?? 32, 32);
  const concurrentLimit = squadConcurrentCap(Math.min(structured?.policy?.maxConcurrent ?? runLimit, runLimit), team.limits);
  if (expectedSlots.length > runLimit) {
    return { ok: false, code: 'RESOURCE_LIMIT', message: `team launch requests ${expectedSlots.length} slots but limit is ${runLimit}` };
  }
  const modernSlots = new Map<string, { providerId: string; model?: string; reasoningLevel?: Persona['reasoningLevel']; permissionMode?: 'accept-edits' | 'auto' | 'full'; systemPrompt?: string;
    /** Main-resolved persona skill allowlist; `{}` = unrestricted. An empty array is restrictive, not unset. */
    skills: { automatedSkillIds?: string[]; allowedSkillNames?: string[] };
    /** Main-resolved persona MCP allowlist (always includes `zcc-inbox`); undefined = unrestricted. */
    mcpAllowlist?: string[] }>();
  let modernHostId: string | undefined;
  if (team.transport === 'MODERN') {
    try {
      if (project.remote) throw new Error('Modern squad runtime requires a local project');
      const projectSettings = await getAuthoritativeProjectSettings(targetProjectId);
      const modernInstalledVersion = memoizeInstalledVersion((adapterId) => installedHarnessVersion(currentConfig, adapterId));
      const launchRecord = structured?.executionId ? await executionStore.getInProject(targetProjectId, structured.executionId) : undefined;
      const resolveThreadModel = threadSlotModels(targetProjectId, launchRecord?.teamId === team.id ? launchRecord.resolvedModels : undefined);
      const validatedSlots = [];
      for (const slot of expectedSlots) {
        const persona = personaSnapshot.find(candidate => candidate.id === slot.personaId);
        if (!persona) throw new Error(`unknown persona: ${slot.personaId}`);
        const profile = profileFor(slot.personaId);
        // The slot's thread model resolves through the installed engine's catalog (Grok Build has no static Cursor ids).
        const provider = await withInstalledEngine(providerFor(profile), modernInstalledVersion);
        const input = { config: currentConfig, projectSettings, persona, profile, extraArgs: [], scope: 'local' as const };
        if (resolveRoleTarget(provider, input).targetId) throw new Error('Modern squad native role selection is not supported');
        if (persona.allowedTools?.length || persona.deniedTools?.length || persona.addDirs?.length
          || persona.codexSandbox || persona.codexApproval) throw new Error('Modern squad persona tool or sandbox overrides are not supported');
        const execution = resolveExecutionState(provider, input);
        if (execution.state === 'plan' || persona.permissionMode === 'plan') throw new Error('Modern squad plan-only execution is not supported');
        const unrestricted = provider.adapter.descriptor.profiles.find(candidate => candidate.id === profile)?.posture === 'unrestricted';
        const providerId = canonicalThreadProviderId(harnessFamilyOf(profile) ?? profile);
        const { model: modernResolved } = await resolveThreadModel(provider, input, slot.slotId,
          engineModelSources(provider, modernInstalledVersion, { cwd: project.path, config: currentConfig }, project));
        const modernModel = modernResolved.targetId;
        validatedSlots.push({ slot, persona, provider, input, execution, unrestricted, providerId, modernModel });
      }
      // The registered providers normally live in the product server, outside Electron main.
      // Discover missing capabilities before choosing a mode. The final preflight still
      // validates every selected model and permission on the same host before any spawn.
      const providerIds = new Set(validatedSlots.map(slot => slot.providerId));
      const missing = [...providerIds].filter(id => !getThreadProvider(id));
      const discovery = missing.length ? await squadRuntime().preflightSquadRuntime({
        projectId: targetProjectId, ...(project.hostId ? { hostId: project.hostId } : {}), providerIds: missing, selections: []
      }) : undefined;
      if (discovery && !discovery.ready) throw new Error(discovery.reason ?? 'Modern squad runtime is unavailable');
      for (const { slot, persona, provider, input, execution, unrestricted, providerId, modernModel } of validatedSlots) {
        // Durable workers run unattended even in structured mode. Use the harness's
        // model and permission checks, preserving explicit restrictions and opt-outs.
        const capabilities = discovery?.providers.find(row => row.providerId === providerId && row.available)
          ?? getThreadProvider(providerId)?.capabilities;
        const supportsAuto = capabilities?.permissionModes?.includes('auto') === true;
        const supervised = squadAutonomy === 'supervised';
        const wantsFull = currentConfig.defaultThreadPermissionMode !== 'accept-edits'
          && squadRequestsFull(squadAutonomy, slot.role, input)
          && capabilities?.permissionModes?.includes('full');
        if (supervised && (unrestricted || persona.permissionMode === 'bypassPermissions')) {
          throw new Error('Supervised Squads require a restricted persona profile.');
        }
        const workerAuto = !supervised && supportsAuto && slot.role === 'worker' && !!squadExecution
          && currentConfig.defaultThreadPermissionMode !== 'accept-edits'
          && provider.canReviewSquadCommands?.({ ...input, extraArgs: modernModel ? ['--model', modernModel] : [] });
        const permissionMode = unrestricted || wantsFull || persona.permissionMode === 'bypassPermissions' ? 'full' as const
          : !supervised && supportsAuto && ((!squadAutonomy && autonomous) || execution.state === 'autonomous' || workerAuto) ? 'auto' as const : 'accept-edits' as const;
        modernSlots.set(slot.slotId, { providerId,
          model: modernModel, reasoningLevel: personaEffortForProvider(providerId,
            persona.reasoningLevel ?? (slot.role === 'orchestrator' && squadAutonomy && !supervised ? 'high' : undefined), capabilities?.reasoningLevels), permissionMode, systemPrompt: persona.appendSystemPrompt,
          skills: resolvePersonaSkillSelection(electronZccDataDir(), team, persona, slot.role),
          mcpAllowlist: resolveModernMcpAllowlist(persona, slot.role) });
      }
      const preflight = await squadRuntime().preflightSquadRuntime({ projectId: targetProjectId,
        hostId: discovery?.hostId ?? project.hostId ?? undefined, providerIds: [...providerIds],
        selections: [...modernSlots.values()].map(({ providerId, model, permissionMode }) => ({ providerId, model, permissionMode })) });
      if (!preflight.ready || preflight.providers.some(provider => !provider.available)) throw new Error(preflight.reason ?? 'Modern squad runtime is unavailable');
      modernHostId = preflight.hostId;
      // A provider may support high effort while its selected model only offers medium.
      [...modernSlots.values()].forEach((slot, index) => {
        const levels = preflight.modelReasoningLevels?.[index];
        if (levels) slot.reasoningLevel = personaEffortForProvider(slot.providerId, slot.reasoningLevel, levels);
      });
      // Modern exact-native recovery: every slot must carry a snapshot passing the full fence
      // (slot identity + provider + host + retained worktree). Anything else fails closed;
      // a snapshot is never remapped and a CLI snapshot never resumes a Modern member.
      if (structured?.slots.some(slot => slot.nativeRecovery)) {
        const expectedEnvironment = realpathSync(squadWorktree?.path ?? project.path);
        if (!statSync(expectedEnvironment).isDirectory()) throw new Error('Modern squad retained worktree is missing');
        for (const slot of expectedSlots) {
          const requested = structured.slots.find(candidate => candidate.slotId === slot.slotId)?.nativeRecovery;
          const selected = modernSlots.get(slot.slotId);
          const snapshot = requested && selected ? modernRecoverySnapshot({
            snapshots: [{ slotId: slot.slotId, ...requested }], slotId: slot.slotId, role: slot.role, personaId: slot.personaId,
            profile: profileFor(slot.personaId), teamTransport: 'MODERN',
            expected: { providerId: selected.providerId, hostId: modernHostId, environmentPath: expectedEnvironment }
          }) : undefined;
          if (!snapshot) throw new Error(`Modern squad slot ${slot.slotId} has no restorable native session`);
          modernResumeSnapshots.set(slot.slotId, snapshot as never);
        }
      }
    } catch (error) {
      revokeRequestAuthorizations();
      return { ok: false, code: 'UNSUPPORTED', message: error instanceof Error ? error.message : String(error) };
    }
  }
  if (team.transport !== 'MODERN') {
    const unresolvedReasons = allWorkersUnresolvedReasons(expectedSlots, known, structured ? 'all' : 'any');
    if (unresolvedReasons) {
      revokeRequestAuthorizations();
      return { ok: false, code: 'TEAM_LAUNCH_FAILED', message: boundReason(unresolvedReasons) };
    }
  }
  // Advisory only: a persona model the harness catalog does not list is flagged, never blocks the launch.
  if (team.transport !== 'MODERN') {
    warnUnknownPersonaModels({
      slots: expectedSlots, personas: personaSnapshot, providerFor: (personaId) => providerFor(profileFor(personaId)),
      project, notify: (notice) => inboxStore.append(notice), onError: logMainError
    });
  }
  const refused = squadSeatRefusal({
    transport: team.transport, expectedSlots, personas: personaSnapshot, profileFor, personaName, coordinationMode, project,
    platform: process.platform, revoke: revokeRequestAuthorizations
  });
  if (refused) return refused;
  const runPrincipal = bindLaunchPrincipal(teamPrincipalRef, {
    id: teamPrincipalRef.id, allowedProjectIds: [targetProjectId], maxConcurrent: concurrentLimit, maxLaunchesPerRun: runLimit
  }, team.id) as Extract<LaunchPrincipal, { kind: 'team' }>;
  const claim = await teamLifecycle.claim({
    callerPrincipalId, launchRequestId, payloadDigest,
    retainOrchestrator: team.retainOrchestrator === true,
    autonomy: squadAutonomy,
    capacity: { principal: runPrincipal, launched: 0 }
  });
  if (claim.outcome === 'in-progress') {
    return { ok: false, code: 'IN_PROGRESS', message: 'team launch request is still in progress' };
  }
  if (claim.outcome === 'replay') {
    if (claim.record.outcome.status !== 'completed') {
      return { ok: false, code: 'IN_PROGRESS', message: 'team launch request is still in progress' };
    }
    revokeRequestAuthorizations();
    const replay = claim.record.outcome.result;
    if (!replay.ok) return replay;
    return { ok: true, value: { ...replay.value, workerSessionIds: replay.value.workerSessionIds ?? [] } };
  }
  if (claim.outcome === 'conflict') return { ok: false, code: 'CONFLICT', message: 'launch request id reused with changed payload' };

  /** A seat the coordinator asked to respawn (its lifecycle row carries the marker until the new session binds). */
  const isRespawnSeat = async (slotId: string): Promise<boolean> =>
    (await teamLifecycle.get(claim.record.id))?.workers.find((worker) => worker.slotId === slotId)?.respawned !== undefined;
  const launchSlot = async (
    expectedSlot: { slotId: string; personaId: string; label?: string; role: 'worker' | 'orchestrator' },
    request: CreateTerminalRequest,
    tabNamerPrompt: string | null,
    /** MAIN-only spawn extras for the CLI path (Modern ignores them). */
    spawnExtras?: { authoredPlanPaths?: readonly string[] },
    /**
     * A seat started after launch. In a pre-authorized plan it starts under the approval it got at launch
     * (kept with a run-length expiry, see seatApprovalWindow) and nothing new is minted; when that approval has
     * expired or was revoked the seat is refused (DENIED). Without pre-authorization a fresh one is minted, as for
     * every seat of such a launch.
     * The seat is started from `team`, `personaSnapshot`, `project` and `currentConfig` as captured at launch, so a
     * persona or team edited since then does not change a seat that has not started yet; this is deliberate, the
     * run keeps the configuration it was approved with.
     */
    lateSeat = false,
    /** A seat starting a new session (#579): the single-use approval `authorizeRespawn` minted for it. */
    respawnApprovalId?: string
  ): Promise<Result<{ id: string }>> => {
    const { slotId, personaId } = expectedSlot;
    let authorizationId = seatApprovalId(respawnApprovalId, structured?.slots.find((slot) => slot.slotId === slotId)?.authorizationId);
    const approvalProblem = lateSeat && structured?.requirePreauthorization
      ? lateSeatApprovalProblem(authorizationId ? launchAuthorization.get(authorizationId) : undefined, Date.now())
      : undefined;
    if (approvalProblem) return { ok: false, code: 'DENIED', message: approvalProblem };
    if (!structured?.requirePreauthorization) {
      const profileId = profileFor(personaId);
      const expiresAt = Date.now() + TEAM_AUTHORIZATION_TTL_MS;
      const principal = bindLaunchPrincipal(teamPrincipalRef, {
        id: teamPrincipalRef.id, allowedProjectIds: [targetProjectId], maxConcurrent: concurrentLimit, maxLaunchesPerRun: runLimit
      }, team.id)!;
      const existing = launchPrincipals.get(principal.id);
      if (existing && launchDigest(existing) !== launchDigest(principal)) {
        return { ok: false, code: 'DENIED', message: 'principal binding changed during run' };
      }
      launchPrincipals.set(principal.id, principal);
      const binding: LaunchAuthorizationBinding = {
        consumerKind: 'team-slot', teamId: team.id, slotId, personaId, profileId,
        initialTaskDigest: launchDigest(request.prompt ?? ''),
        ...(structured?.slots.find((slot) => slot.slotId === slotId)?.automatedSkillIds === undefined ? {} : {
          automatedSkillIds: structured.slots.find((slot) => slot.slotId === slotId)!.automatedSkillIds
        }),
        scope: launchExecutionScope(project, request, currentConfig),
        storeRevision: launchDigest({ team, personas: personaSnapshot }),
         projectIdentityDigest: projectIdentityDigest(project), autonomous, expiresAt, deadlineAt: lateSeat ? undefined : launchDeadlineAt
      };
      const authorized = launchAuthorization.authorize({
        principal: teamPrincipalRef, projectId: targetProjectId,
        launchDigest: launchDigest({ principal: teamPrincipalRef, projectId: targetProjectId, binding }),
        binding, expiresAt
      });
      if (authorized.decision === 'denied') return { ok: false, code: 'DENIED', message: authorized.reason };
      authorizationId = authorized.authorization.id;
    }
    let durableIdentity: { authorizationId: string; sessionId: string } | undefined;
    const provider = providerFor(profileFor(personaId));
    const accountIdentity = provider.authKey(profileFor(personaId)) ?? 'ambient';
    const releaseColdStart = await teamColdStarts.acquire(`${provider.id}:${accountIdentity}`, async () => {
      const current = await teamLifecycle.get(claim.record.id);
      return coldStartCanceled(current, lateSeat);
    });
    if (!releaseColdStart) {
      if (authorizationId) launchAuthorization.revoke(authorizationId);
      return { ok: false, code: 'CANCEL_PENDING', message: 'team launch canceled before cold start' };
    }
    if (team.transport === 'MODERN') {
      let reservation: Awaited<ReturnType<typeof teamLifecycle.reserveModernWorker>>;
      try {
        const selected = modernSlots.get(slotId)!;
        const authorization = authorizationId ? launchAuthorization.get(authorizationId) : undefined;
        if (!authorization) return { ok: false, code: 'DENIED', message: 'unknown authorization' };
        const currentProject = store.listProjects().find(candidate => candidate.id === targetProjectId);
        if (!currentProject || projectIdentityDigest(currentProject) !== authorization.binding.projectIdentityDigest
          || launchDigest({ team: ((fresh) => fresh && pinTeamTransport(fresh, { transport: team.transport, source: 'squad' }))(teams.list().find(candidate => candidate.id === team.id)), personas: personas.list() }) !== authorization.binding.storeRevision) {
          throw new Error('Modern launch context changed after authorization');
        }
        if (launchDeadlineAt !== undefined && launchDeadlineAt <= Date.now()) throw new Error('team launch deadline elapsed before create');
        const effective = resolveEffectiveLaunch(request, currentProject);
        if (request.worktreeInfo && !effective.worktree) throw new Error('Modern squad worktree confinement failed');
        const revalidated = revalidateEffectiveLaunch(effective, currentProject);
        if (!revalidated.ok) throw new Error(revalidated.reason);
        const consumed = launchAuthorization.consumePreissued(authorization.id, {
          principal: teamPrincipalRef, projectId: targetProjectId, binding: authorization.binding
        });
        if (!consumed.ok) return { ok: false, code: 'DENIED', message: consumed.reason };
        const sessionId = randomUUID();
        const record = await teamLifecycle.addWorker(claim.record.id, {
          sessionId, authorizationId: authorization.id, cohortId, slotId, personaId, projectId: targetProjectId,
          transport: 'MODERN', process: 'authorized', attention: 'active', task: 'unknown', delivery: 'bound-at-spawn',
          bindingState: 'RESERVED', generation: 0,
          modernContext: { teamId: team.id, cohortId, role: expectedSlot.role, projectId: targetProjectId,
            hostId: modernHostId!, providerId: selected.providerId, worktreePath: effective.cwd,
            ...(structured?.executionId ? { executionId: structured.executionId } : {}),
            personaSnapshot: { id: personaId, profile: profileFor(personaId), model: selected.model, reasoningLevel: selected.reasoningLevel,
              permissionMode: selected.permissionMode, systemPrompt: selected.systemPrompt } }
        });
        teamLifecycleIntegration.track(record);
        const resumeSnapshot = modernResumeSnapshots.get(slotId);
        if (resumeSnapshot) {
          // Parity with CLI resume: same binding and provider session, generation+1, never create/activate.
          if (effective.cwd !== resumeSnapshot.environmentPath) throw new Error('Modern squad worktree differs from the snapshot');
          reservation = await teamLifecycle.reserveModernWorker(record.id, slotId,
            { threadId: resumeSnapshot.threadId!, snapshotGeneration: resumeSnapshot.generation! });
          if (!reservation?.mayResume) return { ok: false, code: 'CANCEL_PENDING', message: 'Modern squad reservation cannot resume' };
          const resumed = reservation;
          const failResume = async (message: string, code: 'UNSUPPORTED' | 'CANCEL_PENDING' | 'UNCERTAIN' = 'UNSUPPORTED'): Promise<Result<{ id: string }>> => {
            let stopConfirmed = false;
            for (const generation of [resumed.generation, resumeSnapshot.generation!]) {
              try { if (await squadRuntime().stopSquadMember(resumed.threadId, targetProjectId, generation)) { stopConfirmed = true; break; } }
              catch (stopError) { logMainError(`squad resume stop failed (thread ${resumed.threadId}, generation ${generation})`, stopError); }
            }
            if (!stopConfirmed) {
              // Unconfirmed stop: the member may still be running. Hold capacity and binding reuse (UNCERTAIN)
              // so the existing reconcile/stop retry can finish it; never terminalize without runtime evidence.
              logMainError(`squad resume stop unconfirmed (thread ${resumed.threadId}, generation ${resumed.generation})`, message);
              await teamLifecycle.markModernWorkerUncertain(record.id, slotId, resumed.generation, resumed.threadId);
              return { ok: false, code: 'UNCERTAIN', message: `${message} (stop unconfirmed; worker held UNCERTAIN)` };
            }
            await teamLifecycleIntegration.reconcileModernWorkers([{ recordId: record.id, slotId, generation: resumed.generation,
              threadId: resumed.threadId, state: 'terminal' }]);
            return { ok: false, code, message };
          };
          try {
            await squadRuntime().resumeSquadMember({ bindingId: resumed.threadId, projectId: targetProjectId,
              expectedGeneration: resumeSnapshot.generation!, newGeneration: resumed.generation,
              expectedProviderThreadId: resumeSnapshot.providerThreadId! });
          } catch (error) {
            return failResume(`Modern squad resume failed closed: ${error instanceof Error ? error.message : String(error)}`);
          }
          if (!await teamLifecycle.acknowledgeModernWorker(record.id, slotId, resumed.generation, resumed.threadId)) {
            return failResume('Modern squad launch canceled during resume', 'CANCEL_PENDING');
          }
          // Refresh the recovery snapshot to the new generation now: otherwise a stop or crash before the
          // next reconcile leaves a generation-N snapshot and every later exact-native recovery fails STALE_BINDING.
          await captureModernNativeRecoveryByThread(resumed.threadId, targetProjectId, resumed.generation);
          const rebound = await teamLifecycle.get(record.id);
          if (rebound) teamLifecycleIntegration.track(rebound);
          const reboundWorker = rebound?.workers.find(worker => worker.slotId === slotId);
          if (rebound?.state !== 'active' || reboundWorker?.bindingState !== 'BOUND' || reboundWorker.generation !== resumed.generation
            || reboundWorker.threadId !== resumed.threadId || reboundWorker.capacityReleased) {
            return failResume('Modern squad launch canceled before the resume prompt', 'CANCEL_PENDING');
          }
          launchAuthorizationBySession.set(resumed.threadId, authorization.id);
          // Activation already happened in the original run (squadActivationStarted/Accepted stay true);
          // only the resume prompt is delivered, under the NEW generation and a fresh idempotency key.
          const assignmentId = `squad-resume:${resumed.threadId}:${resumed.generation}`;
          let delivery: Awaited<ReturnType<ReturnType<typeof squadRuntime>['deliverSquadMember']>>;
          try {
            delivery = await squadRuntime().deliverSquadMember({ bindingId: resumed.threadId, generation: resumed.generation,
              projectId: targetProjectId, assignmentId, idempotencyKey: assignmentId,
              message: request.prompt ?? 'Await squad instructions.' });
          } catch (error) {
            return failResume(`Modern squad resume prompt delivery failed: ${error instanceof Error ? error.message : String(error)}`);
          }
          if (delivery.state === 'rejected') return failResume(`Modern squad resume prompt rejected: ${delivery.reason ?? 'rejected'}`);
          return { ok: true, value: { id: resumed.threadId } };
        }
        reservation = await teamLifecycle.reserveModernWorker(record.id, slotId);
        if (!reservation?.mayCreate) return { ok: false, code: 'CANCEL_PENDING', message: 'Modern squad reservation cannot create' };
        activatingModernMembers.add(reservation.threadId);
        const runtimeRequest = { bindingId: reservation.threadId, generation: reservation.generation,
          projectId: targetProjectId, teamId: team.id, cohortId, hostId: modernHostId!, providerId: selected.providerId,
          role: expectedSlot.role, worktreePath: effective.cwd, executionId: structured?.executionId,
          model: selected.model, reasoningLevel: selected.reasoningLevel, permissionMode: selected.permissionMode,
          // A persona allowlist only narrows the explicit authorized selection (default none); it never adds catalog skills.
          // `allowedSkillNames` is present only for a restricted persona (an empty array still restricts).
          automatedSkillIds: narrowAutomatedSkillIds(structured?.slots.find((slot) => slot.slotId === slotId)?.automatedSkillIds, selected.skills.automatedSkillIds),
          ...(selected.skills.allowedSkillNames === undefined ? {} : { allowedSkillNames: selected.skills.allowedSkillNames }),
          // `mcpAllowlist` is present only for a restricted persona (always includes `zcc-inbox`; `[]` input still restricts).
          ...(selected.mcpAllowlist === undefined ? {} : { mcpAllowlist: selected.mcpAllowlist }),
          prompt: [selected.systemPrompt, !durableCoordination ? personaSnapshot.find(persona => persona.id === personaId)?.initialPrompt : undefined,
             request.prompt ?? 'Await squad instructions.'].filter(Boolean).join('\n\n'), title: (request.title ?? personaName(personaId)).slice(0, 120) };
        const created = await squadRuntime().createSquadMember(runtimeRequest);
        if (!await teamLifecycle.acknowledgeModernWorker(record.id, slotId, reservation.generation, created.threadId)) {
          await squadRuntime().stopSquadMember(reservation.threadId, targetProjectId, reservation.generation);
          const fenced = await teamLifecycle.get(record.id);
          if (fenced) await reconcileModernMembers([fenced]);
          return { ok: false, code: 'CANCEL_PENDING', message: 'Modern squad launch canceled during create' };
        }
        const bound = await teamLifecycle.get(record.id);
        if (bound) teamLifecycleIntegration.track(bound);
        // A cancel can land between acknowledge and activate. Main's lifecycle record is the
        // authority: only an active run whose slot is still BOUND to this exact generation and
        // thread may receive its first turn. Otherwise stop the prepared thread and let exact
        // runtime evidence (reconcile) release capacity — never release it here.
        const boundWorker = bound?.workers.find(worker => worker.slotId === slotId);
        if (bound?.state !== 'active' || boundWorker?.bindingState !== 'BOUND' || boundWorker.process !== 'running'
          || boundWorker.generation !== reservation.generation || boundWorker.threadId !== created.threadId
          || boundWorker.capacityReleased) {
          await squadRuntime().stopSquadMember(reservation.threadId, targetProjectId, reservation.generation);
          const fenced = await teamLifecycle.get(record.id);
          if (fenced) await reconcileModernMembers([fenced]);
          return { ok: false, code: 'CANCEL_PENDING', message: 'Modern squad launch canceled before activation' };
        }
        launchAuthorizationBySession.set(created.threadId, authorization.id);
        await squadRuntime().activateSquadMember(runtimeRequest);
        return { ok: true, value: { id: created.threadId } };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (reservation && message.startsWith(SQUAD_START_REFUSED_PREFIX)) {
          // Admission refused before the runtime created anything: there is no member to stop or
          // verify, so release the reserved slot now rather than holding it as uncertain.
          await releaseRefusedSquadStart({ integration: teamLifecycleIntegration, lifecycle: teamLifecycle, logError: logMainError }, { recordId: claim.record.id, slotId, generation: reservation.generation, threadId: reservation.threadId });
          return { ok: false, code: 'DENIED', message };
        }
        if (reservation) await teamLifecycle.markModernWorkerUncertain(claim.record.id, slotId, reservation.generation, reservation.threadId);
        else if (authorizationId) launchAuthorization.complete(authorizationId);
        return { ok: false, code: reservation ? 'UNCERTAIN' : 'DENIED', message: error instanceof Error ? error.message : String(error) };
      } finally {
        if (reservation?.mayCreate) activatingModernMembers.delete(reservation.threadId);
        releaseColdStart();
      }
    }
    // A spawn that throws is one failed seat, not a failed launch: the rejection becomes a result so
    // sibling seats keep launching and the seat's lifecycle row is marked spawn-failed below.
    // Test-only (compiled out of production): the second seat of each row fails to spawn.
    const result: Result<{ id: string }> = await (workerSpawnFaultFor(slotId)
      ? Promise.reject(new Error('injected worker spawn fault'))
      : launchAuthorizedTerminal(
      request,
       teamPrincipalRef,
       { autonomous, coordinationMode, squadAutonomy, suppressPersonaInitialPrompt: durableCoordination, tabNamerPrompt, ...SQUAD_SEAT_MARKER, ...spawnExtras },
       team.id,
       async (identity) => {
         const delivery = initialTaskDeliveryState(
           providerFor(profileFor(personaId)),
           project.remote ? 'remote' : 'local'
         );
         const bindExtras = seatBindExtras(respawnApprovalId !== undefined, freshSlotIds.has(slotId));
         seatApprovals.remember(slotId, launchAuthorization.get(identity.authorizationId));
         const record = await (lateSeat
           ? teamLifecycle.bindDeferredWorker(claim.record.id, slotId, { sessionId: identity.sessionId, authorizationId: identity.authorizationId, delivery, ...bindExtras })
           : teamLifecycle.addWorker(claim.record.id, {
               sessionId: identity.sessionId, authorizationId: identity.authorizationId, cohortId,
               slotId, personaId, projectId: targetProjectId, process: 'spawning', attention: 'active', task: 'unknown', delivery, ...bindExtras
             }));
         durableIdentity = identity;
         teamLifecycleIntegration.track(record);
        },
        authorizationId,
        structured?.requirePreauthorization
          ? structured.slots.find((slot) => slot.slotId === slotId)?.initialTask
          : undefined,
        launchAuthorization.get(authorizationId!)?.binding.deadlineAt,
        // Team Personas predate strict facet evidence. Preserve unsupported
        // stored facets for both UI and structured Team launches while explicit
        // role/model/execution targets still pass their normal evidence gates.
        true,
        {
          maySpawn: () => teamLifecycle.workerMaySpawn(claim.record.id, slotId),
          claimRunning: () => teamLifecycle.claimWorkerRunning(claim.record.id, slotId)
        }
    )).catch((error: unknown): Result<{ id: string }> => ({
      ok: false, code: 'SPAWN_FAILED', message: boundReason(error instanceof Error ? error.message : String(error), SLOT_REASON_MAX)
    })).finally(releaseColdStart);
    if (durableIdentity) {
      try {
        if (result.ok) {
          const updated = await teamLifecycle.updateWorker(claim.record.id, slotId, { process: 'running' });
          teamLifecycleIntegration.track(updated.record);
        } else if (result.code === 'CANCEL_PENDING') {
          const current = await teamLifecycle.get(claim.record.id);
          if (current) teamLifecycleIntegration.track(current);
        } else {
          const updated = await teamLifecycle.updateWorker(claim.record.id, slotId, { process: 'spawn-failed' });
          teamLifecycleIntegration.track(updated.record);
        }
      } catch (error) {
        const current = await teamLifecycle.get(claim.record.id);
        const process = current?.workers.find((worker) => worker.slotId === slotId)?.process;
        if (process !== 'canceled' && process !== 'exited' && process !== 'spawn-failed') throw error;
        if (current) teamLifecycleIntegration.track(current);
      }
    }
    return result;
  };

  /** Open one worker seat's session. `lateSeat` is a seat that starts on demand, after the launch call has returned. */
  const startWorkerSeat = async (expectedSlot: { slotId: string; personaId: string; label?: string; role: 'worker' | 'orchestrator' }, lateSeat: boolean, respawnApprovalId?: string) => {
     const { slotId, personaId, label: slotLabel } = expectedSlot;
     const coordinatorRespawn = await isRespawnSeat(slotId);
       // Job/Team identity belongs to ZCC, not whichever harness happens to
       // provide an OSC title or registration hook. Every worker gets a stable
       // host-owned label before the harness starts.
       const label = slotLabel || personaName(personaId) || slotId;
       // A new session of a seat is a new conversation: it never resumes the one before it.
       const recovery = seatRecovery(recoveryFor(slotId, 'worker', personaId), respawnLaunchShape(coordinatorRespawn ? 'respawn' : seatLaunchMode(lateSeat, respawnApprovalId)).dropsRecovery);
       const workerTask = durableCoordination
         ? jobWorkerPrompt({ transport: team.transport, executionId: structured?.executionId, slotId, label, personaName: personaName(personaId), ...(recovery.recoveryResume ? { recoveryResume: true } : {}) })
          : taskFor(slotId);
       return launchSlot(expectedSlot,
          {
            projectId: targetProjectId,
            profile: recovery.profile,
            personaId,
          cols: 80,
          rows: 24,
          // Workers run as BACKGROUND: still listed on the Agents board (with the
           // Background badge) and grouped under their cohort, but never nudged,
           // triaged, or promoted to "Needs you". The user deals only with the
           // orchestrator; workers report to it via agent_send.
            headless: true,
           ...(squadWorktree ? { worktreeInfo: squadWorktree } : {}),
             ...(workerTask ? { prompt: workerTask } : {}),
            ...(recovery.resumeSessionId ? { resumeSessionId: recovery.resumeSessionId } : {}),
            ...(recovery.extraArgs ? { extraArgs: recovery.extraArgs } : {}),
            cohort: {
              ...cohortFor(recovery.configuredProfile),
             role: 'worker',
              slotId,
              slotLabel: label
            },
            title: label
         },
         null,
         undefined,
         lateSeat,
         respawnApprovalId
        );
  };

  const deferredSlotIds: string[] = [];
  for (const expectedSlot of expectedSlots.filter((slot) => slot.role === 'worker')) {
     const { slotId, personaId, label: slotLabel } = expectedSlot;
     if (!known.has(personaId)) {
       const authorizationId = structured?.slots.find((slot) => slot.slotId === slotId)?.authorizationId;
       if (authorizationId) launchAuthorization.revoke(authorizationId);
       failedSlots.push({ slotId, personaId, reason: boundReason(unknownPersonaMessage(personaId), SLOT_REASON_MAX) });
       continue;
     }
     const bindingFailure = taskBindingFailure(personaId);
     if (bindingFailure) {
       const authorizationId = structured?.slots.find((slot) => slot.slotId === slotId)?.authorizationId;
       if (authorizationId) launchAuthorization.revoke(authorizationId);
       failedSlots.push({ slotId, personaId, reason: bindingFailure });
       continue;
     }
      const repeatIndex = Number(slotId.slice(slotId.lastIndexOf(':') + 1));
      const rowIndex = Number(slotId.slice(0, slotId.indexOf(':')));
      const quantity = Math.max(1, Math.min(TEAM_SLOT_MAX, team.slots[rowIndex]?.quantity ?? 1));
       const label = slotLabel || personaName(personaId) || slotId;
       if (onDemandSeats.includes(expectedSlot)) {
         // Started later by the engine (see deferredSeats); only the lifecycle record and roster know it now.
         deferredSlotIds.push(slotId);
         // A pre-authorized seat keeps its launch approval id, so it starts under it and the run can withdraw it.
         const waitingApprovalId = structured?.requirePreauthorization ? structured.slots.find((slot) => slot.slotId === slotId)?.authorizationId : undefined;
         teamLifecycleIntegration.track(await teamLifecycle.addDeferredWorker(claim.record.id, {
           authorizationId: waitingApprovalId ?? randomUUID(), cohortId, slotId, personaId, projectId: targetProjectId,
           attention: 'active', task: 'unknown', delivery: 'bound-at-spawn'
         }));
         roster.push(seatRosterEntry({ slotId, label: quantity > 1 ? `${label} ${repeatIndex + 1}` : label }, { fresh: freshSlotIds.has(slotId) }));
         continue;
       }
       let res: Result<{ id: string }>;
       try {
         res = await startWorkerSeat(expectedSlot, false);
       } catch (error) {
         res = { ok: false, code: 'SPAWN_FAILED', message: error instanceof Error ? error.message : String(error) };
       }
       if (res.ok) {
        launched += 1;
        // quantity>1 → suffix so two tabs of one slot are distinguishable in the
        // roster (the orchestrator addresses each by its own session id).
         roster.push(seatRosterEntry({ slotId, label: quantity > 1 ? `${label} ${repeatIndex + 1}` : label }, { sessionId: res.value.id, fresh: freshSlotIds.has(slotId) }));
        // Squad grouping: every launched tab shares the one cohortId so the
        // registry namespaces this launch (renderer squad view + discovery).
        teamLaunchSessions.set(res.value.id, cohortId);
        // Track worker ids so an autonomous run can nudge/tear them down.
         workerSessionIds.push(res.value.id);
         const authorizationId = launchAuthorizationBySession.get(res.value.id)!;
         workers.push({ sessionId: res.value.id, cohortId, slotId, personaId, projectId: targetProjectId, authorizationId });
       } else {
         failedSlots.push({ slotId, personaId, reason: boundReason(res.message, SLOT_REASON_MAX) });
       }
  }

  const seatStarter = createSeatStarter({
    hasStarted: async (slotId) => (structured?.requirePreauthorization === true && await isRespawnSeat(slotId)) || seatLifecycle.hadSession(claim.record.id, slotId),
    mintApproval: async (slotId) => respawnApproval(launchAuthorization, await seatLifecycle.priorApprovalOf(claim.record.id, slotId), seatApprovals.expectedFor(slotId)),
    start: (slotId, approvalId) => startWorkerSeat(expectedSlots.find((candidate) => candidate.slotId === slotId)!, true, approvalId)
  });
  deferredSeats.register(claim.record.id, [...deferredSlotIds, ...freshSlotIds, ...expectedSlots.filter((slot) => slot.role === 'worker').map((slot) => slot.slotId)], createDeferredSeatHooks({
    recordId: claim.record.id,
    lifecycle: teamLifecycle,
    startSeat: seatStarter,
    closeSession: terminateSession,
    track: teamLifecycleIntegration.track,
    onStarted: (sessionId) => teamLaunchSessions.set(sessionId, cohortId),
    revokeWaiting: () => revokeWaitingApprovals(deferredSlotIds)
  }));
  seatRecycler.register(claim.record.id, [...freshSlotIds], { executionId: structured?.executionId, respawn: (slotId) => deferredSeats.spawn(claim.record.id, slotId) });

  // Orchestrator LAST, carrying the team prompt + the worker roster. Whether it's
  // a declared slot or a standalone persona id, it opens exactly once here.
  if (orchestratorId && !hasOrchestrator) {
    failedSlots.push({ slotId: `orchestrator:${orchestratorId}`, personaId: orchestratorId, reason: boundReason(unknownPersonaMessage(orchestratorId), SLOT_REASON_MAX) });
  } else if (coordinationMode === 'structured' && failedSlots.length > 0) {
    // A structured run cannot finish with a missing worker: do not start the coordinator or dispatch the
    // seeded plan. With no orchestrator the launch fails below and every started worker is closed.
  } else if (hasOrchestrator && launched < MAX_TABS_PER_LAUNCH) {
    const orchestratorSlotId = `orchestrator:${orchestratorId}`;
    const orchestratorRecovery = recoveryFor(orchestratorSlotId, 'orchestrator', orchestratorId!);
    const structuredOrchestratorTask = structured?.slots.find((slot) => slot.slotId === orchestratorSlotId)?.initialTask;
    // Host owns the kickoff READ: read the durable record's seeded work DAG so the
    // coordinator prompt can branch on plan-readiness WITHOUT the model making the
    // load-bearing `execution.snapshot` call (weak gateway models chain tool calls
    // unreliably). A non-empty seeded DAG = Flow A (good plan provided); the host
    // dispatches it deterministically after the coordinator launches. Empty =
    // Flow B/C (bad plan / infer): the coordinator authors one
    // `execution.plan.register` and the engine auto-dispatches on register.
    const seededRecord = durableCoordination && structured?.executionId
      ? await executionStore.getInProject(targetProjectId, structured.executionId)
      : undefined;
    const seededWorkUnits = seededRecord?.workUnits ?? [];
    const planReady = seededWorkUnits.length > 0;
    // Flow B/C file handoff: for a planless durable coordinator, mirror the
    // captured source requirements + compute the plan-file path via the dedicated
    // handoff-prep helper (the sandbox-immune substitute for execution.source.read
    // + plan.register). Best-effort: a failure just omits the source file.
    // Modern has no host file reader but a bound `execution.plan.register` tool, so
    // it gets the register-once kickoff and no handoff file at all.
    const planTransport = planAuthoringTransportOf(team.transport);
    const { planFilePath, planWriteAbsPaths, sourceFilePath } = durableCoordination && !planReady && structured?.executionId && planTransport === 'cli' && !project.remote
      ? await prepareCoordinatorHandoff({
          executionId: structured.executionId,
          projectId: targetProjectId,
          ...(squadWorktree ? { projectRoot: squadWorktree.path } : {}),
          sourceBundle: structured.jobContext?.sourceBundle
        })
      : { planFilePath: undefined as string | undefined, planWriteAbsPaths: undefined as string[] | undefined, sourceFilePath: undefined as string | undefined };
    // CLI file handoff: pre-approve writing exactly the host-named plan files
    // (authored plan + the plan-correction corrected/assumptions files), and only
    // when the orchestrator may write files at all and runs locally (a remote PTY
    // cannot resolve this host path). Otherwise no grant: the native approval
    // prompt stays, never a broader edit permission.
    const orchestratorPersona = personaSnapshot.find((candidate) => candidate.id === orchestratorId);
    const authoredPlanPaths = planWriteAbsPaths?.length && !project.remote && orchestratorPersona
      && canAuthorAndRegisterPlan(orchestratorPersona, { transport: 'cli' })
      ? planWriteAbsPaths
      : undefined;
    // A rejected provided plan is already parked for the operator's correction
    // decision: the coordinator must not author a plan at kickoff, only the exact
    // corrected file a later correction wake names.
    const planCorrectionPending = !planReady && !!structured?.executionId
      && await planCorrection.isPending(structured.executionId).catch(() => false);
    const orchestratorTask = durableCoordination && structured?.jobContext
      ? jobCoordinatorPrompt({
          team,
          persona: personaSnapshot.find((candidate) => candidate.id === orchestratorId),
          structuredTask: structuredOrchestratorTask,
          executionId: structured.executionId,
          job: structured.jobContext,
          roster: rosterWithTiers(roster, seededRecord?.resolvedModels),
          personaById: (id) => personaSnapshot.find((candidate) => candidate.id === id),
           planReady,
            recoveryResume: orchestratorRecovery.recoveryResume,
          workUnits: seededWorkUnits,
          transport: planTransport,
          ...(failedSlots.length ? { failedSlots: [...failedSlots] } : {}),
          ...(planFilePath ? { planFilePath } : {}),
          ...(sourceFilePath ? { sourceFilePath } : {}),
          ...(planCorrectionPending ? { planCorrectionPending } : {})
        })
      : taskFor(orchestratorSlotId, orchestratorPrompt(team, roster, goal));
    const bindingFailure = taskBindingFailure(orchestratorId!);
    if (bindingFailure) {
      const authorizationId = structured?.slots.find((slot) => slot.slotId === orchestratorSlotId)?.authorizationId;
      if (authorizationId) launchAuthorization.revoke(authorizationId);
      failedSlots.push({ slotId: orchestratorSlotId, personaId: orchestratorId!, reason: bindingFailure });
    } else {
    const titlePrompt = structured?.jobContext?.objective?.trim() || goal?.trim() || null;
    const res = await launchSlot({ slotId: orchestratorSlotId, personaId: orchestratorId!, role: 'orchestrator' },
      {
        projectId: targetProjectId,
        profile: orchestratorRecovery.profile,
        personaId: orchestratorId!,
        cols: 80,
        rows: 24,
        title: structured?.executionJobTitle ?? team.name,
        ...(squadWorktree ? { worktreeInfo: squadWorktree } : {}),
        // role:'orchestrator' stamped on the session IS the control-plane
        // orchestrator attestation (promotes it past agent-class). Host-set from
        // the launch, never self-declared; dies with the session (Rule 3).
        cohort: { ...cohortFor(orchestratorRecovery.configuredProfile), role: 'orchestrator', slotId: `orchestrator:${orchestratorId}` },
        ...(orchestratorTask ? { prompt: orchestratorTask } : {})
        , ...(orchestratorRecovery.resumeSessionId ? { resumeSessionId: orchestratorRecovery.resumeSessionId } : {})
        , ...(orchestratorRecovery.extraArgs ? { extraArgs: orchestratorRecovery.extraArgs } : {})
      },
      structured?.executionJobTitle ? null : titlePrompt,
      authoredPlanPaths ? { authoredPlanPaths } : undefined
    );
    if (res.ok) {
      launched += 1;
      orchestratorSessionId = res.value.id;
      // Same shared cohortId as the workers, so the orchestrator groups with its
      // squad in the registry / renderer squad view.
      teamLaunchSessions.set(res.value.id, cohortId);
      const authorizationId = launchAuthorizationBySession.get(res.value.id)!;
      workers.push({ sessionId: res.value.id, cohortId, slotId: orchestratorSlotId, personaId: orchestratorId!, projectId: targetProjectId, authorizationId });
      // Flow A (good plan provided): the seeded DAG is valid, so dispatch it
      // host-side — the coordinator makes ZERO kickoff tool calls. The engine
      // assigns every ready unit to a free worker slot and cascades re-dispatch as
      // work completes; idle-gated pushes are durable, so a still-booting worker
      // receives its assignment when it goes idle. Fully isolated + best-effort
      // (see {@link dispatchSeededPlanKickoff}): a reject or non-ok Result never
      // disturbs this successful launch.
      if (planReady && structured?.executionId) {
        await dispatchSeededPlanKickoff({
          executionId: structured.executionId,
          projectId: targetProjectId,
          slotId: orchestratorSlotId,
          principalId: res.value.id
        });
      }
    } else {
      failedSlots.push({ slotId: orchestratorSlotId, personaId: orchestratorId!, reason: boundReason(res.message, SLOT_REASON_MAX) });
    }
    }
  }

  const result: LaunchTeamResult = { launchRequestId, launched, cohortId, workers, failedSlots, orchestratorSessionId, workerSessionIds };
  let operationResult: Result<LaunchTeamResult>;
  try {
    if (durableCoordination && !orchestratorSessionId) {
      releaseRunSeats(claim.record.id);
      await teamLifecycleIntegration.cancelTeamLaunch(callerPrincipalId, launchRequestId);
    }
    operationResult = durableCoordination && !orchestratorSessionId
      ? { ok: false, code: 'TEAM_LAUNCH_FAILED', message: joinedSlotReasons('Team coordinator failed to launch') }
      : launched === 0 && structured
      ? { ok: false, code: 'TEAM_LAUNCH_FAILED', message: joinedSlotReasons('team launched no workers') }
      : { ok: true, value: result };
    if (!operationResult.ok) {
      revokeRequestAuthorizations();
    }
    if (testFaultActive('launch-complete-throw')) throw new Error('injected launch completion fault');
    await teamLifecycle.complete(claim.record.id, operationResult, result);
  } catch (error) {
    // The launch record could not be finished: every seat this request started is closed by id so no
    // live session outlives a launch that reports failure, then the original error surfaces.
    try {
      revokeRequestAuthorizations();
      releaseRunSeats(claim.record.id);
    } catch (releaseError) {
      logMainError('team launch seat release after failed completion', releaseError);
    }
    const survivors = await closeStartedSessionsById([...workerSessionIds, ...(orchestratorSessionId ? [orchestratorSessionId] : [])]);
    if (survivors.length > 0) logMainError('team launch sessions survived cleanup after failed completion', new Error(`launch ${launchRequestId}: could not confirm closed: ${survivors.join(', ')}`));
    await teamLifecycleIntegration.cancelTeamLaunch(callerPrincipalId, launchRequestId).catch((cancelError) => logMainError('team launch cleanup after failed completion', cancelError));
    throw error;
  }
  // The launch is recorded as complete: a failed read or notify below must not tear it down.
  try {
    const lifecycleRecord = await teamLifecycle.get(claim.record.id);
    if (lifecycleRecord) teamLifecycleIntegration.track(lifecycleRecord);
  } catch (trackError) {
    logMainError('team launch tracking after completion', trackError);
  }
  return operationResult;

  /** Withdraw the launch approvals still held by seats that never started (run released its spawner). */
  function revokeWaitingApprovals(slotIds: readonly string[]): void {
    if (!structured?.requirePreauthorization) return;
    for (const slot of structured.slots) {
      if (!slotIds.includes(slot.slotId) || !slot.authorizationId) continue;
      const authorization = launchAuthorization.get(slot.authorizationId);
      if (authorization?.state === 'authorized' && authorization.principal.id === teamPrincipalRef.id) launchAuthorization.revoke(slot.authorizationId);
    }
  }

  function revokeRequestAuthorizations(): void {
    if (!structured) return;
    for (const slot of structured.slots) {
      if (!slot.authorizationId) continue;
      const authorization = launchAuthorization.get(slot.authorizationId);
      if (authorization?.principal.id === teamPrincipalRef.id) launchAuthorization.revoke(slot.authorizationId);
    }
  }
}

export async function cancelTeamLaunch(
  callerPrincipalId: string,
  launchRequestId: string,
  opts?: { retainOrchestrator?: boolean; force?: boolean }
): Promise<Result<CancelTeamLaunchResult>> {
  if (!callerPrincipalId.trim() || !launchRequestId.trim()) {
    return { ok: false, code: 'INVALID', message: 'callerPrincipalId and launchRequestId are required' };
  }
  let canceled = await teamLifecycleIntegration.cancelTeamLaunch(callerPrincipalId, launchRequestId, opts);
  const record = await teamLifecycle.findRequest(callerPrincipalId, launchRequestId);
  if (record) releaseRunSeats(record.id);
  if (record?.workers.some(worker => worker.transport === 'MODERN' && !worker.capacityReleased)) {
    await reconcileModernMembers([record]);
    canceled = await teamLifecycleIntegration.cancelTeamLaunch(callerPrincipalId, launchRequestId, opts);
  }
  return canceled.ok
    ? { ok: true, value: {
        canceledSessionIds: canceled.canceledSessionIds,
        pendingSessionIds: canceled.pendingSessionIds,
        ...(canceled.abandonedSessionIds ? { abandonedSessionIds: canceled.abandonedSessionIds } : {}),
        lifecycleState: canceled.lifecycleState
      } }
    : { ok: false, code: canceled.code, message: 'team launch request not found for caller' };
}

export async function getTeamLaunch(callerPrincipalId: string, launchRequestId: string): Promise<Result<unknown>> {
  const result = await teamLifecycleIntegration.getTeamLaunch(callerPrincipalId, launchRequestId);
  return result.ok ? { ok: true, value: result.record } : { ok: false, code: result.code, message: 'team launch request not found for caller' };
}

// Idle-gated assignment delivery for the engine cascade — see
// `IdleGatedInjector`. The cascade pushes a newly-ready unit the instant a
// worker COMPLETES its previous one, when the worker is still mid-turn; a raw
// `reply()` then wedges the busy TUI. This queues the task and flushes it on the
// worker's next idle edge (driven from the `agentStatus` 'status' subscription).
const workerInjector = new IdleGatedInjector({
  getState: (sessionId) => agentStatus.get(sessionId),
  reply: (sessionId, text) => ptys.reply(sessionId, text),
  // A headless worker at rest reports `waiting` (output-activity onSilence with no
  // first output) or `unknown` (a lifecycle-recovered remote worker that never
  // emits a byte) — both busy under the interactive contract, which stranded the
  // assignment until the 45s force-flush (live run f0f44413). It has no human to
  // wait on and no interactive TUI to clobber, so silence = deliverable. Same
  // headless-worker predicate as the blocked-overlay suppression above.
  deliverableWhenSilent: (sessionId) => suppressesInteractiveBlocked(ptys.getSession(sessionId))
});
// Escape hatch for a queued assignment whose worker never fires a deliverable idle
// edge — a REMOTE worker with an agent-state telemetry gap sits in `unknown` and
// strands the assignment (board CLAIMED, `deliveries: []`, worker idle in standby;
// live run c33a6715). The periodic sweep force-flushes an item queued longer than
// this bound. Generous on purpose: a genuinely working worker emits output → state
// transitions → onState flushes first, so only a non-signalling worker reaches it.
const WORKER_INJECT_STALE_MS = 45_000;
function flushStaleWorkerInjections(): void {
  try {
    const flushed = workerInjector.flushStale(WORKER_INJECT_STALE_MS);
    if (flushed.length) {
      console.log(`[execution] force-flushed ${flushed.length} stranded worker assignment(s): ${flushed.join(', ')}`);
    }
  } catch (err) {
    logMainError('execution.flushStaleWorkerInjections', err);
  }
}

// Inner-agent liveness for the claim-reconcile loop. A tmux-backed REMOTE worker
// whose inner agent exits but whose ssh/tmux wrapper survives (the
// remote-opencode zombie) keeps `worker.process:'running'` and its agent-state
// decays to `unknown`, so reconcile would renew the claim forever and each
// redispatch types the assignment into the surviving login shell (`command not
// found`). This cache reads a background ssh probe (`PtyManager.probeAgentLiveness`)
// that inspects the tmux pane's current command; `getWorkerLiveness` (below) reads
// it synchronously so reconcile can reclaim a positively-`dead` worker. Returns
// `unknown` — the pre-existing behavior — for local sessions, providers that don't
// report liveness, and any probe failure, so a claim is reclaimed only on a
// POSITIVE `dead`.
const workerLivenessCache = new AgentLivenessCache((sessionId) => ptys.probeAgentLiveness(sessionId));


// ---- Squad launch proposals (an agent prepares a Squad; the user reviews it in the Inbox) ----
/**
 * HOME, the clone root, Zana's data folder and the app's own data (Electron userData, with its
 * cookies and source snapshots): with the project, the bases of the shared source policy.
 */
export function squadSourceBases(): { home: string; cloneRoot?: string; dataDirs: string[]; protectedRoots: string[] } {
  const cloneRoot = store.getConfig().cloneRoot?.trim();
  return { home: homedir(), ...(cloneRoot ? { cloneRoot } : {}), dataDirs: [electronZccDataDir()], protectedRoots: [app.getPath('userData')] };
}

export const squadProposalStore = createSquadProposalStore({
  filePath: join(app.getPath('userData'), 'squad-proposals.json')
});

/** Live-thread probe shared by proposer lookup and report-back: in-process supervisor in prod, loopback server in dev. */
async function isConversationThreadLive(threadId: string, projectId: string): Promise<boolean> {
  if (runtimeSupervisor) return (await runtimeSupervisor.isThreadLive(threadId, projectId)) === true;
  return probeConversationThreadLive(threadId, projectId);
}

/** A live Modern thread's title for the proposal card ("Prepared in …"); undefined when unknown. */
async function liveThreadTitle(threadId: string): Promise<string | undefined> {
  try {
    const title = (await listMenubarThreads()).find((agent) => agent.threadId === threadId)?.title?.trim();
    return title || undefined;
  } catch {
    return undefined;
  }
}

export async function lookupProposer(sessionId: string, projectId: string) {
  const session = ptys.getSession(sessionId);
  if (session && session.status !== 'exited' && session.projectId === projectId) {
    const origin = resolveInboxOrigin(sessionId);
    return {
      kind: 'pty' as const,
      id: sessionId,
      ...(session.title ? { title: session.title } : {}),
      squadMember: !!session.cohort,
      ...(origin ? { origin } : {})
    };
  }
  if (await isConversationThreadLive(sessionId, projectId)) {
    const title = await liveThreadTitle(sessionId);
    return { kind: 'thread' as const, id: sessionId, ...(title ? { title } : {}), squadMember: false, origin: { threadId: sessionId } };
  }
  return null;
}

/** Review wins when the Squad (including a shadowed project copy) or its Project asks for it. */
export async function resolveTeamLaunchApproval(teamId: string, projectId: string) {
  return resolveLaunchApproval({
    squad: teams.launchReviewRequired(teamId) ? { launchApproval: 'review' } : teams.list().find((team) => team.id === teamId),
    project: await getAuthoritativeProjectSettings(projectId)
  });
}

export function findExecutionForProposal(projectId: string, proposalId: string): Promise<string | undefined> {
  return findProposalExecution(executionStore, projectId, proposalId);
}

/** Queue one text turn into a Modern thread (utility child in prod, loopback product server in dev). */
export async function queueThreadTurnForProposal(threadId: string, projectId: string, text: string): Promise<{ ok: boolean; reason?: string }> {
  if (runtimeSupervisor) {
    try {
      const result = await runtimeSupervisor.queueThreadTurn(threadId, projectId, text);
      return { ok: result.ok, ...(result.reason ? { reason: result.reason } : {}) };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }
  try {
    const response = await fetch(new URL(`api/v1/threads/${encodeURIComponent(threadId)}/send`, productServerUrl()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idempotencyKey: randomUUID(), input: [{ type: 'text', text, mentions: [] }], mode: 'queue-if-active' }),
      signal: AbortSignal.timeout(5000)
    });
    if (response.ok) return { ok: true };
    const body = await response.json().catch(() => ({})) as { code?: unknown };
    return { ok: false, reason: typeof body.code === 'string' ? body.code : `http-${response.status}` };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Private copies of attachments kept for pending proposals; under a data folder the source policy lets through. */
const squadAttachmentStaging = createStagingStore({ root: join(electronZccDataDir(), SQUAD_STAGING_PARENT_DIR_NAME, SQUAD_STAGING_DIR_NAME) });
const SQUAD_STAGING_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
let squadStagingSweepTimer: NodeJS.Timeout | null = null;

async function describeExecutionLocation(project: { id: string; path: string; remote?: unknown }, record: ExecutionRecord): Promise<{ location: SquadLaunchLocation; path: string; branch?: string }> {
  const path = record.squadWorktree?.path ?? (project.remote ? project.path : await realpath(project.path));
  const status = record.squadWorktree || project.remote ? undefined : await getGitStatus(path);
  const branch = record.squadWorktree?.branch ?? (status?.detached ? undefined : status?.branch ?? undefined);
  if (record.squadWorktree && !branch) throw new Error('launched execution branch unavailable');
  const location: SquadLaunchLocation = record.squadWorktree
    ? record.squadWorktree.ownership === 'user'
      ? record.squadWorktree.targetKind === 'project-root' ? { kind: 'project-root', projectId: project.id } : { kind: 'worktree', projectId: project.id, branch: branch!, ownership: 'user' }
      : { kind: 'new-worktree', projectId: project.id, baseBranch: record.squadWorktree.baseBranch!, isolationSource: record.resolvedLaunch.worktree.source }
    : { kind: 'project-root', projectId: project.id };
  return { location, path, ...(branch ? { branch } : {}) };
}

const squadProposalServiceDeps: SquadProposalServiceDeps = {
  resolveLaunchPreview: resolveSquadLaunchPreview,
  store: squadProposalStore,
  staging: squadAttachmentStaging,
  enabled: teamExecutionEnabled,
  designDocs: (method, args) => runtimeSupervisor ? runtimeSupervisor.callPluginRpc('design-docs', method, args) : Promise.reject(new Error('plugin host is unavailable')),
  lookupProposer,
  projects: { get: (id) => store.listProjects().find((project) => project.id === id) },
  teams: { get: (id) => teams.list().find((team) => team.id === id) },
  personas: { get: (id) => personas.list().find((persona) => persona.id === id) },
  teamHostProblem: (project) => teamHostProblem(project as Project, localHostId()),
  resolveTransport: (team, project, callerTransport) => {
    const r = resolveTeamTransport({ team, config: store.getConfig(), project, callerTransport, source: 'agent' });
    return r.ok ? toPinned(r)! : { refusal: r.refusal };
  },
  expandTeamSlots,
  resolveSquadPlan: (planSource, texts) => resolveSquadPlan(planSource, texts),
  canonicalPlanText: (workUnits, options) => renderCanonicalPlan(workUnits as PortablePlanWorkUnitInput[], options),
  planFindings: (projectId, teamId, plan) => judgePlanFindings(projectId, teamId, plan),
  fs: { realpath, lstat, open: (path, flags) => openFile(path, flags) },
  sourceBases: () => squadSourceBases(),
  inbox: { appendOnce: (input) => inboxStore.appendOnce(input) },
  actions: {
    bind: (entry, action) => inboxActionRegistry.bind(entry, action),
    markUnavailable: (kind, ref, message) => inboxActionRegistry.markUnavailable(kind, ref, message)
  },
  issueSources: (windowId, projectId, paths, policy) => executionSources.issue({ windowId: windowId as number, projectId, paths, policy }),
  now: () => Date.now(),
  newId: () => randomUUID(),
  findLaunchedExecution: findExecutionForProposal,
  logError: (context, error) => logMainError(context, error),
  launchNow: {
    launchApproval: resolveTeamLaunchApproval,
    // Counts every owned non-terminal run, however it was started, not only runs started through squad_launch.
    activeOwnedRuns: (sessionId, projectId) => executionStore.countActiveOwned(sessionId, projectId),
    executionState: async (executionId) => (await executionStore.get(executionId))?.state,
    launch: async ({ team, project, goal, coordinationMode, title, summary, completionInboxNotice, sourcePaths, attachments, launchOptions, launchPreview }, ctx) => {
      const sourceBases = squadSourceBases();
      const current = await resolveSquadLaunchPreview({ teamId: team.id, projectId: project.id, planning: coordinationMode === 'structured' ? 'provided' : 'infer', goal, sourcePaths, attachments: attachments ?? [], launchOptions: launchOptions ?? {} });
      if (launchPreview && current.fingerprint !== launchPreview.fingerprint) return { ok: false, code: 'LAUNCH_CHANGED', message: 'Launch settings or target changed. Prepare the launch again.' };
      const result = await launchSquad(squadNowLaunchDeps, {
        teamId: team.id, project, slots: expandTeamSlots(team), goal, coordinationMode, title, summary, completionInboxNotice,
        launchOptions,
        launchPreview,
        sourceCapabilityIds: [], sourcePaths, ...(attachments?.length ? { attachments } : {}),
        goalSources: project.remote ? [] : await goalExecutionSourcePaths(goal, project.path, sourceBases.home, sourceBases)
      }, ctx);
      if (!result.ok) return result;
      const record = await executionStore.getInProject(project.id, result.value.executionId);
      if (!record) throw new Error('launched execution receipt unavailable');
      return { ...result, value: { ...result.value, ...await describeExecutionLocation(project, record) } };
    }
  },
  // Lazy: the notifier is created after this service.
  sendToProposer: (proposer, projectId, text) => squadProposalNotifier.sendToConversation({ kind: proposer.kind, id: proposer.id }, projectId, text)
};
export const squadProposalService = createSquadProposalService(squadProposalServiceDeps);
// squad_plan_check's route carries no session id: the MCP tool has already
// proven the caller live (fail closed), so this view skips the second lookup.
const squadPlanCheckService = createSquadProposalService({
  ...squadProposalServiceDeps,
  lookupProposer: async () => ({ kind: 'pty' as const, id: 'mcp-route', squadMember: false }),
  // Advisory tier fit against the Squad's roster; planless runs keep their roster untouched.
  planFindings: (projectId, teamId, plan) => judgePlanFindings(projectId, teamId, plan),
  planTierFit: async (projectId, teamId, workUnits) => {
    try {
      const team = teams.list().find((candidate) => candidate.id === teamId);
      if (!team) return [];
      const models = await resolveTeamModelSnapshots(projectId, { teamId, slots: expandTeamSlots(team).map(() => ({ initialTask: '' })) });
      return summarizePlanTierFit(workUnits as ExecutionWorkUnitInput[], models.map((model) => ({ ...model, personaId: model.personaId ?? '' }))).findings;
    } catch (err) {
      // Advisory only: a provider or catalog lookup failure must not reject squad_plan_check.
      logMainError(`squad_plan_check tierFit (team ${teamId})`, err);
      return [];
    }
  }
});

export const squadProposalNotifier = createSquadProposalNotifier({
  hasActiveFollowUp: squadWorktreeHasActiveFollowUp,
  getRecord: (executionId) => executionStore.get(executionId),
  markReported: (executionId, attempt) => executionStore.markReported(executionId, attempt),
  listUnreported: () => executionStore.listUnreportedExecutions(),
  markBlockerReported: (executionId, blockerId) => executionStore.markBlockerReported(executionId, blockerId),
  listUnreportedBlockers: () => executionStore.listUnreportedBlockers(),
  reply: (sessionId, text) => ptys.reply(sessionId, text),
  ptyLive: (id) => { const session = ptys.getSession(id); return !!session && session.status !== 'exited'; },
  ptyState: (id) => agentStatus.get(id),
  lastInputAt: (id) => ptys.getSession(id)?.lastKeyInputAt,
  draftPending: (id) => ptys.getSession(id)?.draftPending === true,
  deliverableWhenWaiting: (id) => sessionRestsInWaiting(ptys.getSession(id)),
  threadLive: isConversationThreadLive,
  queueThreadTurn: queueThreadTurnForProposal,
  // appendOnce: a replayed report must not re-surface the result entry as a new occurrence.
  appendInbox: (input) => inboxStore.appendOnce(input),
  pathExists: existsSync,
  now: () => Date.now(),
  setTimer: (fn, ms) => { const handle = setTimeout(fn, ms); handle.unref?.(); return handle; },
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  log: (message, error) => logMainError(message, error)
});
inboxActionRegistry.register(SQUAD_LAUNCH_PROPOSAL_ACTION, squadProposalService.handleAction);

/**
 * Worktree lifecycle first, then the report-back, so the report never nests inside the
 * lifecycle lock and can name what actually happened to the worktree. The report is not
 * awaited: delivery (thread liveness, queued turns) must never hold up the engine's
 * terminal path. The notifier never throws.
 */
/** A finished, stopped, failed or dismissed run keeps no spawner for seats that never started. */
async function releaseDeferredSeatsOf(record: { callerPrincipalId: string; teamLaunchRequestId: string }): Promise<void> {
  const lifecycle = await teamLifecycle.findRequest(record.callerPrincipalId, record.teamLaunchRequestId).catch((error) => {
    logMainError(`could not look up the lifecycle record of ${record.teamLaunchRequestId} to release its on-demand seats`, error);
    return undefined;
  });
  if (lifecycle) releaseRunSeats(lifecycle.id);
}

type SquadTerminalRecord = Parameters<typeof squadWorktreeRuntime.handleSquadWorktreeTerminal>[0];

// A handler that returns without applying its effects (team teardown still settling) is re-run on a
// backoff against the current record, so the run is reported once the effects land (#1196).
const squadTerminalRetrier = createSquadWorktreeTerminalRetrier<SquadTerminalRecord>({
  get: async (id) => (await executionStore.get(id)) as SquadTerminalRecord | undefined,
  run: (record) => runSquadTerminalWithReport(record),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: clearTimeout,
  onError: logMainError,
});

export async function handleSquadTerminalWithReport(record: SquadTerminalRecord): Promise<SquadWorktreeTerminalOutcome | undefined> {
  const outcome = await runSquadTerminalWithReport(record);
  if (outcome === undefined) squadTerminalRetrier.schedule(record);
  return outcome;
}

async function runSquadTerminalWithReport(record: SquadTerminalRecord): Promise<SquadWorktreeTerminalOutcome | undefined> {
  let worktree: SquadWorktreeTerminalOutcome | undefined;
  let failed = false;
  try {
    worktree = await squadWorktreeRuntime.handleSquadWorktreeTerminal(record);
    return worktree;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    // A handler that threw applied nothing and the checkout is still there: report it as kept
    // instead of leaving the report waiting for effects that will not be applied.
    const outcome = worktree ?? (failed && record.squadWorktree ? 'kept' as const : undefined);
    void squadProposalNotifier.onTerminal(record, outcome ? { worktree: outcome } : undefined);
    // A run that just became final (e.g. stopped on an unresolved blocker) drops a plan file kept for a retry.
    void retirePlanHandoff(record.projectId, record.id);
  }
}

export function canInferPlanForTeam(team: { orchestratorPersonaId?: string; transport?: SquadTransport | 'CALLER' }): boolean {
  const orchestrator = team.orchestratorPersonaId
    ? personas.list().find((persona) => persona.id === team.orchestratorPersonaId)
    : undefined;
  const resolved = resolveTeamTransport({ team: team as Team, config: store.getConfig(), project: undefined, source: 'agent' });
  return !!orchestrator && canAuthorAndRegisterPlan(orchestrator, { transport: planAuthoringTransportOf(resolved.ok ? resolved.transport : 'CLI') });
}

/** `list_teams` MCP output: the summary plus whether the orchestrator can write a plan. */
export function listTeamSummariesForMcp() {
  const personaById = new Map(personas.list().map((persona) => [persona.id, persona]));
  return teams.list().map((team) => ({ ...toTeamSummary(team, (id) => personaById.get(id)), canInferPlan: canInferPlanForTeam(team) }));
}

/**
 * Judges a checked plan against a Squad's roster in the one finding shape (squad_plan_check and the composer card).
 * Advisory display: launch re-runs the hard checks in main. Without a Squad only the parser's findings are returned.
 */
export async function judgePlanFindings(
  projectId: string,
  teamId: string | undefined,
  plan: { workUnits: readonly unknown[]; findings?: readonly { severity: 'blocking' | 'warning' | 'repair'; requirement: SquadPlanFinding['requirement']; stepId?: string; message: string }[]; declaredSquad?: string }
): Promise<{ findings: SquadPlanFinding[]; bindings: SquadPlanBinding[] }> {
  const team = teamId ? teams.list().find((candidate) => candidate.id === teamId) : undefined;
  const units = plan.workUnits as ExecutionWorkUnitInput[];
  const titles = new Map(units.map((unit) => [unit.id, unit.title] as const));
  const named = <T extends { stepId?: string }>(row: T): T & { stepTitle?: string } => {
    const title = row.stepId ? titles.get(row.stepId) : undefined;
    return title ? { ...row, stepTitle: title } : row;
  };
  if (!team) return { findings: buildPlanFindings({ units, slotRoutes: [], parserFindings: plan.findings, declaredSquad: plan.declaredSquad }).map(named), bindings: [] };
  const slots = expandTeamSlots(team);
  const models = await resolveTeamModelSnapshots(projectId, { teamId: team.id, slots: slots.map(() => ({ initialTask: '' })) });
  const slotRoutes = models.map((model) => ({ ...model, personaId: model.personaId ?? '' }));
  const workerIds = slotRoutes.filter((slot) => !isOrchestratorSlotId(slot.slotId)).map((slot) => slot.slotId);
  const gate = resolveRoutingEnforcement(team, globalRoutingEnforcement(), slotRoutes, workerIds);
  const findings = buildPlanFindings({
    units, slotRoutes, parserFindings: plan.findings, declaredSquad: plan.declaredSquad,
    launchSquad: { id: team.id, name: team.name }, degradedSlots: gate.degradedSlots
  });
  const counts = hardFindingCounts(findings);
  if (Object.keys(counts).length) logMainInfo('plan findings', `Squad ${team.id} blocking findings by requirement ${JSON.stringify(counts)}`);
  return { findings: findings.map(named), bindings: planBindings(units, slotRoutes, new Set(gate.degradedSlots.map((slot) => slot.slotId))).map(named) };
}

/** MCP deps for squad_propose / squad_plan_check; empty while Team jobs are off. */
export function squadProposalMcpDeps() {
  if (!teamExecutionEnabled()) return {};
  return {
    proposeSquad: (route: { projectId: string; sessionId: string }, input: SquadProposalInput) => squadProposalService.propose(route, input),
    launchSquadNow: (route: { projectId: string; sessionId: string }, input: SquadProposalInput) => squadProposalService.launchSquadNow(route, input),
    checkSquadPlan: (route: { projectId: string }, input: { path?: string; text?: string; teamId?: string }) => squadPlanCheckService.checkPlan({ ...route, sessionId: '' }, input)
  };
}

const authorizedCheckCwds = new Map<string, number>();
const namedCheckRunner = createNamedCheckRunner({
  store: localNamedCheckSettings,
  resolveCwd: async (projectId, cwd) => {
    const project = store.listProjects().find(candidate => candidate.id === projectId);
    if (!project || project.remote || project.quickAgent) throw new Error('named check project unavailable');
    const canonical = await realpath(cwd);
    if (canonical !== await realpath(project.path) && !authorizedCheckCwds.has(`${projectId}\0${canonical}`)) throw new Error('named check cwd is not authorized');
    return canonical;
  }
});

export async function resolveSquadNamedChecks(projectId: string, references: readonly string[], platform: NodeJS.Platform = process.platform) {
  registeredCheckScope({ kind: 'project', projectId });
  if (references.length && platform === 'win32') throw new SquadPreviewAdmissionError('Named checks are unsupported on Windows. Remove checks before launching.');
  const [global, project] = await Promise.all([namedChecksSettings.get({ kind: 'global' }), namedChecksSettings.get({ kind: 'project', projectId })]);
  return [...new Set(references)].map(reference => {
    if (!/^check:[A-Za-z_][A-Za-z0-9_-]{0,99}$/.test(reference)) throw new Error('Invalid check reference');
    const name = reference.slice(6);
    const check = project.find(check => check.name === name) ?? global.find(check => check.name === name);
    if (!check) throw new SquadPreviewAdmissionError(`Unknown check: ${name}`);
    return { reference, name, command: check.command };
  });
}

export async function runSquadNamedCheck(record: ExecutionRecord, reference: string, signal?: AbortSignal) {
  const check = record.resolvedChecks?.find(check => check.reference === reference);
  if (!check) throw new Error('named check is not frozen in execution');
  const project = store.listProjects().find(project => project.id === record.projectId);
  if (!project || project.remote || project.quickAgent) throw new Error('named check project unavailable');
  let cwd = await realpath(project.path);
  if (record.squadWorktree) {
    cwd = await realpath(record.squadWorktree.path);
    if (cwd !== record.squadWorktree.path) throw new Error('named check worktree changed');
    if (record.squadWorktree.ownership === 'user') await squadWorktreeRuntime.revalidateUserTarget(record);
    else {
      if (!isWithinSquadWorktreeBase(cwd, await realpath(project.path))) throw new Error('named check worktree is not authorized');
      if ((await getGitStatus(cwd))?.branch !== record.squadWorktree.branch) throw new Error('named check worktree branch changed');
    }
  }
  const key = `${project.id}\0${cwd}`;
  authorizedCheckCwds.set(key, (authorizedCheckCwds.get(key) ?? 0) + 1);
  try { return await namedCheckRunner.runResolved({ projectId: project.id, check: { name: check.name, command: check.command }, cwd, signal }); }
  finally {
    const remaining = authorizedCheckCwds.get(key)! - 1;
    if (remaining) authorizedCheckCwds.set(key, remaining); else authorizedCheckCwds.delete(key);
  }
}

export async function disposeSquadNamedChecks(): Promise<void> {
  await namedCheckRunner.dispose();
}

const teamRoutingFor = (teamId: string) => teams.list().find((candidate) => candidate.id === teamId);
const globalRoutingEnforcement = () => store.getConfig().teamRoutingEnforcementEnabled === true;

const squadExecutionService = new SquadExecutionService({
  personaName: (personaId) => personas.list().find((persona) => persona.id === personaId)?.name,
  noTurnWarnWindowMs: testNoTurnWarnWindowMs,
  // 0 in config disables the reminder even under a test override; otherwise the build-gated override wins.
  blockerReminderMs: () => {
    const configured = store.getConfig().executionBlockerReminderMs;
    return configured === 0 ? 0 : testVisibilityWindowMs('BLOCKER') ?? configured;
  },
  idleNoticeWindowMs: () => testVisibilityWindowMs('IDLE'),
  heartbeatWarnWindowMs: () => testVisibilityWindowMs('HEARTBEAT'),
  resolveLaunchOptions: resolveSquadLaunchOptions,
  resolveNamedChecks: resolveSquadNamedChecks,
  runNamedCheck: runSquadNamedCheck,
  listNamedCheckNames: async projectId => {
    const [global, project] = await Promise.all([namedChecksSettings.get({ kind: 'global' }), namedChecksSettings.get({ kind: 'project', projectId })]);
    return [...new Set([...global, ...project].map(check => check.name))].sort();
  },
  store: executionStore,
  artifacts: executionArtifacts,
  sources: executionSources,
  inbox: inboxStore,
  triggerDeliveryDrain: (sessionId) => executionDeliveryDrain.forceCheck(sessionId),
  logError: (message, error) => logMainError(message, error),
  authorizeTeamLaunch: authorizeTeamLaunchForCaller,
  launchTeam,
  getTeamLaunch: async (callerPrincipalId, launchRequestId) => {
    const result = await getTeamLaunch(callerPrincipalId, launchRequestId);
    if (!result.ok) return undefined;
    const launch = result.value as TeamLifecycleRecord;
    const original = launch.launchResult?.orchestratorSessionId;
    const lost = original && launch.workers.find(seat => seat.sessionId === original && seat.process === 'exited');
    if (!lost || launch.state !== 'active') return launch;
    // Route future wakes to the bound monitor. Keep the lifecycle store's
    // original seat and authorization immutable for audit and teardown.
    for (const session of ptys.list(lost.projectId)) {
      if (session.cohort?.slotId !== 'orchestrator:recovery' || !session.cohort.executionId) continue;
      const run = await executionStore.getInProject(lost.projectId, session.cohort.executionId);
      if (!run || !boundRecoveryMonitor(run, launch, session)) continue;
      return { ...launch, launchResult: { ...launch.launchResult, orchestratorSessionId: session.id },
        workers: launch.workers.map(seat => seat !== lost ? seat : {
          slotId: seat.slotId, projectId: lost.projectId, sessionId: session.id, process: 'running', transport: 'CLI'
        }) };
    }
    return launch;
  },
  cancelTeamLaunch: async (callerPrincipalId, launchRequestId, opts) => cancelTeamLaunch(callerPrincipalId, launchRequestId, opts),
  revokeTeamAuthorizations: (authorizationIds) => {
    for (const id of authorizationIds) launchAuthorization.revoke(id);
  },
   replyToSession: replyToSquadMember,
   decideWorkerCommand: async (execution, coordinatorId, slotId, reviewId, decision) => {
     const record = await teamLifecycle.findRequest(execution.callerPrincipalId, execution.teamLaunchRequestId);
     if (record?.workers.find(seat => seat.slotId === slotId)?.transport !== 'MODERN') {
       return cliCommandReviews.decide(execution.id, coordinatorId, slotId, reviewId, decision);
     }
     const target = record && commandReviewTarget(record, execution, slotId);
     if (!target || target.coordinatorId !== coordinatorId || target.status.offeredTo !== target.key
       || target.key !== reviewId) return false;
     return squadRuntime().decideSquadCommand({ bindingId: target.workerId, generation: target.generation,
       projectId: execution.projectId, executionId: execution.id, reviewId: target.review.reviewId, decision });
   },
   canSteerCoordinator: sessionId => {
     const status = modernMemberStatus.get(sessionId);
     return !!status?.live && status.status === 'active' && !status.hasPendingInteraction;
   },
   // A PTY coordinator's agent-status edges feed observeCoordinatorState below.
   confirmsWakeConsumption: (sessionId) => !!ptys.getSession(sessionId),
    deliverToWorker: async (sessionId, text) => ptys.getSession(sessionId)
      ? workerInjector.deliver(sessionId, text) : (await replyToSquadMemberForDrain(sessionId, text, undefined, false)) !== false,
   spawnDeferredWorker: (recordId, slotId) => deferredSeats.spawn(recordId, slotId),
   respawnWorker: (recordId, slotId) => workerRespawner.respawn(recordId, slotId),
   // Owner `execution_slot_restart`: the card Restart path (same fences, no respawn budget); the engine rate-limits it.
   restartWorker: (recordId, slotId) => restartSquadWorkerForOwner({
     getSession: (id) => ptys.getSession(id),
     listLifecycleRecords: () => teamLifecycle.list(),
     launchIsClosing: (id) => teamLifecycle.launchIsClosing(id),
     getExecution: async (projectId, executionId) => {
       const found = await executionStore.getInProject(projectId, executionId);
       return found && { state: found.state, callerPrincipalId: found.callerPrincipalId, teamLaunchRequestId: found.teamLaunchRequestId };
     },
     isTerminalExecutionState: (state) => isTerminalExecutionState(state as ExecutionRecord['state']),
     respawnExited: async (id, slot) => {
       const result = await workerRespawner.respawn(id, slot);
       return result.ok ? { ok: true as const } : { ok: false as const, message: result.message };
     },
     restart: (id, opts) => squadWorkerRestarter.restart(id, opts),
     getWorker: async (id, slot) => (await teamLifecycle.get(id))?.workers.find((worker) => worker.slotId === slot),
     respawnSeat: async (id, slot) => {
       const result = await workerRespawner.respawn(id, slot);
       return result.ok ? result : { ok: false as const, message: result.message };
     }
   }, recordId, slotId),
   recycleSeat: (recordId, slotId) => seatRecycler.recycle(recordId, slotId),
   recordUnitDelivered: seatLifecycle.recordDelivered,
   // Keeps a worker parked on an open blocker out of the idle thread-session sweep (self-expiring timestamp).
   retainParkedWorker: async (record, sessionId, retainUntilMs) => {
     const member = await teamLifecycle.findModernWorkerBinding(sessionId, record.projectId);
     // CLI/PTY workers are not swept, so only a bound Modern member needs (or accepts) a hold.
     if (!member || member.worker.modernContext?.executionId !== record.id) return;
     const applied = await squadRuntime().retainSquadMember({ bindingId: sessionId, generation: member.generation, projectId: record.projectId, retainUntilMs: retainUntilMs ?? 0 });
     // A host that is offline or never acknowledged must surface, so ParkedWorkerHolds logs and retries the slot.
     if (!applied) throw new Error(`host did not confirm the worker hold for ${sessionId}`);
   },
   queuedForSession: (sessionId) => workerInjector.pendingCount(sessionId),
   deliverAssignment: async (sessionId, text, correlation) => {
     const execution = await executionStore.get(correlation.executionId);
     if (!execution) return { state: 'rejected' };
     const member = await teamLifecycle.findModernWorkerBinding(sessionId, execution.projectId);
     if (!member) {
       // No ACP -> PTY fallback. Only an actual CLI session uses the legacy injector.
       return { state: ptys.getSession(sessionId) && workerInjector.deliver(sessionId, text) ? 'accepted' : 'rejected' };
     }
     if (member.worker.modernContext?.executionId !== correlation.executionId) return { state: 'rejected' };
     return squadRuntime().deliverSquadMember({ bindingId: sessionId, generation: member.generation,
       projectId: execution.projectId, assignmentId: correlation.assignmentId, idempotencyKey: correlation.idempotencyKey, message: text });
   },
   onWorkSettled: async correlation => {
     const execution = await executionStore.get(correlation.executionId);
     if (!execution) return;
     const member = await teamLifecycle.findModernWorkerBinding(correlation.workerSessionId, execution.projectId);
     if (!member || member.worker.modernContext?.executionId !== execution.id) return;
     const receipt = await squadRuntime().completeSquadMemberDelivery({ bindingId: correlation.workerSessionId, generation: member.generation,
       projectId: execution.projectId, assignmentId: correlation.assignmentId, idempotencyKey: correlation.idempotencyKey });
     if (receipt.state !== 'completed') throw new Error('Modern assignment completion receipt rejected');
     const binding = { bindingId: correlation.workerSessionId, generation: member.generation, projectId: execution.projectId };
     return { isTurnActive: async () => {
       const status = await squadRuntime().getSquadMemberStatus(binding);
       return status.live && status.status === 'active';
     } };
   },
  resumeGrants: executionResumeGrants,
  hasLivePredecessor: (projectId, ownerPrincipalIds) => {
    const owners = new Set(ownerPrincipalIds);
    return ptys.list(projectId).some((session) => session.status !== 'exited' && owners.has(session.id));
  },
  isRegisteredProject: (projectId) => store.listProjects().some((project) => project.id === projectId),
  withExecutionLifecycleLock: withSquadWorktreeLifecycleLock,
  mayResumeRetainedWorktree: (executionId) => !squadWorktreeHasActiveFollowUp(executionId),
  resolveReviewedSquadWorktreeBase: async (projectId, request) => {
    const preview = pendingSquadPreview(request.launchRequestId);
    if (!preview || preview.location.kind !== 'new-worktree') return undefined;
    const project = store.listProjects().find(candidate => candidate.id === projectId);
    if (!project || project.remote || project.quickAgent || !preview.head) throw new Error('Reviewed worktree base unavailable');
    return { path: await realpath(project.path), branch: preview.location.baseBranch, head: preview.head };
  },
  prepareSquadWorktree: async (record, request) => {
    const preview = pendingSquadPreview(record.teamLaunchRequestId);
    const project = store.listProjects().find(project => project.id === record.projectId);
    if (preview && !project) throw new Error('TARGET_UNAVAILABLE');
    if (preview && project && (await resolveSquadLaunchLocation(project, preview.launchOptions, record.resolvedLaunch)).fingerprint !== preview.fingerprint) throw new Error('Launch target changed before preparation');
    const reviewedBase = record.squadWorktree
      ? undefined
      : record.reviewedSquadWorktreeBase ?? (preview?.location.kind === 'new-worktree'
        ? { path: await realpath(project!.path), branch: preview.location.baseBranch, head: preview.head ?? '' }
        : undefined);
    if (reviewedBase && !reviewedBase.head) throw new Error('Reviewed worktree base HEAD unavailable');
    const prepared = await squadWorktreeRuntime.prepareSquadWorktree(record, request, reviewedBase);
    if (preview && preview.location.kind === 'new-worktree' && !prepared.squadWorktree) throw new Error('Reviewed worktree was not created');
    if (preview && preview.location.kind !== 'new-worktree') {
      const project = store.listProjects().find(project => project.id === record.projectId);
      if (!project) throw new Error('TARGET_UNAVAILABLE');
      if (project.remote) {
        if (prepared.squadWorktree || project.path !== preview.path) throw new Error('Launch target changed after claim');
        return prepared;
      }
      const path = prepared.squadWorktree?.path ?? await realpath(project.path);
      const status = await getGitStatus(path);
      const actualBranch = status?.detached
        ? undefined
        : prepared.squadWorktree?.branch ?? status?.branch ?? undefined;
      const head = (await listWorktrees(path)).find(entry => entry.path === path)?.head ?? undefined;
      if (path !== preview.path || actualBranch !== preview.branch || head !== preview.head) throw new Error('Launch target changed after claim');
    }
    return prepared;
  },
  onTerminal: async (record) => {
    await releaseDeferredSeatsOf(record);
    await handleSquadTerminalWithReport(record);
  },
  onHumanBlocker: (record, blocker) => squadProposalNotifier.onHumanBlocker(record, blocker),
  onRunWarning: (record, warning) => squadProposalNotifier.onRunWarning(record, warning),
  clearResumeToken: (projectId, executionId) => executionResumeTokens.clear(projectId, executionId),
  cacheResumeToken: (projectId, executionId, token, expiresAt) => executionResumeTokens.set({ projectId, executionId, token, expiresAt }),
  preflightWorkflow: (teamId, workflow) => {
    const team = teams.list().find((candidate) => candidate.id === teamId);
    return team ? preflightWorkflowProfile(workflow, team, personas.list()) : { ok: false, code: 'INVALID_WORKFLOW_PROFILE', message: 'workflow profile Team is unavailable' };
  }
  , resolveExactNativeRecoverySnapshots: desktopNativeRecovery.compatibleSnapshots
  , resolveExactNativeRecoveryTotalSlots: desktopNativeRecovery.totalSlots
  , resolveTeamModelSnapshots
  // E2E-ONLY transient dispatch fault: forces the FIRST assignment batch per
  // execution to release undelivered, reproducing the 0-CLAIMED wedge so the
  // periodic redispatchStalled() recovery sweep is proven end-to-end. Honored
  // ONLY under an E2E temp HOME (ZCC_E2E_HOME) with the opt-in env set;
  // undefined (and thus byte-unchanged dispatch) in production.
  , stallFirstDispatch: E2E_LAUNCH && process.env.ZCC_E2E_STALL_FIRST_DISPATCH
    ? (() => {
        const stalled = new Set<string>();
        return (executionId: string) => {
          if (stalled.has(executionId)) return false;
          stalled.add(executionId);
          return true;
        };
      })()
    : undefined
  // One gate (team-routing-enforcement.ts). A run launched with a recorded `routingPolicy` reads that record, never the live Squad;
  // only a run from before the policy existed re-derives it, with the old all-levels-known rule.
  , resolveRoutingPolicy: (_projectId, request, resolvedModels) => {
    const team = teamRoutingFor(request.teamId);
    const slotIds = team ? expandTeamSlots(team).map((slot) => slot.slotId) : resolvedModels.map((model) => model.slotId);
    const workerSlotIds = slotIds.filter((slotId) => !isOrchestratorSlotId(slotId));
    return routingPolicyOf(resolveRoutingEnforcement(team, globalRoutingEnforcement(), resolvedModels, workerSlotIds));
  }
  , routingEnforcementEnabled: (record) => {
    const recorded = recordedLevelPolicy(record);
    if (recorded) return recorded.levelEnforced;
    const workerSlotIds = (record.authorizationContext?.slots ?? [])
      .map((slot) => slot.slotId)
      .filter((slotId) => !isOrchestratorSlotId(slotId));
    // Startup dispatch can run before launch authorization records its worker
    // roster. Do not freeze advisory routing before route facts exist.
    if (workerSlotIds.length === 0) return false;
    const gate = resolveRoutingEnforcement(teamRoutingFor(record.teamId), globalRoutingEnforcement(), record.resolvedModels, workerSlotIds);
    return gate.levelEnforced && gate.degradedSlots.length === 0;
  }
  , routingEnforcementRequested: (record) => {
    const recorded = recordedLevelPolicy(record);
    if (recorded) return recorded.requested;
    return resolveRoutingEnforcement(teamRoutingFor(record.teamId), globalRoutingEnforcement(), [], []).requested;
  }
  , claimRecoveryObserveEnabled: () => store.getConfig().executionClaimRecoveryObserveEnabled === true
  , claimRecoveryEnforceEnabled: () => store.getConfig().executionClaimRecoveryEnforceEnabled === true
  , planStartupGraceMs: () => store.getConfig().executionPlanStartupGraceMs ?? 0
  , unitCheckpointsEnabled: () => store.getConfig().squadUnitCheckpointsEnabled !== false
  , isPlanCorrectionOpen: (executionId) => planCorrection.isPending(executionId)
   , getAgentState: (sessionId) => modernMemberStatus.has(sessionId)
     ? modernMemberStatus.get(sessionId)?.status === 'idle' ? 'idle' : 'working' : agentStatus.get(sessionId)
   , getWorkerLiveness: (sessionId) => modernMemberStatus.has(sessionId)
     ? modernMemberStatus.get(sessionId)?.live ? 'alive' : 'unknown' : workerLivenessCache.get(sessionId)
  // Reap a proven-dead worker's surviving outer shell/tmux wrapper. closeExpected
  // marks a clean exit, is idempotent (no-op if already gone), and for a
  // tmux-backed remote runs killRemoteTmux — the ONLY thing that kills the
  // dead-agent zombie (the captured-PID reap targets the exited inner agent's
  // pid, not the wrapper's). Fire-and-forget; the pty layer owns the teardown.
  , closeWorkerSession: (sessionId) => { ptys.closeExpected(sessionId); }
  , waitForWorkerSessionExit: (sessionId, timeoutMs) => waitForSessionExit(ptys, (id) => ptys.getSession(id) !== undefined, sessionId, timeoutMs)
  , routeFitObserveEnabled: () => store.getConfig().executionRouteFitObserveEnabled === true
  , readSessionStats: async (sessionId, options) => {
    const session = ptys.getSession(sessionId);
    if (session) return readLiveSessionStats(session, options);
    const retained = exitedSessionStats.get(sessionId);
    return retained?.pending ? retained.pending : retained?.stats ?? null;
  }
  , admissionInput: async (projectId, request) => {
    const project = store.listProjects().find((candidate) => candidate.id === projectId);
    const team = teams.list().find((candidate) => candidate.id === request.teamId);
    const config = store.getConfig();
    // Read-only: admission must not pin before the caller is known.
    const admissionTransport = team && project
      ? (transportPins.get(request.launchRequestId)?.transport
        ?? (() => { const r = resolveTeamTransport({ team, config, project, source: 'agent' }); return r.ok ? r.transport : 'CLI'; })())
      : undefined;
    const projectSettings = project ? await getAuthoritativeProjectSettings(projectId) : undefined;
    const personaSnapshot = personas.list();
    const personaIds = [...new Set([...(team?.slots.map((slot) => slot.personaId) ?? []), ...(team?.orchestratorPersonaId ? [team.orchestratorPersonaId] : [])])].sort();
    const slotPersonas = personaIds.map((id) => personaSnapshot.find((persona) => persona.id === id)).filter((persona): persona is Persona => !!persona);
    const profileForAdmission = (persona: Persona): LaunchProfileId => {
      if (!project) return 'claude';
      return resolvedTeamProfile(project, personaSnapshot, persona, admissionTransport);
    };
    const profiles = slotPersonas.map(profileForAdmission);
    const providers = new Map<string, ReturnType<typeof providerFor>>(profiles.map((profile) => {
      const provider = providerFor(profile);
      return [provider.adapter.descriptor.id, provider] as const;
    }));
    const requiredProviders = [...providers.keys()].sort();
    // One live listing per harness for the whole admission, however many slots share it.
    const liveView = memoizedLiveScopedProviderFor();
    const installedVersionOf = memoizeInstalledVersion((adapterId) => installedHarnessVersion(config, adapterId));
    const resolveThreadModel = threadSlotModels(projectId, request.resolvedModels);
    const requiredModels = (await Promise.all(slotPersonas.map(async (persona) => {
      const profile = profileForAdmission(persona);
      const resolutionInput = { config, persona, projectSettings, profile, extraArgs: [], scope: project ? launchExecutionScope(project, {}, config) : 'local' as const };
      const engine = engineModelSources(providerFor(profile), installedVersionOf, { cwd: project?.path ?? process.cwd(), config }, project);
      const { model, provider } = admissionTransport === 'MODERN'
        ? await resolveThreadModel(providerFor(profile), resolutionInput, undefined, engine)
        : await resolveSlotModel(providerFor(profile), resolutionInput, { cwd: project?.path ?? process.cwd(), config }, liveView, engine);
      const role = resolveRoleTarget(provider, resolutionInput);
      return model.targetId && !(role.targetId && provider.nativeRolePinsModel)
        ? [{ id: model.targetId, provider: provider.adapter.descriptor.id }]
        : [];
    }))).flat().sort((a, b) => `${a.provider}\0${a.id}`.localeCompare(`${b.provider}\0${b.id}`));
    const { requiredSkills, requiredMcpServers, inventoryMcpServers } = teamAdmissionRequirements(slotPersonas, request.workUnits);
    const inventory = await collectTeamAdmissionInventory({ requiredSkills, requiredMcpServers: inventoryMcpServers, requiredModels, requiredProviders }, {
      listSkills: () => project ? listSkills({ projectPath: project.path, projectId }) : Promise.resolve([]),
      listMcpServers: () => project ? listMcpServers(project.path) : Promise.resolve([]),
      providerHealth: async (ids) => {
        const verify = await verifyHarnesses(config);
        return ids.map((id) => {
          const provider = providers.get(id);
          if (provider?.adapter.descriptor.id === 'shell') return { id, status: 'available' as const };
          const found = verify.find((item) => item.family === id);
          return { id, status: !found ? 'unknown' as const : found.enabled && found.installed ? 'available' as const : 'unavailable' as const };
        });
      },
      modelHealth: async (models) => {
        if (models.length === 0) return [];
        // ACP validates selected models against its own catalog before provider start.
        // CLI model inventories cannot attest ACP model IDs.
        if (admissionTransport === 'MODERN') {
          const checked = await squadRuntime().preflightSquadRuntime({ projectId,
            ...(project?.hostId ? { hostId: project.hostId } : {}),
            providerIds: [...new Set(models.map(model => canonicalThreadProviderId(model.provider)))],
            selections: models.map(({ id, provider }) => ({ providerId: canonicalThreadProviderId(provider), model: id })) });
          return models.map(({ id, provider }) => ({ id, provider, status: checked.ready ? 'available' as const : 'unavailable' as const }));
        }
        const requiredProviderIds = new Set(models.map((model) => model.provider));
        const liveByProvider = new Map(await Promise.all([...providers]
          .filter(([id]) => requiredProviderIds.has(id))
          .map(async ([id, provider]) => {
            try {
              return [id, project && provider.discoverModelTargets
                ? await provider.discoverModelTargets({ cwd: project.path, config })
                : undefined] as const;
            } catch (error) {
              logMainError(`Team admission models inventory failed for ${id}`, error);
              return [id, undefined] as const;
            }
          }))) as Map<string, readonly string[] | undefined>;
        return models.map(({ id, provider: providerId }) => {
          const owner = providers.get(providerId);
          if (!owner) return { id, provider: providerId, status: 'unknown' as const };
          if (owner.discoverModelTargets) {
            const live = liveByProvider.get(providerId);
            return { id, provider: providerId, status: live === undefined ? 'unknown' as const : live.includes(id) ? 'available' as const : 'unavailable' as const };
          }
          const listed = owner.adapter.descriptor.targets?.models.some((model) => model.id === id) ?? false;
          return { id, provider: providerId, status: listed || owner.acceptsUnlistedModelTargets ? 'available' as const : 'unavailable' as const };
        });
      },
      onError: (source, error) => logMainError(`Team admission ${source} inventory failed`, error)
    });
    const configuredSlots = team ? expandTeamSlots(team) : [];
    const slotRoutes = (request.resolvedModels ?? []).map((model) => ({
      ...admissionSlotRouteFacts(model, (() => {
        const slot = configuredSlots.find((candidate) => candidate.slotId === model.slotId);
        if (!slot) return undefined;
        const roles = effectiveRoles(slot, personaSnapshot.find((candidate) => candidate.id === slot.personaId));
        return { ...(slot.label !== undefined ? { label: slot.label } : {}), ...(roles !== undefined ? { roles } : {}) };
      })()),
      ...slotSkillAllowlistFact(team, personaSnapshot, model.personaId, model.slotId),
      ...slotMcpAllowlistFact(team, personaSnapshot, model.personaId, model.slotId,
        { provider: model.provider, remoteCli: admissionTransport !== 'MODERN' && !!project?.remote })
    }));
    const workerRoutes = slotRoutes.filter((slot) => !isOrchestratorSlotId(slot.slotId));
    // Advisory mode passes an explicit false so ROUTE_ELIGIBILITY stays non-required;
    // tier-fit findings are warnings and never change `ready`. Degraded slots are surfaced by findings-preflight.
    const gate = resolveRoutingEnforcement(team, config.teamRoutingEnforcementEnabled === true, slotRoutes, workerRoutes.map((slot) => slot.slotId));
    // Per-slot admission: a degraded slot skips only its own level check; role, tag, skill, MCP and anti-affinity stay on.
    const enforceRouting: boolean = gate.levelEnforced;
    return {
      workUnits: request.workUnits,
      requireCompletePlan: isDurableCoordination(request.coordinationMode),
      slotCount: request.slots.length,
      maxSlots: Math.min(request.policy?.maxLaunches ?? 32, 32),
      initialTasks: request.slots.map((slot) => slot.initialTask),
      sourceBytes: request.sourceBundle?.sources.reduce((sum, source) => sum + source.byteSize, 0),
      requiredMcpServers, requiredModels, requiredProviders, inventory, slotRoutes,
      enforceRouting,
      ...(gate.degradedSlots.length ? { levelExemptSlotIds: gate.degradedSlots.map((slot) => slot.slotId) } : {})
    };
  }
  , authorizePlanRegistration: (record, workUnits, submitter) => {
    if (submitter) logPlanTierFit(record.id, workUnits, record.resolvedModels);
    return planCorrection.authorizeRegistration(
    record.id,
    workUnits,
    planCorrectionSubmitter(record, submitter, (projectId) => store.listProjects().find((candidate) => candidate.id === projectId)?.path)
    );
  }
  , now: Date.now
});

const workerApiErrorRecovery = createWorkerApiErrorRecovery({
  getConfig: () => store.getConfig(),
  executionService: squadExecutionService,
  executionStore,
  agentStatus,
  ptys,
  workerInjector,
  restarter: squadWorkerRestarter,
  override: e2eTimingOverrideMs
});

/**
 * Flow B/C file handoff: when a durable coordinator cannot reach the execution
 * MCP bridge in its sandbox, it writes its authored plan to a project-
 * confined `.zana/` file with its native file tool; the host reads that file on
 * coordinator-idle and registers it host-side through the SAME pipeline the
 * pre-launch seed uses. Subscribe-once (Rule 3) — one instance for the app.
 */
// An inferred plan that stays invalid after the hand-off's nudges opens the same
// Inbox plan-correction decision a provided plan gets (no new state or UI).
const { inferredPlanCorrection, hooks: planCorrectionHandoffHooks } = createPlanCorrectionHandoff(planCorrection);
let teamPlanHandoff: TeamPlanHandoff;
teamPlanHandoff = new TeamPlanHandoff({
  isPlanless: async (projectId, executionId) => {
    const record = await executionStore.getInProject(projectId, executionId);
    return (record?.workUnits?.length ?? 0) === 0;
  },
  ...planCorrectionHandoffHooks,
  // One automatic correction round for a coordinator-authored plan the shared Squad check rejects.
  judgeAuthored: (ctx, units) => judgeInferredPlan({
    execution: async (projectId, executionId) => await executionStore.getInProject(projectId, executionId),
    judge: async (projectId, teamId, planUnits) => {
      const team = teams.list().find((candidate) => candidate.id === teamId);
      if (!team) return undefined;
      const personaById = new Map(personas.list().map((persona) => [persona.id, persona]));
      return { findings: (await judgePlanFindings(projectId, teamId, { workUnits: planUnits })).findings, summary: toTeamSummary(team, (id) => personaById.get(id)) };
    }
  }, ctx, units),
  register: async (ctx, units) => {
    const result = await squadExecutionService.registerPlan(
      { role: 'orchestrator', slotId: ctx.slotId, executionId: ctx.executionId, projectId: ctx.projectId, principalId: ctx.sessionId },
      units
    );
    return result.ok ? { ok: true } : { ok: false, message: result.message };
  },
  nudge: (sessionId, text) => ptys.reply(sessionId, text),
  reportStalled: createStallNotice(inboxStore.append.bind(inboxStore), logMainError),
  cleanup: (projectRoot, executionId) => cleanupHandoffFiles(projectRoot, executionId),
  logError: (message, error) => logMainError(message, error),
  logInfo: logMainInfo,
  trace: createPlanTraceSink({
    generation: async (projectId, executionId) => {
      const record = await executionStore.getInProject(projectId, executionId);
      return record ? { attempt: record.attempt, stateVersion: record.stateVersion } : undefined;
    },
    // DIAGNOSTIC: warn level so the read/register/nudge trace lands in desktop.log.
    log: warnLog
  }),
  diagnose: planHandoffDiagnostics(warnLog),
  requireTurnStart: true,
  timedRecheck: { intervalMs: 15_000, windowMs: 270_000 }
});
const apiErrorDispatchCtx: DispatchCtx = createApiErrorDispatchCtx({
  ptys,
  onTurnFailed: (id) => wrapUpClose.onTurnFailed(id),
  logError: logMainError,
  routeStop: (id, s, event) => routeApiErrorStop({ service: apiErrorResume, recovery: workerApiErrorRecovery, enabled: () => workerApiErrorRecoveryEnabled(store.getConfig()), agentStatus, logMainError }, id, s, event)
});
const apiErrorProducerFor = apiErrorProducerLookup({
  ptys,
  producerForProfile: (profile) => providerFor(profile as LaunchProfileId).adapter.status?.apiErrorProducer
});

const squadSessionExit = {
  executionStore,
  handleSquadWorktreeTerminal: handleSquadTerminalWithReport,
  teamPlanHandoff,
  inferredPlanCorrection,
  projects: store,
  cleanupHandoffFiles,
  logError: logMainError
};
const retirePlanHandoff = createPlanHandoffRetirement(squadSessionExit);

export async function reportTeamTask(
  callerPrincipalId: string,
  launchRequestId: string,
  slotId: string,
  outcome: 'complete' | 'failed'
): Promise<Result<unknown>> {
  // Worker routes have no owner principal. Authorize against main's durable
  // session-to-slot binding, never the launch owner's session identity.
  const record = (await teamLifecycle.list()).find((candidate) => candidate.launchRequestId === launchRequestId
    && candidate.workers.some((worker) => worker.sessionId === callerPrincipalId && worker.slotId === slotId));
  if (!record) return { ok: false, code: 'NOT_FOUND', message: 'team launch slot not found for caller' };
  const updated = await teamLifecycle.updateWorker(record.id, slotId, {
    task: outcome === 'complete' ? 'caller-reported-complete' : 'caller-reported-failed'
  });
  return { ok: true, value: updated.record };
}

/**
 * Starts a UI-owned Team job without accepting renderer-provided slot topology,
 * execution principal, or resume capability. The durable execution service owns
 * every lifecycle transition after this boundary.
 */
function teamExecutionEnabled(): boolean {
  const config = store.getConfig();
  return config.teamJobLaunchEnabled !== false || config.composerShowAutonomousTeam !== false;
}

/** Agent-driven `execution.start` names a saved Squad; its saved run limits cap whatever policy the agent asked for. */
function limitedExecutionService() {
  return withSquadLimits(squadExecutionService, (teamId) => teams.list().find((candidate) => candidate.id === teamId)?.limits);
}

const startTriggeredSquad = createTriggeredSquadLauncher({
  projects: store,
  teams,
  personas,
  teamHostProblem: (project) => teamHostProblem(project, localHostId()),
  expandTeamSlots,
  squadExecutionService,
  planCorrectionLaunchBinding
});

export async function startTeamJobFromUi(
  input: Parameters<import('@zana-ai/zcc-desktop-contract').CcApi['teams']['startJob']>[0],
  sourceContext?: { windowId: number }
): Promise<TeamJobLaunchResponse> {
  if (!teamExecutionEnabled()) {
    return { ok: false, code: 'DISABLED', message: 'Team jobs are disabled' };
  }
  if (!input || typeof input !== 'object') {
    return { ok: false, code: 'INVALID', message: 'invalid Team job request' };
  }
  const teamId = typeof input.teamId === 'string' ? input.teamId.trim() : '';
  const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
  const originalGoal = typeof input.goal === 'string' ? input.goal.trim() : '';
  if (input.planText !== undefined && (typeof input.planText !== 'string' || input.planText.length > TEAM_PLAN_TEXT_MAX_CHARS)) {
    return { ok: false, code: 'INVALID', message: `planText must be a string of at most ${TEAM_PLAN_TEXT_MAX_CHARS} characters` };
  }
  const planText = input.planText?.trim() || undefined;
  const coordinationMode = input.coordinationMode ?? 'structured';
  if (coordinationMode !== 'structured' && coordinationMode !== 'freeform') {
    return { ok: false, code: 'INVALID', message: 'invalid Team coordination mode' };
  }
  const originalJobTitle = typeof input.title === 'string' ? input.title.trim() || undefined : undefined;
  const originalSummary = typeof input.summary === 'string' ? input.summary.trim() || undefined : undefined;
  if (!teamId || !projectId || !originalGoal) {
    return { ok: false, code: 'INVALID', message: 'team, project, and goal are required' };
  }
  const team = teams.list().find((candidate) => candidate.id === teamId);
  if (!team) return { ok: false, code: 'NOT_FOUND', message: 'team not found' };
  // Infer is offered only when the coordinator can author AND register on its
  // transport; a known incapable orchestrator is refused before any reservation.
  const inferOrchestrator = coordinationMode === 'freeform' && team.orchestratorPersonaId
    ? personas.list().find((persona) => persona.id === team.orchestratorPersonaId)
    : undefined;
  if (inferOrchestrator && !canInferPlanForTeam(team)) {
    return {
      ok: false, code: 'ORCHESTRATOR_CANNOT_PLAN',
      message: `${inferOrchestrator.name} can't author and register a plan on this Squad's transport, so Infer plan from goal can't finish. Provide the plan in the goal instead.`
    };
  }
  const project = store.listProjects().find((candidate) => candidate.id === projectId);
  if (!project) {
    return { ok: false, code: 'NOT_FOUND', message: 'project not found' };
  }
  const hostProblem = teamHostProblem(project, localHostId());
  if (hostProblem) return { ok: false, code: 'HOST_UNSUPPORTED', message: hostProblem };
  if (!team.orchestratorPersonaId) {
    return { ok: false, code: 'NO_ORCHESTRATOR', message: 'Team requires an orchestrator' };
  }
  if (!personas.list().some((persona) => persona.id === team.orchestratorPersonaId)) {
    return { ok: false, code: 'DENIED', message: `unknown persona: ${team.orchestratorPersonaId}` };
  }
  const slots = expandTeamSlots(team);
  if (slots.length === 0 || slots.length > 32) {
    return { ok: false, code: 'INVALID', message: 'Team has no launchable slots' };
  }
  const sourceCapabilityIds = Array.isArray(input.sourceCapabilityIds)
    ? input.sourceCapabilityIds.filter((value): value is string => typeof value === 'string' && !!value.trim())
    : [];
  if (sourceCapabilityIds.length !== (input.sourceCapabilityIds?.length ?? 0)) {
    return { ok: false, code: 'INVALID', message: 'invalid execution source capability' };
  }
  if (sourceCapabilityIds.length && !sourceContext) {
    return { ok: false, code: 'INVALID_CAPABILITY', message: 'Execution source capabilities require a trusted window' };
  }
  // The renderer names a target by role/branch only; main resolves and revalidates it at launch.
  const optionsInput = input as TeamJobLaunchInput & LaunchOptions;
  const parsedOptions = launchOptionsSchema.safeParse({ worktree: optionsInput.worktree, onComplete: optionsInput.onComplete, push: optionsInput.push, checks: optionsInput.checks, failurePolicyDefault: optionsInput.failurePolicyDefault, target: optionsInput.target });
  if (!parsedOptions.success) return { ok: false, code: 'INVALID', message: 'Invalid launch options' };
  if (process.platform === 'win32' && Array.isArray(optionsInput.checks) && optionsInput.checks.length) {
    return { ok: false, code: 'ADMISSION_FAILED', message: 'Named checks are unsupported on Windows. Remove checks before launching.' };
  }
  const targetCheck = validateSquadExecutionTarget(parsedOptions.data);
  if (!targetCheck.ok) return { ok: false, code: 'INVALID', message: targetCheck.message };
  // The New Agent picker is a UI-window hint: validated here, ignored for a pinned Squad, and resolved once for the run.
  const launchModePick = sourceContext && (input.launchModePick === 'CLI' || input.launchModePick === 'MODERN') ? input.launchModePick : undefined;
  const uiResolution = sourceContext && input.proposalId === undefined
    ? resolveTeamTransport({ team, config: store.getConfig(), project, source: 'ui', ...(launchModePick ? { pick: launchModePick } : {}) })
    : undefined;
  if (uiResolution && !uiResolution.ok) return { ok: false, code: 'TRANSPORT_UNAVAILABLE', message: uiResolution.refusal };
  const uiTransportPin = uiResolution?.ok ? toPinned(uiResolution) : undefined;
  const proposed = input.proposalId !== undefined;
  // A proposed launch is bound to its stored proposal and must come from a trusted window.
  if (proposed && !sourceContext) {
    return { ok: false, code: 'INVALID_CAPABILITY', message: 'Proposed Squad launches must be opened from the desktop app window.' };
  }
  const proposalId = proposed ? (typeof input.proposalId === 'string' ? input.proposalId.trim() : '') : undefined;
  let composerPreview: SquadLaunchPreview | undefined;
  if (input.previewToken !== undefined) {
    try {
      const caller = sourceContext ? { kind: 'window' as const, windowId: sourceContext.windowId } : { kind: 'shared-owner' as const };
      const previewInput = { teamId, projectId, goal: originalGoal, ...(planText ? { planText } : {}), coordinationMode, sourceCapabilityIds, ...parsedOptions.data };
      composerPreview = await claimSquadComposerPreview(previewInput, input.previewToken, caller);
    } catch (error) {
      if (error instanceof SquadPreviewAdmissionError) return { ok: false, code: 'LAUNCH_CHANGED', message: error.message };
      logMainError('revalidate Squad launch preview', error);
      return { ok: false, code: 'LAUNCH_CHANGED', message: 'Launch preview changed. Prepare the launch again.' };
    }
  }
  // Goal paths follow the one source policy. Reserve preview tokens before this first source IO.
  const sourceBases = squadSourceBases();
  const discoveredGoalSources = project.remote ? [] : await goalExecutionSourcePaths(originalGoal, project.path, sourceBases.home, sourceBases);
  if (discoveredGoalSources.length && !sourceContext) {
    return { ok: false, code: 'INVALID_CAPABILITY', message: 'Goal execution sources require a trusted window' };
  }
  const renewal = scopedSourceRenewal(executionSources, sourceContext?.windowId, projectId);
  const sources: SquadSourceProvider | undefined = sourceContext ? { kind: 'window', windowId: sourceContext.windowId } : undefined;
  return withRenewedSources(() => withProposalLaunch(proposalLaunchDeps, proposalId, projectId, (proposal, reviewedSourcePaths) => launchSquad(squadLaunchDeps, {
    teamId, project, slots, goal: originalGoal, ...(planText ? { planText } : {}), coordinationMode, title: originalJobTitle, summary: originalSummary,
    completionInboxNotice: true,
    sourceCapabilityIds, goalSources: discoveredGoalSources, reviewedSourcePaths,
    launchOptions: proposal?.launchOptions ?? parsedOptions.data,
    ...((proposal?.resolvedTransport ?? uiTransportPin) ? { transportPin: (proposal?.resolvedTransport ?? uiTransportPin)! } : {}),
    launchPreview: proposal?.launchPreview ?? composerPreview
  }, {
    sources,
    // A proposed run reports back to the conversation that proposed it.
    owner: proposal
      ? {
        principalId: 'interactive:local',
        proposal,
        reportTo: {
          kind: proposal.proposerKind, id: proposal.proposerId, role: 'proposer',
          ...(proposal.proposerTitle ? { title: proposal.proposerTitle } : {})
        }
      }
      : { principalId: 'interactive:local' }
  })), sourceCapabilityIds, renewal.reissue, logMainError, renewal.discardRetired);
}

const proposalLaunchDeps: ProposalLaunchDeps<NonNullable<ExecutionRecord['proposal']> & { launchOptions?: LaunchOptions; launchPreview?: SquadLaunchPreview; resolvedTransport?: PinnedTransport }> = {
  beginLaunch: async (proposalId, projectId) => {
    const result = await squadProposalService.beginLaunch(proposalId, projectId);
    return result.ok ? { ...result, value: { ...result.value, proposal: { ...result.value.proposal, launchOptions: result.value.launchOptions, launchPreview: result.value.launchPreview, resolvedTransport: result.value.resolvedTransport as PinnedTransport | undefined } } } : result;
  },
  markLaunched: (proposalId, executionId) => squadProposalService.markLaunched(proposalId, executionId),
  releaseLaunch: (proposalId) => squadProposalService.releaseLaunch(proposalId),
  logError: (context, error) => logMainError(context, error)
};

export const squadLaunchDeps: SquadLaunchDeps = {
  snapshotSources: createSquadSourceSnapshotter(executionSources),
  removeSnapshot: (contentRef) => executionSources.removeSnapshot(contentRef),
  realpath: (path) => realpath(path),
  sourceBases: () => squadSourceBases(),
  newLaunchRequestId: () => `ui:${randomUUID()}`,
  pinLaunchTransport: (launchRequestId, pin) => transportPins.set(launchRequestId, pin as PinnedTransport),
  inboxStore,
  planCorrectionLaunchBinding,
  canInferPlanForTeam: (teamId) => { const team = teams.list().find((candidate) => candidate.id === teamId); return !!team && canInferPlanForTeam(team); },
  teamLimits: (teamId) => teams.list().find((candidate) => candidate.id === teamId)?.limits,
  planFindings: async (projectId, teamId, workUnits) => ({
    findings: (await judgePlanFindings(projectId, teamId, { workUnits })).findings,
    squadName: teams.list().find((candidate) => candidate.id === teamId)?.name ?? teamId
  }),
  nameTeamExecution: (launchId, objective, explicitTitle, sourceTexts) => nameTeamExecution(launchId, objective, explicitTitle, sourceTexts),
  autonomousTimeoutMs: () => store.getConfig().autonomousTimeoutMs,
  autonomousBlockedWaitMs: () => store.getConfig().autonomousBlockedWaitMs,
  squadExecutionService: { start: async (...args: Parameters<SquadExecutionService['start']>) => {
    try { return await squadExecutionService.start(...args); }
    finally { if (args[2].launchRequestId) pendingSquadPreviews.delete(args[2].launchRequestId); }
  } },
  validateLaunchPreview: async (projectId, request, preview) => {
    const project = store.listProjects().find(project => project.id === projectId);
    if (!project) throw new Error('TARGET_UNAVAILABLE');
    const resolved = await resolveSquadLaunchOptions(projectId, request);
    const current = await resolveSquadLaunchLocation(project, preview.launchOptions, resolved);
    if (current.fingerprint !== preview.fingerprint) throw new Error('Launch settings or target changed. Prepare the launch again.');
    if (request.launchRequestId) retainPendingSquadPreview(request.launchRequestId, preview);
  },
  log: (message, error) => logMainError(message, error)
};
// Agent-started runs get their own launch id prefix, distinct from UI launches.
const squadNowLaunchDeps: SquadLaunchDeps = { ...squadLaunchDeps, newLaunchRequestId: () => `agent:${randomUUID()}` };

/**
 * Launch a team as an autonomous run (the body of the `teams:launchAutonomous`
 * IPC handler, extracted so it is unit-testable end-to-end). main authorizes:
 * launchTeam re-looks-up the team + confines the project; the goal is trimmed +
 * length-capped here; the supervisor is started and tears the tabs back down if
 * it rejects the run.
 */
export async function launchAutonomousTeam(
  teamId: string,
  projectId: string,
  goal: string
): Promise<Result<{ runId: string }>> {
  try {
    if (typeof teamId !== 'string' || !teamId.trim()) {
      return { ok: false, code: 'INVALID', message: 'teamId is required' };
    }
    if (typeof projectId !== 'string' || !projectId.trim()) {
      return { ok: false, code: 'INVALID', message: 'projectId is required' };
    }
    const trimmedGoal = typeof goal === 'string' ? goal.trim().slice(0, 4000) : '';
    if (!trimmedGoal) {
      return { ok: false, code: 'INVALID', message: 'goal is required' };
    }
    const launched = await launchTeam(teamId, projectId, { goal: trimmedGoal });
    if (!launched.ok) return { ok: false, code: launched.code, message: launched.message };
    if (!launched.value.orchestratorSessionId) {
      return {
        ok: false,
        code: 'NO_ORCHESTRATOR',
        message: 'team has no orchestrator to drive the run'
      };
    }
    const orchestratorSessionId = launched.value.orchestratorSessionId;
    const workerSessionIds = launched.value.workerSessionIds;
    const runId = randomUUID();
    try {
      autonomousRuns.start({
        runId,
        teamId,
        projectId,
        goal: trimmedGoal,
        orchestratorSessionId,
        workerSessionIds,
        limits: {
          maxRounds: store.getConfig().autonomousMaxRounds ?? AUTONOMOUS_DEFAULTS.maxRounds,
          timeoutMs: store.getConfig().autonomousTimeoutMs ?? AUTONOMOUS_DEFAULTS.timeoutMs
        }
      });
    } catch (startErr) {
      for (const sid of [orchestratorSessionId, ...workerSessionIds]) {
        if (ptys.getSession(sid)) ptys.close(sid);
      }
      return { ok: false, code: 'AUTONOMOUS_LAUNCH_FAILED', message: String(startErr) };
    }
    return { ok: true, value: { runId } };
  } catch (err) {
    return { ok: false, code: 'AUTONOMOUS_LAUNCH_FAILED', message: String(err) };
  }
}

/** Stop an active autonomous run by id (the `teams:stopAutonomous` handler body). */
export function stopAutonomousRun(runId: string): Result<true> {
  if (typeof runId !== 'string' || !runId.trim()) {
    return { ok: false, code: 'INVALID', message: 'runId is required' };
  }
  const stopped = autonomousRuns.stop(runId, 'manual');
  if (!stopped) return { ok: false, code: 'NOT_FOUND', message: `no active run: ${runId}` };
  return { ok: true, value: true };
}

function createMainTeamProductOps() {
  return createTeamProductOps({
    resolvePreview: input => resolveSquadComposerPreview({ ...input, coordinationMode: input.mode }, { kind: 'shared-owner' }),
    resolveLocation: async (projectId, executionId) => {
      const record = await executionStore.getInProject(projectId, executionId);
      const project = store.listProjects().find(project => project.id === projectId);
      if (!record || !project) return {};
      return describeExecutionLocation(project, record);
    },
    startTeamJobFromUi: (input) => startTeamJobFromUi(input),
    getExecution: (executionId) => executionStore.get(executionId),
    status: (owner, projectId, executionId) => squadExecutionService.status(owner, projectId, executionId),
    stopJob: (owner, projectId, executionId, expectedStateVersion, options) =>
      squadExecutionService.stop(owner, projectId, executionId, expectedStateVersion, options),
    respondToBlocker: (owner, projectId, executionId, expectedStateVersion, blockerId, clientRequestId, message) =>
      squadExecutionService.respondToBlocker(owner, projectId, executionId, expectedStateVersion, blockerId, clientRequestId, message)
  });
}

function scheduledTeamPreviewInput(schedule: ScheduledTask): Parameters<import('@zana-ai/zcc-desktop-contract').CcApi['teams']['preview']>[0] {
  if (schedule.kind !== 'team' || !schedule.teamId) throw new Error('schedule is not a Team schedule');
  return {
    teamId: schedule.teamId,
    projectId: schedule.projectId,
    goal: [schedule.prompt, schedule.description, schedule.name].map(value => value?.trim()).find(Boolean) ?? '',
    coordinationMode: schedule.planSource === 'provided' ? 'structured' : 'freeform',
    ...schedule.launchOptions
  };
}

/** Issue a window-bound preview for one persisted Team schedule definition. */
export async function previewScheduledTeamLaunch(scheduleId: string, windowId: number): Promise<SquadLaunchPreview & { previewToken: string }> {
  return resolveSquadComposerPreview(scheduledTeamPreviewInput(scheduler.get(scheduleId)), { kind: 'window', windowId });
}

/** Consume review token, revalidate current definition, then enter scheduler's manual path. */
export async function runReviewedScheduledTeamNow(scheduleId: string, previewToken: string, windowId: number): Promise<ScheduledTask> {
  try {
    return await scheduler.runReviewedTeamNow(scheduleId, async (schedule) => {
      const preview = await claimSquadComposerPreview(scheduledTeamPreviewInput(schedule), previewToken, { kind: 'window', windowId });
      reviewedSchedulePreviews.set(scheduleId, preview);
    });
  } finally {
    // Recovery or a failed launch may not consume the binding; never leak it to a later automatic fire.
    reviewedSchedulePreviews.delete(scheduleId);
  }
}

/**
 * Open an app window. With no `projectId` it's the full, unscoped shell (the
 * default window opened at boot and on dock-reactivate). With a `projectId` the
 * renderer locks to that one project — see `windows:openProject` and the
 * renderer's boot-time `?projectId=` read. Every window registers itself in the
 * `windows` map and removes itself on `closed`, which is what `safeSend` fans
 * out across.
 */
/* v8 ignore next -- window construction runs only at the built-Electron boundary */
function createWindow(projectId?: string, repairOnly = false, options: {
  view?: PluginViewTarget;
  threadView?: ThreadViewTarget;
  secondary?: boolean;
  opener?: BrowserWindow;
  startUrl?: string;
} = {}) {
  const { view, threadView } = options;
  const secondary = options.secondary ?? Boolean(projectId || threadView);
  // Capture the window the user invoked from BEFORE creating the new one, so a
  // scoped window cascades off its actual opener (not whatever `mainWindow()`
  // would pick, and never off itself once it's in the map).
  const opener = options.opener ?? BrowserWindow.getFocusedWindow();
  // Only the primary window restores/persists saved bounds. Additional
  // windows open at the default size, cascaded so stacked ones don't perfectly
  // overlap — per-project bounds persistence is a deliberate later step.
  const config = store.getConfig();
  // A thread view window may have no project, so it is checked on its own.
  const useMainBounds = !secondary && !repairOnly;
  const saved = useMainBounds ? config.windowBounds : undefined;
  const restored = restoreWindowState(
    saved,
    useMainBounds ? config.windowMaximized : undefined,
    screen.getAllDisplays(),
    screen.getPrimaryDisplay(),
    useMainBounds ? config.windowDisplay : undefined
  );
  // A plugin view window keeps its own geometry per tab and project.
  const viewKey = view ? pluginViewKey(view) : undefined;
  // Thread view windows share one geometry: a new one opens where the last one was.
  const viewGeometry = viewKey
    ? pluginViewWindowGeometry(
        readPluginViewBounds(config.pluginViewWindowBounds, viewKey),
        screen.getAllDisplays(),
        screen.getPrimaryDisplay()
      )
    : threadView
      ? pluginViewWindowGeometry(
          readThreadViewBounds(config.threadViewWindowBounds),
          screen.getAllDisplays(),
          screen.getPrimaryDisplay()
        )
      : undefined;
  if (threadView && viewGeometry && viewGeometry.options.x !== undefined && viewGeometry.options.y !== undefined) {
    const occupied = [...windows.values()]
      .filter((entry) => entry.threadView && !entry.win.isDestroyed())
      .map((entry) => entry.win.getBounds());
    Object.assign(viewGeometry.options, cascadeThreadViewPosition({ x: viewGeometry.options.x, y: viewGeometry.options.y }, occupied));
  }

  // Every window kind opens in the effective theme's background, and its
  // preload seeds `<html data-theme>`, so a light window doesn't flash dark.
  const windowTheme = windowThemeOptions(resolveTheme, logMainError);
  const win = new BrowserWindow({
    ...(viewGeometry
      ? viewGeometry.options
      : {
          width: useMainBounds ? restored.bounds.width : 1400,
          height: useMainBounds ? restored.bounds.height : 900,
          x: useMainBounds ? restored.bounds.x : undefined,
          y: useMainBounds ? restored.bounds.y : undefined,
          minWidth: useMainBounds ? restored.minWidth : 900,
          /* v8 ignore next -- window geometry is covered by built-Electron E2E */
          minHeight: useMainBounds ? restored.minHeight : 600
        }),
    title: 'Zana',
    icon: productIconImage(),
    backgroundColor: windowTheme.backgroundColor,
    // E2E ONLY: never auto-show the window. Playwright drives the renderer over
    // CDP, so a hidden window still runs and is fully controllable, but a shown
    // one repeatedly steals macOS focus from the developer during a local run.
    // Production leaves the default (show: true).
    /* v8 ignore next -- exercised by built-Electron E2E, not unit bootstrap */
    ...(E2E_LAUNCH && !E2E_VISIBLE ? { show: false } : {}),
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 14 }
        }
      : process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: titleBarOverlays.current({ view, threadView })
        }
      : {
          titleBarStyle: 'hidden' as const
        }),
    webPreferences: {
      // CommonJS preload (../preload/index.js) — REQUIRED because sandbox:true
      // below cannot load an ESM preload (it fails silently → window.cc
      // undefined → renderer crash). Build emits CJS; see electron.vite.config.
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      zoomFactor: DEFAULT_RENDERER_ZOOM_FACTOR,
      // The sandboxed preload can't reliably read process.env, so pass argv
      // tokens it CAN read (process.argv): the theme it seeds before first
      // paint, and the e2e flag. The e2e flag is only present when the tap is
      // enabled; it gates the window.__zccTest bridge in preload.
      additionalArguments: [windowTheme.themeArg, ...(secondary ? ['--zcc-secondary-window'] : []), ...(E2E_TAP_ENABLED ? ['--zcc-e2e'] : [])]
    }
  });

  const refreshGlass = supportsMacosWorkspaceVibrancy(process.platform, !!view || !!threadView)
    ? bindWorkspaceVibrancy(win, {
        repairing: () => repairOnly && startupState.mode === 'repair-required',
        enabled: () => store.getConfig().glassModeEnabled === true,
        opaqueBackground: () => windowThemeOptions(resolveTheme, logMainError).backgroundColor
      })
    : undefined;
  windows.set(win.id, { win, projectId, view, threadView, secondary, refreshGlass });
  bindWheelZoom(win.webContents);
  if (view) {
    bindPluginViewCloseLifecycle(win, pluginViewCloseGuard, () => windowShutdownStarted);
    pluginViews.broadcast();
  }
  if (threadView) threadViews.broadcast();
  rendererReadiness.reset(win.id);
  /* v8 ignore next -- Electron navigation event is covered by boundary E2E; navigationStarted is unit-tested */
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    rendererReadiness.navigationStarted(win.id, isInPlace, isMainFrame);
  });
  win.webContents.on('render-process-gone', () => rendererReadiness.remove(win.id));
  win.webContents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => {
    /* v8 ignore next -- Electron navigation event is covered by boundary E2E */
    if (isMainFrame) rendererReadiness.remove(win.id);
  });
  desktopBrowserBroker.registerWindow(win);
  // E2E hard guarantee: never let a window become visible or take focus during a
  // local Playwright run, no matter which code path (boot maximize, native
  // restore, menu action, or a stray show()) tries to reveal it. `show: false`
  // in the constructor covers the common path; this makes it airtight. Playwright
  // drives the renderer over CDP, which paints offscreen, so a permanently hidden
  // non-focusable window is still fully controllable. Production is untouched.
  /* v8 ignore next -- exercised by built-Electron E2E, not unit bootstrap */
  if (E2E_LAUNCH && !E2E_VISIBLE) {
    win.setFocusable(false);
    win.on('show', () => {
      if (!win.isDestroyed()) win.hide();
    });
  }
  const hostWebContentsId = win.webContents.id;
  let browserResizeSettleTimer: ReturnType<typeof setTimeout> | null = null;
  const endBrowserWindowResize = () => {
    if (browserResizeSettleTimer !== null) {
      clearTimeout(browserResizeSettleTimer);
      browserResizeSettleTimer = null;
    }
    if (!win.isDestroyed()) desktopBrowserViewManager.endWindowResize(win);
  };
  win.on('resize', () => {
    desktopBrowserViewManager.beginWindowResize(win);
    if (browserResizeSettleTimer !== null) clearTimeout(browserResizeSettleTimer);
    browserResizeSettleTimer = setTimeout(endBrowserWindowResize, 200);
  });
  win.on('resized', endBrowserWindowResize);
  win.on('closed', () => {
    if (browserResizeSettleTimer !== null) {
      clearTimeout(browserResizeSettleTimer);
      browserResizeSettleTimer = null;
    }
    desktopBrowserBroker.releaseWindow(hostWebContentsId);
    desktopBrowserViewManager.releaseWindow(hostWebContentsId);
    conversationHistory.releaseWindow(win.id);
    rendererReadiness.remove(win.id);
    pluginViewCloseGuard.forget(win.id);
    windows.delete(win.id);
    titleBarOverlays.forgetWindow(win.id);
    boundsControllers.delete(win.id);
    if (view) pluginViews.broadcast();
    if (threadView) threadViews.broadcast();
  });

  // A scoped window opens slightly offset from its opener so a freshly-opened
  // project window isn't hidden exactly behind the window it was opened from.
  if (secondary && !view && !threadView && opener && opener !== win && !opener.isDestroyed()) {
    const b = opener.getBounds();
    win.setBounds({ x: b.x + 36, y: b.y + 36, width: b.width, height: b.height });
  }

  // Harden every <webview> the renderer attaches: rewrite their preferences to
  // safe defaults and reject schemes other than http(s)/file/about. The user
  // never points the preview pane at app:// or javascript:, so any such URL is
  // either a typo or untrusted scrollback content — we drop it.
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    webPreferences.contextIsolation = true;
    webPreferences.nodeIntegration = false;
    webPreferences.sandbox = true;
    delete (webPreferences as { preload?: string }).preload;
    const src = params.src ?? '';
    const ok =
      src === 'about:blank' ||
      src.startsWith('http://') ||
      src.startsWith('https://') ||
      src.startsWith('file://');
    if (!ok) event.preventDefault();
  });

  // Persist bounds on resize/move (debounced) so a relaunch restores them.
  // The unscoped main window owns the saved bounds; a plugin view window keeps
  // its own entry in a capped record, and thread view windows share one entry.
  // Project windows open at the default size.
  if (useMainBounds || viewKey || threadView) {
    const controller = threadView
      ? createBoundsStateController({
          win,
          initialBounds: viewGeometry?.bounds,
          initialMaximized: viewGeometry?.maximized,
          write: (state) =>
            store.setConfig({ threadViewWindowBounds: writeThreadViewBounds(store.getConfig().threadViewWindowBounds, state) })
        })
      : viewKey
      ? createBoundsStateController({
          win,
          initialBounds: viewGeometry?.bounds,
          initialMaximized: viewGeometry?.maximized,
          // Read-modify-write in one synchronous turn, so writes cannot interleave.
          write: (state) =>
            store.setConfig({
              pluginViewWindowBounds: writePluginViewBounds(
                store.getConfig().pluginViewWindowBounds,
                viewKey,
                state,
                Date.now()
              )
            })
        })
      : createBoundsStateController({
          win,
          initialBounds: restored.bounds,
          initialMaximized: config.windowMaximized,
          restorePending: true,
          getDisplay: () => {
            const display = screen.getDisplayMatching(win.getBounds());
            return { id: display.id, bounds: display.bounds };
          },
          write: (state) => store.setConfig(state)
        });
    boundsControllers.set(win.id, controller);
    win.on('resize', controller.scheduleBounds);
    win.on('move', controller.scheduleBounds);
    win.on('move', controller.scheduleDisplay);
    win.on('maximize', () => controller.setMaximized(true));
    win.on('unmaximize', () => controller.setMaximized(false));
    // `close` can be cancelled; retain controller until `closed` so a later close still flushes.
    win.on('close', () => {
      controller.flushForClose();
    });
  }

  // Command Center opt-in: the yellow traffic light / ⌘M hand off to the rail
  // instead of the Dock (enter() hides the minimized window too). Returning to
  // any app window dismisses the companion.
  win.on('minimize', () => companionHost.onWindowMinimized(win));
  win.on('focus', () => companionHost.onAppOpened(win));

  // Push OS-level fullscreen transitions to the renderer that's actually IN
  // this window (not every window — each has its own fullscreen state), so a
  // fullscreen toggle initiated by the OS (e.g. the green traffic-light button)
  // or another IPC caller keeps the renderer's own UI in sync.
  win.on('enter-full-screen', () => {
    const controller = boundsControllers.get(win.id);
    controller?.beginFullscreenTransition();
    controller?.endFullscreenTransition();
    if (!win.isDestroyed()) win.webContents.send(IPC.app.onFullScreenChanged, true);
  });
  win.on('leave-full-screen', () => {
    const controller = boundsControllers.get(win.id);
    controller?.endFullscreenTransition();
    if (!win.isDestroyed()) win.webContents.send(IPC.app.onFullScreenChanged, false);
  });

  // The scoped project id rides in as a query param so the renderer can lock to
  // it before first paint (read in main.tsx). Unscoped windows get no param. A
  // plugin view window also names its plugin and tab, a thread view window its thread.
  const params: Record<string, string> = view
    ? pluginViewRendererParams(view)
    : threadView
      ? threadViewRendererParams(threadView)
      : projectId
        ? { projectId }
        : {};
  const url = options.startUrl ?? rendererUrl(params);
  if (repairOnly || !url) startupDocuments.add(win);
  if (!repairOnly && url && isTrustedRendererUrl(url)) {
    watchRendererRecovery(win.webContents,
      () => !windowShutdownStarted && !win.isDestroyed() && isTrustedRendererUrl(win.webContents.getURL()),
      async () => (await dialog.showMessageBox(win, {
        type: 'warning', buttons: ['Reload', 'Cancel'], cancelId: 1,
        message: 'This window stopped responding repeatedly.',
        detail: 'Automatic recovery has paused. Reload the window to try again.'
      })).response === 0,
      error => logMainError('renderer recovery', error));
  }
  if (url) {
    win.loadURL(url);
  } else {
    // Startup-repair can render before normal bootstrap starts the local static
    // host. It is the only permitted file-backed product surface.
    const search = new URLSearchParams(params).toString();
    win.loadFile(join(__dirname, '../renderer/index.html'), {
      search: search || undefined
    });
  }

  if (viewGeometry?.maximized) {
    win.once('ready-to-show', () => {
      if (!win.isDestroyed() && !win.isFullScreen()) win.maximize();
    });
  }

  if (useMainBounds) {
    // macOS can reapply native zoom state after BrowserWindow construction on a
    // process relaunch, overriding explicit constructor bounds. Reassert normal
    // state once native window restoration has finished.
    win.once('ready-to-show', () => {
      boundsControllers.get(win.id)?.restore(restored);
    });
  }

  // DevTools no longer auto-opens in dev — it spawned a second detached window
  // on every launch (noisy, and it confuses window-targeting E2E harnesses).
  // Open it on demand via View ▸ Toggle Developer Tools (⌥⌘I) or the menu role.
}

/**
 * Wire the long-lived `ptys` / `agentStatus` event bridge to the renderer.
 *
 * MUST be called exactly once, at app init — NOT from `createWindow()`.
 * `createWindow` re-runs whenever the window is recreated (macOS dock
 * `activate` after the last window closes, or `showMainWindow`). Registering
 * these listeners there leaked one fresh set per recreation onto the two
 * long-lived manager singletons, so after a single close→reopen every PTY
 * chunk was `safeSend`-ed twice (then 3×, 4×…) — duplicated terminal output,
 * plus the EventEmitter "possible leak" warning. The handlers target
 * `safeSend`, which already no-ops when the window is missing/destroyed, so
 * binding them once for the process lifetime is correct regardless of how many
 * times the window comes and goes.
 */
let bridgeListenersWired = false;
function wireBridgeListeners() {
  if (bridgeListenersWired) return;
  bridgeListenersWired = true;

  ptys.on('data', (sessionId: string, data: string) => {
    safeSend(IPC.terminals.onData, sessionId, data);
    // Output = the worker is alive and progressing: renew its claim lease so the reconcile
    // sweep never reclaims a genuinely-working worker as silent (throttled + self-gated to
    // cohort worker sessions, so this is a cheap no-op on the hot output path).
    maybeRenewWorkerLease(sessionId);
    // Feed the raw PTY stream through the OSC-title detector. Cheap and
    // off the render path — only emits when the agent state actually changes.
    agentStatus.observeData(sessionId, data);
    touchApiErrorDispatch(apiErrorDispatchCtx, sessionId);
    // The registration chooses a primary visual source. Lifecycle hooks remain
    // an additive AgentStatusTracker overlay, never a mutually exclusive mode.
    const session = ptys.getSession(sessionId);
    if (session) {
      const status = providerFor(session.profile as LaunchProfileId).adapter.status;
      if (status?.mode === 'output-activity' || status?.mode === 'screen-scan') {
        outputActivity.observe(sessionId, data);
      }
      if (status?.mode === 'screen-scan') {
        screenScanBlocked.observe(sessionId, data);
      }
    }
  });
  ptys.on('launchWarning', routeLaunchWarningToInbox);
  ptys.on('exit', (sessionId: string, code: number, signal?: number | null, reason?: string | null,
    origin?: 'requested' | 'local-tmux') => {
    cliCommandReviews.exited(sessionId);
    safeSend(IPC.terminals.onExit, sessionId, code);
    ptyLifecycle.exited(sessionId, code, signal);
    squadProposalNotifier.forget(sessionId);
    teamPlanHandoff.forgetSession(sessionId);
    const ledgerEntryId = launchLedgerEntriesBySession.get(sessionId);
    launchLedgerEntriesBySession.delete(sessionId);
    const authorizationId = launchAuthorizationBySession.get(sessionId);
    launchAuthorizationBySession.delete(sessionId);
    if (authorizationId) launchAuthorization.complete(authorizationId);
    seatRecycler.onExit(sessionId);
    if (ledgerEntryId) {
      void launchLedger.transition(ledgerEntryId, 'exited').catch((error) =>
        logMainError(`launch ledger exit ${sessionId}`, error)
      );
    }
    // PTY finalization removes the live entry before this listener runs. The
    // bounded tombstone preserves the cohort stamp needed to recover a stopped
    // worker's fresh durable claim.
    const exitedSession = ptys.getRememberedSession(sessionId);
    void squadFollowUpClaims.releaseOnExit(sessionId);
    // Capture final counters before lifecycle reconciliation can make execution
    // terminal. Then forward exit detail so FAILED settlement includes provider cause.
    squadWorkerRestarter.onSessionExit(sessionId, async () => {
      if (exitedSession?.cohort?.executionId) {
        await squadExecutionService.observeSessionUsage(exitedSession.cohort.executionId, sessionId, 'terminal', exitedSession.cohort.slotId).catch((error) =>
          logMainError(`execution usage terminal ${sessionId}`, error)
        );
      }
      await teamLifecycleIntegration.onSessionExit(sessionId, {
        exitCode: typeof code === 'number' ? code : undefined,
        signal: typeof signal === 'number' ? signal : undefined,
        reason: typeof reason === 'string' && reason.length > 0 ? reason : undefined
      }).catch((error) => logMainError(`team lifecycle exit ${sessionId}`, error));
      await teardownTerminalExecutionOnExit(squadSessionExit, exitedSession);
      if (exitedSession?.cohort?.executionId && exitedSession.cohort.role === 'worker' && exitedSession.cohort.slotId) {
        // Target this terminal worker directly. A generic sweep may already be in
        // flight and skip, stranding a fresh claim until its next timer tick.
        await squadExecutionService.recoverExitedWorker(exitedSession.cohort.executionId, exitedSession.cohort.slotId).catch((error) =>
          logMainError(`execution worker-exit recovery ${sessionId}`, error)
        );
      }
      if (exitedSession?.cohort?.executionId && exitedSession.cohort.role === 'orchestrator') {
        await squadExecutionService.handleCoordinatorExit(exitedSession.projectId, exitedSession.cohort.executionId, sessionId).catch((error) =>
          logMainError(`execution coordinator exit ${sessionId}`, error)
        );
        // The local tmux client's exit code says nothing about the pane. Check the
        // exact session before replacing it, and never undo a deliberate close.
        if (origin !== 'requested' && (origin === 'local-tmux' ? await confirmLocalTmuxSessionGone(sessionId) : code !== 0)) {
          recoverAfterCoordinatorLoss(exitedSession.projectId, exitedSession.cohort.executionId, sessionId);
        }
      }
    });
    if (exitedSession) {
      const cachedEntry = liveSessionStats.get(sessionId);
      const finalRead = readLiveSessionStats(exitedSession, { fresh: true });
      liveSessionStats.delete(sessionId);
      retainExitedSessionStats(exitedSession, finalRead, cachedEntry?.value, cachedEntry?.pending);
      refreshRestoreCapability(exitedSession);
      // CLI-friendly mode (#853): an agent that finishes by itself stays resumable, like one closed
      // from the board. A deliberate close that is not kept already dropped its entry, so it is
      // not keepable here (isKeepableSession is false once the ledger entry is gone).
      if (isCliFriendlyMode(store.getConfig()) && isKeepableSession(exitedSession.id)) {
        keepAndTrim(exitedSession.id, exitedSession.projectId);
      }
    }
    // Remote-agent reap bookkeeping. The pty layer already best-effort SIGKILLs
    // the captured remote PID on its close/exit paths; here we CONFIRM the kill
    // and only then drop the durable ledger entry. A failed reap (box
    // unreachable at exit) deliberately LEAVES the entry on disk so the boot
    // orphan-reap retries it next launch. The recipe comes from main's own pty
    // layer, never the renderer (Rule 1).
    const reapEntry = remoteReapBySession.get(sessionId);
    if (reapEntry) {
      remoteReapBySession.delete(sessionId);
      void ptys
        .reapRemoteProcess(reapEntry)
        .then((ok) => (ok ? remoteReapLedger.remove(sessionId) : undefined))
        .catch((error) => logMainError(`remote reap on exit ${sessionId}`, error));
    }
    agentStatus.remove(sessionId);
    outputActivity.remove(sessionId);
    screenScanBlocked.remove(sessionId);
    // Drop any engine-cascade assignment queued for a worker that exited before
    // idling — it never received the task and won't now (Rule 3).
    workerInjector.forget(sessionId);
    // Drop this session's cached liveness verdict — a later session id reuse must
    // never inherit a stale `dead`/`alive` (Rule 3).
    workerLivenessCache.evict(sessionId);
    idleTriage.remove(sessionId);
    // Drop any question held for this session — an agent that finished and closed
    // without ever idling never wanted the answer (a deliberate self-resolve on
    // exit); also clears the armed max-hold safety timers (Rule 3).
    heldQuestions.remove(sessionId);
    catchUpSummary.remove(sessionId);
    autoReportLinker.remove(sessionId);
    workerLeaseRenewAt.delete(sessionId); // drop the per-session lease-renew throttle entry (Rule 3/5)
    // Release the Codex rollout-resolver cache entry for this session (Rule 5);
    // a no-op for Claude/shell sessions (nothing cached under that key).
    transcriptSource.forget(sessionId);
    // Same release for the OpenCode session-id resolver's cache (Rule 5).
    heartbeat.remove(sessionId);
    apiErrorResume.forget(sessionId);
    forgetApiErrorDispatch(apiErrorDispatchCtx, sessionId, apiErrorProducerFor(sessionId));
    workerApiErrorRecovery.forget(sessionId);
    wrapUpClose.forget(sessionId);
    // Drop a session that exits while working so a dead pty can't pin the Mac
    // awake; releases (after grace) if it was the last working agent.
    keepAwake.remove(sessionId);
    agentSounds.remove(`cli:${sessionId}`);
    // Release Flow B/C plan-handoff state and remove the transient `.zana/`
    // handoff files when the coordinator exits (Rule 3 / Rule 5).
    void cleanupOrchestratorOnExit(squadSessionExit, exitedSession);
    // Orchestrator exit = goal reached; worker exit just disarms its nudge.
    // run.summary stays undefined in v1 — close_session_with_summary already
    // pushes the orchestrator's own summary to the inbox as its own entry.
    autonomousRuns.onSessionExit(sessionId);
    // The team dies with its lead. When an ORCHESTRATOR session exits — for ANY
    // reason (manual close, crash, app quit) — tear down every other still-live
    // member of its cohort so a plain (non-autonomous) team launch can be
    // managed by a single close, and no worker is left reporting to a dead lead.
    // The autonomous supervisor already does this for goal-driven runs
    // (autonomous-run-supervisor.ts onSessionExit → 'orchestrator-gone'); this
    // generalises it to plain launches. Extracted into a pure, testable helper;
    // closeExpected marks a clean exit + is idempotent, so re-closing a member
    // the supervisor already tore down is a harmless no-op.
    const cascade = cascadeCloseTeamOnOrchestratorExit({
      exitedSessionId: sessionId,
      getSession: (id) => ptys.getSession(id),
      listAll: () => ptys.listAll(),
      close: (id) => {
        if (!ptys.getSession(id)) return false;
        void terminateSession(id);
        return true;
      }
    });
    if (cascade && cascade.closed.length > 0) {
      console.log(
        `[main] team: orchestrator ${sessionId} exited — closed ${cascade.closed.length} member(s) of team "${cascade.teamName}" (cohort ${cascade.cohortId})`
      );
    }
    autoCloseIdle.remove(sessionId);
    lastTriageBySession.delete(sessionId);
    lastTitleBySession.delete(sessionId);
    // Prune (or keep + surface) an isolated worktree this session was launched
    // into. Async + best-effort — fired-and-forgotten off the exit path so a
    // slow `git worktree remove` can't stall teardown; it consumes its own cache
    // entry (Rule 3). A non-worktree session is a cheap no-op.
    void maybePruneWorktreeOnExit(sessionId);
    void maybeDestroyManagedEnvironmentOnExit(sessionId);
    if (activeForegroundSessionId === sessionId) activeForegroundSessionId = null;
    mailDrain.remove(sessionId);
    executionDeliveryDrain.remove(sessionId);
    llmNamedSessions.delete(sessionId);
    // Drop this session's Overseer audit entries + any pending activity push so
    // an exited tab leaves nothing behind (Rule 3 cleanup; keeps the ring small).
    overseerAudit.clear(sessionId);
    const oat = overseerActivityTimers.get(sessionId);
    if (oat) {
      clearTimeout(oat);
      overseerActivityTimers.delete(sessionId);
    }
    // Orchestrator attestation now lives on the session's own `cohort.role` (set
    // at launch), so it's gone the instant the session record is dropped — no
    // side Set to clean up.
    // Drop the team-launch membership so a dead session can't leak into a
    // squad's discovery scope (also frees memory — Rule 5).
    teamLaunchSessions.delete(sessionId);
    // Drop the discovery record so an exited session stops showing up in a
    // peer's list_agents. Bound here (the once-wired bridge), never in
    // createWindow(), so a window reopen can't double-register the drop.
    agentRegistry.drop(sessionId);
    // Release this session's slot in the local-extension hot-reload watcher
    // (refcounted — only closes the fs watcher once the LAST session cwd'd
    // into that extension's working dir is gone).
    localExtensionWatcher.onSessionExit(sessionId);
  });
  ptys.on('sessionUpdated', (session) => {
    ptyLifecycle.observe(session);
    refreshRestoreCapability(session);
    captureNativeRecoverySnapshot(session);
    safeSend(IPC.terminals.onUpdated, session);
    // Durably ledger a remote agent's reap recipe as soon as it is REAPABLE, so a
    // quit/crash before the graceful close reap is backstopped by the boot
    // orphan-reap. Recorded once per session (this event fires repeatedly); main
    // reads the recipe from the pty layer, never the renderer (Rule 1).
    //
    // Two arm times by variation: a TMUX-BACKED remote is reapable immediately
    // (its `tmuxName` is set at spawn — tmux swallows the boot sentinel so its
    // `pid` never arrives, and waiting on `remotePid` here left tmux-backed
    // coordinators unledgered and orphaning on quit). A HEADLESS remote becomes
    // reapable on the later sessionUpdated that carries its captured `pid`.
    if (!remoteReapBySession.has(session.id)) {
      const reap = ptys.getRemoteReap(session.id);
      if (reap && (reap.pid !== undefined || reap.tmuxName !== undefined)) {
        const entry: RemoteReapEntry = {
          sessionId: session.id,
          target: reap.target,
          probeOpts: reap.probeOpts,
          pid: reap.pid,
          tmuxName: reap.tmuxName,
          tmux: reap.tmux,
          createdAt: Date.now()
        };
        remoteReapBySession.set(session.id, entry);
        void remoteReapLedger.record(entry).catch((error) =>
          logMainError(`remote reap ledger record ${session.id}`, error)
        );
      }
    }
    // Auto-seed the discovery registry so a transcript-bearing agent session is
    // discoverable by peers even if its agent never calls register_agent. Gated
    // on the `hasTranscript` capability (an agent with a resumable conversation,
    // vs a shell tab with no agent to discover) — provider-agnostic, so a future
    // transcript-bearing provider (Codex, once its reader lands) auto-seeds too.
    // upsert is idempotent and preserves registeredAt, so the repeat
    // sessionUpdated emits (e.g. a headless toggle) just refresh the record; an
    // explicit register_agent later enriches handle/role/capabilities.
    if (providerCapabilities(session.profile as LaunchProfileId).hasTranscript) {
      agentRegistry.upsert({
        sessionId: session.id,
        projectId: session.projectId,
        cwd: session.cwd,
        // Seed the DISPLAY name (the live tab title) so the session is
        // addressable before the agent picks its own handle — but NEVER as the
        // authoritative `handle`. The title drifts (Claude's task summary, the
        // user's rename), so writing it to `handle` is what made a registered
        // agent's name silently revert to its tab title. Passing it as
        // `displayName` refreshes the title on every sessionUpdated while
        // leaving any handle the agent registered untouched.
        displayName: session.title || session.profile,
        // Squad membership: prefer the cohort STAMPED SYNCHRONOUSLY on the
        // session by create() over the teamLaunchSessions side map. launchTeam
        // fills that map only AFTER createTerminalConfined returns, but create()
        // emits this sessionUpdated synchronously — so the map is still empty at
        // the first seed. Reading it here recorded teamLaunchId:undefined for
        // every team member, which the store then pins forever (set-once), so a
        // worker that never calls register_agent dropped out of its squad in the
        // Flow view and leaked into the "Solo agents" bucket. The cohortId IS the
        // teamLaunchId (same per-launch uuid); the map stays as a fallback.
        teamLaunchId: session.cohort?.cohortId ?? teamLaunchSessions.get(session.id)
      });
    }
    // Arm (or move) this session's slot in the local-extension hot-reload
    // watcher — a no-op unless its cwd sits inside a registered local
    // extension's working dir. cwd is set on the session record before this
    // event fires, so there's no race reading it here.
    void localExtensionWatcher.onSessionMaybeLocal(session.id, session.cwd);
  });
  agentStatus.on('status', (sessionId: string, state, seq) => {
    // Renderer sees the DISPLAY state (a remote worker's unreliable resting
    // guess decays to `unknown`); everything below keys off the RAW `state`.
    safeSend(IPC.terminals.onAgentStatus, sessionId, displayAgentState(sessionId, state), seq);
    // Flush any engine-cascade assignment queued while this worker was mid-turn
    // (see `workerInjector`): the moment it lands on idle its next unit's task is
    // safe to inject. Cheap no-op for non-idle states or an empty queue.
    workerInjector.onState(sessionId, state);
    seatRecycler.onState(sessionId, state);
    squadProposalNotifier.onState(sessionId, state);
    squadExecutionService.observeCoordinatorState(sessionId, state);
    wrapUpClose.observe(sessionId, state);
    const session = ptys.getSession(sessionId);
    if (session?.scheduled) scheduler.onAgentStateChanged(sessionId);
    if (session && !session.scheduled && !session.headless) {
      agentSounds.observe(`cli:${sessionId}`, displayAgentState(sessionId, state));
    } else agentSounds.remove(`cli:${sessionId}`);
    if (session) captureNativeRecoverySnapshot(session);
    // DIAGNOSTIC: one warn line per orchestrator status edge, so a missing idle edge is visible in desktop.log.
    observeOrchestratorEdge(teamPlanHandoff, warnLog, sessionId, state, seq, session?.cohort);
    if (state === 'idle' && session) {
      onOrchestratorIdle({
        drainCoordinatorWake: (projectId, executionId, id) => squadExecutionService.drainCoordinatorWake(projectId, executionId, id),
        getExecution: (projectId, executionId) => executionStore.getInProject(projectId, executionId),
        projectPath: (projectId) => store.listProjects().find((candidate) => candidate.id === projectId)?.path,
        onCoordinatorIdle: (ctx) => teamPlanHandoff.onCoordinatorIdle(ctx),
        logError: logMainError
      }, sessionId, session);
    }
    if (session) void transcriptSource.observe(transcriptRefForSession(session));
    if (session?.cohort?.executionId && (state === 'idle' || state === 'blocked')) {
      void squadExecutionService.observeSessionUsage(session.cohort.executionId, sessionId, 'heartbeat').catch((error) =>
        logMainError(`execution usage heartbeat ${sessionId}`, error)
      );
    }
    void teamLifecycleIntegration.onAgentStatus(sessionId, state).catch((error) =>
      logMainError(`team lifecycle status ${sessionId}`, error)
    );
    // Drive the idle-triage add-on off the SAME resolved-state edge: it fires
    // its LLM micro-call only on the transition INTO idle, once per idle spell,
    // and only when the add-on is enabled (it self-gates). Cheap on this hot
    // path — the read + call are fired-and-forgotten inside the service.
    idleTriage.observe(sessionId, state);
    // Drive the held-questions gate off the SAME resolved-state edge: on entering
    // idle/blocked it flushes any BLOCKING question it parked while the agent was
    // working, so the question surfaces the moment the user's input is useful
    // rather than mid-run. Self-gated on the master switch (default ON) and a
    // cheap no-op when nothing is held.
    heldQuestions.observe(sessionId, state);
    // Drive the catch-up-summary add-on off the SAME resolved-state edge: it
    // fires its LLM micro-call on entering idle OR 'blocked', once per spell,
    // and only when the add-on is enabled (it self-gates). Cheap on this hot
    // path — the read + call are fired-and-forgotten inside the service.
    catchUpSummary.observe(sessionId, state);
    // Drive the auto-report linker off the SAME resolved-state edge: on entering
    // idle it re-scans the session's file-touch list for a newly-created report-
    // looking file and links it to the inbox even if the agent never called
    // `inbox_push`. Pure filename heuristic (no LLM spend) — self-gated on the
    // master switch (default ON).
    autoReportLinker.observe(sessionId, state);
    // Drive the Heartbeat feature off the SAME resolved-state edge: on entering
    // idle it arms a delay timer and (for an opted-in, non-background agent)
    // nudges it to continue; on leaving idle it disarms. Self-gated on the
    // master switch + per-session flag, so this is a cheap no-op when off.
    heartbeat.observe(sessionId, state);
    // Drive keep-awake off the SAME edge: a session entering `working` pins the
    // Mac awake; leaving `working` arms the grace release. Self-gated on the
    // config toggle (default ON), so this is cheap when the fleet is idle.
    keepAwake.observe(sessionId, state);
    // Drive auto-close-idle off the SAME resolved-state edge: on entering idle it
    // arms the close timer (for an eligible, non-background, non-delegating
    // agent); on leaving idle it disarms. Self-gated on the master switch, so
    // this is a cheap no-op when the feature is off.
    autoCloseIdle.observe(sessionId, state);
    // Drive the mesh mail-drain off the SAME edge: on entering idle/done, nudge
    // the agent to read any peer mail queued while it was busy (announce-only;
    // the message-log queue stays the source of truth). Cheap no-op when the
    // queue is empty.
    mailDrain.observe(sessionId, state);
    executionDeliveryDrain.observe(sessionId, state);
    // Drive autonomous runs off the SAME edge: nudge an idle member toward the
    // goal (no-op for any session not in a running autonomous run).
    autonomousRuns.observe(sessionId, state);
    // Diagnostic: the debounced state actually pushed to the renderer (drives
    // the dot + Agents tray). Pairs with [notify-hook] to show the full chain.
    console.log(`[agent-status] session=${sessionId.slice(0, 8)} → ${state}`);
  });
  idleTriage.on('triage', (result: IdleTriageResult) => {
    safeSend(IPC.terminals.onIdleTriage, result);
    // Cache the latest verdict so auto-close-idle can decide — at zero token
    // cost — whether to preserve a parked question before a silent close.
    cacheTriage(result);
    // A fresh verdict changes the question text a blocked row shows, so refresh
    // any open popover (cheap; only re-pushes if the card is visible).
    menubar?.refresh();
    console.log(
      `[idle-triage] session=${result.sessionId.slice(0, 8)} → ${result.resolution}` +
        (result.confidence !== undefined ? ` (${result.confidence.toFixed(2)})` : '')
    );
    // Durable twin of the ephemeral "Needs you" badge: a question the agent
    // parked at idle becomes a persistent Follow-up that survives kill/restart.
    // Self-gates on `awaiting-reply` + the config flag + non-background session;
    // dedups per (session) so a steady idle agent yields one open follow-up.
    if (result.resolution === 'awaiting-reply') {
      void followups.createFromIdle(result).catch(err => logMainError('followups createFromIdle', err));
    }
  });
  catchUpSummary.on('summary', (result: CatchUpSummaryResult) => {
    safeSend(IPC.terminals.onCatchUpSummary, result);
    console.log(
      `[catch-up-summary] session=${result.sessionId.slice(0, 8)} ` +
        `trigger=${result.trigger} ok=${result.ok}` +
        (result.ok ? ` (${result.ms}ms)` : result.error ? ` error=${result.error}` : '')
    );
  });
  // Claude's auto-generated task summary (parsed from the idle OSC title) —
  // the renderer adopts it as the tab name unless the user has manually
  // renamed the tab.
  agentStatus.on('title', (sessionId: string, title: string) => {
    cacheSessionTitle(sessionId, title);
    safeSend(IPC.terminals.onTitle, sessionId, title);
  });
  // Live sub-agent (Task tool) count — its own channel + store slice, kept off
  // onAgentStatus so a sub-agent start/stop never rebuilds the status rollup.
  agentStatus.on('subagents', (sessionId: string, count: number) => {
    safeSend(IPC.terminals.onSubagents, sessionId, count);
  });
  // Live per-child sub-agent records (name/type + running/done) — sibling
  // channel to onSubagents; pushes the full child array on each change.
  agentStatus.on('subagentChildren', (sessionId: string, children: SubagentChild[]) => {
    safeSend(IPC.terminals.onSubagentChildren, sessionId, children);
  });
}

async function cloneAndRegisterProject(
  input: { url: string; name?: string },
  _onProgress?: (line: string) => void
): Promise<CloneProjectResult> {
  const base = productServerUrl();
  try {
    const response = await fetch(new URL('api/v1/projects/clone', base), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: input.url, name: input.name })
    });
    const body = await response.json() as {
      ok?: boolean;
      project?: Project;
      path?: string;
      code?: string;
      message?: string;
    };
    if (!response.ok || !body.ok || !body.project) {
      return {
        ok: false,
        code: (body.code === 'DEST_EXISTS' || body.code === 'clone_target_exists' ? 'DEST_EXISTS' : 'CLONE_FAILED') as 'DEST_EXISTS' | 'CLONE_FAILED',
        message: body.message ?? 'Clone failed',
        path: body.path
      };
    }
    templates.rebindProjects();
    personas.rebindProjects();
    teams.rebindProjects();
    libraryStore.rebindProjects?.();
    scheduler.rebindWatchers();
    goals.rebindWatchers();
    followups.rebindWatchers();
    safeSend(
      IPC.projects.onChanged,
      runtimeSupervisor ? await runtimeSupervisor.listProjects() as Project[] : store.listProjects()
    );
    return { ok: true, project: body.project };
  } catch (err) {
    return { ok: false, code: 'CLONE_FAILED', message: String(err) };
  }
}

export async function sendQueuedMessageNow(win: BrowserWindow, threadId: unknown, itemId: unknown): Promise<{ ok: true }> {
  if (typeof threadId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(threadId)
    || typeof itemId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(itemId)) {
    throw new Error('Invalid queued send');
  }
  const peerReview = itemId.startsWith('peer_');
  const base = productServerUrl();
  async function readBounded(path: string): Promise<unknown> {
    const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(5_000) });
    if (!response.ok || !response.body) throw new Error('Queued send is unavailable');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > (peerReview ? 4 * 1024 * 1024 : 128 * 1024)) throw new Error('Queued send details are too large');
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
      if (size > (peerReview ? 4 * 1024 * 1024 : 128 * 1024)) await response.body.cancel().catch(() => {});
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  }
  const threadPath = `api/v1/threads/${encodeURIComponent(threadId)}`;
  const queuePath = `${threadPath}/${peerReview ? 'peer-messages' : 'next-turn'}`;
  async function selectedItem(): Promise<{ id: string; text: string; updatedAt: number; to?: string; from?: string; paused: boolean }> {
    const result = await readBounded(queuePath);
    if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true
      || !('items' in result) || !Array.isArray(result.items)) throw new Error('Queued send is unavailable');
    const item: unknown = result.items.find((entry: unknown) =>
      entry !== null && typeof entry === 'object' && 'id' in entry && entry.id === itemId);
    if (!item || typeof item !== 'object' || !('id' in item) || item.id !== itemId
      || !('status' in item) || !(peerReview ? ['pending'] : ['queued', 'failed']).includes(String(item.status))
      || !('text' in item) || typeof item.text !== 'string'
      || !('updatedAt' in item) || typeof item.updatedAt !== 'number'
      || (peerReview && (!('to' in item) || typeof item.to !== 'string'))) {
      throw new Error('Queued message no longer exists');
    }
    // Only the server's own paused flag can request a resume; the renderer never supplies it.
    return { id: item.id as string, text: item.text as string, updatedAt: item.updatedAt as number,
      paused: peerReview && 'paused' in result && result.paused === true,
      ...(peerReview && 'to' in item ? { to: String(item.to) } : {}),
      ...(peerReview && 'from' in item && typeof item.from === 'string' ? { from: item.from } : {}) };
  }
  const thread = await readBounded(threadPath);
  if (!thread || typeof thread !== 'object' || !('thread' in thread)
    || !thread.thread || typeof thread.thread !== 'object'
    || !('id' in thread.thread) || thread.thread.id !== threadId
    || !('title' in thread.thread) || typeof thread.thread.title !== 'string') {
    throw new Error('Queued send thread is unavailable');
  }
  const item = await selectedItem();
  const preview = (value: string, max: number) => {
    const clean = value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max)}...` : clean;
  };
  const peerConfirm = peerReview ? peerDeliverConfirmation({ text: item.text, from: item.from, to: item.to, paused: item.paused }) : null;
  const confirmation = await dialog.showMessageBox(win, {
    type: 'question', title: peerReview ? (item.paused ? 'Resume thread and deliver peer message?' : 'Deliver peer message?') : 'Send queued message now?',
    message: peerReview ? peerConfirm!.message :`Send queued message to ${preview(thread.thread.title, 80) || 'Untitled thread'}?`,
    detail: peerReview ? peerConfirm!.detail :`Message: ${preview(item.text, 240) || '(no text)'}\n\nThis can override a plugin dispatch wait.`,
    buttons: ['Cancel', peerReview ? (item.paused ? 'Resume and deliver' : 'Deliver') : 'Send now'], defaultId: 0, cancelId: 0, noLink: true
  });
  if (confirmation.response !== 1 || win.isDestroyed()) throw new Error('Send now was cancelled');
  const current = await selectedItem();
  if (current.id !== item.id || current.updatedAt !== item.updatedAt || current.text !== item.text || current.to !== item.to || current.paused !== item.paused) {
    throw new Error('Queued message changed; confirm again');
  }
  const proof = signUiSend(ensureProductServerCredential(), threadId, item.id);
  const response = await fetch(new URL(`${queuePath}/${encodeURIComponent(item.id)}/send`, base), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-zcc-ui-send-proof': proof },
    body: JSON.stringify({ confirmed: true, expectedUpdatedAt: item.updatedAt, ...(item.paused ? { resume: true } : {}) }), signal: AbortSignal.timeout(15_000)
  });
  const result = await response.json() as { ok?: boolean; error?: string; message?: string };
  if (!response.ok || result.ok !== true) throw new Error(result.message ?? result.error ?? 'Send now failed');
  return { ok: true };
}

/* v8 ignore start -- needs the supervised runtime / a real BrowserWindow; createPluginApprovalHandler and showApprovalSheet are unit-tested */
const listApprovalApps = () => runtimeSupervisor ? runtimeSupervisor.listPluginApps() : listPluginAppsFromProductServer();
const showNativeApprovalSheet = (parent: BrowserWindow, view: Parameters<typeof showApprovalSheet>[1], timeoutMs?: number) =>
  showApprovalSheet(parent, {
    ...view,
    theme: resolveTheme(),
    workArea: screen.getDisplayMatching(parent.getBounds()).workAreaSize
  }, (options) => new BrowserWindow(options), timeoutMs);
/* v8 ignore stop */

const pluginApprovalHandler = createPluginApprovalHandler({
  secret: ensureProductServerCredential,
  listApps: listApprovalApps,
  showSheet: showNativeApprovalSheet,
  resolveToolWindow: createToolWindowResolver<BrowserWindow>({
    productServerUrl,
    store,
    localHostId,
    windows,
    mainWindow
  })
});

function registerIpc() {
  const disposeAttachments = registerTerminalAttachmentIpc(safeHandleFromWindow, {
    ptys, localProjects: () => localMetadataStore.listProjects(), localHostId
  });
  app.once('will-quit', disposeAttachments);
  registerInteractionResponseIpc(safeHandleFromWindow, createInteractionResponder({ serverUrl: productServerUrl, secret: ensureProductServerCredential }), {
    listApps: listApprovalApps,
    showSheet: showNativeApprovalSheet
  });
  safeHandleFromWindow(IPC.app.testDesktopNotification, () => inboxNotifications.test(), () => 'failed' as const);
  registerAgentSoundIpc({ handle: safeHandleFromWindow, files: agentSoundFiles,
    volume: () => store.getConfig().agentSoundVolume, showOpenDialog: (win, options) => dialog.showOpenDialog(win, options) });
  /* v8 ignore next -- registered at built-Electron boot; titleBarOverlays.setModalOpen is unit-tested and the IPC round trip is covered by e2e/windows-titlebar-overlay-theme.spec.ts */
  safeHandleFromWindow<[unknown, unknown?], void>(IPC.app.setModalOpen, (win, open: unknown, alpha?: unknown) => titleBarOverlays.setModalOpen(win.id, open === true, alpha), () => undefined);
  safeHandleFromWindow(IPC.uiSend, sendQueuedMessageNow, err => { throw err; });
  /* v8 ignore next -- registered at built-Electron boot; registerThreadSettingsIpc is unit-tested */
  registerThreadSettingsIpc(safeHandleFromWindow as never, {
    serverUrl: productServerUrl,
    secret: ensureProductServerCredential,
    // dialog.showMessageBox is read at call time so e2e can stub it (e2e/sdk/native-dialog.ts).
    confirmFullAccess: (win, request) => win && !win.isDestroyed()
      ? showFullAccessDialog((parent, options) => dialog.showMessageBox(parent, options), win, request)
      : Promise.resolve(false)
  });
  // Plugin buttons with no thread (release actions) get a sheet main draws and signs.
  /* v8 ignore next -- registered at built-Electron boot; createPluginApprovalHandler is unit-tested */
  safeHandleFromWindow(IPC.pluginApprovals.request, pluginApprovalHandler, () => ({ approved: false as const, reason: 'unavailable' as const }));
  /* v8 ignore next -- registered at built-Electron boot; registerPluginViewIpc is unit-tested */
  registerPluginViewIpc(safeHandle, pluginViews);
  registerPluginViewCloseIpc(safeHandleFromWindow, pluginViewCloseGuard, windows);
  registerDeepLinkIpc(safeHandleFromWindow, deepLinks);
  /* v8 ignore next -- registered at built-Electron boot; registerThreadViewIpc is unit-tested */
  registerThreadViewIpc(safeHandle, threadViews);
  registerConnectIpc(safeHandleFromWindow, sharedClient, {
    store, windows, terminals: ptys, serverUrl: productServerUrl, fetch, send: safeSend
  });
  registerDesktopBrowserIpc(desktopBrowserViewManager, {
    broker: desktopBrowserBroker,
    browserImport: browserImportService
  });
  registerIpcFamilies({
    get E2E_TAP_ENABLED() { return E2E_TAP_ENABLED; },
    get MENUBAR_REPLY_MAX_CHARS() { return MENUBAR_REPLY_MAX_CHARS; },
    get activeForegroundSessionId() { return activeForegroundSessionId; },
    set activeForegroundSessionId(value) { activeForegroundSessionId = value; },
    get activeProjectSkillsId() { return activeProjectSkillsId; },
    get adoptLocalSource() { return adoptLocalSource; },
    get agentMessageLog() { return agentMessageLog; },
    get agentRegistry() { return agentRegistry; },
    get agentStatus() { return agentStatus; },
    get displayAgentState() { return displayAgentState; },
    get autoCloseIdle() { return autoCloseIdle; },
    get autonomousRuns() { return autonomousRuns; },
    get boundsControllers() { return boundsControllers; },
    get builtinIds() { return builtinIds; },
    get cancelTeamLaunch() { return cancelTeamLaunch; },
    get catchUpSummary() { return catchUpSummary; },
    get cloneAndRegisterProject() { return cloneAndRegisterProject; },
    get closeSummary() { return closeSummary; },
    get wrapUpClose() { return wrapUpClose; },
    get companion() { return companion; },
    get conversationHistory() { return conversationHistory; },
    get createInteractiveTerminal() { return createInteractiveTerminal; },
    get createLocalExtension() { return createLocalExtension; },
    get createTerminalConfined() { return createTerminalConfined; },
    get diskSpecsById() { return diskSpecsById; },
    get doctor() { return doctor; },
    get emitExtensionsChanged() { return emitExtensionsChanged; },
    get extensionEntries() { return extensionEntries; },
    set extensionEntries(value) { extensionEntries = value; },
    get emitMcpChanged() { return emitMcpChanged; },
    get emitPluginsChanged() { return emitPluginsChanged; },
    get executionArtifacts() { return executionArtifacts; },
    get executionConsentManagement() { return executionConsentManagement; },
    get executionDeliveryDrain() { return executionDeliveryDrain; },
    get exactNativeRecoveryAvailability() { return desktopNativeRecovery.availability; },
    get executionHandoffs() { return executionHandoffs; },
    get executionResumeGrants() { return executionResumeGrants; },
    get executionResumeTokens() { return executionResumeTokens; },
    get executionSources() { return executionSources; },
    get resolveSquadComposerPreview() { return resolveSquadComposerPreview; },
    get previewScheduledTeamLaunch() { return previewScheduledTeamLaunch; },
    get runReviewedScheduledTeamNow() { return runReviewedScheduledTeamNow; },
    get squadProposals() { return squadProposalService; },
    get executionStore() { return executionStore; },
    get exitedSessionStats() { return exitedSessionStats; },
    get extProcessHost() { return extProcessHost; },
    get favoriteAgentKeys() { return favoriteAgentKeys; },
    set favoriteAgentKeys(value) { favoriteAgentKeys = value; },
    get feedNoiseClassifier() { return feedNoiseClassifier; },
    get feedService() { return feedService; },
    get feedStore() { return feedStore; },
    get feedSummary() { return feedSummary; },
    get followups() { return followups; },
    get getTeamLaunch() { return getTeamLaunch; },
    get goals() { return goals; },
    get handleLoudInboxEntry() { return inboxNotifications.append; },
    get heartbeat() { return heartbeat; },
    get hostCommandRelay() { return hostCommandRelay; },
    get inboxStore() { return inboxStore; },
    get inboxReadStore() { return inboxReadStore; },
    get inboxActionRegistry() { return inboxActionRegistry; },
    get planCorrection() { return planCorrection; },
    get inboxSummary() { return inboxSummary; },
    get memoCounters() { return () => microCallMemo.snapshot(); },
    get invalidateLlmReuse() { return invalidateLlmReuse; },
    get isTeamWorkerRestore() { return isTeamWorkerRestore; },
    get keepAwake() { return keepAwake; },
    get admitPtyDispatch() { return admitPtyDispatch; },
    get agentSounds() { return agentSounds; },
    get launchAuthorizedTerminal() { return launchAuthorizedTerminal; },
    get launchAutonomousTeam() { return launchAutonomousTeam; },
    get launchTeam() { return launchTeam; },
    get libraryStore() { return libraryStore; },
    get localProjects() { return () => localMetadataStore.listProjects(); },
    get invalidateLibrary() { return async () => { await runtimeSupervisor?.publishProductEvent('library:changed', []); }; },
    get llmService() { return llmService; },
    get logMainError() { return logMainError; },
    get mainWindow() { return mainWindow; },
    get markRendererReady() { return markRendererReady; },
    get menubar() { return menubar; },
    get menubarPopoverEnabled() { return menubarPopoverEnabled; },
    get openMenubarThread() { return openMenubarThread; },
    get mobileGateway() { return mobileGateway; },
    get moduleRouter() { return moduleRouter; },
    get offLoudInboxAppended() { return offLoudInboxAppended; },
    set offLoudInboxAppended(value) { offLoudInboxAppended = value; },
    get openProjectWindow() { return openProjectWindow; },
    get openNewWindow() { return openNewWindow; },
    leaveProjectWindow: (win, destination) => leaveProjectWindow(windows.get(win.id), destination, rendererUrl()),
    get overseerAudit() { return overseerAudit; },
    get apiErrorResume() { return apiErrorResume; },
    get squadWorkerRestarter() { return squadWorkerRestarter; },
    get squadWorkerRespawner() { return workerRespawner; },
    get workerApiErrorRecovery() { return workerApiErrorRecovery; },
    get packAndInstallLocal() { return packAndInstallLocal; },
    get pendingWhatsNew() { return pendingWhatsNew; },
    set pendingWhatsNew(value) { pendingWhatsNew = value; },
    get permissionBroker() { return permissionBroker; },
    get personas() { return personas; },
    get personaTeamRegistry() { return personaTeamRegistry; },
    get projectPathToOptions() { return projectPathToOptions; },
    get promptRegistry() { return promptRegistry; },
    get ptys() { return ptys; },
    get quickPrompts() { return quickPrompts; },
    get readLiveSessionStats() { return readLiveSessionStats; },
    get refreshTitleBarOverlays() { return titleBarOverlays.refresh; },
    refreshWorkspaceVibrancy,
    get registerExtensionProject() { return registerExtensionProject; },
    get reportTeamTask() { return reportTeamTask; },
    get resolveTheme() { return resolveTheme; },
    get resolveWorktreeForRequest() { return resolveWorktreeForRequest; },
    get resolvedAppVersion() { return resolvedAppVersion; },
    get restoreCapabilities() { return restoreCapabilities; },
    getAuthoritativeProjectSettings,
    resolveFrameworkPersona,
    isWithinTrustedWorkspace,
    finishedRetention,
    get restoreSquadWorktreeFollowUpClaim() { return squadFollowUpClaims.restoreClaim; },
    get restorePrincipal() { return restorePrincipal; },
    get runDiskSync() { return runDiskSync; },
    productServerCredential: ensureProductServerCredential,
    get runtimeSupervisor() { return runtimeSupervisor; },
    ensureMainWindowReady,
    get safeHandle() { return safeHandle; },
    get safeHandleFromWindow() { return safeHandleFromWindow; },
    get safeSend() { return safeSend; },
    get sanitizeRendererTerminalRequest() { return sanitizeRendererTerminalRequest; },
    get savedStore() { return savedStore; },
    get scheduleGroups() { return scheduleGroups; },
    get scheduler() { return scheduler; },
    get setActiveProjectSkillsWatcher() { return setActiveProjectSkillsWatcher; },
    get showMainWindow() { return showMainWindow; },
    sendToMainWindow,
    get skillBundles() { return skillBundles; },
    get squadExecutionService() { return squadExecutionService; },
    get squadWorktreeAction() { return squadWorktreeRuntime.squadWorktreeAction; },
    get retirePlanHandoff() { return retirePlanHandoff; },
    get sshHostProviderRegistry() { return sshHostProviderRegistry; },
    get stampFeedEvent() { return stampFeedEvent; },
    get startTeamJobFromUi() { return startTeamJobFromUi; },
    get stopAutonomousRun() { return stopAutonomousRun; },
    get suggestionsStore() { return suggestionsStore; },
    get syncCompanionMenu() { return syncCompanionMenu; },
    get teams() { return teams; },
    get teamLifecycle() { return teamLifecycle; },
    squadMemberStatus: threadId => {
      const status = modernMemberStatus.get(threadId);
      // Give the coordinator the first opportunity to respond. The original
      // approval card remains available and the board resurfaces it on timeout.
      return status?.offeredTo && status.commandReview && Date.now() - status.commandReview.createdAt < 60_000
        ? { ...status, hasPendingInteraction: false } : status;
    },
    get templates() { return templates; },
    get terminateSession() { return terminateSession; },
    get tray() { return tray; },
    get updater() { return updater; },
    get usageService() { return usageService; },
    get voiceService() { return voiceService; },
    get windows() { return windows; },
    get worktreeBySession() { return worktreeBySession; },
    get worktreeInUse() { return worktreeInUse; },
  } as IpcCtx, namedChecksSettings);
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const appName = 'Zana';
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? ([
          {
            label: appName,
            submenu: [
              { role: 'about' as const, label: `About ${appName}` },
              { type: 'separator' as const },
              {
                label: 'Settings…',
                accelerator: 'Cmd+,',
                // Display the hint only — the renderer's capture-phase keydown
                // handler (shortcuts.ts) owns this chord. Without this, the
                // native accelerator AND the JS handler both fire on one press.
                registerAccelerator: false,
                click: () => sendToFocused('app:openSettings')
              },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const }
            ]
          }
        ] satisfies Electron.MenuItemConstructorOptions[])
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New Window',
          click: (_item, window) => openNewWindow(window && windows.get(window.id)?.win)
        },
        {
          label: 'New Tab',
          accelerator: 'CmdOrCtrl+T',
          // Hint only; shortcuts.ts owns the keystroke (see Settings… above).
          registerAccelerator: false,
          click: () => sendToFocused('app:newClaudeTab')
        },
        {
          label: 'Reopen Closed Tab',
          accelerator: 'CmdOrCtrl+Shift+T',
          registerAccelerator: false,
          click: () => sendToFocused('app:reopenTab')
        },
        { type: 'separator' },
        {
          label: 'Close Tab',
          accelerator: 'CmdOrCtrl+W',
          registerAccelerator: false,
          click: () => sendToFocused('app:closeTab')
        }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle', accelerator: 'CmdOrCtrl+Shift+V' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Toggle Terminals / Explorer',
          accelerator: 'CmdOrCtrl+B',
          registerAccelerator: false,
          click: () => sendToFocused('app:toggleProjectView')
        },
        {
          label: 'Toggle Inbox',
          accelerator: 'CmdOrCtrl+I',
          registerAccelerator: false,
          click: () => sendToFocused('app:toggleInbox')
        },
        {
          label: 'Command Palette…',
          accelerator: 'CmdOrCtrl+P',
          registerAccelerator: false,
          click: () => sendToFocused('app:openPalette')
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        ...zoomMenuItems(process.platform, focusedAppWindow),
        { type: 'separator' },
        fullscreenMenuItem(isMac)
      ]
    },
    {
      // role 'window' makes this the macOS windows menu, which lists open windows.
      label: 'Window',
      role: 'window',
      submenu: [
        { role: 'minimize' },
        companionHost.menuItem(),
        { role: 'zoom' },
        ...windowMenuTail(isMac)
      ]
    },
    {
      role: 'help',
      submenu: [
        {
          label: 'Keyboard Shortcuts',
          accelerator: 'CmdOrCtrl+/',
          registerAccelerator: false,
          click: () => sendToFocused('app:openShortcuts')
        },
        { type: 'separator' },
        {
          label: 'Report a bug',
          click: () => void shell.openExternal(REPORT_BUG_URL)
        },
        {
          label: 'View on GitHub',
          click: () => shell.openExternal('https://github.com/salesforce/zana')
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Single-instance gate. Every instance binds the SAME fixed control socket and
// token (`~/.zcc/control.sock` / `.control.token`) and owns the SAME shared
// JSON under `~/.zcc` — so a second launch would re-bind the socket, rewrite
// the token (last-writer-wins, leaving the `zcc` CLI talking to a random
// instance), run a rival scheduler, and race writes to projects.json/inbox.
// The architecture assumes a single owner of the data dir; enforce it. A second
// launch hands its intent to the primary (focus the window) and quits before it
// can boot any of that machinery. Acquired here, before the control plane binds,
// the scheduler loads, and the first window opens.
//
// DEV EXCEPTION: when running unpackaged (`npm start` / electron-vite dev) we
// skip the gate so a dev build can run alongside the installed app — the common
// case of building/testing ZCC from *inside* the packaged ZCC. This is a
// dev-only convenience; the two instances still share `~/.zcc`, so the usual
// hazards (control-socket steal, rival scheduler, racing writes to the shared
// JSON) apply to the dev session. The shipped (packaged) build KEEPS the gate,
// so end users still get the single-owner guarantee.
//
// Deep links: a dev run that pins its own userData under ZCC_DATA_DIR (`pnpm dev`)
// also takes the lock, so `pnpm dev:open-link` forwards its argv to the running
// dev app instead of starting a second one. Locks are per-userData, so an
// installed app and isolated E2E runs never see each other. See deep-link-host.ts.
const deepLinkChannel = resolveDeepLinkChannel({ isPackaged: app.isPackaged, env: process.env });
const deepLinks = createDeepLinkHost({
  channel: deepLinkChannel,
  logError: logMainError,
  deliver: async (delivery) => {
    if (!await ensureMainWindowReady()) throw new Error('main window did not become ready');
    showMainWindow();
    const win = unscopedWindow();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) throw new Error('main window is unavailable');
    win.webContents.send(IPC.deepLinks.onLink, delivery);
  }
});
const deepLinkRegistration = registerDeepLinkScheme({
  channel: deepLinkChannel,
  isPackaged: app.isPackaged,
  platform: process.platform,
  env: process.env,
  execPath: process.execPath,
  appEntry: process.argv[1] ? resolve(process.argv[1]) : undefined,
  setAsDefaultProtocolClient: (scheme, execPath, args) => app.setAsDefaultProtocolClient(scheme, execPath, args),
  log: (message) => console.warn(`[zcc] ${message}`)
});
if (deepLinkRegistration === 'failed') logMainError('deepLink.register', `could not register ${deepLinkChannel.scheme}://`);
// Subscribed once at module init, never in createWindow(). macOS delivers
// `open-url` (possibly before ready); Windows/Linux deliver argv to the first
// process (cold start) or to `second-instance` (lock holder).
app.on('open-url', (event, url) => {
  event.preventDefault();
  deepLinks.submitOsLink(url);
});
deepLinks.submitArgv(process.argv.slice(1));
if (!wantsSingleInstanceLock({ isPackaged: app.isPackaged, env: process.env })) {
  app.on('second-instance', (_event, argv) => {
    deepLinks.submitArgv(argv);
    showMainWindow();
  });
  app.whenReady().then(bootstrap);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    // A duplicate launch (Dock, Finder, `open -a`) just surfaces the existing
    // window instead of spawning a rival process. A link in its argv is routed.
    deepLinks.submitArgv(argv);
    showMainWindow();
  });
  app.whenReady().then(bootstrap);
}

let startupState: StartupState = { mode: 'ready' };
let startupStateIpcRegistered = false;
let startupRetry: Promise<StartupState> | null = null;
let normalBootstrapStarted = false;
let e2eRepairInjected = false;

function migrationDataDir(): string {
  // Deterministic boot-path fixture. Inert unless existing E2E gate is armed;
  // one-shot behavior lets repair screen exercise real retry path.
  if (E2E_TAP_ENABLED && process.env.ZCC_E2E_STARTUP_REPAIR_ONCE === '1' && !e2eRepairInjected) {
    e2eRepairInjected = true;
    throw new MigrationRepairRequiredError('e2e-repair-once');
  }
  return resolveZccDataDir(process.env, app.getPath('home'));
}

function registerStartupStateIpc(): void {
  if (startupStateIpcRegistered) return;
  startupStateIpcRegistered = true;
  app.on('activate', () => {
    // Repair mode never reaches normal bootstrap, so window lifecycle belongs
    // beside startup IPC rather than normal services.
    companionHost.onAppOpened();
    if (startupState.mode !== 'repair-required' && sharedClient.showSelected()) return;
    if (!unscopedWindow()) createWindow(undefined, startupState.mode === 'repair-required');
    else showMainWindow();
  });
  ipcMain.handle(IPC.startup.state, () => startupState);
  ipcMain.handle(IPC.startup.retry, () => {
    if (startupState.mode !== 'repair-required') return startupState;
    if (!startupRetry) {
      startupRetry = runStartupMigration().finally(() => {
        startupRetry = null;
      });
    }
    return startupRetry;
  });
  ipcMain.handle(IPC.startup.diagnostics, async () => {
    if (startupState.mode !== 'repair-required') return { ok: false };
    const migrationDir = join(migrationDataDir(), 'harness-routing-migration');
    const error = await shell.openPath(existsSync(migrationDir) ? migrationDir : migrationDataDir());
    return { ok: error === '' };
  });
  ipcMain.handle(IPC.startup.quit, () => {
    if (startupState.mode === 'repair-required') app.quit();
  });
}

async function runStartupMigration(): Promise<StartupState> {
  startupState = await runStartupGate({
    migrate: () => runHarnessRoutingMigration(migrationDataDir()),
    launchNormal: bootstrapNormal,
    onRepairRequired: (state) => {
      startupState = state;
      logMainError('startup migration', 'repair required');
      if (!unscopedWindow()) createWindow(undefined, true);
      else showMainWindow();
    }
  });
  // Main owns this transition because the repair file URL is no longer
  // trusted after the loopback origin is installed. Dev needs a remount too.
  const win = unscopedWindow();
  if (startupState.mode === 'ready' && win && !win.isDestroyed() && startupDocuments.has(win)) {
    const url = rendererUrl();
    if (url) {
      startupDocuments.delete(win);
      void win.loadURL(url);
    }
  }
  // The repair screen paints --bg-base and the app shell it reloads into paints
  // --inset-chrome, so the caption buttons follow the startup state. A window
  // still in repair keeps --bg-base.
  titleBarOverlays.refresh();
  return startupState;
}

async function bootstrap() {
  markStartup('ready');
  // Before any window (including the repair window) so none misses a flip.
  stopTitleBarOverlayTheme ??= titleBarOverlays.bind();
  registerStartupStateIpc();
  await runStartupMigration();
}

async function bootstrapNormal() {
  if (normalBootstrapStarted) return;
  normalBootstrapStarted = true;
  markStartup('migrated');
  await registerGoogleCalendarBroker(app, electronZccDataDir(), sharedClient);
  // Repair PATH before reconciliation shells out to tmux or any PTY, opener
  // or scheduler can spawn. Finder/Dock launches can omit Homebrew paths.
  markStartup('path-start');
  ensureProcessPath();
  markStartup('path-ready');
  try {
    try {
      await launchLedger.reconcileStartup({
        consumeConsent: (reservationId) => executionConsentStore.consume(reservationId),
        // Capability-owned tmux sessions get renderer restore's bounded grace window.
        // This instance's unclaimed capabilities are reconciled after the grace window.
        reapSession: (sessionId) => restoreCapabilities.findSession(sessionId)
          ? Promise.resolve()
          : killLocalTmuxSession(sessionId)
      });
    } finally {
      await recoverSquadStateAtBoot({ squadFollowUpClaims, squadWorktreeRuntime, squadExecutionService, planCorrection, logError: logMainError });
      await squadProposalService.sweepExpired().catch((error) => logMainError('squad proposals sweepExpired', error));
      const sweepStaged = () => squadProposalService.sweepStaged().catch((error) => logMainError('squad proposals sweepStaged', error));
      await sweepStaged();
      // Registered once at init (bootstrap runs once) and cleared in before-quit (Rule 3).
      if (!squadStagingSweepTimer) {
        squadStagingSweepTimer = setInterval(() => { void sweepStaged(); }, SQUAD_STAGING_SWEEP_INTERVAL_MS);
        squadStagingSweepTimer.unref?.();
      }
    }
  } catch (error) {
    // A corrupt recovery record must surface the repair flow, not permanently
    // consume the one-shot bootstrap latch.
    normalBootstrapStarted = false;
    throw error;
  }
  markStartup('reconciled');
  // Arm the e2e observability tap FIRST (before registerIpc/wireBridgeListeners
  // below) so the very first main→renderer push and log is captured. No-op unless
  // ZCC_E2E was set at boot. See test-tap.ts / the E2E_TAP_ENABLED gate.
  if (E2E_TAP_ENABLED) {
    testTap.enable();
    (globalThis as { __zccDesktopBrowserBroker?: typeof desktopBrowserBroker }).__zccDesktopBrowserBroker =
      desktopBrowserBroker;
  }
  // The claude-cli provider was constructed at module-eval (above), before the
  // data dir was guaranteed present. Re-bind it now that the store can resolve
  // its config so a custom `claudeBinary` takes effect this session (not just
  // after the next config:set / restart).
  rebuildProviders();
  // Backfill a palette color onto any project that predates color
  // auto-assignment, so every project (and its agents) is color-marked from
  // the first render. Idempotent and cheap once all projects are colored.
  store.backfillProjectColors();
  // Apply branding before any window opens so the dock + About panel pick it up.
  app.setName('Zana');
  // Explicitly claim the Dock (a "regular" foreground app) at boot; re-asserted
  // on every window surface via `showMainWindow` so it also recovers if the
  // policy drifts to accessory mid-session (see `claimDock`).
  claimDock();
  const iconPath = productIconPath();
  applyDockIcon();
  app.setAboutPanelOptions({
    applicationName: 'Zana',
    applicationVersion: app.getVersion(),
    version: app.getVersion(),
    copyright: '© 2026 Salesforce, Inc.',
    credits: ABOUT_CREDITS,
    website: 'https://github.com/salesforce/zana',
    iconPath: iconPath ?? undefined
  });
  buildAppMenu();
  registerIpc();
  // Register Quick Agent before the first warmup. This also migrates,
  // creates and pre-trusts the scratch root through ensureScratchRoot().
  try {
    store.ensureQuickAgentProject();
  } catch (err) {
    logMainError('ensureQuickAgentProject', err);
  }
  // Read one registry snapshot after the boot-time repairs. Only locally
  // owned projects are eligible for discovery. The managers receive the full
  // list, and their persistence adapters revalidate ownership on every load.
  const startupProjects = store.listProjects();
  const warmupProjects = localMetadataProjects(startupProjects, localHostId());
  const warmupConfig = store.getConfig();
  try {
    const openCodeProvider = providerFor('opencode');
    if (openCodeProvider.discoverModelTargets) {
      const probeCwd = selectOpenCodeProbeCwd({
        lastProjectId: warmupConfig.lastProjectId,
        projects: warmupProjects,
        pathExists: existsSync,
        ensureScratchRoot: () => store.ensureScratchRoot()
      });
      void reconcileOpenCodeStartupRouting(probeCwd, {
        snapshot: () => store.snapshotConfig(),
        replaceConfig: (next, expectedHash) => store.replaceConfig(next, expectedHash),
        discoverLiveModels: (input) => openCodeProvider.discoverModelTargets!(input),
        catalogModels: openCodeProvider.adapter.descriptor.targets?.models
      }).then((result) => {
        if (result.outcome === 'cas-give-up') {
          logMainError('reconcileOpenCodeStartupRouting', new Error(`cas-give-up cwd=${probeCwd}`));
        }
      }).catch((err) => logMainError('reconcileOpenCodeStartupRouting', err));
    }
  } catch (err) {
    logMainError('reconcileOpenCodeStartupRouting', err);
  }
  for (const registration of HARNESS_REGISTRATIONS) {
    if (!registration.discoverAgentDescriptors) continue;
    const profile = registration.defaultProfileId ?? registration.profiles[0]?.id;
    if (!profile) continue;
    for (const project of warmupProjects) {
      if (project.remote) continue;
      void registration.discoverAgentDescriptors({
        profile,
        cwd: project.path,
        config: warmupConfig,
        refresh: false
      });
    }
  }
  scheduler.setDeps({
    ptys,
    inspectWorkerLaunch,
    launchTerminal: launchBackgroundTerminal,
    store,
    persistence: new ProjectRecordStore({
      kind: 'schedules', projects: () => store.listProjects(),
      primaryHostId: () => localHostId(),
      request: request => {
        if (!runtimeSupervisor) return Promise.reject(new Error('Project metadata requires the product runtime'));
        return runtimeSupervisor.projectMetadata(request);
      },
      validate: validateScheduleFile,
      local: { list: listAllSchedules, read: readSchedule, save: saveSchedule, remove: deleteSchedule },
      log: (projectId, error) => logMainError(`schedule metadata ${projectId}`, error)
    }),
    inbox: inboxStore,
    logger: logMainError,
    getPendingSubagentCount: (sessionId) => agentStatus.subagents(sessionId),
    isLocallyIdle: (session) => !isTrueSshRemoteSession(session) && !apiErrorResume.restedOnApiError(session.id) &&
      agentStatus.isCurrentlyIdle(session.id),
    resolvePersona: (id) => personas.list().find((p) => p.id === id),
    ...scheduledSquadTrigger(startTriggeredSquad, executionStore, (args) => {
      const preview = reviewedSchedulePreviews.get(args.schedule.id);
      if (!preview) return;
      reviewedSchedulePreviews.delete(args.schedule.id);
      retainPendingSquadPreview(`schedule:${args.schedule.id}:${args.runId}`, preview);
    })
  });
  await scheduler.loadAll(startupProjects);
  // Watch schedule dirs so a skill- or hand-authored schedule file goes live
  // without restart. Self-writes (run-history churn) are suppressed internally.
  scheduler.startWatching();
  // Goal loop: same lifetime + injection pattern as the scheduler. The evaluator
  // reuses the LLM micro-call layer (builtin:goal-evaluator) and the same
  // transcript reader idle-triage uses. `active` goals auto-resume on boot.
  goals.setDeps({
    ptys,
    inspectWorkerLaunch,
    launchTerminal: launchBackgroundTerminal,
    store,
    persistence: new ProjectRecordStore({
      kind: 'goals', projects: () => store.listProjects(),
      primaryHostId: () => localHostId(),
      request: request => {
        if (!runtimeSupervisor) return Promise.reject(new Error('Project metadata requires the product runtime'));
        return runtimeSupervisor.projectMetadata(request);
      },
      validate: validateGoalFile,
      local: { list: listAllGoals, save: saveGoal, remove: deleteGoal },
      log: (projectId, error) => logMainError(`goals metadata ${projectId}`, error)
    }),
    inbox: inboxStore,
    logger: logMainError,
    resolvePersona: (id) => personas.list().find((p) => p.id === id),
    readLastTurn: (ref) => transcriptSource.readLastTurn(ref),
    runEvaluator: (vars, dedupeKey) => {
      const entry = promptRegistry.get('builtin:goal-evaluator');
      if (!entry) {
        return Promise.resolve({
          ok: false,
          text: '',
          error: 'no goal-evaluator prompt',
          provider: 'claude-cli',
          ms: 0
        });
      }
      return llmService.run(
        entry,
        {
          statement: vars.statement,
          criteria: vars.criteria,
          lastTurn: vars.lastTurn,
          report: vars.report
        },
        `goal-eval:${dedupeKey}`
      );
    },
    ...goalSquadTrigger(startTriggeredSquad, executionStore)
  });
  await goals.loadAll(startupProjects);
  goals.startWatching();
  // Follow-ups: same lifetime + injection pattern, minus any loop. `getSession` /
  // `resolveProjectForSession` let the idle-triage bridge attribute a parked
  // question to the right project and skip background sessions.
  followups.setDeps({
    store,
    persistence: new ProjectRecordStore({
      kind: 'followups', projects: () => store.listProjects(),
      primaryHostId: () => localHostId(),
      request: request => {
        if (!runtimeSupervisor) return Promise.reject(new Error('Project metadata requires the product runtime'));
        return runtimeSupervisor.projectMetadata(request);
      },
      validate: validateFollowUpFile,
      local: { list: listAllFollowUps, save: saveFollowUp, remove: deleteFollowUp },
      log: (projectId, error) => logMainError(`followups metadata ${projectId}`, error)
    }),
    inbox: inboxStore,
    logger: logMainError,
    getSession: (sessionId) => {
      const s = ptys.getSession(sessionId);
      return s ? { scheduled: s.scheduled, headless: s.headless } : null;
    },
    resolveProjectForSession: (sessionId) => ptys.getSession(sessionId)?.projectId,
    // Host-resolve resume coords from the live pty (Rule 1) so an agent/idle
    // follow-up carries a reopen target that survives its tab — the durable twin
    // of the inbox's `resolveOrigin`. Null for a gone/non-resumable session; the
    // follow-up is then stamped without coords and answers degrade to a fresh
    // spawn.
    resolveResume: (sessionId) => {
      const s = ptys.getSession(sessionId);
      if (!s) return null;
      return {
        claudeSessionId: s.claudeSessionId,
        profile: s.profile,
        personaId: s.personaId,
        cwd: s.cwd
      };
    },
    followupsFromIdle: () =>
      store.getConfig().followupsFromIdle ?? store.getConfig().idleTriageEnabled === true
  });
  await followups.loadAll(startupProjects);
  followups.startWatching();
  // macOS menu-bar presence for the scheduler: live schedule list, a
  // running-count badge, and show/quit controls. Reads the same scheduler +
  // pty state the window does. Non-fatal if it fails to start.
  try {
    // Frameless-card popover (macOS). Built unconditionally so a runtime flag
    // flip needs no relaunch, but the tray only routes to it when
    // `menubarPopoverEnabled()` is true; otherwise the native menu path runs.
    menubar = new MenubarController({
      ptys,
      scheduler,
      agentStatus,
      projectName: (id) => store.listProjects().find((p) => p.id === id)?.name ?? 'project',
      projectColor: (id) => store.listProjects().find((p) => p.id === id)?.color,
      isFavorite: (sessionId) => {
        const s = ptys.getSession(sessionId);
        if (!s) return false;
        return favoriteAgentKeys.has(s.claudeSessionId ?? sessionId);
      },
      // Cheap in-memory read of the cached idle-triage verdict (what a blocked
      // agent is waiting for), for the popover's light-interaction rows. No LLM/
      // fs cost on the hot snapshot path (Rule 5).
      triage: (sessionId) => lastTriageBySession.get(sessionId) ?? null,
      listThreads: listMenubarThreads,
      onThreadsChanged: (listener) => runtimeSupervisor?.onMenubarThreadsChanged(listener) ?? (() => {}),
      theme: () => resolveTheme(),
      commandCenterEnabled: companionEnabled,
      preloadPath: join(__dirname, '../preload/index.js'),
      logger: logMainError
    });
    companion = createCompanionController(process.platform, {
      ptys,
      scheduler,
      agentStatus,
      inboxStore,
      store,
      triageCache: lastTriageBySession,
      listThreads: listMenubarThreads,
      runtime: () => runtimeSupervisor,
      windows,
      ensureMainWindowReady,
      openThread: openMenubarThread,
      theme: resolveTheme,
      isEnabled: companionEnabled,
      showMainWindow,
      e2e: E2E_LAUNCH,
      sendToApp: sendToMainWindow,
      preloadPath: join(__dirname, '../preload/index.js'),
      logger: logMainError
    });
    companion?.start();
    tray = new TrayController({
      scheduler,
      ptys,
      agentStatus,
      projectName: (id) => store.listProjects().find((p) => p.id === id)?.name ?? 'project',
      iconPath,
      showWindow: showMainWindow,
      focusSession: (sessionId, projectId) => {
        showMainWindow();
        void sendToMainWindow('app:focusSession', sessionId, projectId);
      },
      openScheduler: (taskId) => void sendToMainWindow('app:openScheduler', taskId),
      popover: menubar,
      popoverEnabled: menubarPopoverEnabled,
      commandCenter: { enabled: companionEnabled, enter: companionHost.enter },
      logger: logMainError
    });
    tray.start();
  } catch (err) {
    logMainError('tray.start', err);
  }
  // Wake-from-sleep can leave many schedules well past their armed delay.
  // loadAll only re-arms a schedule whose file changed, so overdue timers fire
  // on their own right after wake (the scheduler's global limit keeps that
  // from becoming a stampede) and each late fire records what was missed.
  try {
    powerMonitor.on('resume', () => {
      // Sleep/wake is the documented trigger for a lost node-pty `onExit`
      // (child reaped by the OS while asleep) — reap immediately rather than
      // waiting for the next PTY_REAP_INTERVAL_MS tick or schedule fire, so a
      // long sleep can't accumulate leaked ptmx fds.
      ptys.reapDeadSessions();
      void scheduler.loadAll(store.listProjects()).catch(error => logMainError('scheduler wake', error));
      // Tell the renderer the machine woke, so it can re-attach remote tabs whose
      // local `ssh` proxy died during sleep. The renderer owns tab authority
      // (mirrors the restore design), so main only fires the signal — it decides
      // WHICH tombstones to reconnect and calls terminals:reconnectRemote back.
      safeSend(IPC.terminals.onWake);
    });
  } catch (err) {
    logMainError('powerMonitor.resume', err);
  }
  templates.start();
  quickPrompts.start();
  promptRegistry.start();
  personas.start();
  teams.start();
  projectCatalogs.start();
  libraryStore.start?.();
  skillBundles.start();
  scheduleGroups.start();
  startSkillsWatchers();
  // Hot-reload watcher for ~/.zcc/extensions (Rule #3 — init once here, NOT in
  // createWindow which re-runs). Picks up installs/upgrades/removals live.
  startExtensionsWatcher();
  // Copy the global zcc-cli skill into ~/.claude/skills so agents outside ZCC
  // can drive the CLI. Other product skills stay in builtin-skills/ and are
  // injected at thread spawn. Same roster the "Reload skills & MCP" button
  // re-runs (skill-installer.ts `BUNDLED_SKILLS`).
  redeployBundledSkills(logMainError).catch((err) =>
    logMainError('redeployBundledSkills', err)
  );
  // Boot app modules. P3-A two-tier split (tier on PROVENANCE):
  //   - built-in MAIN_MODULES → in-process moduleHost (trusted).
  //   - runtime DISK extensions → one `utilityProcess` each; their setup()/
  //     capabilities run in that child, NEVER in main. So untrusted disk code
  //     no longer touches the BrowserWindow / app state / sibling modules, and a
  //     crash/hang is isolated. (Residual: the child is still Node, so it can
  //     `import('node:child_process')` itself — P3-B brokers + a denylist close
  //     that. P3-A delivers process + crash isolation + a controlled RPC surface.)
  // Built-ins boot first and independently so a disk-ext failure can't touch
  // them; each child spawn is isolated so one bad ext doesn't break boot/others.
  moduleHost
    .setupAll(MAIN_MODULES)
    .catch((e) => logMainError('moduleHost.setupAll', e))
    .finally(() => {
      // Load the consent map before discovery so only CONSENTED disk exts spawn.
      readConsentMap()
        .then((m) => {
          consentMap = m;
        })
        // Reseed bundled extensions BEFORE discovery so a newer shipped version
        // (or a fresh install) is the one discovery picks up — users never stay
        // stuck on a stale ~/.zcc copy. Best-effort: never blocks boot.
        .then(() =>
          seedBundledExtensions((ctx, info) => {
            if (info instanceof Error) logMainError(ctx, info);
            else console.log(`[main] ${ctx}: ${typeof info === 'string' ? info : ''}`);
          })
        )
        // Opt-in remote-update channel: stage any newer compatible release into
        // ~/.zcc/extensions BEFORE the sync discovers + spawns it. A no-op unless
        // ~/.zcc/extension-registry.json is enabled + HTTPS (never reaches the
        // network by default). Permission-widening updates return needs-consent
        // and are NOT applied — logged for the user to approve in-app. Discovery
        // needs the installed ids; do a cheap discover-only pass first.
        .then(() => loadExtensions({ log: logMainError, reservedIds: builtinIds }))
        .then(async ({ entries, modules }) => {
          await moduleHost.setupAll(modules);
          return maybeCheckRemoteUpdates(
            entries.map((e) => e.id),
            logMainError
          ).then((outcomes) => {
            for (const o of outcomes) {
              if (o.status === 'updated') {
                console.log(`[main] extension update: ${o.id} ${o.fromVersion ?? '∅'} → ${o.toVersion}`);
              } else if (o.status === 'needs-consent') {
                console.log(
                  `[main] plugin update held: ${o.id} → ${o.toVersion}`
                );
              }
            }
          });
        })
        // Boot is just "rescan with empty prev + empty live" — runDiskSync spawns
        // every desired spec and tears down nothing, exactly as the old inline
        // block did, and now also picks up any staged remote update.
        .then(() => runDiskSync())
        .catch((err) => logMainError('loadExtensions', err));
    });
  // Boot the local MCP server, then plumb its URL into PtyManager so any
  // claude-family terminal spawns get `ZCC_MCP_URL` injected. Errors here
  // are logged but non-fatal — the app still works without inbox push.
  const remoteFsDeps = () => ({
    findRemote: (id: string) => {
      const project = store.listProjects().find((p) => p.id === id);
      if (!project?.remote) return null;
      return stampedProjectRemote(project, store.getConfig().remoteDefaultPath) ?? project.remote;
    },
    defaultPath: store.getConfig().remoteDefaultPath,
    resolveRoot: fsRemoteRoot,
    exec: fsExecRemote,
    readFile: fsReadFileRemote,
    writeFile: fsWriteFileRemote,
    createFile: fsCreateFileRemote,
    listDir: fsListDirRemote,
    glob: fsGlobRemote,
    grep: fsGrepRemote
  });
  await startMcpServer({
    // OpenCode bakes this URL into process config. Persist the selected port so
    // tmux-surviving agents reconnect to the new main process after an app restart.
    port: readMcpPort(mcpPortFile),
    inboxStore,
    suggestionsStore,
    previewFile: async ({ threadId, projectId, source, path, lineNumber, view }) => {
      const response = await fetch(new URL(`api/v1/threads/${encodeURIComponent(threadId)}/open`, productServerUrl()), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId,
          file: { source, path, lineNumber, ...(view === 'changes' ? { view } : {}) }
        })
      });
      const body = await response.json() as {
        delivered?: number;
        path?: string;
        source?: 'workspace' | 'thread-storage';
        message?: string;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(body.message ?? body.error ?? 'preview failed');
      }
      return {
        delivered: typeof body.delivered === 'number' ? body.delivered : 0,
        path: body.path ?? path,
        source: body.source ?? source
      };
    },
    runInTerminal: async ({ threadId, projectId, command, title }) => {
      const response = await fetch(new URL(`api/v1/threads/${encodeURIComponent(threadId)}/open`, productServerUrl()), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId,
          terminal: { command, title }
        })
      });
      const body = await response.json() as {
        delivered?: number;
        command?: string | null;
        title?: string | null;
        message?: string;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(body.message ?? body.error ?? 'terminal open failed');
      }
      return {
        delivered: typeof body.delivered === 'number' ? body.delivered : 0,
        command: body.command ?? command,
        title: body.title ?? title
      };
    },
    inAppAgentTerminalsEnabled: () => store.getConfig().inAppAgentTerminalsEnabled === true,
    // Suppress-while-working gate for BLOCKING inbox questions (default ON). The
    // inbox tools call `heldQuestions.maybeHold(...)` at push time; a held
    // question surfaces later on the agent's idle/blocked edge (Rule 1: the gate
    // reads the live agent-status tracker, never renderer/agent-supplied state).
    heldQuestions,
    projects: {
      get: (id: string) => store.listProjects().find((p) => p.id === id) ?? null
    },
    // A scheduled session's Stop hook pinged back — the agent finished its
    // turn. The scheduler stamps the run as finished (so the UI stops showing
    // "running"), and, for auto-close tasks, closes the pty as an *expected*
    // close so the run logs success rather than a kill-signal error. Non-
    // scheduled sessions (or any we can't match) fall back to a plain expected
    // close so nothing regresses.
    onStopHook: (projectId: string, sessionId: string) => {
       ptyLifecycle.turnFinished(sessionId, projectId);
       // A lifecycle Stop is the authoritative end of an interactive turn. The
       // tracker keeps fallback behaviour for harnesses that never send one.
       agentStatus.turnFinished(sessionId);
       const turnCohort = ptys.getSession(sessionId)?.cohort;
       if (turnCohort?.executionId && turnCohort.role === 'worker' && turnCohort.slotId) void squadExecutionService.recordWorkerTurn(turnCohort.executionId, turnCohort.slotId, sessionId).catch((error) => logMainError(`execution worker turn ${sessionId}`, error));
       wrapUpClose.onTurnFinished(sessionId);
       apiErrorResume.cancel(sessionId);
       disarm(apiErrorDispatchCtx, sessionId);
       void scheduler.onAgentFinished(sessionId).catch(error => logMainError('scheduler Stop', error));
      // A goal worker finishing its turn is the trigger to evaluate + branch
      // (achieved / re-spawn / escalate). No-op for non-goal sessions.
      void goals.onAgentFinished(sessionId).catch(error => logMainError('goal finish', error));
       // A blocked overlay wins over turn completion. The next UserPromptSubmit
       // callback begins a new turn and clears it; clearing here would turn an
       // unanswered permission/question into an incorrect idle state.
      // A finished turn can't have a tool still in flight — reset the idle-veto
      // counter so a PostToolUse that never fired (e.g. a killed tool call)
      // can't permanently pin the session's status away from idle.
      agentStatus.clearToolsInFlight(sessionId);
    },
    onSquadCommandReview: (projectId, sessionId, body, signal) => cliCommandReviews.request(projectId, sessionId, body, signal),
    // Notification/UserPromptSubmit callback → live "blocked — needs you"
    // status. The agent is waiting on the user on `blocked`, and resumed (or
    // the user answered) on `unblocked`.
    onNotifyHook: (projectId: string, sessionId: string, action, body) => {
      const session = ptys.getSession(sessionId);
      if (!session || session.projectId !== projectId || session.status === 'exited') return;
      if (body) {
        const event = providerFor(session.profile as LaunchProfileId).adapter.status?.interactionHook?.(body);
        if (event?.kind === 'requested') agentStatus.inputRequested(sessionId, event.key);
        else if (event?.kind === 'resolved') agentStatus.inputResolved(sessionId, event.keys);
        else if (event?.kind === 'interrupted') { disarm(apiErrorDispatchCtx, sessionId); agentStatus.turnFinished(sessionId); }
        else if (event?.kind === 'api-error-stop') {
          // A wrap-up turn that an API error ended is not finished: it stays open, with an inbox note.
          dispatchApiErrorStop(apiErrorDispatchCtx, sessionId, event);
        }
        return;
      }
      if (action === 'blocked') {
        // A headless background team worker has NO interactive user to wait on.
        // Its real human-input path is `execution.work.block` (the coordinator
        // blocker lane), not the TUI "needs you" overlay — and it is never
        // nudged/triaged/promoted. Letting the end-of-turn Notification pin it
        // `blocked` wedges engine-cascade assignment delivery: the idle-gated
        // injector queues on a busy state and flushes only on a non-busy edge,
        // so a standby worker parked at `blocked` never receives its dispatched
        // unit → 90s lease-expiry churn (dispatch↔reclaim forever). Suppress the
        // overlay for it so it rests idle and ready to receive.
        if (suppressesInteractiveBlocked(session)) {
          console.log(`[notify-hook] session=${sessionId.slice(0, 8)} action=blocked (suppressed: headless worker)`);
          return;
        }
        agentStatus.markBlocked(sessionId);
      } else {
        ptyLifecycle.turnStarted(sessionId, projectId);
        apiErrorResume.cancel(sessionId);
        disarm(apiErrorDispatchCtx, sessionId);
        { const producer = apiErrorProducerFor(sessionId); if (producer) armQuietCheck(apiErrorDispatchCtx, sessionId, producer, transcriptRefForSession(session)); }
        workerApiErrorRecovery.onTurnStarted(sessionId, agentStatus.get(sessionId));
        agentStatus.turnStarted(sessionId);
        wrapUpClose.onTurnStarted(sessionId);
      }
      // Diagnostic: confirms the hook reached the main process. The emit to the
      // renderer is debounced (~250ms), so the red/grey dot is the real proof
      // the state landed — this line just proves the curl callback arrived.
      console.log(`[notify-hook] session=${sessionId.slice(0, 8)} action=${action}`);
    },
    // Overseer auto-approval callback (experimental). The agent BLOCKS on this,
    // so we parse the PreToolUse event, run the cascade, and return a verdict the
    // route serializes. cwd is resolved from the LIVE session (never the
    // agent-supplied body — rule 1). Any parse/look-up miss returns null →
    // empty reply → the agent's normal prompt (fail-open).
    onOverseerHook: async (projectId: string, sessionId: string, body: string) => {
      const session = ptys.getSession(sessionId);
      if (!session || session.status === 'exited') return null;
      let event: OverseerToolEvent;
      try {
        const raw = JSON.parse(body) as { tool_name?: unknown; tool_input?: unknown };
        if (typeof raw.tool_name !== 'string' || !raw.tool_name) return null;
        event = {
          toolName: raw.tool_name,
          toolInput:
            raw.tool_input && typeof raw.tool_input === 'object'
              ? (raw.tool_input as Record<string, unknown>)
              : {},
          cwd: session.cwd
        };
      } catch {
        return null;
      }
      const decision = await overseer.decide(event);
      // Record to the bounded audit ring and push a debounced per-session rollup
      // for the card badge / dry-run pane. The session/project ids only exist
      // here (the cascade itself is UI-agnostic), so this is the right seam.
      const entry: OverseerAuditEntry = {
        sessionId,
        projectId,
        toolName: event.toolName,
        tier: decision.tier,
        computed: decision.computed,
        verdict: decision.verdict,
        reason: decision.reason,
        at: Date.now()
      };
      overseerAudit.record(entry);
      pushOverseerActivity(sessionId);
      // Diagnostic, mirrors the notify/subagent hook lines. Shows the computed
      // verdict and what we actually acted on (they differ in dryRun).
      console.log(
        `[overseer] session=${sessionId.slice(0, 8)} tool=${event.toolName} ` +
          `tier=${decision.tier} computed=${decision.computed} acted=${decision.verdict}`
      );
      return { decision: decision.verdict, reason: decision.reason };
    },
    // Server-side fail-open guard on the whole Overseer exchange. Read from LIVE
    // config so enabling the deep "think harder" tier widens the ceiling without
    // a restart: the fast path keeps the snappy 8s bound, but when the deep tier
    // is armed we allow ~24s (the deep judge blocks the agent while it reasons).
    // MUST stay under the hook's own `curl -m` (set at spawn from the same knob),
    // so a hung server still degrades to the normal prompt rather than wedging.
    overseerDecisionTimeoutMs: () =>
      store.getConfig().overseerDeepTierEnabled === true
        ? OVERSEER_DEEP_DECISION_TIMEOUT_MS
        : OVERSEER_FAST_DECISION_TIMEOUT_MS,
    // Content Screen callback (experimental, inbound prompt-injection defense).
    // The agent BLOCKS on this, so we parse the PostToolUse event, run the
    // cascade, and return a warning the route serializes — or null (fail-open)
    // when nothing was flagged. cwd is resolved from the LIVE session (rule 1),
    // never the agent-supplied body.
    onContentScreenHook: async (_projectId: string, sessionId: string, body: string) => {
      const session = ptys.getSession(sessionId);
      if (!session || session.status === 'exited') return null;
      let event: ContentScreenEvent;
      try {
        const raw = JSON.parse(body) as { tool_name?: unknown; tool_input?: unknown; tool_response?: unknown };
        if (typeof raw.tool_name !== 'string' || !raw.tool_name) return null;
        event = {
          toolName: raw.tool_name,
          toolInput:
            raw.tool_input && typeof raw.tool_input === 'object'
              ? (raw.tool_input as Record<string, unknown>)
              : {},
          toolResponse: raw.tool_response,
          cwd: session.cwd
        };
      } catch {
        return null;
      }
      const decision = await contentScreen.decide(event);
      if (!decision.warn) return null;
      return { additionalContext: buildWarningText(event.toolName, decision.reason) };
    },
    // Server-side fail-open guard on the whole Content Screen exchange. Fixed
    // (unlike the Overseer's live-widened bound) — there is no deep tier here.
    contentScreenDecisionTimeoutMs: CONTENT_SCREEN_DECISION_TIMEOUT_MS,
    // Native Tool Policy callback (OBL-004 — plugin-governed native-provider tool
    // gating). The agent BLOCKS on this, but UNLIKE Overseer/ContentScreen the
    // route (mcp-server.ts) is FAIL-CLOSED: null/throw here denies the tool call.
    // The actual Allow/Deny decision lives in a plugin running inside the
    // server runtime, so this is a Pattern B hook. Main owns these PTYs, so it
    // asserts their identity from the LIVE record (rule 1), never the
    // agent-supplied body, and asks the plugin host over the supervised runtime
    // channel: the product terminal route only knows product-registered
    // terminals. Dev has no supervisor, so there it asks the dev product
    // server's signed native-tool-policy route instead.
    onNativeToolPolicyHook: nativeToolPolicyHook,
    ptyPluginTools,
    onNativeToolSettledHook: claimSignalSettledHook,
    // Upper bound on the whole exchange; mcp-server.ts fails CLOSED (deny) if
    // this elapses, the inverse of overseerDecisionTimeoutMs's fail-open guard.
    nativeToolPolicyDecisionTimeoutMs: NATIVE_TOOL_POLICY_DECISION_TIMEOUT_MS,
    // First-prompt callback: name the tab from its first instruction. Fires
    // once per session (the hook POSTs on every prompt; fireTabNamer gates on
    // llmNamedSessions). OpenCode sessions never reach this route (no hook
    // surface) — they get the same call from createTerminalConfined instead.
    onFirstPromptHook: (_projectId: string, sessionId: string, text: string) => {
      fireTabNamer(sessionId, text);
    },
    // Sub-agent (Task tool) start/stop callback → live "N sub-agents running"
    // badge. PreToolUse(Task) increments and SubagentStop decrements.
    onSubagentHook: (_projectId: string, sessionId: string, action, identity) => {
      if (action === 'start') agentStatus.subagentStarted(sessionId, identity);
      else agentStatus.subagentStopped(sessionId);
      scheduler.onSubagentCountChanged(sessionId);
      console.log(`[subagent-hook] session=${sessionId.slice(0, 8)} action=${action}`);
    },
    // Generic tool-activity callback → the idle-veto. `start`/`stop` bracket
    // every tool call (match-all PreToolUse/PostToolUse), so a quiet Bash/
    // WebSearch/etc. call keeps the session reading `working` even while
    // Claude's OSC title shows the idle glyph mid-call. `clear` is the Stop
    // hook's drift guard.
    onToolActivityHook: (_projectId: string, sessionId: string, action) => {
      if (action === 'start') agentStatus.toolStarted(sessionId);
      else if (action === 'stop') agentStatus.toolFinished(sessionId);
      else agentStatus.clearToolsInFlight(sessionId);
    },
    // Question callback (EXPERIMENTAL, opt-in). A session's `AskUserQuestion`
    // PreToolUse hook forwarded the tool-call JSON; render it in the app's own
    // Questions UI by REUSING the inbox question loop: parse → map to InboxQuestion[]
    // → append to the inbox for this session, so the existing
    // `inbox:onAppended` push → QuestionBlock render fires. The answer flows
    // back through the SAME replyToInboxEntry → terminals:reply → ptys.reply
    // path inbox_push questions use (the guaranteed terminal fallback stays live), so
    // there is NO new answer-injection code here. Fail-open: any miss just
    // leaves the in-terminal question as-is.
    onQuestionHook: (projectId: string, sessionId: string, rawBody: string) => {
      // Gate on the live flag — off ⇒ no-op (the hook shouldn't be armed at all
      // when disabled, but never trust the wire).
      if (store.getConfig().askUserQuestionUiEnabled !== true) return;
      const session = ptys.getSession(sessionId);
      if (!session || session.status === 'exited') return;
      let toolInput: AskUserQuestionInput | null = null;
      try {
        const raw = JSON.parse(rawBody) as { tool_input?: unknown };
        if (raw.tool_input && typeof raw.tool_input === 'object') {
          toolInput = raw.tool_input as AskUserQuestionInput;
        }
      } catch {
        return; // non-JSON body ⇒ nothing to render
      }
      const questions = mapAskUserQuestion(toolInput);
      if (questions.length === 0) return; // garbage / empty payload
      // A question always wants the user's eyes — bump a background run to loud
      // rather than dropping it into a collapsed group (mirrors a blocking inbox_push).
      const scheduled = session.scheduled;
      const projectLabel = store.listProjects().find((p) => p.id === projectId)?.name;
      void inboxStore
        .append({
          projectId,
          projectLabel,
          questions,
          sessionId,
          scheduled,
          notify: scheduled ? 'loud' : undefined
        })
        .catch((err) => logMainError('question-hook pushInbox', err));
    },
    // A scheduled agent filed a run report via schedule_report. Attach it to
    // the matching run by sessionId (projectId is implied by the session).
    onReport: (_projectId: string, sessionId: string, summary: string, status) => {
      void scheduler.attachReport(sessionId, summary, status).catch(error => logMainError('scheduler report', error));
      // A goal worker's run report feeds its iteration's evaluator input.
      void goals.attachReport(sessionId, summary).catch(error => logMainError('goal report', error));
    },
    // Lets inbox_push stamp `scheduled` + `notify` (so the sidebar can group
    // and badge background-run entries) and drop `silent` pushes. Returns null
    // for non-scheduled sessions; a scheduled session missing a level defaults
    // to `quiet`.
    resolveScheduledLevel: (sessionId: string) => {
      const s = ptys.getSession(sessionId);
      if (!s?.scheduled) return null;
      return s.inboxLevel ?? 'quiet';
    },
    // Lets inbox_push stamp the originating agent's resume coordinates onto the
    // entry so the inbox can reopen its work after the tab is gone. Resolved
    // HERE from the live pty (main is the authority, Rule 1) — the agent never
    // supplies its own claudeSessionId/cwd. Returns null when the session is
    // unknown or isn't a resumable claude tab (a shell tab has no transcript).
    resolveOrigin: resolveInboxOrigin,
    // register_project tool: add a cloned/created dir to the project list on the
    // agent's behalf. Mirrors the IPC `projects.add` side-effects (mcp config +
    // store rebinds) and pushes `projects:onChanged` so the sidebar updates live.
    registerProject: async (absPath: string) => {
      // Trust gate: register_project turns an AGENT-supplied path into a trusted
      // project root (subsequent fs.create/rename/delete confine to it). Without
      // a gate, a running agent could register `/etc`, `/`, or any readable dir
      // as a project. Confine the realpath'd target to a legitimate base — under
      // HOME, under the configured cloneRoot, or inside an already-registered
      // project's tree (a freshly-cloned subdir). Anything else is rejected.
      const isWithin = (child: string, parent: string): boolean => {
        const c = resolve(child);
        const p = resolve(parent);
        return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
      };
      let realTarget: string;
      try {
        realTarget = realpathSync(absPath);
      } catch {
        throw new Error(`register_project rejected: path does not exist (${absPath})`);
      }
      const allowedBases = [homedir(), store.getConfig().cloneRoot?.trim() || '']
        .filter((b): b is string => !!b)
        .concat(localMetadataStore.listProjects().map((p) => p.path));
      const allowed = allowedBases.some((base) => {
        try {
          return isWithin(realTarget, realpathSync(base));
        } catch {
          return false;
        }
      });
      if (!allowed) {
        throw new Error(
          `register_project rejected: ${absPath} is outside HOME, the clone root, and all known projects`
        );
      }
      const projects = runtimeSupervisor
        ? await runtimeSupervisor.listProjects() as Project[]
        : store.listProjects();
      const existed = projects.some((p) => p.path === realTarget);
      // The main-side gate above establishes that the agent's path is allowed;
      // packaged registration still crosses the server's canonical add boundary.
      // No runtime fallback after an error: the server may already have committed.
      const project = runtimeSupervisor
        ? await runtimeSupervisor.addProject(realTarget) as Project
        : store.addProject(realTarget); // throws on a bad path → tool reports isError
      if (!existed) {
        ensureMcpConfigForProject(project.id).catch((err) =>
          logMainError(`ensureMcpConfigForProject(${project.id})`, err)
        );
        templates.rebindProjects();
        personas.rebindProjects();
        teams.rebindProjects();
        libraryStore.rebindProjects?.();
        scheduler.rebindWatchers();
      }
      safeSend(
        IPC.projects.onChanged,
        runtimeSupervisor ? await runtimeSupervisor.listProjects() as Project[] : store.listProjects()
      );
      return { project, alreadyExisted: existed };
    },
    cloneProject: cloneAndRegisterProject,
    // create_local_extension tool: scaffold a brand-new local extension on the
    // agent's behalf. Identity-free like register_project above — reuses the
    // exact same flow the "Create extension" dialog runs (createLocalExtension,
    // hoisted to module scope so both the IPC handler and this tool call it).
    createLocalExtension: (req: { name: string; description?: string; kind?: string }) =>
      createLocalExtension(req),
    // Agent-mesh discovery (Phase 0): expose register_agent / list_agents /
    // find_agent on the session-scoped route. cwd + live status are resolved
    // server-side from the live pty / status tracker, never trusted from the
    // agent.
    agentRegistry,
    threadPeerTools: threadPeerRuntime.threadPeerTools,
    getSessionCwd: (sessionId: string) => ptys.getSession(sessionId)?.cwd,
    getAgentStatus: (sessionId: string) => agentStatus.get(sessionId),
    getTeamLaunchId: (sessionId: string) => teamLaunchSessions.get(sessionId),
    // Phase 1 messaging: agent_send audits to the message log (never the user
    // inbox) and injects into the target pty via reply() when it's idle.
    agentMessageLog,
    // A peer's message must not type into an agent that is wrapping up: it stays queued in the mail log.
    injectToSession: (sessionId: string, text: string) => !wrapUpClose.isWrappingUp(sessionId) && ptys.reply(sessionId, text),
    // close_session / close_session_with_summary: let an agent end its own
    // session. Gated on the opt-in `agentSelfCloseEnabled` flag, read here at
    // boot: when off we pass `undefined`, so the tools are never registered and
    // the agent doesn't see them at all (preferable to a present-but-failing
    // tool). Toggling the flag takes effect on the next app launch. Same close
    // primitive as the control plane / IPC; the session-scoped MCP route
    // guarantees an agent can only ever close ITSELF, never a sibling.
    closeSession: store.getConfig().agentSelfCloseEnabled
      ? (sessionId: string) => {
          if (!ptys.getSession(sessionId)) return false;
          ptys.close(sessionId);
          return true;
        }
      : undefined,
    // install_local_extension: let the Extension Creator agent pack + install
    // its OWN local extension. WHICH extension is re-derived from the live
    // pty's cwd against `local.json` (findLocalRecordByCwd) — never from
    // anything the agent supplies (Rule 1/2). Mirrors
    // IPC.extensions.reinstallLocal's pipeline exactly (same ID_MISMATCH
    // sanity check, same pack → installFromDir → runDiskSync sequence), so
    // there's no new install logic here, only a new trigger.
    installOwnExtension: async (sessionId: string) => {
      const cwd = ptys.getSession(sessionId)?.cwd;
      if (!cwd) {
        return { ok: false, code: 'NO_SESSION', message: 'Unknown or dead session' } as const;
      }
      const found = await findLocalRecordByCwd(cwd);
      if (!found) {
        return {
          ok: false,
          code: 'NOT_LOCAL',
          message: 'This working directory is not a registered local extension'
        } as const;
      }
      const { id, record } = found;
      const declaredId = await readWorkingDirId(record.workingDir);
      if (declaredId !== id) {
        return {
          ok: false,
          code: 'ID_MISMATCH',
          message: `Source manifest id "${declaredId ?? '(none)'}" does not match "${id}"`
        } as const;
      }
      return packAndInstallLocal(id, record.workingDir);
    },
    // complete_autonomous_run: an autonomous-team orchestrator declares the goal
    // met. Always wired (independent of agentSelfCloseEnabled — autonomous runs
    // own their own completion). The supervisor rejects the call unless the
    // caller is the orchestrator of a running run, so the tool is harmless for
    // any other session that somehow invokes it.
    completeAutonomousRun: async (orchestratorSessionId: string, summary: string) => {
      const session = ptys.getSession(orchestratorSessionId);
      const cohort = session?.cohort;
      if (session && cohort?.executionId && cohort.slotId && cohort.role === 'orchestrator') {
        const completed = await squadExecutionService.completeByCoordinatorBinding({
          executionId: cohort.executionId,
          projectId: session.projectId,
          slotId: cohort.slotId,
          role: cohort.role,
          principalId: session.id,
          authorizationId: launchAuthorizationBySession.get(session.id)
        }, cohort.executionId, summary);
        return completed.ok;
      }
      return autonomousRuns.complete(orchestratorSessionId, summary) !== null;
    },
    // close_idle_agents: let an agent close its OTHER idle peers. Gated on the
    // opt-in `closeIdlePeersEnabled` flag, read at boot (toggling takes effect on
    // the next launch). When off both deps are undefined, so the tool isn't
    // registered. `findIdleAgents` is the main-authoritative idle resolver: only
    // live, non-shell sessions whose live agent-state is neither working nor
    // blocked (the board's Idle-lane predicate), grouped by project, with the
    // caller always excluded — an agent can never close itself this way (that's
    // close_session). `allProjects` widens past the caller's own project. The
    // close itself reuses the same CloseSummaryService.summarizeAndClose the
    // board / CLI use, which re-confines every id to its project before killing.
    findIdleAgents: store.getConfig().closeIdlePeersEnabled
      ? ({ callerSessionId, callerProjectId, allProjects }) => {
          const projectIds = allProjects
            ? store.listProjects().map((p) => p.id)
            : [callerProjectId];
          const byProject = new Map<string, string[]>();
          for (const pid of projectIds) {
            const idle = ptys
              .list(pid)
              // Never reap a Job Team / squad ORCHESTRATOR: it sits idle whenever
              // the job is at rest — including while BLOCKED on a human answer —
              // and closing it tears the whole execution down (the parked
              // question dies, the job flips to STOPPED). Its lifecycle is the
              // execution's, not a peer-cleanup sweep's. (Workers are excluded by
              // the `waiting`/scheduled guards below.) Main-authoritative, CLAUDE.md #1.
              .filter((s) => s.id !== callerSessionId && s.profile !== 'shell' && s.cohort?.role !== 'orchestrator')
              .filter((s) => {
                const state = agentStatus.get(s.id);
                // `waiting` = a non-OSC harness (codex/cursor/pi/opencode) at rest
                // but not yet producing — often a freshly-spawned worker that
                // hasn't started. Not reapable: closing it would kill a squad
                // worker before it begins.
                if (state === 'working' || state === 'blocked' || state === 'waiting') return false;
                // A parent with live sub-agents (Task spawns) only LOOKS at-rest
                // — it's parked awaiting work it dispatched. Closing it would
                // orphan the children, so it is NOT idle. (Mirrors the board's
                // Delegating lane; CLAUDE.md #1 — main decides, not the agent.)
                return agentStatus.subagents(s.id) === 0;
              })
              .map((s) => s.id);
            if (idle.length > 0) byProject.set(pid, idle);
          }
          return byProject;
        }
      : undefined,
    summarizeAndCloseProject: store.getConfig().closeIdlePeersEnabled
      ? (projectId, sessionIds, o) => closeSummary.summarizeAndClose(projectId, sessionIds, o)
      : undefined,
    // Persona discovery (list_personas) — same projection the control plane
    // serves. Read-only metadata; lets an agent see the roles it could spawn as
    // (the spawn action itself stays operator-only in v1).
    listPersonas: () => personas.list().map(toPersonaSummary),
    // Team discovery (list_teams) — read-only metadata; lets an agent enumerate
    // the launchable teams the app surfaces.
    listTeams: listTeamSummariesForMcp,
    ...squadProposalMcpDeps(),
    // Team launch (launch_team) — the agent-driven counterpart of the Teams
    // panel's Launch button. Gated behind the off-by-default `teamLaunchEnabled`
    // flag, read at boot (toggling takes effect on next launch), mirroring the
    // `closeIdlePeersEnabled` pattern. main authorizes the whole launch.
    launchTeam: store.getConfig().teamLaunchEnabled ? launchTeam : undefined,
    authorizeTeamLaunch: store.getConfig().teamLaunchEnabled ? authorizeTeamLaunchForCaller : undefined,
    evaluateTeamAdmission: store.getConfig().teamLaunchEnabled ? async ({ projectId, teamId, slots, policy }) => {
      const result = await squadExecutionService.dryRun(projectId, {
        version: 1, teamId, launchRequestId: `admission:${randomUUID()}`, slots,
        policy, coordinationMode: 'interactive-team'
      });
      const failed = result.checks.find((check) => check.required && check.status !== 'PASS');
      return { ready: result.ready, digest: result.digest, ...(failed ? { message: failed.message } : {}) };
    } : undefined,
    revokeTeamAuthorizations: ({ callerPrincipalId, projectId, teamId, launchRequestId, slots }) => {
      const principalId = `team:${teamId}:${callerPrincipalId}:${launchRequestId}`;
      for (const slot of slots) {
        const authorization = launchAuthorization.get(slot.authorizationId!);
        if (authorization?.principal.id !== principalId || authorization.projectId !== projectId) continue;
        if (authorization.binding.teamId !== teamId || authorization.binding.slotId !== slot.slotId) continue;
        if (authorization.binding.initialTaskDigest !== launchDigest(slot.initialTask)
          || launchDigest(authorization.binding.automatedSkillIds ?? []) !== launchDigest(slot.automatedSkillIds ?? [])) continue;
        launchAuthorization.revoke(authorization.id);
      }
    },
    cancelTeamLaunch: (store.getConfig().teamLaunchEnabled || teamExecutionEnabled()) ? cancelTeamLaunch : undefined,
    getTeamLaunch: (store.getConfig().teamLaunchEnabled || teamExecutionEnabled()) ? getTeamLaunch : undefined,
    reportTeamTask: (store.getConfig().teamLaunchEnabled || teamExecutionEnabled()) ? reportTeamTask : undefined,
    executionService: (store.getConfig().teamLaunchEnabled || teamExecutionEnabled()) ? limitedExecutionService() : undefined,
    executionHandoffs: (store.getConfig().teamLaunchEnabled || teamExecutionEnabled()) ? executionHandoffs : undefined,
    resolveExecutionLaunchApproval: resolveTeamLaunchApproval,
    resolveExecutionCohortBinding: async (sessionId, projectId, fence) => {
      const session = ptys.getSession(sessionId);
      const cohort = session?.cohort;
      const ptyBinding = session && session.status !== 'exited' && session.projectId === projectId
        && cohort?.executionId && cohort.slotId && (cohort.role === 'worker' || cohort.role === 'orchestrator')
        ? { executionId: cohort.executionId, projectId, slotId: cohort.slotId, role: cohort.role,
            principalId: session.id, authorizationId: launchAuthorizationBySession.get(session.id) }
        : undefined;
      if (ptyBinding) return ptyBinding;
      const modern = await teamLifecycleIntegration.resolveModernBinding(sessionId, projectId);
      if (modern && fence && (fence.bindingId !== sessionId || fence.generation !== modern.generation)) return undefined;
      return modern ? {
        executionId: modern.executionId, projectId, slotId: modern.slotId, role: modern.role,
        principalId: sessionId, authorizationId: modern.authorizationId, memberFence: { bindingId: sessionId, generation: modern.generation }
      } : undefined;
    },
    resolveAutomatedMcpCatalogue: async (binding) => {
      const record = await executionStore.getInProject(binding.projectId, binding.executionId);
      if (!record) throw new Error('execution catalogue provenance unavailable');
      const existing = record.automatedMcpCatalogueProvenance?.[binding.slotId];
      if (existing) {
        if (existing.role !== binding.role) throw new Error('execution catalogue provenance role mismatch');
        return existing;
      }
      const { trustedAutomatedMcpCatalogue } = await import('../../server/src/services/mcp/trusted-automated-catalogue-policy.js');
      const capabilities = store.listProjects().some((project) => project.id === binding.projectId && project.remote)
        ? ['remote_fs']
        : [];
      const selected = trustedAutomatedMcpCatalogue({ member: { role: binding.role, capabilities } });
      if (!selected.tools) throw new Error('execution catalogue provenance unavailable');
      return executionStore.recordAutomatedMcpCatalogueProvenance(record.id, binding.slotId, {
        role: binding.role,
        capabilities,
        tools: [...selected.tools],
        digest: selected.digest
      });
    },
    validateExecutionRecoveryBinding: async (sessionId, binding) => {
      if (binding.slotId !== 'orchestrator:recovery') return true;
      const record = await executionStore.getInProject(binding.projectId, binding.executionId);
      return record?.effectiveOwnerPrincipalIds?.includes(sessionId) ?? false;
    },
    validateExecutionHandoffTarget: (store.getConfig().teamLaunchEnabled || teamExecutionEnabled())
      ? (sourceSessionId, targetSessionId, projectId) => {
          const source = ptys.getSession(sourceSessionId);
          const target = ptys.getSession(targetSessionId);
          return !!source && source.status !== 'exited' && source.projectId === projectId
            && !!target && target.status !== 'exited' && target.projectId === projectId;
        }
      : undefined,
    approveExecutionHandoff: (store.getConfig().teamLaunchEnabled || teamExecutionEnabled())
      ? async (sourceSessionId, targetSessionId, projectId, executionId, operation) => {
          const source = ptys.getSession(sourceSessionId);
          const target = ptys.getSession(targetSessionId);
          if (!source || source.status === 'exited' || source.projectId !== projectId
            || !target || target.status === 'exited' || target.projectId !== projectId) return false;
          const options: MessageBoxOptions = {
            type: 'warning',
            buttons: ['Approve once', 'Deny'],
            defaultId: 1,
            cancelId: 1,
            title: operation === 'execution.resume-monitor' ? 'Approve execution resume monitoring' : 'Approve execution handoff',
            message: operation === 'execution.resume-monitor'
              ? `Allow ${target.title} to resume execution ${executionId} for ${source.title}, then monitor status and events?`
              : `Allow ${source.title} to hand off one control action for execution ${executionId} to ${target.title}?`,
            detail: operation === 'execution.resume-monitor'
              ? 'Approval grants one resume action and read-only status/event monitoring for 10 minutes. A new 10-minute window needs new human approval.'
              : 'Approval grants one short-lived action only. The target agent must still be live in this project.'
          };
          const window = anyWindow();
          const result = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
          return result.response === 0;
        }
      : undefined,
    validateTeamRouteIdentity: (store.getConfig().teamLaunchEnabled || teamExecutionEnabled())
      ? (sessionId, projectId) => {
          const session = ptys.getSession(sessionId);
          if (session && session.status !== 'exited' && session.projectId === projectId) return true;
           return false;
         }
       : undefined,
    validateExecutionRouteIdentity: (store.getConfig().teamLaunchEnabled || teamExecutionEnabled())
      ? async (sessionId, projectId) => {
          const session = ptys.getSession(sessionId);
          if (session && session.status !== 'exited' && session.projectId === projectId) return true;
          const member = await teamLifecycleIntegration.resolveModernBinding(sessionId, projectId);
          return !!member && await squadRuntime().isSquadMemberLive(sessionId, projectId, member.generation);
        } : undefined,
    // Owner-session identity for launch_team AND execution.start / snapshot /
    // resume_binding. Accepts a live pty session (same check as above) OR —
    // for the Modern/ACP loopback forwarder, which has no pty — a live
    // conversation thread, probed async in the server-runtime that owns the
    // thread store. Cohort / worker execution verbs stay pty-only via
    // validateTeamRouteIdentity.
    validateLaunchRouteIdentity: (store.getConfig().teamLaunchEnabled || teamExecutionEnabled())
       ? async (sessionId, projectId) => {
           if (await teamLifecycle.findModernWorkerBinding(sessionId, projectId)) return false;
          const session = ptys.getSession(sessionId);
          if (session && session.status !== 'exited' && session.projectId === projectId) return true;
          // Modern/ACP loopback owner has no pty — probe conversation-thread
          // liveness. Prod: the in-process runtime supervisor owns the forked
          // thread store. Dev: no supervisor is started, so probe the standalone
          // product server over loopback HTTP (same origin main uses for threads).
          if (runtimeSupervisor) {
            return (await runtimeSupervisor.isThreadLive(sessionId, projectId)) === true;
          }
          return probeConversationThreadLive(sessionId, projectId);
        }
      : undefined,
    // Project discovery (list_projects) — the read counterpart to
    // register_project. Read-only metadata; lets an agent enumerate the user's
    // projects (resolve a name to an id, tell remote from local) over MCP.
    listProjects: () => store.listProjects().map(toProjectSummary),
    // remote_exec — run a shell command on a registered remote (SSH) project.
    // The agent supplies a projectId (a reference) + command; we resolve the
    // ProjectRemote from the STORE (never agent-supplied host/creds — rule 1)
    // and the realpath'd remote root, then confine the command's start dir under
    // it (rule 2). A non-remote / unknown id fails cleanly. Not pre-approved in
    // pty.ts except on autonomous runs, so first use raises a permission prompt.
    runRemoteCommand: (projectId, command, execOpts) =>
      resolveAndExecRemote(
        {
          findRemote: (id) => {
            const project = store.listProjects().find((p) => p.id === id);
            if (!project?.remote) return null;
            return stampedProjectRemote(project, store.getConfig().remoteDefaultPath) ?? project.remote;
          },
          defaultPath: store.getConfig().remoteDefaultPath,
          resolveRoot: fsRemoteRoot,
          exec: fsExecRemote
        },
        projectId,
        command,
        execOpts
      ),
    remoteFs: {
      readFile: (projectId, path, byteOffset) =>
        resolveAndReadRemote(remoteFsDeps(), projectId, path, byteOffset),
      writeFile: (projectId, path, content) =>
        resolveAndWriteRemote(remoteFsDeps(), projectId, path, content),
      listDir: (projectId, path) =>
        resolveAndListRemote(remoteFsDeps(), projectId, path),
      glob: (projectId, pattern, searchPath) =>
        resolveAndGlobRemote(remoteFsDeps(), projectId, pattern, searchPath),
      grep: (projectId, pattern, searchPath) =>
        resolveAndGrepRemote(remoteFsDeps(), projectId, pattern, searchPath)
    },
    // microvm_exec / microvm_reset — run a shell command inside a project's
    // SANDBOXED microVM playground. The agent supplies a projectId (the guest
    // key) + command; the host-owned `microVmPool` authorizes the image (closed
    // allowlist, no "*"), lazily boots + reuses a per-project guest with NO host
    // mount, and confines execution to a VM (rule 1/7). Fails closed (disabled /
    // unsupported platform / SDK-absent / boot failure) as `{ok:false,message}`,
    // never a crash. Always wired: the pool itself gates on the config flag +
    // platform, so an off/unsupported app simply returns an honest failure rather
    // than the tool vanishing mid-session. Not pre-approved in pty.ts except on
    // autonomous runs.
    runMicrovmCommand: (projectId, command, execOpts) =>
      microVmPool.exec(projectId, command, execOpts),
    resetMicrovm: (projectId) => microVmPool.reset(projectId),
    // Library access (library_write/read/list/remove) — let an agent keep
    // durable docs in its OWN project's .zcc/library. The store realpath-confines
    // every path and host-stamps source:{kind:'agent'}; the route locks the
    // scope to the originating project. Always wired (no flag) — it's a
    // project-confined, non-destructive-by-default capability.
    libraryAgentApi: runtimeLibraryAgentApi(request => {
      if (!runtimeSupervisor) throw new Error('Library runtime is unavailable');
      return runtimeSupervisor.libraryAgent(request);
    }),
    // goal_* tools: let an agent create/list persistent Goals in its OWN project.
    // The route's projectId is authoritative — agentCreate stamps it onto the
    // input and forces scope to the project, so an agent can't target another
    // project or the global dir. agentList filters the manager's flat list down
    // to the route's project.
    goalAgentApi: {
      agentList: (projectId) => goals.list().filter((g) => g.projectId === projectId),
      agentCreate: (projectId, input) =>
        goals.create({ ...input, projectId, scope: { projectId } })
    },
    // followup_* tools: an agent files/lists/resolves Follow-ups in its OWN
    // project. Same trust model as goalAgentApi — the route's projectId is
    // authoritative. agentSetStatus is project-locked: it verifies the target
    // follow-up belongs to projectId before mutating (Rule 1).
    followupAgentApi: {
      agentList: (projectId) => followups.list().filter((f) => f.projectId === projectId),
      agentCreate: (projectId, input) =>
        followups.create({ ...input, projectId, scope: { projectId } }),
      agentSetStatus: (projectId, id, status, resolution) => {
        const target = followups.list().find((f) => f.id === id);
        if (!target || target.projectId !== projectId) return null;
        return followups.setStatus(id, status, resolution);
      }
    },
    // schedule_list / schedule_run_now / schedule_set_enabled: the agent-facing
    // twin of the Scheduler UI. Main's SchedulerManager is the authority
    // (Rule 1) — tools never read a renderer-supplied catalogue. Scope
    // filtering happens in the tool (route projectId, optional allProjects).
    scheduleAgentApi
  })
    .then((handle) => {
      mcpServer = handle;
      writeMcpPort(mcpPortFile, handle.port);
      ptys.setMcpBaseUrl(handle.url);
      // Modern (ACP) threads have no `.mcp.json`; hand the server-runtime the
      // loopback MCP base URL so its team-launch + owner-execution forwarder
      // can reach this same route. `teamLaunchEnabled` gates launch_team;
      // `teamJobLaunchEnabled` gates execution.start / snapshot / resume_binding.
      runtimeSupervisor?.setMcpBaseUrl(
        handle.url,
        store.getConfig().teamLaunchEnabled === true,
        teamExecutionEnabled()
      );
      // The PTY launcher materializes its current, scoped configuration
      // immediately before use. Boot need not rewrite every project's file.
    })
    .catch((err) => logMainError('startMcpServer', err));
  markStartup('services-ready');
  // Bind the PTY/agent-status → renderer bridge ONCE for the process lifetime,
  // before the first window. Must not live in createWindow() (re-entrant on
  // macOS reactivate) or every reopen would double-send PTY output.
  wireBridgeListeners();
  // Retention sweep for the in-memory agent↔agent log. Armed once at init (never
  // in createWindow, per CLAUDE.md #3), cleared in before-quit. prune() emits
  // 'pruned' → onMessagesPruned push, so the renderer drops evicted rows live.
  agentMessagePruneTimer = setInterval(() => {
    agentMessageLog.prune(AGENT_MESSAGE_MAX_AGE_MS);
  }, AGENT_MESSAGE_PRUNE_INTERVAL_MS);
  // Independent pty-zombie reap sweep — see PTY_REAP_INTERVAL_MS. Armed once
  // at init (never in createWindow, per CLAUDE.md #3), cleared in before-quit.
  ptyReapTimer = setInterval(() => {
    ptys.reapDeadSessions();
  }, PTY_REAP_INTERVAL_MS);
  // Age expiry of kept Done cards (#854): once at startup, then every 10 minutes. Armed once at init
  // (never in createWindow, per CLAUDE.md #3), cleared in before-quit.
  finishedRetention.trimAll();
  finishedRetentionTimer = setInterval(() => finishedRetention.trimAll(), FINISHED_RETENTION_SWEEP_MS);
  // One process-lifetime sweep bounds abandoned history snapshots even when no
  // renderer polls again. Window close/reload releases eagerly; this is fallback.
  conversationHistoryEvictTimer = setInterval(() => conversationHistory.evict(), 60_000);
  // Allow the microphone (voice-to-text) and HTML fullscreen (videos); deny
  // all other permission requests. Installed once at init (not in createWindow).
  /* v8 ignore next -- bootstrap wiring; installAppPermissions is unit-tested */
  installAppPermissions(session.defaultSession);
  try {
    markStartup('runtime-start');
    await ensureRendererStaticHost();
    markStartup('runtime-ready');
  } catch (error) {
    normalBootstrapStarted = false;
    throw error;
  }
  await agentSoundFiles.ready;
  stopAgentSoundEvents ??= startAgentSoundEvents(productServerUrl(), agentSounds, inboxNotifications.append);
  // Subscribe only after the supervised origin exists. A healthy stream at the
  // legacy :8780 fallback could belong to another running app and never reconnect.
  // A plugin asking to use a connection: core pushes the owed approval, main draws and signs the sheet (once, at init).
  /* v8 ignore next -- started at built-Electron boot; startPeerUsePrompts is unit-tested */
  stopPeerUsePrompts ??= startPeerUsePrompts({
    secret: ensureProductServerCredential,
    serverUrl: () => productServerUrl(),
    listApps: () => runtimeSupervisor ? runtimeSupervisor.listPluginApps() : listPluginAppsFromProductServer(),
    showSheet: showNativeApprovalSheet,
    pickParent: () => BrowserWindow.getFocusedWindow() ?? mainWindow(),
    log: (message, error) => logMainError(message, error ?? 'peer use')
  }).stop;
  // #861: the sheet behind `term.submit`. Registered once at init; the audit purge drops expired rotated files.
  if (!disposeAgentSubmitApproval) {
    /* v8 ignore start -- built-Electron wiring; createAgentSubmitApproval and the audit are unit-tested */
    const submitApproval = createAgentSubmitApproval({
      listApps: () => runtimeSupervisor ? runtimeSupervisor.listPluginApps() : listPluginAppsFromProductServer(),
      describe: (sessionId, projectId) => {
        const session = ptys.getSession(sessionId);
        const project = store.listProjects().find((candidate) => candidate.id === projectId);
        return session && project ? { agentTitle: session.title || 'CLI Agent', projectName: project.name } : null;
      },
      showSheet: showNativeApprovalSheet,
      pickParent: () => BrowserWindow.getFocusedWindow() ?? mainWindow(),
      log: (message, error) => logMainError(message, error ?? 'agent submit approval')
    });
    setSubmitApprovalHandler(submitApproval.request);
    disposeAgentSubmitApproval = submitApproval.dispose;
    void promptAudit.purge();
    /* v8 ignore stop */
  }
  // Start the Zana Mobile gateway if the user has enabled phone access. It must
  // start only after ensureRendererStaticHost() has called
  // setProductionRendererOrigin(): the gateway resolves its loopback upstream
  // (productServerUrl) at start, and before that it falls back to :8780, which
  // makes peer/phone connections close with 1011 after an app restart. A start
  // failure (e.g. port already held by another process) is recorded on the manager
  // and surfaced through `mobile:status`; it must never abort boot.
  if (store.getConfig().mobileGatewayEnabled === true) {
    mobileGateway.start().catch((err) => logMainError('mobileGateway.start', err));
  }
  markStartup('window-requested');
  if (!unscopedWindow()) createWindow();
  deepLinks.arm();
  void sharedClient.restore().catch(error => logMainError('sharedClient.restore', error));
  // Reconcile only this instance's recorded tmux sessions, never another app's
  // cc-* sessions on the shared default socket. Kill owned sessions from a
  // previous run that no live pty is bound to. Runs
  // ONCE on boot, after a grace delay so the renderer's session-restore can
  // re-spawn its tabs first (each re-attaches via `tmux new-session -A`, making
  // it live and thus NOT an orphan). Liveness is the main process's own pty map
  // (ptys.getSession) — authoritative, unlike the restore snapshot which lives
  // in renderer localStorage and isn't readable here. Team lifecycle startup
  // reconciliation always runs; local tmux reaping runs only for scope `all`.
  /* v8 ignore next -- lifecycle callback is covered at built-Electron boundary */
  teamLifecycleReconcileTimer = setTimeout(() => {
    teamLifecycleReconcileTimer = null;
    void (async () => {
      if (store.getConfig().tmuxScope === 'all') {
        const ownedTmuxIds = new Set(restoreCapabilities.list().flatMap(entry => entry.sessionId ? [entry.sessionId] : []));
        const reaped = await reapOrphanTmuxSessions(ownedTmuxIds, (sessionId) => ptys.getSession(sessionId) !== null);
        for (const sessionId of reaped) restoreCapabilities.removeSession(sessionId);
        if (reaped.length > 0) {
          console.log(`[tmux] reaped ${reaped.length} orphan session(s): ${reaped.join(', ')}`);
        }
      }
      const recovered = new Set(
        ptys.listAll().filter((session) => session.status !== 'exited').map((session) => session.id)
      );
      // Boot orphan-reap backstop (runs UNCONDITIONALLY, independent of tmuxScope).
      // A quit or hard crash cannot complete the async graceful reap before the
      // process exits, so any ledgered remote agent NOT re-attached this run
      // (`recovered`) is an orphan burning remote CPU — SIGKILL it by the PID we
      // captured at spawn. A headless remote can never re-attach, so it is always
      // an orphan; a tmux-backed remote the renderer re-attached is in `recovered`
      // and correctly spared. Only entries whose reap is CONFIRMED are pruned;
      // an unreachable box stays on disk to retry next boot.
      try {
        const orphans = remoteReapOrphans(await remoteReapLedger.list(), recovered);
        const reapedRemote: string[] = [];
        for (const orphan of orphans) {
          if (await ptys.reapRemoteProcess(orphan)) reapedRemote.push(orphan.sessionId);
        }
        if (reapedRemote.length > 0) {
          await remoteReapLedger.removeMany(reapedRemote);
          console.log(`[remote-reap] killed ${reapedRemote.length} orphan remote agent(s): ${reapedRemote.join(', ')}`);
        }
      } catch (err) {
        logMainError('remoteReap.bootOrphanReap', err);
      }
       await teamLifecycleIntegration.reconcileStartup([...recovered]);
       await reconcileModernMembers();
      await squadExecutionService.reconcileActive();
      await sweepUnretainedSquadWorktrees({ executionStore, projects: store, sweepManagedWorktrees, logError: logMainError });
      /* v8 ignore next -- boot callback runs in built Electron; helper is unit-tested */
      const flushBlockerNotices = await flushBlockerNoticesAtBoot(squadExecutionService, logMainError);
      await squadExecutionService.redispatchStalled();
      await squadExecutionService.drainPendingCoordinatorWakes();
      flushStaleWorkerInjections();
      // Vite attaches to a separate server without the utility-process progress events.
      // Do not leave approvals and replies waiting for the 30-second claim sweep.
      if (process.env.ELECTRON_RENDERER_URL) {
        devSquadProgressTimer ??= setInterval(() => {
          if (modernMemberStatus.size && !modernReconcilePending) {
            void reconcileModernMembers().catch(error => logMainError('squad modern progress', error));
          }
        }, 2_000);
      }
      executionClaimReconcileTimer ??= setInterval(() => {
        void reconcileModernMembers().then(() => squadExecutionService.reconcileActive()).catch((err) => logMainError('execution.reconcileActive', err));
        void squadExecutionService.redispatchStalled().catch((err) => logMainError('execution.redispatchStalled', err));
        void squadExecutionService.sweepVisibility().catch((err) => logMainError('execution.sweepVisibility', err));
        // Deliver a queued coordinator wake BEFORE escalating its blocker: a remote
        // coordinator never emits a raw idle edge, so this poll is the only path that
        // gets the self-heal ask in front of it. Escalation is the fallback if it
        // still stays stuck past COORDINATOR_BLOCKER_ESCALATE_MS.
        void squadExecutionService.drainPendingCoordinatorWakes().catch((err) => logMainError('execution.drainPendingCoordinatorWakes', err));
        void squadExecutionService.escalateStaleCoordinatorBlockers().catch((err) => logMainError('execution.escalateStaleCoordinatorBlockers', err));
        /* v8 ignore next -- interval callback runs in built Electron */
        flushBlockerNotices();
        flushStaleWorkerInjections();
      }, EXECUTION_CLAIM_RECONCILE_INTERVAL_MS);
      await squadExecutionService.pruneRetainedSources();
    })().catch((err) => logMainError('teamLifecycle.reconcileStartup', err))
      // Report-back replay waits until sessions are restored and the server runtime is up, and
      // runs even if a step above failed; until then the notifier leaves runs unreported.
      .finally(() => squadProposalNotifier.replayUnreported().catch((error) => logMainError('squad proposals replayUnreported', error)));
  }, store.getConfig().tmuxScope === 'off' ? 0 : TMUX_REAP_GRACE_MS);
  // Auto-update: build the updater (a no-op shim in dev), kick one check on
  // boot, and arm the periodic background poll (every 30 min, cleared in
  // before-quit per CLAUDE.md #3). Notify-only — nothing downloads until the
  // user opts in; the renderer surfaces status via IPC.updates.onStatus. A
  // newer version also lands in the inbox once (deduped) so the user sees it
  // even with Settings closed. Best-effort — a failed check never blocks boot.
  // Surface a freshly-discovered update to the inbox exactly once per version,
  // so a 30-min poll that re-finds the same release doesn't re-notify. We tap
  // the same status stream the renderer consumes by wrapping the updater's
  // `safeSend` — no second event channel to keep in sync.
  let lastInboxedUpdateVersion: string | undefined;
  const updaterSend = (channel: string, ...args: unknown[]) => {
    if (channel === IPC.updates.onStatus) {
      const status = args[0] as UpdateStatus | undefined;
      if (
        status?.kind === 'available' &&
        status.version &&
        status.version !== lastInboxedUpdateVersion
      ) {
        const anchor = store.listProjects()[0];
        // Only mark the version done once an entry is actually appended.
        // Marking it before the anchor check would, when no project exists yet,
        // suppress the notice forever for this version even after the user adds
        // a project — so a later poll could still deliver it.
        if (anchor) {
          lastInboxedUpdateVersion = status.version;
          void inboxStore
            .append({
              projectId: anchor.id,
              projectLabel: anchor.name,
              subject: `Update available — v${status.version}`,
              comments:
                `**Update available — v${status.version}**\n\n` +
                'A newer version of Zana is ready. Open **Settings → About** ' +
                'to install it now or have it apply on your next restart.'
            })
            .catch((err) => logMainError('updater inbox notify', err));
        }
      }
    }
    safeSend(channel, ...args);
  };
  updater = createUpdater({
    safeSend: updaterSend,
    log: logMainError,
    getSkippedVersion: () => store.getConfig().skippedUpdateVersion,
    setSkippedVersion: (version) => {
      store.setConfig({ skippedUpdateVersion: version });
    },
    // Arm the simulate() affordance at the updater level. The LIVE gate is the
    // `enableUpdateSimulation` config re-checked in the `updates:simulate` IPC
    // handler (Rule 1 — main authorizes, and the flag can toggle at runtime);
    // this just lets an armed IPC call through.
    allowSimulation: true,
    // "Restart now" is already consent to kill live terminals — skip the
    // before-quit prompt so the button cannot look like a no-op.
    prepareQuitForUpdate: () => {
      quitConfirmed = true;
    }
  });
  updater.checkForUpdates({ manual: false }).catch((err) => logMainError('updater.checkForUpdates', err));
  updater.start();

  // "What's New" on first launch after an update. Compare the persisted
  // lastSeenVersion against the running version (main owns both — Rule 1; the
  // renderer never decides which notes to show). If we've advanced, STASH a
  // pending (lastSeen, current] window; the renderer pulls it via
  // `consumeWhatsNew` on mount, which is what advances the baseline — so a
  // late-attaching listener can't miss it and it fires exactly once. A
  // first-ever launch (no baseline) writes the baseline silently and stashes
  // nothing — a fresh install shouldn't be interrupted by a modal.
  try {
    const currentVersion = app.getVersion();
    const lastSeen = store.getConfig().lastSeenVersion ?? null;
    if (!lastSeen) {
      store.setConfig({ lastSeenVersion: currentVersion });
    } else if (compareVersions(currentVersion, lastSeen) > 0) {
      pendingWhatsNew = { fromVersion: lastSeen, toVersion: currentVersion };
    }
  } catch (err) {
    logMainError('whats-new boot check', err);
  }

  // First-run dependency doctor: detect companion CLIs (Claude Code, Cursor,
  // OpenCode, Pi, Codex, Salesforce) and surface anything missing so the user
  // can auto-install or copy the manual command from the in-app setup
  // checklist. The renderer subscribes via IPC.deps.onStatus and decides
  // whether to auto-open the checklist (only when a *required* CLI is missing
  // AND the user hasn't dismissed it — gated on AppConfig.setupDismissed in
  // the store init, mirroring the walkthrough). Best-effort — a failed check
  // never blocks boot. The check runs once here; the periodic poll lives in
  // the updater, not here, since dependency state only changes on explicit
  // user action.
  const startupDoctor = createDoctor({
    safeSend,
    log: logMainError,
    setDismissed: (dismissed) => {
      store.setConfig({ setupDismissed: dismissed });
    }
  });
  doctor = startupDoctor;
  // Startup discovery executes installed provider CLIs. Claude's `doctor`
  // invokes `/usr/bin/security -i` on macOS, which escapes the isolated HOME
  // and raises a real login-Keychain prompt. Keep manual dependency checks
  // available, but never probe host credentials during an isolated E2E boot.
  runStartupDependencyDoctor(
    E2E_LAUNCH,
    () => startupDoctor.check(),
    (err) => logMainError('dependencyDoctor.check', err)
  );
  // Boot the CLI control plane (UDS at ~/.zcc/control.sock). Errors are logged
  // but non-fatal — the GUI works without the CLI. Started once here (CLAUDE.md
  // #3), torn down in before-quit. All op handlers reuse main's existing
  // authority: createTerminalConfined for path confinement, the scheduler/store
  // APIs the IPC handlers use, and the agent registry/message log the mesh uses.
  const controlDir = resolveZccDataDir(process.env, app.getPath('home'));
  ensureProductServerCredential();
  startControlPlane({
    requestPluginToolApproval: pluginApprovalHandler.requestToolApproval,
    respondInteraction: createInteractionResponder({ serverUrl: productServerUrl, secret: ensureProductServerCredential }),
    invokeSharedProduct,
    socketPath: join(controlDir, 'control.sock'),
    tokenPath: join(controlDir, 'control.token'),
    log: (m) => console.log(m),
    /* v8 ignore next -- wiring read by the control-plane service at call time; consumer unit-tested in control-plane.test.ts */
    getAppConfig: () => store.getConfig(),
    listProjects: () =>
      store.listProjects().map((p) => ({ id: p.id, name: p.name, tag: p.tag, path: p.path })),
    listTerminals: (projectId?: string) =>
      (projectId ? ptys.list(projectId) : ptys.listAll()).map((session) => withInputState(session, (id) => ptys.getInputState(id))),
    getSession: (sessionId) => {
      const session = ptys.getRememberedSession(sessionId);
      return session ? withInputState(session, (id) => ptys.getInputState(id)) : null;
    },
    createTerminal: (req, caller) => {
      const owner = caller.class === 'orchestrator' && caller.sessionId
        ? ptys.getSession(caller.sessionId)
        : null;
      return launchAuthorizedTerminal({
        ...req,
        ...(owner?.cohort ? {
          cohort: {
            ...owner.cohort,
            role: 'worker' as const,
            slotId: `orchestrator-child:${randomUUID()}`
          }
        } : {})
      }, {
        kind: 'automation',
        id: owner ? `control-plane:orchestrator:${owner.id}` : 'control-plane:operator'
      });
    },
    closeTerminal: (sessionId) => {
      if (ptys.getSession(sessionId)) {
        ptys.close(sessionId);
        return true;
      }
      return ptys.getRememberedSession(sessionId) !== null;
    },
    // `term close-summary`: summarize the sessions' work to the inbox, then
    // close them. Reuses the SAME CloseSummaryService the Agents-board
    // Close-idle action uses — one summarize-then-close path for every surface.
    summarizeAndCloseTerminals: (projectId, sessionIds, summarize) =>
      closeSummary.summarizeAndClose(projectId, sessionIds, { summarize }),
    replyTerminal: createAdmittedTerminalReply({
      getSession: (id) => ptys.getSession(id),
      admit: admitPtyDispatch,
      reply: (id, text) => ptys.reply(id, text)
    }),
    insertTerminalText: (input, callerClass) => terminalPromptOps.insert(input, callerClass),
    submitTerminalText: (input, callerClass) => terminalPromptOps.submit(input, callerClass),
    getAgentStatus: (sessionId) => agentStatus.get(sessionId),
    isLiveSession: (sessionId) => ptys.getSession(sessionId) !== null,
    // App-attested orchestrator gate: a session is promoted past agent-class
    // only when MAIN stamped it as its cohort's orchestrator at launch. The
    // stamp lives on the live session record (host-set, never self-declared),
    // so it's authoritative while the session lives and gone when it exits.
    isOrchestratorSession: (sessionId) =>
      ptys.getSession(sessionId)?.cohort?.role === 'orchestrator',
    verifySessionCredential: verifySessionControlCredential,
    verifyProductServerCredential,
    invalidateModelCatalog: invalidateHarnessModelCatalog,
    previewCliFinishedRetention: (policy) => finishedRetention.preview(policy),
    authorizeOrchestratorMutation: (sessionId, op, args) => {
      const orchestrator = ptys.getSession(sessionId);
      if (!orchestrator || orchestrator.cohort?.role !== 'orchestrator') {
        return { ok: false, reason: 'orchestrator session is not live' };
      }
      if (op === 'term.create') {
        return args.projectId === orchestrator.projectId
          ? { ok: true }
          : { ok: false, reason: 'orchestrator may launch only in its cohort project' };
      }
      const requestedIds = op === 'term.close'
        ? [args.sessionId]
        : Array.isArray(args.sessionIds) ? args.sessionIds : [];
      const closable = requestedIds.every((id) => {
        if (typeof id !== 'string' || id === sessionId) return false;
        const target = ptys.getSession(id);
        return target?.projectId === orchestrator.projectId
          && target.cohort?.cohortId === orchestrator.cohort?.cohortId;
      });
      if (op === 'term.close-summary' && args.projectId !== orchestrator.projectId) {
        return { ok: false, reason: 'orchestrator may summarize only its cohort project' };
      }
      return closable
        ? { ok: true }
        : { ok: false, reason: 'orchestrator may close only sessions in its cohort' };
    },
    sendPeerMessage: threadPeerRuntime.sendPeerMessage,
    listAgents: () => agentRegistry.list(),
    // Persona catalogue → non-sensitive metadata (id/name/description/profile/
    // model). Read-only; lets the CLI resolve `--persona <name>` against the
    // SAME live set the app uses (built-ins included), which the file-based
    // reader can't see.
    listPersonas: () => personas.list().map(toPersonaSummary),
    // Team catalogue → non-sensitive metadata; the `team.list` control-plane op.
    listTeams: () => {
      const personaById = new Map(personas.list().map((persona) => [persona.id, persona]));
      return teams.list().map((team) => toTeamSummary(team, (id) => personaById.get(id)));
    },
    // Mirror the agent_send MCP tool: resolve handle (any project) → session id,
    // inject if the target is at rest (any harness), always audit to the message log.
    sendToAgent: (to, message) => {
      let target = agentRegistry.find({ handle: to })[0] ?? agentRegistry.get(to);
      if (!target) return { ok: false, error: `no agent found for "${to}"` };
      const injectable = isRestfulAgentState(agentStatus.get(target.sessionId));
      const delivered = injectable
        ? ptys.reply(target.sessionId, `[message from operator] ${message}`)
        : false;
      const targetLabel = agentLabel(target);
      const msg = agentMessageLog.append({
        fromSessionId: 'cli:operator',
        fromHandle: 'operator',
        toSessionId: target.sessionId,
        toHandle: targetLabel,
        projectId: target.projectId,
        body: message,
        deliveredAt: delivered ? Date.now() : undefined
      });
      return { ok: true, delivered, handle: targetLabel, id: msg.id };
    },
    listSchedules: () => scheduler.list(),
    ...scheduleControlApi,
    runScheduleNow: async (id) => {
      try {
        if (scheduler.get(id).kind === 'team') return { ok: false, code: 'REVIEW_REQUIRED', message: 'Review launch settings in Scheduler before running this Team schedule.' };
        return { ok: true, value: await scheduler.runNow(id) };
      } catch (err) {
        return { ok: false, code: 'RUN_FAILED', message: String(err) };
      }
    },
    setScheduleEnabled: async (id, enabled) => {
      try {
        const task = await scheduler.setEnabled(id, enabled);
        if (!task) return { ok: false, code: 'NOT_FOUND', message: `schedule not found: ${id}` };
        return { ok: true, value: task };
      } catch (err) {
        return { ok: false, code: 'SET_ENABLED_FAILED', message: String(err) };
      }
    },
    teamOps: createMainTeamProductOps(),
    pluginCommands: process.env.ELECTRON_RENDERER_URL
      ? createLoopbackPluginCommands(productServerUrl())
      : undefined,
    pluginHost: runtimeSupervisor
      ? {
          install: (source) => runtimeSupervisor!.installPlugin(source),
          enable: (id) => runtimeSupervisor!.enablePlugin(id),
          disable: (id) => runtimeSupervisor!.disablePlugin(id),
          remove: (id) => runtimeSupervisor!.removePlugin(id),
          reload: (id) => runtimeSupervisor!.reloadPlugin(id),
          logs: (id, n) => runtimeSupervisor!.pluginLogs(id, n),
          search: (query) => runtimeSupervisor!.searchPlugins(query),
          outdated: () => runtimeSupervisor!.outdatedPlugins(),
          update: (id) => runtimeSupervisor!.updatePlugin(id),
          updateAll: () => runtimeSupervisor!.updateAllPlugins(),
          listMarketplaces: () => runtimeSupervisor!.listMarketplaces(),
          addMarketplace: (url) => runtimeSupervisor!.addMarketplace(url),
          refreshMarketplace: (url) => runtimeSupervisor!.refreshMarketplace(url),
          removeMarketplace: (url) => runtimeSupervisor!.removeMarketplace(url),
          cliContributions: () => runtimeSupervisor!.pluginCliContributions(),
          runCliCommand: (id, argv, context) => runtimeSupervisor!.runPluginCli(id, argv, context)
        }
      : undefined
  })
    .then((handle) => {
      controlPlane = handle;
    })
    .catch((err) => logMainError('startControlPlane', err));
  app.on('activate', () => {
    // Dock-reactivate must restore the full shell. Recreate it when no UNSCOPED
    // window is live — not merely when zero windows exist — so a user who closed
    // the main window but left a scoped project window open can still get back.
    companionHost.onAppOpened();
    if (sharedClient.showSelected()) return;
    if (!unscopedWindow()) createWindow();
    else showMainWindow();
  });
  // Loud-tier dock badge reset (Rule 3: registered ONCE here, never per
  // createWindow). Any window regaining focus means the user is back, so the
  // "loud entries missed while away" counter clears uniformly regardless of
  // which window they returned to.
  app.on('browser-window-focus', inboxNotifications.clearBadge);
}

app.on('window-all-closed', () => {
  // On macOS the app stays alive after the last window closes (standard
  // behavior), so we must NOT kill the ptys here — background sessions are
  // meant to keep running. Teardown happens in `before-quit`. On other
  // platforms closing the last window quits, which routes through
  // before-quit and its confirmation below.
  if (process.platform !== 'darwin') app.quit();
});

const quitGuard = createQuitGuard({
  isConfirmed: () => quitConfirmed,
  setConfirmed: () => { quitConfirmed = true; },
  shouldConfirm: () => store.getConfig().confirmQuitOnLiveSessions !== false,
  terminalCount: () => ptys.liveCount(),
  threadCount: () => readQuitThreadCount(productServerUrl()),
  confirm: async (count, unknownThreads) => {
    const opts = {
      type: 'warning' as const,
      buttons: ['Quit', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: unknownThreads
        ? 'Quit and end running sessions?'
        : `Quit and end ${count} running session${count > 1 ? 's' : ''}?`,
      detail: unknownThreads
        ? 'Agent activity could not be checked. Quitting will interrupt any running agents and terminate terminals.'
        : 'Quitting will interrupt running agents and terminate terminals, including background sessions.'
    };
    // CLI-friendly mode (#853): finished and quit-time agents come back as Done cards on relaunch.
    if (isCliFriendlyMode(store.getConfig())) {
      opts.detail += '\n\nOpen CLI agents in local projects will reopen on the same conversations the next time you start Zana. Shells and background runs are not reopened.';
    }
    const result = await onVisibleParent(mainWindow(), (win) => dialog.showMessageBox(win, opts), () => dialog.showMessageBox(opts));
    return result.response === 0;
  },
  quit: () => app.quit(),
  log: (error) => logMainError('quit activity check', error)
});

let namedChecksShutdownComplete = false;
let namedChecksShutdown: Promise<void> | undefined;
app.on('before-quit', (event) => {
  // Keep services alive while the authoritative activity probe and confirmation run.
  // Update restarts set quitConfirmed after their own consent and bypass this guard.
  if (!quitGuard.allowQuit(event)) return;
  if (!namedChecksShutdownComplete) {
    event.preventDefault();
    namedChecksShutdown ??= disposeSquadNamedChecks().catch(error => logMainError('namedCheckRunner.dispose', error)).finally(() => {
      namedChecksShutdownComplete = true;
      app.quit();
    });
    return;
  }
  windowShutdownStarted = true;
  runtimeRecovery.dispose();
  ptyLifecycle.dispose();
  // Quit can bypass a usable per-window close transition. Clear native maximize
  // state here too, so macOS cannot restore a maximized window on next launch.
  for (const controller of boundsControllers.values()) controller.flushForClose();
  scheduler.stopWatching();
  scheduler.stopAll();
  goals.stopWatching();
  goals.stopAll();
  followups.stopWatching();
  workerApiErrorRecovery.dispose();
  squadWorkerRestarter.dispose();
  squadExecutionService.dispose();
  squadProposalNotifier.dispose();
  squadTerminalRetrier.dispose();
  executionStorage.close();
  clearInterval(devSquadProgressTimer);
  devSquadProgressTimer = undefined;
  if (executionClaimReconcileTimer) {
    clearInterval(executionClaimReconcileTimer);
    executionClaimReconcileTimer = null;
  }
  updater?.stop();
  tray?.stop();
  tray = null;
  menubar?.stop();
  menubar = null;
  stopTitleBarOverlayTheme?.();
  stopTitleBarOverlayTheme = null;
  companion?.stop();
  companion = null;
  templates.stop();
  quickPrompts.stop();
  promptRegistry.stop();
  personas.stop();
  teams.stop();
  libraryStore.stop?.();
  libraryNotifications.dispose();
  projectsNotifications.dispose();
  feedStore.stop();
  projectCatalogs.stop();
  skillBundles.stop();
  scheduleGroups.stop();
  stopSkillsWatchers();
  stopExtensionsWatcher();
  localExtensionWatcher.shutdown();
  if (squadStagingSweepTimer) { clearInterval(squadStagingSweepTimer); squadStagingSweepTimer = null; }
  // Kill every out-of-process extension child (P3-A). Electron also reaps a
  // utilityProcess on app quit, but tear down explicitly so teardown() runs and
  // no orphan lingers if quit is slow. Fire-and-forget — quitting won't block.
  void extProcessHost.teardownAll();
  // Tear down the in-process BUILT-IN modules too (Finding B): otherwise a
  // built-in's timers and in-flight fetches keep running until the OS reaps
  // the process. Same fire-and-forget shape as the disk-ext teardown above —
  // don't block quit on it.
  void moduleHost.teardownAll();
  // Kill every live microVM playground guest (Rule 3): the pool holds persistent
  // libkrun VMs that must be stopped so they don't outlive quit.
  microVmPool.disposeAll();
  // Tear down every live stream subscription (Rule 3): the relay holds persistent
  // SSE/socket connections that would otherwise outlive quit.
  streamRelay.disposeAll();
  if (agentMessagePruneTimer) {
    clearInterval(agentMessagePruneTimer);
    agentMessagePruneTimer = null;
  }
  if (teamLifecycleReconcileTimer) {
    clearTimeout(teamLifecycleReconcileTimer);
    teamLifecycleReconcileTimer = null;
  }
  if (ptyReapTimer) {
    clearInterval(ptyReapTimer);
    ptyReapTimer = null;
  }
  if (finishedRetentionTimer) {
    clearInterval(finishedRetentionTimer);
    finishedRetentionTimer = null;
  }
  if (conversationHistoryEvictTimer) {
    clearInterval(conversationHistoryEvictTimer);
    conversationHistoryEvictTimer = null;
  }
  // Release any held power-save block + pending grace timer (Rule 3).
  keepAwake.shutdown();
  stopAgentSoundEvents?.();
  stopAgentSoundEvents = undefined;
  agentSounds.shutdown();
  // Release the loud-tier inbox subscription (Rule 3).
  offLoudInboxAppended?.();
  offLoudInboxAppended = null;
  stopPeerUsePrompts?.();
  stopPeerUsePrompts = null;
  disposeAgentSubmitApproval?.();
  disposeAgentSubmitApproval = null;
  setSubmitApprovalHandler();
  // Local tmux owns persistent inner processes. Let process teardown close our
  // client naturally; explicitly killing it emits a false terminal exit that
  // marks Team lifecycle state dead before next launch can reattach.
  // CLI-friendly mode (#853): the pty exit event may not run before the process ends, so mark the agents
  // about to be killed as kept Done cards now. Tmux-backed agents survive and reattach, so they are skipped.
  try {
    const friendly = isCliFriendlyMode(store.getConfig());
    const ending = friendly ? ptys.listEndingAtShutdown() : [];
    // #855: a new quit clears every earlier open-at-quit marker; only this quit's newest agents get one.
    // before-quit can fire twice (confirm, then quit again); a repeat pass with nothing live must not wipe the marks.
    if (!friendly || ending.length > 0) restoreCapabilities.clearAllOpenAtQuit();
    if (friendly) {
      const projects = store.listProjects();
      const marked = new Set(selectQuitMarks(ending, {
        findSession: (id) => restoreCapabilities.findSession(id),
        isLocalRegisteredProject: (projectId) => projects.some((project) => project.id === projectId && !project.remote)
      }));
      const quitAt = Date.now();
      for (const session of ending) {
        if (!isKeepableSession(session.id)) continue;
        const openAtQuit = marked.has(session.id) ? quitAt : undefined;
        // Protect the entry (kept + marker) before refreshRestoreCapability rewrites it: that write alone leaves
        // an exited, unkept entry, which store eviction drops first when the ledger is over its cap (#855).
        restoreCapabilities.markExited(session.id, quitAt, { kept: true, ...(openAtQuit != null ? { openAtQuit } : {}) });
        refreshRestoreCapability({ ...session, status: 'exited' });
        keepAndTrim(session.id, session.projectId, openAtQuit);
      }
    }
  } catch (error) {
    logMainError('keep agents at quit', error);
  }
  ptys.killAll({ preserveLocalTmux: true });
  desktopBrowserBrokerClient.stop();
  desktopBrowserBroker.dispose();
  desktopBrowserViewManager.destroyAll();
  setBrowserAutomationHost(null);
  setDesktopBrowserBroker(null);
  if (mcpServer) {
    const handle = mcpServer;
    mcpServer = null;
    handle.close().catch((err) => logMainError('mcpServer.close', err));
  }
  if (controlPlane) {
    const handle = controlPlane;
    controlPlane = null;
    handle.close().catch((err) => logMainError('controlPlane.close', err));
  }
  sharedClient.close();
  mobileGateway.close().catch((err) => logMainError('mobileGateway.close', err));
  if (runtimeSupervisor) {
    const runtime = runtimeSupervisor;
    runtimeSupervisor = null;
    setRuntimeHostSupervisor(null);
    runtime.close().catch((err) => logMainError('runtimeSupervisor.close', err));
  }
});

process.on('uncaughtException', (err) => {
  logMainError('uncaughtException', err);
});
process.on('unhandledRejection', (reason) => {
  logMainError('unhandledRejection', reason);
});

// Disable navigation to external URLs in the renderer; open in browser instead
app.on('web-contents-created', (_e, contents) => {
  contents.on('render-process-gone', (_event, details) => {
    const win = BrowserWindow.fromWebContents(contents);
    if (win) conversationHistory.releaseWindow(win.id);
    logMainError('render-process-gone', details.reason);
  });
  contents.on('did-fail-load', (_event, code, description, url) => {
    logMainError('did-fail-load', `${code} ${description} (${url})`);
  });
  const isHttpUrl = (value: string) => {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  };
  const preventExternalNavigation = (event: Electron.Event, url: string) => {
    if (!isTrustedRendererUrl(url) && !allowsSharedNavigation(contents, url) && !desktopBrowserViewManager.allowsNavigation(contents, url)) event.preventDefault();
  };
  contents.on('will-navigate', preventExternalNavigation);
  contents.on('will-redirect', preventExternalNavigation);
  contents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
});

app.on('child-process-gone', (_event, details) => {
  logMainError('child-process-gone', details.type + ':' + details.reason);
});
