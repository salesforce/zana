import { handleProductViewsApi } from './product-views.js';
import { createAuthoredPage, getAuthoredPage, listAuthoredPages, startAuthoredPageBuild, PageBuildConflict } from './authored-view-pages.js';
import { handleThreadPeerReviewApi } from './thread-peer-review-api.js';
import { handleThreadSettingsApi } from './thread-settings-api.js';
import { executionLease, handleThreadLiveControl, leaseOwner, localController } from './thread-live-control.js';
import { threadSenderAttribution, withSenderContext } from './thread-sender-source.js';
import { desktopRpcDigest } from './ui-send-proof.js';
import { handlePeerToolsApi } from './peer-tools-api.js';
import { listNativeCapabilities } from "../services/skills/native-capabilities.js";
import { handleHelpVideosApi } from './help-videos-api.js';
import { normalizePortableAttachments } from '../services/projects/portable-attachments.js';
import { withoutSecretValues } from '../plugins/plugin-settings-redaction.js';
import { handlePreviewsApi } from './previews-api.js';
import { handlePluginPacksApi } from './product-plugin-packs.js';
import { handleOnboardingApi } from './product-onboarding.js';
import { PLUGIN_GIT_FAILURE_MESSAGES } from '../plugins/plugin-git-command.js';
import { InstallPolicyError } from '../plugins/install-policy.js';
import { libraryDocumentOperation } from '../services/library/library-documents.js';
import { classifyExpectedRpcError } from '@zana-ai/zcc-contracts/rpc-error';
import { LibraryDocumentRequestSchema, LIBRARY_DOCUMENT_BODY_LIMIT } from '@zana-ai/zcc-contracts/library-documents';
import { recoverFailedTerminalStart } from './terminal-start-recovery.js';
import { registerProductTerminal } from './terminal-retention.js';
import { handleProviderReadinessApi } from './provider-readiness-api.js';
import { handleMachineEnvironmentApi } from './machine-environment-api.js';
import { readProjectImage, ProjectFsError } from './project-fs-via-host.js';
import { attachProjectFolder, projectLocation, projectRelativePath } from './project-locations.js';
import { verifyFileCheckout } from './project-fs-via-host.js';
import { projectGit } from './project-git.js';
import { usesConnect } from '../services/hosts/connect-enrollment.js';
import { handleSharedProductApi } from './shared-product-api.js';
import { handleScopedLinkApi } from '../services/peers/scoped-link-api.js';
import { handlePeerControlApi } from '../services/peers/peer-control-api.js';
import { handlePeerInstallerApi } from '../services/peers/peer-installer-api.js';
import { projectSources } from '@zana-ai/zcc-domain/project';
import { projectConfigCompatibility } from '@zana-ai/zcc-domain/harness-config-compatibility';
import { authorizedRecordPage, relatedRecordThreads } from './record-conversation.js';
import { recordConversationPage, getPrimaryHost, countConversationThreadsForQuit } from '@zana-ai/zcc-db';
import { handleProjectSourcesApi } from './project-sources-api.js';
import { handleMachineProjectApi, validatedProjectPath } from './machine-project-api.js';
import { handleNotificationsApi } from './notifications-api.js';
import { handleDispatchAdmissionApi, handleNativeToolPolicyApi, handleNativeToolPolicyInventoryApi, handlePtyLifecycleEventApi, handlePtySessionInstructionsApi, handlePtySessionToolsApi } from './native-tool-policy-api.js';
import { handleSessionsSelfApi } from './sessions-self-api.js';
import { INTERACTION_PROOF_HEADER } from './interaction-proof.js';
import { resolveProjectHost } from './project-host.js';
import { mutateProjectFile } from './project-file-mutations.js';
import { invalidateHarnessModelCatalog } from '@zana-ai/zcc-host-daemon/harness/registry';
import { productServerHasDesktopCredential } from './cli-agent-ops.js';
import { setProductConfig } from './product-config.js';
import { assertPlanRevision, planImplementationMode, planImplementationPrompt } from '../services/threads/conversation-plan-implementation.js';
import { readPluginHttpBody, PluginHttpBodyTooLarge } from './plugin-http-body.js';
import { handlePeerApi } from './peer-api.js';
import { conversationHistoryAsync } from '../services/threads/conversation-history.js';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, relative, sep, posix, win32 } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { parsePersonaFileContent, pushPersonaWarning, type PersonaLoadWarning } from '@zana-ai/zcc-domain/persona-validation';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  AppConfig,
  CreateTerminalRequest,
  FollowUpStatus,
  LaunchProfileId,
  LibraryScope,
  Persona,
  Project,
  TerminalSession
} from '@zana-ai/zcc-domain/product';
import { browserRequestProblem, headerValue } from './browser-request-guard.js';
import { listJsonFiles, readJsonFile, writeJsonFile } from './disk-json.js';
import { applyTrustedOriginCors, beginSlowJson, readJsonBody, sendBytes, sendJson, beginNdjson } from './json.js';
import {
  TEAM_GOAL_MAX_CHARS,
  TEAM_PLAN_TEXT_MAX_CHARS,
  TEAM_ID_MAX_CHARS,
  TEAM_REPLY_MAX_CHARS,
  TEAM_TITLE_MAX_CHARS,
  type ProductTeamCaller,
  type ProductTeamLaunchInput
} from '@zana-ai/zcc-domain/product';
import type { ProductHttpContext, ProductTerminalRecord } from './product-context.js';
import { ThreadCreateError } from './thread-create.js';
import { pluginPanelThreads, resolvePluginPanelBinding, revealPluginPanelThread } from './plugin-panel-binding.js';
import { withPluginPageContext } from './plugin-page-context.js';
import { terminalOutputSlice } from './terminal-output-buffer.js';
import {
  conversationThreadView,
  conversationThreadViews,
  createConversationFromRequest,
  flattenThreadInput,
  type CreateConversationInput
} from '../services/threads/conversation-create.js';
import {
  archiveConversation,
  cancelConversationPlan,
  flushHeldConversationSends,
  sendHeldConversationMessage,
  wakeConversationQueueAfterEdit,
  forkConversation,
  resumeConversation,
  sendConversationTurn,
  stopConversation,
  unarchiveConversation,
  type ThreadSendMode
} from '../services/threads/conversation-lifecycle.js';
import { compactConversation } from '../services/threads/conversation-compact.js';
import { moveConversationToProject } from '../services/threads/conversation-move.js';
import { moveThreadRequestSchema } from '@zana-ai/zcc-server-contract';
import { stopConversationBackgroundTasks } from '../services/threads/conversation-background-stop.js';
import { closeConversationWithFollowup } from '../services/threads/thread-close-followup.js';
import { previewPathRequestSchema } from '@zana-ai/zcc-server-contract';
import { resolveThreadPreviewPath } from '../services/threads/thread-preview-resolution.js';
import { conversationPromptHistory, pagedConversationPromptHistory } from '../services/threads/conversation-prompt-history.js';
import { conversationNextTurnView } from '../services/threads/conversation-next-turn.js';
import {
  dropDeferredConversationMessage,
  holdDeferredConversationMessageForEdit,
  MAX_QUEUED_EDIT_TEXT_CHARS,
  releaseDeferredConversationMessageEditHold,
  saveDeferredConversationMessageEdit
} from '../services/threads/conversation-deferred-messages.js';
import { archiveAllConversationChildren, conversationChildSummary } from '../services/threads/conversation-child-ops.js';
import { resolveConversationMentions, searchConversationThreadsWithHistory } from '../services/threads/conversation-search.js';
import {
  addUserPlanTask,
  getDurableThreadPlanView,
  updateUserPlanMarkdown,
  updateUserPlanTask
} from '../services/threads/conversation-plan.js';
import {
  conversationOutline,
  conversationTimeline,
  conversationTimelineTurnSummaryDetails
} from '../services/threads/conversation-timeline.js';
import { listQueuedMessages, createQueuedMessage, updateQueuedMessage, deleteQueuedMessage, reorderQueuedMessage } from '../services/threads/queued-messages.js';
import { readLastThreadExecution } from '../services/threads/thread-last-execution.js';
import { markThreadRead } from '../services/threads/thread-reads.js';
import { readThreadHostFile } from '../services/threads/thread-host-file.js';
import { readThreadMarkdown, writeThreadMarkdown } from './thread-markdown.js';
import { sendFilePreviewDownload, sendVideoPreview } from './video-preview.js';
import { sendHtmlPreview } from './html-preview.js';
import { listThreadStorageFiles, readThreadStorageFile } from '../services/threads/thread-storage.js';
import { getConversationThreadTabs, updateConversationThreadTabs } from '../services/threads/thread-tabs.js';
import {
  readConversationPluginMetadata,
  updateConversationPluginMetadata
} from '../services/threads/conversation-plugin-metadata.js';
import { openThreadFilePreview, previewFileDepsFromContext } from '../services/threads/preview-file.js';
import { isSqliteBusy, retrySqliteTransaction } from '@zana-ai/zcc-db';
import { openThreadTerminal, openThreadTerminalDepsFromContext } from '../services/threads/open-thread-terminal.js';
import { createMenubarThreadSource, MENUBAR_THREAD_LIMIT } from '../services/threads/menubar-thread-source.js';
import { listThreadProviders, bridgeLaunchForProvider, getThreadProvider, waitForPluginStartup } from '../services/threads/thread-provider-catalog.js';
import { resolveHarnessWorkspacePath } from '../services/threads/remote-tool-proxy.js';
import { toRemoteStartPathHost } from '../services/hosts/host-public.js';
import {
  buildThreadExecutionOptions,
  classifyModelListError,
  modelListErrorDetail,
  overlayCustomModels,
  type ThreadModelLoadErrorCode
} from '../services/threads/thread-execution-options.js';
import { archiveThread, destroyEnvironment, scheduleEnvironmentRetire } from '../services/environments/environment-cleanup.js';
import { clearConversationGoal, renameConversationOnHost } from '../services/threads/thread-host-commands.js';
import { editConversationMessage } from '../services/threads/conversation-edit-message.js';
import {
  environmentDiff,
  environmentDiffFiles,
  environmentDiffPatch,
  environmentPullRequest,
  environmentStatus,
  listProjectEnvironments,
  runEnvironmentAction
} from '../services/environments/environment-actions.js';
import {
  killWorkspaceProcesses,
  listWorkspaceProcesses
} from '../services/environments/workspace-processes.js';
import { spawnEnvironmentChoiceSchema } from '@zana-ai/zcc-domain';
import { provisionProjectEnvironment } from '../services/threads/spawn-environment-provision.js';
import { isZccManagedWorkspacePath } from '../services/threads/worktree-paths.js';
import { VALID_PROFILES } from '@zana-ai/zcc-domain/launch-provider';
import { jsonValueSchema, pendingInteractionResolutionSchema, reasoningLevelSchema, validatePluginMetadata, type ReasoningLevel } from '@zana-ai/zcc-domain/thread-runtime';
import { systemInstallCliSkillsRequestSchema, threadOpenRequestSchema, editMessageRequestSchema, hostFileWriteRequestSchema, hostMkdirRequestSchema, hostMovePathRequestSchema, hostRemovePathRequestSchema, hostFileReadRequestSchema, hostFileListRequestSchema, hostPathListRequestSchema, threadPluginMetadataQuerySchema, updateThreadPluginMetadataRequestSchema, stopBackgroundTasksRequestSchema, threadConversationOutlineQuerySchema, THREAD_CONVERSATION_SEARCH_QUERY_MAX } from '@zana-ai/zcc-server-contract';
import { normalizeRepoUrl } from '../services/projects/git-clone.js';
import { harnessAgentDescriptors, harnessDescriptors, harnessEffectiveDefault, harnessVerify, harnessVerifyBundle } from './harness-via-rpc.js';
import { mergeHealthIntoExtraInstalled, probeInstalledProviderHealth } from '../services/threads/provider-health-probe.js';
import { isSafeRelPath, listLibraryDocs, listQuickPrompts, readLibraryDoc } from './library-via-host.js';
import { readSharedWorkspace, WorkspaceReadError } from './shared-workspace.js';
import { listProjectDir, listProjectPaths, readProjectFile, parseProjectFileScope } from './project-fs-via-host.js';
import { listHostFiles, listHostPaths, mkdirHostPath, moveHostPath, readHostFile, removeHostPath, writeHostFile } from './files-via-host.js';
import { getConversationThread, getEnvironment, getHost, getConversationThreadEventAfter, listConversationThreadEventsWindow, ConversationHistoryReadLimitError, listConversationThreadsByProject, listExecutionHosts, listVisibleConversationThreads, nextConversationEventSequence, pinConversationThread, reorderPinnedConversationThread, unpinConversationThread, updateConversationThreadTitle } from '@zana-ai/zcc-db';
import { handleHostsApi } from './hosts-api.js';
import { handlePeerConnectionsApi } from './peer-connections-api.js';
import { handlePeerUsesApi } from './peer-uses-api.js';
import { handleDesktopBrowsersApi } from './desktop-browsers-api.js';
import { handleCliAgentsApi } from './cli-agents-api.js';
import { isThreadLiveInProject } from '../services/agents/thread-liveness.js';
import { toPublicMarketplaceCatalog } from '../plugins/marketplace-store.js';
import { presentAppConfig } from './public-app-url.js';
import { AmbiguousHostError, HostUnavailableError } from './host-hub.js';
import { parseMultipartVoiceForm, readVoiceBody } from './multipart-voice.js';
import { PROMPT_ATTACHMENT_MAX_BYTES } from '@zana-ai/zcc-domain/thread-runtime';
import {
  ProjectAttachmentError,
  readAttachment,
  storeAttachment
} from '../services/projects/attachments.js';
import {
  transcribeVoiceOnHost,
  VoiceTranscriptionError,
  voiceTranscriptionStatus
} from '../services/threads/voice-transcription.js';
import { cliSkillsStatus, installCliSkills } from '../services/skills/cli-skills.js';
import { toPluginAppSnapshot } from '../plugins/plugin-service.js';
import { enabledPluginSkillCatalog, pluginSkillCommandRows } from './plugin-skill-commands.js';

const VALID_FOLLOW_UP_STATUS: FollowUpStatus[] = ['open', 'resolved', 'dismissed'];

function parseReasoningLevel(value: unknown): ReasoningLevel | undefined {
  const parsed = reasoningLevelSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function isContained(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
}

function pluginSnapshot(plugins: ProductHttpContext['plugins']) {
  if (!plugins || typeof plugins.snapshot !== 'function') return [];
  return plugins.snapshot();
}

async function handlePluginAppEnabled(
  response: ServerResponse,
  ctx: ProductHttpContext,
  id: string,
  enabled: boolean
): Promise<void> {
  if (!ctx.plugins) {
    sendJson(response, 503, { error: 'plugin host is unavailable' });
    return;
  }
  try {
    if (enabled) await ctx.plugins.enable(id);
    else await ctx.plugins.disable(id);
    sendJson(response, 200, { ok: true as const, value: true as const });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const notFound = /not installed/i.test(message);
    sendJson(response, notFound ? 404 : 400, { error: message });
  }
}

function parseStringIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

function pluginAppErrorStatus(message: string): number {
  if (/not installed|not running|unknown rpc/i.test(message)) return 404;
  return 400;
}

function marketplaceError(error: unknown): { status: number; error: string } {
  const message = error instanceof Error ? error.message : '';
  // Install-policy refusals (issue #1053) are fixed server-authored copy, safe to show verbatim.
  if (error instanceof InstallPolicyError) return { status: 403, error: message };
  if (Object.values(PLUGIN_GIT_FAILURE_MESSAGES).some(safe => message === safe)) {
    return { status: 400, error: message };
  }
  if (/^invalid marketplace (URL|source|git source)/i.test(message)) {
    return { status: 400, error: 'invalid marketplace source' };
  }
  if (message === 'marketplace source has an empty path') {
    return { status: 400, error: message };
  }
  if (/^marketplace directory does not exist:/i.test(message)) {
    return { status: 400, error: 'marketplace directory does not exist' };
  }
  if (/^marketplace\.json not found in /i.test(message)) {
    return { status: 400, error: 'marketplace manifest not found' };
  }
  if (/^marketplace manifest exceeds \d+ bytes$/i.test(message)) {
    return { status: 400, error: 'marketplace manifest exceeds size limit' };
  }
  if (/^git clone timed out after \d+ms$/i.test(message) || message === 'Plugin source command timed out') {
    return { status: 400, error: 'git clone timed out' };
  }
  if (/^git clone (failed|could not start|output exceeded)/i.test(message)) {
    return { status: 400, error: 'git clone failed' };
  }
  if (/^marketplace fetch failed: \d+$/i.test(message)) {
    return { status: 400, error: 'marketplace fetch failed' };
  }
  if (message === 'marketplace source could not be materialized') {
    return { status: 400, error: message };
  }
  return { status: 400, error: 'marketplace operation failed; check source and try again' };
}

async function handlePluginAppRpc(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: ProductHttpContext,
  id: string
): Promise<void> {
  if (!ctx.plugins) {
    sendJson(response, 503, { error: 'plugin host is unavailable' });
    return;
  }
  // Bounded room for plugin binary data encoded in JSON (including base64 overhead).
  const body = (await readJsonBody(request, 3 * 1024 * 1024)) as { method?: unknown; args?: unknown };
  if (typeof body.method !== 'string' || body.method.trim().length === 0) {
    sendJson(response, 400, { error: 'method required' });
    return;
  }
  if (body.method.startsWith('desktop.') && !ctx.verifyUiSend(
    headerValue(request.headers, 'x-zcc-desktop-rpc'), id, desktopRpcDigest(body.method, body.args), 'plugin-desktop'
  )) {
    sendJson(response, 403, { error: 'Open the Zana desktop app to manage these settings.' });
    return;
  }
  try {
    sendJson(response, 200, { value: await ctx.plugins.callRpc(id, body.method, body.args) });
  } catch (error) {
    // Expected domain errors map to their own 4xx and carry `code`; the rest keep the legacy mapping.
    const expected = classifyExpectedRpcError(error);
    if (expected) {
      sendJson(response, expected.status, { error: expected.message, code: expected.code });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    sendJson(response, pluginAppErrorStatus(message), { error: message });
  }
}

async function handlePluginAppSettingsGet(
  response: ServerResponse,
  ctx: ProductHttpContext,
  id: string,
  options: { omitSecrets: boolean }
): Promise<void> {
  if (!ctx.plugins) {
    sendJson(response, 503, { error: 'plugin host is unavailable' });
    return;
  }
  const snapshot = ctx.plugins.getSettings(id);
  sendJson(response, 200, options.omitSecrets ? withoutSecretValues(snapshot) : snapshot);
}

async function handlePluginAppSettingsSet(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: ProductHttpContext,
  id: string
): Promise<void> {
  if (!ctx.plugins) {
    sendJson(response, 503, { error: 'plugin host is unavailable' });
    return;
  }
  const body = (await readJsonBody(request)) as { values?: unknown };
  if (!body.values || typeof body.values !== 'object' || Array.isArray(body.values)) {
    sendJson(response, 400, { error: 'values required' });
    return;
  }
  const values: Record<string, string | number | boolean | undefined> = {};
  for (const [key, value] of Object.entries(body.values as Record<string, unknown>)) {
    if (value === null || value === undefined) values[key] = undefined;
    else if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) values[key] = value;
    else {
      sendJson(response, 400, { error: `invalid setting ${key}` });
      return;
    }
  }
  try {
    await ctx.plugins.setSettings(id, values);
    sendJson(response, 200, ctx.plugins.getSettings(id));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendJson(response, pluginAppErrorStatus(message), { error: message });
  }
}

function confineCwd(
  ctx: ProductHttpContext,
  projectPath: string,
  cwd: string | undefined
): string | null {
  const root = realpathSync(projectPath);
  if (!cwd) return root;
  let resolved: string;
  try {
    resolved = realpathSync(cwd);
  } catch {
    return null;
  }
  if (isContained(root, resolved)) return resolved;
  try {
    return isZccManagedWorkspacePath({ dataDir: realpathSync(ctx.dataDir), path: resolved }) ? resolved : null;
  } catch {
    return null;
  }
}

type DiscoveryScopeResult =
  | { ok: true; hostId?: string; cwd?: string }
  | { ok: false; status: number; code: string; message: string };

async function resolveExecutionOptionsScope(args: {
  ctx: ProductHttpContext;
  projectId?: string;
  requestedHostId?: string;
}): Promise<DiscoveryScopeResult> {
  const { ctx, projectId, requestedHostId } = args;
  const project: Project | undefined = projectId
    ? ctx.toProjects().find((row) => row.id === projectId)
    : undefined;
  if (projectId && !project) {
    return { ok: false, status: 404, code: 'unknown-project', message: 'project is not registered' };
  }
  if (!project) return { ok: true, hostId: requestedHostId };
  if (!project.remote) {
    const primary = getPrimaryHost(ctx.db);
    const hostId = requestedHostId ?? project.hostId ?? primary?.id;
    const source = projectSources(project, primary?.id).find(row => row.hostId === hostId);
    // Model discovery never requires a checkout: without one, discover in the
    // machine's home and never forward another machine's project path.
    if (!source) {
      return { ok: true, hostId, cwd: hostId ? getHost(ctx.db, hostId)?.homeDir ?? undefined : undefined };
    }
    if (!source.id.startsWith('original:')) {
      try { await ctx.verifyCheckout(project.id, source.hostId, source.id); }
      catch { return { ok: false, status: 409, code: 'checkout-unavailable', message: 'Verify this checkout in Project settings.' }; }
    }
    const cwd = hostId === primary?.id ? confineCwd(ctx, source.path, undefined) : source.path;
    if (!cwd) return { ok: false, status: 409, code: 'path-unavailable', message: 'Project checkout is unavailable' };
    return { ok: true, hostId, cwd };
  }

  if (!project.hostId) {
    return { ok: false, status: 409, code: 'host-unavailable', message: 'remote project has no bound host' };
  }
  try {
    const hostId = ctx.hostHub.resolveHostId(project.hostId);
    ctx.hostHub.ensureHostSessionReady(hostId);
    const cwd = await resolveHarnessWorkspacePath({
      project,
      remoteToolProxy: false,
      remoteDefaultPath: ctx.config.getConfig().remoteDefaultPath,
      hosts: listExecutionHosts(ctx.db).map(toRemoteStartPathHost),
      probeHostHome: async () => {
        const listing = await ctx.hostHub.callHostOnlineRpc<{ directory: string }>({
          hostId,
          command: { type: 'host.browse_directory' }
        });
        return listing.directory;
      }
    });
    return { ok: true, hostId: project.hostId, cwd };
  } catch (error) {
    if (error instanceof HostUnavailableError) {
      return { ok: false, status: 503, code: error.code, message: error.message };
    }
    return { ok: false, status: 409, code: 'path-unavailable', message: 'remote project path is unavailable' };
  }
}

function resolveCloneRoot(ctx: ProductHttpContext): string {
  const configured = ctx.config.getConfig().cloneRoot?.trim();
  if (configured && isAbsolute(configured)) return configured;
  return join(homedir(), 'zcc-workspace');
}

function routeParams(pathname: string, pattern: string): Record<string, string> | null {
  const pathParts = pathname.split('/').filter(Boolean);
  const patternParts = pattern.split('/').filter(Boolean);
  if (pathParts.length !== patternParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patternParts.length; i++) {
    const part = patternParts[i]!;
    if (part.startsWith(':')) {
      params[part.slice(1)] = decodeURIComponent(pathParts[i]!);
    } else if (part !== pathParts[i]) {
      return null;
    }
  }
  return params;
}

function publicTerminal(record: ProductTerminalRecord): TerminalSession {
  const { outputText: _outputText, outputTruncated: _outputTruncated, ...session } = record;
  return session;
}

const TERMINAL_LAUNCH_MAX = 10_000;
// A JSON string can spend up to six bytes on one UTF-16 unit (`\u001f`), so the
// body cap leaves room for the longest text the edit itself accepts.
const QUEUED_EDIT_BODY_LIMIT = MAX_QUEUED_EDIT_TEXT_CHARS * 6 + 4096;

function launchStringFromBody(body: { command?: unknown; prompt?: unknown }): string | undefined {
  const raw = typeof body.command === 'string'
    ? body.command
    : typeof body.prompt === 'string'
      ? body.prompt
      : undefined;
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, TERMINAL_LAUNCH_MAX);
}

function requireTerminalSession(
  ctx: ProductHttpContext,
  sessionId: string
): ProductTerminalRecord | null {
  return ctx.terminalSessions.get(sessionId) ?? null;
}

/**
 * Loopback product HTTP API. Origin-guarded for browsers; unauthenticated for
 * callers that send no Origin (CLI). Host-daemon tokens never appear here.
 */
export async function handleProductHttp(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: ProductHttpContext
): Promise<boolean> {
  if (await handlePeerControlApi(request, response, ctx)) return true;
  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (!requestUrl.pathname.startsWith('/api/')) return false;

  const method = (request.method ?? 'GET').toUpperCase();
  const path = requestUrl.pathname;
  const isVoiceTranscription = path === '/api/v1/system/voice-transcription' && method === 'POST';
  const isProjectAttachmentUpload = Boolean(routeParams(path, '/api/v1/projects/:id/attachments')) && method === 'POST';
  const isPluginHttp = /^\/api\/v1\/plugins\/[^/]+\/http\//u.test(path);
  const problem = browserRequestProblem(
    {
      req: {
        url: requestUrl.href,
        method: request.method ?? 'GET',
        header: (name) => headerValue(request.headers, name)
      }
    },
    { config: ctx.origins },
    { requireJsonForMutation: request.method !== 'OPTIONS' && !isVoiceTranscription && !isProjectAttachmentUpload && !isPluginHttp }
  );
  if (problem) {
    sendJson(response, problem.status, { error: problem.error });
    return true;
  }

  const origin = headerValue(request.headers, 'origin');
  if (origin) applyTrustedOriginCors(response, origin);

  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      Allow: 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
      'Cache-Control': 'no-store',
      ...(origin
        ? {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Headers': 'content-type, x-zcc-app-surface',
            'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
            Vary: 'Origin'
          }
        : {})
    }).end();
    return true;
  }

  try {
    if (await handleProviderReadinessApi(request, response, ctx, requestUrl)) return true;
    if (await handleMachineEnvironmentApi(request, response, ctx, requestUrl)) return true;
    if (await handleOnboardingApi(response, path, method, ctx.onboardingGitAuth)) return true;
    if (await handleHelpVideosApi(request, response, ctx.helpVideos, path, method)) return true;
    if (await handlePreviewsApi(request, response, ctx, path, method)) return true;
    if (await handlePluginPacksApi(request, response, ctx.plugins?.pluginPacks, path, method)) return true;
    if (await handleScopedLinkApi(request, response, ctx, path, method)) return true;
    if (await handlePeerInstallerApi(request, response, ctx, path, method)) return true;
    if (await handlePeerApi(request, response, ctx, path, method)) return true;
    if (path === '/api/v1/file-preview/video' && (method === 'GET' || method === 'HEAD')) {
      try {
        await sendVideoPreview(request, response, ctx, requestUrl.searchParams);
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }
    if (path === '/api/v1/file-preview/download' && (method === 'GET' || method === 'HEAD')) {
      try {
        await sendFilePreviewDownload(request, response, ctx, requestUrl.searchParams);
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }
    if (path === '/api/v1/file-preview/html' && (method === 'GET' || method === 'HEAD')) {
      try {
        await sendHtmlPreview(request, response, ctx, requestUrl.searchParams);
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }
    if (path === '/api/v1/system/instance' && method === 'GET') {
      sendJson(response, 200, { instanceId: ctx.productInstanceId, sharedProductServices: productServerHasDesktopCredential(), projectSources: true, connectMachines: usesConnect(ctx) });
      return true;
    }
    if (path === '/api/v1/health' && (method === 'GET' || method === 'HEAD')) {
      sendJson(response, 200, { ok: true });
      return true;
    }

    if (await handlePeerConnectionsApi(request, response, ctx, path, method)) {
      return true;
    }

    if (await handlePeerUsesApi(request, response, ctx, path, method)) {
      return true;
    }

    if (await handleHostsApi(request, response, ctx, path, method, requestUrl)) {
      return true;
    }

    if (await handleDesktopBrowsersApi(request, response, ctx, path, method)) {
      return true;
    }

    if (await handleCliAgentsApi(request, response, ctx, path, method, requestUrl)) {
      return true;
    }

    if (await handleSharedProductApi(request, response, ctx, path, method)) return true;
    if (await handleProjectSourcesApi(request, response, ctx, path, method)) return true;
    if (await handleMachineProjectApi(request, response, ctx, path, method)) return true;
    if (await handleNotificationsApi(request, response, ctx, path, method, requestUrl)) return true;
    if (await handleNativeToolPolicyApi(request, response, ctx, path, method)) return true;
    if (await handleNativeToolPolicyInventoryApi(request, response, ctx, path, method)) return true;
    if (await handleDispatchAdmissionApi(request, response, ctx, path, method)) return true;
    if (await handlePtyLifecycleEventApi(request, response, ctx, path, method)) return true;
    if (await handlePtySessionInstructionsApi(request, response, ctx, path, method)) return true;
    if (await handlePtySessionToolsApi(request, response, ctx, path, method)) return true;
    if (await handleSessionsSelfApi(request, response, ctx, path, method)) return true;
    if (await handlePeerToolsApi(request, response, ctx, path, method)) return true;
    if (await handleThreadPeerReviewApi(request, response, ctx, path, method)) return true;
    if (await handleThreadSettingsApi(request, response, ctx, path, method)) return true;
    if (await handleThreadLiveControl(request, response, ctx, path, method)) return true;
    if (await handleProductViewsApi(request, response, ctx, path, method)) return true;

    if (path === '/api/v1/projects' && method === 'GET') {
      sendJson(response, 200, { projects: ctx.toProjects() });
      return true;
    }

    if (path === '/api/v1/projects' && method === 'POST') {
      const body = (await readJsonBody(request)) as { path?: unknown; hostId?: unknown; registrationMode?: unknown } | null;
      if (!body || typeof body.path !== 'string' || body.path.length === 0 || body.path.length > 4096 || /[\x00-\x1f]/.test(body.path)) {
        sendJson(response, 400, { error: 'path is required' });
        return true;
      }
      if (body.hostId !== undefined && (typeof body.hostId !== 'string' || !body.hostId)) {
        sendJson(response, 400, { error: 'Choose a registered machine' }); return true;
      }
      const hostId = typeof body.hostId === 'string' && body.hostId.length > 0 ? body.hostId : undefined;
      let projectPath = body.path;
      if (body.registrationMode !== undefined) {
        if (body.registrationMode !== 'confined' || hostId || !isAbsolute(projectPath)) {
          sendJson(response, 400, { code: 'INVALID', message: 'confined registration requires an absolute local directory path' });
          return true;
        }
        // Operator registration must not elevate an agent into a cross-project mutation.
        if (request.headers['x-zcc-caller-session-id'] !== undefined || request.headers['x-zcc-caller-credential'] !== undefined) {
          sendJson(response, 403, { code: 'FORBIDDEN_AGENT', message: 'Agent callers cannot auto-register projects; use a registered project id' });
          return true;
        }
        try {
          projectPath = realpathSync(projectPath);
          if (!statSync(projectPath).isDirectory()) throw new Error('not a directory');
        } catch {
          sendJson(response, 400, { code: 'INVALID', message: 'project path must be an existing directory' });
          return true;
        }
        const allowed = [homedir(), resolveCloneRoot(ctx)].some(base => {
          try {
            const rel = relative(realpathSync(base), projectPath);
            return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
          } catch { return false; }
        });
        if (!allowed) {
          sendJson(response, 403, { code: 'PROJECT_PATH_UNCONFINED', message: 'project path is outside HOME and cloneRoot' });
          return true;
        }
      }
      if (hostId) {
        try { projectPath = await validatedProjectPath(ctx, body.path, hostId); }
        catch (error) { sendHostFailure(response, error); return true; }
      }
      const project = await ctx.projects.add(projectPath, hostId ? { hostId } : undefined);
      void ctx.remoteProjectReconciler?.request();
      ctx.hub.emit('projects:changed', ctx.toProjects());
      sendJson(response, 200, { project });
      return true;
    }

    if (path === '/api/v1/projects/reorder' && method === 'POST') {
      const body = (await readJsonBody(request)) as { orderedIds?: unknown };
      const orderedIds = Array.isArray(body.orderedIds)
        ? body.orderedIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : [];
      if (orderedIds.length === 0) {
        sendJson(response, 400, { error: 'orderedIds is required' });
        return true;
      }
      const projects = await ctx.projects.reorder(orderedIds);
      ctx.hub.emit('projects:changed', ctx.toProjects());
      sendJson(response, 200, { projects });
      return true;
    }

    const projectTouch = routeParams(path, '/api/v1/projects/:id/touch');
    if (projectTouch && method === 'POST') {
      const project = await ctx.projects.touch(projectTouch.id);
      if (!project) {
        sendJson(response, 404, { error: 'project not found' });
        return true;
      }
      ctx.hub.emit('projects:changed', ctx.toProjects());
      sendJson(response, 200, { project });
      return true;
    }

    const projectOne = routeParams(path, '/api/v1/projects/:id');
    if (projectOne && method === 'PATCH') {
      const patch = (await readJsonBody(request)) as { name?: string; color?: string; icon?: Project['icon']; category?: string; remotePath?: string; defaultThreadProviderId?: string | null };
      const project = await ctx.projects.update(projectOne.id, patch);
      if (!project) {
        sendJson(response, 404, { error: 'project not found' });
        return true;
      }
      void ctx.remoteProjectReconciler?.request();
      ctx.hub.emit('projects:changed', ctx.toProjects());
      sendJson(response, 200, { project });
      return true;
    }

    if (path === '/api/v1/config' && method === 'GET') {
      sendJson(response, 200, { config: presentAppConfig(projectConfigCompatibility(ctx.config.getConfig())) });
      return true;
    }

    if (path === '/api/v1/config' && (method === 'PATCH' || method === 'POST')) {
      const patch = (await readJsonBody(request)) as Partial<AppConfig>;
      const previousSafeMode = ctx.config.getConfig().pluginSafeMode === true;
      const previousDevelopmentMode = ctx.config.getConfig().pluginDevelopmentEnabled;
      const previousLegacyEnv = ctx.config.getConfig().pluginLegacyEnv === true;
      const config = presentAppConfig(await setProductConfig(ctx, patch));
      if (previousSafeMode !== (config.pluginSafeMode === true)) await ctx.plugins?.refreshSafeMode();
      if (previousDevelopmentMode !== config.pluginDevelopmentEnabled) await ctx.plugins?.refreshDevelopmentMode();
      if (previousLegacyEnv !== (config.pluginLegacyEnv === true)) await ctx.plugins?.refreshLegacyEnv();
      ctx.hub.emit('config:changed', config);
      try {
        await ctx.plugins?.syncInjectedSkillRoots?.();
      } catch {
        /* best-effort — next plugin sync will rewrite roots */
      }
      sendJson(response, 200, { config });
      return true;
    }

    if (path === '/api/v1/inbox' && method === 'GET') {
      const projectId = requestUrl.searchParams.get('projectId') ?? undefined;
      const limitRaw = requestUrl.searchParams.get('limit');
      const before = requestUrl.searchParams.get('before') ?? undefined;
      const limit = limitRaw ? Number(limitRaw) : 100;
      const result = await ctx.inbox.read({
        projectId,
        before: before ?? undefined,
        limit: Number.isFinite(limit) ? limit : 100
      });
      sendJson(response, 200, result);
      return true;
    }

    if (path === '/api/v1/inbox' && method === 'DELETE') {
      const body = (await readJsonBody(request)) as { ids?: unknown };
      const ids = parseStringIds(body.ids);
      const removed = await ctx.inbox.deleteMany(ids);
      sendJson(response, 200, { removed });
      return true;
    }

    if (path === '/api/v1/inbox/read-state' && method === 'GET') {
      sendJson(response, 200, await ctx.inboxRead.getReadState());
      return true;
    }

    if (path === '/api/v1/inbox/read-state' && method === 'POST') {
      const body = (await readJsonBody(request)) as { ids?: unknown };
      sendJson(response, 200, await ctx.inboxRead.markAllRead(parseStringIds(body.ids)));
      return true;
    }

    if (path === '/api/v1/inbox/read-state' && method === 'DELETE') {
      const body = (await readJsonBody(request)) as { ids?: unknown };
      sendJson(response, 200, await ctx.inboxRead.pruneRead(parseStringIds(body.ids)));
      return true;
    }

    if (path === '/api/v1/inbox/read-state/migrate' && method === 'POST') {
      const body = (await readJsonBody(request)) as { ids?: unknown };
      sendJson(response, 200, await ctx.inboxRead.migrateCurrentOriginReadIds(parseStringIds(body.ids)));
      return true;
    }

    const inboxReadOne = routeParams(path, '/api/v1/inbox/read-state/:id');
    if (inboxReadOne && method === 'PUT') {
      sendJson(response, 200, await ctx.inboxRead.markRead(inboxReadOne.id));
      return true;
    }
    if (inboxReadOne && method === 'DELETE') {
      sendJson(response, 200, await ctx.inboxRead.markUnread(inboxReadOne.id));
      return true;
    }

    const inboxOne = routeParams(path, '/api/v1/inbox/:id');
    if (inboxOne && method === 'DELETE') {
      const ok = await ctx.inbox.delete(inboxOne.id);
      sendJson(response, ok ? 200 : 404, { ok });
      return true;
    }

    if (path === '/api/v1/suggestions' && method === 'GET') {
      const projectId = requestUrl.searchParams.get('projectId') ?? undefined;
      const result = await ctx.suggestions.read({ projectId, limit: 200 });
      sendJson(response, 200, result);
      return true;
    }

    const suggestionOne = routeParams(path, '/api/v1/suggestions/:id');
    if (suggestionOne && method === 'DELETE') {
      const ok = await ctx.suggestions.delete(suggestionOne.id);
      sendJson(response, ok ? 200 : 404, { ok });
      return true;
    }

    if (path === '/api/v1/follow-ups' && method === 'GET') {
      const records = [
        ...listJsonFiles(join(ctx.dataDir, 'followups')),
        ...ctx.toProjects().flatMap((project) => listJsonFiles(join(project.path, '.zcc', 'followups')))
      ];
      sendJson(response, 200, { followups: records });
      return true;
    }

    const followUpOne = routeParams(path, '/api/v1/follow-ups/:id');
    if (followUpOne && (method === 'PATCH' || method === 'POST')) {
      const body = (await readJsonBody(request)) as {
        status?: unknown;
        resolution?: unknown;
        spawnedAt?: unknown;
      };
      const dirs = [
        join(ctx.dataDir, 'followups'),
        ...ctx.toProjects().map((project) => join(project.path, '.zcc', 'followups'))
      ];
      let record: Record<string, unknown> | null = null;
      let dir: string | null = null;
      for (const candidate of dirs) {
        record = readJsonFile(candidate, followUpOne.id);
        if (record) {
          dir = candidate;
          break;
        }
      }
      if (!record || !dir) {
        sendJson(response, 404, { error: 'follow-up not found' });
        return true;
      }
      if (typeof body.status === 'string') {
        if (!VALID_FOLLOW_UP_STATUS.includes(body.status as FollowUpStatus)) {
          sendJson(response, 400, { error: 'invalid status' });
          return true;
        }
        record.status = body.status;
        record.updatedAt = new Date().toISOString();
        if (body.status === 'resolved' || body.status === 'dismissed') {
          record.resolvedAt = new Date().toISOString();
        }
      }
      if (typeof body.resolution === 'string') record.resolution = body.resolution;
      if (typeof body.spawnedAt === 'string') record.spawnedAt = body.spawnedAt;
      writeJsonFile(dir, followUpOne.id, record);
      const followups = [
        ...listJsonFiles(join(ctx.dataDir, 'followups')),
        ...ctx.toProjects().flatMap((project) => listJsonFiles(join(project.path, '.zcc', 'followups')))
      ];
      ctx.hub.emit('followups:changed', followups);
      sendJson(response, 200, { followUp: record });
      return true;
    }

    if (path === '/api/v1/saved' && method === 'GET') {
      sendJson(response, 200, { records: await ctx.saved.list() });
      return true;
    }

    if (path === '/api/v1/saved' && method === 'POST') {
      const input = (await readJsonBody(request)) as Parameters<ProductHttpContext['saved']['save']>[0];
      const record = await ctx.saved.save(input);
      sendJson(response, 200, { record });
      return true;
    }

    const savedOne = routeParams(path, '/api/v1/saved/:id');
    if (savedOne && method === 'DELETE') {
      const ok = await ctx.saved.delete(savedOne.id);
      sendJson(response, ok ? 200 : 404, { ok });
      return true;
    }

    if (path === '/api/v1/goals' && method === 'GET') {
      const records = [
        ...listJsonFiles(join(ctx.dataDir, 'goals')),
        ...ctx.toProjects().flatMap((project) => listJsonFiles(join(project.path, '.zcc', 'goals')))
      ];
      sendJson(response, 200, { goals: records });
      return true;
    }

    if (path === '/api/v1/scheduler' && method === 'GET') {
      const records = [
        ...listJsonFiles(join(ctx.dataDir, 'schedules')),
        ...ctx.toProjects().flatMap((project) => listJsonFiles(join(project.path, '.zcc', 'schedules')))
      ];
      sendJson(response, 200, { tasks: records });
      return true;
    }

    if (path === '/api/v1/personas' && method === 'GET') {
      sendJson(response, 200, await readPersonaDiagnostics(ctx.dataDir, ctx.toProjects().map((project) => project.path)));
      return true;
    }

    if (path === '/api/v1/teams' && method === 'GET') {
      sendJson(response, 200, { teams: listJsonFiles(join(ctx.dataDir, 'teams')) });
      return true;
    }

    if ((path === '/api/v1/teams/launch' || path === '/api/v1/teams/preview') && method === 'POST') {
      const body = (await readJsonBody(request)) as Partial<ProductTeamLaunchInput> | null;
      const teamId = typeof body?.teamId === 'string' ? body.teamId.trim() : '';
      const projectId = typeof body?.projectId === 'string' ? body.projectId.trim() : '';
      const goal = typeof body?.goal === 'string' ? body.goal.trim() : '';
      const previewMode = path.endsWith('/preview') ? (body as Partial<ProductTeamLaunchInput> & { coordinationMode?: unknown })?.coordinationMode : undefined;
      const mode = body?.mode === 'freeform' || body?.mode === 'structured' ? body.mode : previewMode === 'freeform' || previewMode === 'structured' ? previewMode : '';
      const planRaw = body?.planText;
      const planText = typeof planRaw === 'string' ? planRaw.trim() : undefined;
      const title = typeof body?.title === 'string' ? body.title.trim() : undefined;
      const summary = typeof body?.summary === 'string' ? body.summary.trim() : undefined;
      const { launchOptionsSchema } = await import('@zana-ai/zcc-domain/launch-options');
      const options = launchOptionsSchema.safeParse(Object.fromEntries(
        ['worktree', 'onComplete', 'push', 'checks', 'failurePolicyDefault', 'target']
          .filter((key) => body && key in body).map((key) => [key, (body as Record<string, unknown>)[key]])
      ));
      if (planRaw !== undefined && (typeof planRaw !== 'string' || planRaw.length > TEAM_PLAN_TEXT_MAX_CHARS)) {
        sendJson(response, 400, { ok: false, code: 'INVALID', message: `planText must be a string of at most ${TEAM_PLAN_TEXT_MAX_CHARS} characters` });
        return true;
      }
      if (!options.success || body?.previewToken !== undefined && (typeof body.previewToken !== 'string' || body.previewToken.length > 256)) {
        sendJson(response, 400, { ok: false, code: 'INVALID', message: 'Invalid launch options' });
        return true;
      }
      if (
        !teamId || teamId.length > TEAM_ID_MAX_CHARS || !projectId || projectId.length > TEAM_ID_MAX_CHARS ||
        !goal || goal.length > TEAM_GOAL_MAX_CHARS || !mode || (title?.length ?? 0) > TEAM_TITLE_MAX_CHARS ||
        (summary?.length ?? 0) > TEAM_GOAL_MAX_CHARS
      ) {
        sendJson(response, 400, {
          ok: false,
          code: 'INVALID',
          message: 'teamId, projectId, goal, and mode (structured|freeform) are required'
        });
        return true;
      }
      if (!ctx.teamOps) {
        sendJson(response, 502, {
          ok: false,
          code: 'host_disconnected',
          message: 'Host is not connected'
        });
        return true;
      }
      try {
        const input = {
          teamId,
          projectId,
          goal,
          ...(planText ? { planText } : {}),
          mode,
          ...options.data,
          ...(body?.previewToken ? { previewToken: body.previewToken } : {}),
          ...(title ? { title } : {}),
          ...(summary ? { summary } : {})
        };
        const result = path.endsWith('/preview')
          ? ctx.teamOps.preview ? await ctx.teamOps.preview(input, teamCaller(request)) : { ok: false as const, code: 'UNAVAILABLE', message: 'Trusted launch preview unavailable' }
          : await ctx.teamOps.launch(input, teamCaller(request));
        sendTeamOpResult(response, result, path.endsWith('/preview') ? 200 : 201);
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    const executionById = routeParams(path, '/api/v1/executions/:id');
    if (executionById && method === 'GET') {
      if (!ctx.teamOps) {
        sendJson(response, 502, {
          ok: false,
          code: 'host_disconnected',
          message: 'Host is not connected'
        });
        return true;
      }
      try {
        const result = await ctx.teamOps.status(executionById.id, teamCaller(request));
        sendTeamOpResult(response, result, 200);
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    const executionAnswer = routeParams(path, '/api/v1/executions/:id/answer');
    if (executionAnswer && method === 'POST') {
      const body = (await readJsonBody(request)) as {
        message?: unknown;
        blockerId?: unknown;
        expectedStateVersion?: unknown;
      };
      const message = typeof body?.message === 'string' ? body.message.trim() : '';
      const blockerId = typeof body?.blockerId === 'string' ? body.blockerId.trim() : undefined;
      const expectedStateVersion = body?.expectedStateVersion;
      if (
        !message || message.length > TEAM_REPLY_MAX_CHARS || (blockerId?.length ?? 0) > TEAM_ID_MAX_CHARS ||
        (expectedStateVersion !== undefined && (!Number.isInteger(expectedStateVersion) || (expectedStateVersion as number) < 0))
      ) {
        sendJson(response, 400, { ok: false, code: 'INVALID', message: 'message is required' });
        return true;
      }
      if (!ctx.teamOps) {
        sendJson(response, 502, {
          ok: false,
          code: 'host_disconnected',
          message: 'Host is not connected'
        });
        return true;
      }
      try {
        const result = await ctx.teamOps.answer({
          id: executionAnswer.id,
          message,
          ...(blockerId ? { blockerId } : {}),
          ...(typeof expectedStateVersion === 'number' ? { expectedStateVersion } : {})
        }, teamCaller(request));
        sendTeamOpResult(response, result, 200);
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    const executionStop = routeParams(path, '/api/v1/executions/:id/stop');
    if (executionStop && method === 'POST') {
      const body = (await readJsonBody(request)) as { expectedStateVersion?: unknown };
      if (
        body?.expectedStateVersion !== undefined &&
        (!Number.isInteger(body.expectedStateVersion) || (body.expectedStateVersion as number) < 0)
      ) {
        sendJson(response, 400, { ok: false, code: 'INVALID', message: 'expectedStateVersion must be a nonnegative integer' });
        return true;
      }
      if (!ctx.teamOps) {
        sendJson(response, 502, {
          ok: false,
          code: 'host_disconnected',
          message: 'Host is not connected'
        });
        return true;
      }
      try {
        const result = await ctx.teamOps.stop(
          executionStop.id,
          typeof body?.expectedStateVersion === 'number' ? body.expectedStateVersion : undefined,
          teamCaller(request)
        );
        sendTeamOpResult(response, result, 200);
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/library/documents' && method === 'POST') {
      const parsed = LibraryDocumentRequestSchema.safeParse(await readJsonBody(request, LIBRARY_DOCUMENT_BODY_LIMIT));
      if (!parsed.success) { sendJson(response, 400, { error: 'Invalid library request' }); return true; }
      try { sendJson(response, 200, { value: await libraryDocumentOperation(ctx, parsed.data) }); }
      catch (error) { sendHostFailure(response, error); }
      return true;
    }

    if (path === '/api/v1/library' && method === 'GET') {
      try {
        const docs = await listLibraryDocs(ctx);
        sendJson(response, 200, { docs });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/library/content' && method === 'GET') {
      const scope = requestUrl.searchParams.get('scope');
      const relPath = requestUrl.searchParams.get('relPath') ?? '';
      const projectId = requestUrl.searchParams.get('projectId') ?? undefined;
      if (scope !== 'global' && scope !== 'project') {
        sendJson(response, 400, { error: 'scope is required' });
        return true;
      }
      if (!isSafeRelPath(relPath)) {
        sendJson(response, 403, { ok: false, message: 'path escapes library root' });
        return true;
      }
      try {
        const project = projectId ? ctx.toProjects().find((row) => row.id === projectId) : undefined;
        const result = await readLibraryDoc(ctx, scope as LibraryScope, relPath, projectId, project?.hostId);
        sendJson(response, result.ok ? 200 : 404, result);
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/quick-prompts' && method === 'GET') {
      try {
        const prompts = await listQuickPrompts(ctx);
        sendJson(response, 200, { prompts });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/collaboration/workspace' && method === 'POST') {
      const input = await readJsonBody(request, 8192);
      try { sendJson(response, 200, await readSharedWorkspace(ctx, input)); }
      catch (error) {
        if (!(error instanceof WorkspaceReadError)) throw error;
        sendJson(response, error.status, { error: error.message });
      }
      return true;
    }

    if (path === '/api/v1/fs/list-dir' && method === 'POST') {
      const body = (await readJsonBody(request)) as { path?: unknown; scope?: unknown };
      try {
        const entries = await listProjectDir(ctx, typeof body?.path === 'string' ? body.path : '', parseProjectFileScope(body?.scope));
        sendJson(response, 200, { entries });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/git' && method === 'POST') {
      try { sendJson(response, 200, await projectGit(ctx, await readJsonBody(request))); }
      catch (error) { sendHostFailure(response, error); }
      return true;
    }

    if (path === '/api/v1/fs/mutate' && method === 'POST') {
      try { sendJson(response, 200, await mutateProjectFile(ctx, await readJsonBody(request))); }
      catch (error) { sendHostFailure(response, error); }
      return true;
    }

    if (path === '/api/v1/fs/image' && method === 'POST') {
      const body = await readJsonBody(request) as { path?: unknown; scope?: unknown };
      try {
        if (typeof body?.path !== 'string') throw new ProjectFsError(400, 'invalid-path', 'path is required');
        sendJson(response, 200, await readProjectImage(ctx, body.path, parseProjectFileScope(body.scope)));
      } catch (error) { sendHostFailure(response, error); }
      return true;
    }

    if (path === '/api/v1/fs/read' && method === 'POST') {
      const body = (await readJsonBody(request)) as { path?: unknown; scope?: unknown };
      try {
        const result = await readProjectFile(ctx, typeof body?.path === 'string' ? body.path : '', parseProjectFileScope(body?.scope));
        sendJson(response, result.ok ? 200 : 404, result);
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/files/read' && method === 'POST') {
      const parsed = hostFileReadRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-input', message: 'invalid file read request' });
        return true;
      }
      try {
        sendJson(response, 200, await readHostFile(ctx, parsed.data));
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/files/list' && method === 'POST') {
      const parsed = hostFileListRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-input', message: 'invalid file list request' });
        return true;
      }
      try {
        sendJson(response, 200, await listHostFiles(ctx, parsed.data));
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/files/paths' && method === 'POST') {
      const parsed = hostPathListRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-input', message: 'invalid path list request' });
        return true;
      }
      try {
        sendJson(response, 200, await listHostPaths(ctx, parsed.data));
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/files/write' && method === 'POST') {
      const parsed = hostFileWriteRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-input', message: 'invalid file write request' });
        return true;
      }
      try {
        sendJson(response, 200, await writeHostFile(ctx, parsed.data));
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/files/mkdir' && method === 'POST') {
      const parsed = hostMkdirRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-input', message: 'invalid mkdir request' });
        return true;
      }
      try {
        sendJson(response, 200, await mkdirHostPath(ctx, parsed.data));
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/files/move' && method === 'POST') {
      const parsed = hostMovePathRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-input', message: 'invalid move request' });
        return true;
      }
      try {
        sendJson(response, 200, await moveHostPath(ctx, parsed.data));
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/files/remove' && method === 'POST') {
      const parsed = hostRemovePathRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-input', message: 'invalid remove request' });
        return true;
      }
      try {
        sendJson(response, 200, await removeHostPath(ctx, parsed.data));
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/harness/verify' && method === 'GET') {
      try {
        sendJson(response, 200, { results: await harnessVerify(ctx.hostHub, requestUrl.searchParams.get('hostId') ?? undefined) });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/harness/descriptors' && method === 'GET') {
      try {
        sendJson(response, 200, { descriptors: await harnessDescriptors(ctx.hostHub, requestUrl.searchParams.get('hostId') ?? undefined) });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/harness/agent-descriptors' && method === 'GET') {
      const projectId = requestUrl.searchParams.get('projectId') ?? '';
      const profile = requestUrl.searchParams.get('profile') as LaunchProfileId;
      if (!projectId || !profile || !VALID_PROFILES.includes(profile)) {
        sendJson(response, 400, { error: 'invalid-input', message: 'projectId and profile are required' });
        return true;
      }
      try {
        sendJson(response, 200, await harnessAgentDescriptors({
          hub: ctx.hostHub,
          project: ctx.toProjects().find((row) => row.id === projectId),
          profile,
          refresh: requestUrl.searchParams.get('refresh') === 'true'
        }));
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/harness/effective-default' && method === 'GET') {
      const projectId = requestUrl.searchParams.get('projectId') ?? '';
      const project = ctx.toProjects().find((row) => row.id === projectId);
      try {
        const result = await harnessEffectiveDefault({
          hub: ctx.hostHub,
          project,
          config: ctx.config.getConfig(),
          personas: listJsonFiles(join(ctx.dataDir, 'personas')) as Persona[],
          hostId: requestUrl.searchParams.get('hostId') ?? project?.hostId
        });
        sendJson(response, 200, result);
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/threads/providers' && method === 'GET') {
      sendJson(response, 200, {
        providers: listThreadProviders().map((provider) => ({
          id: provider.id,
          displayName: provider.displayName,
          pluginId: provider.pluginId,
          available: !provider.unavailableReason,
          unavailableReason: provider.unavailableReason ?? null,
          permissionModes: provider.capabilities.permissionModes,
          reasoningLevels: provider.capabilities.reasoningLevels ?? [],
          composerActions: provider.composerActions ?? [],
          supportsManualCompaction: Boolean(provider.capabilities.supportsManualCompaction),
          fork: provider.capabilities.fork
        }))
      });
      return true;
    }

    if (path === '/api/v1/threads' && method === 'GET') {
      const projectId = requestUrl.searchParams.get('projectId');
      const threads = projectId
        ? listConversationThreadsByProject(ctx.db, projectId)
        : listVisibleConversationThreads(ctx.db);
      sendJson(response, 200, { threads: conversationThreadViews(ctx, threads) });
      return true;
    }

    const panelThreads = routeParams(path, '/api/v1/plugins/:id/panel-threads');
    if (panelThreads && method === 'GET') {
      const projectId = requestUrl.searchParams.get('projectId');
      const view = requestUrl.searchParams.get('view');
      const scope = projectId !== null || view !== null
        ? { ...(projectId !== null ? { projectId } : {}), ...(view !== null ? { view } : {}) }
        : undefined;
      const listed = pluginPanelThreads(ctx.db, ctx.plugins, panelThreads.id ?? '', requestUrl.searchParams.get('limit'), requestUrl.searchParams.get('panel'), scope);
      if (!listed.ok) {
        sendJson(response, listed.status, { error: listed.message });
        return true;
      }
      sendJson(response, 200, { threads: conversationThreadViews(ctx, listed.threads) });
      return true;
    }

    if (path === '/api/v1/system/quit-state' && method === 'GET') {
      sendJson(response, 200, { activeThreads: countConversationThreadsForQuit(ctx.db) });
      return true;
    }

    if (path === '/api/v1/menubar/threads' && method === 'GET') {
      const source = createMenubarThreadSource({
        db: ctx.db,
        projects: ctx.projects,
        hub: ctx.hub,
        viewContext: ctx
      });
      const requestedLimit = Number(requestUrl.searchParams.get('limit') ?? MENUBAR_THREAD_LIMIT);
      if (!Number.isInteger(requestedLimit)) {
        sendJson(response, 400, { error: 'limit must be an integer' });
        return true;
      }
      const agents = source.list(requestedLimit);
      sendJson(response, 200, {
        agents,
        needsYou: agents.filter((agent) => agent.state === 'blocked').length,
        working: agents.filter((agent) => agent.state === 'working').length
      });
      return true;
    }

    const menubarThreadOpen = routeParams(path, '/api/v1/menubar/threads/:id/open');
    if (menubarThreadOpen && method === 'POST') {
      const body = (await readJsonBody(request)) as { projectId?: unknown };
      if (typeof body.projectId !== 'string' || !body.projectId) {
        sendJson(response, 400, { ok: false, reason: 'projectId is required' });
        return true;
      }
      const source = createMenubarThreadSource({
        db: ctx.db,
        projects: ctx.projects,
        hub: ctx.hub,
        viewContext: ctx
      });
      const result = source.open(menubarThreadOpen.id, body.projectId);
      sendJson(response, result.ok ? 200 : 404, result);
      return true;
    }

    if (path === '/api/v1/threads/history' && method === 'GET') {
      const archived = requestUrl.searchParams.get('archived');
      sendJson(response, 200, await conversationHistoryAsync(ctx.db, {
        projectId: requestUrl.searchParams.get('projectId') ?? undefined,
        query: requestUrl.searchParams.get('q') ?? undefined,
        archived: archived === 'archived' || archived === 'active' ? archived : 'all',
        offset: Number(requestUrl.searchParams.get('offset') ?? 0)
      }, listThreadProviders()));
      return true;
    }

    if (path === '/api/v1/views/customize' && method === 'POST') {
      let input: unknown;
      try {
        input = await readJsonBody(request, 256 * 1024);
      } catch (error) {
        const oversized = error instanceof Error && error.message === 'request body too large';
        sendJson(response, oversized ? 413 : 400, { error: oversized ? 'View request is too large' : 'Invalid view request' });
        return true;
      }
      const reply = beginSlowJson(response);
      try {
        reply.send(await ctx.customizeView(input));
      } finally {
        reply.stop();
      }
      return true;
    }
    if (path === '/api/v1/prompts/history' && method === 'GET') {
      const scope = requestUrl.searchParams.get('scope') ?? 'all';
      if (!['thread', 'project', 'all'].includes(scope)) { sendJson(response, 400, { error: 'invalid_scope' }); return true; }
      try {
        sendJson(response, 200, await pagedConversationPromptHistory(ctx, {
          scope: scope as 'thread' | 'project' | 'all',
          threadId: requestUrl.searchParams.get('threadId') ?? undefined,
          projectId: requestUrl.searchParams.get('projectId') ?? undefined,
          cursor: requestUrl.searchParams.get('cursor') ?? undefined,
          query: requestUrl.searchParams.get('q') ?? undefined
        }));
      } catch (error) {
        if (error instanceof ThreadCreateError) sendJson(response, error.status, { error: error.code, message: error.message });
        else sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/threads/search' && method === 'GET') {
      const q = requestUrl.searchParams.get('q') ?? requestUrl.searchParams.get('query') ?? '';
      const projectId = requestUrl.searchParams.get('projectId');
      sendJson(response, 200, await searchConversationThreadsWithHistory(ctx, q, projectId));
      return true;
    }

    if (path === '/api/v1/threads/resolve-mentions' && method === 'GET') {
      const q = requestUrl.searchParams.get('q') ?? requestUrl.searchParams.get('query') ?? '';
      const projectId = requestUrl.searchParams.get('projectId');
      sendJson(response, 200, resolveConversationMentions(ctx, q, projectId));
      return true;
    }

    const threadById = routeParams(path, '/api/v1/threads/:id');
    if (threadById && method === 'GET') {
      const thread = getConversationThread(ctx.db, threadById.id);
      if (!thread) {
        sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
        return true;
      }
      sendJson(response, 200, {
        thread: {
          ...conversationThreadView(ctx, thread),
          ...readLastThreadExecution(ctx, thread.id)
        }
      });
      return true;
    }
    if (threadById && method === 'PATCH') {
      const thread = getConversationThread(ctx.db, threadById.id);
      if (!thread) {
        sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
        return true;
      }
      const body = (await readJsonBody(request)) as { title?: unknown };
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
      if (!title) {
        sendJson(response, 400, { error: 'invalid-input', message: 'title is required' });
        return true;
      }
      const updated = updateConversationThreadTitle(ctx.db, thread.id, title) ?? thread;
      ctx.threadTitleNamer?.reserve(thread.id);
      await renameConversationOnHost(ctx, updated, title);
      ctx.hub.emit('threads:updated', conversationThreadView(ctx, updated));
      sendJson(response, 200, { thread: conversationThreadView(ctx, updated) });
      return true;
    }

    const contextThread = routeParams(path, '/api/v1/threads/:id/record-context');
    if ((method === 'GET' && contextThread) || (method === 'POST' && path === '/api/v1/record-conversations')) {
      try {
        if (contextThread) sendJson(response, 200, { ok: true, page: await authorizedRecordPage(ctx, contextThread.id!) });
        else {
          const body = await readJsonBody(request) as { page?: unknown };
          sendJson(response, 200, { ok: true, threads: await relatedRecordThreads(ctx, body?.page) });
        }
      } catch (error) {
        if (error instanceof ThreadCreateError) sendJson(response, error.status, { error: error.code, message: error.message });
        else sendHostFailure(response, error);
      }
      return true;
    }

    const threadReveal = routeParams(path, '/api/v1/threads/:id/open-as-thread');
    if (threadReveal && method === 'POST') {
      if (recordConversationPage(ctx.db, threadReveal.id!)) {
        try {
          await authorizedRecordPage(ctx, threadReveal.id!);
          const thread = getConversationThread(ctx.db, threadReveal.id!)!;
          sendJson(response, 200, { thread: conversationThreadView(ctx, thread) });
        } catch (error) {
          if (error instanceof ThreadCreateError) sendJson(response, error.status, { error: error.code, message: error.message });
          else sendHostFailure(response, error);
        }
        return true;
      }
      const revealed = revealPluginPanelThread(ctx.db, threadReveal.id ?? '');
      if (!revealed.ok) {
        sendJson(response, revealed.status, { error: revealed.message });
        return true;
      }
      ctx.hub.emit('threads:updated', conversationThreadView(ctx, revealed.thread));
      sendJson(response, 200, { thread: conversationThreadView(ctx, revealed.thread) });
      return true;
    }

    const threadLive = routeParams(path, '/api/v1/threads/:id/live');
    if (threadLive && method === 'GET') {
      // Owner-session liveness for the Modern/ACP loopback owner-auth gate.
      // Electron-main probes this over loopback HTTP so the gate works even
      // when main runs NO in-process runtime supervisor (dev: the conversation
      // store lives in this standalone product server, not a forked child).
      // The canonical rule stays in isThreadLiveInProject — the exact same
      // check the packaged runtime child answers for the `thread-live` op.
      // Transport auth is the loopback bind + Origin guard on this server; the
      // authorization decision is isThreadLiveInProject's exact projectId match
      // (the strictest thread route — a thread only authorizes launches in the
      // one project it was probed for). An unscoped probe has no project to
      // match, so it can never be live: refuse rather than fall through to a
      // '' comparison. The response is a deliberately non-disclosing boolean —
      // an unknown/dead thread is `live:false`, never a 404 that would confirm
      // the id exists.
      const projectId = requestUrl.searchParams.get('projectId') ?? '';
      if (!projectId) {
        sendJson(response, 200, { live: false });
        return true;
      }
      const thread = getConversationThread(ctx.db, threadLive.id);
      sendJson(response, 200, { live: isThreadLiveInProject(thread, projectId) });
      return true;
    }

    const threadEventsWait = routeParams(path, '/api/v1/threads/:id/events/wait');
    if (threadEventsWait && method === 'GET') {
      const thread = getConversationThread(ctx.db, threadEventsWait.id);
      if (!thread) {
        sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
        return true;
      }
      const type = requestUrl.searchParams.get('type') ?? '';
      if (!type) {
        sendJson(response, 400, { error: 'invalid-input', message: 'type is required' });
        return true;
      }
      const afterSeqRaw = requestUrl.searchParams.get('afterSeq');
      const waitMsRaw = requestUrl.searchParams.get('waitMs');
      const afterSeq = afterSeqRaw && /^\d+$/.test(afterSeqRaw) ? Number(afterSeqRaw) : 0;
      const waitMs = waitMsRaw && /^\d+$/.test(waitMsRaw)
        ? Math.min(Math.max(Number(waitMsRaw), 0), 120_000)
        : 30_000;
      const deadline = Date.now() + waitMs;
      while (true) {
        const match = getConversationThreadEventAfter(ctx.db, thread.id, type, afterSeq);
        if (match) {
          sendJson(response, 200, match);
          return true;
        }
        if (Date.now() >= deadline) {
          sendJson(response, 200, null);
          return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }

    const threadEvents = routeParams(path, '/api/v1/threads/:id/events');
    if (threadEvents && method === 'GET') {
      const thread = getConversationThread(ctx.db, threadEvents.id);
      if (!thread) {
        sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
        return true;
      }
      const limitRaw = requestUrl.searchParams.get('limit');
      const beforeRaw = requestUrl.searchParams.get('beforeSeq');
      const limit = limitRaw === null ? 500 : Number(limitRaw);
      const beforeSeq = beforeRaw === null ? undefined : Number(beforeRaw);
      if (!Number.isSafeInteger(limit) || limit < 1
        || (beforeSeq !== undefined && (!Number.isSafeInteger(beforeSeq) || beforeSeq < 1))) {
        sendJson(response, 400, { error: 'invalid-input', message: 'limit and beforeSeq must be positive integers' });
        return true;
      }
      const events = listConversationThreadEventsWindow(ctx.db, thread.id, {
        limit: Math.min(limit, 1000),
        ...(beforeSeq !== undefined ? { beforeSeq } : {})
      });
      const hasOlder = Boolean(events[0] && events[0].sequence > 1);
      sendJson(response, 200, { events, hasOlder, nextBeforeSeq: hasOlder ? events[0]!.sequence : null });
      return true;
    }

    const threadTimeline = routeParams(path, '/api/v1/threads/:id/timeline');
    if (threadTimeline && method === 'GET') {
      try {
        const { events, ...body } = conversationTimeline(ctx, threadTimeline.id, {
          segmentLimit: requestUrl.searchParams.get('segmentLimit'),
          beforeAnchorSeq: requestUrl.searchParams.get('beforeAnchorSeq'),
          beforeAnchorId: requestUrl.searchParams.get('beforeAnchorId'),
          afterSequence: requestUrl.searchParams.get('afterSequence'),
          includeNestedRows: requestUrl.searchParams.get('includeNestedRows'),
          summaryOnly: requestUrl.searchParams.get('summaryOnly')
        });
        void events;
        sendJson(response, 200, body);
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadRead = routeParams(path, '/api/v1/threads/:id/read');
    if (threadRead && method === 'POST') {
      const thread = getConversationThread(ctx.db, threadRead.id);
      if (!thread) {
        sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
        return true;
      }
      const maxSeq = Math.max(0, nextConversationEventSequence(ctx.db, thread.id) - 1);
      await retrySqliteTransaction(() => markThreadRead(ctx.dataDir, thread.id, maxSeq));
      const view = conversationThreadView(ctx, thread);
      ctx.hub.emit('threads:updated', view);
      sendJson(response, 200, { thread: view });
      return true;
    }

    const threadUnread = routeParams(path, '/api/v1/threads/:id/unread');
    if (threadUnread && method === 'POST') {
      const thread = getConversationThread(ctx.db, threadUnread.id);
      if (!thread) {
        sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
        return true;
      }
      await retrySqliteTransaction(() => markThreadRead(ctx.dataDir, thread.id, -1));
      const view = conversationThreadView(ctx, thread);
      ctx.hub.emit('threads:updated', view);
      sendJson(response, 200, { thread: view });
      return true;
    }

    const threadTurnDetails = routeParams(path, '/api/v1/threads/:id/timeline/turn-summary-details');
    if (threadTurnDetails && method === 'GET') {
      try {
        sendJson(response, 200, conversationTimelineTurnSummaryDetails(ctx, threadTurnDetails.id, {
          turnId: requestUrl.searchParams.get('turnId') ?? '',
          sourceSeqStart: requestUrl.searchParams.get('sourceSeqStart') ?? '',
          sourceSeqEnd: requestUrl.searchParams.get('sourceSeqEnd') ?? '',
          beforeCursor: requestUrl.searchParams.get('beforeCursor') ?? undefined
        }));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadOutline = routeParams(path, '/api/v1/threads/:id/conversation-outline');
    if (threadOutline && method === 'GET') {
      const parsed = threadConversationOutlineQuerySchema.safeParse({
        q: requestUrl.searchParams.get('q') ?? undefined
      });
      if (!parsed.success) {
        sendJson(response, 400, {
          error: 'invalid-input',
          message: `q must be at most ${THREAD_CONVERSATION_SEARCH_QUERY_MAX} characters`
        });
        return true;
      }
      try {
        sendJson(response, 200, conversationOutline(ctx, threadOutline.id, parsed.data.q));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadPreviewPath = routeParams(path, '/api/v1/threads/:id/preview-path/resolve');
    if (threadPreviewPath && method === 'POST') {
      try {
        const parsed = previewPathRequestSchema.safeParse(await readJsonBody(request));
        if (!parsed.success) {
          sendJson(response, 400, { error: 'invalid-request', message: 'Invalid preview path request' });
          return true;
        }
        sendJson(response, 200, await resolveThreadPreviewPath(ctx, threadPreviewPath.id, parsed.data));
      } catch (error) {
        if (error instanceof ProjectFsError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadMarkdown = routeParams(path, '/api/v1/threads/:id/markdown');
    if (threadMarkdown && (method === 'GET' || method === 'PUT')) {
      try {
        const input = method === 'GET' ? Object.fromEntries(requestUrl.searchParams) : await readJsonBody(request, 12_100_000);
        sendJson(response, 200, await (method === 'GET' ? readThreadMarkdown(ctx, threadMarkdown.id, input) : writeThreadMarkdown(ctx, threadMarkdown.id, input)));
      } catch (error) { sendHostFailure(response, error); }
      return true;
    }

    const threadHostFile = routeParams(path, '/api/v1/threads/:id/host-files/content');
    if (threadHostFile && method === 'GET') {
      try {
        const pathParam = requestUrl.searchParams.get('path') ?? '';
        const projectId = requestUrl.searchParams.get('projectId') ?? undefined;
        sendJson(response, 200, await readThreadHostFile(ctx, threadHostFile.id, pathParam, projectId));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadStorageFiles = routeParams(path, '/api/v1/threads/:id/thread-storage/files');
    if (threadStorageFiles && method === 'GET') {
      try {
        sendJson(response, 200, await listThreadStorageFiles(ctx, threadStorageFiles.id));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadStorageContent = routeParams(path, '/api/v1/threads/:id/thread-storage/content');
    if (threadStorageContent && method === 'GET') {
      try {
        const pathParam = requestUrl.searchParams.get('path') ?? '';
        sendJson(response, 200, await readThreadStorageFile(ctx, threadStorageContent.id, pathParam));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadOpen = routeParams(path, '/api/v1/threads/:id/open');
    if (threadOpen && method === 'POST') {
      try {
        const parsed = threadOpenRequestSchema.safeParse(await readJsonBody(request));
        if (!parsed.success) {
          sendJson(response, 400, { error: 'invalid-request', message: 'invalid thread-open payload' });
          return true;
        }
        if (parsed.data.file) {
          const opened = openThreadFilePreview(previewFileDepsFromContext(ctx), {
            threadId: threadOpen.id,
            projectId: parsed.data.projectId,
            split: parsed.data.split,
            source: parsed.data.file.source,
            path: parsed.data.file.path,
            lineNumber: parsed.data.file.lineNumber
          });
          sendJson(response, 200, {
            delivered: opened.delivered,
            path: opened.path,
            source: opened.source
          });
          return true;
        }
        if (parsed.data.terminal) {
          if (ctx.config.getConfig().inAppAgentTerminalsEnabled !== true) {
            sendJson(response, 403, {
              ok: false,
              code: 'experiment-disabled',
              message: 'In-app agent terminals are off. Enable “Keep agent terminals in ZCC” in Settings → Experimental features, then start a new session.'
            });
            return true;
          }
          const opened = openThreadTerminal(openThreadTerminalDepsFromContext(ctx), {
            threadId: threadOpen.id,
            projectId: parsed.data.projectId,
            command: parsed.data.terminal.command,
            title: parsed.data.terminal.title
          });
          sendJson(response, 200, {
            delivered: opened.delivered,
            command: opened.command,
            title: opened.title
          });
          return true;
        }
        const thread = getConversationThread(ctx.db, threadOpen.id);
        if (!thread) {
          sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
          return true;
        }
        ctx.hub.emit('threads:open', {
          type: 'thread-open',
          projectId: thread.projectId,
          threadId: thread.id,
          split: parsed.data.split ?? 'right',
          file: null
        });
        sendJson(response, 200, { delivered: ctx.hub.size() });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadPluginMetadata = routeParams(path, '/api/v1/threads/:id/plugin-metadata');
    if (threadPluginMetadata && method === 'GET') {
      const parsed = threadPluginMetadataQuerySchema.safeParse({
        pluginId: requestUrl.searchParams.get('pluginId')
      });
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-input', message: 'pluginId is required' });
        return true;
      }
      try {
        sendJson(response, 200, readConversationPluginMetadata(ctx.db, threadPluginMetadata.id, parsed.data.pluginId));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }
    if (threadPluginMetadata && method === 'PATCH') {
      const parsed = updateThreadPluginMetadataRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-input', message: 'invalid plugin metadata patch' });
        return true;
      }
      try {
        sendJson(response, 200, updateConversationPluginMetadata(ctx.db, {
          threadId: threadPluginMetadata.id,
          pluginId: parsed.data.pluginId,
          set: parsed.data.set ?? {},
          remove: parsed.data.remove ?? []
        }));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadTabs = routeParams(path, '/api/v1/threads/:id/tabs');
    if (threadTabs && method === 'GET') {
      try {
        sendJson(response, 200, getConversationThreadTabs(ctx, threadTabs.id));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }
    if (threadTabs && method === 'PUT') {
      try {
        sendJson(response, 200, updateConversationThreadTabs(ctx, threadTabs.id, await readJsonBody(request)));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadOutput = routeParams(path, '/api/v1/threads/:id/output');
    if (threadOutput && (method === 'GET' || method === 'POST')) {
      sendJson(response, 410, { error: 'gone', message: 'PTY thread output moved off /api/v1/threads; use /threads/:id/timeline' });
      return true;
    }

    const threadResize = routeParams(path, '/api/v1/threads/:id/resize');
    if (threadResize && method === 'POST') {
      sendJson(response, 410, { error: 'gone', message: 'PTY resize is not a Thread API' });
      return true;
    }

    const threadInput = routeParams(path, '/api/v1/threads/:id/input');
    if (threadInput && method === 'POST') {
      sendJson(response, 410, { error: 'gone', message: 'PTY input is not a Thread API; use POST /threads/:id/send' });
      return true;
    }

    const threadMove = routeParams(path, '/api/v1/threads/:id/move');
    if (threadMove && method === 'POST') {
      const parsed = moveThreadRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-request', message: 'A destination and expected source project are required.' });
        return true;
      }
      try {
        const moved = await moveConversationToProject(ctx, threadMove.id, parsed.data);
        sendJson(response, 200, { thread: conversationThreadView(ctx, moved) });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadStop = routeParams(path, '/api/v1/threads/:id/stop');
    if (threadStop && method === 'POST') {
      try {
        const requireHostRelease = headerValue(request.headers, 'x-zcc-guarded-cleanup') === '1';
        const thread = await stopConversation(ctx, threadStop.id, { requireHostRelease });
        sendJson(response, 200, { ok: true, thread: conversationThreadView(ctx, thread), ...(requireHostRelease ? { hostReleased: true } : {}) });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadBackgroundStop = routeParams(path, '/api/v1/threads/:id/background/stop');
    if (threadBackgroundStop && method === 'POST') {
      const parsed = stopBackgroundTasksRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-input', message: 'invalid background stop request' });
        return true;
      }
      try {
        sendJson(response, 200, await stopConversationBackgroundTasks(ctx, threadBackgroundStop.id, parsed.data.itemIds));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadCompact = routeParams(path, '/api/v1/threads/:id/compact');
    if (threadCompact && method === 'POST') {
      try {
        sendJson(response, 200, await compactConversation(ctx, threadCompact.id));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadPromptHistory = routeParams(path, '/api/v1/threads/:id/prompt-history');
    if (threadPromptHistory && method === 'GET') {
      try {
        sendJson(response, 200, conversationPromptHistory(ctx, threadPromptHistory.id));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadChildSummary = routeParams(path, '/api/v1/threads/:id/child-summary');
    if (threadChildSummary && method === 'GET') {
      try {
        sendJson(response, 200, conversationChildSummary(ctx, threadChildSummary.id));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadArchiveAll = routeParams(path, '/api/v1/threads/:id/archive-all');
    if (threadArchiveAll && method === 'POST') {
      try {
        const confirm = requestUrl.searchParams.get('confirm') === '1'
          || requestUrl.searchParams.get('confirm') === 'true';
        sendJson(response, 200, archiveAllConversationChildren(ctx, threadArchiveAll.id, confirm));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadPin = routeParams(path, '/api/v1/threads/:id/pin');
    if (threadPin && method === 'POST') {
      const thread = pinConversationThread(ctx.db, threadPin.id);
      if (!thread) {
        sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
        return true;
      }
      const view = conversationThreadView(ctx, thread);
      ctx.hub.emit('threads:updated', view);
      sendJson(response, 200, { thread: view });
      return true;
    }

    const threadUnpin = routeParams(path, '/api/v1/threads/:id/unpin');
    if (threadUnpin && method === 'POST') {
      const thread = unpinConversationThread(ctx.db, threadUnpin.id);
      if (!thread) {
        sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
        return true;
      }
      const view = conversationThreadView(ctx, thread);
      ctx.hub.emit('threads:updated', view);
      sendJson(response, 200, { thread: view });
      return true;
    }

    const threadPinOrder = routeParams(path, '/api/v1/threads/:id/pin-order');
    if (threadPinOrder && method === 'PATCH') {
      const body = (await readJsonBody(request)) as { beforeId?: unknown };
      const beforeId = typeof body.beforeId === 'string' ? body.beforeId : null;
      const thread = reorderPinnedConversationThread(ctx.db, threadPinOrder.id, beforeId);
      if (!thread) {
        sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
        return true;
      }
      sendJson(response, 200, { threads: conversationThreadViews(ctx, listVisibleConversationThreads(ctx.db)) });
      return true;
    }

    const threadPlanImplement = routeParams(path, '/api/v1/threads/:id/plan/implement');
    if (threadPlanImplement && method === 'POST') {
      try {
        const body = (await readJsonBody(request)) as { revision?: unknown; acpMode?: unknown };
        const revision = typeof body.revision === 'number' ? body.revision : 0;
        const markdown = assertPlanRevision(ctx, threadPlanImplement.id, revision);
        const thread = await sendConversationTurn(ctx, threadPlanImplement.id,
          planImplementationPrompt(markdown, revision), 'start',
          { acpMode: planImplementationMode(body.acpMode, readLastThreadExecution(ctx, threadPlanImplement.id).acpMode) }, { drain: true, planRevision: revision });
        sendJson(response, 200, { ok: true, thread: conversationThreadView(ctx, thread) });
      } catch (error) {
        if (error instanceof ThreadCreateError) sendJson(response, error.status, { error: error.code, message: error.message });
        else sendHostFailure(response, error);
      }
      return true;
    }

    const threadPlanCancel = routeParams(path, '/api/v1/threads/:id/plan/cancel');
    if (threadPlanCancel && method === 'POST') {
      try {
        sendJson(response, 200, await cancelConversationPlan(ctx, threadPlanCancel.id));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadPlanTask = routeParams(path, '/api/v1/threads/:id/plan/tasks/:taskId');
    if (threadPlanTask && method === 'PATCH') {
      try {
        const body = (await readJsonBody(request)) as {
          text?: unknown;
          status?: unknown;
          sortOrder?: unknown;
        };
        const plan = updateUserPlanTask(ctx, threadPlanTask.id, threadPlanTask.taskId, {
          text: typeof body.text === 'string' ? body.text : undefined,
          status: body.status === 'pending' || body.status === 'in_progress' || body.status === 'blocked'
            || body.status === 'completed' || body.status === 'cancelled'
            ? body.status
            : undefined,
          sortOrder: typeof body.sortOrder === 'number' ? body.sortOrder : undefined
        });
        sendJson(response, 200, { ok: true, plan });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadPlanTasks = routeParams(path, '/api/v1/threads/:id/plan/tasks');
    if (threadPlanTasks && method === 'POST') {
      try {
        const body = (await readJsonBody(request)) as { text?: unknown };
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) {
          sendJson(response, 400, { error: 'invalid_request', message: 'text is required' });
          return true;
        }
        sendJson(response, 201, { ok: true, plan: addUserPlanTask(ctx, threadPlanTasks.id, text) });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadPlan = routeParams(path, '/api/v1/threads/:id/plan');
    if (threadPlan && method === 'GET') {
      const plan = getDurableThreadPlanView(ctx.db, threadPlan.id);
      if (!plan) {
        sendJson(response, 404, { error: 'unknown-plan', message: 'thread has no plan' });
        return true;
      }
      sendJson(response, 200, { ok: true, plan });
      return true;
    }
    if (threadPlan && method === 'PATCH') {
      try {
        const body = (await readJsonBody(request)) as { markdown?: unknown };
        if (typeof body.markdown !== 'string') {
          sendJson(response, 400, { error: 'invalid_request', message: 'markdown is required' });
          return true;
        }
        sendJson(response, 200, { ok: true, plan: updateUserPlanMarkdown(ctx, threadPlan.id, body.markdown) });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const nextTurnFlush = routeParams(path, '/api/v1/threads/:id/next-turn/flush');
    if (nextTurnFlush && method === 'POST') {
      try {
        const body = (await readJsonBody(request)) as { force?: unknown };
        await flushHeldConversationSends(ctx, nextTurnFlush.id, { force: body.force !== false });
        sendJson(response, 200, { ok: true });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const nextTurnSend = routeParams(path, '/api/v1/threads/:id/next-turn/:itemId/send');
    if (nextTurnSend && method === 'POST') {
      const caller = headerValue(request.headers, 'x-zcc-ui-send-surface') === 'mobile' ? 'mobile-ui' : 'desktop-ui';
      const overriddenBy = ctx.verifyUiSend(
        headerValue(request.headers, 'x-zcc-ui-send-proof'), nextTurnSend.id, nextTurnSend.itemId, caller
      ) ? caller : null;
      if (overriddenBy === null) {
        sendJson(response, 403, { error: 'invalid_caller_credential', message: 'Send now requires a verified user confirmation' });
        return true;
      }
      try {
        const body = await readJsonBody(request, 4096) as { confirmed?: unknown; expectedUpdatedAt?: unknown };
        if (body?.confirmed !== true || !Number.isSafeInteger(body.expectedUpdatedAt) || Number(body.expectedUpdatedAt) < 0) {
          sendJson(response, 400, { error: 'invalid_queued_confirmation', message: 'Confirm the selected queued message before sending' });
          return true;
        }
        await sendHeldConversationMessage(ctx, nextTurnSend.id, nextTurnSend.itemId, overriddenBy, Number(body.expectedUpdatedAt));
        sendJson(response, 200, { ok: true });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
        } else {
          sendHostFailure(response, error);
        }
      } finally {
        const thread = getConversationThread(ctx.db, nextTurnSend.id);
        if (thread) ctx.hub.emit('threads:updated', conversationThreadView(ctx, thread));
      }
      return true;
    }

    // Edit lease: POST takes or renews it, DELETE cancels it. The server owns the
    // lease length and the thread/row pairing; the editor is only advisory.
    const nextTurnEditHold = routeParams(path, '/api/v1/threads/:id/next-turn/:itemId/edit-hold');
    if (nextTurnEditHold && (method === 'POST' || method === 'DELETE')) {
      try {
        if (method === 'POST') {
          const lease = holdDeferredConversationMessageForEdit(ctx, nextTurnEditHold.id, nextTurnEditHold.itemId);
          sendJson(response, 200, { ok: true, ...lease });
          return true;
        }
        const released = releaseDeferredConversationMessageEditHold(ctx, nextTurnEditHold.id, nextTurnEditHold.itemId);
        sendJson(response, 200, { ok: true });
        if (released) await wakeConversationQueueAfterEdit(ctx, nextTurnEditHold.id);
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const nextTurnItem = routeParams(path, '/api/v1/threads/:id/next-turn/:itemId');
    if (nextTurnItem && method === 'PATCH') {
      try {
        const body = (await readJsonBody(request, QUEUED_EDIT_BODY_LIMIT).catch((error: unknown) => {
          throw error instanceof Error && error.message === 'request body too large'
            ? new ThreadCreateError(413, 'queued_message_too_long', 'Queued message is too long')
            : error;
        })) as { text?: unknown; expectedUpdatedAt?: unknown } | null;
        const expected = body?.expectedUpdatedAt;
        if (typeof body?.text !== 'string' || (expected !== undefined && (!Number.isSafeInteger(expected) || Number(expected) < 0))) {
          sendJson(response, 400, { error: 'invalid_queued_edit', message: 'Send the edited text and, optionally, the revision it was based on' });
          return true;
        }
        const saved = saveDeferredConversationMessageEdit(ctx, nextTurnItem.id, nextTurnItem.itemId, {
          text: body.text,
          ...(expected !== undefined ? { expectedUpdatedAt: Number(expected) } : {})
        });
        const thread = getConversationThread(ctx.db, nextTurnItem.id);
        if (thread) ctx.hub.emit('threads:updated', conversationThreadView(ctx, thread));
        sendJson(response, 200, { ok: true, item: saved.item });
        // A save ends the lease, so the queue may now be free to send this row.
        await wakeConversationQueueAfterEdit(ctx, nextTurnItem.id);
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }
    if (nextTurnItem && method === 'DELETE') {
      try {
        dropDeferredConversationMessage(ctx, nextTurnItem.id, nextTurnItem.itemId);
        const thread = getConversationThread(ctx.db, nextTurnItem.id);
        if (thread) ctx.hub.emit('threads:updated', conversationThreadView(ctx, thread));
        sendJson(response, 200, { ok: true });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const nextTurnList = routeParams(path, '/api/v1/threads/:id/next-turn');
    if (nextTurnList && method === 'GET') {
      const thread = getConversationThread(ctx.db, nextTurnList.id);
      if (!thread) {
        sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
        return true;
      }
      sendJson(response, 200, {
        ok: true,
        ...conversationNextTurnView(ctx, thread.id)
      });
      return true;
    }

    const threadResume = routeParams(path, '/api/v1/threads/:id/resume');
    if (threadResume && method === 'POST') {
      try {
        const thread = await resumeConversation(ctx, threadResume.id);
        sendJson(response, 200, { ok: true, thread: conversationThreadView(ctx, thread) });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadFork = routeParams(path, '/api/v1/threads/:id/fork');
    if (threadFork && method === 'POST') {
      try {
        const body = (await readJsonBody(request)) as { sourceSeqEnd?: unknown } | null;
        const sourceSeqEnd = body && typeof body.sourceSeqEnd === 'number' && Number.isInteger(body.sourceSeqEnd) && body.sourceSeqEnd >= 0
          ? body.sourceSeqEnd
          : undefined;
        const thread = await forkConversation(ctx, threadFork.id, { sourceSeqEnd });
        sendJson(response, 201, { ok: true, thread: conversationThreadView(ctx, thread), value: conversationThreadView(ctx, thread) });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const queuedList = routeParams(path, '/api/v1/threads/:id/queued-messages');
    if (queuedList && method === 'GET') {
      sendJson(response, 200, await listQueuedMessages(ctx.dataDir, queuedList.id));
      return true;
    }
    if (queuedList && method === 'POST') {
      try {
        const body = (await readJsonBody(request)) as {
          input?: unknown;
          text?: unknown;
          model?: unknown;
          senderThreadId?: unknown;
        };
        const input = Array.isArray(body.input)
          ? body.input
          : typeof body.text === 'string'
            ? [{ type: 'text', text: body.text, mentions: [] }]
            : [];
        const target = getConversationThread(ctx.db, queuedList.id);
        if (!target) throw new ThreadCreateError(404,'unknown-thread','thread is not registered');
        const normalized = await normalizePortableAttachments(ctx, input, target.projectId, target.hostId);
        const message = await createQueuedMessage(ctx.dataDir, queuedList.id, normalized as never, {
          model: typeof body.model === 'string' ? body.model : undefined,
          senderThreadId: typeof body.senderThreadId === 'string' && body.senderThreadId.trim()
            ? body.senderThreadId.trim()
            : undefined
        });
        sendJson(response, 201, message);
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const queuedOne = routeParams(path, '/api/v1/threads/:id/queued-messages/:queuedMessageId');
    if (queuedOne && method === 'PATCH') {
      try {
        const body = (await readJsonBody(request)) as { input?: unknown; expectedUpdatedAt?: unknown };
        const target = getConversationThread(ctx.db, queuedOne.id);
        if (!target) throw new ThreadCreateError(404,'unknown-thread','thread is not registered');
        const normalized = await normalizePortableAttachments(ctx, body.input, target.projectId, target.hostId);
        const message = await updateQueuedMessage(
          ctx.dataDir,
          queuedOne.id,
          queuedOne.queuedMessageId,
          (Array.isArray(normalized) ? normalized : []) as never,
          typeof body.expectedUpdatedAt === 'number' ? body.expectedUpdatedAt : 0
        );
        sendJson(response, 200, message);
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }
    if (queuedOne && method === 'DELETE') {
      try {
        await deleteQueuedMessage(ctx.dataDir, queuedOne.id, queuedOne.queuedMessageId);
        sendJson(response, 200, { ok: true });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const queuedSend = routeParams(path, '/api/v1/threads/:id/queued-messages/:queuedMessageId/send');
    if (queuedSend && method === 'POST') {
      try {
        const body = (await readJsonBody(request)) as { mode?: unknown };
        const list = await listQueuedMessages(ctx.dataDir, queuedSend.id);
        const queued = list.find((row) => row.id === queuedSend.queuedMessageId);
        if (!queued) {
          sendJson(response, 404, { error: 'unknown-queued-message', message: 'queued message not found' });
          return true;
        }
        const mode = body.mode === 'steer' ? 'steer' : 'auto';
        const thread = await sendConversationTurn(ctx, queuedSend.id, queued.content, mode, {
          model: queued.model === 'default' ? undefined : queued.model,
          reasoningLevel: queued.reasoningLevel
        });
        await deleteQueuedMessage(ctx.dataDir, queuedSend.id, queued.id);
        sendJson(response, 200, { ok: true, thread: conversationThreadView(ctx, thread) });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const queuedOrder = routeParams(path, '/api/v1/threads/:id/queued-messages/:queuedMessageId/order');
    if (queuedOrder && method === 'PATCH') {
      try {
        const body = (await readJsonBody(request)) as { previousQueuedMessageId?: unknown };
        const previous = typeof body.previousQueuedMessageId === 'string' ? body.previousQueuedMessageId : null;
        const messages = await reorderQueuedMessage(
          ctx.dataDir,
          queuedOrder.id,
          queuedOrder.queuedMessageId,
          previous
        );
        sendJson(response, 200, messages);
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadSend = routeParams(path, '/api/v1/threads/:id/send');
    const threadReply = routeParams(path, '/api/v1/threads/:id/reply');
    if ((threadSend || threadReply) && method === 'POST') {
      const id = threadSend?.id ?? threadReply?.id;
      const body = (await readJsonBody(request)) as {
        input?: unknown;
        text?: unknown;
        mode?: unknown;
        model?: unknown;
        reasoningLevel?: unknown;
        serviceTier?: unknown;
        acpMode?: unknown;
        permissionMode?: unknown;
        pageContext?: unknown;
        fromThreadId?: unknown;
      };
      const mode = body.mode === 'start' || body.mode === 'auto' || body.mode === 'steer'
        || body.mode === 'queue-if-active' || body.mode === 'steer-if-active'
        ? body.mode as ThreadSendMode
        : 'auto';
      try {
        const target = getConversationThread(ctx.db, id!);
        if (!target) throw new ThreadCreateError(404, 'thread-not-found', 'Conversation is not registered');
        // An existing conversation can be opened beside another plugin's page;
        // its immutable creation origin does not own the current surrounding view.
        const sender = threadSenderAttribution(ctx.db, body.fromThreadId, 'messaged', target.id);
        const attributedInput = withSenderContext(body.input ?? body.text, sender);
        const record = target.originPluginId ? recordConversationPage(ctx.db, target.id) : undefined;
        const input = record ? attributedInput
          : await withPluginPageContext(ctx.plugins, attributedInput, body.pageContext, { projectId: target.projectId });
        const thread = await sendConversationTurn(ctx, id!, input, mode, {
          permissionMode: body.permissionMode === 'accept-edits' || body.permissionMode === 'auto' || body.permissionMode === 'full'
            ? body.permissionMode : undefined,
          model: typeof body.model === 'string' ? body.model : undefined,
          reasoningLevel: parseReasoningLevel(body.reasoningLevel),
          serviceTier: typeof body.serviceTier === 'string' ? body.serviceTier : undefined,
          acpMode: typeof body.acpMode === 'string' ? body.acpMode : undefined
        }, { recordPageContext: body.pageContext, messageSource: sender.messageSource });
        sendJson(response, 200, { ok: true, thread: conversationThreadView(ctx, thread) });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, {
            ok: false,
            code: error.code,
            error: error.code,
            message: error.message
          });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/threads' && method === 'POST') {
      const body = (await readJsonBody(request)) as Record<string, unknown>;
      if (body.environmentId !== undefined || body.folder !== undefined || body.workspace !== undefined) {
        sendJson(response, 400, { ok: false, code: 'invalid-environment', message: 'Select a working folder through environment reuse.' });
        return true;
      }
      if (body.hostId !== undefined && (typeof body.hostId !== 'string' || !body.hostId.trim())) {
        sendJson(response, 400, { ok: false, code: 'invalid-host', message: 'Choose a valid machine.' });
        return true;
      }
      if (body.projectSourceId !== undefined && (typeof body.projectSourceId !== 'string' || !body.projectSourceId
        || body.projectSourceId.length > 256 || typeof body.hostId !== 'string' || !body.hostId)) {
        sendJson(response, 400, { ok: false, code: 'invalid-source', message: 'A checkout requires a source and machine ID' });
        return true;
      }
      const lease = body.executionLease === undefined ? undefined : executionLease.safeParse(body.executionLease);
      const environmentChoice = body.environment === undefined
        ? undefined
        : spawnEnvironmentChoiceSchema.safeParse(body.environment);
      if (environmentChoice && !environmentChoice.success) {
        sendJson(response, 400, { ok: false, code: 'invalid-environment', message: 'environment choice is invalid' });
        return true;
      }
      try {
        if (lease) {
          const host = typeof body.hostId === 'string' && getHost(ctx.db, body.hostId);
          if (!lease.success || !localController(request, path) || body.origin !== 'sdk' || body.originPluginId || body.parentThreadId
            || !host || host.isPrimary || host.enrollmentCapability !== 'execution' || environmentChoice?.data?.kind !== 'worktree'
            || body.permissionMode !== 'accept-edits' || !ctx.toProjects().some(project => project.id === body.projectId && project.hostId === host.id && !project.remote && !project.quickAgent)) {
            throw new ThreadCreateError(403, 'invalid-lease', 'Cannot lease this execution');
          }
        }
        const pluginPanel = resolvePluginPanelBinding(body, ctx.plugins);
        // Another agent thread started this one: show who, like a bot message.
        const sender = threadSenderAttribution(ctx.db, body.fromThreadId, 'started this thread');
        const promptInput = await withPluginPageContext(ctx.plugins, withSenderContext(body.input ?? body.prompt, sender), body.pageContext, {
          projectId: typeof body.projectId === 'string' ? body.projectId : '',
          expectedPluginId: pluginPanel?.originPluginId ?? (typeof body.originPluginId === 'string' ? body.originPluginId : undefined)
        });
        const thread = await createConversationFromRequest(ctx, {
          ...(lease?.success ? { executionLease: lease.data } : {}),
          projectId: typeof body.projectId === 'string' ? body.projectId : '',
          providerId: typeof body.providerId === 'string' ? body.providerId : 'claude-code',
          input: flattenThreadInput(body.input ?? body.prompt),
          promptInput,
          ...(sender.messageSource ? { messageSource: sender.messageSource } : {}),
          hostId: typeof body.hostId === 'string' ? body.hostId : undefined,
          projectSourceId: body.projectSourceId,
          id: typeof body.id === 'string' ? body.id : undefined,
          environment: environmentChoice?.data,
          checkout: body.checkout && typeof body.checkout === 'object'
            ? body.checkout as CreateConversationInput['checkout']
            : undefined,
          cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
          title: typeof body.title === 'string' ? body.title : undefined,
          permissionMode: body.permissionMode === 'accept-edits' || body.permissionMode === 'auto' || body.permissionMode === 'full'
            ? body.permissionMode
            : undefined,
          model: typeof body.model === 'string' ? body.model : undefined,
          reasoningLevel: parseReasoningLevel(body.reasoningLevel),
          serviceTier: typeof body.serviceTier === 'string' ? body.serviceTier : undefined,
          acpMode: typeof body.acpMode === 'string' ? body.acpMode : undefined,
          parentThreadId: typeof body.parentThreadId === 'string' ? body.parentThreadId : undefined,
          visibility: body.visibility === 'hidden' || body.visibility === 'visible'
            ? body.visibility
            : undefined,
          originPluginId: typeof body.originPluginId === 'string' && body.originPluginId.trim()
            ? body.originPluginId.trim()
            : body.origin === 'sdk' ? 'sdk' : undefined,
          ...(body.pluginMetadata !== undefined
            ? (() => {
                try {
                  return { pluginMetadata: validatePluginMetadata(body.pluginMetadata) };
                } catch (error) {
                  throw new ThreadCreateError(
                    400,
                    'invalid-input',
                    error instanceof Error ? error.message : 'pluginMetadata is invalid'
                  );
                }
              })()
            : {}),
          ...pluginPanel
        });
        sendJson(response, 201, { ok: true, value: conversationThreadView(ctx, thread), thread: conversationThreadView(ctx, thread) });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadInteractionResolve = routeParams(path, '/api/v1/threads/:id/interactions/:interactionId/resolve');
    if (threadInteractionResolve && method === 'POST') {
      try {
        const parsed = pendingInteractionResolutionSchema.safeParse(await readJsonBody(request));
        if (!parsed.success) {
          sendJson(response, 400, { error: 'invalid_request', message: 'invalid resolution' });
          return true;
        }
        const resolution = parsed.data;
        const interaction = await ctx.pendingInteractions.resolvePendingInteraction({
          threadId: threadInteractionResolve.id,
          interactionId: threadInteractionResolve.interactionId,
          resolution
        });
        sendJson(response, 200, interaction);
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadInteractionRespond = routeParams(path, '/api/v1/threads/:id/interactions/:interactionId/respond');
    if (threadInteractionRespond && method === 'POST') {
      try {
        const body = (await readJsonBody(request)) as { value?: unknown };
        const parsed = jsonValueSchema.safeParse(body?.value);
        if (!parsed.success) {
          sendJson(response, 400, { error: 'invalid_request', message: 'respond value must be JSON' });
          return true;
        }
        const proof = headerValue(request.headers, INTERACTION_PROOF_HEADER);
        const verified = proof ? ctx.verifyInteractionProof?.(proof, {
          threadId: threadInteractionRespond.id,
          interactionId: threadInteractionRespond.interactionId,
          body: JSON.stringify(body)
        }) : null;
        if (proof && !verified) {
          throw new ThreadCreateError(403, 'invalid-proof', 'Invalid interaction proof');
        }
        // Caller markers can only lower trust. HTTP alone never establishes human authority.
        const actor = verified?.actor ?? (headerValue(request.headers, 'authorization')
          || headerValue(request.headers, 'x-zcc-session-token')
          || headerValue(request.headers, 'x-zcc-caller-credential')
          || headerValue(request.headers, 'x-zcc-caller-session-id') ? 'agent' : 'unknown');
        const interaction = ctx.pendingInteractions.respondToPluginInteraction({
          threadId: threadInteractionRespond.id,
          interactionId: threadInteractionRespond.interactionId,
          value: parsed.data,
          actor,
          attestation: verified?.attestation
        });
        sendJson(response, 200, interaction);
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ...error.details, error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const ptyInteractionRespond = routeParams(path, '/api/v1/pty-sessions/:id/interactions/:interactionId/respond');
    if (ptyInteractionRespond && method === 'POST') {
      try {
        const body = (await readJsonBody(request)) as { value?: unknown };
        const parsed = jsonValueSchema.safeParse(body?.value);
        if (!parsed.success) {
          sendJson(response, 400, { error: 'invalid_request', message: 'respond value must be JSON' });
          return true;
        }
        const proof = headerValue(request.headers, INTERACTION_PROOF_HEADER);
        const verified = proof ? ctx.verifyInteractionProof?.(proof, {
          sessionId: ptyInteractionRespond.id,
          interactionId: ptyInteractionRespond.interactionId,
          body: JSON.stringify(body)
        }) : null;
        if (proof && !verified) {
          throw new ThreadCreateError(403, 'invalid-proof', 'Invalid interaction proof');
        }
        const actor = verified?.actor ?? (headerValue(request.headers, 'authorization')
          || headerValue(request.headers, 'x-zcc-session-token')
          || headerValue(request.headers, 'x-zcc-caller-credential')
          || headerValue(request.headers, 'x-zcc-caller-session-id') ? 'agent' : 'unknown');
        sendJson(response, 200, ctx.ptyInteractions.respond({
          sessionId: ptyInteractionRespond.id,
          interactionId: ptyInteractionRespond.interactionId,
          value: parsed.data,
          actor,
          attestation: verified?.attestation
        }));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ...error.details, error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const ptyInteractionCancel = routeParams(path, '/api/v1/pty-sessions/:id/interactions/:interactionId/cancel');
    if (ptyInteractionCancel && method === 'POST') {
      try {
        sendJson(response, 200, ctx.ptyInteractions.cancel({
          sessionId: ptyInteractionCancel.id,
          interactionId: ptyInteractionCancel.interactionId,
          reason: 'user'
        }));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const ptyInteractions = routeParams(path, '/api/v1/pty-sessions/:id/interactions');
    if (ptyInteractions && method === 'GET') {
      sendJson(response, 200, ctx.ptyInteractions.list(ptyInteractions.id));
      return true;
    }

    const threadInteractionCancel = routeParams(path, '/api/v1/threads/:id/interactions/:interactionId/cancel');
    if (threadInteractionCancel && method === 'POST') {
      try {
        const interaction = ctx.pendingInteractions.cancelPluginInteraction({
          threadId: threadInteractionCancel.id,
          interactionId: threadInteractionCancel.interactionId,
          reason: 'user'
        });
        sendJson(response, 200, interaction);
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadInteraction = routeParams(path, '/api/v1/threads/:id/interactions/:interactionId');
    if (threadInteraction && method === 'GET') {
      try {
        sendJson(response, 200, ctx.pendingInteractions.getThreadInteraction({
          threadId: threadInteraction.id,
          interactionId: threadInteraction.interactionId
        }));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadInteractions = routeParams(path, '/api/v1/threads/:id/interactions');
    if (threadInteractions && method === 'GET') {
      const thread = getConversationThread(ctx.db, threadInteractions.id);
      if (!thread) {
        sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
        return true;
      }
      sendJson(response, 200, ctx.pendingInteractions.listPendingThreadInteractions(thread.id));
      return true;
    }

    const threadCloseFollowup = routeParams(path, '/api/v1/threads/:id/close-followup');
    if (threadCloseFollowup && method === 'POST') {
      try {
        sendJson(response, 200, await closeConversationWithFollowup(ctx, threadCloseFollowup.id));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadArchive = routeParams(path, '/api/v1/threads/:id/archive');
    if (threadArchive && method === 'POST') {
      try {
        const guarded = headerValue(request.headers, 'x-zcc-guarded-cleanup') === '1';
        const ok =
          (await archiveConversation(ctx, threadArchive.id, { skipEnvironmentCleanup: guarded })) ||
          (!guarded && await archiveThread(ctx, threadArchive.id));
        if (!ok) {
          sendJson(response, 404, { error: 'unknown-thread', message: 'thread is not registered' });
          return true;
        }
        sendJson(response, 200, { ok: true, threadId: threadArchive.id });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadUnarchive = routeParams(path, '/api/v1/threads/:id/unarchive');
    if (threadUnarchive && method === 'POST') {
      try {
        const thread = await unarchiveConversation(ctx, threadUnarchive.id);
        sendJson(response, 200, { ok: true, thread: conversationThreadView(ctx, thread) });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadGoalClear = routeParams(path, '/api/v1/threads/:id/goal/clear');
    if (threadGoalClear && method === 'POST') {
      try {
        sendJson(response, 200, await clearConversationGoal(ctx, threadGoalClear.id));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const threadEditMessage = routeParams(path, '/api/v1/threads/:id/edit-message');
    if (threadEditMessage && method === 'POST') {
      const parsed = editMessageRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendJson(response, 400, { error: 'invalid-input', message: 'invalid edit-message request' });
        return true;
      }
      try {
        sendJson(response, 200, await editConversationMessage(ctx, threadEditMessage.id, parsed.data));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, {
            ok: false,
            code: error.code,
            error: error.code,
            message: error.message
          });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const projectAttachmentUpload = routeParams(path, '/api/v1/projects/:id/attachments');
    if (projectAttachmentUpload && method === 'POST') {
      const project = ctx.toProjects().find((row) => row.id === projectAttachmentUpload.id);
      if (!project) {
        sendJson(response, 404, { error: 'unknown-project', message: 'project is not registered' });
        return true;
      }
      const contentType = headerValue(request.headers, 'content-type') ?? '';
      if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
        sendJson(response, 415, { error: 'content-type must be multipart/form-data' });
        return true;
      }
      try {
        const body = await readVoiceBody(request, PROMPT_ATTACHMENT_MAX_BYTES + 64 * 1024);
        const form = parseMultipartVoiceForm(body, contentType);
        if (!form.file) {
          sendJson(response, 400, { error: 'invalid_request', message: 'Attachment file is required' });
          return true;
        }
        const uploaded = await storeAttachment(ctx.dataDir, project.id, {
          name: form.file.filename,
          type: form.file.mimeType,
          size: form.file.bytes.byteLength,
          arrayBuffer: async () => {
            const source = form.file!.bytes;
            const copy = new ArrayBuffer(source.byteLength);
            new Uint8Array(copy).set(source);
            return copy;
          }
        });
        sendJson(response, 201, uploaded);
      } catch (error) {
        if (error instanceof ProjectAttachmentError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        if (error && typeof error === 'object' && 'status' in error && typeof (error as { status: unknown }).status === 'number') {
          const status = error as { status: number; code?: string; message?: string };
          sendJson(response, status.status, {
            error: status.code ?? 'invalid_request',
            message: status.message ?? (error instanceof Error ? error.message : String(error))
          });
          return true;
        }
        throw error;
      }
      return true;
    }

    const projectAttachmentContent = routeParams(path, '/api/v1/projects/:id/attachments/content');
    if (projectAttachmentContent && method === 'GET') {
      const project = ctx.toProjects().find((row) => row.id === projectAttachmentContent.id);
      if (!project) {
        sendJson(response, 404, { error: 'unknown-project', message: 'project is not registered' });
        return true;
      }
      const attachmentPath = requestUrl.searchParams.get('path') ?? '';
      if (!attachmentPath) {
        sendJson(response, 400, { error: 'invalid_request', message: 'path is required' });
        return true;
      }
      try {
        const attachment = await readAttachment(ctx.dataDir, project.id, attachmentPath);
        sendBytes(response, 200, attachment.content, {
          'cache-control': 'private, max-age=31536000, immutable',
          'content-type': attachment.mimeType ?? 'application/octet-stream',
          etag: attachment.etag
        });
      } catch (error) {
        if (error instanceof ProjectAttachmentError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        throw error;
      }
      return true;
    }

    const nativeCapabilities = routeParams(path, '/api/v1/projects/:id/native-capabilities');
    if ((nativeCapabilities || path === '/api/v1/skills/native-capabilities') && method === 'GET') {
      try {
        sendJson(response, 200, await listNativeCapabilities(ctx, {
          projectId: nativeCapabilities?.id,
          providerId: requestUrl.searchParams.get('providerId') ?? undefined,
          hostId: requestUrl.searchParams.get('hostId') ?? undefined,
          environmentId: requestUrl.searchParams.get('environmentId') ?? undefined
        }));
      } catch (error) { sendHostFailure(response, error); }
      return true;
    }

    const projectCommands = routeParams(path, '/api/v1/projects/:id/commands');
    if (projectCommands && method === 'GET') {
      sendJson(response, 200, {
        commands: [
          ...listThreadProviders().flatMap((provider) =>
            (provider.composerActions ?? []).map((name) => ({
              id: `${provider.id}:${name}`,
              name: `/${name}`,
              providerId: provider.id,
              description: `${provider.displayName} ${name}`
            }))
          ),
          ...pluginSkillCommandRows(pluginSnapshot(ctx.plugins))
        ]
      });
      return true;
    }

    const projectContent = routeParams(path, '/api/v1/projects/:id/files/content');
    if (projectContent && method === 'PUT') {
      try {
        const body = await readJsonBody(request) as Record<string, unknown>;
        const { scope, location } = projectLocation(ctx, projectContent.id, requestUrl.searchParams);
        if (!body || Object.keys(body).some(key => !['path', 'content', 'expectedSha256', 'sourceId'].includes(key)) ||
            (!requestUrl.searchParams.has('hostId') && !scope.environmentId) || body.sourceId !== location.sourceId) {
          throw new ProjectFsError(409, 'checkout-changed', 'Read the file on the requested machine or environment before saving.');
        }
        const file = projectRelativePath(location.root, body.path);
        const result = await mutateProjectFile(ctx, { operation: 'write', scope, path: file,
          content: body.content, expectedSha256: body.expectedSha256 },
          location.sourceId === `original:${scope.projectId}` ? null : location.sourceId);
        sendJson(response, result.ok ? 200 : 409, { ...result, location });
      } catch (error) { sendHostFailure(response, error); }
      return true;
    }
    if (projectContent && method === 'GET') {
      try {
        const { scope, location } = projectLocation(ctx, projectContent.id, requestUrl.searchParams);
        const paths = requestUrl.searchParams.getAll('path');
        const file = projectRelativePath(location.root, paths.length === 1 ? paths[0] : undefined);
        const result = await readProjectFile(ctx, file, scope);
        sendJson(response, result.ok ? 200 : 404, { ...result, location });
      } catch (error) { sendHostFailure(response, error); }
      return true;
    }

    const projectPaths = routeParams(path, '/api/v1/projects/:id/paths');
    if (projectPaths && method === 'GET') {
      try {
        const limitRaw = requestUrl.searchParams.get('limit');
        const parsedLimit = limitRaw ? Number(limitRaw) : undefined;
        const { scope, location } = projectLocation(ctx, projectPaths.id, requestUrl.searchParams);
        const result = await listProjectPaths(ctx, projectPaths.id, {
          ...scope,
          query: requestUrl.searchParams.get('query') ?? requestUrl.searchParams.get('q') ?? undefined,
          limit: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
          includeFiles: requestUrl.searchParams.get('includeFiles') !== 'false',
          includeDirectories: requestUrl.searchParams.get('includeDirectories') !== 'false'
        });
        sendJson(response, 200, { ...result, location });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    const projectEnvironments = routeParams(path, '/api/v1/projects/:id/environments');
    if (projectEnvironments && method === 'GET') {
      sendJson(response, 200, {
        environments: listProjectEnvironments(ctx, projectEnvironments.id, requestUrl.searchParams.get('hostId') ?? undefined)
      });
      return true;
    }
    if (projectEnvironments && method === 'POST') {
      const body = (await readJsonBody(request)) as Record<string, unknown>;
      if (body?.folder !== undefined) {
        try {
          const environment = await attachProjectFolder(ctx, projectEnvironments.id, body);
          sendJson(response, 201, { ok: true, environment });
        } catch (error) { sendHostFailure(response, error); }
        return true;
      }
      if (body.hostId !== undefined && (typeof body.hostId !== 'string' || !body.hostId.trim())) {
        sendJson(response, 400, { ok: false, code: 'invalid-host', message: 'Choose a valid machine.' });
        return true;
      }
      const parsed = spawnEnvironmentChoiceSchema.safeParse(body.workspace ?? body.environment);
      if (!parsed.success) {
        sendJson(response, 400, { ok: false, code: 'invalid-environment', message: 'environment choice is invalid' });
        return true;
      }
      try {
        const environment = await provisionProjectEnvironment(ctx, {
          projectId: projectEnvironments.id,
          hostId: typeof body.hostId === 'string' ? body.hostId : undefined,
          choice: parsed.data,
          checkout: body.checkout && typeof body.checkout === 'object'
            ? body.checkout as { kind: 'existing'; name: string } | { kind: 'new'; name: string; baseBranch: string }
            : undefined
        });
        sendJson(response, 201, { ok: true, environment });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const projectProcessKill = routeParams(path, '/api/v1/projects/:id/processes/kill');
    if (projectProcessKill && method === 'POST') {
      try {
        sendJson(response, 200, await killWorkspaceProcesses(
          ctx,
          { kind: 'project', projectId: projectProcessKill.id },
          await readJsonBody(request)
        ));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const projectProcesses = routeParams(path, '/api/v1/projects/:id/processes');
    if (projectProcesses && method === 'GET') {
      try {
        sendJson(response, 200, await listWorkspaceProcesses(ctx, { kind: 'project', projectId: projectProcesses.id }));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const envProcessKill = routeParams(path, '/api/v1/environments/:id/processes/kill');
    if (envProcessKill && method === 'POST') {
      try {
        sendJson(response, 200, await killWorkspaceProcesses(
          ctx,
          { kind: 'environment', environmentId: envProcessKill.id },
          await readJsonBody(request)
        ));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const envProcesses = routeParams(path, '/api/v1/environments/:id/processes');
    if (envProcesses && method === 'GET') {
      try {
        sendJson(response, 200, await listWorkspaceProcesses(ctx, { kind: 'environment', environmentId: envProcesses.id }));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const envStatus = routeParams(path, '/api/v1/environments/:id/status');
    if (envStatus && method === 'GET') {
      try {
        sendJson(response, 200, await environmentStatus(ctx, envStatus.id));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const envDiffFiles = routeParams(path, '/api/v1/environments/:id/diff/files');
    if (envDiffFiles && method === 'GET') {
      try {
        const raw = requestUrl.searchParams.get('target');
        const target = raw ? JSON.parse(raw) : undefined;
        sendJson(response, 200, await environmentDiffFiles(ctx, envDiffFiles.id, target));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const envDiffPatch = routeParams(path, '/api/v1/environments/:id/diff/patch');
    if (envDiffPatch && method === 'POST') {
      try {
        const body = await readJsonBody(request);
        sendJson(response, 200, await environmentDiffPatch(ctx, envDiffPatch.id, body));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const envDiff = routeParams(path, '/api/v1/environments/:id/diff');
    if (envDiff && method === 'GET') {
      try {
        const raw = requestUrl.searchParams.get('target');
        const target = raw ? JSON.parse(raw) : undefined;
        sendJson(response, 200, await environmentDiff(ctx, envDiff.id, target));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const envPr = routeParams(path, '/api/v1/environments/:id/pull-request');
    if (envPr && method === 'GET') {
      try {
        sendJson(response, 200, await environmentPullRequest(ctx, envPr.id));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const envActions = routeParams(path, '/api/v1/environments/:id/actions');
    if (envActions && method === 'POST') {
      try {
        const body = await readJsonBody(request);
        sendJson(response, 200, await runEnvironmentAction(ctx, envActions.id, body));
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const envDestroy = routeParams(path, '/api/v1/environments/:id');
    if (envDestroy && method === 'DELETE') {
      try {
        await destroyEnvironment(ctx, envDestroy.id, { requireClean: headerValue(request.headers, 'x-zcc-guarded-cleanup') === '1' });
        sendJson(response, 200, { ok: true, environmentId: envDestroy.id });
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const envCancel = routeParams(path, '/api/v1/environments/:id/provision/cancel');
    if (envCancel && method === 'POST') {
      const environment = getEnvironment(ctx.db, envCancel.id);
      if (!environment) {
        sendJson(response, 404, { ok: false, code: 'unknown-environment', message: 'environment is not registered' });
        return true;
      }
      if (environment.status !== 'provisioning') {
        sendJson(response, 409, { ok: false, code: 'not-provisioning', message: 'environment is not provisioning' });
        return true;
      }
      try {
        await ctx.hostHub.callHostOnlineRpc({
          hostId: environment.hostId,
          command: { type: 'environment.provision.cancel', environmentId: environment.id }
        });
        sendJson(response, 200, { ok: true, environmentId: environment.id, cancelled: true });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    const projectBranches = routeParams(path, '/api/v1/projects/:id/branches');
    if (projectBranches && method === 'GET') {
      const project = ctx.toProjects().find((row) => row.id === projectBranches.id);
      if (!project || !project.path) {
        sendJson(response, 404, { error: 'unknown-project', message: 'project is not registered' });
        return true;
      }
      try {
        const { scope, location, workspaceProvisionType } = projectLocation(ctx, project.id, requestUrl.searchParams);
        await verifyFileCheckout(ctx, scope);
        const { hostId } = scope;
        const result = await ctx.hostHub.callHostOnlineRpc<{ branches: string[]; truncated: boolean }>({
          hostId,
          command: {
            type: 'host.list_branches',
            workspacePath: location.root,
            workspaceProvisionType,
            limit: 200
          }
        });
        sendJson(response, 200, { ...result, location });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/projects/clone-root' && method === 'GET') {
      const selectedHostId = requestUrl.searchParams.get('hostId');
      if (selectedHostId && selectedHostId !== getPrimaryHost(ctx.db)?.id) {
        try {
          const hostId = resolveProjectHost(ctx, selectedHostId);
          const result = await ctx.hostHub.callHostOnlineRpc<{ path: string }>({ hostId,
            command: { type: 'project.clone_default_path', projectSlug: 'project' } });
          sendJson(response, 200, { path: (win32.isAbsolute(result.path) ? win32 : posix).dirname(result.path) });
        } catch (error) { sendHostFailure(response, error); }
      } else sendJson(response, 200, { path: resolveCloneRoot(ctx) });
      return true;
    }

    if (path === '/api/v1/projects/clone' && method === 'POST') {
      const body = (await readJsonBody(request)) as {
        url?: unknown;
        name?: unknown;
        hostId?: unknown;
        targetPath?: unknown;
      };
      if (typeof body.url !== 'string' || body.url.trim().length === 0) {
        sendJson(response, 400, { ok: false, code: 'invalid-url', message: 'url is required' });
        return true;
      }
      try {
        const normalized = normalizeRepoUrl(body.url);
        const slug = typeof body.name === 'string' && body.name.trim()
          ? body.name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || normalized.repoName
          : normalized.repoName;
        // The default clone root belongs to the primary machine. Connecting
        // another daemon must neither make local imports ambiguous nor move
        // that local destination onto the remaining remote when primary is off.
        const hostId = resolveProjectHost(ctx, typeof body.hostId === 'string' && body.hostId ? body.hostId : undefined);
        const host = getHost(ctx.db, hostId);
        // A remote's default is resolved by that daemon, never by joining the
        // primary machine's clone root onto a remote command.
        const targetPath = typeof body.targetPath === 'string' && (isAbsolute(body.targetPath) || win32.isAbsolute(body.targetPath))
          ? body.targetPath : host?.isPrimary ? join(resolveCloneRoot(ctx), slug) : undefined;
        const cloned = await ctx.hostHub.callHostOnlineRpc<{ path: string; gitRemoteUrl: string | null }>({
          hostId,
          command: {
            type: 'project.clone',
            remoteUrl: normalized.cloneUrl,
            projectSlug: slug,
            ...(targetPath ? { targetPath } : {})
          },
          timeoutMs: 20 * 60 * 1000
        });
        // Absent hostId means primary (this machine). Match local folder add:
        // only persist hostId for non-primary enrolled hosts.
        const persistHostId = host && !host.isPrimary ? hostId : undefined;
        const project = await ctx.projects.add(
          cloned.path,
          persistHostId ? { hostId: persistHostId } : undefined
        );
        void ctx.remoteProjectReconciler?.request();
        ctx.hub.emit('projects:changed', ctx.toProjects());
        sendJson(response, 201, { ok: true, project, path: cloned.path, gitRemoteUrl: cloned.gitRemoteUrl });
      } catch (error) {
        if (error instanceof Error && /Enter a repository URL|Invalid repository URL|URL too long/.test(error.message)) {
          sendJson(response, 400, { ok: false, code: 'invalid-url', message: error.message });
          return true;
        }
        if (error && typeof error === 'object' && 'code' in error && (error as { code: string }).code === 'clone_target_exists') {
          sendJson(response, 409, {
            ok: false,
            code: 'DEST_EXISTS',
            message: error instanceof Error ? error.message : 'clone target already exists',
            path: 'path' in error && typeof error.path === 'string' ? error.path : undefined
          });
          return true;
        }
        sendHostFailure(response, error);
      }
      return true;
    }

    const viewPage = routeParams(path, '/api/v1/view-pages/:id');
    const buildViewPage = routeParams(path, '/api/v1/view-pages/:id/build');
    if ((path === '/api/v1/view-pages' && (method === 'POST' || method === 'GET')) || (viewPage && method === 'GET') || (buildViewPage && method === 'POST')) {
      if (method === 'POST' && (request.headers['x-zcc-caller-session-id'] !== undefined || request.headers['x-zcc-caller-credential'] !== undefined)) {
        sendJson(response, 403, { code: 'FORBIDDEN_AGENT', message: 'Create personal pages from the view editor.' });
      } else if (buildViewPage && method === 'POST') {
        const body = await readJsonBody(request);
        try {
          sendJson(response, 200, await startAuthoredPageBuild(ctx, buildViewPage.id!, request.socket.localPort, body ?? {}));
        } catch (error) {
          sendJson(response, error instanceof PageBuildConflict ? 409 : 400, {
            error: error instanceof Error ? error.message : 'Could not start the page builder.'
          });
        }
      } else if (method === 'POST') {
        const body = await readJsonBody(request) as { name?: unknown; requestId?: unknown } | null;
        try { sendJson(response, 201, await createAuthoredPage(ctx, body?.name, body?.requestId)); }
        catch (error) { sendJson(response, 400, { error: error instanceof Error ? error.message : 'Could not create a page.' }); }
      } else if (viewPage) {
        const page = await getAuthoredPage(ctx, viewPage.id!);
        const port = request.socket.localPort;
        // The author runs on this host. Derive its loopback port from the
        // accepted socket, never a caller-provided Host or forwarding header.
        const builderTarget = port ? { port, instanceId: ctx.productInstanceId } : undefined;
        sendJson(response, page ? 200 : 404, page ? { ...page, builderTarget } : { error: 'This authored page is unavailable.' });
      } else {
        sendJson(response, 200, { pages: await listAuthoredPages(ctx) });
      }
      return true;
    }

    if (path === '/api/v1/plugins' && method === 'GET') {
      sendJson(response, 200, { plugins: ctx.plugins?.list() ?? [] });
      return true;
    }

    if (path === '/api/v1/plugin-apps' && method === 'GET') {
      // A standalone renderer can connect before installed plugins contribute their pages.
      // If activation outlasts the bounded wait, plugin-apps:changed delivers the update.
      await waitForPluginStartup();
      const apps = typeof ctx.plugins?.snapshot === 'function'
        ? ctx.plugins.snapshot().map(toPluginAppSnapshot)
        : [];
      sendJson(response, 200, { apps });
      return true;
    }

    if (path === '/api/v1/plugin-apps/updates' && method === 'GET') {
      if (!ctx.plugins) {
        sendJson(response, 503, { error: 'plugin host is unavailable' });
        return true;
      }
      sendJson(response, 200, { updates: await ctx.plugins.checkUpdates() });
      return true;
    }

    if (path === '/api/v1/plugin-apps/update-all' && method === 'POST') {
      if (!ctx.plugins) { sendJson(response, 503, { error: 'plugin host is unavailable' }); return true; }
      sendJson(response, 200, { ok: true, value: await ctx.plugins.applyAllUpdates() });
      return true;
    }

    if (path === '/api/v1/plugin-apps/recovery' && method === 'GET') {
      if (!ctx.plugins) { sendJson(response, 503, { error: 'plugin host is unavailable' }); return true; }
      sendJson(response, 200, ctx.plugins.recoveryStatus());
      return true;
    }
    if (path === '/api/v1/plugin-apps/hard-reload' && method === 'POST') {
      if (!ctx.plugins) { sendJson(response, 503, { error: 'plugin host is unavailable' }); return true; }
      sendJson(response, 202, await ctx.plugins.hardReload());
      return true;
    }

    const pluginAppEnable = routeParams(path, '/api/v1/plugin-apps/:id/enable');
    if (pluginAppEnable && method === 'POST') {
      await handlePluginAppEnabled(response, ctx, pluginAppEnable.id, true);
      return true;
    }
    const pluginAppDisable = routeParams(path, '/api/v1/plugin-apps/:id/disable');
    if (pluginAppDisable && method === 'POST') {
      await handlePluginAppEnabled(response, ctx, pluginAppDisable.id, false);
      return true;
    }
    const pluginAppUpdate = routeParams(path, '/api/v1/plugin-apps/:id/update');
    if (pluginAppUpdate && method === 'POST') {
      if (!ctx.plugins) {
        sendJson(response, 503, { error: 'plugin host is unavailable' });
        return true;
      }
      try {
        await ctx.plugins.applyUpdate(pluginAppUpdate.id);
        sendJson(response, 200, { ok: true as const, value: true as const });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const notFound = /not installed/i.test(message);
        sendJson(response, notFound ? 404 : 400, { error: message });
      }
      return true;
    }
    const pluginAppRemove = routeParams(path, '/api/v1/plugin-apps/:id/remove');
    if (pluginAppRemove && method === 'POST') {
      if (!ctx.plugins) {
        sendJson(response, 503, { error: 'plugin host is unavailable' });
        return true;
      }
      try {
        await ctx.plugins.remove(pluginAppRemove.id);
        sendJson(response, 200, { ok: true as const, value: true as const });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sendJson(response, 400, { error: message });
      }
      return true;
    }
    const pluginAppReload = routeParams(path, '/api/v1/plugin-apps/:id/reload');
    if (pluginAppReload && method === 'POST') {
      if (!ctx.plugins) {
        sendJson(response, 503, { error: 'plugin host is unavailable' });
        return true;
      }
      try {
        await ctx.plugins.reload(pluginAppReload.id);
        sendJson(response, 200, { ok: true as const, value: true as const });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const notFound = /not installed/i.test(message);
        sendJson(response, notFound ? 404 : 400, { error: message });
      }
      return true;
    }
    const pluginAppRpc = routeParams(path, '/api/v1/plugin-apps/:id/rpc');
    if (pluginAppRpc && method === 'POST') {
      await handlePluginAppRpc(request, response, ctx, pluginAppRpc.id);
      return true;
    }
    const pluginAppSettings = routeParams(path, '/api/v1/plugin-apps/:id/settings');
    if (pluginAppSettings && method === 'GET') {
      await handlePluginAppSettingsGet(response, ctx, pluginAppSettings.id, {
        omitSecrets: requestUrl.searchParams.get('secrets') === 'omit'
      });
      return true;
    }
    if (pluginAppSettings && method === 'POST') {
      await handlePluginAppSettingsSet(request, response, ctx, pluginAppSettings.id);
      return true;
    }

    if (path === '/api/v1/marketplaces' && method === 'GET') {
      const listed = ctx.plugins?.listMarketplaces();
      sendJson(response, 200, {
        catalogs: (Array.isArray(listed) ? listed : []).map(toPublicMarketplaceCatalog)
      });
      return true;
    }

    if (path === '/api/v1/marketplaces' && method === 'POST') {
      if (!ctx.plugins) {
        sendJson(response, 503, { error: 'plugin host is unavailable' });
        return true;
      }
      const body = (await readJsonBody(request)) as { source?: unknown };
      const source = typeof body.source === 'string' ? body.source.trim() : '';
      if (!source) {
        sendJson(response, 400, { error: 'source required' });
        return true;
      }
      try {
        sendJson(response, 201, toPublicMarketplaceCatalog(await ctx.plugins.addMarketplace(source)));
      } catch (error) {
        const problem = marketplaceError(error);
        sendJson(response, problem.status, { error: problem.error });
      }
      return true;
    }

    if (path === '/api/v1/marketplaces/refresh' && method === 'POST') {
      if (!ctx.plugins) {
        sendJson(response, 503, { error: 'plugin host is unavailable' });
        return true;
      }
      const body = (await readJsonBody(request)) as { source?: unknown };
      const source = typeof body.source === 'string' ? body.source.trim() : '';
      if (!source) {
        sendJson(response, 400, { error: 'source required' });
        return true;
      }
      try {
        sendJson(response, 200, toPublicMarketplaceCatalog(await ctx.plugins.refreshMarketplace(source)));
      } catch (error) {
        const problem = marketplaceError(error);
        sendJson(response, problem.status, { error: problem.error });
      }
      return true;
    }

    if (path === '/api/v1/marketplaces/remove' && method === 'POST') {
      if (!ctx.plugins) {
        sendJson(response, 503, { error: 'plugin host is unavailable' });
        return true;
      }
      const body = (await readJsonBody(request)) as { source?: unknown };
      const source = typeof body.source === 'string' ? body.source.trim() : '';
      if (!source) {
        sendJson(response, 400, { error: 'source required' });
        return true;
      }
      try {
        const removed = await ctx.plugins.removeMarketplace(source);
        if (!removed) {
          sendJson(response, 404, { error: 'marketplace not found' });
          return true;
        }
        sendJson(response, 200, { ok: true as const });
      } catch (error) {
        const problem = marketplaceError(error);
        sendJson(response, problem.status, { error: problem.error });
      }
      return true;
    }

    if (path === '/api/v1/starters' && method === 'GET') {
      // Only a registered project id reaches plugin callbacks; anything else is treated as none.
      const requested = requestUrl.searchParams.get('projectId');
      const projectId = requested && ctx.projects.list().some((project) => project.id === requested) ? requested : null;
      const starters = typeof ctx.plugins?.conversationStarters === 'function'
        ? await ctx.plugins.conversationStarters({ projectId, refresh: requestUrl.searchParams.get('refresh') === '1' })
        : [];
      sendJson(response, 200, { starters, updatedAt: Date.now() });
      return true;
    }

    if (path === '/api/v1/plugins/contributions' && method === 'GET') {
      sendJson(response, 200, {
        cliCommands: typeof ctx.plugins?.cliContributions === 'function'
          ? ctx.plugins.cliContributions()
          : [],
        mentionProviders: typeof ctx.plugins?.mentionProviders === 'function'
          ? ctx.plugins.mentionProviders()
          : [],
        themes: typeof ctx.plugins?.snapshot === 'function'
          ? (ctx.plugins.snapshot() ?? []).flatMap((row) => ('themes' in row ? row.themes ?? [] : []))
          : [],
        pluginSkills: enabledPluginSkillCatalog(pluginSnapshot(ctx.plugins))
      });
      return true;
    }

    const pluginCli = path.match(/^\/api\/v1\/plugins\/([^/]+)\/cli$/);
    if (pluginCli && method === 'POST') {
      const pluginId = decodeURIComponent(pluginCli[1]!);
      if (!ctx.plugins) {
        sendJson(response, 503, { ok: false, code: 'plugin-host-unavailable', message: 'plugin host is unavailable' });
        return true;
      }
      const body = (await readJsonBody(request)) as {
        argv?: unknown;
        projectId?: unknown;
        threadId?: unknown;
        cwd?: unknown;
      };
      const argv = Array.isArray(body?.argv) ? body.argv.map((item) => String(item)) : [];
      const context = {
        ...(typeof body?.projectId === 'string' ? { projectId: body.projectId } : {}),
        ...(typeof body?.threadId === 'string' ? { threadId: body.threadId } : {}),
        ...(typeof body?.cwd === 'string' ? { cwd: body.cwd } : {})
      };
      try {
        sendJson(response, 200, await ctx.plugins.runCliCommand(pluginId, argv, context));
      } catch (error) {
        sendJson(response, 404, {
          ok: false,
          code: 'plugin-cli-missing',
          message: error instanceof Error ? error.message : String(error)
        });
      }
      return true;
    }

    const pluginTabAvailability = path.match(/^\/api\/v1\/plugins\/([^/]+)\/project-tab-availability$/);
    if (pluginTabAvailability && method === 'POST') {
      const pluginId = decodeURIComponent(pluginTabAvailability[1]!);
      if (!ctx.plugins) {
        sendJson(response, 503, { ok: false, code: 'plugin-host-unavailable', message: 'plugin host is unavailable' });
        return true;
      }
      const body = (await readJsonBody(request)) as { tabId?: unknown; projectId?: unknown };
      const tabId = typeof body?.tabId === 'string' ? body.tabId.trim() : '';
      const projectId = typeof body?.projectId === 'string' ? body.projectId.trim() : '';
      if (!tabId || !projectId) {
        sendJson(response, 400, { ok: false, code: 'invalid-request', message: 'tabId and projectId are required' });
        return true;
      }
      sendJson(response, 200, await ctx.plugins.evaluateProjectTabAvailability({ pluginId, tabId, projectId }));
      return true;
    }

    const pluginHttp = path.match(/^\/api\/v1\/plugins\/([^/]+)\/http(\/.*)$/);
    if (pluginHttp && ctx.plugins) {
      const pluginId = decodeURIComponent(pluginHttp[1]!);
      const routePath = pluginHttp[2]!;
      const httpMethod = method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      if (httpMethod === 'GET' || httpMethod === 'POST' || httpMethod === 'PUT' || httpMethod === 'PATCH' || httpMethod === 'DELETE') {
        const query: Record<string, string> = {};
        requestUrl.searchParams.forEach((value, key) => {
          query[key] = value;
        });
        let body: unknown = undefined;
        let rawBody: Uint8Array | undefined;
        if (httpMethod !== 'GET') {
          try { ({ body, rawBody } = await readPluginHttpBody(request)); }
          catch (error) {
            sendJson(response, error instanceof PluginHttpBodyTooLarge ? 413 : 400, { error: error instanceof Error ? error.message : 'invalid plugin request body' });
            return true;
          }
        }
        try {
          const result = await ctx.plugins.dispatchHttp(pluginId, {
            method: httpMethod,
            path: routePath,
            query,
            body,
            ...(rawBody ? { rawBody } : {}),
            headers: Object.fromEntries(Object.entries(request.headers).flatMap(([key, value]) => typeof value === 'string' ? [[key, value]] : []))
          });
          const status = result.status ?? 200;
          if (result.json !== undefined) {
            sendJson(response, status, result.json);
          } else {
            response.writeHead(status, result.headers ?? { 'content-type': 'text/plain; charset=utf-8' });
            response.end(result.body ?? '');
          }
        } catch (error) {
          sendJson(response, 404, {
            ok: false,
            code: 'plugin-http-missing',
            message: error instanceof Error ? error.message : String(error)
          });
        }
        return true;
      }
    }

    if (path === '/api/v1/extensions' && method === 'GET') {
      sendJson(response, 200, { extensions: [] });
      return true;
    }

    if (path === '/api/v1/mcp' && method === 'GET') {
      sendJson(response, 200, { servers: [] });
      return true;
    }

    if (path === '/api/v1/agents' && method === 'GET') {
      sendJson(response, 200, { agents: [], messages: [] });
      return true;
    }

    if (path === '/api/v1/agent-status' && method === 'GET') {
      sendJson(response, 200, { byId: {} });
      return true;
    }

    if (path === '/api/v1/terminals' && method === 'GET') {
      sendJson(response, 200, {
        sessions: [...ctx.terminalSessions.values()].map(publicTerminal)
      });
      return true;
    }

    if (path === '/api/v1/terminals' && method === 'POST') {
      const body = (await readJsonBody(request)) as CreateTerminalRequest & { command?: unknown; leaseOwner?: unknown };
      if (typeof body?.projectId !== 'string' || body.projectId.length === 0) {
        sendJson(response, 400, { ok: false, code: 'invalid-project', message: 'projectId is required' });
        return true;
      }
      const project = ctx.projects.list().find((row) => row.id === body.projectId);
      if (!project) {
        sendJson(response, 404, { ok: false, code: 'unknown-project', message: 'project is not registered' });
        return true;
      }
      if (project.remote) {
        sendJson(response, 403, {
          ok: false,
          code: 'remote-unsupported',
          message: 'remote launches are not authorized on the loopback API'
        });
        return true;
      }
      let cwd: string;
      let terminalRoot: string | undefined;
      let executionHostId: string | undefined;
      let workspaceEnvironmentId: string | undefined;
      const implicitSource = body.hostId === undefined && body.workspace?.kind !== 'reuse'
        ? project.defaultSourceId : undefined;
      if (body.projectSourceId !== undefined &&
          (typeof body.projectSourceId !== 'string' || body.projectSourceId !== implicitSource)) {
        sendJson(response, 409, { ok: false, code: 'checkout-changed', message: 'The default checkout changed. Choose a location again.' });
        return true;
      }
      const workspaceChoice = body.workspace === undefined
        ? undefined
        : spawnEnvironmentChoiceSchema.safeParse(body.workspace);
      if (workspaceChoice && !workspaceChoice.success) {
        sendJson(response, 400, { ok: false, code: 'invalid-environment', message: 'environment choice is invalid' });
        return true;
      }
      if ((workspaceChoice?.data?.kind === 'reuse' && body.isolateScratch) ||
          'environmentId' in body || 'environment' in body || 'folder' in body) {
        sendJson(response, 400, { ok: false, code: 'invalid-environment', message: 'Use workspace reuse alone to select a folder.' });
        return true;
      }
      const owner = body.leaseOwner === undefined ? undefined : leaseOwner.safeParse(body.leaseOwner);
      if (owner) {
        const thread = owner.success && getConversationThread(ctx.db, owner.data.threadId);
        if (!thread || !localController(request, path) || thread.archivedAt !== null || thread.originPluginId !== 'sdk'
          || thread.projectId !== project.id || thread.hostId !== project.hostId || body.hostId !== thread.hostId
          || workspaceChoice?.data?.kind !== 'reuse' || thread.environmentId !== workspaceChoice.data.environmentId
          || body.command !== undefined || body.cwd !== undefined || body.isolateScratch || body.profile !== 'shell') {
          sendJson(response, 403, { ok: false, code: 'invalid-lease', message: 'Cannot bind this terminal' });
          return true;
        }
      }
      try {
        if (body.hostId !== undefined || project.hostId || project.defaultSourceId !== undefined || workspaceChoice?.data?.kind === 'reuse') {
          if (body.hostId !== undefined && (typeof body.hostId !== 'string' || !body.hostId)) throw new ThreadCreateError(400, 'invalid-host', 'hostId is required');
          const environment = await provisionProjectEnvironment(ctx, {
            projectId: project.id, hostId: body.hostId,
            choice: body.isolateScratch ? { kind: 'personal' } : workspaceChoice?.data ?? { kind: 'unmanaged' }
          });
          if (!environment.path) throw new ThreadCreateError(409, 'environment-unavailable', 'The selected checkout is unavailable');
          executionHostId = environment.hostId;
          terminalRoot = environment.path;
          cwd = body.cwd ?? terminalRoot;
          if (typeof cwd !== 'string' || !posix.isAbsolute(cwd) || /[\x00-\x1f]/.test(cwd)) throw new ThreadCreateError(403, 'cwd-escape', 'cwd must be inside the selected checkout');
          const rel = posix.relative(terminalRoot, cwd);
          if (rel === '..' || rel.startsWith('../') || posix.isAbsolute(rel)) throw new ThreadCreateError(403, 'cwd-escape', 'cwd must be inside the selected checkout');
          workspaceEnvironmentId = environment.id;
        } else if (workspaceChoice?.data && workspaceChoice.data.kind !== 'unmanaged' && !body.isolateScratch) {
          if (!statSync(project.path).isDirectory()) throw new Error('not a directory');
          const environment = await provisionProjectEnvironment(ctx, {
            projectId: project.id,
            hostId: typeof body.hostId === 'string' ? body.hostId : undefined,
            choice: workspaceChoice.data
          });
          if (!environment.path) {
            sendJson(response, 500, { ok: false, code: 'workspace-provision-failed', message: 'environment path is missing after provision' });
            return true;
          }
          const confined = confineCwd(ctx, project.path, environment.path);
          if (!confined) {
            sendJson(response, 403, {
              ok: false,
              code: 'cwd-escape',
              message: 'provisioned workspace is outside the authorized roots'
            });
            return true;
          }
          cwd = confined;
          workspaceEnvironmentId = environment.id;
        } else {
          if (!statSync(project.path).isDirectory()) throw new Error('not a directory');
          const confined = confineCwd(ctx, project.path, body.cwd);
          if (!confined) {
            sendJson(response, 403, {
              ok: false,
              code: 'cwd-escape',
              message: 'cwd is outside the registered project'
            });
            return true;
          }
          cwd = confined;
        }
      } catch (error) {
        if (error instanceof ThreadCreateError) {
          sendJson(response, error.status, { ok: false, code: error.code, message: error.message });
          return true;
        }
        sendJson(response, 403, {
          ok: false,
          code: 'cwd-escape',
          message: 'project path is not a confined directory'
        });
        return true;
      }
      if (ctx.hostHub.connectedHostIds().length === 0) {
        sendJson(response, 502, {
          ok: false,
          code: 'host_disconnected',
          message: 'Host is not connected'
        });
        return true;
      }
      try {
        const hostId = ctx.hostHub.resolveHostId(executionHostId ?? project.hostId ?? getPrimaryHost(ctx.db)?.id);
        if (implicitSource !== undefined || workspaceChoice?.data?.kind === 'reuse' ||
            (workspaceEnvironmentId && project.sources?.some(source => source.hostId === hostId))) {
          // Recheck after provisioning, then register synchronously so removal sees the starting terminal.
          try { await ctx.verifyCheckout(project.id, hostId, implicitSource, workspaceEnvironmentId); }
          catch {
            sendJson(response, 409, { ok: false, code: 'checkout-changed', message: 'Checkout unavailable. Choose a location again.' });
            return true;
          }
        }
        const sessionId = randomUUID();
        const cols = typeof body.cols === 'number' ? body.cols : 80;
        const rows = typeof body.rows === 'number' ? body.rows : 24;
        const launchCommand = launchStringFromBody(body);
        const title = typeof body.title === 'string' && body.title.length > 0
          ? body.title
          : (launchCommand ?? 'Terminal');
        const record: ProductTerminalRecord = {
          id: sessionId,
          projectId: project.id,
          title,
          profile: (typeof body.profile === 'string' ? body.profile : 'shell') as LaunchProfileId,
          cwd,
          status: 'starting',
          createdAt: Date.now(),
          hostId,
          daemonInstanceId: ctx.hostHub.getSession(hostId)?.instanceId,
          ...(workspaceEnvironmentId ? { workspaceEnvironmentId } : {}),
          ...(launchCommand ? { launchCommand } : {})
        };
        registerProductTerminal(ctx.terminalSessions, record);
        try {
          const started = await ctx.hostHub.callHostOnlineRpc<{
          sessionId: string;
          started: true;
          pid?: number;
        }>({
          hostId,
          command: {
            type: 'terminal.start',
            ...(owner?.success ? { leaseOwner: owner.data } : {}),
            sessionId,
            root: terminalRoot ?? realpathSync(cwd),
            cwd,
            cols,
            rows,
            ...(launchCommand ? { command: launchCommand } : {})
          }
        });
          record.pid = started.pid;
          if (record.status === 'starting') record.status = 'running';
          ctx.terminalSessions.set(sessionId, record);
        } catch (error) {
          await recoverFailedTerminalStart(record, () => ctx.hostHub.callHostOnlineRpc({
            hostId, command: { type: 'terminal.stop', sessionId }, timeoutMs: 5_000
          }));
          ctx.terminalSessions.set(sessionId, record);
          ctx.hub.emit('terminals:updated', publicTerminal(record));
          throw error;
        }

        ctx.hub.emit('terminals:updated', publicTerminal(record));
        sendJson(response, 201, { ok: true, value: publicTerminal(record) });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    const terminalOutput = routeParams(path, '/api/v1/terminals/:id/output');
    if (terminalOutput && method === 'GET') {
      const session = requireTerminalSession(ctx, terminalOutput.id);
      if (!session) {
        sendJson(response, 404, { ok: false, code: 'unknown-session', message: 'terminal is not registered' });
        return true;
      }
      const tailRaw = requestUrl.searchParams.get('tailBytes');
      let tailBytes: number | undefined;
      if (tailRaw !== null && tailRaw !== '') {
        const parsed = Number(tailRaw);
        if (!Number.isInteger(parsed) || parsed < 1) {
          sendJson(response, 400, { ok: false, code: 'invalid-tail', message: 'tailBytes must be a positive integer' });
          return true;
        }
        tailBytes = parsed;
      }
      const output = terminalOutputSlice(
        session.outputText !== undefined
          ? { text: session.outputText, truncated: session.outputTruncated ?? false }
          : undefined,
        tailBytes
      );
      const endOffset = session.outputEndOffset ?? session.outputText?.length ?? 0;
      sendJson(response, 200, { ...output, startOffset: endOffset - output.text.length, endOffset });
      return true;
    }

    const terminalById = routeParams(path, '/api/v1/terminals/:id');
    if (terminalById && method === 'GET') {
      const session = requireTerminalSession(ctx, terminalById.id);
      if (!session) {
        sendJson(response, 404, { ok: false, code: 'unknown-session', message: 'terminal is not registered' });
        return true;
      }
      sendJson(response, 200, { session: publicTerminal(session) });
      return true;
    }

    const terminalInput = routeParams(path, '/api/v1/terminals/:id/input');
    if (terminalInput && method === 'POST') {
      const session = requireTerminalSession(ctx, terminalInput.id);
      if (!session) {
        sendJson(response, 404, { ok: false, code: 'unknown-session', message: 'terminal is not registered' });
        return true;
      }
      const body = (await readJsonBody(request)) as { data?: unknown; leaseOwner?: unknown };
      const owner = body?.leaseOwner === undefined ? undefined : leaseOwner.safeParse(body.leaseOwner);
      if (owner && (!owner.success || !localController(request, path))) {
        sendJson(response, 403, { ok: false, code: 'invalid-lease', message: 'Cannot authorize terminal input' });
        return true;
      }
      if (typeof body?.data !== 'string') {
        sendJson(response, 400, { ok: false, code: 'invalid-input', message: 'data is required' });
        return true;
      }
      try {
        await ctx.hostHub.callHostOnlineRpc({
          hostId: session.hostId,
          command: { type: 'terminal.input', sessionId: session.id, data: body.data, ...(owner?.success ? { leaseOwner: owner.data } : {}) }
        });
        sendJson(response, 200, { ok: true });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    const terminalResize = routeParams(path, '/api/v1/terminals/:id/resize');
    if (terminalResize && method === 'POST') {
      const session = requireTerminalSession(ctx, terminalResize.id);
      if (!session) {
        sendJson(response, 404, { ok: false, code: 'unknown-session', message: 'terminal is not registered' });
        return true;
      }
      const body = (await readJsonBody(request)) as { cols?: unknown; rows?: unknown };
      if (typeof body?.cols !== 'number' || typeof body?.rows !== 'number') {
        sendJson(response, 400, { ok: false, code: 'invalid-resize', message: 'cols and rows are required' });
        return true;
      }
      try {
        await ctx.hostHub.callHostOnlineRpc({
          hostId: session.hostId,
          command: {
            type: 'terminal.resize',
            sessionId: session.id,
            cols: body.cols,
            rows: body.rows
          }
        });
        sendJson(response, 200, { ok: true });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    const terminalClose = routeParams(path, '/api/v1/terminals/:id/close');
    if (terminalClose && method === 'POST') {
      const session = requireTerminalSession(ctx, terminalClose.id);
      if (!session) {
        sendJson(response, 404, { ok: false, code: 'unknown-session', message: 'terminal is not registered' });
        return true;
      }
      try {
        await ctx.hostHub.callHostOnlineRpc({
          hostId: session.hostId,
          command: { type: 'terminal.stop', sessionId: session.id }
        });
        session.status = 'exited';
        session.finishedAt = Date.now();
        ctx.terminalSessions.set(session.id, session);
        ctx.hub.emit('terminals:updated', publicTerminal(session));
        scheduleEnvironmentRetire(ctx, session.workspaceEnvironmentId);
        sendJson(response, 200, { ok: true });
      } catch (error) {
        sendHostFailure(response, error);
      }
      return true;
    }

    if (path === '/api/v1/system/execution-options' && method === 'GET') {
      const providerId = requestUrl.searchParams.get('providerId') ?? undefined;
      const streaming = requestUrl.searchParams.get('stream') === '1';
      const providerIds = [...new Set(requestUrl.searchParams.getAll('providerId'))];
      if (streaming && (providerIds.length === 0 || providerIds.length > 16 || providerIds.some((id) => !id))) {
        sendJson(response, 400, { message: 'Supply between 1 and 16 providers' });
        return true;
      }
      const forceRefresh = requestUrl.searchParams.get('refresh') === '1';
      const requestedHostId = requestUrl.searchParams.get('hostId') ?? undefined;
      const projectId = requestUrl.searchParams.get('projectId') ?? undefined;
      const scope = await resolveExecutionOptionsScope({ ctx, projectId, requestedHostId });
      if (!scope.ok) {
        sendJson(response, scope.status, { code: scope.code, message: scope.message });
        return true;
      }
      const discoveryHostId = scope.hostId;
      let availability: Awaited<ReturnType<typeof harnessVerify>> = [];
      let extraInstalled: Record<string, boolean> = {};
      try {
        const [bundle, health] = await Promise.all([
          harnessVerifyBundle(ctx.hostHub, discoveryHostId),
          probeInstalledProviderHealth({
            hub: ctx.hostHub, hostId: discoveryHostId, artifacts: ctx.pluginHostArtifacts
          })
        ]);
        availability = bundle.availability;
        extraInstalled = mergeHealthIntoExtraInstalled(
          bundle.extraInstalled,
          health
        );
      } catch (error) {
        sendHostFailure(response, error);
        return true;
      }
      const discover = async (providerId?: string) => {
        let listed: Awaited<ReturnType<ProductHttpContext['modelCatalogs']['read']>> | null = null;
        let listError: ThreadModelLoadErrorCode | null = null;
        let listErrorDetail: string | null = null;
        // Plugins may unregister between the roster read and discovery. Return
        // that provider's unavailable result without poisoning the whole batch
        // or sending an unregistered provider to the host.
        const provider = providerId ? getThreadProvider(providerId) : undefined;
        if (providerId && provider && !provider.unavailableReason) {
          try {
            const hostId = ctx.hostHub.resolveHostId(discoveryHostId);
            if (forceRefresh) {
              ctx.modelCatalogs.invalidate({ hostId, providerId });
              invalidateHarnessModelCatalog(providerId);
              await ctx.cliAgentOps?.invalidateModelCatalog?.(providerId);
            }
            listed = await ctx.modelCatalogs.read({
              hostId,
              providerId,
              scope: provider?.models?.scope ?? 'workspace',
              refresh: provider?.models?.refresh,
              bridgeLaunch: bridgeLaunchForProvider(providerId, ctx.pluginHostArtifacts),
              ...(scope.cwd ? { cwd: scope.cwd } : {}),
              forceRefresh
            });
            const overlaid = overlayCustomModels(listed, ctx.config.getConfig(), provider);
            listed = { ...listed, ...overlaid };
            listError = listed.modelLoadError?.code ?? null;
            listErrorDetail = listed.modelLoadError?.detail ?? null;
          } catch (error) {
            listed = null;
            listError = classifyModelListError(error);
            listErrorDetail = modelListErrorDetail(error);
          }
        }
        return buildThreadExecutionOptions({ providerServiceTiersDisabled:ctx.config.getConfig().providerServiceTiersDisabled, providerId, availability, extraInstalled, listed, listError, listErrorDetail });
      };
      if (streaming) {
        const stream = beginNdjson(response);
        // One connection, one availability probe, independent provider results.
        // Discovery remains bounded/coalesced in the host and catalog store.
        await Promise.all(providerIds.map(async (id) => {
          const options = await discover(id);
          if (!response.destroyed) stream.write({ providerId: id, options });
        }));
        stream.end();
      } else {
        sendJson(response, 200, await discover(providerId));
      }
      return true;
    }

    if (path === '/api/v1/system/cli-skills' && method === 'GET') {
      const hostIds = requestUrl.searchParams.get('hostIds')?.split(',').map((id) => id.trim()).filter(Boolean);
      try {
        sendJson(response, 200, await cliSkillsStatus(ctx, hostIds));
      } catch (error) {
        sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
      }
      return true;
    }

    if (path === '/api/v1/system/cli-skills/install' && method === 'POST') {
      let body: unknown;
      try {
        body = await readJsonBody(request);
      } catch {
        sendJson(response, 400, { error: 'invalid JSON' });
        return true;
      }
      const parsed = systemInstallCliSkillsRequestSchema.safeParse(body);
      if (!parsed.success) {
        sendJson(response, 400, { error: 'hostIds required' });
        return true;
      }
      try {
        sendJson(response, 200, await installCliSkills(ctx, parsed.data.hostIds));
      } catch (error) {
        sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
      }
      return true;
    }

    if (path === '/api/v1/system/voice-status' && method === 'GET') {
      sendJson(response, 200, await voiceTranscriptionStatus(ctx));
      return true;
    }

    if (path === '/api/v1/system/voice-transcription' && method === 'POST') {
      const contentType = headerValue(request.headers, 'content-type') ?? '';
      // Gate before buffering: with dictation off, a client must not make the
      // server read and parse up to 25MB just to receive a 403.
      if (!ctx.config.getConfig().voiceInputEnabled) {
        sendJson(response, 403, { error: 'voice_disabled', message: 'Voice input is turned off in Settings → Experimental' });
        return true;
      }
      if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
        sendJson(response, 415, { error: 'content-type must be multipart/form-data' });
        return true;
      }
      try {
        const body = await readVoiceBody(request);
        const form = parseMultipartVoiceForm(body, contentType);
        if (!form.file) {
          sendJson(response, 400, { error: 'invalid_request', message: 'Audio file is required' });
          return true;
        }
        const text = await transcribeVoiceOnHost(ctx, {
          bytes: form.file.bytes,
          mimeType: form.file.mimeType,
          filename: form.file.filename,
          prompt: form.prompt
        });
        sendJson(response, 200, { text });
      } catch (error) {
        if (error instanceof VoiceTranscriptionError) {
          sendJson(response, error.status, { error: error.code, message: error.message });
          return true;
        }
        if (error && typeof error === 'object' && 'status' in error && typeof (error as { status: unknown }).status === 'number') {
          const status = error as { status: number; code?: string; message?: string };
          sendJson(response, status.status, {
            error: status.code ?? 'invalid_request',
            message: status.message ?? (error instanceof Error ? error.message : String(error))
          });
          return true;
        }
        throw error;
      }
      return true;
    }

    sendJson(response, 404, { error: 'not found' });
    return true;
  } catch (error) {
    if (isSqliteBusy(error)) {
      response.setHeader('Retry-After', '1');
      sendJson(response, 503, { error: 'database-busy', message: 'Database is busy. Retry shortly.' });
      return true;
    }
    if (error instanceof ConversationHistoryReadLimitError) {
      sendHostFailure(response, error);
      return true;
    }
    sendJson(response, 500, {
      error: error instanceof Error ? error.message : String(error)
    });
    return true;
  }
}

function sendTeamOpResult(
  response: ServerResponse,
  result: { ok: true; value: unknown } | { ok: false; code: string; message: string },
  okStatus: number
): void {
  if (result.ok) {
    sendJson(response, okStatus, { ok: true, value: result.value });
    return;
  }
  const status =
    result.code === 'DISABLED' || result.code === 'CONFLICT' || result.code === 'TERMINAL' || result.code === 'STOP_INCOMPLETE' ? 409
      : result.code === 'NOT_FOUND' || result.code === 'unknown-session' ? 404
        : result.code === 'INVALID' || result.code === 'NO_ORCHESTRATOR' || result.code === 'INVALID_CAPABILITY' ? 400
          : result.code === 'DENIED' ? 409
            : result.code === 'UNAVAILABLE' || result.code === 'host_disconnected' ? 502
              : 400;
  sendJson(response, status, { ok: false, code: result.code, message: result.message });
}

function teamCaller(request: IncomingMessage): ProductTeamCaller | undefined {
  const callerSessionId = boundedHeader(request, 'x-zcc-caller-session-id', TEAM_ID_MAX_CHARS);
  const callerCredential = boundedHeader(request, 'x-zcc-caller-credential', TEAM_ID_MAX_CHARS);
  return callerSessionId || callerCredential ? { callerSessionId, callerCredential } : undefined;
}

function boundedHeader(request: IncomingMessage, name: string, maxChars: number): string | undefined {
  const value = request.headers[name];
  if (typeof value !== 'string' || value.length === 0) return undefined;
  // Presence always keeps caller on non-operator path, even when malformed.
  return value.length <= maxChars ? value : '__invalid_caller__';
}

function sendHostFailure(response: ServerResponse, error: unknown): void {
  if (error instanceof HostUnavailableError) {
    sendJson(response, 503, { ok: false, code: error.code, message: error.message });
    return;
  }
  if (error instanceof AmbiguousHostError) {
    sendJson(response, 409, { ok: false, code: error.code, message: error.message });
    return;
  }
  if (error && typeof error === 'object' && 'status' in error && typeof (error as { status: unknown }).status === 'number') {
    const status = (error as { status: number; code?: string; message?: string });
    sendJson(response, status.status, {
      ok: false,
      code: status.code ?? 'host-error',
      message: status.message ?? (error instanceof Error ? error.message : String(error))
    });
    return;
  }
  if (error && typeof error === 'object' && 'code' in error && (error as { code: string }).code === 'clone_target_exists') {
    sendJson(response, 409, {
      ok: false,
      code: 'DEST_EXISTS',
      message: error instanceof Error ? error.message : 'clone target already exists'
    });
    return;
  }
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code: unknown }).code === 'string') {
    sendJson(response, 500, {
      ok: false,
      code: (error as { code: string }).code,
      message: error instanceof Error ? error.message : String(error)
    });
    return;
  }
  sendJson(response, 500, {
    ok: false,
    code: 'host-error',
    message: error instanceof Error ? error.message : String(error)
  });
}

export function isProductApiPath(pathname: string): boolean {
  return pathname.startsWith('/api/');
}

/**
 * User persona files that pass the shared validator (the same rules the app's
 * PersonaStore applies), plus a warning per dropped user or project persona
 * file. Warnings carry the basename, source and a fixed reason only. This
 * server runs apart from Electron main, which owns the PersonaStore, so it
 * re-applies the shared validator to the same directories.
 */
export async function readPersonaDiagnostics(
  dataDir: string,
  projectPaths: readonly string[]
): Promise<{ personas: unknown[]; warnings: PersonaLoadWarning[] }> {
  const personas: unknown[] = [];
  const warnings: PersonaLoadWarning[] = [];
  const scan = async (dir: string, source: PersonaLoadWarning['source']) => {
    let names: string[];
    try { names = await readdir(dir); } catch { return; }
    const files = names.filter((file) => file.endsWith('.json'));
    // Bounded concurrency; results are consumed in directory order so the
    // response (and the warnings cap) is identical to a sequential scan.
    for (let i = 0; i < files.length; i += PERSONA_SCAN_CONCURRENCY) {
      const batch = files.slice(i, i + PERSONA_SCAN_CONCURRENCY);
      const contents = await Promise.all(batch.map((file) => readFile(join(dir, file), 'utf8').catch(() => null)));
      batch.forEach((file, index) => {
        const content = contents[index];
        if (content === null) {
          pushPersonaWarning(warnings, { file, source, reason: 'unreadable_file' });
          return;
        }
        const parsed = parsePersonaFileContent(content);
        if (parsed.reason) pushPersonaWarning(warnings, { file, source, reason: parsed.reason });
        else if (source === 'user') personas.push(parsed.value);
      });
    }
  };
  await scan(join(dataDir, 'personas'), 'user');
  for (const path of projectPaths) await scan(join(path, '.zcc', 'personas'), 'project');
  return { personas, warnings };
}

const PERSONA_SCAN_CONCURRENCY = 16;
