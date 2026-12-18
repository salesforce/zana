import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { leasedDiagnostic } from '../../../packages/contracts/src/leased-diagnostic.js';
import { boundedJson, prompt } from '../contracts.js';
import { source } from './source.js';

const binding = z.strictObject({ port: z.number().int().min(1024).max(65535), hostId: z.uuid(), projectId: z.uuid() });
const provider = z.enum(['codex', 'claude-code']);
const count = z.number().int().nonnegative();
const activity = z.object({ activeBackgroundCommandCount: count, activeBackgroundAgentCount: count,
  activeWorkflowCount: count, activePlanModeCount: count, activeGoalCount: count });
const projects = z.object({ projects: z.array(z.object({
  id: z.string().min(1), hostId: z.string().nullish(), path: z.string(), remote: z.unknown().optional(),
  quickAgent: z.boolean().optional(), sources: z.array(z.object({ hostId: z.string() })).optional()
})) });
const terminal = z.object({
  id: z.string().min(1), hostId: z.string().min(1), projectId: z.string().min(1), workspaceEnvironmentId: z.string().optional(),
  title: z.string(), profile: z.string(), cwd: z.string().min(1), status: z.enum(['starting', 'running', 'exited']),
  launchCommand: z.string().optional(), providerSignIn: z.unknown().optional()
});
const ok = z.object({ ok: z.literal(true) });
const unsupportedTerminal = z.object({ ok: z.literal(false), code: z.enum(['unsupported', 'terminal-limit', 'terminal_limit']), message: z.string() });
const tailBytes = 32 * 1024;
const output = z.object({ text: z.string().max(tailBytes), truncated: z.boolean(), startOffset: count, endOffset: count });
const checkoutBranch = 'zana';
const diffTarget = new URLSearchParams({ target: JSON.stringify({ type: 'all', mergeBaseBranch: `refs/heads/${checkoutBranch}` }) });
const outline = z.object({ items: z.array(z.object({ role: z.enum(['user', 'assistant']), preview: z.string() })) });
const file = z.string().max(1024).refine(path => path.split('/').every(part =>
  /^[a-zA-Z0-9_@-][a-zA-Z0-9_@. +()-]{0,254}$/.test(part) && !part.endsWith('.') && !part.endsWith(' ')
  && !/^(?:auth|connect-access|connect-enroll|credentials?|secrets?|id_rsa|id_ed25519)(?:\.|$)|\.(?:pem|key|p12|pfx|token)$/i.test(part)));
const sensitive = /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:zcde_|zrw_|rw1\.|gh[pousr]_|github_pat_|sk-|xox[baprs]-)[a-zA-Z0-9_-]{16,}|\bBearer\s+\S+|(?:api[_-]?key|token|password|secret|credential)["']?\s*[:=]\s*["']?[^\s"']{8,}/i;

export interface PeerStatus {
  id: string;
  status: 'running' | 'waiting' | 'succeeded' | 'failed';
  terminalId?: string;
  summary?: string;
}

export interface PeerHost {
  start(id: string, prompt: string, agent: string, signal: AbortSignal, lease: ExecutionLease): Promise<PeerStatus>;
  renew(id: string, lease: ExecutionLease, signal: AbortSignal): Promise<void>;
  inspect(id: string, signal: AbortSignal): Promise<PeerStatus>;
  stop(id: string, signal: AbortSignal): Promise<void>;
  read(id: string, path: string, signal: AbortSignal): Promise<string>;
  input(id: string, text: string, signal: AbortSignal, key: string): Promise<void>;
  output(id: string, signal: AbortSignal): Promise<string>;
}

const leaseKey = z.string().regex(/^[a-f0-9]{64}$/);
const leaseSchema = z.strictObject({ key: leaseKey, expiresAt: z.number().int().refine(value => value > Date.now() && value <= Date.now() + 60_000) });
export type ExecutionLease = z.infer<typeof leaseSchema>;

export class PeerStartError extends Error {
  constructor(readonly cleanupRequired: boolean) {
    super(cleanupRequired ? 'Peer launch uncertain; confirm cleanup before release' : 'Peer launch failed');
  }
}

export class PeerWorkPreservedError extends Error {
  constructor() { super('Peer worktree not confirmed clean; preserve work before release'); }
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Peer verification failed');
}

export function peerHost(input: { port: number; hostId: string; projectId: string }): PeerHost {
  const parsed = binding.safeParse(input);
  check(parsed.success);
  const { port, hostId, projectId } = parsed.data;
  const target = { hostId: z.literal(hostId), projectId: z.literal(projectId) };

  async function scope(id: string, signal: AbortSignal) {
    z.uuid().parse(id);
    const endpoint = `threads/${id}`;
    const titlePrefix = `Remote peer ${id} `;
    async function request(route: string, method = 'GET', body?: unknown, status = 200) {
      signal.throwIfAborted();
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/${route}`, {
        method, redirect: 'error', credentials: 'omit', signal,
        headers: { 'content-type': 'application/json',
          ...(route === `${endpoint}/stop` || route === `${endpoint}/archive` || method === 'DELETE' ? { 'x-zcc-guarded-cleanup': '1' } : {})
        }, body: JSON.stringify(body)
      });
      if (route === 'terminals' && method === 'POST' && [429, 500, 501].includes(response.status)) {
        unsupportedTerminal.parse(await boundedJson(new Response(response.body), 16_384));
        return undefined;
      }
      if (response.status !== status) {
        await response.body?.cancel();
        throw new Error('Unexpected peer response');
      }
      return boundedJson(status === 404 ? new Response(response.body) : response, 4 * 1024 * 1024);
    }

    const { homeDir } = z.object({
      id: z.literal(hostId), type: z.literal('persistent'), isPrimary: z.literal(false), status: z.literal('connected'),
      canRepairViaSsh: z.literal(false), sshHost: z.null().optional(), defaultWorkspacePath: z.null().optional(),
      homeDir: z.string().max(4096).regex(/^\/(?:[\w.-]+\/)*[\w.-]+$/).refine(path => posix.normalize(path) === path)
    }).parse(await request(`hosts/${hostId}`));
    const { projects: rows } = projects.parse(await request('projects'));
    check(!rows.some(row => row.sources?.some(item => item.hostId === hostId)));
    const matches = rows.filter(row => row.id === projectId || row.hostId === hostId);
    const [project] = matches;
    check(matches.length === 1 && project.id === projectId && project.hostId === hostId
      && project.remote == null && !project.quickAgent && !project.sources?.length);
    const root = `${homeDir}/zana-projects/`;
    const repository = source.repository.parse(project.path.slice(root.length));
    check(project.path === root + repository && !repository.endsWith('.git') && !repository.endsWith('.'));
    const cwd = (environmentId: string) => `/dev/shm/zana-remote-host/worktrees/${environmentId}/${posix.basename(repository)}`;
    const branchSlug = (nonce: string) => `peer-${nonce}`;
    const thread = z.object({
      ...target, id: z.literal(id), title: z.string().startsWith(titlePrefix), originPluginId: z.literal('sdk'), providerId: provider,
      parentThreadId: z.null(), archivedAt: count.nullable(), environmentId: z.uuid(), cwd: z.string(), branchName: z.string(),
      isWorktree: z.boolean(), status: z.enum(['starting', 'active', 'stopping', 'idle', 'error']),
      hasPendingInteraction: z.boolean(), hasPendingPeerReview: z.boolean(), activity,
      permissionMode: z.literal('accept-edits').nullish()
    }).refine(row => {
      const nonce = row.title.slice(titlePrefix.length);
      return z.uuid().safeParse(nonce).success && row.cwd === cwd(row.environmentId)
        && row.branchName === `zcc/${branchSlug(nonce)}-${row.environmentId}`;
    });
    type Thread = z.infer<typeof thread>;
    const current = async () => z.object({ thread }).parse(await request(endpoint)).thread;

    async function environment(row: Thread) {
      const { environments } = z.object({ environments: z.array(z.object({
        ...target, id: z.uuid(), path: z.string().nullable(), branchName: z.string().nullable(), managed: z.boolean(),
        workspaceProvisionType: z.enum(['managed-worktree', 'unmanaged', 'personal']), isWorktree: z.boolean(),
        status: z.enum(['ready', 'failed', 'provisioning', 'retiring', 'destroying'])
      })) }).parse(await request(`projects/${projectId}/environments`));
      const owned = environments.filter(item => item.id === row.environmentId || item.path === row.cwd || item.branchName === row.branchName);
      if (!owned.length && row.archivedAt !== null) return undefined;
      const [item] = owned;
      check(owned.length === 1 && item.id === row.environmentId && item.path === row.cwd && item.branchName === row.branchName
        && item.managed && item.workspaceProvisionType === 'managed-worktree' && item.isWorktree === row.isWorktree
        && (item.status === 'failed' || (item.status === 'ready' && item.isWorktree)));
      return item.status;
    }

    function shell(row: Thread, session: z.infer<typeof terminal>) {
      check(session.hostId === hostId && session.projectId === projectId && session.workspaceEnvironmentId === row.environmentId
        && session.cwd === row.cwd && session.title === row.title && session.profile === 'shell'
        && session.launchCommand === undefined && session.providerSignIn === undefined);
      return z.uuid().parse(session.id);
    }
    async function liveShell(row: Thread, closing = false) {
      const { sessions } = z.object({ sessions: z.array(terminal).max(256) }).parse(await request('terminals'));
      const live = sessions.filter(item => item.status !== 'exited' && (item.title === row.title || item.workspaceEnvironmentId === row.environmentId
        || (item.hostId === hostId && (item.cwd === row.cwd || item.cwd.startsWith(row.cwd + '/')))));
      check(live.length <= 1);
      if (!live.length) return undefined;
      const sessionId = shell(row, live[0]);
      check((closing || live[0].status === 'running') && sessions.filter(item => item.id === sessionId).length === 1);
      const { session } = z.object({ session: terminal }).parse(await request(`terminals/${sessionId}`));
      check(session.status === live[0].status && shell(row, session) === sessionId);
      return sessionId;
    }

    async function activeShell() {
      const row = await current();
      check(row.archivedAt === null && await environment(row) === 'ready');
      const terminalId = await liveShell(row);
      check(terminalId);
      return `terminals/${terminalId}`;
    }

    async function confirmClean(row: Thread) {
      try {
        const path = `environments/${row.environmentId}`;
        const { checkout } = z.object({
          path: z.literal(row.cwd), branchName: z.literal(row.branchName), isGitRepo: z.literal(true), isWorktree: z.literal(true),
          dirty: z.literal(false), filesTruncated: z.literal(false), files: z.array(z.unknown()).length(0),
          operation: z.object({ kind: z.literal('none') }), untracked: z.object({ state: z.literal('fresh') }),
          checkout: z.object({ kind: z.literal('branch'), branchName: z.literal(row.branchName), headSha: z.string().regex(/^[a-f0-9]{40}$/) })
        }).parse(await request(`${path}/status`));
        z.object({ outcome: z.literal('available'), files: z.array(z.unknown()).length(0), truncated: z.literal(false),
          mergeBaseRef: z.literal(checkout.headSha), initialPatches: z.array(z.unknown()).length(0) })
          .parse(await request(`${path}/diff/files?${diffTarget}`));
      } catch { throw new PeerWorkPreservedError(); }
    }

    async function status(row: Thread, terminalId?: string): Promise<PeerStatus> {
      const base = { id, ...(terminalId ? { terminalId } : {}) };
      if (row.status === 'error') return { ...base, status: 'failed' };
      if (row.hasPendingInteraction || row.hasPendingPeerReview) return { ...base, status: 'waiting' };
      if (row.status !== 'idle' || Object.values(row.activity).some(Boolean)) return { ...base, status: 'running' };
      const { items } = outline.parse(await request(`${endpoint}/conversation-outline`));
      const summary = items.reverse().find(item => item.role === 'assistant')?.preview.trim();
      if (!summary) return { ...base, status: 'failed' };
      return sensitive.test(summary) ? { ...base, status: 'succeeded' } : { ...base, status: 'succeeded', summary: summary.slice(0, 8192) };
    }

    return {
      async start(text: string, agent: string, nonce: string, lease: ExecutionLease, dispatch: () => void) {
        z.object({ version: z.literal(1), maxSeconds: z.literal(60) }).parse(await request('execution-leases'));
        z.object({ error: z.literal('unknown-thread') }).parse(await request(endpoint, 'GET', undefined, 404));
        const title = titlePrefix + nonce;
        signal.throwIfAborted();
        dispatch();
        const { thread: row } = ok.extend({ thread }).parse(await request('threads', 'POST', {
          id, title, hostId, projectId, providerId: agent, origin: 'sdk', permissionMode: 'accept-edits', prompt: text, executionLease: lease,
          environment: { kind: 'worktree', branchSlug: branchSlug(nonce), baseBranch: checkoutBranch }
        }, 201));
        check(row.title === title && row.providerId === agent && row.archivedAt === null && await environment(row) === 'ready');
        const reply = await request('terminals', 'POST', {
          projectId, hostId, title, profile: 'shell', workspace: { kind: 'reuse', environmentId: row.environmentId }, leaseOwner: { threadId: id, key: lease.key }
        }, 201);
        const value = reply === undefined ? undefined : ok.extend({ value: terminal }).parse(reply).value;
        const terminalId = value && shell(row, value);
        if (!value || value.status === 'exited') {
          check(!await liveShell(row));
          return status(row);
        }
        check(value.status === 'running' && await liveShell(row) === terminalId);
        return status(row, terminalId);
      },
      async renew(lease: ExecutionLease) {
        const row = await current();
        check(row.archivedAt === null && await environment(row) === 'ready');
        ok.extend({ threadId: z.literal(id), expiresAt: z.literal(lease.expiresAt) })
          .parse(await request(`${endpoint}/execution-lease`, 'POST', lease));
        check(lease.expiresAt > Date.now());
      },
      async inspect() {
        const row = await current();
        check(row.archivedAt === null);
        const state = await environment(row);
        check(state === 'ready' || row.status === 'error');
        return status(row, await liveShell(row));
      },
      async read(path: string) {
        const row = await current();
        check(row.archivedAt === null && await environment(row) === 'ready');
        const { content } = z.object({ path: z.literal(path), relPath: z.literal(path), encoding: z.literal('utf8'),
          contentType: z.null(), content: z.string().max(262144) }).parse(await request(`${endpoint}/host-files/content?${new URLSearchParams({ path })}`));
        check(Buffer.byteLength(content) <= 262144 && !content.includes('\0') && !sensitive.test(content));
        return content;
      },
      async output() {
        const result = output.parse(await request(`${await activeShell()}/output?tailBytes=${tailBytes}`));
        check(result.endOffset - result.startOffset === result.text.length && Buffer.byteLength(result.text) <= tailBytes);
        const text = stripVTControlCharacters(result.text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
        check(!sensitive.test(text));
        return text;
      },
      async input(text: string, key: string) {
        ok.parse(await request(`${await activeShell()}/input`, 'POST', { data: `${text}\r`, leaseOwner: { threadId: id, key } }));
      },
      async stop(nonce?: string) {
        const row = await current();
        check(!nonce || row.title === titlePrefix + nonce);
        const state = await environment(row);
        const terminalId = await liveShell(row, true);
        if (terminalId) {
          ok.parse(await request(`terminals/${terminalId}/close`, 'POST', {}));
          check(!await liveShell(row));
        }
        if (row.archivedAt === null) {
          const stopped = ok.extend({ thread, hostReleased: z.literal(true) }).parse(await request(`${endpoint}/stop`, 'POST', {})).thread;
          check(stopped.title === row.title && stopped.archivedAt === null && stopped.environmentId === row.environmentId && stopped.providerId === row.providerId
            && (stopped.status === 'idle' || stopped.status === 'error') && !stopped.hasPendingInteraction);
          z.object({ total: z.literal(0) }).parse(await request(`${endpoint}/child-summary`));
          await confirmClean(row);
          ok.extend({ threadId: z.literal(id) }).parse(await request(`${endpoint}/archive`, 'POST', {}));
        }
        const archived = await current();
        check(archived.archivedAt !== null && archived.status === 'idle' && !archived.hasPendingInteraction
          && archived.environmentId === row.environmentId && archived.providerId === row.providerId && archived.title === row.title
          && !Object.values(archived.activity).some(Boolean) && !await liveShell(archived));
        if (state && await environment(archived)) {
          await confirmClean(archived);
          ok.extend({ environmentId: z.literal(row.environmentId) }).parse(await request(`environments/${row.environmentId}`, 'DELETE'));
          check(!await environment(archived));
        }
      }
    };
  }

  const guarded = async <Result>(operation: () => Promise<Result>, message: string) => {
    try { return await operation(); } catch (error) {
      if (error instanceof PeerWorkPreservedError) throw error;
      throw new Error(message);
    }
  };
  return {
    async start(id, text, agent, signal, lease) {
      let dispatched = false;
      const nonce = randomUUID();
      try {
        provider.parse(agent);
        const input = prompt.parse(text);
        check(!input.includes('\0') && !sensitive.test(input));
        const checked = leaseSchema.parse(lease);
        return await (await scope(id, signal)).start(input, agent, nonce, checked, () => { dispatched = true; });
      } catch {
        if (dispatched) {
          try { await (await scope(id, AbortSignal.timeout(15_000))).stop(nonce); }
          catch { throw new PeerStartError(true); }
        }
        throw new PeerStartError(false);
      }
    },
    renew: (id, lease, signal) => guarded(async () => (await scope(id, signal)).renew(leaseSchema.parse(lease)), 'Peer lease not confirmed'),
    inspect: (id, signal) => guarded(async () => (await scope(id, signal)).inspect(), 'Cannot verify peer status'),
    output: (id, signal) => guarded(async () => (await scope(id, signal)).output(), 'Peer terminal output unavailable'),
    input: (id, text, signal, key) => guarded(async () => {
      leasedDiagnostic.parse(text);
      check(!sensitive.test(text));
      await (await scope(id, signal)).input(text, leaseKey.parse(key));
    }, 'Peer terminal input rejected or unconfirmed'),
    stop: (id, signal) => guarded(async () => (await scope(id, signal)).stop(), 'Peer cleanup unconfirmed; do not release host'),
    read: (id, path, signal) => guarded(async () => {
      file.parse(path);
      return (await scope(id, signal)).read(path);
    }, 'Peer file unavailable')
  };
}
