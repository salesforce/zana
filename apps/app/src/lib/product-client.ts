import { peerDeliverConfirmation } from '@zana-ai/zcc-contracts/peer-deliver-confirmation';
import type { PersonaLoadWarning } from '@zana-ai/zcc-domain/persona-validation';
import type { LibraryDoc } from '@zana-ai/zcc-domain/product';
import { httpProjectGit, scopedDesktopGit } from './project-git.js';
import { machineTerminals } from './machine-terminals.js';
import { SHARED_PRODUCT_FAMILIES } from '@zana-ai/zcc-contracts/shared-product';
import { sharedProductFamily } from './shared-product.js';
import { sharedExtensions } from './shared-extensions.js';
import type { SystemVoiceStatusResponse } from '@zana-ai/zcc-server-contract';
import type { CcApi } from '@zana-ai/zcc-desktop-contract';
import type { Host } from '@zana-ai/zcc-domain/thread-runtime';
import type { PreviewPathRequest, PreviewPathResult } from '@zana-ai/zcc-server-contract';
import type { CreatePeerConnectionResponse, PausePeerLinkResponse, PeerConnection, PeerConnectionListResponse, PeerLeftover, PeerLeftoverListResponse, PeerLinkActivityResponse, PeerLinkListResponse, PeerRemoteLoginCheckResponse, RemovePeerLinkResponse, RemovePeerLinkResult, RepairPeerLinkResponse } from '@zana-ai/zcc-server-contract';
import type {
  AgentMessage,
  AgentRecord,
  AppConfig,
  CreateTerminalRequest,
  FollowUp,
  Goal,
  InboxEntry,
  Persona,
  Project,
  Result,
  SavedRecord,
  SavedRecordInput,
  ScheduledTask,
  Suggestion,
  Team,
  TerminalSession,
  FsEntry,
  FsReadResult,
  PluginAppEntry
} from '@zana-ai/zcc-domain/product';
import { hasDesktopBridge } from './app-surface.js';
import { apiJson, fetchWithAppSurface } from './fetch-with-app-surface.js';
import { readNdjsonEvents } from './ndjson-events.js';
import { subscribeProductEvent } from './product-ws.js';
import { readHttpLibrary, subscribeHttpLibrary, mutateHttpLibrary, readHttpLibrarySnapshot, subscribeHttpLibrarySnapshot } from './http-library.js';
import { readConversationJson } from './conversation-read.js';
import { createEnvironmentStatusClient } from './environment-status-client.js';

export interface PreferredJoinCode {
  enrollmentId?: string;
  joinCode: string;
  hostId: string;
  expiresAt: number;
  installCommand?: string;
  /** Loopback forwarder this code redeems against, which the remote reaches via `ssh -R`. */
  pairingServerUrl?: string;
}

export type PreferredJoinCodeResult =
  | { ok: true; join: PreferredJoinCode }
  | { ok: false; error: 'pairing_unavailable' };

/** Voice readiness incl. why it is unavailable. */
export function fetchVoiceStatus(): Promise<SystemVoiceStatusResponse> {
  return apiJson<SystemVoiceStatusResponse>('/system/voice-status');
}

/** Mint a join code; a 409 pairing refusal comes back as a typed result instead of an opaque throw. */
export async function requestPreferredJoinCode(): Promise<PreferredJoinCodeResult> {
  const response = await fetchWithAppSurface('/api/v1/hosts/join-codes/preferred', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  });
  if (response.status === 409) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (body.error === 'pairing_unavailable') return { ok: false, error: body.error };
    throw Object.assign(new Error(body.error ?? '409'), { status: 409, code: body.error });
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string; message?: string };
    throw Object.assign(new Error(body.message ?? body.error ?? `${response.status}`), { status: response.status, code: body.error });
  }
  return { ok: true, join: await response.json() as PreferredJoinCode };
}

function noopSubscribe(_cb: unknown): () => void {
  return () => {};
}
async function goalOwnerUnavailable(): Promise<Result<never>> {
  return { ok: false, code: 'unavailable', message: 'Goals require the instance owner to be connected' };
}

async function mutateFile(input: unknown): Promise<{ ok: boolean; path?: string; sha256?: string; message?: string }> {
  try { return await apiJson('/fs/mutate', { method: 'POST', body: JSON.stringify(input) }); }
  catch (error) { return { ok: false, message: error instanceof Error ? error.message : String(error) }; }
}

async function requireOkNdjson<T>(
  response: Response,
  onEvent?: (event: T) => void
): Promise<T[]> {
  if (!response.ok) {
    let detail = `${response.status}`;
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      detail = body.message ?? body.error ?? detail;
    } catch {
      /* keep status */
    }
    throw new Error(detail);
  }
  return readNdjsonEvents(response, onEvent);
}

const pluginAppListeners = new Set<(entries: PluginAppEntry[]) => void>();

function emitPluginApps(apps: PluginAppEntry[]): void {
  for (const listener of pluginAppListeners) listener(apps);
}

// Module-level: httpProduct() is rebuilt per access, but every status poller
// must share one client for coalescing and backoff to work.
const environmentStatusClient = createEnvironmentStatusClient({
  fetchStatus: (environmentId) => apiJson(`/environments/${encodeURIComponent(environmentId)}/status`)
});

function httpProduct(): Pick<
  CcApi,
  | 'projects'
  | 'config'
  | 'inbox'
  | 'suggestions'
  | 'followups'
  | 'saved'
  | 'goals'
  | 'scheduler'
  | 'personas'
  | 'teams'
  | 'agents'
  | 'terminals'
  | 'threads'
  | 'environments'
  | 'harness'
  | 'library'
  | 'quickPrompts'
  | 'fs'
  | 'files'
  | 'pluginApps'
  | 'extensions'
  | 'updates'
  | 'app'
  | 'voice'
  | 'hosts'
  | 'marketplaces'
  | 'pluginPacks'
  | 'cliSkills'
> & { llmPrompts: Pick<CcApi['llmPrompts'], 'customizeView'> } {
  let terminalRosterRead: Promise<{ sessions: TerminalSession[] }> | undefined;
  const terminalRoster = () => {
    if (!terminalRosterRead) {
      const read = apiJson<{ sessions: TerminalSession[] }>('/terminals');
      terminalRosterRead = read;
      // A pending roster is shared until it settles; no newer read can replace it.
      void read.finally(() => { terminalRosterRead = undefined; }).catch(() => {});
    }
    return terminalRosterRead;
  };
  return {
    llmPrompts: {
      customizeView: input => apiJson('/views/customize', { method: 'POST', body: JSON.stringify(input) }),
    },
    projects: {
      list: async () => {
        const body = await apiJson<{ projects: Project[] }>('/projects');
        return body.projects;
      },
      touch: async (id: string) => {
        if (!id) return null;
        const body = await apiJson<{ project: Project }>(`/projects/${encodeURIComponent(id)}/touch`, {
          method: 'POST',
          body: '{}'
        });
        return body.project;
      },
      add: async (path: string, opts?: { hostId?: string }) => {
        const body = await apiJson<{ project: Project }>('/projects', {
          method: 'POST',
          body: JSON.stringify({ path, hostId: opts?.hostId })
        });
        return body.project;
      },
      update: async (id: string, patch: Parameters<CcApi['projects']['update']>[1]) => {
        const body = await apiJson<{ project: Project }>(`/projects/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify(patch)
        });
        return body.project;
      },
      reorder: async (orderedIds: string[]) => {
        const body = await apiJson<{ projects: Project[] }>('/projects/reorder', {
          method: 'POST',
          body: JSON.stringify({ orderedIds })
        });
        return body.projects;
      },
      pickDirectory: async () => null,
      addRemote: async () => ({ ok: false, code: 'unavailable', message: 'remote projects require the desktop app' }),
      clone: async (input: { url: string; name?: string; hostId?: string }) => {
        try {
          const response = await fetchWithAppSurface('/api/v1/projects/clone', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: input.url, name: input.name, hostId: input.hostId })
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
              ok: false as const,
              code: (body.code === 'DEST_EXISTS' || body.code === 'clone_target_exists' ? 'DEST_EXISTS' : 'CLONE_FAILED') as 'DEST_EXISTS' | 'CLONE_FAILED',
              message: body.message ?? 'clone failed',
              path: body.path
            };
          }
          return { ok: true as const, project: body.project };
        } catch (error) {
          return {
            ok: false as const,
            code: 'CLONE_FAILED' as const,
            message: error instanceof Error ? error.message : String(error)
          };
        }
      },
      onCloneProgress: (cb: (line: string) => void) => subscribeProductEvent('projects:cloneProgress', (payload) => {
        const text = payload && typeof payload === 'object' && 'text' in payload
          ? (payload as { text: unknown }).text
          : payload;
        if (typeof text === 'string') cb(text);
      }),
      cloneRoot: async (hostId?: string) => {
        try {
          const body = await apiJson<{ path: string }>(`/projects/clone-root${hostId ? `?hostId=${encodeURIComponent(hostId)}` : ''}`);
          return body.path;
        } catch {
          return '';
        }
      },
      ensureQuickAgent: async () => ({
        ok: false,
        code: 'unavailable',
        message: 'scratch workspace requires the desktop app'
      }),
      remove: async () => false,
      gitStatus: async () => null,
      paths: async (projectId: string, opts?: {
        hostId?: string;
        query?: string;
        limit?: number;
        includeFiles?: boolean;
        includeDirectories?: boolean;
      }) => {
        const params = new URLSearchParams();
        if (opts?.hostId) params.set('hostId', opts.hostId);
        if (opts?.query) params.set('query', opts.query);
        if (opts?.limit) params.set('limit', String(opts.limit));
        if (opts?.includeFiles === false) params.set('includeFiles', 'false');
        if (opts?.includeDirectories === false) params.set('includeDirectories', 'false');
        const suffix = params.toString();
        return apiJson(`/projects/${encodeURIComponent(projectId)}/paths${suffix ? `?${suffix}` : ''}`);
      },
      listProcesses: async (projectId: string) =>
        apiJson(`/projects/${encodeURIComponent(projectId)}/processes`),
      killProcesses: async (projectId: string, pids: number[]) =>
        apiJson(`/projects/${encodeURIComponent(projectId)}/processes/kill`, {
          method: 'POST',
          body: JSON.stringify({ pids })
        }),
      onChanged: (cb: (projects: Project[]) => void) =>
        subscribeProductEvent<Project[]>('projects:changed', cb)
    } as unknown as CcApi['projects'],
    config: {
      get: async () => {
        const body = await apiJson<{ config: AppConfig }>('/config');
        return body.config;
      },
      set: async (patch) => {
        const body = await apiJson<{ config: AppConfig }>('/config', {
          method: 'PATCH',
          body: JSON.stringify(patch)
        });
        return body.config;
      },
      // Main computes the count against the restore ledger; a failure makes Settings fall back to a count-less confirmation.
      previewCliFinishedRetention: async (policy) => {
        const body = await apiJson<{ count: number }>('/config/cli-finished-retention/preview', {
          method: 'POST',
          body: JSON.stringify({ policy })
        });
        return body.count;
      },
      // Remote clients have no append endpoint; read-modify-write is the best available.
      dismissWorkerExit: async (sessionId: string) => {
        const current = (await apiJson<{ config: AppConfig }>('/config')).config.dismissedWorkerExits ?? [];
        const body = await apiJson<{ config: AppConfig }>('/config', {
          method: 'PATCH',
          body: JSON.stringify({ dismissedWorkerExits: current.includes(sessionId) ? current : [...current, sessionId] })
        });
        return body.config;
      },
      // Folder trust is granted only through the desktop chooser.
      addTrustedPreviewFolder: async () => ({
        config: null,
        error: 'Trusted preview folders can only be changed in the desktop app.'
      }),
      removeTrustedPreviewFolder: async () => {
        throw new Error('Trusted preview folders can only be changed in the desktop app.');
      },
      onChanged: (cb: (config: AppConfig) => void) =>
        subscribeProductEvent<AppConfig>('config:changed', cb)
    } as CcApi['config'],
    inbox: {
      history: async (opts) => {
        const params = new URLSearchParams();
        if (opts?.limit) params.set('limit', String(opts.limit));
        if (opts?.before) params.set('before', opts.before);
        if (opts?.projectId) params.set('projectId', opts.projectId);
        const q = params.toString();
        return apiJson<{ entries: InboxEntry[]; hasMore: boolean }>(`/inbox${q ? `?${q}` : ''}`);
      },
      delete: async (id) => {
        const body = await apiJson<{ ok: boolean }>(`/inbox/${encodeURIComponent(id)}`, { method: 'DELETE' });
        return body.ok;
      },
      deleteMany: async (ids) => {
        const body = await apiJson<{ removed: number }>('/inbox', {
          method: 'DELETE',
          body: JSON.stringify({ ids })
        });
        return body.removed;
      },
      onAppended: (cb: (entry: InboxEntry) => void) =>
        subscribeProductEvent<InboxEntry>('inbox:appended', cb),
      onRemoved: (cb: (id: string) => void) => subscribeProductEvent<string>('inbox:removed', cb),
      onUpdated: (cb: (entry: InboxEntry) => void) =>
        subscribeProductEvent<InboxEntry>('inbox:updated', cb),
      onPruned: (cb: (ids: string[]) => void) => subscribeProductEvent<string[]>('inbox:pruned', cb),
      getReadState: () => apiJson('/inbox/read-state'),
      markRead: async (id) =>
        apiJson(`/inbox/read-state/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify({})
        }),
      markUnread: async (id) =>
        apiJson(`/inbox/read-state/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          body: JSON.stringify({})
        }),
      markAllRead: async (ids) =>
        apiJson('/inbox/read-state', { method: 'POST', body: JSON.stringify({ ids }) }),
      pruneRead: async (ids) =>
        apiJson('/inbox/read-state', { method: 'DELETE', body: JSON.stringify({ ids }) }),
      migrateCurrentOriginReadIds: async (ids) =>
        apiJson('/inbox/read-state/migrate', { method: 'POST', body: JSON.stringify({ ids }) })
    } as CcApi['inbox'],
    suggestions: {
      list: async (projectId?: string) => {
        const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
        return apiJson<{ entries: Suggestion[]; hasMore: boolean }>(`/suggestions${q}`);
      },
      dismiss: async (id: string) => {
        const body = await apiJson<{ ok: boolean }>(`/suggestions/${encodeURIComponent(id)}`, {
          method: 'DELETE'
        });
        return body.ok;
      },
      onAppended: (cb: (entry: Suggestion) => void) =>
        subscribeProductEvent<Suggestion>('suggestions:appended', cb),
      onRemoved: (cb: (id: string) => void) =>
        subscribeProductEvent<string>('suggestions:removed', cb),
      onUpdated: (cb: (entry: Suggestion) => void) =>
        subscribeProductEvent<Suggestion>('suggestions:updated', cb),
      onPruned: (cb: (ids: string[]) => void) =>
        subscribeProductEvent<string[]>('suggestions:pruned', cb)
    } as CcApi['suggestions'],
    followups: {
      list: async () => {
        const body = await apiJson<{ followups: FollowUp[] }>('/follow-ups');
        return body.followups;
      },
      setStatus: async (id, status, resolution) => {
        const body = await apiJson<{ followUp: FollowUp }>(`/follow-ups/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status, resolution })
        });
        return { ok: true, value: body.followUp };
      },
      markSpawned: async (id: string) => {
        const body = await apiJson<{ followUp: FollowUp }>(`/follow-ups/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ spawnedAt: new Date().toISOString() })
        });
        return { ok: true, value: body.followUp };
      },
      onChanged: (cb: (followups: FollowUp[]) => void) =>
        subscribeProductEvent<FollowUp[]>('followups:changed', cb)
    } as CcApi['followups'],
    saved: {
      list: async () => {
        const body = await apiJson<{ records: SavedRecord[] }>('/saved');
        return body.records;
      },
      save: async (input: SavedRecordInput) => {
        const body = await apiJson<{ record: SavedRecord }>('/saved', {
          method: 'POST',
          body: JSON.stringify(input)
        });
        return body.record;
      },
      delete: async (id: string) => {
        const body = await apiJson<{ ok: boolean }>(`/saved/${encodeURIComponent(id)}`, { method: 'DELETE' });
        return body.ok;
      },
      onChanged: (cb: (records: SavedRecord[]) => void) =>
        subscribeProductEvent<SavedRecord[]>('saved:changed', cb)
    } as CcApi['saved'],
    goals: {
      create: goalOwnerUnavailable,
      update: goalOwnerUnavailable,
      delete: goalOwnerUnavailable,
      setStatus: goalOwnerUnavailable,
      runNow: goalOwnerUnavailable,
      resumeIteration: async (): ReturnType<CcApi['goals']['resumeIteration']> => ({ ok: false, code: 'unavailable', message: 'Resuming a goal run requires the desktop app' }),
      reconcile: async (): ReturnType<CcApi['goals']['reconcile']> => ({ ok: false, code: 'unavailable', message: 'Worker recovery requires the instance owner to be connected' }),
      list: async () => {
        const body = await apiJson<{ goals: Goal[] }>('/goals');
        return body.goals;
      },
      onChanged: (cb: (goals: Goal[]) => void) => subscribeProductEvent<Goal[]>('goals:changed', cb)
    } as CcApi['goals'],
    scheduler: {
      get: async () => ({ ok: false, code: 'unavailable', message: 'Live schedule reads require the instance owner to be connected' }),
      reload: async () => ({ ok: false, code: 'unavailable', message: 'Schedule reload requires the instance owner to be connected' }),
      list: async () => {
        const body = await apiJson<{ tasks: ScheduledTask[] }>('/scheduler');
        return body.tasks;
      },
      onChanged: (cb: (tasks: ScheduledTask[]) => void) =>
        subscribeProductEvent<ScheduledTask[]>('scheduler:changed', cb),
      create: async () => ({ ok: false, code: 'unavailable', message: 'scheduling requires the desktop app' }),
      update: async () => ({ ok: false, code: 'unavailable', message: 'scheduling requires the desktop app' }),
      delete: async () => ({ ok: false, code: 'unavailable', message: 'scheduling requires the desktop app' }),
      setEnabled: async () => ({ ok: false, code: 'unavailable', message: 'scheduling requires the desktop app' }),
      runNow: async () => ({ ok: false, code: 'unavailable', message: 'scheduling requires the desktop app' }),
      previewTeamLaunch: async () => ({ ok: false, code: 'unavailable', message: 'scheduled Squad review requires the desktop app' }),
      runReviewedTeamNow: async () => ({ ok: false, code: 'unavailable', message: 'scheduled Squad review requires the desktop app' }),
      queryRuns: async () => ({ ok: false, code: 'unavailable', message: 'scheduling requires the desktop app' }),
      retryRuns: async () => ({ ok: false, code: 'unavailable', message: 'scheduling requires the desktop app' }),
      resumeRun: async () => ({ ok: false, code: 'unavailable', message: 'scheduling requires the desktop app' }),
      dismissRuns: async () => ({ ok: false, code: 'unavailable', message: 'scheduling requires the desktop app' }),
      reconcile: async (): ReturnType<CcApi['scheduler']['reconcile']> => ({ ok: false, code: 'unavailable', message: 'Worker recovery requires the instance owner to be connected' }),
      listTemplates: async () => [],
      onTemplatesChanged: noopSubscribe,
      revealTemplatesDir: async () => ({
        ok: false,
        path: '',
        message: 'schedule templates require the desktop app'
      }),
      groups: {
        list: async () => [],
        create: async () => ({ ok: false, code: 'unavailable', message: 'schedule groups require the desktop app' }),
        update: async () => ({ ok: false, code: 'unavailable', message: 'schedule groups require the desktop app' }),
        delete: async () => ({ ok: false, code: 'unavailable', message: 'schedule groups require the desktop app' }),
        reorder: async () => [],
        onChanged: noopSubscribe
      }
    } as CcApi['scheduler'],
    personas: {
      list: async () => {
        const body = await apiJson<{ personas: Persona[] }>('/personas');
        return body.personas;
      },
      loadWarnings: async () => {
        const body = await apiJson<{ warnings?: PersonaLoadWarning[] }>('/personas');
        return Array.isArray(body.warnings) ? body.warnings : [];
      },
      onChanged: (cb: (personas: Persona[]) => void) =>
        subscribeProductEvent<Persona[]>('personas:changed', cb)
    } as CcApi['personas'],
    teams: {
      preview: async (): ReturnType<CcApi['teams']['preview']> => ({ ok: false, code: 'UNAVAILABLE', message: 'Launch preview requires a connected host' }),
      list: async () => {
        const body = await apiJson<{ teams: Team[] }>('/teams');
        return body.teams;
      },
      onChanged: noopSubscribe
    } as unknown as CcApi['teams'],
    agents: {
      list: async () => {
        const body = await apiJson<{ agents: AgentRecord[] }>('/agents');
        return body.agents;
      },
      messages: async () => {
        const body = await apiJson<{ messages: AgentMessage[] }>('/agents');
        return body.messages;
      },
      onRegistryChanged: (cb: () => void) =>
        subscribeProductEvent('agent-status:changed', () => cb()),
      onMessage: noopSubscribe,
      onMessagesPruned: noopSubscribe
    } as CcApi['agents'],
    terminals: {
      verifyTmux: async () => ({ installed: false, installHint: 'tmux requires the desktop app' }),
      listTmuxRestoreCandidates: async () => [],
      listRememberedSessions: async () => [],
      listKeptFinishedSessions: async () => [],
      listOpenAtQuitCandidates: async () => ({ candidates: [], skippedNoSession: 0, skippedOther: 0, removedProject: 0, skipped: [] }),
      list: async (projectId: string) => {
        const body = await terminalRoster();
        return body.sessions.filter((session) => session.projectId === projectId);
      },
      restore: async () => ({
        ok: false,
        code: 'unavailable',
        message: 'restoring terminal tabs requires the desktop app'
      }),
      reconnectRemote: async () => ({
        ok: false,
        code: 'unavailable',
        message: 'reconnecting remote tabs requires the desktop app'
      }),
      create: async (req: CreateTerminalRequest): Promise<Result<TerminalSession>> => {
        const response = await fetchWithAppSurface('/api/v1/terminals', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(req)
        });
        const body = (await response.json()) as Result<TerminalSession> & {
          code?: string;
          message?: string;
        };
        if (response.ok && body.ok) return body;
        return {
          ok: false,
          code: body.code ?? 'launch-unavailable',
          message: body.message ?? 'terminal launch is not available'
        };
      },
      setActiveSession: async () => {},
      setFavorites: async () => {},
      setHeartbeat: async () => null,
      setHeadless: async () => null,
      backlog: async (id) => (await apiJson<{ text: string }>(`/terminals/${encodeURIComponent(id)}/output`)).text,
      backlogSnapshot: async (id, signal) => apiJson<{ text: string; startOffset: number; endOffset: number }>(`/terminals/${encodeURIComponent(id)}/output`, { signal }),
      onData: (cb) => subscribeProductEvent<{ sessionId: string; data: string; startOffset?: number; endOffset?: number }>('terminals:data', (payload) => {
        cb(payload.sessionId, payload.data, typeof payload.startOffset === 'number' && typeof payload.endOffset === 'number'
          ? { startOffset: payload.startOffset, endOffset: payload.endOffset } : undefined);
      }),
      onUpdated: (cb) => {
        let disposed = false;
        const stop = subscribeProductEvent('terminals:updated', (payload) => {
          if (!payload || typeof payload !== 'object') return;
          if ('id' in payload) cb(payload as TerminalSession);
          else if ('sessionId' in payload && typeof payload.sessionId === 'string') {
            void apiJson<{ session: TerminalSession }>(`/terminals/${encodeURIComponent(payload.sessionId)}`)
              .then(body => { if (!disposed) cb(body.session); }).catch(() => {});
          }
        });
        return () => { disposed = true; stop(); };
      },
      onExit: (cb) => subscribeProductEvent<{ sessionId: string; code: number; reason?: string }>('terminals:exit', (payload) => {
        cb(payload.sessionId, payload.code, payload.reason);
      }),
      onWake: noopSubscribe,
      onTitle: noopSubscribe,
      onAgentStatus: noopSubscribe,
      onSubagents: noopSubscribe,
      onSubagentChildren: noopSubscribe,
      onIdleTriage: noopSubscribe,
      onCatchUpSummary: noopSubscribe,
      onOverseerActivity: noopSubscribe,
      onCliPlan: noopSubscribe,
      cliPlan: async () => null,
      cliPlanWatch: async () => {},
      cliPlanUnwatch: async () => {},
      agentStatusSnapshot: async () => [],
      agentStatusSince: async () => ({ mode: 'replay' as const, events: [], headSeq: 0 }),
      subagentSnapshot: async () => [],
      subagentChildrenSnapshot: async () => [],
      generateCatchUpSummary: async () => {
        throw new Error('generateCatchUpSummary requires the desktop app');
      },
      clearAgentBlocked: async () => false,
      summarizeIdle: async () => ({ summarized: 0 }),
      summarizeSession: async () => ({ ok: false as const, reason: 'ineligible' as const }),
      restartSquadWorker: async () => {
        // Throws (not a verdict): main is the authority; a Squad worker must never fall back to a plain terminal.
        throw new Error('restartSquadWorker requires the desktop app');
      },
      sessionStats: async () => null,
      closeFollowup: async () => ({ summarized: 0, followedUp: 0 }),
      resize: async (sessionId, cols, rows) => {
        await apiJson(`/terminals/${encodeURIComponent(sessionId)}/resize`, {
          method: 'POST',
          body: JSON.stringify({ cols, rows })
        });
      },
      write: async (sessionId, data) => {
        await apiJson(`/terminals/${encodeURIComponent(sessionId)}/input`, {
          method: 'POST',
          body: JSON.stringify({ data })
        });
      },
      reply: async () => false,
      close: async (sessionId) => {
        const response = await fetchWithAppSurface(`/api/v1/terminals/${encodeURIComponent(sessionId)}/close`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}'
        });
        return response.ok;
      }
    } as CcApi['terminals'],
    hosts: {
      createJoinCode: async () => apiJson('/hosts/join-codes/preferred', { method: 'POST', body: '{}' }),
      list: async () => apiJson<Host[]>('/hosts'),
      get: async (id) => apiJson<Host>(`/hosts/${encodeURIComponent(id)}`),
      update: async (id, patch) => apiJson<Host>(`/hosts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch)
      }),
      updatePermissionCeiling: async (id, maxPermissionMode) => apiJson<Host>(
        `/hosts/${encodeURIComponent(id)}/permission-ceiling`,
        { method: 'PATCH', body: JSON.stringify({ maxPermissionMode }) }
      ),
      retryUpdate: async (id) => apiJson(`/hosts/${encodeURIComponent(id)}/retry-update`, {
        method: 'POST',
        body: '{}'
      }),
      remove: async (id) => apiJson(`/hosts/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        body: '{}'
      }),
      directory: async (id, path) => {
        const query = path ? `?path=${encodeURIComponent(path)}` : '';
        return apiJson(`/hosts/${encodeURIComponent(id)}/directory${query}`);
      },
      pathsExist: async (id, paths) => apiJson(`/hosts/${encodeURIComponent(id)}/paths/exist`, {
        method: 'POST',
        body: JSON.stringify({ paths })
      }),
      pickFolder: async (id, clientHostId) => apiJson(`/hosts/${encodeURIComponent(id)}/pick-folder`, {
        method: 'POST',
        body: JSON.stringify({ clientHostId })
      }),
      cloneDefaultPath: async (id, projectId) => apiJson(
        `/hosts/${encodeURIComponent(id)}/clone-default-path?projectId=${encodeURIComponent(projectId)}`
      ),
      providerCliStatus: async (id) => apiJson(`/hosts/${encodeURIComponent(id)}/provider-clis/status`),
      installProviderCli: async (id, request, onEvent) => {
        const response = await fetchWithAppSurface(
          `/api/v1/hosts/${encodeURIComponent(id)}/provider-clis/install`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(request)
          }
        );
        return requireOkNdjson(response, onEvent);
      },
      bootstrap: async (projectId, onEvent, retryPreparationId) => {
        const response = await fetchWithAppSurface('/api/v1/hosts/bootstrap', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ projectId, retryPreparationId })
        });
        return requireOkNdjson(response, onEvent);
      },
      bootstrapBySsh: async (ssh, onEvent, retryPreparationId) => {
        const response = await fetchWithAppSurface('/api/v1/hosts/bootstrap', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ssh: ssh.user ? { host: ssh.host, user: ssh.user } : { host: ssh.host }, retryPreparationId })
        });
        return requireOkNdjson(response, onEvent);
      },
      repair: async (id, onEvent, retryPreparationId) => {
        const response = await fetchWithAppSurface(
          `/api/v1/hosts/${encodeURIComponent(id)}/repair`,
          { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ retryPreparationId }) }
        );
        return requireOkNdjson(response, onEvent);
      },
      updateSshIdentity: async (id, patch) => apiJson<Host>(
        `/hosts/${encodeURIComponent(id)}/ssh-identity`,
        { method: 'PATCH', body: JSON.stringify(patch) }
      ),
      onChanged: (cb) => subscribeProductEvent<Host[] | undefined>('hosts:changed', cb),
      relaunchLocal: async () => apiJson<{ ok: true } | { ok: false; message: string }>(
        '/hosts/relaunch-local',
        { method: 'POST', body: '{}' }
      )
    } as CcApi['hosts'],
    marketplaces: {
      list: async () => {
        const body = await apiJson<{ catalogs?: Awaited<ReturnType<CcApi['marketplaces']['list']>> }>('/marketplaces');
        return Array.isArray(body.catalogs) ? body.catalogs : [];
      },
      add: async (source) => apiJson('/marketplaces', {
        method: 'POST',
        body: JSON.stringify({ source })
      }),
      refresh: async (source) => apiJson('/marketplaces/refresh', {
        method: 'POST',
        body: JSON.stringify({ source })
      }),
      remove: async (source) => apiJson('/marketplaces/remove', {
        method: 'POST',
        body: JSON.stringify({ source })
      })
    },
    cliSkills: {
      status: async (hostIds) => {
        const suffix = hostIds && hostIds.length > 0
          ? `?hostIds=${encodeURIComponent(hostIds.join(','))}`
          : '';
        return apiJson(`/system/cli-skills${suffix}`);
      },
      install: async (hostIds) => apiJson('/system/cli-skills/install', {
        method: 'POST',
        body: JSON.stringify({ hostIds })
      })
    },
    threads: {
      history: async (query) => {
        const params = new URLSearchParams();
        if (query.projectId) params.set('projectId', query.projectId);
        if (query.query) params.set('q', query.query);
        if (query.archived) params.set('archived', query.archived);
        if (query.includePreview) params.set('preview', '1');
        if (query.offset) params.set('offset', String(query.offset));
        return apiJson(`/threads/history?${params}`);
      },
      unarchive: async (id) => apiJson(`/threads/${encodeURIComponent(id)}/unarchive`, { method: 'POST', body: '{}' }),
      create: async (input) => {
        const response = await fetchWithAppSurface('/api/v1/threads', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            projectId: input.projectId,
            providerId: input.providerId,
            input: input.input ?? [],
            hostId: input.hostId,
            environment: input.environment,
            cwd: input.cwd,
            title: input.title,
            permissionMode: input.permissionMode,
            model: input.model,
            reasoningLevel: input.reasoningLevel,
            serviceTier: input.serviceTier,
            acpMode: input.acpMode,
            pluginPanel: input.pluginPanel,
            ...(input.pageContext ? { pageContext: input.pageContext } : {})
          })
        });
        const body = (await response.json()) as Awaited<ReturnType<CcApi['threads']['create']>> & {
          code?: string;
          message?: string;
          error?: string;
        };
        if (response.ok && body.ok) return body;
        return {
          ok: false,
          code: body.code ?? 'thread-create-failed',
          message: body.message ?? body.error ?? 'thread create is not available'
        };
      },
      spawn: async (input) => httpProduct().threads.create(input),
      list: async (projectId) => {
        const suffix = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
        const body = await apiJson<{ threads: Awaited<ReturnType<CcApi['threads']['list']>> }>(`/threads${suffix}`);
        return body.threads;
      },
      get: async (threadId, options) => readConversationJson(`/threads/${encodeURIComponent(threadId)}`, options?.signal),
      send: async (threadId, input, mode, extras) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/send`, {
          method: 'POST',
          body: JSON.stringify({
            idempotencyKey: crypto.randomUUID?.(),
            input,
            mode,
            ...(extras?.pageContext ? { pageContext: extras.pageContext } : {}),
            ...(extras?.permissionMode ? { permissionMode: extras.permissionMode } : {}),
            ...(extras?.model ? { model: extras.model } : {}),
            ...(extras?.reasoningLevel ? { reasoningLevel: extras.reasoningLevel } : {}),
            ...(extras?.serviceTier ? { serviceTier: extras.serviceTier } : {}),
            ...(extras?.acpMode ? { acpMode: extras.acpMode } : {})
          })
        }),
      stop: async (threadId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/stop`, { method: 'POST', body: '{}' }),
      stopBackground: async (threadId, itemIds) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/background/stop`, {
          method: 'POST',
          body: JSON.stringify(itemIds ? { itemIds } : {})
        }),
      implementPlan: async (threadId, revision, acpMode) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/plan/implement`, { method: 'POST', body: JSON.stringify({ revision, acpMode }) }),
      cancelPlan: async (threadId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/plan/cancel`, { method: 'POST', body: '{}' }),
      plan: async (threadId: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/plan`),
      updatePlan: async (threadId: string, markdown: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/plan`, {
          method: 'PATCH',
          body: JSON.stringify({ markdown })
        }),
      addPlanTask: async (threadId: string, text: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/plan/tasks`, {
          method: 'POST',
          body: JSON.stringify({ text })
        }),
      flushNextTurn: async (threadId: string, force = true) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/next-turn/flush`, {
          method: 'POST',
          body: JSON.stringify({ force })
        }),
      sendNextTurn: async (threadId: string, itemId: string) => {
        if (hasDesktopBridge()) return window.cc.threads.sendNextTurn(threadId, itemId);
        const path = `/threads/${encodeURIComponent(threadId)}/${itemId.startsWith('peer_') ? 'peer-messages' : 'next-turn'}`;
        const queue = await apiJson<{ paused?: boolean; items: Array<{ id: string; text: string; status: string; updatedAt: number; from?: string; to?: string }> }>(path);
        // The server's own paused flag decides; a stopped recipient is resumed by this confirmed send only.
        const resume = itemId.startsWith('peer_') && queue.paused === true;
        const item = queue.items.find(row => row.id === itemId);
        if (!item || !(itemId.startsWith('peer_') ? ['pending'] : ['queued', 'failed']).includes(item.status)) throw new Error('Queued message is unavailable');
        const peer = itemId.startsWith('peer_') ? peerDeliverConfirmation({ text: item.text, from: item.from, to: item.to, paused: resume }) : null;
        const preview = item.text.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
        if (!window.confirm(peer ? `${peer.message}\n\n${peer.detail}` : `Send this queued message now?\n\n${preview.slice(0, 240)}${preview.length > 240 ? '…' : ''}`)) {
          throw new Error('Send now was cancelled');
        }
        return apiJson(`${path}/${encodeURIComponent(itemId)}/send`, {
          method: 'POST', body: JSON.stringify({ confirmed: true, expectedUpdatedAt: item.updatedAt, ...(resume ? { resume: true } : {}) })
        });
      },
      updateSettings: async (threadId, input) => {
        // Electron main signs the proof; the renderer never holds the secret. Other surfaces send no
        // proof and the server answers 403, which the picker reports in plain words.
        if (hasDesktopBridge()) return window.cc.threads.updateSettings(threadId, input);
        const response = await fetchWithAppSurface(`/api/v1/threads/${encodeURIComponent(threadId)}/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            permissionMode: input.permissionMode,
            ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {})
          })
        });
        const body: unknown = await response.json().catch(() => null);
        return { status: response.status, body };
      },
      deleteNextTurn: async (threadId: string, itemId: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/next-turn/${encodeURIComponent(itemId)}`, {
          method: 'DELETE'
        }),
      nextTurn: async (threadId: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/next-turn`),
      holdNextTurnForEdit: async (threadId: string, itemId: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/next-turn/${encodeURIComponent(itemId)}/edit-hold`, {
          method: 'POST', body: '{}'
        }),
      releaseNextTurnEditHold: async (threadId: string, itemId: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/next-turn/${encodeURIComponent(itemId)}/edit-hold`, {
          method: 'DELETE'
        }),
      updateNextTurn: async (threadId: string, itemId: string, input: { text: string; expectedUpdatedAt?: number }) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/next-turn/${encodeURIComponent(itemId)}`, {
          method: 'PATCH', body: JSON.stringify(input)
        }),
      compact: async (threadId: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/compact`, { method: 'POST', body: '{}' }),
      promptHistory: async (threadId: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/prompt-history`),
      pin: async (threadId: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/pin`, { method: 'POST', body: '{}' }),
      unpin: async (threadId: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/unpin`, { method: 'POST', body: '{}' }),
      notificationLevel: async (threadId: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/notification-level`),
      setNotificationLevel: async (threadId: string, level: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/notification-level`, {
          method: 'PUT',
          body: JSON.stringify({ level })
        }),
      search: async (query: string, projectId?: string, options?: { signal?: AbortSignal }) => {
        const params = new URLSearchParams({ q: query });
        if (projectId) params.set('projectId', projectId);
        return apiJson(`/threads/search?${params.toString()}`, { signal: options?.signal });
      },
      childSummary: async (threadId: string) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/child-summary`),
      resume: async (threadId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/resume`, { method: 'POST', body: '{}' }),
      timeline: async (threadId, query, options) => {
        const params = new URLSearchParams();
        if (query?.segmentLimit) params.set('segmentLimit', String(query.segmentLimit));
        if (query?.beforeAnchorSeq) params.set('beforeAnchorSeq', String(query.beforeAnchorSeq));
        if (query?.beforeAnchorId) params.set('beforeAnchorId', query.beforeAnchorId);
        if (query?.afterSequence) params.set('afterSequence', query.afterSequence);
        if (query?.includeNestedRows) params.set('includeNestedRows', query.includeNestedRows);
        if (query?.summaryOnly) params.set('summaryOnly', query.summaryOnly);
        const suffix = params.size ? `?${params.toString()}` : '';
        return readConversationJson(`/threads/${encodeURIComponent(threadId)}/timeline${suffix}`, options?.signal);
      },
      read: async (threadId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/read`, { method: 'POST', body: '{}' }),
      unread: async (threadId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/unread`, { method: 'POST', body: '{}' }),
      rename: async (threadId, title) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ title })
        }),
      panelConversations: async (pluginId, panel, scope) => {
        const params = new URLSearchParams();
        if (panel) params.set('panel', panel);
        if (scope?.projectId !== undefined) params.set('projectId', scope.projectId);
        if (scope?.view !== undefined) params.set('view', scope.view);
        const query = params.size ? `?${params}` : '';
        const body = await apiJson<{ threads: Awaited<ReturnType<CcApi['threads']['panelConversations']>> }>(
          `/plugins/${encodeURIComponent(pluginId)}/panel-threads${query}`
        );
        return body.threads;
      },
      openAsThread: async (threadId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/open-as-thread`, { method: 'POST', body: '{}' }),
      conversationOutline: async (threadId, query) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/conversation-outline${
          query === undefined ? '' : `?q=${encodeURIComponent(query)}`}`),
      timelineTurnSummaryDetails: async (threadId, query) => {
        const params = new URLSearchParams();
        params.set('turnId', query.turnId);
        params.set('sourceSeqStart', query.sourceSeqStart);
        params.set('sourceSeqEnd', query.sourceSeqEnd);
        if (query.beforeCursor) params.set('beforeCursor', query.beforeCursor);
        return apiJson(`/threads/${encodeURIComponent(threadId)}/timeline/turn-summary-details?${params.toString()}`);
      },
      queuedMessages: async (threadId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/queued-messages`),
      createQueuedMessage: async (threadId, body) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/queued-messages`, {
          method: 'POST',
          body: JSON.stringify(body)
        }),
      updateQueuedMessage: async (threadId, queuedMessageId, body) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/queued-messages/${encodeURIComponent(queuedMessageId)}`, {
          method: 'PATCH',
          body: JSON.stringify(body)
        }),
      deleteQueuedMessage: async (threadId, queuedMessageId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/queued-messages/${encodeURIComponent(queuedMessageId)}`, {
          method: 'DELETE'
        }),
      sendQueuedMessage: async (threadId, queuedMessageId, mode) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/queued-messages/${encodeURIComponent(queuedMessageId)}/send`, {
          method: 'POST',
          body: JSON.stringify({ mode })
        }),
      reorderQueuedMessage: async (threadId, queuedMessageId, previousQueuedMessageId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/queued-messages/${encodeURIComponent(queuedMessageId)}/order`, {
          method: 'PATCH',
          body: JSON.stringify({ previousQueuedMessageId })
        }),
      editMessage: async (threadId, body) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/edit-message`, {
          method: 'POST',
          body: JSON.stringify(body)
        }),
      resolvePreviewPath: async (threadId: string, body: PreviewPathRequest): Promise<PreviewPathResult> =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/preview-path/resolve`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body)
        }),
      readMarkdown: async (threadId, path, projectId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/markdown?path=${encodeURIComponent(path)}${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}`),
      writeMarkdown: async (threadId, body) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/markdown`, { method: 'PUT', body: JSON.stringify(body) }),
      hostFileContent: async (threadId, path, projectId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/host-files/content?path=${encodeURIComponent(path)}${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}`),
      storageFiles: async (threadId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/thread-storage/files`),
      storageContent: async (threadId, path) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/thread-storage/content?path=${encodeURIComponent(path)}`),
      tabs: async (threadId) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/tabs`),
      updateTabs: async (threadId, body) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/tabs`, {
          method: 'PUT',
          body: JSON.stringify(body)
        }),
      onTabs: (cb) => subscribeProductEvent('threads:tabs', cb),
      open: async (threadId, body) =>
        apiJson(`/threads/${encodeURIComponent(threadId)}/open`, {
          method: 'POST',
          body: JSON.stringify(body)
        }),
      onOpen: (cb) => subscribeProductEvent('threads:open', cb),
      onModelCatalogChanged: (cb) => subscribeProductEvent('provider-model-catalog:changed', cb),
      events: async (threadId) => apiJson(`/threads/${encodeURIComponent(threadId)}/events`),
      executionOptions: async (query, options) => {
        const params = new URLSearchParams();
        if (query?.providerId) params.set('providerId', query.providerId);
        if (query?.hostId) params.set('hostId', query.hostId);
        if (query?.projectId) params.set('projectId', query.projectId);
        if (query?.refresh) params.set('refresh', '1');
        const suffix = params.size ? `?${params.toString()}` : '';
        return apiJson(`/system/execution-options${suffix}`, { signal: options?.signal });
      },
      providers: async () => apiJson('/threads/providers'),
      commands: async (projectId) =>
        apiJson(`/projects/${encodeURIComponent(projectId)}/commands`),
      onUpdated: (cb) => subscribeProductEvent('threads:updated', cb),
      onEvent: (cb) => subscribeProductEvent('threads:event', cb),
      interactions: {
        list: async (threadId, options) =>
          apiJson(`/threads/${encodeURIComponent(threadId)}/interactions`, { signal: options?.signal }),
        get: async (threadId, interactionId) =>
          apiJson(`/threads/${encodeURIComponent(threadId)}/interactions/${encodeURIComponent(interactionId)}`),
        resolve: async (threadId, interactionId, resolution) =>
          apiJson(`/threads/${encodeURIComponent(threadId)}/interactions/${encodeURIComponent(interactionId)}/resolve`, {
            method: 'POST',
            body: JSON.stringify(resolution)
          }),
        respond: async (threadId, interactionId, value) =>
          apiJson(`/threads/${encodeURIComponent(threadId)}/interactions/${encodeURIComponent(interactionId)}/respond`, {
            method: 'POST',
            body: JSON.stringify({ value })
          }),
        cancel: async (threadId, interactionId) =>
          apiJson(`/threads/${encodeURIComponent(threadId)}/interactions/${encodeURIComponent(interactionId)}/cancel`, {
            method: 'POST',
            body: '{}'
          })
      },
      archive: async (threadId) => {
        const body = await apiJson<{ ok: boolean }>(`/threads/${encodeURIComponent(threadId)}/archive`, {
          method: 'POST',
          body: '{}'
        });
        return body;
      },
      move: (threadId, input) => apiJson(`/threads/${encodeURIComponent(threadId)}/move`, {
        method: 'POST', body: JSON.stringify(input)
      }),
      closeFollowup: async (threadId) => {
        const body = await apiJson<{ ok: boolean; summarized: number; followedUp: number }>(
          `/threads/${encodeURIComponent(threadId)}/close-followup`,
          {
            method: 'POST',
            body: '{}'
          }
        );
        return body;
      },
      fork: async (threadId, options) => {
        const response = await fetchWithAppSurface(`/api/v1/threads/${encodeURIComponent(threadId)}/fork`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(options?.sourceSeqEnd != null ? { sourceSeqEnd: options.sourceSeqEnd } : {})
        });
        return (await response.json()) as Awaited<ReturnType<CcApi['threads']['fork']>>;
      }
    } as CcApi['threads'],
    environments: {
      list: async (projectId, hostId) => {
        const params = hostId ? `?hostId=${encodeURIComponent(hostId)}` : '';
        const body = await apiJson<{ environments: Awaited<ReturnType<CcApi['environments']['list']>> }>(
          `/projects/${encodeURIComponent(projectId)}/environments${params}`
        );
        return body.environments;
      },
      status: (environmentId) => environmentStatusClient.status(environmentId),
      diff: async (environmentId, target) => {
        const suffix = target ? `?target=${encodeURIComponent(JSON.stringify(target))}` : '';
        return apiJson(`/environments/${encodeURIComponent(environmentId)}/diff${suffix}`);
      },
      diffFiles: async (environmentId, target) => {
        const suffix = target ? `?target=${encodeURIComponent(JSON.stringify(target))}` : '';
        return apiJson(`/environments/${encodeURIComponent(environmentId)}/diff/files${suffix}`);
      },
      diffPatch: async (environmentId, body) =>
        apiJson(`/environments/${encodeURIComponent(environmentId)}/diff/patch`, {
          method: 'POST',
          body: JSON.stringify(body)
        }),
      pullRequest: async (environmentId) => {
        return apiJson(`/environments/${encodeURIComponent(environmentId)}/pull-request`);
      },
      action: async (environmentId, action) => {
        try {
          return await apiJson(`/environments/${encodeURIComponent(environmentId)}/actions`, {
            method: 'POST',
            body: JSON.stringify(action)
          });
        } finally {
          environmentStatusClient.invalidate(environmentId);
        }
      },
      cancelProvision: async (environmentId) => {
        return apiJson(`/environments/${encodeURIComponent(environmentId)}/provision/cancel`, {
          method: 'POST',
          body: '{}'
        });
      },
      destroy: async (environmentId) => {
        return apiJson(`/environments/${encodeURIComponent(environmentId)}`, {
          method: 'DELETE'
        });
      },
      listProcesses: async (environmentId) =>
        apiJson(`/environments/${encodeURIComponent(environmentId)}/processes`),
      killProcesses: async (environmentId, pids) =>
        apiJson(`/environments/${encodeURIComponent(environmentId)}/processes/kill`, {
          method: 'POST',
          body: JSON.stringify({ pids })
        })
    } as CcApi['environments'],
    harness: {
      verify: async () => {
        const body = await apiJson<{ results: Awaited<ReturnType<CcApi['harness']['verify']>> }>('/harness/verify');
        return body.results;
      },
      descriptors: async () => {
        const body = await apiJson<{ descriptors: Awaited<ReturnType<CcApi['harness']['descriptors']>> }>(
          '/harness/descriptors'
        );
        return body.descriptors;
      },
      agentDescriptors: async (projectId, profile, refresh = false) => {
        const params = new URLSearchParams({ projectId, profile });
        if (refresh) params.set('refresh', 'true');
        return apiJson<Awaited<ReturnType<CcApi['harness']['agentDescriptors']>>>(
          `/harness/agent-descriptors?${params.toString()}`
        );
      },
      effectiveDefault: async (projectId: string) =>
        apiJson<Awaited<ReturnType<CcApi['harness']['effectiveDefault']>>>(
          `/harness/effective-default?projectId=${encodeURIComponent(projectId)}`
        )
    } as CcApi['harness'],
    library: {
      move: (from, to) => mutateHttpLibrary({ action: 'move', from, to }),
      deleteEntry: (scope, relPath, projectId) => mutateHttpLibrary({ action: 'deleteEntry', scope, relPath, projectId }),
      search: async query => (await apiJson<{ value: Awaited<ReturnType<CcApi['library']['search']>> }>('/library/documents', { method: 'POST', body: JSON.stringify({ action: 'search', query }) })).value,
      createFolder: (scope, relPath, projectId) => mutateHttpLibrary({ action: 'createFolder', scope, relPath, projectId }),
      add: async input => { const { source: _source, ...fields } = input; return (await apiJson<{ value: LibraryDoc | null }>('/library/documents', { method: 'POST', body: JSON.stringify({ action: 'add', ...fields }) })).value; },
      update: async (id, patch, location) => (await apiJson<{ value: LibraryDoc | null }>('/library/documents', { method: 'POST', body: JSON.stringify({ action: 'update', id, patch, location }) })).value,
      remove: async (id, location) => (await apiJson<{ value: boolean }>('/library/documents', { method: 'POST', body: JSON.stringify({ action: 'remove', id, location }) })).value,
      write: (scope, relPath, content, projectId, expectedSha256) => expectedSha256 ? mutateHttpLibrary({ action: 'write', scope, relPath, content, projectId, expectedSha256 }) : Promise.resolve({ ok: false, message: 'Read the document before saving it' }),
      list: readHttpLibrary,
      snapshot: readHttpLibrarySnapshot,
      readAsset: async (scope, relPath, projectId) => (await apiJson<{ value: Awaited<ReturnType<CcApi['library']['readAsset']>> }>('/library/documents', { method: 'POST', body: JSON.stringify({ action: 'asset', scope, relPath, projectId }) })).value,
      importFile: async input => (await apiJson<{ value: LibraryDoc }>('/library/documents', { method: 'POST', body: JSON.stringify({ ...input, action: 'import' }) })).value,
      onSnapshotChanged: subscribeHttpLibrarySnapshot,
      read: async (scope, relPath, projectId) => {
        const params = new URLSearchParams({ scope, relPath });
        if (projectId) params.set('projectId', projectId);
        return apiJson<Awaited<ReturnType<CcApi['library']['read']>>>(`/library/content?${params.toString()}`);
      },
      onChanged: subscribeHttpLibrary
    } as CcApi['library'],
    quickPrompts: {
      list: async () => {
        const body = await apiJson<{ prompts: Awaited<ReturnType<CcApi['quickPrompts']['list']>> }>('/quick-prompts');
        return body.prompts;
      },
      onChanged: noopSubscribe
    } as CcApi['quickPrompts'],
    fs: {
      readDataUrl: (path, scope) => apiJson('/fs/image', { method: 'POST', body: JSON.stringify({ path, scope }) }),
      writeFile: (path, content, scope, expectedSha256) => mutateFile({ operation: 'write', path, content, scope, expectedSha256 }),
      createFile: (_root, path, scope) => mutateFile({ operation: 'create-file', path, scope }),
      createDir: (_root, path, scope) => mutateFile({ operation: 'create-dir', path, scope }),
      rename: (_root, path, destination, scope) => mutateFile({ operation: 'rename', path, destination, scope }),
      delete: (_root, path, scope) => mutateFile({ operation: 'delete', path, scope }),
      listDir: async (path, scope) => {
        const body = await apiJson<{ entries: FsEntry[] }>('/fs/list-dir', {
          method: 'POST',
          body: JSON.stringify({ path, ...(scope ? { scope } : {}) })
        });
        return body.entries;
      },
      readFile: async (path, scope) => {
        try {
          return await apiJson<FsReadResult>('/fs/read', {
            method: 'POST',
            body: JSON.stringify({ path, ...(scope ? { scope } : {}) })
          });
        } catch (error) {
          return { ok: false, message: error instanceof Error ? error.message : String(error) };
        }
      }
    } as CcApi['fs'],
    files: {
      pathForFile: (_file: File) => {
        throw new Error('pathForFile requires the desktop app');
      },
      read: async (input) => apiJson('/files/read', {
        method: 'POST',
        body: JSON.stringify(input)
      }),
      list: async (input) => apiJson('/files/list', {
        method: 'POST',
        body: JSON.stringify(input)
      }),
      listPaths: async (input) => apiJson('/files/paths', {
        method: 'POST',
        body: JSON.stringify(input)
      })
    },
    pluginPacks: {
      list: () => apiJson('/plugin-packs'),
      listInstalled: () => apiJson('/plugin-packs/installed'),
      plan: (identity) => apiJson('/plugin-packs/plan', { method: 'POST', body: JSON.stringify(identity) }),
      install: (request) => apiJson('/plugin-packs/install', { method: 'POST', body: JSON.stringify(request) }),
      forget: (identity) => apiJson('/plugin-packs/forget', { method: 'POST', body: JSON.stringify(identity) })
    },
    pluginApps: {
      repair: async () => ({ ok: false as const, code: 'DESKTOP_REQUIRED', message: 'Open the desktop app to recover this plugin source' }),
      list: async () => {
        const body = await apiJson<{ apps?: PluginAppEntry[] }>('/plugin-apps');
        return Array.isArray(body.apps) ? body.apps : [];
      },
      setEnabled: async (id, enabled) => {
        try {
          await apiJson(`/plugin-apps/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`, {
            method: 'POST',
            body: '{}'
          });
          const body = await apiJson<{ apps?: PluginAppEntry[] }>('/plugin-apps');
          emitPluginApps(Array.isArray(body.apps) ? body.apps : []);
          return { ok: true as const, value: true as const };
        } catch (error) {
          return {
            ok: false as const,
            code: 'WRITE_FAILED',
            message: error instanceof Error ? error.message : String(error)
          };
        }
      },
      applyAllUpdates: async () => {
        try {
          return await apiJson<import('@zana-ai/zcc-domain/product').Result<import('@zana-ai/zcc-domain/product').PluginUpdateAllResult>>('/plugin-apps/update-all', { method: 'POST', body: '{}' });
        } catch (error) { return { ok: false as const, code: 'WRITE_FAILED', message: error instanceof Error ? error.message : String(error) }; }
      },
      checkUpdates: async () => {
        const body = await apiJson<{ updates?: Array<{
          id: string;
          current: string;
          available: string;
          marketplace: string;
        }> }>('/plugin-apps/updates');
        const listed = await apiJson<{ apps?: PluginAppEntry[] }>('/plugin-apps');
        emitPluginApps(Array.isArray(listed.apps) ? listed.apps : []);
        return Array.isArray(body.updates) ? body.updates : [];
      },
      applyUpdate: async (id) => {
        try {
          await apiJson(`/plugin-apps/${encodeURIComponent(id)}/update`, {
            method: 'POST',
            body: '{}'
          });
          const listed = await apiJson<{ apps?: PluginAppEntry[] }>('/plugin-apps');
          emitPluginApps(Array.isArray(listed.apps) ? listed.apps : []);
          return { ok: true as const, value: true as const };
        } catch (error) {
          return {
            ok: false as const,
            code: 'WRITE_FAILED',
            message: error instanceof Error ? error.message : String(error)
          };
        }
      },
      remove: async (id) => {
        try {
          await apiJson(`/plugin-apps/${encodeURIComponent(id)}/remove`, {
            method: 'POST',
            body: '{}'
          });
          const listed = await apiJson<{ apps?: PluginAppEntry[] }>('/plugin-apps');
          emitPluginApps(Array.isArray(listed.apps) ? listed.apps : []);
          return { ok: true as const, value: true as const };
        } catch (error) {
          return {
            ok: false as const,
            code: 'WRITE_FAILED',
            message: error instanceof Error ? error.message : String(error)
          };
        }
      },
      reload: async (id) => {
        try {
          await apiJson(`/plugin-apps/${encodeURIComponent(id)}/reload`, {
            method: 'POST',
            body: '{}'
          });
          const listed = await apiJson<{ apps?: PluginAppEntry[] }>('/plugin-apps');
          emitPluginApps(Array.isArray(listed.apps) ? listed.apps : []);
          return { ok: true as const, value: true as const };
        } catch (error) {
          return {
            ok: false as const,
            code: 'WRITE_FAILED',
            message: error instanceof Error ? error.message : String(error)
          };
        }
      },
      callRpc: async (pluginId, method, args) => {
        const body = await apiJson<{ value?: unknown }>(
          `/plugin-apps/${encodeURIComponent(pluginId)}/rpc`,
          {
            method: 'POST',
            body: JSON.stringify({ method, args })
          }
        );
        return body.value;
      },
      getSettings: async (pluginId, options) =>
        apiJson(`/plugin-apps/${encodeURIComponent(pluginId)}/settings${options?.omitSecrets ? '?secrets=omit' : ''}`),
      setSettings: async (pluginId, values) => {
        const payload: Record<string, string | number | boolean | null> = {};
        for (const [key, value] of Object.entries(values)) {
          payload[key] = value === undefined ? null : value;
        }
        return apiJson(`/plugin-apps/${encodeURIComponent(pluginId)}/settings`, {
          method: 'POST',
          body: JSON.stringify({ values: payload })
        });
      },
      onChanged: (cb) => {
        pluginAppListeners.add(cb);
        return () => {
          pluginAppListeners.delete(cb);
        };
      }
    } as CcApi['pluginApps'],
    voice: {
      ensureMicAccess: async () => true,
      transcribe: async (audio, mimeType) => {
        const started = Date.now();
        try {
          const binary = atob(audio);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
          const form = new FormData();
          const extension = mimeType.includes('mp4') ? 'mp4' : mimeType.includes('ogg') ? 'ogg' : 'webm';
          form.set('file', new Blob([bytes], { type: mimeType }), `recording.${extension}`);
          const response = await fetchWithAppSurface('/api/v1/system/voice-transcription', {
            method: 'POST',
            body: form
          });
          if (!response.ok) {
            let detail = `${response.status}`;
            try {
              const body = (await response.json()) as { error?: string; message?: string };
              detail = body.message ?? body.error ?? detail;
            } catch {
              /* keep status */
            }
            return { ok: false, text: '', error: detail, ms: Date.now() - started };
          }
          const body = (await response.json()) as { text?: string };
          return { ok: true, text: (body.text ?? '').trim(), ms: Date.now() - started };
        } catch (error) {
          return {
            ok: false,
            text: '',
            error: error instanceof Error ? error.message : String(error),
            ms: Date.now() - started
          };
        }
      }
    },
    extensions: {
      list: async () => {
        const body = await apiJson<{ extensions: unknown[] }>('/extensions');
        return body.extensions as Awaited<ReturnType<CcApi['extensions']['list']>>;
      },
      onChanged: noopSubscribe
    } as CcApi['extensions'],
    updates: {
      check: async () => {
        throw new Error('updates.check requires the desktop app');
      },
      download: async () => {
        throw new Error('updates.download requires the desktop app');
      },
      skip: async () => {
        throw new Error('updates.skip requires the desktop app');
      },
      quitAndInstall: async () => {
        throw new Error('updates.quitAndInstall requires the desktop app');
      },
      simulate: async () => {
        throw new Error('updates.simulate requires the desktop app');
      },
      getStatus: async () => ({ kind: 'idle' as const }),
      onStatus: noopSubscribe,
      onProgress: noopSubscribe,
      consumeWhatsNew: async () => null,
      getReleaseNotes: async () => []
    } as CcApi['updates'],
    app: {
      performance: async () => null,
      isFullScreen: async () => false,
      setFullScreen: async () => {},
      onFullScreenChanged: noopSubscribe,
      onMenuEvent: noopSubscribe,
      onFavoritesChanged: noopSubscribe,
      onFocusSession: noopSubscribe,
      onOpenScheduler: noopSubscribe,
      onOpenAgents: noopSubscribe,
      onFocusInboxEntry: noopSubscribe,
      homedir: async () => '',
      version: async () => '',
      microVmSupported: async () => false,
      rendererReady: async () => {},
      saveCrashReport: async () => ({ ok: false as const })
    } as CcApi['app']
  };
}

function withStubs<T extends object>(family: string, impl: T): T {
  return new Proxy(impl, {
    get(target, method: string | symbol) {
      if (typeof method === 'string' && method in target) {
        return (target as Record<string, unknown>)[method];
      }
      const name = String(method);
      if (name.startsWith('on')) return noopSubscribe;
      return async () => {
        throw new Error(`${family}.${name} is unavailable in the browser`);
      };
    }
  });
}

function stubFamily(family: string): unknown {
  return withStubs(family, {});
}

/**
 * Product I/O adapter. Desktop keeps talking to the preload bridge. A browser
 * tab uses loopback `/api/v1` + `/ws` and never receives a `window.cc` stand-in.
 */
let terminalAdapter: CcApi['terminals'] | undefined;

export type { PeerLeftover, PeerLeftoverListResponse };

/**
 * Core Peers hub: plugin links and the uses that justify them. Owner gestures only;
 * the server re-validates every request, so this client carries no authority.
 */
/** Core recovery must remain usable when plugin UI and providers are broken. */
export const pluginRecovery = {
  status: () => apiJson<import('@zana-ai/zcc-domain/product').PluginRecoveryState>('/plugin-apps/recovery'),
  start: () => apiJson<import('@zana-ai/zcc-domain/product').PluginRecoveryState>('/plugin-apps/hard-reload', { method: 'POST', body: '{}' })
};

export const peerLinks = {
  list: async (): Promise<PeerLinkListResponse> => apiJson<PeerLinkListResponse>('/peer-links'),
  removeUse: async (hostId: string, pluginId: string, scope?: string): Promise<RemovePeerLinkResponse> =>
    apiJson<RemovePeerLinkResponse>(
      `/peer-links/${encodeURIComponent(hostId)}/uses/${encodeURIComponent(pluginId)}${scope === undefined ? '' : `?scope=${encodeURIComponent(scope)}`}`,
      { method: 'DELETE' }
    ),
  /** `force` is Remove anyway: a plugin whose removing handler failed no longer holds the removal back. */
  removeLink: async (hostId: string, options?: { force?: boolean }): Promise<RemovePeerLinkResult> =>
    apiJson<RemovePeerLinkResult>(`/peer-links/${encodeURIComponent(hostId)}${options?.force ? '?force=1' : ''}`, { method: 'DELETE' }),
  activity: async (hostId: string): Promise<PeerLinkActivityResponse> =>
    apiJson<PeerLinkActivityResponse>(`/peer-links/${encodeURIComponent(hostId)}/activity`),
  disconnect: async (hostId: string): Promise<PausePeerLinkResponse> =>
    apiJson<PausePeerLinkResponse>(`/peer-links/${encodeURIComponent(hostId)}/disconnect`, { method: 'POST' }),
  reconnect: async (hostId: string): Promise<PausePeerLinkResponse> =>
    apiJson<PausePeerLinkResponse>(`/peer-links/${encodeURIComponent(hostId)}/reconnect`, { method: 'POST' }),
  repair: async (hostId: string): Promise<RepairPeerLinkResponse> =>
    apiJson<RepairPeerLinkResponse>(`/peer-links/${encodeURIComponent(hostId)}/repair`, { method: 'POST' }),
  leftovers: async (): Promise<PeerLeftoverListResponse> => apiJson<PeerLeftoverListResponse>('/peer-links/leftover'),
  forgetLeftover: async (computerId: string): Promise<{ ok: true }> =>
    apiJson<{ ok: true }>(`/peer-links/leftover/${encodeURIComponent(computerId)}/forget`, { method: 'POST' })
};

/**
 * Core-owned Add / Join / Approve. The server owns every decision (it validates ids, checks the typed code and
 * mints the approval proof), so this client carries no authority either.
 */
export const peerConnections = {
  list: async (): Promise<PeerConnectionListResponse> => apiJson<PeerConnectionListResponse>('/peer-connections'),
  checkRemoteLogin: async (): Promise<PeerRemoteLoginCheckResponse> =>
    apiJson<PeerRemoteLoginCheckResponse>('/peer-connections/remote-login', { method: 'POST' }),
  create: async (): Promise<CreatePeerConnectionResponse> =>
    apiJson<CreatePeerConnectionResponse>('/peer-connections', { method: 'POST' }),
  join: async (token: string, code: string): Promise<PeerConnection> =>
    apiJson<PeerConnection>('/peer-connections/join', { method: 'POST', body: JSON.stringify({ token, code }) }),
  approve: async (invitationId: string, code: string): Promise<PeerConnection> =>
    apiJson<PeerConnection>(`/peer-connections/${encodeURIComponent(invitationId)}/approve`, { method: 'POST', body: JSON.stringify({ code }) }),
  deny: async (invitationId: string): Promise<PeerConnection> =>
    apiJson<PeerConnection>(`/peer-connections/${encodeURIComponent(invitationId)}/deny`, { method: 'POST' }),
  cancel: async (invitationId: string): Promise<PeerConnection> =>
    apiJson<PeerConnection>(`/peer-connections/${encodeURIComponent(invitationId)}`, { method: 'DELETE' })
};

export const product: CcApi = new Proxy({} as CcApi, {
  get(_target, family: string | symbol) {
    const name = String(family);
    if (name === 'namedChecks') {
      if (hasDesktopBridge()) return window.cc.namedChecks;
      const unavailable = async () => { throw new Error('Named checks require owner desktop window'); };
      return { get: unavailable, set: unavailable, onChanged: noopSubscribe } satisfies CcApi['namedChecks'];
    }
    if (name === 'extensions' && !hasDesktopBridge()) return withStubs('extensions', sharedExtensions(
      sharedProductFamily('extensions', httpProduct().extensions) as CcApi['extensions']
    ));
    if (name === 'library') return withStubs('library', { ...(hasDesktopBridge() ? window.cc.library : {}), ...httpProduct().library });
    if (name === 'git') return hasDesktopBridge() ? scopedDesktopGit(window.cc.git) : withStubs('git', httpProjectGit);

    if (name === 'terminals') {
      if (!terminalAdapter) {
        const http = httpProduct().terminals;
        const owner = hasDesktopBridge() ? window.cc.terminals : withStubs('terminals', sharedProductFamily('terminals', { ...http, onData: noopSubscribe, onUpdated: noopSubscribe, onExit: noopSubscribe })) as CcApi['terminals'];
        terminalAdapter = machineTerminals(owner, http);
      }
      return terminalAdapter;
    }

    if (name === 'fs' && hasDesktopBridge()) {
      const desktop = window.cc.fs;
      const http = httpProduct().fs;
      return {
        ...desktop,
        readDataUrl: (path, scope) => scope ? http.readDataUrl(path, scope) : desktop.readDataUrl(path),
        listDir: (path: string, scope?: Parameters<CcApi['fs']['listDir']>[1]) => scope ? http.listDir(path, scope) : desktop.listDir(path),
        readFile: (path: string, scope?: Parameters<CcApi['fs']['readFile']>[1]) => scope ? http.readFile(path, scope) : desktop.readFile(path),
        writeFile: (path, content, scope, expected) => scope ? http.writeFile(path, content, scope, expected) : desktop.writeFile(path, content),
        createFile: (root, path, scope) => scope ? http.createFile(root, path, scope) : desktop.createFile(root, path),
        createDir: (root, path, scope) => scope ? http.createDir(root, path, scope) : desktop.createDir(root, path),
        rename: (root, from, to, scope) => scope ? http.rename(root, from, to, scope) : desktop.rename(root, from, to),
        delete: (root, path, scope) => scope ? http.delete(root, path, scope) : desktop.delete(root, path)
      } satisfies CcApi['fs'];
    }
    if (!hasDesktopBridge() && SHARED_PRODUCT_FAMILIES[name]) {
      const fallback = (httpProduct() as unknown as Record<string, object>)[name] ?? {};
      return withStubs(name, sharedProductFamily(name, fallback));
    }
    if (name === 'hosts') {
      const http = httpProduct().hosts;
      if (hasDesktopBridge()) {
        const desktop = (window.cc as unknown as CcApi).hosts;
        return withStubs('hosts', {
          ...http,
          relaunchLocal: desktop?.relaunchLocal ?? http.relaunchLocal
        });
      }
      return withStubs('hosts', http);
    }
    if (name === 'marketplaces') {
      const http = httpProduct().marketplaces;
      if (hasDesktopBridge()) {
        const desktop = (window.cc as unknown as CcApi).marketplaces;
        return withStubs('marketplaces', {
          list: async () => {
            try {
              const rows = await desktop?.list?.();
              if (Array.isArray(rows) && rows.length > 0) return rows;
            } catch {
              /* product HTTP still has the catalogs when preload is stale */
            }
            return http.list();
          },
          add: http.add,
          refresh: http.refresh,
          remove: http.remove
        });
      }
      return withStubs('marketplaces', http);
    }
    if (name === 'mobile') {
      // Mobile gateway is a live main-process object — desktop only. In the
      // browser build, status resolves to a stopped state (so the panel renders
      // its "requires the desktop app" empty state) rather than throwing.
      if (hasDesktopBridge()) return (window.cc as unknown as CcApi).mobile;
      return {
        status: async () => ({ running: false, publicUrl: null, host: null, port: null, boundLan: false, error: null }),
        enroll: async () => { throw new Error('Connect this computer from the desktop app'); },
        pollEnrollment: async () => { throw new Error('Connect this computer from the desktop app'); },
        cancelEnrollment: async () => {},
        disconnectAccount: async () => { throw new Error('Connect this computer from the desktop app'); },
        browserAddress: async () => null,
        redeemComputerCode: async () => { throw new Error('Connect this computer from the desktop app'); },
        pair: async () => { throw new Error('mobile.pair requires the desktop app'); },
        devices: async () => [],
        revoke: async () => false
      } satisfies CcApi['mobile'];
    }
    if (name === 'threads' || name === 'environments' || name === 'cliSkills') {
      const http = httpProduct() as unknown as Record<string, unknown>;
      return withStubs(name, http[name] as object);
    }
    if (name === 'files') {
      const http = httpProduct().files;
      if (hasDesktopBridge()) {
        const desktop = (window.cc as unknown as CcApi).files;
        return {
          ...http,
          pathForFile: desktop?.pathForFile ?? ((file: File) => {
            throw new Error('pathForFile requires the desktop app');
          })
        };
      }
      return {
        ...http,
        pathForFile: (_file: File) => {
          throw new Error('pathForFile requires the desktop app');
        }
      };
    }
    if (name === 'voice') {
      const http = httpProduct().voice;
      if (hasDesktopBridge()) {
        const desktop = (window.cc as unknown as CcApi).voice;
        return {
          transcribe: http.transcribe,
          ensureMicAccess: desktop?.ensureMicAccess ?? http.ensureMicAccess
        };
      }
      return http;
    }
    if (name === 'inbox' && hasDesktopBridge()) {
      return mergeDesktopInbox((window.cc as unknown as CcApi).inbox, httpProduct().inbox);
    }
    if (hasDesktopBridge()) {
      const desktop = (window.cc as unknown as Record<string, unknown>)[name];
      if (name === 'projects') {
        return wrapDesktopProjects(desktop as CcApi['projects']);
      }
      return desktop;
    }
    const http = httpProduct() as unknown as Record<string, unknown>;
    const impl = http[String(family)];
    return impl ? withStubs(String(family), impl as object) : stubFamily(String(family));
  }
});

/**
 * Electron main and the product server each own an InboxStore over the same
 * JSONL, and each store only emits for its own writes. Main's IPC misses
 * entries the server appends (thread MCP `inbox_push`, `/api/v1/inbox`), and
 * the server's WS misses main's own pushes, so desktop listens to both. The
 * renderer store dedupes by id, so an entry seen twice lands once.
 */
function mergeDesktopInbox(desktop: CcApi['inbox'], http: CcApi['inbox']): CcApi['inbox'] {
  const both = <T,>(desktopOn: (cb: T) => () => void, httpOn: (cb: T) => () => void) => (cb: T) => {
    const stops = [desktopOn(cb), httpOn(cb)];
    return () => { for (const stop of stops) stop(); };
  };
  return {
    ...desktop,
    onAppended: both(desktop.onAppended, http.onAppended),
    onRemoved: both(desktop.onRemoved, http.onRemoved),
    onUpdated: both(desktop.onUpdated, http.onUpdated),
    onPruned: both(desktop.onPruned, http.onPruned)
  };
}

function wrapDesktopProjects(desktop: CcApi['projects']): CcApi['projects'] {
  const http = httpProduct().projects;
  return {
    ...desktop,
    add: async (path, opts) => {
      if (opts?.hostId) {
        const project = await http.add(path, opts) as unknown as Project;
        return { ok: true as const, value: project };
      }
      return desktop.add(path, opts);
    },
    clone: http.clone,
    onCloneProgress: http.onCloneProgress,
    cloneRoot: async (hostId?: string) => {
      if (hostId) return http.cloneRoot(hostId);
      const fromDesktop = await desktop.cloneRoot().catch(() => '');
      if (fromDesktop) return fromDesktop;
      return http.cloneRoot();
    },
    paths: http.paths,
    listProcesses: http.listProcesses,
    killProcesses: http.killProcesses
  };
}
