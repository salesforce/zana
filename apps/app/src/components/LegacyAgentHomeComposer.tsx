import { product } from '../lib/product-client.js';
import { descriptorsForProject, isHiddenFamily, shownHarnessId, withSupersededFamilies } from '../lib/harness-pickable.js';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUp, Folder, Paperclip } from 'lucide-react';
import type { HarnessAdapterDescriptor, HarnessModelTarget } from '@zana-ai/zcc-domain/harness-adapter';
import type {
  EffectiveHarnessDefaultResult,
  HarnessFamily,
  HarnessModelRoutingV1,
  LaunchProfileId,
  Project,
  TerminalSession
} from '@zana-ai/zcc-domain/product';
import { buildLaunchArgs } from './AgentLauncher.js';
import { agentCardRuntimeLabel } from './fleet-item.js';
import { EnvironmentPicker, defaultWorkspaceChoice, type WorkspacePickerValue } from './EnvironmentPicker.js';
import {
  CommandComposer,
  ComposerIconButton,
  ComposerToolbar
} from './ui/CommandComposer.js';
import { VoiceRecordingBar } from './thread/voice/VoiceRecordingBar.js';
import { useVoiceInput } from './thread/voice/useVoiceInput.js';
import { VoiceMicButton } from './thread/voice/VoiceMicButton.js';
import { useData, usePersonas, useUi } from '../store.js';
import { inspectAgentSession } from '../lib/inspect-session.js';
import { useShallow } from 'zustand/react/shallow';
import { posixQuote } from '../lib/quote.js';
import { attachmentName } from '../lib/attachments.js';
import { persistComposerImages } from '../lib/prompt-attachments.js';
import { ComposerProjectPicker } from './ComposerProjectPicker.js';
import {
  composerProjectOptions,
  preferredComposerProjectId,
  resolveComposerProjectId,
  type ComposerProjectSelectionProps
} from './composer-project-default.js';
import { ModelReasoningPicker } from './thread/pickers/ModelReasoningPicker.js';
import { ComposerModePicker } from './thread/pickers/ComposerModePicker.js';
import { consumeComposerModeCycle, type ComposerWorkMode } from './thread/pickers/composer-mode.js';
import { composerModeEntries, visibleAcpModeOptions } from '@zana-ai/zcc-domain/thread-runtime';
import { PluginComposerChrome } from '../plugins/PluginComposerChrome.js';
import { PluginComposerAdvanced, PluginComposerMeta } from '../plugins/PluginComposerSlots.js';
import {
  getMergedLaunchPatch,
  subscribeLaunchPatches
} from '../plugins/plugin-composer-api.js';
import { ComposerPromptField } from './composer/ComposerPromptField.js';
import { useComposerPromptField } from './composer/use-composer-prompt-field.js';
import { useComposerSession, useComposerSetting } from './composer/ComposerDraft.js';
import {
  composerProvidersFromCatalog,
  fallbackModelsForProvider,
  fallbackMoreModelsForProvider,
  fallbackProviderOption
} from './thread/pickers/fallback-models.js';
import { permissionModeOptionsFor } from './thread/pickers/permission-mode-options.js';
import { useThreadPermissionMode } from './thread/pickers/useThreadPermissionMode.js';
import { PopoverPicklist } from './ui/PopoverPicklist.js';
import { TextArgsField } from './settings/FormFields.js';
import {
  assembleCliLaunchPrompt,
  applyLaunchPatch,
  cliAgentCatalogProviders,
  cliAgentFamilyIdsFromCatalog,
  availableModelsToPickerOptions,
  cliAgentModelOptions,
  cliAgentMoreModelOptions,
  CLI_WORK_MODES,
  cliComposerModeChip,
  cliLaunchExecutionState,
  cliLaunchFromPermissionMode,
  cliPermissionModesFor,
  composerDropProjectRoot,
  familyForThreadProviderId,
  PROFILE_BY_FAMILY,
  preferredThreadProviderId,
  readCliExtraArgs,
  resolveCliAgentFamily,
  resolveCliAgentSpawnProfile,
  cliAgentProfileSource,
  resolveCliLaunchProfile,
  stageRemoteComposerAttachments,
  threadProviderIdForFamily,
  unrestrictedProfileId,
  withExecutionState,
  writeCliExtraArgs
} from './legacy-agent-home.js';
import {
  defaultOfferedComposerModel,
  preferredComposerModel,
  rememberComposerSelection,
  rememberedProviderId,
  rememberedSelectionFor
} from './thread/pickers/composer-selection-preference.js';
import { threadModelCatalogForHost } from './thread/pickers/thread-model-catalog.js';
import { useHosts } from '../hooks/useHosts.js';
import { cliAgentCatalogScope } from './cli-agent-catalog-scope.js';
import { RemoteComposerConnection } from './RemoteComposerConnection.js';
import { ComposerDaemonRestart } from './ComposerDaemonRestart.js';
import { resolveComposerHostAction } from './composer-host-status.js';
import { effectiveWorktreeIsolation } from '../lib/workspace-choice.js';
import { sortCatalogueByName } from '../lib/catalogue-sort.js';
import { ZanaSpinner } from './fairy/ZanaSpinner.js';

const EMPTY_MODELS: readonly HarnessModelTarget[] = [];
const CLI_WORK_MODE_ENTRIES = composerModeEntries({
  acpModeOptions: [],
  composerActions: ['plan']
});

/**
 * Home PTY launch surface. CLI Agent always uses `createTerminal` — including
 * New worktree / reuse / personal. Managed checkouts are provisioned on
 * terminals.create (same host Environment as Modern threads) so we never mix
 * a CLI Agent pick onto the threads stack.
 */
export function LegacyAgentHomeComposer({
  project: pinnedProject,
  composerProjectId,
  onComposerProjectIdChange,
  initialText,
  onLaunched,
  onCreated,
  onClose
}: {
  project?: Project;
  initialText?: string;
  onLaunched?: (session: TerminalSession, projectId: string) => void;
  onCreated?: (session: TerminalSession) => void;
  onClose?: () => void;
} & ComposerProjectSelectionProps) {
  const session = useComposerSession();
  const navigate = useNavigate();
  const projects = useData((s) => s.projects);
  const loadProjects = useData((s) => s.loadProjects);
  const createTerminal = useData((s) => s.createTerminal);
  const worktreeIsolationDefault = useData((s) => s.worktreeIsolationDefault);
  const personas = usePersonas(useShallow((s) => s.personas));
  const defaultHarness = useData((s) => s.defaultHarness);
  const harnessCursorEnabled = useData((s) => s.harnessCursorEnabled);
  const harnessCodexEnabled = useData((s) => s.harnessCodexEnabled);
  const harnessPiEnabled = useData((s) => s.harnessPiEnabled);
  const harnessOpenCodeEnabled = useData((s) => s.harnessOpenCodeEnabled);
  const harnessGrokEnabled = useData((s) => s.harnessGrokEnabled);
  const harnessMastracodeEnabled = useData((s) => s.harnessMastracodeEnabled);
  const harnessAfcodeEnabled = useData((s) => s.harnessAfcodeEnabled);
  const nativeAgentDiscoveryEnabled = useData((s) => s.nativeAgentDiscoveryEnabled);
  const selectTab = useUi((s) => s.selectTab);
  const pushToast = useUi((s) => s.pushToast);
  const selectedProjectId = useUi((s) => s.selectedProjectId);
  const lastProjectId = useData((s) => s.lastProjectId);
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
  const preferredProjectId = preferredComposerProjectId({ projects, lastProjectId, selectedProjectId });
  const [familyId, setFamilyId] = useComposerSetting<HarnessFamily | ''>(session, 'cli.family',
    () => familyForThreadProviderId(rememberedProviderId() ?? '') ?? ''
  );
  const [automaticProfile, setAutomaticProfile] = useComposerSetting<LaunchProfileId | null>(session, 'cli.automaticProfile', null);
  const [selectionState, setSelectionState] = useState<'loading' | 'resolved' | 'unavailable'>('loading');
  const [resolvedProjectId, setResolvedProjectId] = useState<string | null>(null);
  const [selectionMessage, setSelectionMessage] = useState<string | null>(null);
  const [selectionProvenance, setSelectionProvenance] = useComposerSetting<'automatic' | 'explicit'>(session, 'cli.provenance', 'automatic');
  const [modelId, setModelId] = useComposerSetting(session, 'cli.model', () => {
    const providerId = rememberedProviderId();
    return providerId ? rememberedSelectionFor(providerId)?.model ?? '' : '';
  });
  const [explicitModel, setExplicitModel] = useComposerSetting(session, 'cli.modelExplicit', false);
  // OpenCode native-role selection (`--agent <role>`). Roles come from the SAME
  // ACP session-mode list the Modern composer uses (`catalogEntry.acpMode`), so
  // both surfaces show an identical, plain-named list. Non-opencode harnesses
  // have no role axis.
  const [roleTargetId, setRoleTargetId] = useComposerSetting<string | undefined>(session, 'cli.role', undefined);
  const [rawDescriptors, setDescriptors] = useState<HarnessAdapterDescriptor[]>([]);
  // A saved pick for a family the roster hides must resolve against the roster, so selection waits for its first load.
  const [descriptorsLoaded, setDescriptorsLoaded] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [workspace, setWorkspace] = useComposerSetting<WorkspacePickerValue>(session, `cli.workspace.${projectId}`, () => defaultWorkspaceChoice(false));
  const [projectWorktreeIsolation, setProjectWorktreeIsolation] = useState<boolean | undefined>(undefined);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [extraArgs, setExtraArgs] = useComposerSetting<string[]>(session, `cli.extraArgs.${familyId}`, () => readCliExtraArgs(familyId));
  const [personaId, setPersonaId] = useComposerSetting(session, 'cli.persona', '');
  const [workMode, setWorkMode] = useComposerSetting<ComposerWorkMode>(session, `cli.workMode.${familyId}`, 'agent');
  const launchPatch = useSyncExternalStore(
    subscribeLaunchPatches,
    getMergedLaunchPatch,
    getMergedLaunchPatch
  );
  const ensureScratchRef = useRef(false);
  const selectionGeneration = useRef(0);
  const descriptorGeneration = useRef(0);
  const launchRef = useRef<() => void>(() => undefined);
  const launchProjects = useMemo(() => composerProjectOptions(projects), [projects]);
  const familyIdRef = useRef(familyId);
  const selectionProvenanceRef = useRef(selectionProvenance);
  familyIdRef.current = familyId;
  selectionProvenanceRef.current = selectionProvenance;
  const project = pinnedProject ?? launchProjects.find((candidate) => candidate.id === projectId);
  // The one-product presentation describes this host's binary: a remote project keeps the raw families.
  const descriptors = useMemo(() => descriptorsForProject(rawDescriptors, project), [rawDescriptors, project?.remote]);
  const hosts = useHosts();
  const catalogScope = cliAgentCatalogScope(project, hosts);
  const executionHostId = catalogScope.executionHostId;
  const hostRecovery = resolveComposerHostAction({ hosts, project, selectedHostId: executionHostId });
  const selectedHarness = descriptors.find((descriptor) => descriptor.id === familyId);
  const unrestrictedId = unrestrictedProfileId(selectedHarness?.profiles);

  const catalogHostId = catalogScope.hostId;
  const hostCatalog = threadModelCatalogForHost(catalogHostId, catalogScope.projectId);
  const catalog = useSyncExternalStore(hostCatalog.subscribe, hostCatalog.getSnapshot, hostCatalog.getSnapshot);
  const selectedProviderId = (familyId && threadProviderIdForFamily(familyId)) || '';
  const catalogEntry = selectedProviderId ? catalog.byProvider[selectedProviderId] : undefined;
  const catalogPermissionModes = useMemo(() => {
    const fromCatalog = catalog.providers.find((row) => row.id === selectedProviderId)?.permissionModes;
    if (fromCatalog && fromCatalog.length > 0) return fromCatalog;
    return selectedProviderId ? fallbackProviderOption(selectedProviderId).permissionModes : [];
  }, [catalog.providers, selectedProviderId]);
  const permissionModeIds = useMemo(
    () => cliPermissionModesFor({
      catalogModes: catalogPermissionModes,
      hasUnrestrictedProfile: Boolean(unrestrictedId)
    }),
    [catalogPermissionModes, unrestrictedId]
  );
  const permissionOptions = permissionModeOptionsFor(permissionModeIds);
  const { permissionMode, setPermissionMode, selectionError: permissionSelectionError } = useThreadPermissionMode({ supportedModes: permissionModeIds, session, settingKey: 'cli.permissionMode' });
  // CLI Agents and Modern threads share the project's live model catalog.
  const preferHostModels = true;
  const nativeModelSelection = selectedHarness?.modelSelection === 'native-only';
  const catalogReady = Boolean(catalogEntry);
  const models = cliAgentModelOptions({
    modelSelection: selectedHarness?.modelSelection,
    adapterModels: selectedHarness?.targets?.models ?? EMPTY_MODELS,
    catalogModels: catalogEntry?.models
      ?? (selectedProviderId ? fallbackModelsForProvider(selectedProviderId) : []),
    preferCatalog: preferHostModels,
    catalogReady
  });
  const moreModelOptions = cliAgentMoreModelOptions({
    modelSelection: selectedHarness?.modelSelection,
    adapterModelCount: selectedHarness?.targets?.models?.length ?? 0,
    catalogMoreModels: catalogEntry?.selectedOnlyModels
      ?? (selectedProviderId ? fallbackMoreModelsForProvider(selectedProviderId) : []),
    preferCatalog: preferHostModels
  });
  // Same rule as Modern: cached rows stay on screen. Skeletons only while this
  // provider is in flight AND we have no catalog entry yet — never while the
  // harness-default effect is still resolving (`selectionState === 'loading'`).
  const catalogModelsLoading = Boolean(
    catalogScope.ready && !nativeModelSelection && selectedProviderId
    && (preferHostModels || (selectedHarness?.targets?.models?.length ?? 0) === 0)
    && !catalogEntry
    && catalog.inflight.has(selectedProviderId)
  );
  const offeredModelIds = useMemo(() => {
    const ids = models.map((model) => model.model);
    if (nativeModelSelection) return ids;
    if (!preferHostModels && (selectedHarness?.targets?.models?.length ?? 0) > 0) return ids;
    for (const row of catalogEntry?.selectedOnlyModels ?? []) {
      if (!ids.includes(row.model)) ids.push(row.model);
    }
    return ids;
  }, [catalogEntry?.selectedOnlyModels, models, preferHostModels, selectedHarness?.targets?.models, nativeModelSelection]);
  // OpenCode native roles = the ACP session-mode list (identical to Modern).
  const roleOptions = familyId === 'opencode'
    ? visibleAcpModeOptions(catalogEntry?.acpMode?.options ?? [], nativeAgentDiscoveryEnabled)
    : [];
  const openCodeModeEntries = familyId === 'opencode'
    ? composerModeEntries({ acpModeOptions: roleOptions })
    : [];
  const openCodeMode = roleTargetId
    ? openCodeModeEntries.find((entry) => entry.nativeValue === roleTargetId)?.id ?? 'agent'
    : 'agent';
  const selectedOpenCodeRole = roleTargetId
    ? openCodeModeEntries.find((entry) => entry.nativeValue === roleTargetId)
    : undefined;
  const modeChip = cliComposerModeChip(familyId);

  const field = useComposerPromptField({
    placeholder: 'Describe the task… Leave empty to open an interactive session',
    testId: 'legacy-agent-command-input',
    ariaLabel: 'Instruction for the CLI agent',
    projectId,
    projectRoot: composerDropProjectRoot(project),
    projects,
    disabled: launching,
    initialText,
    slashCatalog: { kind: 'cli', providerId: selectedProviderId },
    onSubmit: () => {
      launchRef.current();
    },
    interceptKeyDown: (event) => {
      if (modeChip === 'native-role') {
        return consumeComposerModeCycle(event, {
          kind: 'native',
          options: roleOptions,
          current: roleTargetId,
          onChange: setRoleTargetId
        });
      }
      if (modeChip === 'work-mode') {
        return consumeComposerModeCycle(event, {
          kind: 'work',
          modes: CLI_WORK_MODES,
          current: workMode,
          onChange: setWorkMode
        });
      }
      return false;
    },
    onError: setError
  });
  const voice = useVoiceInput({ onTranscript: field.insertText });
  const voiceBusy = voice.state === 'recording' || voice.state === 'transcribing';

  useEffect(() => {
    // Wait for the host roster before discovering models on the default machine.
    if (!catalogScope.ready || (!catalogHostId && hosts.length === 0)) return;
    void hostCatalog.ensure();
  }, [hostCatalog, catalogHostId, hosts.length, catalogScope.ready]);

  useEffect(() => {
    if (!catalogScope.ready || (!catalogHostId && hosts.length === 0) || !selectedProviderId || catalogEntry) return;
    void hostCatalog.ensureProvider(selectedProviderId);
  }, [hostCatalog, catalogHostId, hosts.length, catalogEntry, selectedProviderId, catalogScope.ready]);

  // Keep an explicit custom role coherent with the ACP mode list. The native
  // default (`build`) maps to portable Agent, so it never becomes a role
  // override and never suppresses the independently selected model.
  useEffect(() => {
    if (familyId !== 'opencode') {
      if (roleTargetId) setRoleTargetId(undefined);
      return;
    }
    // Retain unavailable roles; authoritative launch preflight rejects them.
  }, [catalogEntry, familyId, openCodeModeEntries, roleTargetId]);

  useEffect(() => {
    const generation = ++descriptorGeneration.current;
    void product.harness.descriptors().then((next) => {
      if (generation !== descriptorGeneration.current) return;
      setDescriptors(next);
      setDescriptorsLoaded(true);
    }).catch(() => {
      if (generation !== descriptorGeneration.current) return;
      setDescriptors([]);
      setDescriptorsLoaded(true);
    });
  }, [harnessCursorEnabled, harnessCodexEnabled, harnessPiEnabled, harnessOpenCodeEnabled, harnessGrokEnabled, harnessMastracodeEnabled, harnessAfcodeEnabled]);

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

  useEffect(() => {
    if (!project?.id) {
      setProjectWorktreeIsolation(undefined);
      return;
    }
    let cancelled = false;
    const load = () => {
      void product.projectSettings.get(project.id).then((settings) => {
        if (!cancelled) setProjectWorktreeIsolation(settings.worktreeIsolation);
      }).catch(() => {
        if (!cancelled) setProjectWorktreeIsolation(undefined);
      });
    };
    load();
    const unsubscribe = product.projectSettings.onChanged((changedProjectId) => {
      if (changedProjectId === project.id) load();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [project?.id]);

  const worktreeIsolation = effectiveWorktreeIsolation(
    projectWorktreeIsolation,
    worktreeIsolationDefault
  );

  // Project id the user explicitly picked a workspace for. The async settings
  // load must not overwrite that pick with the (late-arriving) default.
  const workspacePickedForRef = useRef<string | null>(null);
  const [workspaceExplicit, setWorkspaceExplicit] = useComposerSetting(session, `cli.workspaceExplicit.${projectId}`, false);
  useEffect(() => {
    if (!project) return;
    if (project.quickAgent || project.remote) {
      setWorkspace({ kind: 'personal' });
      return;
    }
    if (workspacePickedForRef.current === project.id || workspaceExplicit) return;
    setWorkspace(defaultWorkspaceChoice(worktreeIsolation));
  }, [workspaceExplicit, project?.id, project?.quickAgent, project?.remote, worktreeIsolation]);

  // Resolve a concrete model like the Modern composer instead of resting on
  const fallbackModel = defaultOfferedComposerModel(
    models.filter((row) => row.model.trim()),
    moreModelOptions
  )?.model ?? '';

  // Same hydration as Modern: keep remembered/current while the live catalog is
  // missing (do not wait on inflight — first paint has not started the fetch).
  // Persist last-used only after a live/fallback reconcile, never a loading snap.
  useEffect(() => {
    if (explicitModel) return;
    if (nativeModelSelection) {
      if (modelId) setModelId('');
      if (selectedProviderId && rememberedProviderId() !== selectedProviderId) {
        rememberComposerSelection({ providerId: selectedProviderId, model: '' });
      }
      return;
    }
    if (familyId === 'opencode' && roleTargetId) return;
    const loading = Boolean(preferHostModels && selectedProviderId && !catalogEntry);
    const next = preferredComposerModel({
      rememberedModel: modelId || (selectedProviderId ? rememberedSelectionFor(selectedProviderId)?.model : undefined),
      currentModel: modelId,
      persistRemembered: true,
      offeredModels: offeredModelIds,
      fallbackModel,
      loading
    });
    if (next !== modelId) setModelId(next);
    if (next && selectedProviderId && !loading
      && rememberedSelectionFor(selectedProviderId)?.model !== next) {
      rememberComposerSelection({ providerId: selectedProviderId, model: next });
    }
  }, [
    explicitModel,
    catalogEntry,
    fallbackModel,
    familyId,
    modelId,
    nativeModelSelection,
    offeredModelIds,
    preferHostModels,
    roleTargetId,
    selectedProviderId
  ]);

  // Default the harness like the Modern composer: keep the current pick, else
  // the last-used (remembered) family, else the project's effective default —
  // all filtered to installed harnesses via resolveCliAgentFamily.
  useEffect(() => {
    if (!projectId) return;
    const generation = ++selectionGeneration.current;
    if (!catalogScope.ready || !descriptorsLoaded) {
      setSelectionState('loading');
      setSelectionMessage(null);
      return;
    }
    const availableFamilyIds = withSupersededFamilies(cliAgentFamilyIdsFromCatalog(catalog.providers), descriptors);
    const rememberedFamily = familyForThreadProviderId(rememberedProviderId() ?? '');
    const currentFamilyId = familyIdRef.current;
    const stickyFamilyId = selectionProvenanceRef.current === 'explicit' ? currentFamilyId : '';
    // An explicit picker click must not be replaced by remembered Claude or a
    // project default, even when the live catalog omitted that family.
    if (stickyFamilyId) {
      setSelectionState('resolved');
      setResolvedProjectId(projectId);
      setSelectionMessage(null);
      return;
    }
    const kept = resolveCliAgentFamily({
      currentFamilyId,
      availableFamilyIds,
      rememberedFamilyId: rememberedFamily,
      effectiveDefaultFamilyId: project?.remote
        ? familyForThreadProviderId(preferredThreadProviderId({ launchDefault: project.launchDefault, defaultHarness }) ?? '')
        : null,
      fallbackToAvailable: Boolean(project?.remote),
      stickyFamilyId
    });
    // A currently available family is sticky. Do not mark it explicit or the
    // next descriptor load will strip an automatic yolo profile. Remembered
    // last-used still wins over project default because it is `current`/`kept`.
    if (kept && availableFamilyIds.includes(kept)) {
      if (kept !== currentFamilyId) {
        setFamilyId(kept as HarnessFamily);
        if (kept === rememberedFamily) {
          const providerId = threadProviderIdForFamily(kept);
          const restored = providerId ? rememberedSelectionFor(providerId)?.model ?? '' : '';
          if (restored) setModelId(restored);
        }
      }
      setSelectionState('resolved');
      setResolvedProjectId(projectId);
      setSelectionMessage(null);
      return;
    }

    if (!currentFamilyId && !kept) setSelectionState('loading');
    void product.harness.effectiveDefault(projectId).then((result: EffectiveHarnessDefaultResult) => {
      if (generation !== selectionGeneration.current) return;
      const liveIds = withSupersededFamilies(cliAgentFamilyIdsFromCatalog(catalog.providers), descriptors);
      const currentFamily = familyIdRef.current;
      const remembered = familyForThreadProviderId(rememberedProviderId() ?? '');
      const stickyFamily = selectionProvenanceRef.current === 'explicit' ? currentFamily : '';
      const nextFamily = resolveCliAgentFamily({
        currentFamilyId: currentFamily,
        availableFamilyIds: liveIds,
        rememberedFamilyId: remembered,
        effectiveDefaultFamilyId: result.ok ? result.family : null,
        stickyFamilyId: stickyFamily
      });
      if (!nextFamily) {
        setSelectionState('unavailable');
        setSelectionMessage(result.ok ? 'Default harness unavailable' : result.message);
        return;
      }
      if (nextFamily !== currentFamily) {
        setFamilyId(nextFamily as HarnessFamily);
        if (nextFamily === remembered) {
          setSelectionProvenance('explicit');
          setAutomaticProfile(null);
          const providerId = threadProviderIdForFamily(nextFamily);
          const restored = providerId ? rememberedSelectionFor(providerId)?.model ?? '' : '';
          if (restored) setModelId(restored);
        } else {
          setSelectionProvenance('automatic');
          setAutomaticProfile(result.ok ? result.profile : null);
        }
      } else if (result.ok && nextFamily === result.family && nextFamily !== remembered) {
        setAutomaticProfile((current) => current ?? result.profile);
      }
      setSelectionState('resolved');
      setResolvedProjectId(projectId);
      setSelectionMessage(null);
    }).catch(() => {
      if (generation !== selectionGeneration.current) return;
      if (familyIdRef.current) {
        setSelectionState('resolved');
        setResolvedProjectId(projectId);
        return;
      }
      setSelectionState('unavailable');
      setSelectionMessage('Default harness unavailable');
    });
  }, [
    projectId,
    project?.launchDefault,
    project?.defaultAgents,
    project?.defaultPersonas,
    personas,
    defaultHarness,
    harnessCursorEnabled,
    harnessCodexEnabled,
    harnessPiEnabled,
    harnessOpenCodeEnabled,
    harnessGrokEnabled,
    harnessMastracodeEnabled,
    harnessAfcodeEnabled,
    catalogScope.ready,
    catalog.providers,
    descriptors,
    descriptorsLoaded
  ]);

  const spawnProfile = resolveCliAgentSpawnProfile({
    provenance: selectionProvenance,
    automaticProfile,
    harnessDefaultProfileId: selectedHarness?.defaultProfileId,
    familyId
  });
  const cliRuntimeProfile = spawnProfile
    ?? selectedHarness?.defaultProfileId
    ?? (familyId ? PROFILE_BY_FAMILY[familyId] : 'claude');
  const remoteHarnessReady = !project?.remote || (catalogScope.ready
    && withSupersededFamilies(cliAgentFamilyIdsFromCatalog(catalog.providers), descriptors).includes(familyId)
    && Boolean(catalogEntry));
  const canLaunch = Boolean(
    project
    && familyId
    && spawnProfile
    && selectionState === 'resolved'
    && resolvedProjectId === projectId
    && !launching
    && remoteHarnessReady
    && !permissionSelectionError
  );

  const launch = async () => {
    if (permissionSelectionError) { setError(permissionSelectionError); return; }
    if (explicitModel && catalogEntry && !nativeModelSelection && !roleTargetId && modelId && !offeredModelIds.includes(modelId)) {
      setError('The saved model is unavailable. Choose an available model before launching.');
      return;
    }
    if (!project || !familyId || launching || !remoteHarnessReady || selectionState !== 'resolved' || resolvedProjectId !== projectId) return;
    // An absolute path after whitespace is syntactically a slash-command query.
    // When it matches nothing, the menu shows "No matching commands"; do not let
    // that advisory empty state turn the enabled launch button into a silent no-op.
    if (field.typeaheadOpen && field.suggestions.length > 0) return;
    const profile = resolveCliAgentSpawnProfile({
      provenance: selectionProvenance,
      automaticProfile,
      harnessDefaultProfileId: selectedHarness?.defaultProfileId,
      familyId
    });
    if (!profile) {
      const message = 'Agent launch failed: no launch profile for this harness';
      setError(message);
      pushToast(message, 'error');
      return;
    }
    setError(null);
    setLaunching(true);
    const revision = field.captureRevision();
    try {
      const serialized = field.serialize();
      let promptText = serialized.text;
      let imagePaths: string[] = [];
      if (project.remote) {
        const staged = await stageRemoteComposerAttachments({
          promptText,
          mentions: serialized.mentions,
          images: field.images,
          projectId: project.id,
          uploadLocalPath: (localPath) => product.fs.uploadToRemote(project.id, localPath, '.'),
          persistImages: persistComposerImages,
          uploadPersistedAttachment: (relativePath) =>
            product.fs.uploadProjectAttachmentToRemote(project.id, relativePath),
          quoteRemotePath: posixQuote
        });
        if (!staged.ok) {
          pushToast(staged.message ?? `Failed to upload ${attachmentName(staged.localPath)}`, 'error');
          return;
        }
        for (const row of staged.uploaded) {
          pushToast(`Uploaded ${attachmentName(row.localPath)} to ${project.remote.host}`);
        }
        promptText = staged.promptText;
        imagePaths = staged.imagePaths;
      } else if (field.images.length > 0) {
        imagePaths = await persistComposerImages(project.id, field.images);
      }
      const launchedPrompt = assembleCliLaunchPrompt({ text: promptText, imagePaths });
      const args = buildLaunchArgs(
        launchedPrompt,
        selectedHarness?.label ?? familyId
      );
      const validModelId = offeredModelIds.includes(modelId) ? modelId : '';
      const validRoleId = familyId === 'opencode'
        && roleTargetId
        && roleOptions.some((role) => role.value === roleTargetId)
        ? roleTargetId
        : '';
      // A picked OpenCode native agent pins its OWN model. Forcing a catalog
      // `--model` alongside `--agent <role>` overrides that pin and dies with
      // ProviderModelNotFoundError on any install whose provider inventory
      // differs from a previously discovered model catalogue. A native role and a forced
      // model are mutually exclusive here: the role wins and carries no model.
      const adapterEntry = validRoleId
        ? { roleTargetId: validRoleId }
        : validModelId
          ? { modelTargetId: validModelId }
          : {};
      const coreRouting: HarnessModelRoutingV1 | undefined = Object.keys(adapterEntry).length
        ? { schemaVersion: 1, byAdapter: { [familyId]: adapterEntry } }
        : undefined;
      const permLaunch = permissionModeIds.includes(permissionMode)
        ? cliLaunchFromPermissionMode({
            mode: permissionMode,
            unrestrictedProfileId: unrestrictedId
          })
        : {};
      // OpenCode treats a native `--agent` role as the execution policy. Sending
      // Edits (`accept-edits`) alongside a role fails preflight with "require
      // one compatible role policy". Same XOR as role-vs-model above. Plan for
      // Claude/Cursor/Codex also XOR's Edits via cliLaunchExecutionState.
      const executionState = cliLaunchExecutionState({
        familyId,
        workMode: workMode === 'plan' ? 'plan' : 'agent',
        permissionExecutionState: permLaunch.executionState,
        hasNativeRole: Boolean(validRoleId),
        unrestrictedProfileSelected: Boolean(permLaunch.profileId)
      });
      const withState = executionState
        ? withExecutionState(coreRouting, familyId, executionState)
        : coreRouting;
      const merged = applyLaunchPatch({
        baseProfile: resolveCliLaunchProfile({
          baseProfile: profile,
          patchProfileId: permLaunch.profileId
        }),
        extraArgs,
        harnessRouting: withState,
        patch: launchPatch
      });

      const session = await createTerminal(project.id, merged.profile, 80, 24, {
        ...args,
        hostId: executionHostId,
        extraArgs: merged.extraArgs,
        harnessRouting: merged.harnessRouting,
        personaId: personaId || undefined,
        profileSource: cliAgentProfileSource(selectionProvenance, automaticProfile, familyId),
        // Quick Agent stays isolateScratch under the scratch project — never a
        // managed Environment. CLI Agent New worktree / reuse / personal rides
        // `workspace` so terminals.create can provision, then spawn a PTY.
        workspace: project.quickAgent ? undefined : workspace,
        isolateScratch: project.quickAgent ? args.title || true : undefined,
        onError: setError
      });
      if (!session) return;
      onCreated?.(session);
      field.clearIfRevision(revision);
      if (onLaunched) {
        onLaunched(session, project.id);
      } else {
        selectTab(project.id, session.id);
        if (!onClose) inspectAgentSession(session.id, project.id, navigate);
      }
      onClose?.();
    } catch (err) {
      const message = `Agent launch failed: ${err instanceof Error ? err.message : String(err)}`;
      setError(message);
      pushToast(message, 'error');
    } finally {
      setLaunching(false);
    }
  };
  launchRef.current = () => {
    void launch();
  };

  const harnessProviderOptions = composerProvidersFromCatalog(
    cliAgentCatalogProviders(catalog.providers),
    false,
    'claude-code'
  ).filter((row) => !isHiddenFamily(familyForThreadProviderId(row.id) ?? '', descriptors))
    .filter((row) => !project?.remote || (catalogScope.ready && catalog.providers.some(provider => provider.id === row.id)))
    .map((row) => ({ value: row.id, label: row.displayName }));
  const personaOptions = useMemo(
    () => [{ value: '', label: 'None' }, ...sortCatalogueByName(personas).map((persona) => ({ value: persona.id, label: persona.name }))],
    [personas]
  );

  return (
    <PluginComposerChrome
      scope={{ kind: 'cli-agent', projectId: projectId || null }}
      text={field.text}
      setText={field.setText}
      insertContextReference={field.insertContextReference}
      focus={field.focus}
      familyId={familyId || undefined}
      providerId={selectedProviderId || undefined}
    >
    <div
      className={`thread-command-composer${expanded ? ' is-expanded' : ''}${field.dropOver ? ' is-drop-over' : ''}${launching ? ' is-sending' : ''}`}
      onKeyDown={field.handleChromeKeyDown}
      {...field.dropHandlers}
    >
      <span id="legacy-agent-command-label" className="thread-command-label">CLI agent composer</span>
      {error ? (
        <p className="thread-command-error" data-testid="legacy-agent-command-error">{error}</p>
      ) : null}
      {permissionSelectionError && !error ? <p className="thread-command-error" role="status">{permissionSelectionError}</p> : null}
      {selectionState === 'unavailable' && selectionMessage ? (
        <p className="thread-command-error" role="status">{selectionMessage}</p>
      ) : null}
      <CommandComposer
        className="home-agent-command thread-command-card"
        labelledBy="legacy-agent-command-label"
        aria-busy={launching}
      >
        <ComposerPromptField
          editor={field.editor}
          imageInputProps={field.imageInputProps}
          images={field.images}
          onRemoveImage={field.removeImage}
          expanded={expanded}
          onToggleExpanded={() => setExpanded((current) => !current)}
          expandTestId="legacy-agent-command-expand"
          menuOpen={field.menuOpen}
          suggestions={field.suggestions}
          selectedIndex={field.highlighted}
          triggerKind={field.triggerKind}
          onApply={field.applySuggestion}
        />
        <ComposerToolbar>
          {voiceBusy ? (
            <VoiceRecordingBar
              state={voice.state === 'transcribing' ? 'transcribing' : 'recording'}
              stream={voice.stream}
              onConfirm={voice.stop}
              onCancel={voice.cancel}
            />
          ) : (
            <>
              <div className="thread-command-footer-start">
                {familyId === 'opencode' ? (
                  <ComposerModePicker
                    value={openCodeMode}
                    entries={openCodeModeEntries}
                    onChange={(value) => {
                      const selected = openCodeModeEntries.find((entry) => entry.id === value);
                      setRoleTargetId(selected?.id === 'agent' ? undefined : selected?.nativeValue);
                    }}
                    onRefresh={() => {
                      if (selectedProviderId) void hostCatalog.refresh(selectedProviderId);
                    }}
                  />
                ) : modeChip === 'work-mode' ? (
                  <ComposerModePicker
                    value={workMode === 'plan' ? 'plan' : 'agent'}
                    entries={CLI_WORK_MODE_ENTRIES}
                    onChange={(value) => {
                      if (value === 'plan' || value === 'agent') setWorkMode(value);
                    }}
                  />
                ) : null}
                <ModelReasoningPicker
                  providerOptions={harnessProviderOptions}
                  selectedProviderId={
                    (familyId && threadProviderIdForFamily(shownHarnessId(familyId, descriptors))) || ''
                  }
                  onSelectedProviderChange={(nextProviderId) => {
                    const nextFamilyId = familyForThreadProviderId(nextProviderId);
                    if (!nextFamilyId) return;
                    selectionGeneration.current += 1;
                    setFamilyId(nextFamilyId);
                    setAutomaticProfile(null);
                    const restored = rememberedSelectionFor(nextProviderId)?.model ?? '';
                    setModelId(restored);
                    setExplicitModel(false);
                    rememberComposerSelection({ providerId: nextProviderId, model: restored });
                    setRoleTargetId(undefined);
                    setSelectionProvenance('explicit');
                    setSelectionState('resolved');
                    setResolvedProjectId(projectId);
                    setSelectionMessage(null);
                  }}
                  modelValue={modelId}
                  modelOptions={availableModelsToPickerOptions(models)}
                  moreModelOptions={availableModelsToPickerOptions(moreModelOptions)}
                  modelIsLoading={catalogModelsLoading}
                  modelLockedLabel={
                    project?.remote && !catalogScope.ready
                      ? 'Connect remote host to load models'
                      : familyId === 'opencode' && selectedOpenCodeRole
                      ? `Model chosen by ${selectedOpenCodeRole.label}`
                      : undefined
                  }
                  disabled={harnessProviderOptions.length === 0}
                  modelLoadError={
                    !nativeModelSelection && (preferHostModels || (selectedHarness?.targets?.models?.length ?? 0) === 0)
                      ? catalogEntry?.modelLoadError ?? null
                      : null
                  }
                  modelLoadErrorDetail={catalogEntry?.modelLoadErrorDetail ?? null}
                  onReloadModels={selectedProviderId && !nativeModelSelection
                    ? () => hostCatalog.refresh(selectedProviderId)
                    : undefined}
                  onModelChange={(value) => {
                    setModelId(value);
                    setExplicitModel(true);
                    if (selectedProviderId && value) {
                      rememberComposerSelection({ providerId: selectedProviderId, model: value });
                    }
                  }}
                />
              </div>
              <div className="thread-command-footer-end">
                <span className="composer-control-tooltip" data-tooltip={field.canAttach ? 'Attach files' : 'Attachments are unavailable while sending'}>
                  <ComposerIconButton
                    onClick={() => { if (!field.canAttach) return; field.attachPickedFiles(); }}
                    disabled={!field.canAttach}
                    aria-label="Attach files"
                  >
                    <Paperclip size={14} aria-hidden="true" />
                  </ComposerIconButton>
                </span>
                <VoiceMicButton voice={voice} />
                <ComposerIconButton
                    className={`thread-command-send${launching ? ' is-sending' : ''}`}
                    aria-label={launching ? 'Launching agent' : 'Launch agent'}
                    title={launching ? 'Launching agent' : 'Launch agent'}
                    aria-busy={launching}
                    data-testid="legacy-agent-command-send"
                    disabled={!canLaunch}
                    onClick={() => void launch()}
                  >
                    {launching ? (
                      <ZanaSpinner size={16} className="thread-command-send-spin" aria-hidden="true" />
                    ) : (
                      <ArrowUp size={16} />
                    )}
                  </ComposerIconButton>
              </div>
            </>
          )}
        </ComposerToolbar>
      </CommandComposer>
      <div className="thread-command-composer-meta">
        <div className="thread-command-composer-meta-start">
          <div className="thread-command-chip">
            <Folder size={14} aria-hidden="true" />
            <ComposerProjectPicker
              projects={projects}
              value={projectId}
              onChange={(nextProjectId) => {
                setProjectId(nextProjectId);
              }}
              disabled={Boolean(pinnedProject)}
              title={pinnedProject ? 'Locked to this project' : undefined}
            />
          </div>
          {project?.remote ? (
            <>
              <span className="thread-command-chip" data-testid="composer-remote-host-mark">
                {agentCardRuntimeLabel({
                  profile: cliRuntimeProfile,
                  remote: true
                })}
              </span>
              <RemoteComposerConnection
                project={project}
                hosts={hosts}
                onConnected={loadProjects}
                onError={setError}
              />
            </>
          ) : project ? (
            <EnvironmentPicker
              hostId={executionHostId}
              projectId={project.id}
              value={workspace}
              onChange={(next) => {
                workspacePickedForRef.current = project.id;
                setWorkspaceExplicit(true);
                setWorkspace(next);
              }}
              allowPersonal={Boolean(project.quickAgent)}
              disabled={launching}
            />
          ) : null}
          {!project?.remote && hostRecovery.kind === 'restart' && <ComposerDaemonRestart reason={hostRecovery.reason} />}
          <button
            type="button"
            className="launch-advanced-toggle launch-disclosure-button"
            aria-expanded={advancedOpen}
            data-testid="legacy-agent-customize-launch"
            onClick={() => setAdvancedOpen((open) => !open)}
          >
            Customize launch
            {(extraArgs.length > 0 || personaId) ? (
              <span className="launch-advanced-badge">
                {(extraArgs.length > 0 ? 1 : 0) + (personaId ? 1 : 0)}
              </span>
            ) : null}
          </button>
        </div>
        <div className="thread-command-composer-meta-end">
          {(permissionOptions.length > 1 || (permissionOptions.length > 0 && permissionSelectionError)) && (
            <PopoverPicklist
              value={permissionMode}
              options={permissionOptions.map((row) => ({
                value: row.value,
                label: row.label,
                compactLabel: row.compactLabel,
                description: row.description,
                ...(row.tone ? { tone: row.tone } : {})
              }))}
              onChange={setPermissionMode}
              ariaLabel="Permission mode"
              searchable={false}
              minWidth={280}
            />
          )}
          <PluginComposerMeta scope={{ kind: 'cli-agent', projectId: projectId || null }} />
        </div>
      </div>
      {advancedOpen ? (
        <div className="launch-advanced-wrap">
          <div className="launch-advanced launch-advanced-card" data-testid="legacy-agent-advanced">
            <div className="launch-extra-args">
              <TextArgsField
                label="Extra args"
                help="Passed to the CLI after project and persona args. Later flags win when the same option appears twice."
                values={extraArgs}
                placeholder="--plugin-dir /path/to/plugin"
                onChange={(values) => {
                  setExtraArgs(values);
                  writeCliExtraArgs(familyId, values);
                }}
              />
            </div>
            <div className="launch-row">
              <span className="launch-row-label">Persona</span>
              <PopoverPicklist
                value={personaId}
                ariaLabel="Persona"
                searchable={false}
                onChange={setPersonaId}
                options={personaOptions}
              />
            </div>
            <PluginComposerAdvanced scope={{ kind: 'cli-agent', projectId: projectId || null }} />
          </div>
        </div>
      ) : null}
    </div>
    </PluginComposerChrome>
  );
}
