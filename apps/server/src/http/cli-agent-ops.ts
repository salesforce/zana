import { connect } from 'node:net';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Result, TerminalSession } from '@zana-ai/zcc-domain/product';
import type { ThreadPeer } from '../services/agents/peer-tool-contract.js';
import type { AgentState } from '@zana-ai/zcc-domain/product';
import { launchModelOf, providerSessionIdState, providerSessionOf, type ProviderSessionIdState } from './provider-session.js';

export interface CliPeerSend {
  to: string;
  projectId: string;
  fromSessionId: string;
  fromHandle: string;
  message: string;
  generation?: number;
}

const CONTROL_TIMEOUT_MS = 20_000;
/** Must exceed the desktop control plane's LAUNCH_REQUEST_TIMEOUT_MS (30s) so the typed desktop TIMEOUT surfaces first. */
const LAUNCH_CONTROL_TIMEOUT_MS = 40_000;
/**
 * `term.submit` waits on a user-answered approval sheet (120 s) plus the per-session queue, so the
 * desktop control plane allows it this long. The server's client waits {@link TERM_SUBMIT_CLIENT_TIMEOUT_MS},
 * strictly longer, so the typed desktop answer (including APPROVAL_TIMEOUT) surfaces first.
 */
export const TERM_SUBMIT_REQUEST_TIMEOUT_MS = 135_000;
export const TERM_SUBMIT_CLIENT_TIMEOUT_MS = 150_000;

/** Arguments of the `term.insert` / `term.submit` control ops (#861). `pluginId` is advisory: main cannot authenticate it. */
export interface ProductCliAgentPromptTextInput {
  sessionId: string;
  projectId: string;
  pluginId?: string;
  text: string;
}
const MAX_RESPONSE_BYTES = 256 * 1024;
export const PRODUCT_SERVER_CREDENTIAL_ENV = 'ZCC_PRODUCT_SERVER_CREDENTIAL';
let bootCredential: string | undefined;
export function retainProductServerCredential(credential: string | undefined): void {
  bootCredential = credential;
}
function productServerCredential(): string | undefined {
  return bootCredential ?? process.env[PRODUCT_SERVER_CREDENTIAL_ENV];
}
export function productServerHasDesktopCredential(): boolean {
  return Boolean(productServerCredential());
}

interface ControlToken {
  token: string;
  nonce: string;
  socket: string;
}

async function readControlToken(dataDir: string): Promise<ControlToken | null> {
  try {
    const value = JSON.parse(await readFile(join(dataDir, 'control.token'), 'utf8')) as Partial<ControlToken>;
    return typeof value.token === 'string' && typeof value.nonce === 'string' && typeof value.socket === 'string'
      ? { token: value.token, nonce: value.nonce, socket: value.socket }
      : null;
  } catch {
    return null;
  }
}

function disconnected(message = 'Host is not connected') {
  return { ok: false as const, code: 'host_disconnected', message };
}

export async function callControlAsProductServer(
  dataDir: string,
  op: string,
  args: Record<string, unknown>,
  timeoutMs = CONTROL_TIMEOUT_MS
): Promise<unknown> {
  const token = await readControlToken(dataDir);
  if (!token) return disconnected();
  const callerCredential = productServerCredential();
  return new Promise((resolve) => {
    const socket = connect(token.socket);
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const done = (value: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => done(disconnected('CLI Agent operation timed out')), timeoutMs);
    socket.on('connect', () => {
      socket.write(JSON.stringify({
        token: token.token,
        nonce: token.nonce,
        op,
        args,
        ...(callerCredential ? { callerCredential } : {})
      }) + '\n');
    });
    socket.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_RESPONSE_BYTES) {
        done(disconnected('Invalid CLI Agent operation response'));
        return;
      }
      chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const newline = body.indexOf(0x0a);
      if (newline < 0) return;
      try {
        done(JSON.parse(body.subarray(0, newline).toString('utf8')));
      } catch {
        done(disconnected('Invalid CLI Agent operation response'));
      }
    });
    socket.on('error', () => done(disconnected()));
    socket.on('end', () => {
      if (settled) return;
      try {
        done(JSON.parse(Buffer.concat(chunks).toString('utf8').trim()));
      } catch {
        done(disconnected('Invalid CLI Agent operation response'));
      }
    });
  });
}

export interface ProductCliAgentCreateInput {
  projectId: string;
  hostId?: string;
  profile: string;
  prompt?: string;
  personaId?: string;
  extraArgs?: string[];
  harnessRouting?: unknown;
  worktree?: boolean | { branch?: string };
  environment?: string;
  isolateScratch?: boolean | string;
  title?: string;
  /** Exact provider session to reopen. Validated by main (format, ownership); local projects only. */
  resumeSessionId?: string;
  cols?: number;
  rows?: number;
}

export interface ProductCliAgentRecord {
  id: string;
  projectId: string;
  hostId?: string;
  profile: string;
  title?: string;
  /**
   * `starting`, `running` or `exited`, or the agent's live state (`idle`, `working`, ...) while
   * the host reports one. Read `state` and `stateSource` for the tracked state.
   */
  status: string;
  pid?: number;
  /** Provider-owned conversation id. Absent while `providerSessionIdState` is `pending` or `unsupported`. */
  providerSessionId?: string;
  /** Informational open set (`claude`, `codex`, `opencode`, `native`). To resume, pass `profile` and the id. */
  providerSessionIdKind?: string;
  providerSessionIdState?: ProviderSessionIdState;
  /** Model named on the launch command line. Absent = profile default or unknown; never the live model. */
  launchModel?: string;
  /** Epoch ms the session was created. */
  createdAt?: number;
  /** Tracked agent state. Undefined = not tracked (see `stateSource`). */
  state?: AgentState;
  /** `unavailable` for remote and standalone hosts, which publish no status edges. */
  stateSource?: 'tracked' | 'unavailable';
  /** HEURISTIC: the user probably left a half-typed line in the prompt. Live sessions only. */
  draftPending?: boolean;
  /** Epoch ms of the last real key input; absent when nobody has typed. Live sessions only. */
  lastKeyInputAt?: number;
  /** STICKY: text may sit in the prompt (typed or inserted) and no Return/Ctrl-C has cleared it. `submit` refuses while true. */
  inputDirty?: boolean;
  exitCode?: number;
}

export interface ProductCliAgentOps {
  peers?(projectId?: string): Promise<ThreadPeer[]>;
  sendPeer?(input: CliPeerSend): Promise<{ ok: boolean; id?: string; delivered?: boolean; error?: string }>;
  invalidateModelCatalog?(providerId: string): Promise<unknown>;
  /** Main owns the restore ledger; it normalizes the policy and returns how many kept entries it would remove. */
  previewCliFinishedRetention?(policy: unknown): Promise<number>;
  create(input: ProductCliAgentCreateInput): Promise<unknown>;
  status(sessionId: string): Promise<unknown>;
  list(projectId?: string): Promise<unknown>;
  get(sessionId: string): Promise<unknown>;
  reply(sessionId: string, text: string): Promise<unknown>;
  /** `term.insert`: append text at the prompt without submitting. Resolves a control `Result` (value `{ inserted, draftWasPending }`). */
  insertText?(input: ProductCliAgentPromptTextInput): Promise<unknown>;
  /** `term.submit`: main draws the approval sheet, then writes. Resolves a control `Result` (value `{ submitted }`). */
  submitText?(input: ProductCliAgentPromptTextInput): Promise<unknown>;
  close(sessionId: string): Promise<unknown>;
}

export function createCliAgentOpsViaControl(dataDir: string): ProductCliAgentOps {
  return {
    peers: async (projectId) => {
      const result = asControlResult<Array<{ sessionId: string; projectId: string; displayName?: string; handle?: string; role?: string; capabilities?: string[]; state?: string; teamLaunchId?: string }>>(
        await callControlAsProductServer(dataDir, 'agent.list', {}));
      if (!result.ok) return [];
      return result.value.filter(peer => (!projectId || peer.projectId === projectId) && !peer.teamLaunchId).slice(0, 200)
        .map(peer => ({ sessionId: peer.sessionId, projectId: peer.projectId, kind: 'cli-agent',
          displayName: peer.displayName || peer.handle || peer.sessionId, handle: peer.handle, role: peer.role,
          capabilities: peer.capabilities, status: peer.state ?? 'unknown' }));
    },
    sendPeer: async (input) => {
      const result = asControlResult<{ id: string; delivered: boolean }>(await callControlAsProductServer(dataDir, 'agent.peer.send', { ...input }));
      return result.ok ? { ok: true, ...result.value } : { ok: false, error: result.message };
    },
    invalidateModelCatalog: async (providerId) => {
      // Standalone servers have no desktop cache. The boot-only credential
      // identifies the desktop-attached case without exposing it to renderers.
      if (!productServerCredential()) return;
      const result = asControlResult(await callControlAsProductServer(dataDir, 'harness.models.invalidate', { providerId }, 5_000));
      if (!result.ok) throw new Error(`Desktop model cache could not be refreshed: ${result.message}`);
    },
    previewCliFinishedRetention: async (policy) => {
      const result = asControlResult<number>(await callControlAsProductServer(dataDir, 'config.cliFinishedRetention.preview', { policy }, 5_000));
      if (!result.ok || typeof result.value !== 'number') throw new Error(result.ok ? 'Invalid retention preview' : result.message);
      return result.value;
    },
    create: (input) => callControlAsProductServer(dataDir, 'term.create', { ...input }, LAUNCH_CONTROL_TIMEOUT_MS),
    status: (sessionId) => callControlAsProductServer(dataDir, 'session.status', { sessionId }),
    list: (projectId) => callControlAsProductServer(dataDir, 'term.list', projectId ? { projectId } : {}),
    get: (sessionId) => callControlAsProductServer(dataDir, 'term.get', { sessionId }),
    reply: (sessionId, text) => callControlAsProductServer(dataDir, 'term.reply', { sessionId, text }),
    insertText: (input) => callControlAsProductServer(dataDir, 'term.insert', { ...input }),
    submitText: (input) => callControlAsProductServer(dataDir, 'term.submit', { ...input }, TERM_SUBMIT_CLIENT_TIMEOUT_MS),
    close: (sessionId) => callControlAsProductServer(dataDir, 'term.close', { sessionId })
  };
}

export function asControlResult<T>(value: unknown): Result<T> {
  if (value && typeof value === 'object' && 'ok' in value) return value as Result<T>;
  return disconnected() as Result<T>;
}

export type CliAgentSessionSource = Pick<TerminalSession, 'id' | 'projectId' | 'hostId' | 'profile' | 'title' | 'pid'>
  & Partial<Pick<TerminalSession, 'claudeSessionId' | 'codexSessionId' | 'openCodeSessionId' | 'nativeConversationId' | 'extraArgs' | 'createdAt' | 'exitCode' | 'status' | 'draftPending' | 'lastKeyInputAt' | 'inputDirty'>>;

/**
 * The one record builder behind HTTP `GET/POST /api/v1/cli-agents`. `remote` marks a session whose
 * host publishes no status edges (SSH project or another machine): it reports
 * `stateSource: 'unavailable'` and never a fabricated `state`. `stateOf` reads the status cache.
 */
export function sessionToCliAgent(
  session: CliAgentSessionSource,
  status: string,
  options: { remote?: boolean; stateOf?: (sessionId: string) => AgentState | undefined } = {}
): ProductCliAgentRecord {
  const provider = providerSessionOf(session);
  const launchModel = launchModelOf(session.extraArgs);
  return {
    id: session.id,
    projectId: session.projectId,
    ...(session.hostId ? { hostId: session.hostId } : {}),
    profile: session.profile,
    title: session.title,
    status,
    pid: typeof session.pid === 'number' ? session.pid : undefined,
    ...(provider ? { providerSessionId: provider.id, providerSessionIdKind: provider.kind } : {}),
    providerSessionIdState: providerSessionIdState(session),
    ...(launchModel ? { launchModel } : {}),
    ...(typeof session.createdAt === 'number' ? { createdAt: session.createdAt } : {}),
    ...(options.remote ? { stateSource: 'unavailable' as const } : options.stateOf ? {
      stateSource: 'tracked' as const,
      // A fresh agent is `unknown` until its first edge; an exited one reports `status` instead.
      ...(session.status === 'exited' || status === 'exited' ? {} : { state: options.stateOf(session.id) ?? 'unknown' })
    } : {}),
    ...(session.status === 'exited' || status === 'exited' ? {} : {
      ...(typeof session.draftPending === 'boolean' ? { draftPending: session.draftPending } : {}),
      ...(typeof session.lastKeyInputAt === 'number' ? { lastKeyInputAt: session.lastKeyInputAt } : {}),
      ...(typeof session.inputDirty === 'boolean' ? { inputDirty: session.inputDirty } : {})
    }),
    ...(typeof session.exitCode === 'number' ? { exitCode: session.exitCode } : {})
  };
}

/**
 * Agent-status is dropped on PTY exit. A remembered exited session must still
 * present as `exited` so wait({ until: 'idle' }) succeeds instead of 404.
 */
export function cliAgentPresentationStatus(
  session: { status?: string },
  controlStatus: string | undefined
): string {
  if (session.status === 'exited') return 'exited';
  return controlStatus ?? session.status ?? 'unknown';
}
