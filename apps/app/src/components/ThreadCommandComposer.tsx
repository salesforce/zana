import { registerThreadContextControls, notifyThreadSubmitted } from '../plugins/thread-context-target.js';
import { usePluginAssistantPageContext } from '../plugins/plugin-assistant-context.js';
import { z } from 'zod';
import { promptInputSchema, type PluginPageContext, type PromptInput } from '@zana-ai/zcc-domain/thread-runtime';
import type { ContextReference } from '@zana-ai/zcc-plugin-sdk/app';
import { PLUGIN_CREATE_UI_ENABLED } from '../lib/plugin-create-ui.js';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Laptop, Minimize2, Paperclip, Reply, Square, X, Zap } from 'lucide-react';
import { ZanaSpinner } from './fairy/ZanaSpinner.js';
import { useNavigate } from 'react-router-dom';
import type { Project } from '@zana-ai/zcc-domain/product';
import type { ThreadContextWindowUsage } from '@zana-ai/zcc-server-contract';
import { product } from '../lib/product-client.js';
import { runHostInstallWithDrawer } from '../lib/host-install-run.js';
import { copyText } from '../lib/copy-text.js';
import { useData, useUi } from '../store.js';
import { useThreads } from '../thread-store.js';
import { newThreadLocationPath } from '../lib/machine-projects.js';
import { getThreadRoutePath } from '../lib/route-paths.js';
import { useRouteState } from '../hooks/useRouteState.js';
import {
  CommandComposer,
  ComposerIconButton,
  ComposerToolbar
} from './ui/CommandComposer.js';
import { EnvironmentPicker, defaultWorkspaceChoice, type WorkspacePickerValue } from './EnvironmentPicker.js';
import { HostSshIdentityDialog } from './HostSshIdentityDialog.js';
import { ComposerHostActionChip } from './ComposerHostActionChip.js';
import {
  bootstrapOutcome,
  composerBootstrapErrorMessage,
  isForeignExecutionHost,
  resolveComposerHostAction,
  shouldBlockComposerSend
} from './composer-host-status.js';
import { defaultHostId, useHosts } from '../hooks/useHosts.js';
import { usePublicAppUrl } from '../hooks/usePublicAppUrl.js';
import { PopoverPicklist } from './ui/PopoverPicklist.js';
import { ThreadPermissionPicker, ThreadPermissionPolicyNotice } from './thread/pickers/ThreadPermissionPolicy.js';
import { ComposerModePicker } from './thread/pickers/ComposerModePicker.js';
import { ModelReasoningPicker } from './thread/pickers/ModelReasoningPicker.js';
import { ReasoningEffortPicker } from './thread/pickers/ReasoningEffortPicker.js';
import { ComposerSendModePicker } from './thread/pickers/ComposerSendModePicker.js';
import { COMPOSER_SEND_MODE_OPTIONS } from './thread/pickers/composer-send-mode-options.js';
import { ComposerSettingsPill, type SettingsGroup } from './composer/ComposerSettingsPill.js';
import { ComposerModeIcon } from './thread/pickers/composer-mode-icon.js';
import { isComposerHiddenReasoningLevel, REASONING_LABELS } from './thread/pickers/reasoning-labels.js';
import { permissionModeOptionsFor } from './thread/pickers/permission-mode-options.js';
import { useThreadPermissionMode } from './thread/pickers/useThreadPermissionMode.js';
import {
  applyComposerWorkMode,
  consumeComposerModeCycle
} from './thread/pickers/composer-mode.js';
import {
  composerModeEntries,
  visibleAcpModeOptions
} from '@zana-ai/zcc-domain/thread-runtime';
import { fallbackProviderOption, isOfferedModernProvider } from './thread/pickers/fallback-models.js';
import { useThreadComposerOptions } from './thread/pickers/useThreadComposerOptions.js';
import { resolveThreadProviderDefault } from '@zana-ai/zcc-domain/launch-provider';
import { VoiceRecordingBar } from './thread/voice/VoiceRecordingBar.js';
import { useVoiceInput } from './thread/voice/useVoiceInput.js';
import { VoiceMicButton } from './thread/voice/VoiceMicButton.js';
import { appendVoiceDraft, consumeVoiceDraft, subscribeVoiceDrafts, voiceDraft } from './thread/voice/voice-drafts.js';
import { persistComposerImages } from '../lib/prompt-attachments.js';
import { shouldShowThreadStop } from './thread/thread-timeline-model.js';
import { resolveThreadSubmitMode } from './thread/thread-submit-mode.js';
import { promptHistoryTexts, stepPromptHistory } from './thread/prompt-history-step.js';
import { ThreadContextMeter } from './thread/ThreadContextMeter.js';
import { ComposerProjectPicker } from './ComposerProjectPicker.js';
import { preferredComposerProjectId, resolveComposerProjectId, type ComposerProjectSelectionProps } from './composer-project-default.js';
import { useBooleanPreference } from '../lib/use-boolean-preference.js';
import { PluginComposerChrome } from '../plugins/PluginComposerChrome.js';
import { ConversationStarters } from './composer/ConversationStarters.js';
import { PluginComposerAdvanced, PluginComposerMeta } from '../plugins/PluginComposerSlots.js';
import {
  NAVIGATE_TO_THREAD_ON_CREATE_DEFAULT,
  NAVIGATE_TO_THREAD_ON_CREATE_KEY,
  resolveThreadSendMode
} from '../lib/thread-composer-preferences.js';
import { dispatchOptimisticUserMessage, dispatchThreadMessageSent, dispatchThreadStopRequested } from './thread/timeline/thread-optimistic-events.js';
import { ComposerPromptField } from './composer/ComposerPromptField.js';
import { ThreadComposerToolbar } from './composer/ThreadComposerToolbar.js';
import { focusComposerControl } from './composer/focus-composer-control.js';
import { useComposerPromptField, type ComposerKeyInterceptor } from './composer/use-composer-prompt-field.js';
import { canNavigatePromptHistory } from './composer/prompt-history-navigation.js';
import { ComposerDraftProvider, useComposerDraft, useComposerSession, useComposerSetting } from './composer/ComposerDraft.js';
import { ProviderCliBanner } from './composer/ProviderCliBanner.js';
import { useComposerProviderCli } from './composer/use-composer-provider-cli.js';
import { useCompactLayout } from '../hooks/useCompactLayout.js';
import { ComposerRunSettings, composerRunSummary } from './composer/ComposerRunSettings.js';
import { useMobileComposerExpansion } from './composer/useMobileComposerExpansion.js';
import { COMPOSER_TERMINAL_COMMAND, parseComposerTerminalCommand, submitComposerTerminalCommand } from './composer/composer-terminal-command.js';
import '../styles/mobile-composer.css';
import { setBasicUiMode, useBasicUi } from '../lib/basic-ui.js';
import { BasicTeamActions } from './basic/BasicTeamActions.js';
import { BasicProjectPicker } from './basic/BasicProjectPicker.js';

export type ThreadSendMode = 'start' | 'auto' | 'steer' | 'queue-if-active' | 'steer-if-active';

export interface ThreadCommandComposerProps extends ComposerProjectSelectionProps {
  teamBot?: { owner: string; name: string };
  project?: Project;
  sendMessage?: typeof product.threads.send;
  /** Adds the surrounding page's context to a submitted message. */
  prepareInput?: (input: PromptInput[]) => PromptInput[];
  /** Explicit target for a new draft, including a machine-specific Default Project. */
  initialHostId?: string;
  threadId?: string;
  /** Use the source thread's execution context while drafting a reply in a new thread. */
  draftReply?: { sourceThreadId: string; sourceSeq: number; prepare: () => Promise<string> };
  hideLocation?: boolean;
  threadedSend?: {
    replyTo?: { sourceSeq: number; title: string; cancel: () => void };
    /** Each send starts a new thread, so the harness stays selectable; this is the initial pick. */
    defaultProviderId?: string;
    /** `providerId` reports the destination's harness; model settings are only sent when it matches the pick. */
    prepare: (requestId: string, text: string, imagePaths: string[], harness?: { providerId?: string; model?: string }) =>
      Promise<{ threadId: string; submitted?: boolean; providerId?: string }>;
    onSent: (threadId: string, text: string) => void;
  };
  status?: string;
  /** Provider is retrying a transient error; keep Stop available even if status is `error`. */
  inFlightRetry?: boolean;
  environmentLabel?: string;
  sendBlocked?: boolean;
  /** Announced when a send is attempted while `sendBlocked`, e.g. "Answer the question above first". */
  sendBlockedHint?: string;
  contextWindowUsage?: ThreadContextWindowUsage | null;
  providerId?: string;
  model?: string | null;
  reasoningLevel?: string | null;
  /** Persisted native role/mode of an existing thread, for honest picker display. */
  acpMode?: string | null;
  permissionMode?: string | null;
  initialText?: string;
  initialSelection?: import('@zana-ai/zcc-plugin-sdk/app').EditorSelection;
  initialReferences?: readonly ContextReference[];
  /** Focus the prompt after mounting (hub/browse create-plugin seed). */
  autoFocus?: boolean;
  /** Existing desktop conversations share their location and changes with the header and toolbar. */
  adaptive?: boolean;
  locationTarget?: HTMLElement | null;
  review?: React.ReactNode;
  onCreated?: (threadId: string) => void;
  /** Overrides the "open new threads" preference; side-panel composers stay put. */
  navigateOnCreate?: boolean;
  /**
   * New threads are bound to this plugin panel (its agent tools and context).
   * Without a pinned `project` they start in the Default Project rather than
   * the last-used one, so a question about a plugin page never runs inside an
   * unrelated repo. With one (a project's plugin page), the project and its run
   * target are fixed, so the composer shows no project, folder or machine picker.
   */
  pluginPanel?: { pluginId: string; panel: string; view?: string };
  onRunTerminal?: (command: string | null) => Promise<void>;
  /** Sticky requested mode from `thread_execution_state` (plan/goal/agent or native ACP id). */
  executionModeRequested?: string | null;
  serviceTier?: string | null;
  planAction?: { id: number; threadId: string; kind: 'revise' | 'implement'; revision: number } | null;
  onPlanActionPending?: (pending: boolean) => void;
  onPlanActionHandled?: () => void;
  /** Show conversation starters under an empty draft (empty conversations only). */
  starters?: boolean;
}

export function ThreadCommandComposer(props: ThreadCommandComposerProps) {
  const parent = useComposerDraft();
  if (parent && !props.threadId) return <ThreadComposerContent {...props} />;
  // Switching the destination must never carry a Home draft or its attachments into a reply.
  const replyTo = props.threadedSend?.replyTo;
  const sessionKey = replyTo ? JSON.stringify(['home-reply', props.threadId, replyTo.sourceSeq])
    : props.threadId ? JSON.stringify(['thread', props.threadId]) : undefined;
  return <ComposerDraftProvider sessionKey={sessionKey}><ThreadComposerContent key={sessionKey} {...props} /></ComposerDraftProvider>;
}

/** Starting resource metadata is fixed once; current-page context changes per message. */
function panelAtSubmission(panel: ThreadCommandComposerProps['pluginPanel'], context?: PluginPageContext) {
  if (!panel || panel.view || context?.pluginId !== panel.pluginId || !context.page?.resourceId) return panel;
  return { ...panel, view: context.page.resourceId };
}

function ThreadComposerContent({
  sendMessage = product.threads.send,
  prepareInput,
  project: pinnedProject,
  initialHostId,
  composerProjectId,
  onComposerProjectIdChange,
  threadId,
  draftReply,
  hideLocation,
  threadedSend,
  teamBot,
  status,
  inFlightRetry = false,
  environmentLabel,
  sendBlocked = false,
  sendBlockedHint = 'Respond to the request above first',
  contextWindowUsage,
  providerId: lockedProviderId,
  model: initialModel,
  reasoningLevel: initialReasoningLevel,
  acpMode: initialAcpMode,
  permissionMode: initialPermissionMode,
  initialText,
  initialSelection,
  initialReferences,
  autoFocus = false,
  adaptive: adaptiveFollowUp = false,
  locationTarget,
  review,
  onCreated,
  navigateOnCreate: navigateOnCreateOverride,
  pluginPanel,
  onRunTerminal,
  executionModeRequested = null,
  serviceTier: initialServiceTier,
  planAction,
  onPlanActionPending,
  onPlanActionHandled,
  starters = false
}: ThreadCommandComposerProps) {
  const basic = useBasicUi();
  const capturePageContext = usePluginAssistantPageContext();
  const session = useComposerSession(threadId ? JSON.stringify(['thread', threadId]) : undefined);
  const compact = useCompactLayout();
  const adaptive = adaptiveFollowUp || (!compact && Boolean(draftReply));
  const navigate = useNavigate();
  const route = useRouteState();
  const projects = useData((s) => s.projects);
  const loadProjects = useData((s) => s.loadProjects);
  const rememberLastProjectId = useData((s) => s.rememberLastProjectId);
  const lastProjectId = useData((s) => s.lastProjectId);
  const selectedProjectId = useUi((s) => s.selectedProjectId);
  const upsertThread = useThreads((s) => s.upsert);
  const [internalProjectId, setInternalProjectId] = useComposerSetting(session, 'projectId',
    pinnedProject?.id ?? composerProjectId ?? ''
  );
  const projectId = pinnedProject?.id
    ?? (onComposerProjectIdChange ? (composerProjectId || internalProjectId) : internalProjectId);
  const setProjectId = (nextProjectId: string | ((current: string) => string)) => {
    const resolved = typeof nextProjectId === 'function' ? nextProjectId(projectId) : nextProjectId;
    if (!onComposerProjectIdChange) setInternalProjectId(resolved);
    onComposerProjectIdChange?.(resolved);
  };
  const preferredProjectId = preferredComposerProjectId({
    projects, lastProjectId, selectedProjectId, pluginPanel: Boolean(pluginPanel)
  });
  const ensureScratchRef = useRef(false);
  const selectedProject = pinnedProject ?? projects.find((row) => row.id === projectId);
  // Beside a project's plugin page, the project and its run target are fixed.
  const fixedRunTarget = Boolean(draftReply || (pluginPanel && pinnedProject));
  // Bot conversations belong to a global bot, not to a machine or project.
  const showThreadLocation = !fixedRunTarget && !threadedSend && !hideLocation;
  const defaultThreadProviderId = useData((s) => s.defaultThreadProviderId);
  const threadDefault = resolveThreadProviderDefault(selectedProject?.defaultThreadProviderId, defaultThreadProviderId);
  const hosts = useHosts();
  const threads = useThreads((s) => s.threads);
  const contextThreadId = threadId ?? draftReply?.sourceThreadId;
  const currentThread = contextThreadId ? threads.find((row) => row.id === contextThreadId) : undefined;
  const [hostId, setHostId] = useComposerSetting(session, 'modern.hostId', () => initialHostId ?? defaultHostId(hosts, selectedProject));
  // A thread's catalogue scope (project + host + environment) must come from one record;
  // the composer project can still be the preferred fallback while the thread view loads.
  const scopeProject = currentThread?.projectId
    ? projects.find((row) => row.id === currentThread.projectId)
    : selectedProject;
  const catalogHostId = currentThread?.hostId ?? (selectedProject?.remote ? selectedProject.hostId : hostId ?? selectedProject?.hostId);
  const catalogHostConnected = hosts.find((row) => row.id === catalogHostId)?.status === 'connected';
  // A threaded destination (bot Home) starts a new thread per send, so its harness is chosen like a new draft's.
  const choosesHarness = Boolean(threadedSend);
  const harnessDefaultId = threadedSend ? threadedSend.defaultProviderId ?? threadDefault.providerId : threadDefault.providerId;
  const options = useThreadComposerOptions({
    session,
    threadId: choosesHarness ? undefined : contextThreadId,
    // The thread row already knows its provider, so the composer need not wait for the detail load.
    lockedProviderId: choosesHarness ? undefined : lockedProviderId ?? currentThread?.providerId,
    initialModel,
    initialReasoningLevel,
    initialAcpMode: executionModeRequested ?? initialAcpMode,
    preferredProviderId: choosesHarness
      ? harnessDefaultId
      : contextThreadId || lockedProviderId
        ? undefined
        : threadDefault.providerId,
    hostId: catalogHostId,
    projectId: currentThread?.projectId ?? selectedProject?.id,
    scopePending: Boolean(contextThreadId && !currentThread),
    hostPending: !catalogHostId && hosts.length === 0,
    discoverServerProviders: true
  });
  const serverPlaced = options.provider?.placement === 'server';
  const textOnly = serverPlaced && !options.supportsImageInput;
  const [speed, setSpeed, , clearSpeed] = useComposerSetting<{ providerId: string; tier: string } | undefined>(
    session, 'modern.serviceTier', undefined
  );
  const requestedTier = speed?.providerId === options.providerId ? speed.tier : initialServiceTier ?? undefined;
  // Preserve the thread's choice while discovery loads. A resolved empty list disables upgrades.
  const tiers = options.serviceTierOptions;
  const serviceTier = requestedTier && options.rosterReady && tiers && requestedTier !== 'default'
    && !tiers.some(tier => tier.id === requestedTier) ? 'default' : requestedTier;
  const speedChoices = (tiers ?? []).map(({ id, label, description }) => ({
    value: id, label: id === 'default' ? 'Standard' : label,
    description: description ?? (id === 'fast' ? 'Fast may cost more. Applies to the next turn.' : undefined),
    icon: id === 'fast' ? <Zap size={13} aria-hidden /> : undefined
  }));
  const chooseSpeed = (tier: string) => setSpeed({ providerId: options.providerId, tier });
  const resetSpeed = useCallback(() => {
    // A pending send must not discard a later choice for the next draft.
    if (session.getSnapshot().settings['modern.serviceTier'] === speed) clearSpeed();
  }, [session, speed, clearSpeed]);
  const { permissionMode, sendPermissionMode, setPermissionMode, selectionError: permissionSelectionError, policy: permissionPolicy } = useThreadPermissionMode({
    hasPendingApproval: sendBlocked,
    session,
    settingKey: 'modern.permissionMode',
    threadId,
    initialPermissionMode,
    supportedModes: options.provider?.permissionModes
  });
  const [savedComposerMode, setComposerMode, hasComposerMode] = useComposerSetting(session, 'modern.composerMode', 'agent');
  const [defaultComposerMode, setDefaultComposerMode] = useState('agent');
  const composerMode = hasComposerMode ? savedComposerMode : defaultComposerMode;
  const nativeAgentDiscoveryEnabled = useData((s) => s.nativeAgentDiscoveryEnabled);
  const hydratedRequestedRef = useRef<string | null>(null);
  const defaultComposerSendMode = useData((s) => s.composerSendMode);
  const rememberComposerSendMode = useData((s) => s.setComposerSendMode);
  const [composerSendMode, saveComposerSendMode] = useComposerSetting(session, 'modern.sendMode', defaultComposerSendMode);
  const setComposerSendMode = (value: typeof composerSendMode) => { saveComposerSendMode(value); rememberComposerSendMode(value); };
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [navigateOnCreatePreference] = useBooleanPreference(
    NAVIGATE_TO_THREAD_ON_CREATE_KEY,
    NAVIGATE_TO_THREAD_ON_CREATE_DEFAULT
  );
  const navigateOnCreate = navigateOnCreateOverride ?? navigateOnCreatePreference;
  const [expanded, setExpanded] = useState(false);
  const [writing, setWriting] = useState(false);
  useEffect(() => { setWriting(false); }, [threadId]);
  const composerRoot = useRef<HTMLDivElement>(null);
  const expandedTitleId = useId();
  const mobileExpanded = compact && expanded;
  useMobileComposerExpansion(composerRoot, mobileExpanded, () => setExpanded(false));
  const [workspace, setWorkspace] = useComposerSetting<WorkspacePickerValue>(session, `modern.workspace.${projectId}`, () => defaultWorkspaceChoice(false));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blockedHint, setBlockedHint] = useState<string | null>(null);
  const submitRef = useRef<(opts?: { modifierEnter?: boolean }) => void>(() => undefined);
  const promptHistoryRef = useRef<string[]>([]);
  const promptHistoryInputsRef = useRef<readonly PromptInput[][]>([]);
  const promptHistoryRichDraftRef = useRef<PromptInput[]>([]);
  const promptHistoryIndexRef = useRef(-1);
  const promptHistoryDraftRef = useRef('');
  const promptHistoryHandlerRef = useRef<ComposerKeyInterceptor>(() => false);
  const publicAppUrl = usePublicAppUrl();
  const topicRequest = useRef<{ revision: number; text: string; id: string } | null>(null);
  const blockedByInteraction = sendBlocked && !threadedSend;
  const displayStatus = draftReply ? 'idle' : currentThread?.runtime?.displayStatus ?? status ?? 'idle';
  const submitMode = resolveThreadSubmitMode({
    displayStatus: threadedSend ? 'idle' : displayStatus,
    waitingOnUser: blockedByInteraction
  });
  const followUpSubmitBlocked = Boolean(threadId) && (submitMode.kind === 'blocked' || submitMode.kind === 'stop-only');
  const [hostBusy, setHostBusy] = useState<string | null>(null);
  const [pairingCommand, setPairingCommand] = useState<string | null>(null);
  const [sshPick, setSshPick] = useState<{ hostId: string; name: string } | null>(null);
  const hostProjectRef = useRef(selectedProject?.id);
  const pickedLocationProjectRef = useRef(initialHostId ? projectId : null);

  useEffect(() => {
    if (!blockedByInteraction) setBlockedHint(null);
  }, [blockedByInteraction]);

  useEffect(() => {
    if (hostProjectRef.current !== selectedProject?.id) {
      hostProjectRef.current = selectedProject?.id;
      if (pickedLocationProjectRef.current !== selectedProject?.id) setHostId(defaultHostId(hosts, selectedProject));
      pickedLocationProjectRef.current = null;
    } else if (selectedProject?.remote) {
      // A remote project has exactly one execution machine: its binding. Follow a
      // rebind (machine re-enrolled, project reconciled) instead of keeping the old host.
      setHostId(current => selectedProject.hostId ?? current);
    } else if (selectedProject && !selectedProject.quickAgent) {
      setHostId(defaultHostId(hosts, selectedProject));
    } else {
      // Status refreshes must not silently move an unsent prompt to another host.
      setHostId(current => current ?? defaultHostId(hosts, selectedProject));
    }
  }, [hosts, selectedProject]);

  useEffect(() => {
    setWorkspace(current => current.kind === 'reuse' ? { kind: 'unmanaged' }
      : current.kind === 'worktree' ? { kind: 'worktree' } : current);
  }, [hostId, projectId]);

  const hostAction = useMemo(
    () => resolveComposerHostAction({
      hosts,
      project: selectedProject,
      selectedHostId: currentThread?.hostId ?? hostId,
      publicAppUrl
    }),
    [currentThread?.hostId, hostId, hosts, publicAppUrl, selectedProject]
  );
  const hostSendBlocked = !serverPlaced && shouldBlockComposerSend(hostAction, selectedProject);
  const foreignHost = isForeignExecutionHost(selectedProject, hosts, hostId);

  useEffect(() => {
    if (pinnedProject) {
      setProjectId(pinnedProject.id);
      return;
    }
    const nextId = resolveComposerProjectId(projects, projectId, undefined, preferredProjectId);
    if (nextId && nextId !== projectId) {
      setProjectId(nextId);
      return;
    }
    if (nextId || ensureScratchRef.current) return;
    ensureScratchRef.current = true;
    let cancelled = false;
    void product.projects.ensureQuickAgent().then(async (result) => {
      if (cancelled || !result.ok) return;
      if (!useData.getState().projects.some((row) => row.id === result.value.id)) {
        await loadProjects();
      }
      if (!cancelled) setProjectId((current) => current || result.value.id);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [loadProjects, pinnedProject, preferredProjectId, projectId, projects]);

  const permissionOptions = permissionModeOptionsFor(
    options.provider?.permissionModes ?? ['accept-edits', 'full']
  );
  const resolvedProviderId = options.providerId;
  const providerCliHostId = currentThread?.hostId ?? (selectedProject?.remote ? selectedProject.hostId : hostId ?? selectedProject?.hostId);
  // A reply can land in an existing topic with its own harness, so only check the picked CLI for a new topic.
  const checksProviderCli = !serverPlaced && (!contextThreadId || Boolean(threadedSend && !threadedSend.replyTo));
  const providerCli = useComposerProviderCli({
    enabled: checksProviderCli,
    hostId: providerCliHostId,
    providerId: resolvedProviderId,
    hostConnected: hosts.find((row) => row.id === providerCliHostId)?.status === 'connected'
  });
  const providerCliBlocked = checksProviderCli && providerCli.blocked;
  // Keep advanced draft settings intact. A Basic project picker cannot express
  // an alternate scratch machine or a managed working folder, so require an
  // explicit return to Advanced before launching that saved configuration.
  const basicLaunchNeedsAdvanced = basic && !serverPlaced && !contextThreadId && (workspace.kind !== 'unmanaged' || foreignHost);
  const canSend = Boolean(
    contextThreadId
    || ((pinnedProject || projectId) && resolvedProviderId && options.rosterReady)
  );

  const composerModeEntriesForProvider = useMemo(
    () => composerModeEntries({
      acpModeOptions: visibleAcpModeOptions(options.acpModeOptions, nativeAgentDiscoveryEnabled),
      composerActions: options.provider?.composerActions ?? []
    }),
    [nativeAgentDiscoveryEnabled, options.acpModeOptions, options.provider]
  );
  const selectedComposerMode = composerModeEntriesForProvider.find((entry) => entry.id === composerMode)
    ?? composerModeEntriesForProvider[0];
  const composerModeError = hasComposerMode && options.catalogSettled
    && !composerModeEntriesForProvider.some(entry => entry.id === composerMode)
    ? 'The saved composer mode is unavailable. Choose an available mode before sending.'
    : null;
  const basicSetupNeeded = basic && (hostSendBlocked || providerCliBlocked || Boolean(options.selectionError) || Boolean(permissionSelectionError) || Boolean(composerModeError));

  useEffect(() => {
    hydratedRequestedRef.current = null;
  }, [threadId]);

  useEffect(() => {
    if (!threadId || hasComposerMode) return;
    const next = options.acpMode ?? executionModeRequested ?? 'agent';
    const matched = composerModeEntriesForProvider.find((entry) => (
      entry.id === next || entry.nativeValue === next
    ));
    if (!matched) return;
    if (hydratedRequestedRef.current === next) return;
    hydratedRequestedRef.current = next;
    setDefaultComposerMode(matched.id);
  }, [
    composerModeEntriesForProvider,
    hasComposerMode,
    executionModeRequested,
    options.acpMode,
    options.selectionError,
    threadId,
  ]);

  useEffect(() => {
    if (hasComposerMode) return;
    if (composerModeEntriesForProvider.some((entry) => entry.id === composerMode)) return;
    setDefaultComposerMode('agent');
  }, [hasComposerMode, composerMode, composerModeEntriesForProvider]);

  const setComposerWorkMode = useCallback((next: string | undefined) => {
    if (!next) return;
    const entry = composerModeEntriesForProvider.find((candidate) => candidate.id === next);
    if (!entry) return;
    setComposerMode(entry.id);
    options.setAcpMode(entry.nativeValue);
  }, [composerModeEntriesForProvider, options]);
  const provider = useMemo(() => options.provider ?? fallbackProviderOption(options.providerId), [options.provider, options.providerId]);
  const localCommands = useMemo(() => !serverPlaced && onRunTerminal ? [COMPOSER_TERMINAL_COMMAND] : [], [onRunTerminal, serverPlaced]);
  const replyTo = threadedSend?.replyTo;
  const field = useComposerPromptField({
    ariaLabel: draftReply || replyTo ? 'Reply in thread' : threadedSend ? 'Start a new thread' : 'Message',
    placeholder: draftReply || replyTo ? 'Reply in thread' : threadedSend ? 'Start a new thread…'
      : serverPlaced ? 'Send a message to the server agent…'
      : threadId ? 'Ask for a follow-up. @ to mention files, folders, or threads'
        : 'Ask anything. @ to mention files, folders, or threads',
    testId: 'thread-command-input',
    textOnly,
    hostId: serverPlaced ? undefined : catalogHostId,
    hostConnected: !serverPlaced && catalogHostConnected,
    environmentId: currentThread?.environmentId ?? undefined,
    // A remote default gets its personal folder when the thread is created.
    // Until then it has no checkout for file mentions or native commands.
    projectId: serverPlaced || (scopeProject?.quickAgent && foreignHost && !currentThread?.environmentId)
      ? '' : currentThread?.projectId ?? projectId,
    threadId,
    projectRoot: serverPlaced ? undefined : foreignHost ? currentThread?.cwd ?? undefined : scopeProject?.path,
    projects,
    disabled: busy,
    autoFocus: autoFocus && !compact,
    initialText,
    initialSelection,
    initialReferences,
    slashCatalog: {
      kind: 'thread',
      localCommands,
      providerId: options.providerId,
      composerActions: provider.composerActions,
      providerDisplayName: provider.displayName
    },
    onSubmit: (opts) => {
      void submitRef.current(opts);
    },
    interceptKeyDown: (event) => {
      if (consumeComposerModeCycle(
        event,
        {
          kind: 'native',
          options: composerModeEntriesForProvider.map((entry) => ({ value: entry.id })),
          current: composerMode,
          onChange: setComposerWorkMode
        }
      )) return true;
      return promptHistoryHandlerRef.current(event);
    },
    onError: setError
  });
  useEffect(() => {
    if (replyTo) field.focus();
  }, [replyTo, field.focus]);
  const handledPlanActionRef = useRef<number | null>(null);
  useEffect(() => {
    if (!planAction || planAction.threadId !== threadId || handledPlanActionRef.current === planAction.id) return;
    handledPlanActionRef.current = planAction.id;
    onPlanActionHandled?.();
    if (busy || sendBlocked) return;
    if (planAction.kind === 'revise') {
      if (!composerModeEntriesForProvider.some(entry => entry.id === 'plan')) {
        setError('Plan mode is not available for this provider.');
        return;
      }
      setComposerWorkMode('plan');
      if (!field.text.trim()) field.setText('Revise the plan: ');
      field.focus();
      return;
    }
    setBusy(true);
    setError(null);
    onPlanActionPending?.(true);
    const execute = composerModeEntriesForProvider.find(entry => entry.kind === 'execute');
    void product.threads.implementPlan(threadId!, planAction.revision, execute?.nativeValue).then(() => {
      setComposerWorkMode('agent');
      dispatchThreadMessageSent(threadId!);
    }).catch(error => {
      setError(error instanceof Error ? error.message : 'Could not implement the plan');
      dispatchThreadMessageSent(threadId!);
    }).finally(() => { setBusy(false); onPlanActionPending?.(false); });
  }, [planAction, threadId, busy, sendBlocked, field, composerModeEntriesForProvider, setComposerWorkMode, onPlanActionPending, onPlanActionHandled]);
  promptHistoryHandlerRef.current = (event) => {
    if (!threadId || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return false;
    if (!field.editor || field.editor.isDestroyed || field.typeaheadOpen
      || !canNavigatePromptHistory(field.editor.view, event)) return false;
    const stepped = stepPromptHistory({
      key: event.key,
      entries: promptHistoryRef.current,
      index: promptHistoryIndexRef.current,
      currentText: field.text,
      draft: promptHistoryDraftRef.current
    });
    if (!stepped) return false;
    if (promptHistoryIndexRef.current === -1) {
      const snapshot = field.serialize();
      promptHistoryRichDraftRef.current = [{ type: 'text', ...snapshot }];
    }
    promptHistoryIndexRef.current = stepped.index;
    promptHistoryDraftRef.current = stepped.draft;
    const input = stepped.index < 0 ? promptHistoryRichDraftRef.current : promptHistoryInputsRef.current[stepped.index];
    if (input) field.restoreText(input);
    else field.setText(stepped.text);
    event.preventDefault?.();
    return true;
  };

  useEffect(() => {
    promptHistoryRef.current = [];
    promptHistoryInputsRef.current = [];
    promptHistoryIndexRef.current = -1;
    if (!threadId) return;
    let cancelled = false;
    void product.threads.promptHistory(threadId).then((body) => {
      if (cancelled) return;
      const entries = Array.isArray(body?.entries) ? body.entries : [];
      const inputs = entries.flatMap(entry => {
        const parsed = z.array(promptInputSchema).safeParse(entry.input);
        return parsed.success && promptHistoryTexts([entry]).length ? [parsed.data] : [];
      });
      promptHistoryInputsRef.current = inputs;
      promptHistoryRef.current = promptHistoryTexts(inputs.map(input => ({input})));
    }).catch(() => {
      if (!cancelled) promptHistoryRef.current = [];
    });
    return () => { cancelled = true; };
  }, [threadId]);

  const voiceOwner = JSON.stringify(replyTo
    ? ['home-reply', threadId, replyTo.sourceSeq, projectId, catalogHostId ?? null]
    : draftReply
    ? ['reply', draftReply.sourceThreadId, draftReply.sourceSeq, projectId, catalogHostId ?? null]
    : [threadId ?? null, projectId, hostId ?? null]);
  const receiveTranscript = useCallback((text: string) => appendVoiceDraft(voiceOwner, text), [voiceOwner]);
  const voice = useVoiceInput({ onTranscript: receiveTranscript, ownerKey: voiceOwner });
  useEffect(() => {
    const deliver = () => {
      if (!field.editor || field.editor.isDestroyed) return;
      const text = voiceDraft(voiceOwner);
      if (!text) return;
      field.insertText(text);
      consumeVoiceDraft(voiceOwner, text);
    };
    deliver();
    return subscribeVoiceDrafts(deliver);
  }, [voiceOwner, field.editor, field.insertText]);
  const voiceBusy = voice.state === 'recording' || voice.state === 'transcribing';

  const runPeerDaemon = useCallback(async (kind: 'install' | 'fix', targetHostId?: string) => {
    const project = pinnedProject ?? projects.find((row) => row.id === projectId);
    setPairingCommand(null);
    setError(null);
    const remote = project?.remote;
    const target = remote
      ? (remote.user ? `${remote.user}@${remote.host}` : remote.host)
      : (hosts.find((row) => row.id === targetHostId)?.name ?? 'remote machine');
    try {
      setHostBusy(kind === 'install' ? 'Installing…' : 'Reconnecting…');
      await runHostInstallWithDrawer({
        kind,
        target,
        repairTarget: targetHostId ? { hostId: targetHostId } : project ? { projectId: project.id } : undefined,
        startLogs: [kind === 'install' ? 'Installing…' : 'Reconnecting…'],
        run: async (onEvent, retryPreparationId) => {
          if (kind === 'install') return product.hosts.bootstrap(project!.id, onEvent, retryPreparationId);
          return product.hosts.repair(targetHostId!, onEvent, retryPreparationId);
        },
        // Replayed by the drawer's Retry too, so a retried success still binds the host.
        onSettled: async (events) => {
          const outcome = bootstrapOutcome(events);
          if (!outcome.ok) {
            setError(composerBootstrapErrorMessage(outcome));
            if (outcome.pairingCommand) setPairingCommand(outcome.pairingCommand);
            if (outcome.code === 'ssh_identity_required' && targetHostId) {
              const host = hosts.find((row) => row.id === targetHostId);
              setSshPick({ hostId: targetHostId, name: host?.name ?? 'machine' });
            }
            return;
          }
          setError(null);
          setPairingCommand(null);
          setHostId(outcome.hostId);
          await loadProjects();
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update host daemon');
    } finally {
      setHostBusy(null);
    }
  }, [hosts, loadProjects, pinnedProject, projectId, projects]);

  const onHostAction = useCallback(() => {
    if (hostBusy) {
      useUi.getState().setHostInstallDrawerOpen(true);
      return;
    }
    if (hostAction.kind === 'install') {
      void runPeerDaemon('install');
      return;
    }
    if (hostAction.kind !== 'fix') return;
    if (hostAction.needsSshPick) {
      const host = hosts.find((row) => row.id === hostAction.hostId);
      setSshPick({ hostId: hostAction.hostId, name: host?.name ?? 'machine' });
      return;
    }
    void runPeerDaemon('fix', hostAction.hostId);
  }, [hostAction, hostBusy, hosts, runPeerDaemon]);

  const currentVoiceOwner = useRef<string | null>(voiceOwner);
  currentVoiceOwner.current = voiceOwner;
  useEffect(() => {
    currentVoiceOwner.current = voiceOwner;
    return () => { currentVoiceOwner.current = null; };
  }, [voiceOwner]);
  const sendToDestination = useCallback(async (destination: NonNullable<ThreadCommandComposerProps['threadedSend']>,
    input: PromptInput[], text: string, imagePaths: string[], revision: number, pageContext?: PluginPageContext) => {
    if (topicRequest.current?.revision !== revision || topicRequest.current.text !== text) {
      topicRequest.current = { revision, text, id: crypto.randomUUID() };
    }
    const target = await destination.prepare(topicRequest.current.id, text, imagePaths,
      options.providerId ? { providerId: options.providerId, ...(options.model ? { model: options.model } : {}) } : undefined);
    // An existing reply topic keeps its own harness: the picked model and native mode belong to another provider.
    const sameHarness = !target.providerId || target.providerId === options.providerId;
    if (!target.submitted) await sendMessage(target.threadId, input, 'start', {
      ...(pageContext ? { pageContext } : {}),
      permissionMode: sendPermissionMode,
      ...(sameHarness ? {
        serviceTier, model: options.model, reasoningLevel: options.reasoningLevel,
        acpMode: selectedComposerMode?.usesSlashPlan ? undefined : selectedComposerMode?.nativeValue
      } : {})
    });
    topicRequest.current = null;
    if (field.clearIfRevision(revision)) resetSpeed();
    notifyThreadSubmitted(target.threadId);
    dispatchThreadMessageSent(target.threadId);
    if (currentVoiceOwner.current === voiceOwner) destination.onSent(target.threadId, text);
  }, [sendMessage, sendPermissionMode, serviceTier, options.providerId, options.model, options.reasoningLevel,
    selectedComposerMode, field.clearIfRevision, voiceOwner, resetSpeed]);

  const sendRecording = () => {
    if (basicLaunchNeedsAdvanced) return;
    if (composerModeError) { setError(composerModeError); return; }
    if (permissionSelectionError) { setError(permissionSelectionError); return; }
    if (options.selectionError) { setError(options.selectionError); return; }
    const revision = field.captureRevision();
    const snapshot = field.serialize();
    const pageContext = capturePageContext?.();
    const images = [...field.images];
    const attachments = [...field.restoredAttachments];
    if (textOnly && (images.length || attachments.length)) {
      setError('This agent accepts text only. Remove attachments before sending.');
      return;
    }
    const selected = pinnedProject ?? projects.find(row => row.id === projectId);
    if (busy || blockedByInteraction || hostSendBlocked || providerCliBlocked || followUpSubmitBlocked) return;
    if (!contextThreadId && (!selected || !resolvedProviderId || !options.rosterReady || !isOfferedModernProvider(options.registeredProviderIds, resolvedProviderId))) return;
    voice.stop(async transcript => {
      const applied = applyComposerWorkMode({ ...snapshot, text: [snapshot.text, transcript].filter(Boolean).join('\n') }, selectedComposerMode?.usesSlashPlan ? 'plan' : 'agent');
      const text = applied.text;
      try {
        const paths = images.length ? await persistComposerImages(selected?.id ?? projectId!, images) : [];
        const parts = [{type:'text' as const, text, mentions:applied.mentions, ...(applied.references ? {references:applied.references} : {})}, ...attachments, ...paths.map(path => ({type:'localImage' as const, path}))];
        const input = prepareInput ? prepareInput(parts) : parts;
        if (threadedSend) {
          await sendToDestination(threadedSend, input, text, paths, revision, pageContext);
          return;
        }
        const targetId = threadId ?? await draftReply?.prepare();
        if (targetId) {
          await sendMessage(targetId, input, resolveThreadSendMode({pickerMode:composerSendMode, modifierEnter:false}), {
            ...(pageContext ? { pageContext } : {}),
            permissionMode, serviceTier, model:options.model, reasoningLevel:options.reasoningLevel,
            acpMode:selectedComposerMode?.usesSlashPlan ? undefined : selectedComposerMode?.nativeValue
          });
          dispatchThreadMessageSent(targetId);
        } else {
          const created = await product.threads.create({projectId:selected!.id, providerId:resolvedProviderId!, input,
            ...(!serverPlaced && { hostId, environment:selected!.quickAgent && foreignHost ? {kind:'personal' as const} : workspace,
              cwd:foreignHost ? undefined : selected!.path }), permissionMode, serviceTier, model:options.model, reasoningLevel:options.reasoningLevel,
            acpMode:selectedComposerMode?.usesSlashPlan ? undefined : selectedComposerMode?.nativeValue, pluginPanel: panelAtSubmission(pluginPanel, pageContext), ...(pageContext ? { pageContext } : {})});
          if (!created.ok) throw new Error(created.message ?? 'Could not send voice message');
          upsertThread(created.value);
          if (currentVoiceOwner.current === voiceOwner) {
            onCreated?.(created.value.id);
            if (navigateOnCreate) navigate(getThreadRoutePath(created.value.id, route.isProjectFocused ? route.focusedProjectId : undefined));
          }
        }
        if (field.clearIfRevision(revision)) {
          setWriting(false);
          if (!targetId) { resetSpeed(); options.resetForNewThread(); }
        }
        if (targetId) notifyThreadSubmitted(targetId);
        if (draftReply && targetId && currentVoiceOwner.current === voiceOwner) onCreated?.(targetId);
      } catch (error) {
        // The capture retains audio and the frozen submission for Retry.
        // Inserting text here would send the transcript twice on retry.
        throw error;
      }
    });
  };

  const submit = useCallback(async (opts?: { modifierEnter?: boolean }) => {
    if (busy) return;
    if (basicLaunchNeedsAdvanced) return;
    if (composerModeError) { setError(composerModeError); return; }
    if (permissionSelectionError) { setError(permissionSelectionError); return; }
    if (options.selectionError) { setError(options.selectionError); return; }
    if (field.typeaheadOpen && field.suggestions.length > 0) return;
    const serialized = field.serialize();
    const pageContext = capturePageContext?.();
    const revision = field.captureRevision();
    if (textOnly && (field.images.length || field.restoredAttachments.length)) {
      setError('This agent accepts text only. Remove attachments before sending.');
      return;
    }
    if (parseComposerTerminalCommand(serialized.text)) {
      if (serverPlaced) { setError('Terminal commands require a machine-backed conversation.'); return; }
      if (basic) { setError('Open Advanced to run terminal commands.'); return; }
      setBusy(true);
      setError(null);
      try {
        await submitComposerTerminalCommand({ text: serialized.text, imageCount: field.images.length, runTerminal: onRunTerminal });
        if (field.clearIfRevision(revision)) setWriting(false);
        if (threadId) notifyThreadSubmitted(threadId);
      } catch (error) {
        setError(error instanceof Error ? error.message : 'Could not open terminal');
      } finally {
        setBusy(false);
      }
      return;
    }
    if (blockedByInteraction) {
      // Say why the send did nothing; the draft and focus stay put.
      setBlockedHint(sendBlockedHint);
      return;
    }
    if (hostSendBlocked || providerCliBlocked || followUpSubmitBlocked) return;
    if (!serialized.text.trim() && field.images.length === 0 && field.restoredAttachments.length === 0) {
      setError('Enter a message first');
      field.focus();
      return;
    }
    const selected = pinnedProject ?? projects.find((row) => row.id === projectId);
    if (!contextThreadId && !selected) {
      setError('Select a project first');
      field.focus();
      return;
    }
    if (!contextThreadId && !resolvedProviderId) {
      setError('No agent provider is available');
      field.focus();
      return;
    }
    if (!contextThreadId && !options.rosterReady) {
      setError('Still loading providers');
      field.focus();
      return;
    }
    if (!contextThreadId && !isOfferedModernProvider(options.registeredProviderIds, resolvedProviderId)) {
      setError('That harness is not available for Modern threads.');
      field.focus();
      return;
    }
    const persistProjectId = selected?.id ?? projectId;
    if (field.images.length > 0 && !persistProjectId) {
      setError('Select a project first');
      field.focus();
      return;
    }
    const sendMode = resolveThreadSendMode({
      pickerMode: composerSendMode,
      modifierEnter: opts?.modifierEnter === true
    });
    const applied = applyComposerWorkMode(
      serialized,
      selectedComposerMode?.usesSlashPlan ? 'plan' : 'agent'
    );
    const text = applied.text;
    field.markRestoreFocus();
    setError(null);
    setBusy(true);
    setUploadProgress(field.images.length > 0 ? 0 : null);
    try {
      const imagePaths = field.images.length === 0
        ? []
        : await persistComposerImages(persistProjectId!, field.images, (ratio) => {
          setUploadProgress(ratio);
        });
      setUploadProgress(null);
      const parts = [
        ...(text.trim() ? [{ type: 'text' as const, text, mentions: applied.mentions, ...(applied.references ? { references: applied.references } : {}) }] : []),
        ...imagePaths.map((path) => ({ type: 'localImage' as const, path })),
        ...field.restoredAttachments
      ];
      if (parts.length === 0) {
        setError('Enter a message first');
        return;
      }
      const input = prepareInput ? prepareInput(parts) : parts;
      if (threadedSend) {
        await sendToDestination(threadedSend, input, text, imagePaths, revision, pageContext);
        return;
      }
      const targetId = threadId ?? await draftReply?.prepare();
      if (targetId) {
        // Queued messages belong in the queue card until the server starts them.
        if (threadId && sendMessage === product.threads.send && sendMode !== 'queue-if-active') dispatchOptimisticUserMessage(threadId, text, imagePaths);
        try {
          await sendMessage(targetId, input, sendMode, {
            ...(pageContext ? { pageContext } : {}),
            permissionMode: sendPermissionMode,
            serviceTier,
            model: options.model,
            reasoningLevel: options.reasoningLevel,
            acpMode: selectedComposerMode?.usesSlashPlan ? undefined : selectedComposerMode?.nativeValue
          });
          if (field.clearIfRevision(revision)) setWriting(false);
          notifyThreadSubmitted(targetId);
          dispatchThreadMessageSent(targetId);
          if (draftReply && currentVoiceOwner.current === voiceOwner) onCreated?.(targetId);
        } catch (error) {
          if (threadId) dispatchOptimisticUserMessage(threadId, null);
          throw error;
        }
        return;
      }
      const created = await product.threads.create({
        projectId: selected!.id,
        providerId: resolvedProviderId!,
        input,
        ...(!serverPlaced && {
          hostId,
          environment: selected!.quickAgent && foreignHost ? { kind: 'personal' as const } : workspace,
          cwd: foreignHost ? undefined : selected!.path
        }),
        permissionMode,
        serviceTier,
        model: options.model,
        reasoningLevel: options.reasoningLevel,
        acpMode: selectedComposerMode?.usesSlashPlan ? undefined : selectedComposerMode?.nativeValue,
        pluginPanel: panelAtSubmission(pluginPanel, pageContext),
        ...(pageContext ? { pageContext } : {})
      });
      if (!created.ok) {
        setError(created.message ?? 'Could not create thread');
        return;
      }
      upsertThread(created.value);
      if (field.clearIfRevision(revision)) { resetSpeed(); options.resetForNewThread(); }
      if (currentVoiceOwner.current !== voiceOwner) return;
      onCreated?.(created.value.id);
      if (navigateOnCreate) {
        navigate(getThreadRoutePath(
          created.value.id,
          route.isProjectFocused ? route.focusedProjectId : undefined
        ));
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not send message');
    } finally {
      setBusy(false);
      setUploadProgress(null);
    }
  }, [
    sendMessage,
    prepareInput,
    capturePageContext,
    permissionSelectionError,
    composerModeError,
    busy,
    basic,
    basicLaunchNeedsAdvanced,
    blockedByInteraction,
    sendBlockedHint,
    hostSendBlocked,
    providerCliBlocked,
    field,
    composerMode,
    selectedComposerMode,
    navigate,
    navigateOnCreate,
    onCreated,
    onRunTerminal,
    serviceTier,
    options.model,    options.reasoningLevel,
    options.acpMode,
    options.rosterReady,
    options.providers,
    resetSpeed,
    options.resetForNewThread,
    options.selectionError,
    options.registeredProviderIds,
    permissionMode,
    sendPermissionMode,
    pinnedProject,
    pluginPanel,
    projectId,
    projects,
    resolvedProviderId,
    route.focusedProjectId,
    route.isProjectFocused,
    composerSendMode,
    followUpSubmitBlocked,
    threadId,
    contextThreadId,
    draftReply,
    threadedSend,
    sendToDestination,
    upsertThread,
    workspace,
    hostId,
    serverPlaced,
    textOnly,
    foreignHost,
    voiceOwner
  ]);

  submitRef.current = (opts) => {
    void submit(opts);
  };

  // ProseMirror prevents every Escape during bubbling. Give open suggestions
  // first refusal and only handle Escape here when the editor can shrink.
  const onEditorKeyDownCapture = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || field.menuOpen
      || !(event.target instanceof HTMLElement) || !event.target.matches('.thread-command-editor')) return;
    if (expanded) setExpanded(false);
    else if (writing && !field.text && !field.images.length && !field.restoredAttachments.length) setWriting(false);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    field.handleChromeKeyDown(event);
  };

  const terminalIntent = !basic && onRunTerminal ? parseComposerTerminalCommand(field.text) : null;
  const sendLabel = busy ? 'Sending' : terminalIntent ? 'Run terminal' : submitMode.kind === 'queue'
    ? composerSendMode === 'steer' ? 'Steer' : 'Queue'
    : draftReply || threadedSend ? 'Send to thread' : 'Send';
  const sendButton = (
    <ComposerIconButton
      className={`thread-command-send${busy ? ' is-sending' : ''}`}
      aria-label={sendLabel}
      title={
        terminalIntent ? sendLabel : hostSendBlocked && hostAction.kind !== 'ready'
          ? hostAction.reason
          : providerCliBlocked && providerCli.status
            ? `${providerCli.status.installed ? 'Update' : 'Install'} ${providerCli.status.displayName} before starting a thread.`
            : followUpSubmitBlocked
              ? (submitMode.kind === 'blocked' ? submitMode.reason : 'Stop the agent to send')
              : sendLabel
      }
      aria-busy={busy}
      data-testid="thread-command-send"
      disabled={busy || basicLaunchNeedsAdvanced || basicSetupNeeded || (!terminalIntent && (blockedByInteraction || hostSendBlocked || providerCliBlocked || followUpSubmitBlocked || Boolean(options.selectionError) || Boolean(permissionSelectionError) || !canSend))}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void submit()}
    >
      {busy ? (
        <ZanaSpinner size={16} className="thread-command-send-spin" aria-hidden="true" />
      ) : (
        <ArrowUp size={16} />
      )}
    </ComposerIconButton>
  );

  const permissionPicker = permissionOptions.length > 1 || (permissionOptions.length > 0 && permissionSelectionError) ? (
    permissionPolicy ? (
      <ThreadPermissionPicker
        options={permissionOptions.map((row) => (compact && row.value === 'full' ? { ...row, compactLabel: 'Full access' } : row))}
        policy={permissionPolicy}
        onChange={(value) => setPermissionMode(value as typeof permissionMode)}
        compact={compact}
      />
    ) : (
    <PopoverPicklist
      value={permissionMode}
      options={permissionOptions.map((row) => ({
        value: row.value,
        label: row.label,
        compactLabel: compact && row.value === 'full' ? 'Full access' : row.compactLabel,
        description: row.description,
        ...(row.tone ? { tone: row.tone } : {})
      }))}
      onChange={setPermissionMode}
      ariaLabel="Permission mode"
      searchable={false}
      minWidth={280}
    />
    )
  ) : null;
  const showPermission = permissionOptions.length > 1 || (permissionOptions.length > 0 && Boolean(permissionSelectionError));
  const visibleReasoning = options.reasoningOptions.filter((row) => !isComposerHiddenReasoningLevel(row.value));
  const reasoningValue = isComposerHiddenReasoningLevel(options.reasoningLevel)
    ? (visibleReasoning.at(-1)?.value ?? options.reasoningLevel)
    : options.reasoningLevel;
  const settingsGroups: SettingsGroup[] = [
    {
      id: 'mode',
      label: 'Composer mode',
      title: 'Mode',
      value: selectedComposerMode?.id ?? composerMode,
      choices: composerModeEntriesForProvider.map((entry) => ({
        value: entry.id,
        label: entry.label,
        icon: <ComposerModeIcon mode={entry.kind === 'plan' ? 'plan' : 'agent'} />
      })),
      onChange: setComposerWorkMode,
      hint: 'Shift+Tab cycles modes',
      hideWhenSingle: true,
      ...(nativeAgentDiscoveryEnabled ? { action: { label: 'Refresh roles', onClick: () => options.refreshAcpModeOptions() } } : {})
    },
    {
      id: 'reasoning',
      label: 'Thinking effort',
      title: 'Thinking',
      value: reasoningValue,
      choices: visibleReasoning.map((row) => ({ value: row.value, label: REASONING_LABELS[row.value] ?? row.label })),
      onChange: (value) => options.setReasoningLevel(value as typeof options.reasoningLevel)
    },
    {
      id: 'speed',
      label: 'Speed',
      title: 'Speed',
      value: serviceTier ?? 'default',
      choices: speedChoices,
      hideWhenSingle: true,
      onChange: chooseSpeed,
      hint: speedChoices.find(choice => choice.value === 'fast')?.description
    },
    {
      id: 'permission',
      label: 'Permission mode',
      title: 'Permissions',
      value: permissionPolicy ? (permissionPolicy.description.displayMode ?? '') : permissionMode,
      status: permissionPolicy?.description.chip ?? null,
      locked: permissionPolicy?.description.applying ?? false,
      choices: showPermission ? permissionOptions.map((row) => ({
        value: row.value,
        label: row.label,
        description: row.description,
        ...(row.tone ? { tone: row.tone } : {})
      })) : [],
      onChange: (value) => setPermissionMode(value as typeof permissionMode)
    },
    {
      id: 'send-mode',
      label: 'Send mode',
      title: 'Enter while running',
      value: composerSendMode,
      choices: COMPOSER_SEND_MODE_OPTIONS,
      onChange: (value) => { void setComposerSendMode(value as typeof composerSendMode); },
      hint: COMPOSER_SEND_MODE_OPTIONS.find((row) => row.value === composerSendMode)?.description
    }
  ];
  const modelPicker = (
    <ModelReasoningPicker
      providerOptions={options.providerOptions}
      selectedProviderId={resolvedProviderId ?? options.providerId}
      onSelectedProviderChange={!contextThreadId || (threadedSend && !threadedSend.replyTo) ? options.setProviderId : undefined}
      onUseDefaultProvider={!basic && harnessDefaultId && options.providerSelectionSource !== 'default'
        && (threadedSend ? !threadedSend.replyTo : !contextThreadId && !lockedProviderId)
        ? options.useDefaultProvider
        : undefined}
      modelValue={options.model}
      modelOptions={options.modelOptions}
      moreModelOptions={options.moreModelOptions}
      modelIsLoading={options.modelIsLoading}
      modelLoadError={options.modelLoadError}
      modelLoadErrorDetail={options.modelLoadErrorDetail}
      onOpen={options.ensureModels}
      onReloadModels={options.refreshModels}
      onModelChange={options.setModel}
    />
  );
  const runMachine = hosts.find((host) => host.id === (selectedProject?.remote ? selectedProject.hostId : hostId));
  const runSettings = !basic && !serverPlaced && !threadId && !fixedRunTarget ? (
    <ComposerRunSettings summary={composerRunSummary({
      machineName: runMachine?.name,
      remote: Boolean(selectedProject?.remote),
      foreignHost,
      workspace: workspace.kind
    })}>
      {!selectedProject?.remote && !foreignHost && (
        <div className="composer-run-setting">
          <span className="composer-run-setting-label">Working folder</span>
          <EnvironmentPicker hostId={hostId} projectId={projectId} value={workspace} onChange={setWorkspace} />
        </div>
      )}
      {compact && selectedProject?.remote && <p className="mobile-run-settings-hint">This project uses its connected remote machine.</p>}
    </ComposerRunSettings>
  ) : undefined;

  useEffect(() => threadId ? registerThreadContextControls(threadId, {update:field.updateContextReference,focus:field.focus}) : undefined, [threadId,field.updateContextReference,field.focus]);
  // Programmatic autofocus still accepts typing without opening an empty toolbar.
  const reading = adaptive && !writing && !expanded && !field.text && !field.images.length
    && !field.restoredAttachments.length && !field.dropOver && !field.menuOpen && !replyTo
    && !voiceBusy && !voice.canRetry && !busy;
  const location = contextThreadId && !basic && showThreadLocation && !compact && <span data-testid="thread-env-label" className="thread-command-env"><ComposerProjectPicker
    projects={projects}
    value={currentThread?.projectId ?? projectId}
    hostId={currentThread?.hostId ?? catalogHostId}
    onChange={() => undefined}
    onStartNewThread={location => navigate(newThreadLocationPath(location), {
      state: { initialPrompt: field.text, focusPrompt: true }
    })}
  /></span>;
  return (
    <>
    {basic && teamBot && !compact && !expanded && !busy && !replyTo && !field.text && !blockedByInteraction &&
      <BasicTeamActions owner={teamBot.owner} name={teamBot.name} insert={text => { field.setText(text); field.focus(); }} />}
    <PluginComposerChrome
      scope={threadId ? { kind: 'thread', threadId } : { kind: 'new-thread', projectId: projectId ?? null }}
      text={field.text}
      setText={field.setText}
      replacePrompt={field.replacePrompt}
      insertContextReference={field.insertContextReference}
      focus={field.focus}
      providerId={resolvedProviderId}
      allowCreatePlugin={PLUGIN_CREATE_UI_ENABLED && !basic && !pluginPanel && !draftReply}
    >
    <div
      ref={composerRoot}
      className={`thread-command-composer${expanded ? ' is-expanded' : ''}${field.dropOver ? ' is-drop-over' : ''}${busy ? ' is-sending' : ''}`}
      data-reading={reading || undefined}
      data-reply-draft={draftReply ? true : undefined}
      data-adaptive={adaptive || undefined}
      onClick={adaptive ? event => {
        if (event.target instanceof Element && event.target.closest('.thread-command-editor-slot')) {
          setWriting(true);
          if (!event.target.closest('button, .thread-command-editor')) field.focus();
        }
      } : undefined}
      onFocus={adaptive ? event => {
        if (event.relatedTarget && event.target.matches('.thread-command-editor')) setWriting(true);
      } : undefined}
      onBlur={adaptive ? event => {
        if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.querySelector('[aria-expanded="true"]')) {
          setWriting(false);
        }
      } : undefined}
      data-mobile-expanded={mobileExpanded || undefined}
      data-starts-thread={threadedSend ? true : undefined}
      role={mobileExpanded ? 'dialog' : undefined}
      aria-modal={mobileExpanded || undefined}
      aria-labelledby={mobileExpanded ? expandedTitleId : undefined}
      onKeyDownCapture={adaptive ? onEditorKeyDownCapture : undefined}
      onKeyDown={onKeyDown}
      {...field.dropHandlers}
    >
      <span id="thread-command-label" className="thread-command-label">Agent composer</span>
      {mobileExpanded && <header className="mobile-composer-expanded-header">
        <h2 id={expandedTitleId}>Write a message</h2>
        <button type="button" className="mobile-composer-expanded-done" onClick={() => setExpanded(false)}>
          <Minimize2 size={18} aria-hidden="true" /> Done
        </button>
      </header>}
      {!basic && (!threadId || threadedSend) && providerCli.status && providerCliBlocked ? (
        <ProviderCliBanner
          displayName={providerCli.status.displayName}
          installed={providerCli.status.installed}
          currentVersion={providerCli.status.currentVersion}
          minimumSupportedVersion={providerCli.status.minimumSupportedVersion}
          canRunAction={Boolean(providerCli.status.installAction)}
          actionRunning={providerCli.busy}
          onAction={() => { void providerCli.runInstall(); }}
        />
      ) : null}
      {error ? (
        <p className="thread-command-error" data-testid="thread-command-error">{error}</p>
      ) : null}
      {/* Mounted for as long as sends are blocked, before any hint, so screen
          readers announce the hint when it appears. */}
      {blockedByInteraction ? (
        <div role="status" data-testid="thread-command-blocked-status">
          {blockedHint ? <p className="thread-command-hint">{blockedHint}</p> : null}
        </div>
      ) : null}
      {options.selectionError && !error ? <p className="thread-command-error" role="status">{options.selectionError}</p> : null}
      {permissionSelectionError && !error ? <p className="thread-command-error" role="status">{permissionSelectionError}</p> : null}
      {permissionPolicy && showPermission ? <ThreadPermissionPolicyNotice policy={permissionPolicy} /> : null}
      {composerModeError && !error ? <p className="thread-command-error" role="status">{composerModeError}</p> : null}
      {providerCli.error ? (
        <p className="thread-command-error" data-testid="provider-cli-install-error">{providerCli.error}</p>
      ) : null}
      <CommandComposer
        className={`home-agent-command thread-command-card${field.dropOver ? ' is-drop-over' : ''}`}
        labelledBy="thread-command-label"
        aria-busy={busy}
        onMouseDownCapture={compact ? focusComposerControl : undefined}
      >
        {replyTo && <div className="thread-reply-context">
          <Reply size={14} aria-hidden="true" />
          <span title={replyTo.title}>Replying to {replyTo.title}</span>
          <button type="button" aria-label="Cancel reply" title="Cancel reply" disabled={busy || voiceBusy} onClick={replyTo.cancel}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>}
        {uploadProgress != null ? (
          <div className="thread-command-upload" role="status" data-testid="thread-command-upload-progress">
            <ZanaSpinner size={14} className="thread-command-send-spin" aria-hidden="true" />
            <span>Uploading {Math.round(uploadProgress * 100)}%</span>
          </div>
        ) : null}
        <ComposerPromptField
          editor={field.editor}
          imageInputProps={field.imageInputProps}
          images={field.images}
          onRemoveImage={field.removeImage}
          expanded={expanded}
          onToggleExpanded={() => setExpanded((current) => !current)}
          expandTestId="thread-command-expand"
          menuOpen={field.menuOpen}
          suggestions={field.suggestions}
          selectedIndex={field.highlighted}
          triggerKind={field.triggerKind}
          onApply={field.applySuggestion}
        />
        {field.restoredAttachments.map((part, index) => <span key={index} className="thread-command-location">
          {'path' in part ? part.path.split(/[\\/]/).at(-1) : 'Image'}
          <button type="button" aria-label="Remove restored attachment" onClick={() => field.removeRestoredAttachment(index)}>×</button>
        </span>)}
        {voice.canRetry ? <button type="button" data-preserve-composer-focus onClick={() => void voice.retry()}>Retry voice transcription</button> : null}
        {voiceBusy ? (
          <ComposerToolbar>
            {review}
            <VoiceRecordingBar
              state={voice.state === 'transcribing' ? 'transcribing' : 'recording'}
              stream={voice.stream}
              onConfirm={() => voice.stop()}
              onSend={sendRecording}
              sendDisabled={busy || basicLaunchNeedsAdvanced || blockedByInteraction || hostSendBlocked || providerCliBlocked}
              onCancel={voice.cancel}
            />
          </ComposerToolbar>
        ) : (
          <ThreadComposerToolbar
            review={review}
            permission={compact ? permissionPicker : undefined}
            location={compact && showThreadLocation ? (contextThreadId ? <span className="thread-command-location">
              <Laptop size={14} aria-hidden="true" />
              {serverPlaced ? 'Server' : runMachine?.name ?? environmentLabel ?? 'Machine unavailable'}
            </span> : runSettings) : undefined}
            mode={
              <ComposerModePicker
                value={composerMode}
                entries={composerModeEntriesForProvider}
                onChange={setComposerWorkMode}
                onRefresh={nativeAgentDiscoveryEnabled ? options.refreshAcpModeOptions : undefined}
              />
            }
            model={modelPicker}
            reasoning={
              <ReasoningEffortPicker
                value={options.reasoningLevel}
                options={options.reasoningOptions}
                onChange={options.setReasoningLevel}
              />
            }
            speed={compact && speedChoices.length > 1 ? (
              <PopoverPicklist
                value={serviceTier ?? 'default'}
                options={speedChoices}
                onChange={chooseSpeed}
                ariaLabel="Speed"
                searchable={false}
              />
            ) : undefined}
            sendMode={
              <ComposerSendModePicker
                value={composerSendMode}
                onChange={(mode) => {
                  void setComposerSendMode(mode);
                }}
              />
            }
            primaryActions={textOnly ? undefined : (
              <span
                className="composer-control-tooltip"
                data-tooltip={
                  field.canAttach ? 'Attach files' : 'Attachments are unavailable while sending'
                }
              >
                <ComposerIconButton
                  className="thread-command-attach"
                  onClick={() => {
                    if (!field.canAttach) return;
                    field.attachPickedFiles();
                  }}
                  disabled={!field.canAttach}
                  aria-label="Attach files"
                >
                  <Paperclip size={14} aria-hidden="true" />
                </ComposerIconButton>
              </span>
            )}
            secondaryActions={
              <>
                <ThreadContextMeter
                  usage={contextWindowUsage}
                  onCompact={
                    threadId && (displayStatus === 'idle' || displayStatus === 'error')
                      ? () => {
                          void product.threads.compact(threadId).catch((err) => {
                            setError(err instanceof Error ? err.message : 'Compact failed');
                          });
                        }
                      : undefined
                  }
                />
                <VoiceMicButton voice={voice}>
                  <span className="thread-command-action-label" aria-hidden="true">Voice input</span>
                </VoiceMicButton>
              </>
            }
            stop={
              threadId &&
              shouldShowThreadStop(threadId, status, inFlightRetry) && (
                <ComposerIconButton
                  className="thread-command-stop"
                  aria-label="Stop"
                  title="Stop"
                  data-testid="thread-command-stop"
                  onClick={() => {
                    dispatchThreadStopRequested(threadId);
                    void product.threads.stop(threadId);
                  }}
                >
                  <Square size={14} fill="currentColor" />
                </ComposerIconButton>
              )
            }
            send={sendButton}
            settings={compact ? undefined : <ComposerSettingsPill groups={settingsGroups} basic={basic} />}
          />
        )}

      </CommandComposer>
      <div className="thread-command-composer-meta">
        <div className="thread-command-composer-meta-start">
          {contextThreadId ? (
            <>
              {locationTarget && location ? createPortal(location, locationTarget) : location}
              {!basic && !serverPlaced && <ComposerHostActionChip
                action={hostAction}
                busyLabel={hostBusy}
                pairingCommand={pairingCommand}
                onAction={onHostAction}
                onCopyPairing={pairingCommand
                  ? () => void copyText(pairingCommand)
                  : undefined}
              />}
            </>
          ) : (
            <>
              {/* A fixed run target still names its project, read-only, so the
                  operator sees where a side-panel conversation will run. */}
              {basic || serverPlaced ? <BasicProjectPicker projects={projects} value={projectId} pinned={pinnedProject} onChange={next => {
                if (next.id === projectId) return;
                pickedLocationProjectRef.current = next.id;
                setError(null);
                setHostId(defaultHostId(hosts, next));
                setProjectId(next.id);
                rememberLastProjectId?.(next.id);
              }} /> : (
              <div className="thread-command-project"><ComposerProjectPicker
                projects={projects}
                value={projectId}
                hostId={hostId}
                onChange={next => {
                  pickedLocationProjectRef.current = next;
                  setError(null);
                  setProjectId(next);
                }}
                onHostChange={setHostId}
                disabled={Boolean(pinnedProject)}
                title={pinnedProject ? 'Locked to this project' : undefined}
              /></div>
              )}
              {!compact && runSettings}
              {!basic && !serverPlaced && <ComposerHostActionChip
                action={hostAction}
                busyLabel={hostBusy}
                pairingCommand={pairingCommand}
                onAction={onHostAction}
                onCopyPairing={pairingCommand
                  ? () => void copyText(pairingCommand)
                  : undefined}
              />}
            </>
          )}
        </div>
        {!basic && <div className="thread-command-composer-meta-end">
          <PluginComposerMeta
            scope={threadId ? { kind: 'thread', threadId } : { kind: 'new-thread', projectId: projectId ?? null }}
          />
        </div>}
      </div>
      {basicLaunchNeedsAdvanced || basicSetupNeeded ? <div className="basic-composer-setup" role="status">
        <p>{basicLaunchNeedsAdvanced ? 'This draft uses a custom working location. Continue in Advanced to keep its settings.' : 'This chat needs setup in Advanced before you can send.'}</p>
        <button type="button" className="settings-btn" onClick={() => setBasicUiMode('advanced')}>Continue in Advanced</button>
      </div> : null}
      <div hidden={basic} inert={basic || undefined} style={basic ? { display: 'none' } : { display: 'contents' }}><PluginComposerAdvanced
        scope={threadId ? { kind: 'thread', threadId } : { kind: 'new-thread', projectId: projectId ?? null }}
      /></div>
    </div>
    {starters && !field.text.trim() && <ConversationStarters
      projectId={currentThread?.projectId ?? selectedProject?.id ?? null}
      onPick={(prompt) => { field.replacePrompt([{ type: 'text', text: prompt, mentions: [] }]); field.focus(); }}
    />}
    </PluginComposerChrome>
    {sshPick && (
      <HostSshIdentityDialog
        hostName={sshPick.name}
        onClose={() => setSshPick(null)}
        onSubmit={async (identity) => {
          const hostIdToRepair = sshPick.hostId;
          await product.hosts.updateSshIdentity(hostIdToRepair, identity);
          setSshPick(null);
          await runPeerDaemon('fix', hostIdToRepair);
        }}
      />
    )}
    </>
  );
}
