import { PlanReviewDisclosure, planHasMustFix, type PlanRecheck } from './PlanReviewDisclosure.js';
import { PrecedenceStrip } from './PrecedenceStrip.js';
import { product } from '../lib/product-client.js';
import { SquadLaunchPolicyFields, SquadResolvedLaunchDetails } from './SquadLaunchSettings.js';
import { launchOptionsSchema, type LaunchOptions, type ExecutionResolvedLaunchV1 } from '@zana-ai/zcc-domain/launch-options';
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, FileText, Paperclip, Users, X } from 'lucide-react';
import type { ExecutionSourceCapabilityView, Project, TeamAvailabilityUnknown, TeamCoordinationMode, TeamRequirementFailure } from '@zana-ai/zcc-domain/product';
import {
  CommandComposer,
  ComposerIconButton,
  ComposerToolbar
} from './ui/CommandComposer.js';
import {
  planningToCoordinationMode,
  SQUAD_ATTACHMENT_FROZEN_NOTE,
  SQUAD_GOAL_MAX_CHARS,
  SQUAD_SUMMARY_MAX_CHARS,
  squadGoalTooLongMessage,
  squadSummaryTooLongMessage,
  type SquadLaunchPrefill
} from '@zana-ai/zcc-domain/squad-proposal';
import { squadTextLimitView } from './team-composer-limit.js';
import { VoiceRecordingBar } from './thread/voice/VoiceRecordingBar.js';
import { useVoiceInput } from './thread/voice/useVoiceInput.js';
import { VoiceMicButton } from './thread/voice/VoiceMicButton.js';
import { useData, useTeams, useUi } from '../store.js';
import { useShallow } from 'zustand/react/shallow';
import { posixQuote } from '../lib/quote.js';
import { attachmentName } from '../lib/attachments.js';
import { persistComposerImages } from '../lib/prompt-attachments.js';
import { launchBranchLabel } from '../lib/launch-location-label.js';
import { ComposerProjectPicker } from './ComposerProjectPicker.js';
import { composerProjectOptions, preferredComposerProjectId, resolveComposerProjectId, type ComposerProjectSelectionProps } from './composer-project-default.js';
import { PluginComposerChrome } from '../plugins/PluginComposerChrome.js';
import { ComposerPromptField } from './composer/ComposerPromptField.js';
import { useComposerPromptField } from './composer/use-composer-prompt-field.js';
import { useComposerSession, useComposerSetting } from './composer/ComposerDraft.js';
import { applyRenewedSources } from './team-composer-sources.js';
import { PopoverPicklist } from './ui/PopoverPicklist.js';
import { resolveSquadTransportView, SQUAD_TRANSPORT_SOURCE_TEXT, useSquadTransportConfig } from '../lib/squad-transport.js';
import { SQUAD_TRANSPORT_LABELS } from '@zana-ai/zcc-domain/squad-transport';
import { squadPicklistOption } from './SquadTransportChip.js';
import { defaultAutonomousTeamId } from './autonomous-team-composer.js';
import {
  assembleCliLaunchPrompt,
  composerDropProjectRoot,
  stageRemoteComposerAttachments
} from './legacy-agent-home.js';
import { NEW_WORKTREE, NO_TARGET, squadTargetOptions, squadTargetSelector } from './team-composer-target.js';
import type { Worktree } from '@zana-ai/zcc-domain/product';
import { sortCatalogueByName } from '../lib/catalogue-sort.js';
import { ZanaSpinner } from './fairy/ZanaSpinner.js';

/** A source chip. A file outside the project (proposed from HOME or the clone root) shows its path. */
type ComposerSource = ExecutionSourceCapabilityView & { path?: string; outsideProject?: boolean; attachment?: true };
type PreviewSnapshot = { resolved?: ExecutionResolvedLaunchV1; preview?: SquadLaunchPrefill['launchPreview'] };
const previewSnapshot = (value: PreviewSnapshot | undefined) => JSON.stringify({ resolved: value?.resolved, location: value?.preview?.location, path: value?.preview?.path, branch: value?.preview?.branch, head: value?.preview?.head });

const LAUNCH_PICK_KEY = 'squad.launchModePick';

/** One durable Team launch surface for inferred and user-provided plans. */
export function TeamComposer({
  project: pinnedProject,
  composerProjectId,
  onComposerProjectIdChange,
  initialText,
  prefill,
  initialTeamId,
  resolveLaunchPreview,
  onClose
}: {
  project?: Project;
  initialText?: string;
  /** A reviewed proposal from a conversation; seeds the form and tags the launch with its id. */
  prefill?: SquadLaunchPrefill;
  /** Preselect this Squad when no proposal is pre-filled (Settings > Squads Launch). */
  initialTeamId?: string;
  resolveLaunchPreview?: (input: { teamId: string; projectId: string; goal: string; coordinationMode: 'structured' | 'freeform'; sourceCapabilityIds: string[] } & LaunchOptions) => Promise<ExecutionResolvedLaunchV1>;
  onClose?: () => void;
} & ComposerProjectSelectionProps) {
  const session = useComposerSession();
  // A re-check replaces the plan review wholesale, so a fixed plan can clear its Must fix without a new proposal.
  const [recheck, setRecheck] = useState<{ proposalId: string; plan: PlanRecheck } | null>(null);
  const livePlan = prefill ? (recheck?.proposalId === prefill.proposalId ? recheck.plan : prefill) : undefined;
  const reviewedBound = Boolean(prefill?.launchPreview || prefill?.launchOptions);
  const projects = useData((s) => s.projects);
  const loadProjects = useData((s) => s.loadProjects);
  const teams = useTeams(useShallow((s) => s.teams));
  const pushToast = useUi((s) => s.pushToast);
  const openProjectSettings = useUi((s) => s.openProjectSettings);
  const selectedProjectId = useUi((s) => s.selectedProjectId);
  const lastProjectId = useData((s) => s.lastProjectId);
  const [internalProjectId, setInternalProjectId] = useComposerSetting(session, 'projectId', pinnedProject?.id ?? (composerProjectId || prefill?.projectId) ?? '');
  const projectId = (reviewedBound ? prefill?.projectId : undefined) ?? pinnedProject?.id
    ?? (onComposerProjectIdChange ? (composerProjectId || internalProjectId) : internalProjectId);
  const setProjectId = (nextProjectId: string | ((current: string) => string)) => {
    if (reviewedBound) return;
    const resolved = typeof nextProjectId === 'function' ? nextProjectId(projectId) : nextProjectId;
    if (!onComposerProjectIdChange) setInternalProjectId(resolved);
    onComposerProjectIdChange?.(resolved);
  };
  const preferredProjectId = preferredComposerProjectId({ projects, lastProjectId, selectedProjectId });
  const [draftTeamId, setTeamId] = useComposerSetting(session, 'team.id', prefill?.teamId ?? initialTeamId ?? '');
  const teamId = reviewedBound ? prefill!.teamId : draftTeamId;
  const [coordinationMode, setCoordinationMode] = useComposerSetting<Extract<TeamCoordinationMode, 'structured' | 'freeform'>>(session, 'team.coordination',
    () => prefill?.coordinationMode ?? useData.getState().teamDefaultCoordinationMode
  );
  const [title, setTitle] = useComposerSetting(session, 'team.title', prefill?.title ?? '', { content: true });
  const [summary, setSummary] = useComposerSetting(session, 'team.summary', prefill?.summary ?? '', { content: true });
  const [jobSources, setJobSources] = useState<ComposerSource[]>(() => prefill?.sources ?? []);
  // Pre-filled sources belong to `prefill.projectId`; keep them while the
  // project is still resolving to it.
  const prefillSourcesGuardRef = useRef(Boolean(prefill?.sources.length));
  const [pickingSources, setPickingSources] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [targetValue, setTargetValue] = useState(NO_TARGET);
  const [launchOptions, setLaunchOptions] = useState<LaunchOptions>(() => prefill?.launchOptions ?? {});
  const [launchSettingsOpen, setLaunchSettingsOpen] = useState(false);
  const launchSettingsId = useId();
  const [previewGeneration, setPreviewGeneration] = useState(0);
  const [previewState, setPreviewState] = useState<{ key: string; generation: number; resolved?: ExecutionResolvedLaunchV1; preview?: SquadLaunchPrefill['launchPreview']; error?: string }>();
  const launchBusyRef = useRef(false);
  const [worktrees, setWorktrees] = useState<Worktree[]>([]);
  const [error, setError] = useState<string | null>(null);
  const jobSourcesRef = useRef(jobSources);
  jobSourcesRef.current = jobSources;
  const [requirementFailure, setRequirementFailure] = useState<TeamRequirementFailure | null>(null);
  const [availabilityUnknown, setAvailabilityUnknown] = useState<TeamAvailabilityUnknown | null>(null);
  const [expanded, setExpanded] = useState(false);
  const ensureScratchRef = useRef(false);
  const launchRef = useRef<() => void>(() => undefined);
  const launchProjects = useMemo(() => composerProjectOptions(projects), [projects]);
  const project = pinnedProject ?? launchProjects.find((candidate) => candidate.id === projectId);
  const sortedTeams = useMemo(() => sortCatalogueByName(teams), [teams]);
  const selectedTeam = teams.find((team) => team.id === teamId);
  // New Agent launch picker: renderer-only remembered choice. Main re-resolves and authorizes at launch.
  const transportConfig = useSquadTransportConfig();
  const [launchPickRaw, setLaunchPickRaw] = useState<string>(() => {
    try { return window.localStorage.getItem(LAUNCH_PICK_KEY) ?? 'default'; } catch { return 'default'; }
  });
  const squadPinned = selectedTeam?.transport === 'CLI' || selectedTeam?.transport === 'MODERN';
  const launchPick: 'CLI' | 'MODERN' | undefined = !squadPinned && (launchPickRaw === 'CLI' || launchPickRaw === 'MODERN') ? launchPickRaw : undefined;
  const transportView = resolveSquadTransportView(selectedTeam, transportConfig, { remote: Boolean(project?.remote), ...(launchPick ? { pick: launchPick } : {}) });
  /** What the Squad resolves to with no launch-dialog pick: the picker's own default row. */
  const noPickView = launchPick ? resolveSquadTransportView(selectedTeam, transportConfig, { remote: Boolean(project?.remote) }) : transportView;
  const setLaunchPick = (value: string) => {
    setLaunchPickRaw(value);
    try { window.localStorage.setItem(LAUNCH_PICK_KEY, value); } catch { /* storage unavailable */ }
  };
  const target = squadTargetSelector(targetValue);
  const { target: _storedTarget, worktree: _storedWorktree, ...policyOptions } = launchOptions;
  const effectiveOptions: LaunchOptions = reviewedBound ? prefill?.launchOptions ?? prefill?.launchPreview?.launchOptions ?? {} : {
    ...policyOptions,
    ...(target ? { target, onComplete: 'leave' } : targetValue === NEW_WORKTREE ? { worktree: true } : {})
  };
  const overrideCount = Object.entries(policyOptions).filter(([key, value]) => value !== undefined && (key !== 'onComplete' || !target)).length;
  const optionsValid = launchOptionsSchema.safeParse(effectiveOptions);

  // Existing worktrees are offered by branch only for local Projects. Main resolves the selector.
  const projectPath = project?.path;
  const projectIsRemote = Boolean(project?.remote);
  useEffect(() => {
    const reviewedOptions = projectId === prefill?.projectId ? prefill.launchOptions ?? prefill.launchPreview?.launchOptions : undefined;
    const reviewedTarget = reviewedOptions?.target;
    setTargetValue(reviewedTarget?.kind === 'worktree' ? `worktree:${reviewedTarget.branch}`
      : reviewedTarget?.kind === 'project-root' ? 'project-root'
        : reviewedOptions?.worktree === true ? NEW_WORKTREE : NO_TARGET);
    setWorktrees([]);
    if (!projectPath || projectIsRemote) return;
    let cancelled = false;
    product.git.listWorktrees(projectPath).then(
      (list) => { if (!cancelled) setWorktrees(list.slice(0, 256)); },
      () => undefined
    );
    return () => { cancelled = true; };
  }, [projectId, projectPath, projectIsRemote, prefill]);

  const field = useComposerPromptField({
    placeholder: 'What should this Squad accomplish?',
    testId: 'team-command-input',
    ariaLabel: 'Goal for the squad',
    projectId,
    projectRoot: composerDropProjectRoot(project),
    projects,
    disabled: launching,
    initialText: initialText ?? prefill?.goal,
    slashCatalog: { kind: 'cli' },
    onSubmit: () => {
      launchRef.current();
    },
    onError: setError
  });
  const voice = useVoiceInput({ onTranscript: field.insertText });
  const serializedField = field.serialize();
  const stagingKey = JSON.stringify({ projectId, remote: project?.remote, serialized: serializedField, images: field.images });
  const imageKey = JSON.stringify({ projectId, images: field.images });
  const persistedImagesRef = useRef<{ key: string; paths: string[] } | undefined>(undefined);
  const stagedGoalRef = useRef<{ key: string; goal: string } | undefined>(undefined);
  const [stagedGoal, setStagedGoal] = useState<{ key: string; goal: string }>();
  const previewRequest = { teamId, projectId, goal: stagedGoal?.key === stagingKey ? stagedGoal.goal : serializedField.text, coordinationMode, sourceCapabilityIds: jobSources.map(({ id }) => id), ...effectiveOptions };
  const previewKey = JSON.stringify(previewRequest);
  const activeInputRef = useRef({ stagingKey, previewKey });
  activeInputRef.current = { stagingKey, previewKey };
  const currentPreview = previewState?.key === previewKey ? previewState : undefined;
  const resolved = currentPreview?.resolved;
  const launchPreview = currentPreview?.preview ?? (reviewedBound ? prefill?.launchPreview : undefined);
  const previewLocation = launchPreview?.location;
  const launchPreviewError = optionsValid.success ? currentPreview?.error : 'Invalid launch options or incompatible target.';
  const projectBranch = worktrees.find((tree) => tree.path === projectPath)?.branch
    ?? (previewLocation?.kind === 'new-worktree' ? previewLocation.baseBranch : previewLocation?.kind === 'project-root' ? launchPreview?.branch : undefined);
  const inheritedLocation = targetValue === NO_TARGET && previewLocation
    ? previewLocation.kind === 'new-worktree' ? `New worktree from ${previewLocation.baseBranch}`
      : launchPreview?.branch ? `Project · ${launchPreview.branch}` : 'Project checkout'
    : undefined;
  const targetOptions = squadTargetOptions(worktrees, projectBranch, inheritedLocation);
  if (reviewedBound && target?.kind === 'worktree' && !targetOptions.some((option) => option.value === targetValue)) {
    targetOptions.push({ value: targetValue, label: `Worktree · ${target.branch}` });
  }
  const previewReady = currentPreview?.generation === previewGeneration && Boolean(resolved) && !currentPreview?.error;
  useEffect(() => {
    if (previewState?.key === previewKey && previewState.generation === previewGeneration) return;
    setPreviewState((current) => current?.key === previewKey ? current : undefined);
    if (!teamId || !projectId || !optionsValid.success) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const pending = resolveLaunchPreview
        ? resolveLaunchPreview(previewRequest).then((value) => ({ resolved: value }))
        : Promise.resolve().then(() => product.teams.preview(previewRequest)).then((result) => {
          if (!result.ok) throw new Error(result.message);
          return { resolved: result.value.resolvedLaunch, preview: result.value };
        });
      pending.then((value) => {
        if (cancelled) return;
        if (currentPreview?.resolved && previewSnapshot(value) !== previewSnapshot(currentPreview)) {
          setError('Launch preview changed. Review effective settings and location, then Launch again.');
        }
        setPreviewState({ key: previewKey, generation: previewGeneration, ...value });
      }, (error) => {
        if (!cancelled) setPreviewState({ key: previewKey, generation: previewGeneration, error: error instanceof Error ? error.message : 'Launch preview unavailable' });
      });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [resolveLaunchPreview, previewKey, previewGeneration]);
  const voiceBusy = voice.state === 'recording' || voice.state === 'transcribing';

  useEffect(() => {
    setTeamId((current) => defaultAutonomousTeamId(teams, current));
  }, [teams]);

  // The selected Squad's planning default applies, whether picked or auto-selected, until
  // the user picks a planning mode themselves. A reviewed proposal keeps its own mode.
  const planningTouchedRef = useRef(false);
  const selectedTeamPlanning = selectedTeam?.defaultPlanning;
  useEffect(() => {
    if (prefill || planningTouchedRef.current || !selectedTeamPlanning) return;
    setCoordinationMode(planningToCoordinationMode(selectedTeamPlanning));
  }, [prefill, selectedTeamPlanning]);

  useEffect(() => {
    if (pinnedProject) {
      setProjectId(pinnedProject.id);
      return;
    }
    const preferred = selectedTeam?.defaultProjectId;
    if (!projectId && preferred && projects.some((row) => row.id === preferred)) {
      setProjectId(preferred);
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
  }, [loadProjects, pinnedProject, preferredProjectId, projectId, projects, selectedTeam?.defaultProjectId]);

  // A previous project's picked source capabilities are meaningless (and
  // unsafe to submit) once the effective project changes — clear them so a
  // stale capability id from project A never rides along with a job launched
  // against project B.
  useEffect(() => {
    if (prefillSourcesGuardRef.current) {
      if (!project?.id) return;
      prefillSourcesGuardRef.current = false;
      if (project.id === prefill?.projectId) return;
    }
    setJobSources([]);
  }, [project?.id]);

  const goalReady = field.text.trim().length > 0 || field.images.length > 0;
  const goalLength = field.text.trim().length;
  const summaryLength = summary.trim().length;
  const goalView = squadTextLimitView(goalLength, SQUAD_GOAL_MAX_CHARS);
  const summaryView = squadTextLimitView(summaryLength, SQUAD_SUMMARY_MAX_CHARS);
  const textOverMessage = goalView.over
    ? squadGoalTooLongMessage(goalLength)
    : summaryView.over
      ? squadSummaryTooLongMessage(summaryLength)
      : null;
   const mustFix = planHasMustFix(livePlan);
   const canLaunch = Boolean(teamId && project && goalReady && !launching && !textOverMessage && optionsValid.success && previewReady && !mustFix);
  const sendLabel = launching ? 'Launching squad' : mustFix ? 'Fix the plan first' : goalView.over ? 'Goal is too long for a Squad' : summaryView.over ? 'Summary is too long for a Squad' : 'Launch squad';

  const pickSources = async () => {
    if (!project) return;
    setPickingSources(true);
    try {
      const result = await product.executionSources.pick(project.id);
      if (!result.ok) {
        const message = result.message ?? result.code;
        setError(message);
        pushToast(message, 'error');
        return;
      }
      setJobSources((current) => {
        const ids = new Set(current.map(({ id }) => id));
        return [...current, ...result.value.filter(({ id }) => !ids.has(id))];
      });
    } catch (err) {
      const message = `Failed to attach sources: ${err instanceof Error ? err.message : String(err)}`;
      console.error('[TeamComposer] pickSources failed', err);
      setError(message);
      pushToast(message, 'error');
    } finally {
      setPickingSources(false);
    }
  };

  const launch = async () => {
    if (!teamId || !project || launching || launchBusyRef.current) return;
    if (field.typeaheadOpen && field.suggestions.length > 0) return;
    setError(null);
    setRequirementFailure(null);
    setAvailabilityUnknown(null);
    // Over the limit, the limit message is the only one that applies: clear any
    // error from an earlier attempt, then refuse.
    if (textOverMessage) return;
    if (!optionsValid.success || !previewReady) { setError('Invalid launch options or incompatible target.'); return; }
    launchBusyRef.current = true;
    setLaunching(true);
    const revision = field.captureRevision();
    let launchAttempted = false;
    let launchSucceeded = false;
    try {
      const persistImages: typeof persistComposerImages = async (id, images) => {
        if (persistedImagesRef.current?.key === imageKey) return persistedImagesRef.current.paths;
        const paths = await persistComposerImages(id, images);
        if (paths.length !== images.length || paths.some((path) => typeof path !== 'string' || !path.trim())) throw new Error('Image staging returned an invalid attachment path.');
        persistedImagesRef.current = { key: imageKey, paths };
        return paths;
      };
      const serialized = field.serialize();
      let promptText = serialized.text;
      let imagePaths: string[] = [];
      const cachedGoal = stagedGoalRef.current?.key === stagingKey ? stagedGoalRef.current.goal : undefined;
      if (cachedGoal !== undefined) {
        promptText = cachedGoal;
      } else if (project.remote) {
        const staged = await stageRemoteComposerAttachments({
          promptText,
          mentions: serialized.mentions,
          images: field.images,
          projectId: project.id,
          uploadLocalPath: (localPath) => product.fs.uploadToRemote(project.id, localPath, '.'),
          persistImages,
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
        imagePaths = await persistImages(project.id, field.images);
      }
      const goal = cachedGoal ?? assembleCliLaunchPrompt({ text: promptText, imagePaths });
      if (!goal) {
        setError('Describe a goal for the squad');
        return;
      }
      if (goal.length > SQUAD_GOAL_MAX_CHARS) {
        // Attached image paths are appended to the goal, so it can pass the limit after the check above.
        setError(squadGoalTooLongMessage(goal.length));
        return;
      }
      stagedGoalRef.current = { key: stagingKey, goal };
      if (activeInputRef.current.stagingKey !== stagingKey || activeInputRef.current.previewKey !== previewKey || field.captureRevision() !== revision) {
        setError('Composer changed while staging attachments. Refresh the launch preview.');
        return;
      }
      let launchPreview = currentPreview?.preview;
      {
        const finalRequest = { ...previewRequest, goal };
        const refreshed = resolveLaunchPreview
          ? { resolved: await resolveLaunchPreview(finalRequest) }
          : await product.teams.preview(finalRequest).then((result) => {
            if (!result.ok) throw new Error(result.message);
            return { resolved: result.value.resolvedLaunch, preview: result.value };
          });
        if (activeInputRef.current.stagingKey !== stagingKey || activeInputRef.current.previewKey !== previewKey || field.captureRevision() !== revision) {
          setError('Composer changed while staging attachments. Refresh the launch preview.');
          return;
        }
        setStagedGoal({ key: stagingKey, goal });
        setPreviewState({ key: JSON.stringify(finalRequest), generation: previewGeneration, ...refreshed });
        if (previewSnapshot(refreshed) !== previewSnapshot(currentPreview)) {
          setError('Launch preview changed after staging attachments. Review effective settings and location, then Launch again.');
          return;
        }
        launchPreview = 'preview' in refreshed ? refreshed.preview : undefined;
      }
      launchAttempted = true;
      const res = await product.teams.startJob({
        teamId,
        projectId: project.id,
        goal,
        coordinationMode,
        ...(prefill?.projectId === project.id ? { proposalId: prefill.proposalId } : {}),
        ...effectiveOptions,
        ...(!reviewedBound && launchPick ? { launchModePick: launchPick } : {}),
        ...(!reviewedBound && launchPreview && 'previewToken' in launchPreview && typeof launchPreview.previewToken === 'string'
          ? { previewToken: launchPreview.previewToken } : {}),
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(summary.trim() ? { summary: summary.trim() } : {}),
        ...(jobSources.length ? { sourceCapabilityIds: jobSources.map(({ id }) => id) } : {})
      });
      if (!res.ok) {
        // The failed launch consumed the attached files; swap in the re-issued ones so Launch/Retry work.
        let notices: string[] = [];
        if (res.sources) {
          notices = applyRenewedSources(jobSourcesRef.current, res.sources).notices;
          const renewal = res.sources;
          setJobSources((current) => applyRenewedSources(current, renewal).sources);
        }
        if (res.code === 'REQUIREMENT_UNAVAILABLE' && 'requirementFailure' in res) {
          setRequirementFailure(res.requirementFailure);
          for (const notice of notices) pushToast(notice, 'error');
          return;
        }
        if (res.code === 'CAPABILITY_AVAILABILITY_UNKNOWN' && 'availabilityUnknown' in res) {
          setAvailabilityUnknown(res.availabilityUnknown);
          for (const notice of notices) pushToast(notice, 'error');
          return;
        }
        const message = `Squad launch failed: ${res.message ?? res.code}`;
        setError([notices.length ? message.replace(/[.!?]?$/, '.') : message, ...notices].join(' '));
        pushToast(message, 'error');
        for (const notice of notices) pushToast(notice, 'error');
        return;
      }
      launchSucceeded = true;
      field.clearIfRevision(revision);
      setTitle('');
      setSummary('');
      setJobSources([]);
      pushToast('Squad launched. Open Agents board to monitor it.');
      onClose?.();
    } catch (err) {
      const message = `Squad launch failed: ${err instanceof Error ? err.message : String(err)}`;
      setError(message);
      pushToast(message, 'error');
    } finally {
      if (launchAttempted && !launchSucceeded) setPreviewGeneration((generation) => generation + 1);
      launchBusyRef.current = false;
      setLaunching(false);
    }
  };
  const cancelRequirementFailure = () => {
    // Admission rejected before execution claim, authorization, or worker spawn.
    setRequirementFailure(null);
    setAvailabilityUnknown(null);
    onClose?.();
  };
  launchRef.current = () => {
    void launch();
  };

  return (
    <PluginComposerChrome
      scope={{ kind: 'new-thread', projectId: projectId || null }}
      text={field.text}
      setText={field.setText}
      focus={field.focus}
    >
    <div
      className={`thread-command-composer${expanded ? ' is-expanded' : ''}${field.dropOver ? ' is-drop-over' : ''}${launching ? ' is-sending' : ''}`}
      onKeyDown={field.handleChromeKeyDown}
      {...field.dropHandlers}
    >
      <span id="team-command-label" className="thread-command-label">Squad composer</span>
      {requirementFailure ? (
        <section className="team-requirement-failure" role="alert" aria-labelledby="team-requirement-failure-title">
          <h2 id="team-requirement-failure-title">Squad requirements need attention</h2>
          <p>No workers started. Resolve requirements, then launch again.</p>
          {requirementFailure.workUnits.map((unit) => (
            <article key={unit.id} className="team-requirement-failure-unit">
              <h3>{unit.title}</h3>
              {unit.missingSkills.length ? <><h4>Missing Skills</h4><ul>{unit.missingSkills.map((skill) => <li key={skill}>{skill}</li>)}</ul></> : null}
              {unit.missingMcpServers.length ? <><h4>Missing MCP servers</h4><ul>{unit.missingMcpServers.map((server) => <li key={server}>{server}</li>)}</ul></> : null}
              <p>Configure this project or edit this plan to meet requirements. A listed Skill or MCP server may be missing or installed but disabled.</p>
              <p>Choose another project with project selector below, or ask a normal agent: “Complete this work without these Skills or MCP servers.”</p>
            </article>
          ))}
          <div className="team-requirement-failure-actions">
            {project ? <button type="button" className="btn" onClick={() => openProjectSettings(project.id)}>Configure project</button> : null}
            <button type="button" className="btn" onClick={() => { setRequirementFailure(null); field.focus(); }}>Edit plan</button>
            <button type="button" className="btn" onClick={cancelRequirementFailure}>Cancel</button>
          </div>
          <details>
            <summary>Details</summary>
            <dl>
              <dt>Error code</dt><dd><code>REQUIREMENT_UNAVAILABLE</code></dd>
              {requirementFailure.workUnits.map((unit) => <Fragment key={unit.id}><dt>Work unit ID</dt><dd><code>{unit.id}</code></dd></Fragment>)}
            </dl>
          </details>
        </section>
      ) : null}
      {availabilityUnknown ? (
        <section className="team-requirement-failure" role="alert" aria-labelledby="team-availability-unknown-title">
          <h2 id="team-availability-unknown-title">Project capabilities could not be verified</h2>
          <p>No workers started. Retry after connection or capability discovery is available.</p>
          <div className="team-requirement-failure-actions">
            <button type="button" className="btn" disabled={!canLaunch} onClick={() => { void launch(); }}>Retry</button>
            <button type="button" className="btn" onClick={cancelRequirementFailure}>Cancel</button>
          </div>
          <details>
            <summary>Details</summary>
            <dl>
              <dt>Error code</dt><dd><code>CAPABILITY_AVAILABILITY_UNKNOWN</code></dd>
              <dt>Failed sources</dt><dd>{availabilityUnknown.failedSources.map((source) => source === 'skills' ? 'Skills' : 'MCP servers').join(', ')}</dd>
            </dl>
          </details>
        </section>
      ) : null}
      {prefill ? (
        <section className="team-composer-origin-banner" role="note" aria-label="Prepared by a conversation">
          <strong>Prepared by “{prefill.proposerTitle ?? 'a conversation'}”</strong>
          <p>
            {prefill.planStepCount != null ? `Plan checked: ${prefill.planStepCount} ${prefill.planStepCount === 1 ? 'step' : 'steps'}. ` : ''}
            Files are captured when you press Launch, so later edits are not included. When the Squad finishes or needs you, it reports back to that conversation.
          </p>
          {prefill.sources.some((source) => source.attachment) ? (
            <p data-testid="team-composer-attachment-note">{SQUAD_ATTACHMENT_FROZEN_NOTE}</p>
          ) : null}
        </section>
      ) : null}
      {prefill && livePlan ? (
        <PlanReviewDisclosure prefill={livePlan} proposalId={prefill.proposalId} proposerTitle={prefill.proposerTitle}
          planFiles={prefill.sources.filter((source) => !source.attachment).map((source) => source.path ?? source.name)}
          onRechecked={(plan) => setRecheck({ proposalId: prefill.proposalId, plan })}
          onSent={() => {
            pushToast(`Sent to ${prefill.proposerTitle ?? 'the conversation'}. A new Squad launch will appear in your Inbox when it is ready.`);
            onClose?.();
          }} />
      ) : null}
      {prefill ? (
        <p className="team-composer-goal-hint" data-testid="team-composer-goal-hint">
          <strong>Squad goal.</strong> Sent to the Squad when you press Launch. Not a message to {prefill.proposerTitle ?? 'the conversation'}.
        </p>
      ) : null}
      {error ? (
        <p className="thread-command-error" data-testid="team-command-error">{error}</p>
      ) : null}
      {teams.length === 0 ? (
        <p className="thread-command-error" role="status">No squads configured.</p>
      ) : null}
      <CommandComposer
        className="home-agent-command thread-command-card"
        labelledBy="team-command-label"
        aria-busy={launching}
      >
        <ComposerPromptField
          editor={field.editor}
          imageInputProps={field.imageInputProps}
          images={field.images}
          onRemoveImage={field.removeImage}
          expanded={expanded}
          onToggleExpanded={() => setExpanded((current) => !current)}
          expandTestId="team-command-expand"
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
                <div className="thread-command-chip">
                  <Users size={14} aria-hidden="true" />
                  <PopoverPicklist
                    id="team-picker"
                    value={teamId}
                    ariaLabel="Squad"
                    placeholder="Select a squad"
                    searchable={teams.length > 6}
                    options={sortedTeams.map((team) => squadPicklistOption(team, { withDescription: true }))}
                    // The selected Squad's planning default is applied by the effect above, which
                    // keeps a planning mode the user (or a reviewed proposal) already chose.
                    onChange={(value) => { if (!reviewedBound) setTeamId(value); }}
                    disabled={teams.length === 0 || reviewedBound}
                    emptyHint="No squads configured"
                  />
                </div>
                <div className="thread-command-chip">
                  <PopoverPicklist
                    id="team-coordination-mode"
                    value={coordinationMode}
                    ariaLabel="Squad planning"
                    searchable={false}
                    disabled={reviewedBound}
                    options={[
                      { value: 'freeform', label: 'Infer plan from goal' },
                      { value: 'structured', label: 'Plan provided in goal' }
                    ]}
                     onChange={(value) => {
                       if (reviewedBound) return;
                      planningTouchedRef.current = true;
                      setCoordinationMode(value as typeof coordinationMode);
                    }}
                  />
                </div>
                <div className="thread-command-chip" data-testid="team-launch-mode-chip" title={`${SQUAD_TRANSPORT_SOURCE_TEXT[transportView.source]}${transportView.fallbackReason ? ` — ${transportView.fallbackReason}` : ''}`}>
                  <PopoverPicklist
                    id="team-launch-mode"
                    value={squadPinned ? 'default' : launchPickRaw === 'CLI' || launchPickRaw === 'MODERN' ? launchPickRaw : 'default'}
                    ariaLabel="Squad launch mode"
                    searchable={false}
                    disabled={reviewedBound || squadPinned}
                    options={[
                      { value: 'default', label: `${squadPinned ? 'Pinned' : 'Default'}: ${noPickView.label}` },
                      { value: 'CLI', label: SQUAD_TRANSPORT_LABELS.CLI },
                      { value: 'MODERN', label: projectIsRemote ? `${SQUAD_TRANSPORT_LABELS.MODERN} (needs a local Project)` : SQUAD_TRANSPORT_LABELS.MODERN }
                    ]}
                    onChange={(value) => { if (!reviewedBound && !squadPinned) setLaunchPick(value); }}
                  />
                </div>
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
                <span className="composer-control-tooltip" data-tooltip="Attach source files for the squad to work from">
                  <ComposerIconButton
                    onClick={() => void pickSources()}
                    disabled={!project || pickingSources}
                    aria-label="Attach sources"
                  >
                    <FileText size={14} aria-hidden="true" />
                  </ComposerIconButton>
                </span>
                <VoiceMicButton voice={voice} />
                <ComposerIconButton
                    className={`thread-command-send${launching ? ' is-sending' : ''}`}
                    aria-label={sendLabel}
                    title={sendLabel}
                    aria-busy={launching}
                    data-testid="team-command-send"
                    disabled={!canLaunch}
                    onClick={() => void launch()}
                    onMouseDown={(event) => event.preventDefault()}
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
      {textOverMessage ? (
        <p className="team-composer-limit-message" role="status" aria-live="polite" data-testid="team-goal-limit-message">{textOverMessage}</p>
      ) : null}
      {jobSources.length > 0 ? (
        <ul className="launch-attachment-list" aria-label="Attached sources">
          {jobSources.map((source) => (
            <li key={source.id} className="launch-attachment-pill" {...(source.outsideProject ? { title: source.path } : {})}>
              <FileText size={12} aria-hidden="true" />
              <span>{source.outsideProject && source.path ? source.path : source.name}</span>
              {source.outsideProject ? <span className="launch-attachment-outside">outside the Project</span> : null}
              {source.attachment ? <span className="launch-attachment-outside">attached</span> : null}
              <button
                type="button"
                aria-label={`Remove ${source.name}`}
                onClick={() => setJobSources((current) => current.filter(({ id }) => id !== source.id))}
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="thread-command-composer-meta squad-launch-meta">
        <div className="thread-command-composer-meta-start">
          <ComposerProjectPicker
            projects={projects}
            value={projectId}
            onChange={setProjectId}
            disabled={Boolean(pinnedProject) || reviewedBound}
            title={pinnedProject ? 'Project locked to this launcher' : undefined}
          />
          {project && !projectIsRemote && (
            <div className="thread-command-chip squad-launch-checkout">
              <PopoverPicklist
                id="team-target"
                value={targetValue}
                ariaLabel="Squad target"
                searchable={targetOptions.length > 6}
                searchPlaceholder="Search checkouts…"
                options={targetOptions}
                disabled={reviewedBound || launching}
                onChange={setTargetValue}
              />
            </div>
          )}
        </div>
        <div className="thread-command-composer-meta-end">
          {goalView.show && <span className={`team-composer-limit${goalView.over ? ' is-over' : ''}`} data-testid="team-goal-count">{goalView.label}</span>}
          <button type="button" className="launch-advanced-toggle squad-launch-settings-toggle" aria-expanded={launchSettingsOpen} aria-controls={launchSettingsId} onClick={() => setLaunchSettingsOpen((open) => !open)}>
            Launch settings
            {!reviewedBound && overrideCount > 0 && <span className="launch-advanced-badge">{overrideCount}</span>}
            <ChevronDown size={12} aria-hidden="true" />
          </button>
        </div>
      </div>
      {selectedTeam && (launchPick === 'MODERN' && projectIsRemote ? <p className="team-launch-mode-note" role="alert" data-testid="team-launch-mode-note">Modern Squads need a local Project</p> : transportView.fallbackReason ? <p className="team-launch-mode-note" data-testid="team-launch-mode-note">{transportView.fallbackReason}</p> : null)}
      {resolved && (resolved.push.value || resolved.onComplete.value !== 'leave') && (
        <div className="squad-launch-notice" aria-label="Launch policy notices" role="status">
          {resolved.push.value && <span>Push allowed ({resolved.push.source})</span>}
          {resolved.onComplete.value !== 'leave' && <span>{resolved.onComplete.value === 'merge' ? 'Merge' : 'Delete'} on completion ({resolved.onComplete.source})</span>}
        </div>
      )}
      {launchPreviewError && <p className="team-composer-limit-message" role="alert">{launchPreviewError}</p>}
      <div id={launchSettingsId} hidden={!launchSettingsOpen}>
        {launchSettingsOpen && (
          <section className="launch-job-details launch-advanced launch-advanced-card" aria-label="Squad launch settings">
            {reviewedBound && <p role="note">Reviewed launch policies and target are fixed. Prepare a new proposal to change them.</p>}
            {!reviewedBound && <SquadLaunchPolicyFields value={launchOptions} onChange={setLaunchOptions} disabled={launching} composer checkoutOwned={Boolean(target)} />}
            <label className="workflow-arg-field squad-launch-detail-field" htmlFor="team-title">
              <span>Title <span className="launch-optional">Optional</span></span>
              <input id="team-title" type="text" maxLength={256} value={title} placeholder="Defaults from goal" onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="workflow-arg-field squad-launch-detail-field" htmlFor="team-summary">
              <span>
                Summary <span className="launch-optional">Optional</span>
                {summaryView.show && <span className={`team-composer-limit${summaryView.over ? ' is-over' : ''}`} data-testid="team-summary-count">{summaryView.label}</span>}
              </span>
              <textarea id="team-summary" rows={3} maxLength={SQUAD_SUMMARY_MAX_CHARS} value={summary} placeholder="Add context for this squad" onChange={(event) => setSummary(event.target.value)} />
            </label>
            <div className="squad-launch-effective team-launch-settings-status" aria-label="Effective launch settings">
              <h4>Effective settings</h4>
              {previewLocation && <p>Location: {previewLocation.kind === 'new-worktree'
                ? `New worktree from ${previewLocation.baseBranch} · Path assigned at launch`
                : `${launchBranchLabel(launchPreview?.branch)} · ${launchPreview?.path ?? projectPath}`}</p>}
              <div aria-label="Reviewed launch settings">
                {resolved ? <SquadResolvedLaunchDetails resolved={resolved} projectId={projectId || undefined} />
                  : <p>{launchPreviewError ?? 'Resolving launch location and settings…'}</p>}
              </div>
              {!reviewedBound && <PrecedenceStrip settingKey="launch.options" />}
            </div>
          </section>
        )}
      </div>
    </div>
    </PluginComposerChrome>
  );
}
